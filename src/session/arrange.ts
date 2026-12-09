/**
 * 8.0 (docs/specs/v8/arrange-windows.md W1, W2): where each window of a layout goes, and named layouts on disk.
 * Pure functions here; the tool (`arrange_windows` in session.ts) finds the windows, sets the frames through the
 * native `setWindowFrame` and reads them back.
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

export interface Rect { x: number; y: number; width: number; height: number }
export interface DisplayArea extends Rect {
  displayId: number
  work: Rect
  main: boolean
  builtIn: boolean | null
  name?: string | null
}
export type WindowState = 'normal' | 'minimized' | 'maximized' | 'fullscreen'
export interface LayoutEntry {
  window_id?: number
  app?: string
  title?: string
  nth?: number
  display?: number | string
  place?: string | number[]
  frame?: number[]
  state?: WindowState
  focus?: boolean
}
export interface ListedWindow { windowId: number; bundleId: string | null; title: string | null; bounds: Rect; displayName?: string }

/** Presets as fractions of a display's work area: [x, y, width, height]. */
export const PLACES: Record<string, [number, number, number, number]> = {
  fill: [0, 0, 1, 1],
  'left-half': [0, 0, 0.5, 1], 'right-half': [0.5, 0, 0.5, 1],
  'top-half': [0, 0, 1, 0.5], 'bottom-half': [0, 0.5, 1, 0.5],
  'left-third': [0, 0, 1 / 3, 1], 'center-third': [1 / 3, 0, 1 / 3, 1], 'right-third': [2 / 3, 0, 1 / 3, 1],
  'left-two-thirds': [0, 0, 2 / 3, 1], 'right-two-thirds': [1 / 3, 0, 2 / 3, 1],
  'top-left': [0, 0, 0.5, 0.5], 'top-right': [0.5, 0, 0.5, 0.5],
  'bottom-left': [0, 0.5, 0.5, 0.5], 'bottom-right': [0.5, 0.5, 0.5, 0.5],
  center: [0.15, 0.1, 0.7, 0.8],
}
export const DISPLAY_NAMES = ['main', 'largest', 'smallest', 'built-in', 'external', 'pointer', 'current'] as const

const area = (rect: Rect) => rect.width * rect.height
const contains = (rect: Rect, x: number, y: number) => x >= rect.x && x < rect.x + rect.width && y >= rect.y && y < rect.y + rect.height
const centre = (rect: Rect) => ({ x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 })

/** The display a window is on: the one holding its centre, else the one it overlaps most. */
export function displayOf(frame: Rect, displays: DisplayArea[]): DisplayArea | undefined {
  const { x, y } = centre(frame)
  const holding = displays.find(display => contains(display, x, y))
  if (holding) return holding
  const overlap = (display: DisplayArea) => Math.max(0, Math.min(frame.x + frame.width, display.x + display.width) - Math.max(frame.x, display.x))
    * Math.max(0, Math.min(frame.y + frame.height, display.y + display.height) - Math.max(frame.y, display.y))
  return [...displays].sort((a, b) => overlap(b) - overlap(a))[0]
}

/**
 * The display an entry names: a display id, else an index into the list; or main, largest, smallest, built-in,
 * external (the largest one that is not built in), pointer, current (where the window is now; the default).
 */
export function pickDisplay(
  which: number | string | undefined, displays: DisplayArea[], context: { window?: Rect; pointer?: { x: number; y: number } },
): DisplayArea | { error: string } {
  if (!displays.length) return { error: 'No display is listed.' }
  const main = displays.find(display => display.main) ?? displays[0]
  const bySize = [...displays].sort((a, b) => area(b) - area(a))
  if (which === undefined || which === 'current') return (context.window && displayOf(context.window, displays)) ?? main
  if (typeof which === 'number') {
    return displays.find(display => display.displayId === which) ?? displays[which]
      ?? { error: `No display ${which}: there are ${displays.length} (ids ${displays.map(display => display.displayId).join(', ')}).` }
  }
  switch (which) {
    case 'main': return main
    case 'largest': return bySize[0]
    case 'smallest': return bySize[bySize.length - 1]
    case 'built-in': return displays.find(display => display.builtIn === true) ?? { error: 'No built-in display is connected.' }
    case 'external': return bySize.find(display => display.builtIn !== true) ?? { error: 'No external display is connected.' }
    case 'pointer': return (context.pointer && displays.find(display => contains(display, context.pointer!.x, context.pointer!.y))) ?? main
    default: return { error: `Unknown display "${which}": use an index, a display id, or ${DISPLAY_NAMES.join(', ')}.` }
  }
}

/** A frame from `place` (a preset or [x, y, w, h] fractions of the work area) with `gap` points between neighbours. */
export function placeFrame(place: string | number[], work: Rect, gap = 0): Rect | { error: string } {
  const fractions = typeof place === 'string' ? PLACES[place] : place.length === 4 ? place as [number, number, number, number] : undefined
  if (!fractions) return { error: `Unknown place "${String(place)}": use ${Object.keys(PLACES).join(', ')}, or [x, y, w, h] fractions of the work area.` }
  const [fx, fy, fw, fh] = fractions
  if ([fx, fy, fw, fh].some(value => !Number.isFinite(value) || value < 0 || value > 1) || fw === 0 || fh === 0 || fx + fw > 1.0001 || fy + fh > 1.0001) {
    return { error: 'Fractions must be from 0 to 1, with x + w and y + h at most 1.' }
  }
  // Half the gap on each inner edge and the whole gap on the outer edges, so neighbours end a gap apart.
  const left = fx === 0 ? gap : gap / 2, top = fy === 0 ? gap : gap / 2
  const right = fx + fw >= 0.9999 ? gap : gap / 2, bottom = fy + fh >= 0.9999 ? gap : gap / 2
  return {
    x: Math.round(work.x + work.width * fx + left),
    y: Math.round(work.y + work.height * fy + top),
    width: Math.max(1, Math.round(work.width * fw - left - right)),
    height: Math.max(1, Math.round(work.height * fh - top - bottom)),
  }
}

/** A title without a document's edit mark ("Untitled — Edited"), for matching saved layouts. */
export const plainTitle = (title: string | null | undefined): string => (title ?? '').replace(/\s+[—–-]\s+(Edited|Modified)$/i, '').trim()

/** The window an entry names: by id, else the nth (0 first) of the app's windows whose title contains `title`. */
export function findWindow(entry: Pick<LayoutEntry, 'window_id' | 'app' | 'title' | 'nth'>, windows: ListedWindow[]): ListedWindow | undefined {
  if (typeof entry.window_id === 'number') return windows.find(window => window.windowId === entry.window_id)
  if (!entry.app) return undefined
  const app = entry.app.toLowerCase()
  const title = entry.title ? plainTitle(entry.title).toLowerCase() : undefined
  const matching = windows.filter(window => (window.bundleId ?? '').toLowerCase() === app
    && (!title || plainTitle(window.title).toLowerCase().includes(title)))
  return matching[entry.nth ?? 0]
}

/** Compare what was asked with what was read back: within 2 points is verified. */
export function judge(asked: Rect | undefined, frame: Rect | null | undefined): { result: 'verified' | 'clamped'; detail?: string } {
  if (!asked || !frame) return { result: 'verified' }
  const off = (['x', 'y', 'width', 'height'] as const).filter(key => Math.abs(asked[key] - frame[key]) > 2)
  if (!off.length) return { result: 'verified' }
  const said = off.map(key => `${key} ${Math.round(frame[key])} (asked ${Math.round(asked[key])})`).join(', ')
  const sizeKept = off.some(key => key === 'width' || key === 'height')
  return { result: 'clamped', detail: `${sizeKept ? 'The app kept its own size limits' : 'The window manager placed it elsewhere'}: ${said}.` }
}

// ── Named layouts (W2) ──────────────────────────────────────────────────────

export interface SavedWindow { app: string; title: string; display: number; place: [number, number, number, number]; frame: [number, number, number, number]; state: WindowState }
export interface SavedLayout { name: string; saved_at: string; platform: NodeJS.Platform; displays: DisplayArea[]; windows: SavedWindow[] }

const LAYOUT_NAME = /^[\w][\w .-]{0,63}$/

export class LayoutStore {
  readonly directory: string
  constructor(directory = process.env.COMPUTER_USE_LAYOUT_DIR?.trim() || join(homedir(), '.computer-use-mcp', 'layouts')) {
    this.directory = directory
  }

  static validName(name: string): boolean { return LAYOUT_NAME.test(name) && !name.includes('..') }

  #path(name: string): string {
    if (!LayoutStore.validName(name)) throw new Error(`Invalid layout name "${name}": letters, digits, spaces, dots, dashes and underscores, up to 64.`)
    return join(this.directory, `${name}.json`)
  }

  save(layout: SavedLayout): string {
    mkdirSync(this.directory, { recursive: true, mode: 0o700 })
    const path = this.#path(layout.name)
    writeFileSync(path, JSON.stringify(layout, null, 2), { mode: 0o600 })
    return path
  }

  load(name: string): SavedLayout | undefined {
    const path = this.#path(name)
    if (!existsSync(path)) return undefined
    try { return JSON.parse(readFileSync(path, 'utf8')) as SavedLayout } catch { return undefined }
  }

  list(): Array<{ name: string; saved_at: string; windows: number }> {
    if (!existsSync(this.directory)) return []
    return readdirSync(this.directory).filter(file => file.endsWith('.json')).flatMap(file => {
      try {
        const layout = JSON.parse(readFileSync(join(this.directory, file), 'utf8')) as SavedLayout
        return [{ name: layout.name, saved_at: layout.saved_at, windows: layout.windows.length }]
      } catch { return [] }
    })
  }

  delete(name: string): boolean {
    const path = this.#path(name)
    if (!existsSync(path)) return false
    rmSync(path)
    return true
  }
}

/** A window's place as fractions of its display's work area, rounded so a saved layout reads well. */
export function fractionsOf(frame: Rect, work: Rect): [number, number, number, number] {
  const round = (value: number) => Math.round(Math.min(1, Math.max(0, value)) * 10000) / 10000
  return [
    round((frame.x - work.x) / work.width), round((frame.y - work.y) / work.height),
    round(frame.width / work.width), round(frame.height / work.height),
  ]
}

/** The display a saved window goes back to: the same id, else the same name, else the main display. */
export function savedDisplay(saved: DisplayArea | undefined, displays: DisplayArea[]): DisplayArea | undefined {
  if (!displays.length) return undefined
  const main = displays.find(display => display.main) ?? displays[0]
  if (!saved) return main
  return displays.find(display => display.displayId === saved.displayId)
    ?? (saved.name ? displays.find(display => display.name === saved.name) : undefined)
    ?? main
}
