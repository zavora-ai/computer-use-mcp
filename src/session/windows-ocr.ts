/**
 * Windows OCR (8.0): the recognizer built into Windows 10 and 11 (`Windows.Media.Ocr`), run from Windows PowerShell
 * by `libexec/windows-ocr.ps1` on an image the caller captured.
 *
 * It answers in the macOS helper's shape (`HelperOcr`: image size, `scale`, and lines with boxes in image pixels), so
 * `mapOcrLines` turns its lines into window points exactly as it does on macOS. Windows.Media.Ocr gives no confidence:
 * every line says 1.
 *
 * Failures are thrown as `HelperFailure`, the macOS helper's error, so the handlers that report OCR failures need no
 * Windows branch: `ocr_unavailable` (no recognizer, no WinRT, no PowerShell), `image_unreadable`, `ocr_timeout`,
 * `aborted`, `ocr_failed` (anything else), and `usage` for a language that is not a BCP-47 tag.
 */

import { win32 } from 'node:path'
import { fileURLToPath } from 'node:url'
import { HelperFailure, type HelperOcr, type HelperOcrLine } from './macos-helper.js'
import type { SpawnBounded } from './spawn.js'

/**
 * How long one OCR call may take. Windows PowerShell and the WinRT projection take 1-3 s to start cold; recognising a
 * full window takes a few hundred milliseconds more.
 */
export const WINDOWS_OCR_TIMEOUT_MS = 20_000

/** A BCP-47 tag as Windows.Globalization.Language takes it: `en`, `en-US`, `zh-Hans-CN`. */
const LANGUAGE_TAG = /^[A-Za-z]{2,8}(?:-[A-Za-z0-9]{1,8})*$/

export interface WindowsOcrOptions {
  /** BCP-47 tags in order of preference; the first with a recognizer installed is used. Default: the user's languages. */
  languages?: string[]
  spawn: SpawnBounded
  signal?: AbortSignal
  /** Default `libexec/windows-ocr.ps1` in the package. */
  scriptPath?: string
  /** Image pixels per window point, when the caller knows it from the capture. */
  scale?: number
  /** The window the image shows, in points: gives `scale` as image width / window width when `scale` is not passed. */
  bounds?: { width: number }
  timeoutMs?: number
  /** Default `powershell.exe`. */
  command?: string
}

/** `HelperOcr` plus the recognizer that read it. */
export interface WindowsOcr extends HelperOcr {
  /** The language tag of the recognizer Windows used, such as `en-US`. */
  language?: string
}

export function windowsOcrScriptPath(): string {
  return fileURLToPath(new URL('../../libexec/windows-ocr.ps1', import.meta.url))
}

/** Read the text in an image (a PNG the caller captured) with Windows.Media.Ocr. Boxes are image pixels. */
export async function windowsOcr(imagePath: string, options: WindowsOcrOptions): Promise<WindowsOcr> {
  if (!imagePath) throw new HelperFailure('usage', 'windowsOcr needs an image path')
  const languages = (options.languages ?? []).map(tag => tag.trim()).filter(Boolean)
  const invalid = languages.find(tag => !LANGUAGE_TAG.test(tag))
  if (invalid !== undefined) throw new HelperFailure('usage', `Not a BCP-47 language tag: ${JSON.stringify(invalid)}`)
  if (options.signal?.aborted) throw new HelperFailure('aborted', 'Windows OCR aborted')

  // 8.0: the arguments go to spawn as an array, never through a shell, so a path with spaces stays one argument (Node
  // quotes it for the Windows command line) and nothing in it is expanded. A relative path is given a leading `.\`:
  // PowerShell's -File mode would take a path that starts with a dash for a parameter name.
  const target = win32.isAbsolute(imagePath) ? imagePath : `.\\${imagePath}`
  const args = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
    '-File', options.scriptPath ?? windowsOcrScriptPath(), '-ImagePath', target]
  if (languages.length) args.push('-Language', languages.join(','))

  const timeoutMs = options.timeoutMs ?? WINDOWS_OCR_TIMEOUT_MS
  const command = options.command ?? 'powershell.exe'
  const result = await options.spawn(command, args, timeoutMs, options.signal)
  if (options.signal?.aborted) throw new HelperFailure('aborted', 'Windows OCR aborted')
  if (result.timedOut) throw new HelperFailure('ocr_timeout', `Windows OCR timed out after ${timeoutMs} ms and was stopped`)

  const parsed = parseOutput(result.stdout)
  if (parsed && typeof parsed.error === 'string') {
    throw new HelperFailure(parsed.error, String(parsed.message ?? parsed.error))
  }
  const detail = result.stderr.trim().replace(/\s+/g, ' ').slice(0, 400)
  if (result.code !== 0) {
    if (result.code === -1 && /ENOENT|not recognized|cannot find/i.test(detail)) {
      throw new HelperFailure('ocr_unavailable', `${command} could not be started (${detail}). Windows OCR needs Windows PowerShell 5.1.`)
    }
    throw new HelperFailure('ocr_failed', `Windows OCR exited with code ${result.code}${detail ? `: ${detail}` : ''}`)
  }
  if (!parsed) throw new HelperFailure('ocr_failed', `Windows OCR wrote no JSON${detail ? `: ${detail}` : ''}`)
  return toHelperOcr(parsed, options)
}

/** The script's JSON object, or undefined when stdout holds none. */
function parseOutput(stdout: string): Record<string, unknown> | undefined {
  // A byte order mark, or a stray line before the JSON from a profile-like host, is not part of the answer.
  const text = stdout.replace(/^\uFEFF/, '').trim()
  const start = text.indexOf('{')
  if (start < 0) return undefined
  try {
    const value: unknown = JSON.parse(text.slice(start))
    return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined
  } catch {
    return undefined
  }
}

const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value)

function toHelperOcr(parsed: Record<string, unknown>, options: WindowsOcrOptions): WindowsOcr {
  const { width, height } = parsed
  if (!finite(width) || !finite(height) || width <= 0 || height <= 0 || !Array.isArray(parsed.lines)) {
    throw new HelperFailure('ocr_failed', 'Windows OCR returned JSON without an image size and lines')
  }
  const lines: HelperOcrLine[] = []
  for (const entry of parsed.lines as unknown[]) {
    const line = entry as { text?: unknown; confidence?: unknown; box?: Record<string, unknown> } | null
    const box = line?.box
    if (typeof line?.text !== 'string' || !box || ![box.x, box.y, box.w, box.h].every(finite)) continue
    lines.push({
      text: line.text,
      // Windows.Media.Ocr has no confidence; the script says 1, and so does anything that left it out.
      confidence: finite(line.confidence) ? line.confidence : 1,
      box: { x: box.x as number, y: box.y as number, w: box.w as number, h: box.h as number },
    })
  }
  const scale = options.scale && options.scale > 0
    ? options.scale
    : options.bounds && options.bounds.width > 0 ? width / options.bounds.width : undefined
  return {
    width,
    height,
    ...(scale !== undefined ? { scale } : {}),
    lines,
    ...(finite(parsed.ocrMs) ? { ocrMs: parsed.ocrMs } : {}),
    ...(typeof parsed.language === 'string' && parsed.language ? { language: parsed.language } : {}),
  }
}
