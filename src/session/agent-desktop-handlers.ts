/**
 * v7.5 "agent desktop" tools: read_window_text, click_text (R2) and wait_for_window (R7).
 * v7.6 adds wait_for_text and wait_for_stable (R3): wait on what a window says or shows instead of
 * sleeping and taking screenshots.
 *
 * Unreal and Blender draw their own UI, so their accessibility trees are nearly empty
 * and an agent was left with screenshots and pixel guesses. read_window_text returns
 * the window's text with boxes from Apple's on-device Vision OCR — a few dozen tokens
 * instead of an image — and click_text clicks a piece of text by what it says.
 */

import { createHash } from 'node:crypto'
import type { NativeModule, WindowRecord } from '../native.js'
import { errJson, okJson, platformUnsupported, type ToolResult } from '../result.js'
import { StructuredToolError } from './errors.js'
import type { InputHandler } from './input-handlers.js'
import { HelperFailure, type HelperOcr, type MacosHelper } from './macos-helper.js'
import type { TargetStateController } from './target-state.js'
import { listClassifiedWindows, resolveAppWindow, titleMatches, type WindowKind } from './window-select.js'
import { SCREEN_TEXT_UNTRUSTED } from './untrusted.js'

export const AGENT_DESKTOP_TOOLS = new Set(['read_window_text', 'click_text', 'click_menu', 'read_tooltips', 'wait_for_window', 'wait_for_text', 'wait_for_stable'])
export const WAIT_FOR_WINDOW_POLL_MS = 250
export const WAIT_FOR_TEXT_POLL_MS = 500
export const WAIT_FOR_TEXT_MIN_POLL_MS = 200
/** Every this many polls wait_for_text reads with accurate OCR, for text that fast recognition never reads (K8). */
export const WAIT_FOR_TEXT_ACCURATE_EVERY = 3
export const WAIT_FOR_STABLE_POLL_MS = 250
export const WAIT_FOR_STABLE_MIN_POLL_MS = 50
export const WAIT_FOR_STABLE_QUIET_MS = 800
/** Pixel width of the captures wait_for_stable compares: cheap, and any visible change alters the bytes. */
export const WAIT_FOR_STABLE_CAPTURE_WIDTH = 800
export const WAIT_MAX_TIMEOUT_MS = 120_000

export interface AgentDesktopContext {
  native: NativeModule
  targets: TargetStateController
  helper?: MacosHelper
  /**
   * 8.0 (Windows): OCR of a window through Windows.Media.Ocr, boxes in window-image pixels as the macOS helper gives
   * them. read_window_text, click_text and wait_for_text use it where there is no macOS helper.
   */
  windowsOcr?: (options: { windowId: number; region?: { x: number; y: number; width: number; height: number }; languages?: string[] }, signal?: AbortSignal) => Promise<HelperOcr>
  input?: InputHandler
  platform?: NodeJS.Platform
  signal?: AbortSignal
  sleepAbortable(milliseconds: number, signal?: AbortSignal): Promise<boolean>
  now?: () => number
  /**
   * 8.0: what appeared in a window since the action before (boxes in window points), once it has stopped changing;
   * undefined when nothing noted the window before that action (run_steps does, for a click_text step with `appeared`).
   */
  appearedIn?(windowId: number): Promise<{ changed: boolean; boxes: number[][] } | undefined>
}

export interface TextLine {
  text: string
  confidence: number
  /**
   * Window points from the window's top-left. Screen points (the space of left_click)
   * are the window's `bounds` origin plus this box; results carry that as `screen_origin`.
   */
  box: { x: number; y: number; w: number; h: number }
}

const round = (value: number) => Math.round(value)

/**
 * Map OCR boxes (image pixels) to window points. `scale` is image pixels per window
 * point (derived from the window's width when the helper does not report it).
 */
export function mapOcrLines(ocr: HelperOcr, bounds: { width: number }): TextLine[] {
  const scale = ocr.scale && ocr.scale > 0 ? ocr.scale : ocr.width / Math.max(1, bounds.width)
  return ocr.lines.map(line => {
    const x = line.box.x / scale
    const y = line.box.y / scale
    const w = line.box.w / scale
    const h = line.box.h / scale
    return {
      text: line.text,
      confidence: Math.round(line.confidence * 100) / 100,
      box: { x: round(x), y: round(y), w: round(w), h: round(h) },
    }
  })
}

export type TextMatchMode = 'exact' | 'contains' | 'regex'

export interface TextMatch {
  line: TextLine
  matched: string
  /** Screen point at the centre of the matched text. */
  point: { x: number; y: number }
}

export interface ScreenOrigin { x: number; y: number }

/**
 * 8.0 (T6): what OCR gets wrong in numbers, folded away: a comma between digits reads as a decimal point, and an O next
 * to a digit, a decimal point or a degree sign reads as zero (Blender's "1.000" came back "1,000", "0°" as "O°"). Each
 * replacement keeps the length, so character offsets into the original text stay valid.
 */
export function digitTolerant(text: string): string {
  return text.replace(/(?<=\d),(?=\d)/g, '.').replace(/[Oo](?=[\d.,°%])|(?<=[\d.,])[Oo]/g, '0')
}

/** A line's words without the symbols at either end (an icon read as "•", "*" or "&"), and where they start. */
export function textCore(text: string): { text: string; start: number } {
  const lead = /^[^\p{L}\p{N}]*/u.exec(text)?.[0].length ?? 0
  const core = text.slice(lead).replace(/[^\p{L}\p{N}]+$/u, '')
  return { text: core, start: lead }
}

/** A label the app cut short: it ends in an ellipsis. */
export const cutShort = (text: string): boolean => /(\.{2,}|…)\s*$/.test(text)

/**
 * 8.0: among several lines that contain the text, the one that IS the text ("Crease", not "Crease Polish"). Used when
 * the caller did not say which match it wants. Returns the index into `matches`, or 0.
 */
export function preferWhole(matches: readonly TextMatch[], query: string): number {
  const needle = textCore(query.trim().toLowerCase()).text
  if (!needle) return 0
  const whole = matches.findIndex(match => textCore(match.line.text.toLowerCase()).text === needle)
  return whole >= 0 ? whole : 0
}

/** For a text_not_found reply: the lines that contain the text, which is usually where a near miss is. */
export function similarLines(lines: readonly TextLine[], query: string): string[] {
  const needle = (textCore(query).text || query).toLowerCase()
  return lines.filter(line => line.text.toLowerCase().includes(needle)).slice(0, 10).map(line => line.text)
}

/**
 * Find `query` in OCR lines, in reading order (top to bottom, then left to right).
 * For a match inside a longer line, the click point is estimated from the
 * character offsets: Vision gives one box per line, and text is close to
 * proportional across a line for this purpose. `origin` is the window's screen
 * origin; the returned point is in screen points.
 */
export function findText(
  lines: readonly TextLine[], query: string, mode: TextMatchMode, origin: ScreenOrigin = { x: 0, y: 0 },
): TextMatch[] {
  const matches: TextMatch[] = []
  const pattern = mode === 'regex' ? new RegExp(query, 'i') : undefined
  // 8.0 (T6): a query with a digit tolerates OCR's misreads in numbers, on both sides, so "1.000" finds "1,000".
  const fold = mode !== 'regex' && /\d/.test(query) ? digitTolerant : (text: string) => text
  const needle = fold(query.trim().toLowerCase())
  // 8.0: an icon beside a label is read as a glyph ("• Object Mode" in Blender's mode pie), so exact compares the
  // words, without symbols at either end, on both sides.
  const needleCore = textCore(needle).text || needle
  for (const line of lines) {
    let start = -1
    let length = 0
    if (mode === 'exact') {
      // Fold first (it reads the "°" after an O), then drop the end symbols; both keep offsets into the line.
      const core = textCore(fold(line.text.toLowerCase()))
      if (core.text && core.text === needleCore) { start = core.start; length = core.text.length }
      // 8.0: a label cut short on screen ("Clay St..." under a brush thumbnail) is the name it starts.
      else if (cutShort(line.text) && core.text.length >= 4 && needleCore.startsWith(core.text)) { start = core.start; length = core.text.length }
    } else if (mode === 'contains') {
      start = fold(line.text.toLowerCase()).indexOf(needle)
      length = needle.length
    } else {
      const found = pattern!.exec(line.text)
      if (found) { start = found.index; length = found[0].length }
    }
    if (start < 0) continue
    const total = Math.max(1, line.text.length)
    const left = origin.x + line.box.x + line.box.w * (start / total)
    const width = line.box.w * (Math.max(1, length) / total)
    matches.push({
      line,
      matched: line.text.slice(start, start + length),
      point: { x: round(left + width / 2), y: round(origin.y + line.box.y + line.box.h / 2) },
    })
  }
  return matches.sort((a, b) => {
    const rowA = Math.round(a.line.box.y / 8)
    const rowB = Math.round(b.line.box.y / 8)
    return rowA !== rowB ? rowA - rowB : a.line.box.x - b.line.box.x
  })
}

export function targetWindow(args: Record<string, unknown>, context: Pick<AgentDesktopContext, "native" | "targets">): WindowRecord {
  const native = context.native
  if (typeof args.target_window_id === 'number') {
    const window = native.getWindow(args.target_window_id)
    if (!window) throw new StructuredToolError('window not found', { error: 'window_not_found', target_window_id: args.target_window_id })
    return window
  }
  if (typeof args.target_app === 'string' && args.target_app) {
    const title = typeof args.target_title === 'string' && args.target_title ? args.target_title : undefined
    const window = resolveAppWindow(native, args.target_app, title)
    if (!window) {
      throw new StructuredToolError('no on-screen window', {
        error: 'window_not_found', target_app: args.target_app,
        remediation: ['The app has no on-screen window: open one, unhide the app, or wait_for_window first.'],
      })
    }
    return window
  }
  const remembered = context.targets.observationWindow()
  const window = remembered !== undefined ? native.getWindow(remembered) : null
  if (!window) {
    throw new StructuredToolError('target required', {
      error: 'target_required', remediation: ['Pass target_app (bundle ID) or target_window_id.'],
    })
  }
  return window
}

/** 8.0: the tools that read text on Windows too. */
const WINDOWS_OCR_TOOLS = new Set(['read_window_text', 'click_text', 'wait_for_text'])

/** The platform and helper checks every tool that reads window pixels needs. */
function preflight(tool: string, context: AgentDesktopContext): ToolResult | undefined {
  // 8.0: on Windows the OCR tools read through Windows.Media.Ocr (wait_for_stable and the rest stay macOS-only).
  if ((context.platform ?? process.platform) === 'win32' && context.windowsOcr && WINDOWS_OCR_TOOLS.has(tool)) return undefined
  if ((context.platform ?? process.platform) !== 'darwin') {
    return platformUnsupported(tool, 'macOS (Vision OCR / ScreenCaptureKit)',
      'Use screenshot or zoom and read the image, or get_ui_tree/find_element where the app exposes accessibility.')
  }
  if (!context.helper) {
    return errJson({ error: 'helper_unavailable', tool, remediation: ['The macOS agent helper is not configured for this session.'] })
  }
  return undefined
}

/** A helper failure as a structured result with the fix; anything else is rethrown. */
function helperFailureResult(tool: string, error: unknown): ToolResult {
  if (!(error instanceof HelperFailure)) throw error
  return errJson({
    error: error.code === 'helper_unavailable' ? 'helper_unavailable' : tool === 'wait_for_stable' ? 'capture_failed' : 'ocr_failed',
    code: error.code, message: error.message, tool,
    remediation: error.code === 'screen_recording_denied'
      ? ['Enable your agent host in System Settings > Privacy & Security > Screen & System Audio Recording, then restart it.']
      : error.code === 'sck_unavailable'
        ? ['Window capture needs macOS 14 or later; use screenshot/zoom instead.']
        : error.code === 'ocr_unavailable'
          ? ['Windows OCR needs a language with Optical character recognition: Settings > Time & language > Language & region, add one, then retry; or use screenshot and zoom.']
          : ['Run doctor for the agent_helper check.'],
  })
}

const regionArg = (args: Record<string, unknown>) =>
  Array.isArray(args.region) && args.region.length === 4
    ? { x: Number(args.region[0]), y: Number(args.region[1]), width: Number(args.region[2]), height: Number(args.region[3]) }
    : undefined

async function ocrWindow(
  tool: string,
  args: Record<string, unknown>,
  context: AgentDesktopContext,
  fast: boolean = args.fast === true,
): Promise<{ window: WindowRecord; lines: TextLine[]; ocrMs?: number } | ToolResult> {
  const blocked = preflight(tool, context)
  if (blocked) return blocked
  const window = targetWindow(args, context)
  const region = regionArg(args)
  const languages = Array.isArray(args.languages) ? (args.languages as unknown[]).filter((v): v is string => typeof v === 'string') : undefined
  let ocr: HelperOcr
  try {
    ocr = context.helper
      ? await context.helper.ocr({ windowId: window.windowId, region, languages, fast }, context.signal)
      : await context.windowsOcr!({ windowId: window.windowId, ...(region ? { region } : {}), ...(languages ? { languages } : {}) }, context.signal)
  } catch (error) {
    return helperFailureResult(tool, error)
  }
  const minConfidence = typeof args.min_confidence === 'number' ? args.min_confidence : 0
  const lines = mapOcrLines(ocr, window.bounds).filter(line => line.confidence >= minConfidence)
  return { window, lines, ...(ocr.ocrMs !== undefined ? { ocrMs: ocr.ocrMs } : {}) }
}

/**
 * 8.0 (v8 plan 29c): read a large window again in overlapping tiles at full resolution. Vision misses small text in a
 * whole-window read (seen in Blender: a menu item and a panel label at 11 px); in a tile the same text is larger
 * relative to the image. Only on a miss, and only for windows big enough to gain. Boxes come back in window points.
 */
export async function ocrTiles(args: Record<string, unknown>, context: AgentDesktopContext, window: WindowRecord): Promise<TextLine[] | undefined> {
  const { width, height } = window.bounds
  if (!context.helper || width * height < 640 * 400) return undefined
  const columns = Math.min(4, Math.max(2, Math.ceil(width / 800)))
  const rows = Math.min(4, Math.max(2, Math.ceil(height / 600)))
  const tileW = width / columns, tileH = height / rows, pad = 24
  const languages = Array.isArray(args.languages) ? (args.languages as unknown[]).filter((v): v is string => typeof v === 'string') : undefined
  const minConfidence = typeof args.min_confidence === 'number' ? args.min_confidence : 0
  const lines: TextLine[] = []
  for (let row = 0; row < rows; row++) {
    for (let column = 0; column < columns; column++) {
      if (context.signal?.aborted) return undefined
      const x = Math.max(0, column * tileW - pad), y = Math.max(0, row * tileH - pad)
      const region = { x, y, width: Math.min(width - x, tileW + 2 * pad), height: Math.min(height - y, tileH + 2 * pad) }
      let ocr: HelperOcr
      try { ocr = await context.helper.ocr({ windowId: window.windowId, region, languages, fast: false }, context.signal) } catch { return undefined }
      for (const line of mapOcrLines(ocr, window.bounds)) {
        if (line.confidence < minConfidence) continue
        // A line read twice where tiles overlap is kept once.
        const cx = line.box.x + line.box.w / 2, cy = line.box.y + line.box.h / 2
        const twin = lines.some(seen => seen.text === line.text
          && Math.abs(seen.box.x + seen.box.w / 2 - cx) <= Math.max(6, line.box.h) && Math.abs(seen.box.y + seen.box.h / 2 - cy) <= Math.max(4, line.box.h / 2))
        if (!twin) lines.push(line)
      }
    }
  }
  return lines
}

const windowSummary = (window: WindowRecord) => ({
  windowId: window.windowId, bundleId: window.bundleId, title: window.title, bounds: window.bounds,
})

/** Screen = this origin + a line's `box`. */
const screenOrigin = (window: WindowRecord): ScreenOrigin => ({ x: window.bounds.x, y: window.bounds.y })

const clampMs = (value: unknown, fallback: number, min: number, max: number) =>
  Math.min(max, Math.max(min, typeof value === 'number' && Number.isFinite(value) ? value : fallback))

/** Sleep out the rest of a poll interval; true when the wait was cancelled. */
async function pace(
  context: AgentDesktopContext, pollMs: number, pollStarted: number, waitedMs: number, timeoutMs: number,
): Promise<boolean> {
  const now = context.now ?? Date.now
  const remaining = Math.max(1, timeoutMs - waitedMs)
  const delay = Math.min(remaining, Math.max(0, pollMs - (now() - pollStarted)))
  if (delay <= 0) return context.signal?.aborted === true
  const cancelled = await context.sleepAbortable(delay, context.signal)
  return cancelled || context.signal?.aborted === true
}

async function waitForText(args: Record<string, unknown>, context: AgentDesktopContext): Promise<ToolResult> {
  if (typeof args.text !== 'string' || args.text.length === 0) throw new Error('Invalid text: expected a non-empty string')
  const text = args.text
  const mode: TextMatchMode = args.match === 'exact' || args.match === 'regex' ? args.match : 'contains'
  if (mode === 'regex') {
    try { new RegExp(text) } catch (error) {
      return errJson({ error: 'invalid_regex', text, message: (error as Error).message })
    }
  }
  const gone = args.gone === true
  const timeoutMs = clampMs(args.timeout_ms, 10_000, 0, WAIT_MAX_TIMEOUT_MS)
  const pollMs = clampMs(args.poll_ms, WAIT_FOR_TEXT_POLL_MS, WAIT_FOR_TEXT_MIN_POLL_MS, WAIT_MAX_TIMEOUT_MS)
  const now = context.now ?? Date.now
  const started = now()
  // 7.7.0 (K8): polls read with fast OCR, about half the time of accurate, and a poll that would end the wait is read
  // again with accurate OCR before it counts: fast recognition misses 18-30% of lines, so on its own it would report
  // text gone that is still there. Every third poll, and the last before the timeout, is accurate, so text fast
  // recognition never reads is still found. fast: true reads fast throughout; fast: false reads accurate throughout,
  // as before 7.7.
  const recognition = args.fast === true ? 'fast' : args.fast === false ? 'accurate' : 'mixed'
  const reads = { fast: 0, accurate: 0 }
  let polls = 0
  let lastWindow: WindowRecord | undefined
  const windowGone = () =>
    okJson({ gone: true, waitedMs: now() - started, polls, reads, window: lastWindow ? windowSummary(lastWindow) : null, windowGone: true })
  // One OCR read; undefined when the window went while waiting for the text to go (a window that is gone has no text).
  const read = async (fast: boolean): Promise<Awaited<ReturnType<typeof ocrWindow>> | undefined> => {
    try {
      const result = await ocrWindow('wait_for_text', args, context, fast)
      reads[fast ? 'fast' : 'accurate']++
      return result
    } catch (error) {
      if (gone && error instanceof StructuredToolError && error.details?.error === 'window_not_found') return undefined
      throw error
    }
  }
  const ends = (matches: number) => gone ? matches === 0 : matches > 0
  for (;;) {
    const pollStarted = now()
    polls++
    const lastPoll = pollStarted - started + pollMs >= timeoutMs
    const accurateTurn = recognition === 'accurate' || (recognition === 'mixed' && (lastPoll || polls % WAIT_FOR_TEXT_ACCURATE_EVERY === 0))
    let result = await read(recognition === 'fast' || !accurateTurn)
    if (!result) return windowGone()
    if ('content' in result) return result
    lastWindow = result.window
    let matches = findText(result.lines, text, mode, screenOrigin(result.window))
    if (ends(matches.length) && recognition === 'mixed' && !accurateTurn) {
      result = await read(false)
      if (!result) return windowGone()
      if ('content' in result) return result
      lastWindow = result.window
      matches = findText(result.lines, text, mode, screenOrigin(result.window))
    }
    const seen = result.lines.map(line => line.text)
    const waitedMs = now() - started
    if (!gone && matches.length > 0) {
      const first = matches[0]
      return okJson({
        found: true, waitedMs, polls, reads,
        match: { text: first.line.text, matched: first.matched, confidence: first.line.confidence, box: first.line.box, screen: first.point },
        matches: matches.length,
        window: windowSummary(result.window),
        screen_origin: screenOrigin(result.window),
        untrusted: SCREEN_TEXT_UNTRUSTED,
      })
    }
    if (gone && matches.length === 0) return okJson({ gone: true, waitedMs, polls, reads, window: windowSummary(result.window) })
    if (waitedMs >= timeoutMs && !gone && !regionArg(args)) {
      // 8.0: one read in tiles before giving up, for small text a whole-window read misses.
      const more = await ocrTiles(args, context, result.window)
      const tiledMatches = more ? findText(more, text, mode, screenOrigin(result.window)) : []
      if (tiledMatches.length > 0) {
        const first = tiledMatches[0]
        return okJson({
          found: true, waitedMs: now() - started, polls, reads, read: 'tiles',
          match: { text: first.line.text, matched: first.matched, confidence: first.line.confidence, box: first.line.box, screen: first.point },
          matches: tiledMatches.length,
          window: windowSummary(result.window),
          screen_origin: screenOrigin(result.window),
          untrusted: SCREEN_TEXT_UNTRUSTED,
        })
      }
    }
    if (waitedMs >= timeoutMs) {
      return errJson({
        error: 'timeout', waitedMs, polls, reads, text, match: mode, gone,
        window: windowSummary(result.window),
        // What the last poll read, so the caller can see how the text was read instead.
        seen: seen.slice(0, 20), ...(seen.length > 20 ? { seenTruncated: seen.length - 20 } : {}),
        untrusted: SCREEN_TEXT_UNTRUSTED,
      })
    }
    if (await pace(context, pollMs, pollStarted, waitedMs, timeoutMs)) return errJson({ error: 'cancelled', waitedMs: now() - started, polls })
  }
}

/** Lines in `after` that were not in `before` (same text, centre within a few points): what a menu or tooltip added. */
function addedLines(before: readonly TextLine[], after: readonly TextLine[]): TextLine[] {
  const centre = (line: TextLine) => [line.box.x + line.box.w / 2, line.box.y + line.box.h / 2]
  return after.filter(line => {
    const [x, y] = centre(line)
    return !before.some(seen => {
      const [sx, sy] = centre(seen)
      return seen.text === line.text && Math.abs(sx - x) <= 6 && Math.abs(sy - y) <= 6
    })
  })
}

/**
 * 8.0 (fish run, need 5): walk a menu an app draws itself. Open it (a key at the pointer, a click at a point, or a click
 * on text), then for each label find it by OCR among what appeared since the level before (so a word elsewhere in the
 * window, a header's "General", is never taken for the menu's), the nearest to where the menu opened; hover it (a
 * submenu opens on hover: the pointer moves along the row first, then down, so the submenu does not close on the way),
 * and click the last. A miss closes the menu with Escape and says what the menu showed.
 */
async function clickMenu(args: Record<string, unknown>, context: AgentDesktopContext): Promise<ToolResult> {
  const tool = 'click_menu'
  const path = Array.isArray(args.path) ? (args.path as unknown[]).filter((v): v is string => typeof v === 'string' && v.trim().length > 0).map(v => v.trim()) : []
  if (path.length === 0) throw new Error('Invalid path: expected the menu labels, outermost first')
  if (!context.input) return errJson({ error: 'input_unavailable', tool })
  const blocked = preflight(tool, context)
  if (blocked) return blocked
  let window = targetWindow(args, context)
  const target = { target_window_id: window.windowId, ...(args.focus_strategy !== undefined ? { focus_strategy: args.focus_strategy } : {}) }
  const hoverMs = clampMs(args.hover_ms, 350, 50, 2000)
  const read = async (): Promise<TextLine[] | ToolResult> => {
    const result = await ocrWindow(tool, { target_window_id: window.windowId, ...(Array.isArray(args.languages) ? { languages: args.languages } : {}) }, context)
    if ('content' in result) return result
    window = result.window
    return result.lines
  }
  const nearest = (matches: TextMatch[], to: { x: number; y: number }) =>
    matches.slice().sort((a, b) => Math.hypot(a.point.x - to.x, a.point.y - to.y) - Math.hypot(b.point.x - to.x, b.point.y - to.y))[0]
  let anchor = Array.isArray(args.at) && args.at.length === 2
    ? { x: Number(args.at[0]), y: Number(args.at[1]) }
    : { x: window.bounds.x + window.bounds.width / 2, y: window.bounds.y + window.bounds.height / 2 }
  const open = args.open && typeof args.open === 'object' ? args.open as { key?: unknown; click?: unknown; text?: unknown } : {}
  let before = await read()
  if (!Array.isArray(before)) return before
  if (typeof open.text === 'string' && open.text) {
    const match = nearest(findText(before, open.text, 'exact', screenOrigin(window)).concat(findText(before, open.text, 'contains', screenOrigin(window))), anchor)
    if (!match) return errJson({ error: 'text_not_found', tool, text: open.text, seen: before.slice(0, 40).map(l => l.text), untrusted: SCREEN_TEXT_UNTRUSTED })
    await context.input.clickAt({ ...match.point, screen: true }, 'left', 1, tool, { ...args, ...target })
    anchor = match.point
  } else if (Array.isArray(open.click) && open.click.length === 2) {
    anchor = { x: Number(open.click[0]), y: Number(open.click[1]) }
    await context.input.clickAt({ ...anchor, screen: true }, 'left', 1, tool, { ...args, ...target })
  } else {
    await context.input.handle('mouse_move', { coordinate: [anchor.x, anchor.y], ...target }, context.signal)
    if (typeof open.key === 'string' && open.key) await context.input.handle('key', { text: open.key, ...target }, context.signal)
  }
  if (await context.sleepAbortable(hoverMs, context.signal)) return errJson({ error: 'cancelled', tool })
  const walked: Array<{ label: string; matched: string; screen: { x: number; y: number } }> = []
  for (const [index, label] of path.entries()) {
    let after = await read()
    if (!Array.isArray(after)) return after
    let fresh = addedLines(before, after)
    const pick = (lines: TextLine[]) => {
      const exact = findText(lines, label, 'exact', screenOrigin(window))
      return nearest(exact.length ? exact : findText(lines, label, 'contains', screenOrigin(window)), anchor)
    }
    let chosen = pick(fresh)
    if (!chosen) {
      // small menu text a whole-window read missed: read in tiles, and still only what is new
      const tiled = await ocrTiles(args, context, window)
      if (tiled) { after = tiled; fresh = addedLines(before, tiled); chosen = pick(fresh) }
    }
    if (!chosen) {
      try { await context.input.handle('key', { text: 'escape', ...target }, context.signal) } catch { /* the menu may already be gone */ }
      return errJson({
        error: 'menu_item_not_found', tool, label, step: index, path, walked,
        appeared: fresh.slice(0, 30).map(line => line.text),
        similar: similarLines(fresh.length ? fresh : after, label),
        message: fresh.length ? `"${label}" was not among what the menu showed; the menu was closed.` : 'Nothing new appeared: the menu did not open (or closed). Check open and at.',
        untrusted: SCREEN_TEXT_UNTRUSTED,
      })
    }
    const point = chosen.point
    const last = index === path.length - 1
    if (last) {
      await context.input.clickAt({ ...point, screen: true }, 'left', 1, tool, { ...args, ...target })
    } else {
      await context.input.handle('mouse_move', { coordinate: [point.x, anchor.y], ...target }, context.signal)
      if (await context.sleepAbortable(80, context.signal)) return errJson({ error: 'cancelled', tool })
      await context.input.handle('mouse_move', { coordinate: [point.x, point.y], ...target }, context.signal)
      if (await context.sleepAbortable(hoverMs, context.signal)) return errJson({ error: 'cancelled', tool })
    }
    walked.push({ label, matched: chosen.line.text, screen: point })
    before = after
    anchor = point
  }
  return okJson({ clicked: path[path.length - 1], path: walked, window: windowSummary(window), untrusted: SCREEN_TEXT_UNTRUSTED })
}

/**
 * 8.0 (fish run, need 8): name icon-only controls by their tooltips. For each point: move there, read the area around
 * it at once (before a tooltip shows), wait, read it again; the lines that appeared are the tooltip.
 */
async function readTooltips(args: Record<string, unknown>, context: AgentDesktopContext): Promise<ToolResult> {
  const tool = 'read_tooltips'
  const points = Array.isArray(args.points) ? (args.points as unknown[]).filter((p): p is number[] => Array.isArray(p) && p.length >= 2) : []
  if (points.length === 0) throw new Error('Invalid points: expected [x, y] screen points')
  if (!context.input) return errJson({ error: 'input_unavailable', tool })
  const blocked = preflight(tool, context)
  if (blocked) return blocked
  const window = targetWindow(args, context)
  const waitMs = clampMs(args.wait_ms, 900, 100, 5000)
  const tips: Array<{ point: number[]; text: string; lines: string[] }> = []
  for (const [x, y] of points) {
    // the area a tooltip appears in: around and below the pointer, in window points, inside the window
    const wx = x - window.bounds.x, wy = y - window.bounds.y
    const rx = Math.max(0, wx - 260), ry = Math.max(0, wy - 60)
    const region = [rx, ry, Math.min(window.bounds.width - rx, 560), Math.min(window.bounds.height - ry, 260)]
    await context.input.handle('mouse_move', { coordinate: [x, y], target_window_id: window.windowId }, context.signal)
    // the same (accurate) recognition both times, so a line read twice is not mistaken for a new one
    const quick = await ocrWindow(tool, { target_window_id: window.windowId, region }, context, false)
    if ('content' in quick) return quick
    if (await context.sleepAbortable(waitMs, context.signal)) return errJson({ error: 'cancelled', tool })
    const later = await ocrWindow(tool, { target_window_id: window.windowId, region }, context, false)
    if ('content' in later) return later
    const lines = addedLines(quick.lines, later.lines).map(line => line.text)
    tips.push({ point: [x, y], text: lines.join(' ').trim(), lines })
  }
  return okJson({ tooltips: tips, window: windowSummary(window), untrusted: SCREEN_TEXT_UNTRUSTED })
}

async function waitForStable(args: Record<string, unknown>, context: AgentDesktopContext): Promise<ToolResult> {
  const blocked = preflight('wait_for_stable', context)
  if (blocked) return blocked
  const helper = context.helper!
  const window = targetWindow(args, context)
  const region = regionArg(args)
  const timeoutMs = clampMs(args.timeout_ms, 10_000, 0, WAIT_MAX_TIMEOUT_MS)
  const quietMs = clampMs(args.quiet_ms, WAIT_FOR_STABLE_QUIET_MS, 0, WAIT_MAX_TIMEOUT_MS)
  const pollMs = clampMs(args.poll_ms, WAIT_FOR_STABLE_POLL_MS, WAIT_FOR_STABLE_MIN_POLL_MS, WAIT_MAX_TIMEOUT_MS)
  const now = context.now ?? Date.now
  const started = now()
  let polls = 0
  let changes = 0
  let lastHash: string | undefined
  let stableSince = started
  let regionApplied: boolean | undefined
  for (;;) {
    const pollStarted = now()
    polls++
    let hash: string
    try {
      const capture = await helper.capture({
        windowId: window.windowId, width: WAIT_FOR_STABLE_CAPTURE_WIDTH, format: 'jpeg', quality: 50, ...(region ? { region } : {}),
      }, context.signal)
      // The helper hashes the encoded image; hash the bytes ourselves if it did not say.
      hash = capture.hash || createHash('sha256').update(capture.data).digest('hex').slice(0, 16)
      if (region) regionApplied = capture.region !== undefined
    } catch (error) {
      if (context.signal?.aborted) return errJson({ error: 'cancelled', waitedMs: now() - started, polls, changes })
      return helperFailureResult('wait_for_stable', error)
    }
    const at = now()
    // Quiet time starts at the first capture (not at the call: the first capture can take seconds when the helper
    // compiles), and "stable" needs two captures to compare.
    if (lastHash === undefined) stableSince = at
    else if (hash !== lastHash) { changes++; stableSince = at }
    lastHash = hash
    const waitedMs = at - started
    const quietFor = at - stableSince
    const summary = {
      waitedMs, polls, hash, window: windowSummary(window),
      ...(region ? { region: [region.x, region.y, region.width, region.height], regionApplied: regionApplied === true } : {}),
    }
    // quiet_ms 0 means "one capture and its hash"; anything longer needs a second capture to compare.
    if ((polls >= 2 || quietMs === 0) && quietFor >= quietMs) return okJson({ stable: true, quietMs: quietFor, changes, ...summary })
    if (waitedMs >= timeoutMs) {
      return errJson({ error: 'timeout', changes, quietMs: quietFor, wantedQuietMs: quietMs, ...summary })
    }
    if (await pace(context, pollMs, pollStarted, waitedMs, timeoutMs)) {
      return errJson({ error: 'cancelled', waitedMs: now() - started, polls, changes })
    }
  }
}

export async function handleAgentDesktopTool(
  tool: string,
  args: Record<string, unknown>,
  context: AgentDesktopContext,
): Promise<ToolResult | undefined> {
  if (!AGENT_DESKTOP_TOOLS.has(tool)) return undefined

  if (tool === 'read_window_text') {
    const result = await ocrWindow(tool, args, context)
    if ('content' in result) return result
    return okJson({
      window: windowSummary(result.window),
      // screen = screen_origin + a line's box (the window's bounds origin).
      screen_origin: screenOrigin(result.window),
      count: result.lines.length,
      lines: result.lines,
      ...(result.ocrMs !== undefined ? { ocrMs: result.ocrMs } : {}),
      untrusted: SCREEN_TEXT_UNTRUSTED,
    })
  }

  if (tool === 'click_text') {
    if (typeof args.text !== 'string' || args.text.length === 0) throw new Error('Invalid text: expected a non-empty string')
    const mode: TextMatchMode = args.match === 'exact' || args.match === 'regex' ? args.match : 'contains'
    if (mode === 'regex') {
      try { new RegExp(args.text) } catch (error) {
        return errJson({ error: 'invalid_regex', text: args.text, message: (error as Error).message })
      }
    }
    if (!context.input) return errJson({ error: 'input_unavailable', tool })
    // 8.0: `appeared` reads only what showed up since the step before (a menu that just opened), after it settled, so
    // the same word elsewhere in the window (a viewport's own label) is not clicked instead.
    let appeared: { changed: boolean; boxes: number[][] } | undefined
    if (args.appeared === true) {
      let window: WindowRecord
      try { window = targetWindow(args, context) } catch (error) { return errJson((error as { data?: Record<string, unknown> }).data ?? { error: 'window_not_found' }) }
      appeared = await context.appearedIn?.(window.windowId)
      if (!appeared) {
        return errJson({
          error: 'no_baseline', tool, text: args.text,
          message: 'appeared needs the window as it was before the action that opened the menu: make this a run_steps step right after that action.',
        })
      }
    }
    const result = await ocrWindow(tool, args, context)
    if ('content' in result) return result
    const lines = appeared
      ? result.lines.filter(line => {
          const cx = line.box.x + line.box.w / 2, cy = line.box.y + line.box.h / 2
          return appeared.boxes.some(box => cx >= box[0] - 8 && cx <= box[0] + box[2] + 8 && cy >= box[1] - 8 && cy <= box[1] + box[3] + 8)
        })
      : result.lines
    let matches = findText(lines, args.text, mode, screenOrigin(result.window))
    const nth = typeof args.nth === 'number' && args.nth >= 1 ? Math.floor(args.nth) : 1
    let tiled = false
    if (matches.length < nth && !appeared && !regionArg(args)) {
      const more = await ocrTiles(args, context, result.window)
      const again = more ? findText(more, args.text, mode, screenOrigin(result.window)) : []
      if (again.length >= nth) { matches = again; tiled = true }
    }
    if (matches.length < nth) {
      return errJson({
        error: 'text_not_found', text: args.text, match: mode, nth, matches: matches.length,
        ...(appeared ? { appeared: { changed: appeared.changed, boxes: appeared.boxes, lines: lines.length } } : {}),
        window: windowSummary(result.window),
        // 8.0: the near misses first; the first 40 lines alone hid "• Object Mode" from a search for "Object Mode".
        similar: similarLines(result.lines, args.text),
        seen: result.lines.slice(0, 40).map(line => line.text),
        remediation: ['Check `similar` and `seen` for how the text was read; try match "contains" or "regex", or read_window_text with a region.'],
        untrusted: SCREEN_TEXT_UNTRUSTED,
      })
    }
    // 8.0: with no nth, a line that is exactly the text wins over a longer one that contains it.
    const chosen = typeof args.nth !== 'number' && mode === 'contains' ? matches[preferWhole(matches, args.text)] : matches[nth - 1]
    const button = args.button === 'right' ? 'right' : 'left'
    const count = typeof args.click_count === 'number' ? Math.min(3, Math.max(1, Math.floor(args.click_count))) : 1
    // Click the window the text was read from, whatever chose it.
    const clickArgs = { ...args, target_window_id: result.window.windowId }
    const clicked = await context.input.clickAt({ ...chosen.point, screen: true }, button, count, 'click_text', clickArgs)
    const message = clicked.content.find(part => part.type === 'text')
    return okJson({
      clicked: {
        text: chosen.line.text, matched: chosen.matched, confidence: chosen.line.confidence,
        screen: chosen.point, box: chosen.line.box,
      },
      matches: matches.length,
      ...(tiled ? { read: 'tiles' } : {}),
      window: windowSummary(result.window),
      result: message && message.type === 'text' ? message.text : 'Clicked',
      untrusted: SCREEN_TEXT_UNTRUSTED,
    })
  }

  if (tool === 'click_menu') return clickMenu(args, context)
  if (tool === 'read_tooltips') return readTooltips(args, context)
  if (tool === 'wait_for_text') return waitForText(args, context)
  if (tool === 'wait_for_stable') return waitForStable(args, context)

  // wait_for_window
  if (typeof args.target_app !== 'string' || !args.target_app) throw new Error('Invalid target_app: expected a bundle ID or process name')
  const app = args.target_app
  const kind = typeof args.kind === 'string' ? args.kind as WindowKind : undefined
  const title = typeof args.title === 'string' && args.title ? args.title : undefined
  const gone = args.gone === true
  const timeoutMs = Math.min(120_000, Math.max(0, typeof args.timeout_ms === 'number' ? args.timeout_ms : 10_000))
  const now = context.now ?? Date.now
  const started = now()
  // AX subroles only change dialog/panel/document labels; skip the AX round trip otherwise.
  const useAx = kind === 'dialog' || kind === 'panel' || kind === 'document'
  let polls = 0
  for (;;) {
    polls++
    const windows = listClassifiedWindows(context.native, app, { ax: useAx })
    const match = windows.find(window => (!kind || window.kind === kind) && (!title || titleMatches(window, title)))
    const waitedMs = now() - started
    if (!gone && match) {
      return okJson({
        found: true, waitedMs, polls,
        window: { windowId: match.windowId, kind: match.kind, title: match.title, bounds: match.bounds, kindSource: match.kindSource },
      })
    }
    if (gone && !match) return okJson({ gone: true, waitedMs, polls })
    if (waitedMs >= timeoutMs) {
      return errJson({
        error: 'timeout', waitedMs, polls, target_app: app, kind: kind ?? null, title: title ?? null, gone,
        windows: windows.slice(0, 20).map(window => ({ windowId: window.windowId, kind: window.kind, title: window.title })),
      })
    }
    const cancelled = await context.sleepAbortable(Math.min(WAIT_FOR_WINDOW_POLL_MS, Math.max(1, timeoutMs - waitedMs)), context.signal)
    if (cancelled || context.signal?.aborted) return errJson({ error: 'cancelled', waitedMs: now() - started, polls })
  }
}
