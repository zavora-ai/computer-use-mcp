/**
 * 8.0 `measure_capture` (opt-in group `strokes`): read a window into numbers, with no model looking at anything.
 *
 * From the Blender sculpting runs (docs/reviews/2026-11-22-sphere-test.md, -head-test.md): a brush stroke could not be
 * judged from a screenshot by eye, but the outline of a flat-shaded mesh read from the pixels agreed with the mesh to
 * about 2 mm, and grey levels in a depth view to 1-2 mm. Four modes:
 *
 *   outline  the largest bright (or dark) shape: its box, centre, fitted circle, how far it reaches along rays, and
 *            its left and right edge per row
 *   depth    grey levels on a grid, mapped through a calibration table when one is given (a depth or height view)
 *   compare  the shape against a target image placed in the window: overlap, and where the shape falls short of or
 *            goes beyond the target
 *   change   what changed since the previous `change` look at this window: separate boxes, their share and strength
 *   normals  a normal-coloured view decoded on a grid into unit vectors (x right, y up, z toward the viewer)
 *   surface  from the same view: how sharply neighbouring normals turn (folds and lumps), with no person looking
 *
 * A depth or normals grid can be kept under a name (`save_as`) and a later one compared with it (`against`): the
 * error per cell and per named region. That is how a reference form shown in the same view becomes a target: outlines
 * can never show a hollow, fields can (docs/reviews/2026-11-22-agent-sculpting-research.md, R1, R2, R4).
 *
 * Results are in window points from the window's top-left, like read_window_text; `screen_origin` is added once, so a
 * screen point is `screen_origin + point`.
 */

import { existsSync, statSync } from 'node:fs'
import { extname, resolve } from 'node:path'
import type { NativeModule, WindowRecord } from '../native.js'
import { errJson, okJson, type ToolResult } from '../result.js'
import { targetWindow } from './agent-desktop-handlers.js'
import { enforceFsRoots } from './fs-jail.js'
import { HelperFailure, type HelperDiff, type HelperMeasure, type MacosHelper } from './macos-helper.js'
import type { TargetStateController } from './target-state.js'

export const MEASURE_TOOLS = new Set(['measure_capture'])

/** A grid kept under a name for a later comparison. */
export interface SavedField {
  kind: 'depth' | 'normals'
  grid: { x0: number; y0: number; step: number; cols: number; rows: number }
  values?: Array<Array<number | null>>
  normals?: Array<Array<number[] | null>>
  unit?: string
}

export interface MeasureContext {
  native: NativeModule
  targets: TargetStateController
  helper?: MacosHelper
  signal?: AbortSignal
  clientRoots?: readonly string[]
  /** 8.0: fields saved by `save_as`, for `against` (the session keeps them; at most 24). */
  fields?: Map<string, SavedField>
}

export const MAX_SAVED_FIELDS = 24

/** A colour of a normal view as a unit vector: x right, y up, z toward the viewer. Null for a pixel that is not surface. */
export function decodeNormal(rgb: readonly number[], encoding: 'signed' | 'unsigned' = 'signed'): number[] | null {
  if (rgb[0] < 0) return null
  const v = encoding === 'signed' ? rgb.map(c => c / 255 * 2 - 1) : rgb.map(c => c / 255)
  const length = Math.hypot(v[0], v[1], v[2])
  // a surface pixel decodes to about unit length and faces the viewer; a dark or grey background does not
  if (length < 0.75 || length > 1.25 || v[2] <= 0.02) return null
  return v.map(c => Math.round(c / length * 1000) / 1000)
}

const angleBetween = (a: readonly number[], b: readonly number[]): number =>
  Math.acos(Math.min(1, Math.max(-1, a[0] * b[0] + a[1] * b[1] + a[2] * b[2]))) * 180 / Math.PI

/** How sharply the surface turns between neighbouring cells of a normals grid: folds, lumps and their places. */
export function surfaceOf(normals: ReadonlyArray<ReadonlyArray<readonly number[] | null>>, grid: { x0: number; y0: number; step: number }, foldDegrees = 50): Record<string, unknown> {
  const turns: number[] = []
  const folds: Array<{ at: number[]; turn: number }> = []
  let cells = 0
  for (let j = 0; j < normals.length; j++) {
    for (let i = 0; i < normals[j].length; i++) {
      const here = normals[j][i]
      if (!here) continue
      cells++
      for (const [di, dj] of [[1, 0], [0, 1]]) {
        const there = normals[j + dj]?.[i + di]
        if (!there) continue
        const turn = angleBetween(here, there)
        turns.push(turn)
        if (turn > foldDegrees) folds.push({ at: [round1(grid.x0 + (i + di / 2) * grid.step), round1(grid.y0 + (j + dj / 2) * grid.step)], turn: Math.round(turn) })
      }
    }
  }
  if (!turns.length) return { cells, folds: 0, message: 'No surface was read on this grid: is a normal view showing, on a dark background?' }
  const mean = turns.reduce((sum, turn) => sum + turn, 0) / turns.length
  // roughness: how unevenly the surface turns. A smooth form turns at a steady rate; lumps and ridges turn in bursts.
  const roughness = Math.sqrt(turns.reduce((sum, turn) => sum + (turn - mean) ** 2, 0) / turns.length)
  const sorted = [...turns].sort((a, b) => a - b)
  return {
    cells, pairs: turns.length, folds: folds.length, fold_degrees: foldDegrees,
    turn: { mean: round1(mean), p95: round1(sorted[Math.floor(sorted.length * 0.95)]), max: round1(sorted[sorted.length - 1]) },
    roughness: round1(roughness),
    ...(folds.length ? { fold_places: folds.sort((a, b) => b.turn - a.turn).slice(0, 12) } : {}),
  }
}

/** The slope of a depth grid per point: [d/dx, d/dy] by central differences; null at an edge or a hole. */
export function gradientOf(values: ReadonlyArray<ReadonlyArray<number | null>>, step: number): Array<Array<number[] | null>> {
  return values.map((row, j) => row.map((_, i) => {
    const left = row[i - 1], right = row[i + 1], up = values[j - 1]?.[i], down = values[j + 1]?.[i]
    if (left == null || right == null || up == null || down == null) return null
    return [round4((right - left) / (2 * step)), round4((down - up) / (2 * step))]
  }))
}

/** A grid against a saved one: the error per cell (saved minus now for depth; degrees for normals), overall and per region. */
export function compareFields(now: SavedField, saved: SavedField, regions: unknown): Record<string, unknown> | { error: string; message: string } {
  if (now.kind !== saved.kind) return { error: 'field_mismatch', message: `The saved field is ${saved.kind}; this measure is ${now.kind}.` }
  const a = now.grid, b = saved.grid
  if (a.cols !== b.cols || a.rows !== b.rows || Math.abs(a.x0 - b.x0) > 0.5 || Math.abs(a.y0 - b.y0) > 0.5 || Math.abs(a.step - b.step) > 1e-6) {
    return { error: 'field_mismatch', message: `The saved field's grid is ${b.cols}x${b.rows} from (${b.x0}, ${b.y0}) step ${b.step}; measure the same grid.` }
  }
  const error: Array<Array<number | null>> = []
  for (let j = 0; j < a.rows; j++) {
    const row: Array<number | null> = []
    for (let i = 0; i < a.cols; i++) {
      if (now.kind === 'depth') {
        const x = now.values?.[j]?.[i], y = saved.values?.[j]?.[i]
        row.push(x == null || y == null ? null : round4(y - x))
      } else {
        const x = now.normals?.[j]?.[i], y = saved.normals?.[j]?.[i]
        row.push(!x || !y ? null : round1(angleBetween(x, y)))
      }
    }
    error.push(row)
  }
  const stats = (cells: Array<{ e: number; i: number; j: number }>) => {
    if (!cells.length) return { cells: 0 }
    const abs = cells.map(cell => Math.abs(cell.e))
    const worst = cells.reduce((best, cell) => Math.abs(cell.e) > Math.abs(best.e) ? cell : best)
    return {
      cells: cells.length, mean: round4(cells.reduce((sum, cell) => sum + cell.e, 0) / cells.length),
      rms: round4(Math.sqrt(abs.reduce((sum, e) => sum + e * e, 0) / abs.length)), max: round4(Math.max(...abs)),
      worst_at: [round1(a.x0 + worst.i * a.step), round1(a.y0 + worst.j * a.step)],
    }
  }
  const all: Array<{ e: number; i: number; j: number }> = []
  error.forEach((row, j) => row.forEach((e, i) => { if (e !== null) all.push({ e, i, j }) }))
  const named: Record<string, unknown> = {}
  if (Array.isArray(regions)) {
    for (const region of regions as Array<{ name?: unknown; box?: unknown }>) {
      const box = numbers(region?.box, 4)
      if (typeof region?.name !== 'string' || !box) continue
      named[region.name] = stats(all.filter(cell => {
        const x = a.x0 + cell.i * a.step, y = a.y0 + cell.j * a.step
        return x >= box[0] && x <= box[0] + box[2] && y >= box[1] && y <= box[1] + box[3]
      }))
    }
  }
  return { against: { ...stats(all), unit: now.kind === 'depth' ? saved.unit ?? 'grey' : 'degrees' }, ...(Object.keys(named).length ? { regions: named } : {}), error }
}

const round1 = (value: number): number => Math.round(value * 10) / 10
const round4 = (value: number): number => Math.round(value * 10_000) / 10_000

/** A calibration table, grey level to a value (a depth), sorted by grey; values between rows are interpolated. */
export function mapThroughTable(table: ReadonlyArray<readonly [number, number]>, grey: number): number {
  if (grey <= table[0][0]) return table[0][1]
  for (let index = 1; index < table.length; index++) {
    if (grey <= table[index][0]) {
      const [g0, v0] = table[index - 1], [g1, v1] = table[index]
      return v0 + (v1 - v0) * (grey - g0) / Math.max(1e-9, g1 - g0)
    }
  }
  return table[table.length - 1][1]
}

/** `scale` as a usable table: at least two [grey, value] pairs, sorted by grey. */
export function calibrationTable(raw: unknown): Array<[number, number]> | undefined {
  if (!Array.isArray(raw) || raw.length < 2) return undefined
  const rows = raw.filter((row): row is [number, number] => Array.isArray(row) && row.length === 2 && row.every(value => typeof value === 'number' && Number.isFinite(value)))
  if (rows.length !== raw.length) return undefined
  return [...rows].sort((a, b) => a[0] - b[0])
}

const numbers = (value: unknown, count: number): number[] | undefined =>
  Array.isArray(value) && value.length === count && value.every(item => typeof item === 'number' && Number.isFinite(item)) ? value as number[] : undefined

const windowSummary = (window: WindowRecord) => ({ windowId: window.windowId, bundleId: window.bundleId, title: window.title ?? null })

/** The measure of one window, used by the tool, by run_steps' `expect.measure` and by stroke_loop. */
export async function measureWindow(args: Record<string, unknown>, context: MeasureContext): Promise<ToolResult> {
  const helper = context.helper
  if (!helper) {
    return errJson({ error: 'measure_unavailable', tool: 'measure_capture', message: 'Measuring a capture needs the macOS capture helper (macOS 14 or later).' })
  }
  const mode = args.mode === 'depth' || args.mode === 'compare' || args.mode === 'change' || args.mode === 'normals' || args.mode === 'surface' ? args.mode : 'outline'
  let window: WindowRecord
  try { window = targetWindow(args, context) } catch (error) {
    const data = (error as { data?: Record<string, unknown> }).data
    return errJson(data ?? { error: 'window_not_found', message: (error as Error).message })
  }
  const regionArg = numbers(args.region, 4)
  const region = regionArg ? { x: regionArg[0], y: regionArg[1], width: regionArg[2], height: regionArg[3] } : undefined
  const base = { mode, window: windowSummary(window), screen_origin: { x: window.bounds.x, y: window.bounds.y } }
  try {
    if (mode === 'change') {
      const key = `measure:${window.windowId}:${regionArg ? regionArg.join(',') : 'all'}:${typeof args.key === 'string' ? args.key : ''}`
      const captured = await helper.capture({ windowId: window.windowId, ...(region ? { region } : {}), diff: key, diffOnly: true, ...(args.hold === true ? { diffHold: true } : {}) }, context.signal)
      return okJson({ ...base, ...describeChange(captured.diff, region ?? { x: 0, y: 0, width: window.bounds.width, height: window.bounds.height }) })
    }
    if (mode === 'depth' || mode === 'normals' || mode === 'surface') {
      const grid = args.grid as Record<string, unknown> | undefined
      const g = grid && ['x0', 'y0', 'x1', 'y1', 'step'].map(key => grid[key])
      if (!g || !g.every(value => typeof value === 'number' && Number.isFinite(value)) || (g[4] as number) <= 0) {
        return errJson({ error: 'invalid_arguments', tool: 'measure_capture', message: `${mode} needs grid {x0, y0, x1, y1, step} in window points.` })
      }
      const table = args.scale === undefined ? undefined : calibrationTable(args.scale)
      if (args.scale !== undefined && !table) {
        return errJson({ error: 'invalid_arguments', tool: 'measure_capture', message: 'scale is a list of at least two [grey, value] pairs.' })
      }
      // The helper measures in image pixels; a first look gives the scale, then the grid is asked for in pixels.
      const [x0, y0, x1, y1, step] = g as number[]
      const probe = await helper.measure({ windowId: window.windowId, mode: 'grid', grid: [0, 0, 0, 0, 1] }, context.signal)
      const s = probe.scale || 1
      const keep = (field: SavedField): string | undefined => {
        if (typeof args.save_as !== 'string' || !args.save_as || !context.fields) return undefined
        if (!context.fields.has(args.save_as) && context.fields.size >= MAX_SAVED_FIELDS) context.fields.delete(context.fields.keys().next().value as string)
        context.fields.set(args.save_as, field)
        return args.save_as
      }
      const versus = (field: SavedField): Record<string, unknown> | undefined => {
        if (typeof args.against !== 'string' || !args.against) return undefined
        const saved = context.fields?.get(args.against)
        if (!saved) return { error: 'field_not_found', message: `No field was saved as "${args.against}" in this session; saved: ${[...(context.fields?.keys() ?? [])].join(', ') || 'none'}.` }
        return compareFields(field, saved, args.regions)
      }
      if (mode === 'normals' || mode === 'surface') {
        const coloured = await helper.measure({ windowId: window.windowId, mode: 'grid', rgb: true, grid: [x0 * s, y0 * s, x1 * s, y1 * s, step * s] }, context.signal)
        const encoding = args.encoding === 'unsigned' ? 'unsigned' : 'signed'
        const normals = (coloured.colours ?? []).map(row => row.map(rgb => decodeNormal(rgb, encoding)))
        const dims = { x0, y0, step, cols: coloured.grid?.cols ?? 0, rows: coloured.grid?.rows ?? 0 }
        const field: SavedField = { kind: 'normals', grid: dims, normals }
        const saved = keep(field)
        const compared = versus(field)
        if (compared && typeof compared.error === 'string') return errJson({ ...compared, tool: 'measure_capture' })
        if (mode === 'surface') {
          return okJson({ ...base, grid: dims, ...surfaceOf(normals, dims, typeof args.fold_degrees === 'number' ? args.fold_degrees : 50), ...(saved ? { saved_as: saved } : {}), ...(compared ?? {}) })
        }
        return okJson({ ...base, grid: dims, normals, cells: normals.flat().filter(Boolean).length, axes: 'x right, y up, z toward the viewer', ...(saved ? { saved_as: saved } : {}), ...(compared ?? {}) })
      }
      const measured = await helper.measure({ windowId: window.windowId, mode: 'grid', grid: [x0 * s, y0 * s, x1 * s, y1 * s, step * s] }, context.signal)
      // A grey level outside the table cannot be read as a depth: it is clamped to the table's end, and counted, so a
      // calibration that does not cover the surface in view is seen at once (live: a table that stopped short of the
      // sphere's front made every stroke there read as no change).
      let clamped = 0
      const values = (measured.values ?? []).map(row => row.map(grey => {
        if (grey < 0) return null
        if (!table) return grey
        if (grey < table[0][0] - 0.5 || grey > table[table.length - 1][0] + 0.5) clamped++
        return round4(mapThroughTable(table, grey))
      }))
      const flat = values.flat().filter((value): value is number => value !== null)
      const dims = { x0, y0, step, cols: measured.grid?.cols ?? 0, rows: measured.grid?.rows ?? 0 }
      const field: SavedField = { kind: 'depth', grid: dims, values, unit: table ? 'calibrated' : 'grey' }
      const saved = keep(field)
      const compared = versus(field)
      if (compared && typeof compared.error === 'string') return errJson({ ...compared, tool: 'measure_capture' })
      return okJson({
        ...base, grid: dims, values,
        ...(flat.length ? { min: Math.min(...flat), max: Math.max(...flat) } : {}),
        unit: table ? 'calibrated' : 'grey',
        ...(table ? { calibrated_from: [table[0][0], table[table.length - 1][0]] } : {}),
        ...(clamped ? { clamped, warning: `${clamped} cells have a grey level outside the calibration table and were clamped to its end: they cannot be trusted. Calibrate on a part of the known shape that covers this depth.` } : {}),
        ...(args.gradient === true ? { gradient: gradientOf(values, step) } : {}),
        ...(saved ? { saved_as: saved } : {}), ...(compared ?? {}),
      })
    }
    const rays = typeof args.rays === 'number' ? Math.min(720, Math.max(0, Math.floor(args.rays))) : mode === 'compare' ? 72 : 0
    const rowStep = typeof args.rows === 'number' && args.rows > 0 ? args.rows : 0
    const originArg = numbers(args.origin, 2)
    const probe = region || originArg || rowStep || mode === 'compare'
      ? await helper.measure({ windowId: window.windowId, mode: 'grid', grid: [0, 0, 0, 0, 1] }, context.signal) : undefined
    const s = probe?.scale || 1
    const off = region ? { x: region.x, y: region.y } : { x: 0, y: 0 }
    let target: { path: string; scale: number; tx: number; ty: number } | undefined
    if (mode === 'compare') {
      const spec = args.target as Record<string, unknown> | undefined
      const place = numbers(spec?.place, 3)
      if (!spec || typeof spec.image !== 'string' || !place || place[0] <= 0) {
        return errJson({ error: 'invalid_arguments', tool: 'measure_capture', message: 'compare needs target {image, place: [scale, x, y]}: a target pixel (u, v) sits at window point (scale*u + x, scale*v + y).' })
      }
      const path = resolve(spec.image)
      // 8.0: the roots are checked before the file is looked at, so a refusal never says whether a file outside them exists.
      const jail = enforceFsRoots(path, context.clientRoots)
      if (jail.violation) return errJson({ ...jail.violation, tool: 'measure_capture' })
      if (!['.png', '.jpg', '.jpeg'].includes(extname(path).toLowerCase()) || !existsSync(jail.path) || !statSync(jail.path).isFile()) {
        return errJson({ error: 'target_not_found', tool: 'measure_capture', path, message: 'The target must be an existing PNG or JPEG file.' })
      }
      // window points to pixels of the (possibly cropped) image: p = (w - off) * s
      target = { path: jail.path, scale: place[0] * s, tx: (place[1] - off.x) * s, ty: (place[2] - off.y) * s }
    }
    const measured = await helper.measure({
      windowId: window.windowId, mode: mode === 'compare' ? 'compare' : 'outline',
      ...(region ? { region } : {}),
      ...(typeof args.threshold === 'number' ? { threshold: args.threshold } : {}),
      ...(args.dark === true ? { dark: true } : {}),
      ...(rays ? { rays } : {}),
      ...(originArg ? { origin: [(originArg[0] - off.x) * s, (originArg[1] - off.y) * s] as [number, number] } : {}),
      ...(rowStep ? { rows: Math.max(1, Math.round(rowStep * s)) } : {}),
      ...(target ? { target } : {}),
    }, context.signal)
    return okJson({ ...base, ...describeShape(measured, off) })
  } catch (error) {
    if (error instanceof HelperFailure) return errJson({ error: error.code, tool: 'measure_capture', message: error.message })
    throw error
  }
}

/** Helper pixels to window points, and the summary a caller acts on. */
export function describeShape(measured: HelperMeasure, off: { x: number; y: number }): Record<string, unknown> {
  const s = measured.scale || 1
  const px = (value: number) => round1(value / s + off.x), py = (value: number) => round1(value / s + off.y), len = (value: number) => round1(value / s)
  const out: Record<string, unknown> = {}
  if (measured.shape === null || !measured.shape) return { shape: null, message: 'No shape brighter than the threshold was found; pass dark: true for a dark shape, or another threshold.' }
  const shape = measured.shape
  out.shape = {
    area: Math.round(shape.area / (s * s)),
    box: [px(shape.bbox[0]), py(shape.bbox[1]), len(shape.bbox[2]), len(shape.bbox[3])],
    centre: [px(shape.centroid[0]), py(shape.centroid[1])],
    ...(shape.circle ? { circle: { centre: [px(shape.circle.cx), py(shape.circle.cy)], radius: len(shape.circle.r), residual: len(shape.circle.residual) } } : {}),
  }
  const origin = measured.origin ? [px(measured.origin[0]), py(measured.origin[1])] : undefined
  if (measured.rays && origin) out.rays = { origin, reach: measured.rays.map(len) }
  if (measured.target) {
    const t = measured.target
    out.target = { overlap: t.overlap, missing: round4(t.missing / Math.max(1, t.area)), extra: round4(t.extra / Math.max(1, t.area)) }
    if (measured.rays && measured.target_rays && origin) {
      const n = measured.rays.length
      const gaps = measured.rays.map((reach, index) => {
        const gap = (measured.target_rays![index] - reach) / s
        const angle = 2 * Math.PI * index / n
        // the point on the shape's own edge along this ray, where a stroke would start
        return { angle: Math.round(360 * index / n), gap: round1(gap), at: [round1(origin[0] + Math.cos(angle) * reach / s), round1(origin[1] - Math.sin(angle) * reach / s)] }
      })
      const abs = gaps.map(g => Math.abs(g.gap))
      out.gaps = {
        max: Math.max(...abs), rms: round1(Math.sqrt(abs.reduce((sum, g) => sum + g * g, 0) / n)),
        // + the target reaches further here (add), - the shape goes beyond it (remove)
        worst: [...gaps].sort((a, b) => Math.abs(b.gap) - Math.abs(a.gap)).slice(0, 8),
      }
      out.target_rays = measured.target_rays.map(len)
    }
  }
  if (measured.rows) {
    out.rows = measured.rows.map(row => row.length >= 5
      ? [py(row[0]), px(row[1]), px(row[2]), px(row[3]), px(row[4])]
      : [py(row[0]), px(row[1]), px(row[2])])
  }
  return out
}

/** A helper diff as window points. `frame` is the measured area (the region, or the whole window). */
export function describeChange(diff: HelperDiff | undefined, frame: { x: number; y: number; width: number; height: number }): Record<string, unknown> {
  if (!diff) return { changed: null, message: 'The capture could not be compared.' }
  if (diff.first) return { changed: null, first: true, message: 'This is the first look; the next one says what changed since now.' }
  if (!diff.changed) return { changed: false, area: 0, boxes: [] }
  const box = (b: { x: number; y: number; width: number; height: number }) => [round1(frame.x + b.x * frame.width), round1(frame.y + b.y * frame.height), round1(b.width * frame.width), round1(b.height * frame.height)]
  return {
    changed: true, area: diff.area, strength: diff.strength ?? null,
    ...(diff.dirty ? { box: box(diff.dirty) } : {}),
    boxes: (diff.boxes ?? []).map(b => ({ box: box(b), area: b.area })),
  }
}
