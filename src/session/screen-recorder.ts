/**
 * 8.0 (roadmap R): `record_screen`, a recording of a window or a display, for a person to watch later what the agent
 * did. macOS only: `libexec/macos-recorder.swift` (ScreenCaptureKit and AVAssetWriter, H.264 MP4) is compiled on first
 * use, like the capture helper.
 *
 * The person stays in charge of it, as of the live watch: the status card says the agent is recording; the card's Pause
 * pauses the recording (the paused span leaves the video), Resume resumes it and Stop ends it. A recording of a display
 * leaves out the credential managers (`COMPUTER_USE_CREDENTIAL_APPS`), even one opened while recording; a recording
 * of a credential manager's window is refused. Files go to `~/.computer-use-mcp/recordings` (or
 * `COMPUTER_USE_RECORDING_DIR`), owner-only, and are deleted after 7 days (`COMPUTER_USE_RECORDING_RETENTION_DAYS`,
 * 0 keeps them); only files this server named are ever deleted. When it stops, the actions the agent took while it
 * recorded become chapters: a WebVTT file beside the video, and the list in the result.
 */
import { spawn as nodeSpawn } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { HelperAvailability } from './macos-helper.js'

/** The child process the recorder runs in; a fake in tests. */
export interface RecorderChild {
  stdin: { write(data: string): unknown; end(): unknown }
  stdout: { on(event: 'data', listener: (chunk: Buffer | string) => void): unknown }
  stderr?: { on(event: 'data', listener: (chunk: Buffer | string) => void): unknown }
  on(event: 'exit', listener: (code: number | null, signal: NodeJS.Signals | null) => void): unknown
  kill(signal?: NodeJS.Signals): unknown
}
export type RecorderSpawn = (file: string, args: string[]) => RecorderChild

/** What the recorder needs from the person-control layer (OperatorControl). */
export interface RecorderControl {
  state(): string
  recording(info: { target: string; since: number } | null): void
}

export interface RecordingStart {
  windowId?: number
  displayId?: number | 'main'
  /** What the card says is being recorded ("TextEdit · Untitled", "the main display"). */
  label: string
  fps?: number
  cursor?: boolean
  maxSeconds?: number
  /** A short name added to the file name (letters, digits, dot, dash, underscore). */
  name?: string
}

export interface Chapter { at_ms: number; label: string }
export interface RecordingResult {
  path: string
  chapters_path?: string
  seconds?: number
  frames?: number
  bytes?: number
  reason: string
  chapters: Chapter[]
  paused_ms: number
}

export class RecorderError extends Error {
  constructor(readonly code: string, message: string, readonly extra: Record<string, unknown> = {}) { super(message) }
}

const FILE_NAME = /^recording-\d{8}-\d{6}(?:-[A-Za-z0-9._-]{1,48})?(?:\.mp4|\.chapters\.vtt)$/
const NAME = /^[A-Za-z0-9._-]{1,48}$/
const DAY_MS = 86_400_000

export function recordingDir(env: NodeJS.ProcessEnv = process.env): string {
  return env.COMPUTER_USE_RECORDING_DIR || join(homedir(), '.computer-use-mcp', 'recordings')
}

/** Days a recording is kept: 7 by default, 0 keeps them. A value that is not a number keeps the default. */
export function retentionDays(env: NodeJS.ProcessEnv = process.env): number {
  const raw = env.COMPUTER_USE_RECORDING_RETENTION_DAYS
  if (raw === undefined || raw.trim() === '') return 7
  const days = Number(raw)
  return Number.isFinite(days) && days >= 0 ? days : 7
}

/** Delete this server's recordings older than the retention, and nothing else in the folder. */
export function pruneRecordings(dir: string, days: number, now = Date.now()): string[] {
  if (days <= 0 || !existsSync(dir)) return []
  const removed: string[] = []
  for (const file of readdirSync(dir)) {
    if (!FILE_NAME.test(file)) continue
    const path = join(dir, file)
    try {
      if (now - statSync(path).mtimeMs > days * DAY_MS) { rmSync(path, { force: true }); removed.push(file) }
    } catch { /* gone already */ }
  }
  return removed
}

const stamp = (time: number) => {
  const d = new Date(time)
  const two = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}${two(d.getMonth() + 1)}${two(d.getDate())}-${two(d.getHours())}${two(d.getMinutes())}${two(d.getSeconds())}`
}

const vttTime = (ms: number) => {
  const total = Math.max(0, Math.round(ms))
  const h = Math.floor(total / 3_600_000), m = Math.floor(total / 60_000) % 60, s = Math.floor(total / 1000) % 60
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(total % 1000).padStart(3, '0')}`
}

/** WebVTT chapters: each runs to the next one, the last to the end of the video. */
export function chaptersVtt(chapters: readonly Chapter[], endMs: number): string {
  const cues = chapters.map((chapter, index) => {
    const end = Math.max(chapter.at_ms + 1, index + 1 < chapters.length ? chapters[index + 1].at_ms : endMs)
    return `${index + 1}\n${vttTime(chapter.at_ms)} --> ${vttTime(end)}\n${chapter.label.replace(/-->/g, '→').replace(/\n/g, ' ')}`
  })
  return `WEBVTT\n\n${cues.join('\n\n')}\n`
}

interface Active {
  child: RecorderChild
  path: string
  label: string
  startedAt: number
  width?: number
  height?: number
  fps?: number
  paused: null | { at: number; by: 'agent' | 'person' }
  /** Spans taken out of the video: [start, end) in wall-clock ms. */
  pauses: Array<[number, number]>
  done: Promise<Record<string, unknown>>
  /** Set once the recording is finished, so a stop and the recorder's own exit finish it once. */
  result?: Record<string, unknown> & { path: string }
}

export class ScreenRecorder {
  readonly #compile: () => Promise<HelperAvailability>
  readonly #spawn: RecorderSpawn
  readonly #control: RecorderControl | undefined
  readonly #dir: string
  readonly #retention: number
  readonly #exclude: readonly string[]
  readonly #now: () => number
  readonly #pollMs: number
  readonly #startTimeoutMs: number
  readonly #stopTimeoutMs: number
  readonly #platform: NodeJS.Platform
  #active: Active | undefined
  #poll: ReturnType<typeof setInterval> | undefined
  /** The result of a recording that ended by itself (Stop on the card, max_seconds, the window closing). */
  #ended: (Record<string, unknown> & { path: string }) | undefined
  /** Whether stop has returned the last recording already. */
  #endedReported = false
  #onEnd: ((active: Active, body: Record<string, unknown>) => void) | undefined

  constructor(options: {
    compile: () => Promise<HelperAvailability>
    spawn?: RecorderSpawn
    control?: RecorderControl
    dir?: string
    retentionDays?: number
    /** Bundle ids a display recording leaves out (the credential managers). */
    exclude?: readonly string[]
    now?: () => number
    pollMs?: number
    startTimeoutMs?: number
    stopTimeoutMs?: number
    platform?: NodeJS.Platform
  }) {
    this.#compile = options.compile
    this.#spawn = options.spawn ?? ((file, args) => nodeSpawn(file, args, { stdio: ['pipe', 'pipe', 'pipe'] }))
    this.#control = options.control
    this.#dir = options.dir ?? recordingDir()
    this.#retention = options.retentionDays ?? retentionDays()
    this.#exclude = options.exclude ?? []
    this.#now = options.now ?? Date.now
    this.#pollMs = options.pollMs ?? 250
    this.#startTimeoutMs = options.startTimeoutMs ?? 20_000
    this.#stopTimeoutMs = options.stopTimeoutMs ?? 15_000
    this.#platform = options.platform ?? process.platform
  }

  get recording(): boolean { return this.#active !== undefined }

  /** Called with the recording's end, whoever ended it, so the session can write the chapters. */
  onEnd(listener: (info: { path: string; startedAt: number; endedAt: number; pauses: Array<[number, number]> }, body: Record<string, unknown>) => void): void {
    this.#onEnd = (active, body) => listener({ path: active.path, startedAt: active.startedAt, endedAt: this.#now(), pauses: active.pauses }, body)
  }

  status(): Record<string, unknown> {
    const active = this.#active
    if (!active) return { recording: false, ...(this.#ended ? { last: this.#ended } : {}), dir: this.#dir, retention_days: this.#retention }
    return {
      recording: true, path: active.path, target: active.label, since: new Date(active.startedAt).toISOString(),
      seconds: Math.round((this.#now() - active.startedAt - this.#pausedMs(active)) / 100) / 10,
      paused: active.paused ? active.paused.by : false,
      ...(active.width ? { width: active.width, height: active.height, fps: active.fps } : {}),
    }
  }

  async start(request: RecordingStart): Promise<Record<string, unknown>> {
    if (this.#platform !== 'darwin') throw new RecorderError('platform_unsupported', 'record_screen needs macOS 14 or later (ScreenCaptureKit).')
    if (this.#active) throw new RecorderError('recording_active', `Already recording ${this.#active.label} to ${this.#active.path}.`, { path: this.#active.path })
    if (request.name !== undefined && !NAME.test(request.name)) throw new RecorderError('invalid_arguments', 'name: letters, digits, dot, dash or underscore, up to 48')
    const helper = await this.#compile()
    if (!helper.ok) throw new RecorderError('recorder_unavailable', `The recorder could not be built: ${helper.reason}`, { remediation: helper.remediation })
    try { mkdirSync(this.#dir, { recursive: true, mode: 0o700 }) } catch (error) {
      throw new RecorderError('recorder_unavailable', `Cannot make ${this.#dir}: ${(error as Error).message}`)
    }
    const pruned = pruneRecordings(this.#dir, this.#retention, this.#now())
    const startedAt = this.#now()
    const path = join(this.#dir, `recording-${stamp(startedAt)}${request.name ? `-${request.name}` : ''}.mp4`)
    if (existsSync(path)) throw new RecorderError('recording_active', `${path} already exists; wait a second or give another name.`)
    const args = ['--out', path]
    if (request.windowId !== undefined) args.push('--window', String(request.windowId))
    else {
      args.push('--display', String(request.displayId ?? 'main'))
      for (const bundle of this.#exclude) args.push('--exclude-bundle', bundle)
    }
    if (request.fps !== undefined) args.push('--fps', String(Math.min(60, Math.max(1, Math.round(request.fps)))))
    if (request.cursor) args.push('--cursor')
    args.push('--max-seconds', String(Math.min(4 * 3600, Math.max(1, request.maxSeconds ?? 3600))))

    const child = this.#spawn(helper.path, args)
    let buffer = ''
    let stderr = ''
    let onStarted: ((event: Record<string, unknown>) => void) | undefined
    let resolveDone!: (event: Record<string, unknown>) => void
    const done = new Promise<Record<string, unknown>>(resolve => { resolveDone = resolve })
    let last: Record<string, unknown> | undefined
    child.stdout.on('data', chunk => {
      buffer += chunk.toString()
      let newline: number
      while ((newline = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, newline).trim()
        buffer = buffer.slice(newline + 1)
        if (!line) continue
        let event: Record<string, unknown>
        try { event = JSON.parse(line) } catch { continue }
        if (event.event === 'started' || event.event === 'error') onStarted?.(event)
        if (event.event === 'stopped' || event.event === 'error') last = event
      }
    })
    child.stderr?.on('data', chunk => { stderr = (stderr + chunk.toString()).slice(-2000) })
    child.on('exit', (code, signal) => {
      onStarted?.({ event: 'error', code: 'recorder_exited', message: `The recorder exited (${code ?? signal}) before it started. ${stderr.trim()}`.trim() })
      resolveDone(last ?? { event: 'stopped', reason: signal ? 'killed' : 'exited', code, path })
    })

    const first = await new Promise<Record<string, unknown>>(resolve => {
      const timer = setTimeout(() => resolve({ event: 'error', code: 'sck_timeout', message: `The recorder did not start within ${this.#startTimeoutMs} ms.` }), this.#startTimeoutMs)
      onStarted = event => { clearTimeout(timer); onStarted = undefined; resolve(event) }
    })
    if (first.event !== 'started') {
      try { child.kill('SIGTERM') } catch { /* gone */ }
      const code = String(first.code ?? 'recorder_failed')
      throw new RecorderError(code === 'screen_recording_denied' ? 'screen_recording_denied' : code === 'window_not_found' ? 'window_not_found' : 'recorder_failed',
        String(first.message ?? 'The recorder failed to start.'), { recorder_code: code })
    }
    const active: Active = {
      child, path, label: request.label, startedAt: this.#now(), paused: null, pauses: [], done,
      width: Number(first.width) || undefined, height: Number(first.height) || undefined, fps: Number(first.fps) || undefined,
    }
    this.#active = active
    this.#ended = undefined
    this.#endedReported = false
    this.#control?.recording({ target: request.label, since: active.startedAt })
    this.#watchControl()
    void done.then(body => {
      // Ended by itself (Stop on the card, max_seconds, a closed window, a crash): keep the result for status and stop.
      if (this.#active !== active) return
      this.#finish(active, body)
    })
    return { recording: true, path, target: request.label, width: active.width, height: active.height, fps: active.fps,
      retention_days: this.#retention, ...(pruned.length ? { pruned: pruned.length } : {}) }
  }

  pause(by: 'agent' | 'person' = 'agent'): Record<string, unknown> {
    const active = this.#require()
    if (!active.paused) {
      active.paused = { at: this.#now(), by }
      active.child.stdin.write('pause\n')
    }
    return this.status()
  }

  resume(by: 'agent' | 'person' = 'agent'): Record<string, unknown> {
    const active = this.#require()
    if (active.paused) {
      // The agent cannot lift the person's pause; the person resumes it from the card.
      if (active.paused.by === 'person' && by === 'agent') {
        throw new RecorderError('paused_by_user', 'The person paused the recording from the status card; it resumes when they press Resume.')
      }
      active.pauses.push([active.paused.at, this.#now()])
      active.paused = null
      active.child.stdin.write('resume\n')
    }
    return this.status()
  }

  /** Stop the recording and return the finished file; a recording that ended by itself is returned once. */
  async stop(): Promise<Record<string, unknown>> {
    if (!this.#active) {
      if (this.#ended && !this.#endedReported) { this.#endedReported = true; return this.#ended }
      throw new RecorderError('not_recording', 'Nothing is being recorded; record_screen {action: "start"} starts a recording.')
    }
    const result = await this.#stopActive(this.#active)
    this.#endedReported = true
    return result
  }

  async #stopActive(active: Active): Promise<Record<string, unknown>> {
    try { active.child.stdin.write('stop\n') } catch { /* stdin closed: the recorder stops on it */ }
    const body = await Promise.race([
      active.done,
      new Promise<Record<string, unknown> | undefined>(resolve => setTimeout(() => resolve(undefined), this.#stopTimeoutMs)),
    ]) ?? await (async () => {
      try { active.child.kill('SIGTERM') } catch { /* gone */ }
      return Promise.race([active.done, new Promise<Record<string, unknown>>(resolve => setTimeout(() => {
        try { active.child.kill('SIGKILL') } catch { /* gone */ }
        resolve({ event: 'stopped', reason: 'killed', path: active.path })
      }, 5000))])
    })()
    return this.#finish(active, body)
  }

  /** Stop without waiting (the session is closing): the recorder finishes the file on SIGTERM. */
  close(): void {
    const active = this.#active
    if (!active) return
    this.#active = undefined
    if (this.#poll) { clearInterval(this.#poll); this.#poll = undefined }
    try { active.child.stdin.write('stop\n') } catch { /* closed */ }
    try { active.child.kill('SIGTERM') } catch { /* gone */ }
    this.#control?.recording(null)
  }

  #finish(active: Active, body: Record<string, unknown>): Record<string, unknown> & { path: string } {
    if (active.result) return active.result
    if (this.#active === active) this.#active = undefined
    if (this.#poll) { clearInterval(this.#poll); this.#poll = undefined }
    if (active.paused) { active.pauses.push([active.paused.at, this.#now()]); active.paused = null }
    this.#control?.recording(null)
    const result: Record<string, unknown> & { path: string } = {
      recording: false, path: active.path, reason: String(body.reason ?? (body.event === 'error' ? 'error' : 'stopped')),
      ...(typeof body.seconds === 'number' ? { seconds: body.seconds } : {}),
      ...(typeof body.frames === 'number' ? { frames: body.frames } : {}),
      ...(typeof body.bytes === 'number' ? { bytes: body.bytes } : {}),
      paused_ms: Math.round(this.#pausedMs(active)),
      ...(body.message ? { message: body.message } : {}),
      ...(existsSync(active.path) ? {} : { missing: true }),
    }
    try { if (existsSync(active.path)) chmodSync(active.path, 0o600) } catch { /* the recorder set it */ }
    try { this.#onEnd?.(active, result) } catch { /* chapters are a courtesy */ }
    active.result = result
    this.#ended = result
    return result
  }

  #pausedMs(active: Active): number {
    const closed = active.pauses.reduce((sum, [start, end]) => sum + (end - start), 0)
    return closed + (active.paused ? this.#now() - active.paused.at : 0)
  }

  #require(): Active {
    if (!this.#active) throw new RecorderError('not_recording', 'Nothing is being recorded; record_screen {action: "start"} starts a recording.')
    return this.#active
  }

  /** The card's Pause pauses the recording, Resume resumes it, Stop ends it. */
  #watchControl(): void {
    if (!this.#control || this.#poll) return
    this.#poll = setInterval(() => {
      const active = this.#active
      if (!active) return
      const state = this.#control!.state()
      if (state === 'stopped') { void this.#stopActive(active).catch(() => undefined); return }
      if (state === 'paused' && !active.paused) this.pause('person')
      else if (state === 'running' && active.paused?.by === 'person') this.resume('person')
    }, this.#pollMs)
    this.#poll.unref?.()
  }
}

/** Where a moment of the session falls in the video, with the paused spans taken out (a moment in a pause is its start). */
export function videoOffset(at: number, startedAt: number, pauses: ReadonlyArray<[number, number]>): number {
  let offset = at - startedAt
  for (const [start, end] of pauses) {
    if (at >= end) offset -= end - start
    else if (at > start) offset -= at - start
  }
  return Math.max(0, offset)
}

/** Chapters for the actions taken while recording: one per action, at its place in the video. */
export function chaptersFor(entries: ReadonlyArray<{ at: number; label: string }>, startedAt: number, endedAt: number, pauses: ReadonlyArray<[number, number]>): Chapter[] {
  return entries
    .filter(entry => entry.at >= startedAt && entry.at <= endedAt)
    .map(entry => ({ at_ms: Math.round(videoOffset(entry.at, startedAt, pauses)), label: entry.label }))
}

/** Write the chapters beside the video (owner-only); the path, or undefined when there is nothing to write. */
export function writeChapters(videoPath: string, chapters: readonly Chapter[], endMs: number): string | undefined {
  if (chapters.length === 0) return undefined
  const path = videoPath.replace(/\.mp4$/, '.chapters.vtt')
  try { writeFileSync(path, chaptersVtt(chapters, endMs), { mode: 0o600 }); return path } catch { return undefined }
}
