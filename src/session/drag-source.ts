/**
 * 8.0 (roadmap D2): the file drag source behind `drop_files`. On macOS, `libexec/macos-drag-source.swift` (compiled on
 * first use) shows a tiny panel at a point, left out of captures and never activating; a real press on it starts an
 * NSDraggingSession carrying the files, and the drop lands wherever the release does. This module starts the helper,
 * waits for it to be on screen, and reports how the drag ended.
 */
import { spawn as nodeSpawn } from 'node:child_process'
import type { HelperAvailability } from './macos-helper.js'
import type { RecorderChild } from './screen-recorder.js'

export interface DragEnd { operation: string; at?: { x: number; y: number } }

export interface DragSourceSession {
  /** How the drag ended, or undefined when none ended within the time (the press never reached the panel). */
  ended(timeoutMs: number): Promise<DragEnd | undefined>
  close(): void
}

export interface DragSource {
  open(request: { files: string[]; at: [number, number]; timeoutMs: number }, signal?: AbortSignal): Promise<DragSourceSession>
}

export class DragSourceError extends Error {
  constructor(readonly code: string, message: string, readonly path?: string) { super(message) }
}

export function createMacDragSource(options: {
  compile: () => Promise<HelperAvailability>
  spawn?: (file: string, args: string[]) => RecorderChild
  readyTimeoutMs?: number
}): DragSource {
  const spawn = options.spawn ?? ((file, args) => nodeSpawn(file, args, { stdio: ['pipe', 'pipe', 'pipe'] }))
  return {
    async open(request, signal) {
      const helper = await options.compile()
      if (!helper.ok) throw new DragSourceError('drag_source_unavailable', `The drag source could not be built: ${helper.reason}. ${helper.remediation}`)
      const child = spawn(helper.path, ['--files', ...request.files, '--at', `${Math.round(request.at[0])},${Math.round(request.at[1])}`, '--timeout-ms', String(request.timeoutMs)])
      const waiting: Array<(event: Record<string, unknown>) => void> = []
      const seen: Array<Record<string, unknown>> = []
      let buffer = ''
      let exited = false
      const deliver = (event: Record<string, unknown>) => { seen.push(event); for (const listener of [...waiting]) listener(event) }
      child.stdout.on('data', chunk => {
        buffer += chunk.toString()
        let newline: number
        while ((newline = buffer.indexOf('\n')) >= 0) {
          const line = buffer.slice(0, newline).trim()
          buffer = buffer.slice(newline + 1)
          if (!line) continue
          try { deliver(JSON.parse(line)) } catch { /* not JSON */ }
        }
      })
      child.on('exit', code => { exited = true; deliver({ event: 'exit', code }) })
      const next = (accept: (event: Record<string, unknown>) => boolean, timeoutMs: number) => new Promise<Record<string, unknown> | undefined>(resolve => {
        const found = seen.find(accept)
        if (found) { resolve(found); return }
        const timer = setTimeout(() => { remove(); resolve(undefined) }, timeoutMs)
        const listener = (event: Record<string, unknown>) => { if (accept(event)) { clearTimeout(timer); remove(); resolve(event) } }
        const remove = () => { const index = waiting.indexOf(listener); if (index >= 0) waiting.splice(index, 1) }
        waiting.push(listener)
        signal?.addEventListener('abort', () => { clearTimeout(timer); remove(); resolve(undefined) }, { once: true })
      })
      const close = () => { if (!exited) { try { child.kill('SIGTERM') } catch { /* gone */ } } }
      const first = await next(event => event.event === 'ready' || event.event === 'error' || event.event === 'exit', options.readyTimeoutMs ?? 10_000)
      if (first?.event !== 'ready') {
        close()
        const code = typeof first?.code === 'string' ? first.code : 'drag_source_unavailable'
        throw new DragSourceError(code, first?.event === 'error'
          ? `The drag source refused: ${code}${typeof first.message === 'string' ? ` (${first.message})` : ''}`
          : 'The drag source did not come up in time.', typeof first?.path === 'string' ? first.path : undefined)
      }
      return {
        async ended(timeoutMs) {
          const end = await next(event => event.event === 'ended' || event.event === 'timeout' || event.event === 'exit', timeoutMs)
          return end?.event === 'ended' ? { operation: String(end.operation ?? 'generic'), ...(end.at ? { at: end.at as { x: number; y: number } } : {}) } : undefined
        },
        close,
      }
    },
  }
}
