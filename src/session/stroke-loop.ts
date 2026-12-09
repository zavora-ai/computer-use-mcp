/**
 * 8.0 `stroke_loop` (opt-in group `strokes`, experimental): stroke, measure, correct, with no model turn inside.
 *
 * From the Blender sculpting runs: a brush stroke placed and sized by eye took three to six tries; the same stroke
 * sized from a measured gain, aimed at about 60% of the change needed and followed by a measurement, landed every
 * time, and 27 strokes with 14 measurements took 37 seconds. The planning here is pure (tested without a screen); the
 * runner takes the three things it needs to do as callbacks.
 */

import type { ToolResult } from '../result.js'

export type ErrorKind = 'gaps' | 'rows_left' | 'rows_right' | 'depth'

/** One place where the shape differs from its target. `e` is positive where it falls short. */
export interface Place {
  /** A stable name for the place across rounds (a ray, a row or a grid cell). */
  id: string
  /** Window points. */
  x: number
  y: number
  e: number
  /** Unit vector pointing outward (for a drag). */
  ux: number
  uy: number
}

export interface LoopStroke {
  kind: 'drag' | 'dab'
  length?: number
  direction?: 0 | 90
  offset?: [number, number]
  modifiers?: string[]
  hold_keys?: string[]
  pressure?: unknown
  gain?: number
  /** 8.0 (R3): the width of one stroke's mark at half its height, points. With it, depth errors are covered with footprints. */
  footprint?: number
  /** 8.0: with a footprint, the distance between rows of strokes, points (default half the footprint). */
  spacing?: number
  /** 8.0: with a footprint, draw the rows with the pen, each place's pressure the share of a pass it needs. */
  pen?: boolean
}

export interface LoopOptions {
  error: ErrorKind
  add: LoopStroke
  remove?: LoopStroke
  tolerance: number
  maxRounds: number
  perRound: number
  minGap: number
  undershoot: number
  maxDrag: number
  maxPasses: number
  inset: number
  half: 'all' | 'right' | 'left'
  yRange?: [number, number]
  place?: { x?: number; y?: number; dx?: number; dy?: number }
  targetValues?: Array<Array<number | null>>
  /** 8.0: read the error at the scale of the brush: each place takes the weighted mean of the errors within this width (points). */
  smooth?: number
  /** 8.0 (R4): what to do when a round made the error worse: undo it and try smaller, or stop. */
  worse: 'undo' | 'stop'
  /** 8.0 (R4): a second number watched each round (a surface measure): the loop undoes and stops when it passes max or rises by more than rise. */
  guard?: { max?: number; rise?: number }
}

type Json = Record<string, unknown>
const num = (value: unknown): number | undefined => typeof value === 'number' && Number.isFinite(value) ? value : undefined

/** The places of one measure, from a measure_capture result. */
export function placesOf(kind: ErrorKind, measured: Json, options: Pick<LoopOptions, 'inset' | 'half' | 'yRange' | 'targetValues'>): Place[] | { error: string } {
  if (kind === 'gaps') {
    const rays = measured.rays as { origin?: number[]; reach?: number[] } | undefined
    const target = measured.target_rays as number[] | undefined
    if (!rays?.origin || !rays.reach || !target) return { error: 'the measure has no rays against a target: use mode compare with a target' }
    const n = rays.reach.length
    const places: Place[] = []
    for (let index = 0; index < n; index++) {
      const angle = 2 * Math.PI * index / n, ux = Math.cos(angle), uy = -Math.sin(angle)
      if (options.half === 'right' && ux < -0.02) continue
      if (options.half === 'left' && ux > 0.02) continue
      const edge = Math.max(0, rays.reach[index] - options.inset)
      places.push({ id: `ray${index}`, x: rays.origin[0] + edge * ux, y: rays.origin[1] + edge * uy, e: target[index] - rays.reach[index], ux, uy })
    }
    return places
  }
  if (kind === 'rows_left' || kind === 'rows_right') {
    const rows = measured.rows as number[][] | undefined
    if (!rows || !rows.length || rows[0].length < 5) return { error: 'the measure has no rows against a target: use mode compare with a target and rows' }
    const left = kind === 'rows_left'
    return rows.filter(row => !options.yRange || (row[0] >= options.yRange[0] && row[0] <= options.yRange[1])).map(row => {
      // left edge: the target further left means the shape falls short there
      const e = left ? row[1] - row[3] : row[4] - row[2]
      const edge = left ? row[1] + options.inset : row[2] - options.inset
      return { id: `row${row[0]}`, x: edge, y: row[0], e, ux: left ? -1 : 1, uy: 0 }
    })
  }
  const grid = measured.grid as { x0?: number; y0?: number; step?: number; step_y?: number } | undefined
  const values = measured.values as Array<Array<number | null>> | undefined
  const target = options.targetValues
  if (!grid || !values || !target) return { error: 'depth needs a measure in mode depth and target_values on the same grid' }
  // Most of the grid outside the calibration table means the depth view is not what is on screen (or the table is
  // from another view): strokes planned from it would be planned from nothing.
  const clamped = num(measured.clamped) ?? 0
  if (clamped > values.flat().length / 2) return { error: `${clamped} of ${values.flat().length} cells are outside the calibration table: show the depth view before the measure (before_measure), or calibrate in this view` }
  if (target.length !== values.length || target.some((row, index) => row.length !== values[index].length)) {
    return { error: `target_values is ${target.length}x${target[0]?.length ?? 0}; the measured grid is ${values.length}x${values[0]?.length ?? 0}` }
  }
  const places: Place[] = []
  values.forEach((row, j) => row.forEach((value, i) => {
    const wanted = target[j][i]
    if (value === null || wanted === null || wanted === undefined) return
    places.push({ id: `cell${i},${j}`, x: (grid.x0 ?? 0) + i * (grid.step ?? 1), y: (grid.y0 ?? 0) + j * (grid.step_y ?? grid.step ?? 1), e: wanted - value, ux: 0, uy: 0 })
  }))
  return places
}

/**
 * 8.0: the error at one scale. A brush can only make a change as wide as itself, so the error it is asked to correct
 * is the error averaged over its own width: a Gaussian whose full width at half maximum is `width` points, over the
 * places that were measured (holes are left out of the mean, not counted as zero). A wide brush then moves the wide
 * part of the miss and leaves the narrow part for a narrow brush, instead of digging at single cells: the craters and
 * pinched features of the first head tests were a small feature's error handed to a large brush.
 */
export function smoothPlaces(places: readonly Place[], width: number): Place[] {
  if (!(width > 0) || places.length < 2) return places.map(place => ({ ...place }))
  const sigma = width / 2.3548, reach = (2.5 * sigma) ** 2
  return places.map(place => {
    let sum = 0, weight = 0
    for (const other of places) {
      const d2 = (other.x - place.x) ** 2 + (other.y - place.y) ** 2
      if (d2 > reach) continue
      const w = Math.exp(-d2 / (2 * sigma * sigma))
      sum += w * other.e; weight += w
    }
    return { ...place, e: weight > 0 ? sum / weight : place.e }
  })
}

export const summarise = (places: readonly Place[], precise = false): { max: number; rms: number } => {
  if (!places.length) return { max: 0, rms: 0 }
  const abs = places.map(place => Math.abs(place.e))
  const round = (value: number) => precise ? Number(value.toPrecision(8)) : Math.round(value * 10_000) / 10_000
  return { max: round(Math.max(...abs)), rms: round(Math.sqrt(abs.reduce((sum, value) => sum + value * value, 0) / abs.length)) }
}

/** The worst places first, none closer than minGap to one already picked, at most perRound. */
export function pick(places: readonly Place[], options: Pick<LoopOptions, 'tolerance' | 'perRound' | 'minGap'> & { remove: boolean }): Place[] {
  const picked: Place[] = []
  const worst = places.filter(place => Math.abs(place.e) > options.tolerance && (place.e > 0 || options.remove)).sort((a, b) => Math.abs(b.e) - Math.abs(a.e))
  for (const place of worst) {
    if (picked.every(other => Math.hypot(other.x - place.x, other.y - place.y) >= options.minGap)) picked.push(place)
    if (picked.length >= options.perRound) break
  }
  return picked
}

/**
 * 8.0: how much rows of strokes `spacing` apart add up to, against one row's own height. A mark's cross-section is
 * taken as a bell whose full width at half its height is `width` (the footprint). Half a footprint apart this is about
 * 2.1; one footprint apart, about 1.1.
 */
export function rowSum(width: number, spacing: number): number {
  const sigma = Math.max(1e-6, width) / 2.3548
  let sum = 1
  for (let i = 1; i * spacing <= 4 * sigma; i++) sum += 2 * Math.exp(-((i * spacing) ** 2) / (2 * sigma * sigma))
  return sum
}

/**
 * One stroke of a cover: a run of lattice nodes on one row, made `passes` times. Window points, as measured. With the
 * pen, `pressure` is spread evenly from `from` to `to` (one value: the whole stroke).
 */
export interface CoverRun { add: boolean; from: [number, number]; to: [number, number]; passes: number; worst: number; pressure?: number[] }

export interface CoverPlan {
  runs: CoverRun[]
  /** Distance between rows, window points. */
  spacing: number
  /** About what one pass on every row changes the surface by, in the error's unit. */
  layer: { add: number; remove?: number }
  /** Rows the field needs that did not fit this round (they are planned again from the next measure). */
  deferred: number
  /** Lattice nodes beyond the tolerance where even one pass would be more than the change they need. */
  belowOnePass: number
  /** No node needed a whole layer: one pass on every other row (half a layer). */
  everyOtherRow?: boolean
  /** The rows are drawn with the pen, at the share of a pass each place needs. */
  pen?: boolean
}

export interface CoverOptions {
  tolerance: number
  perRound: number
  undershoot: number
  maxPasses: number
  remove: boolean
  /** 0: rows run across the screen; 90: down it. */
  direction?: 0 | 90
  /** The shortest stroke, points (a run of one node). */
  length?: number
  /** Distance between rows, points (default half the smaller footprint). */
  spacing?: number
  /** Draw with the pen: each run's passes carry a pressure list, so a place gets the share of a pass it needs. */
  pen?: boolean
}

/** A pen pressure below which a place is left out of a run (a twentieth of a pass). */
const PEN_FLOOR = 0.05
/** mouse_strokes takes at most 64 pressure values a stroke. */
const PEN_VALUES = 64

/** The measure's own spacing: the median distance from a place to its nearest neighbour. */
function gridStep(places: readonly Place[]): number {
  const every = Math.max(1, Math.ceil(places.length / 60))
  const nearest: number[] = []
  for (let index = 0; index < places.length; index += every) {
    const place = places[index]
    let best = Infinity
    for (const other of places) {
      const d = Math.hypot(other.x - place.x, other.y - place.y)
      if (d > 0 && d < best) best = d
    }
    if (Number.isFinite(best)) nearest.push(best)
  }
  nearest.sort((a, b) => a - b)
  return nearest.length ? nearest[Math.floor(nearest.length / 2)] : 1
}

/**
 * 8.0: cover an error field with rows of long strokes. Measured in Blender 5.3 (docs/reviews/2026-11-26-brush-tests.md):
 * Draw passes one brush radius apart left grooves (about 4% of the raise, the surface tilted 3 degrees), and half a
 * radius apart left it smooth (0.3%, 0.3 degrees), for long strokes and short dabs alike, with long strokes 11 times
 * fewer. The greedy cover before this treated each pass as a bell as wide as the footprint and stopped adding passes
 * once the bells overlapped, which put them about a footprint apart.
 *
 * Here the field is read on a square lattice `spacing` apart (default half the footprint, a little under half the
 * radius for a Smooth falloff), anchored on the worst place so it is always on a row. Each node needs
 * undershoot * error / (rowSum * gain) passes, rounded; the passes are stacked as layers, and each layer's run of
 * neighbouring nodes on a row is one long stroke, so a feature gets terraces the brush's own falloff smooths. The
 * worst rows go first, up to perRound * maxPasses presses (each pass is one undo step, and Blender keeps 32).
 *
 * With the pen there is no rounding. Measured in Blender 5.3 (2026-11-28), Draw's height is in proportion to the pen's
 * pressure from 0.1 to 1 (within 5%), a pressure list along a stroke gives the profile it lists, and the release that
 * leaves Blender at full pressure adds nothing. So each run on a row is drawn n times, n the most passes any of its
 * places needs, with each place's pressure the share of those n passes it needs: no terraces, no half layers, and the
 * places between needy ones stay in the run, so a row does not break into pieces whose ends make steps.
 */
export function coverField(places: readonly Place[], options: CoverOptions, footprints: { add?: number; remove?: number }, gains: { add: number; remove: number }): CoverPlan {
  const widthAdd = Math.max(1, footprints.add ?? 1)
  const widthRemove = Math.max(1, footprints.remove ?? widthAdd)
  // whole points: strokes land on whole points, and rows 11.25 apart landed 11, 11, 11 and 12 apart, a ripple of about
  // 1% of the raise in a simulation of Draw's falloff
  const spacing = Math.max(1, Math.floor(options.spacing ?? Math.min(widthAdd, options.remove ? widthRemove : widthAdd) / 2))
  const layer = {
    add: rowSum(widthAdd, spacing) * Math.max(1e-9, gains.add),
    ...(options.remove ? { remove: rowSum(widthRemove, spacing) * Math.max(1e-9, gains.remove) } : {}),
  }
  const round4 = (value: number) => Math.round(value * 10_000) / 10_000
  const plan: CoverPlan = { runs: [], spacing: Math.round(spacing * 100) / 100, layer: { add: round4(layer.add), ...(layer.remove !== undefined ? { remove: round4(layer.remove) } : {}) }, deferred: 0, belowOnePass: 0, ...(options.pen ? { pen: true } : {}) }
  const wanted = (e: number) => Math.abs(e) > options.tolerance && (e > 0 || options.remove)
  let worst: Place | undefined
  for (const place of places) if (wanted(place.e) && (!worst || Math.abs(place.e) > Math.abs(worst.e))) worst = place
  if (!worst) return plan

  // u along a row, v across the rows
  const down = options.direction === 90
  const U = (place: { x: number; y: number }) => down ? place.y : place.x
  const V = (place: { x: number; y: number }) => down ? place.x : place.y
  const step = gridStep(places)
  const cell = Math.max(spacing, step)
  const buckets = new Map<string, Place[]>()
  const key = (u: number, v: number) => `${Math.floor(u / cell)},${Math.floor(v / cell)}`
  let minU = Infinity, maxU = -Infinity, minV = Infinity, maxV = -Infinity
  for (const place of places) {
    const u = U(place), v = V(place)
    minU = Math.min(minU, u); maxU = Math.max(maxU, u); minV = Math.min(minV, v); maxV = Math.max(maxV, v)
    const k = key(u, v); const list = buckets.get(k); if (list) list.push(place); else buckets.set(k, [place])
  }
  const u0 = Math.round(U(worst)) - Math.ceil((Math.round(U(worst)) - minU) / spacing - 1e-9) * spacing
  const v0 = Math.round(V(worst)) - Math.ceil((Math.round(V(worst)) - minV) / spacing - 1e-9) * spacing
  const cols = Math.floor((maxU - u0) / spacing + 1e-9) + 1, rows = Math.floor((maxV - v0) / spacing + 1e-9) + 1
  const sigma = cell / 2

  // each node's error: the mean over the measured places it stands for (none near it: off the surface)
  const errorAt = (u: number, v: number): number | undefined => {
    let sum = 0, weight = 0, nearest = Infinity
    const bu = Math.floor(u / cell), bv = Math.floor(v / cell)
    for (let du = -1; du <= 1; du++) for (let dv = -1; dv <= 1; dv++) {
      for (const place of buckets.get(`${bu + du},${bv + dv}`) ?? []) {
        const d2 = (U(place) - u) ** 2 + (V(place) - v) ** 2
        nearest = Math.min(nearest, d2)
        if (d2 > cell * cell) continue
        const w = Math.exp(-d2 / (2 * sigma * sigma))
        sum += w * place.e; weight += w
      }
    }
    return nearest <= (0.75 * cell) ** 2 && weight > 0 ? sum / weight : undefined
  }
  // the passes each node needs, before rounding (signed: negative removes). With the pen a node short of the tolerance
  // keeps its need too, and a row is worked when any of its nodes is beyond it.
  const errors: Array<Array<number | undefined>> = []
  const needs: number[][] = []
  const rowWanted: Array<{ add: boolean; remove: boolean }> = []
  for (let j = 0; j < rows; j++) {
    errors.push([]); needs.push([]); rowWanted.push({ add: false, remove: false })
    for (let i = 0; i < cols; i++) {
      const e = errorAt(u0 + i * spacing, v0 + j * spacing)
      errors[j].push(e)
      if (e !== undefined && wanted(e)) rowWanted[j][e > 0 ? 'add' : 'remove'] = true
      const counted = e !== undefined && (options.pen ? e > 0 || (e < 0 && options.remove) : wanted(e))
      needs[j].push(counted ? Math.sign(e) * options.undershoot * Math.abs(e) / (e > 0 ? layer.add : layer.remove!) : 0)
    }
  }
  // Rounded, each layer covers every row. When no node needs a whole layer (the last of the error), a pass on every
  // other row (the worst's) gives half a layer: rows a footprint apart ripple a little, but only by a share of a small
  // change, and the error left is halved instead of stopping at a whole layer.
  const full = options.pen || needs.some(row => row.some(need => Math.abs(need) >= 0.5))
  if (!full) plan.everyOtherRow = true
  const worstRow = Math.round((V(worst) - v0) / spacing)
  const passes = needs.map((row, j) => row.map((need, i) => {
    if (options.pen) {
      // with the pen a node is short only of what the lowest pressure can give
      const e = errors[j][i]
      if (e !== undefined && wanted(e) && Math.abs(need) < PEN_FLOOR) plan.belowOnePass++
      return 0
    }
    if (need === 0) return 0
    const n = full ? Math.round(Math.abs(need)) : (j - worstRow) % 2 === 0 ? Math.round(2 * Math.abs(need)) : -1
    if (n === 0) plan.belowOnePass++
    return Math.sign(need) * Math.min(options.maxPasses, Math.max(0, n))
  }))

  // runs: on each row, for each sign, the stretch of neighbouring nodes that need a pass, with the layers above it.
  // A run starts and ends on its outer nodes: the brush's falloff already reaches half a footprint past them, as it
  // does past the outer rows. (Ending them 6 points further out piled the layers' falloff up at a feature's foot: in a
  // simulation of Draw's falloff the overshoot there nearly doubled.) A run too short to be a stroke is `length` long.
  const shortest = options.length ?? 12
  const ends = (a: number, b: number): [number, number] => {
    const from = u0 + a * spacing, to = u0 + b * spacing
    if (to - from >= shortest) return [from, to]
    const middle = (from + to) / 2
    return [middle - shortest / 2, middle + shortest / 2]
  }
  const point = (u: number, v: number): [number, number] => down ? [v, u] : [u, v]
  const groups: Array<{ worst: number; runs: CoverRun[] }> = []
  const peakOf = (j: number, a: number, b: number) => { let peak = 0; for (let n = a; n <= b; n++) peak = Math.max(peak, Math.abs(errors[j][n] ?? 0)); return round4(peak) }
  if (options.pen) {
    for (let j = 0; j < rows; j++) {
      const v = v0 + j * spacing
      for (const sign of [1, -1]) {
        if (!rowWanted[j][sign > 0 ? 'add' : 'remove']) continue
        const need = (i: number) => sign * needs[j][i]
        for (let i = 0; i < cols;) {
          if (need(i) < PEN_FLOOR) { i++; continue }
          const a = i
          while (i < cols && need(i) >= PEN_FLOOR) i++
          const b = i - 1
          let most = 0
          for (let n = a; n <= b; n++) most = Math.max(most, need(n))
          const count = Math.min(options.maxPasses, Math.max(1, Math.ceil(most - 1e-9)))
          const shares = Array.from({ length: b - a + 1 }, (_, k) => Math.min(1, need(a + k) / count))
          // at most 64 values: read the shares at evenly spaced places along the run
          const pressure = (shares.length <= PEN_VALUES ? shares : Array.from({ length: PEN_VALUES }, (_, k) => {
            const at = k * (shares.length - 1) / (PEN_VALUES - 1), base = Math.floor(at)
            return base >= shares.length - 1 ? shares[shares.length - 1] : shares[base] + (shares[base + 1] - shares[base]) * (at - base)
          })).map(value => Math.round(value * 1000) / 1000)
          const [from, to] = ends(a, b)
          const run: CoverRun = { add: sign > 0, from: point(from, v), to: point(to, v), passes: count, worst: peakOf(j, a, b), pressure }
          groups.push({ worst: run.worst, runs: [run] })
        }
      }
    }
  }
  for (let j = 0; j < rows && !options.pen; j++) {
    const v = v0 + j * spacing
    for (const sign of [1, -1]) {
      const need = (i: number) => sign * passes[j][i]
      for (let i = 0; i < cols;) {
        if (need(i) < 1) { i++; continue }
        const a = i
        while (i < cols && need(i) >= 1) i++
        const b = i - 1
        const layers = new Map<string, CoverRun>()
        for (let level = 1; level <= options.maxPasses; level++) {
          for (let s = a; s <= b;) {
            if (need(s) < level) { s++; continue }
            const start = s
            while (s <= b && need(s) >= level) s++
            const at = `${start},${s - 1}`
            const run = layers.get(at)
            if (run) { run.passes++; continue }
            const [from, to] = ends(start, s - 1)
            layers.set(at, { add: sign > 0, from: point(from, v), to: point(to, v), passes: 1, worst: peakOf(j, start, s - 1) })
          }
        }
        const runs = [...layers.values()]
        groups.push({ worst: Math.max(...runs.map(run => run.worst)), runs })
      }
    }
  }
  groups.sort((a, b) => b.worst - a.worst)
  const budget = options.perRound * options.maxPasses
  let used = 0
  for (const group of groups) {
    let whole = true
    for (const run of group.runs) {
      if (used + run.passes > budget) { whole = false; break }
      plan.runs.push(run); used += run.passes
    }
    if (!whole) plan.deferred++
  }
  return plan
}

/** The error function, to 1.5e-7 (Abramowitz and Stegun 7.1.26). */
function erf(x: number): number {
  const t = 1 / (1 + 0.3275911 * Math.abs(x))
  const y = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x)
  return x < 0 ? -y : y
}

/**
 * What one pass of a stroke from `from` to `to` does at (x, y), against a long stroke's centre line: a bell across it
 * as wide as the footprint, and along it the share of the line that reaches this far (half at each end, as dabs laid
 * along a stroke and evened for their spacing give; a 12-point stroke from a 22-point footprint rises about half as
 * high as a long one).
 */
export function strokeShare(x: number, y: number, from: readonly number[], to: readonly number[], width: number): number {
  const sigma = Math.max(1, width) / 2.3548
  const dx = to[0] - from[0], dy = to[1] - from[1], length = Math.hypot(dx, dy)
  if (length < 1e-9) return Math.exp(-((x - from[0]) ** 2 + (y - from[1]) ** 2) / (2 * sigma * sigma))
  const along = ((x - from[0]) * dx + (y - from[1]) * dy) / length
  const across = ((x - from[0]) * dy - (y - from[1]) * dx) / length
  if (Math.abs(across) > 4 * sigma || along < -4 * sigma || along > length + 4 * sigma) return 0
  const k = Math.SQRT2 * sigma
  return Math.exp(-across * across / (2 * sigma * sigma)) * 0.5 * (erf((length - along) / k) + erf(along / k))
}

/**
 * 8.0: the per-pass gain a cover round showed, as a long stroke's centre-line height. Rows half a footprint apart
 * overlap, so a place's change is the sum of several rows: what changed is fitted (least squares) to what the strokes
 * were modelled to do (strokeShare), over the places where that model says most happened. Undefined when the round
 * made no strokes of this sign.
 */
/**
 * What one pass of a run does at (x, y): strokeShare, or with the pen the sum over its pressure values of each one's
 * stretch of the stroke at that pressure (the shares of neighbouring stretches add up to the whole stroke's).
 */
export function runShare(x: number, y: number, run: Pick<CoverRun, 'from' | 'to' | 'pressure'>, width: number): number {
  const values = run.pressure
  if (!values || values.length < 2) return (values?.[0] ?? 1) * strokeShare(x, y, run.from, run.to, width)
  const last = values.length - 1
  const at = (t: number): [number, number] => [run.from[0] + (run.to[0] - run.from[0]) * t, run.from[1] + (run.to[1] - run.from[1]) * t]
  let sum = 0
  for (let k = 0; k <= last; k++) {
    if (values[k] === 0) continue
    sum += values[k] * strokeShare(x, y, at(k === 0 ? 0 : (k - 0.5) / last), at(k === last ? 1 : (k + 0.5) / last), width)
  }
  return sum
}

export function learnCover(runs: readonly CoverRun[], before: readonly Place[], after: readonly Place[], width: number, add: boolean): number | undefined {
  const mine = runs.filter(run => run.add === add)
  if (!mine.length) return undefined
  const byId = new Map(after.map(place => [place.id, place]))
  const seen: Array<{ predicted: number; got: number }> = []
  for (const place of before) {
    const now = byId.get(place.id)
    if (!now) continue
    let predicted = 0
    for (const run of mine) predicted += run.passes * runShare(place.x, place.y, run, width)
    seen.push({ predicted, got: (add ? 1 : -1) * (place.e - now.e) })
  }
  const top = seen.reduce((max, item) => Math.max(max, item.predicted), 0)
  let sum = 0, square = 0
  for (const item of seen) if (item.predicted >= 0.5 * top && top > 0) { sum += item.got * item.predicted; square += item.predicted ** 2 }
  return square > 0 ? sum / square : undefined
}

const strokeExtras = (stroke: LoopStroke): Json => ({
  ...(stroke.modifiers?.length ? { modifiers: stroke.modifiers } : {}), ...(stroke.hold_keys?.length ? { hold_keys: stroke.hold_keys } : {}),
  ...(stroke.pressure !== undefined ? { pressure: stroke.pressure } : {}),
})

/** Where a stroke goes for a window point of the measure, in SCREEN points (the place option can move it). */
const toScreen = (x: number, y: number, options: LoopOptions, origin: { x: number; y: number }): [number, number] =>
  [origin.x + (options.place?.x ?? x) + (options.place?.dx ?? 0), origin.y + (options.place?.y ?? y) + (options.place?.dy ?? 0)]

/** A cover's runs as mouse_strokes entries in SCREEN points. */
export function coverStrokes(runs: readonly CoverRun[], options: LoopOptions, origin: { x: number; y: number }): Json[] {
  const paths = runs.map(run => {
    const from = toScreen(run.from[0], run.from[1], options, origin).map(Math.round), to = toScreen(run.to[0], run.to[1], options, origin).map(Math.round)
    return { run, from, to, length: Math.hypot(to[0] - from[0], to[1] - from[1]) }
  })
  // mouse_strokes takes at most 400 points a stroke and 30,000 a call, a point every 4 by default: long rows get fewer
  // motion events instead (the app spaces its dabs by distance, so the stroke is the same), never a seam
  const total = paths.reduce((sum, item) => sum + item.length * item.run.passes, 0)
  const every = Math.max(4, Math.ceil(total / 28_000))
  return paths.map(({ run, from, to, length }) => {
    const stroke = run.add ? options.add : options.remove ?? options.add
    const spacing = Math.max(every, Math.ceil(length / 390))
    return { path: [from, to], ...(run.passes > 1 ? { repeat: run.passes } : {}), ...(spacing > 4 ? { spacing } : {}), ...strokeExtras(stroke), ...(run.pressure ? { pressure: run.pressure.length === 1 ? run.pressure[0] : run.pressure } : {}) }
  })
}

export interface Planned { place: Place; add: boolean; amount: number; strokes: Json[] }

/** The strokes for one place, as mouse_strokes entries in SCREEN points. `gain` is per stroke kind and sign. */
export function plan(place: Place, options: LoopOptions, gains: { add: number; remove: number }, origin: { x: number; y: number }): Planned {
  const add = place.e > 0
  const stroke = add ? options.add : options.remove ?? options.add
  const gain = Math.max(1e-6, add ? gains.add : gains.remove)
  const [sx, sy] = toScreen(place.x, place.y, options, origin)
  const common = strokeExtras(stroke)
  if (stroke.kind === 'drag') {
    const drag = Math.sign(place.e) * Math.min(options.maxDrag, Math.max(10, Math.abs(place.e) * options.undershoot / gain + 8))
    return { place, add, amount: drag, strokes: [{ path: [[Math.round(sx), Math.round(sy)], [Math.round(sx + drag * place.ux), Math.round(sy + drag * place.uy)]], ...common }] }
  }
  const passes = Math.max(1, Math.min(options.maxPasses, Math.round(options.undershoot * Math.abs(place.e) / gain)))
  const length = stroke.length ?? 12
  const [ox, oy] = stroke.offset ?? (stroke.direction === 90 ? [0, -length / 2] : [-length / 2, 0])
  const from: [number, number] = [Math.round(sx + ox), Math.round(sy + oy)]
  const to: [number, number] = stroke.direction === 90 ? [from[0], from[1] + Math.round(length)] : [from[0] + Math.round(length), from[1]]
  return { place, add, amount: passes, strokes: [{ path: [from, to], ...(passes > 1 ? { repeat: passes } : {}), ...common }] }
}

/** What the last round's strokes achieved per unit of effort, folded into the gain. */
export function learn(gain: number, planned: readonly Planned[], after: readonly Place[], add: boolean): number {
  const byId = new Map(after.map(place => [place.id, place]))
  const got = planned.filter(item => item.add === add).map(item => {
    const now = byId.get(item.place.id)
    return now ? Math.abs(item.place.e - now.e) / Math.abs(item.amount) : NaN
  }).filter(value => Number.isFinite(value) && value > gain / 5 && value < gain * 5).sort((a, b) => a - b)
  return got.length ? 0.5 * gain + 0.5 * got[Math.floor(got.length / 2)] : gain
}

export interface LoopCallbacks {
  measure(): Promise<ToolResult>
  strokes(list: Json[]): Promise<ToolResult>
  /** Steps before a measure or before a round of strokes; resolves to an error result when a step failed. */
  steps(which: 'before_measure' | 'before_strokes'): Promise<ToolResult | undefined>
  aborted(): boolean
  now(): number
  /** 8.0 (R4): undo the last `count` strokes; absent when the caller gave no undo key. Resolves to the failing step's
   * result when an undo could not be sent (the person paused, the key was refused), else undefined. */
  undo?(count: number): Promise<ToolResult | undefined>
  /** 8.0 (R4): the guarded number (a surface measure), or undefined when it could not be read. */
  requireAllCells?: boolean
  verifyUndo?: boolean
  guard?(): Promise<number | undefined>
}

const body = (result: ToolResult): Json => (result.structuredContent ?? {}) as Json

/** Run the loop. Returns a payload and whether it is an error. */
export async function runStrokeLoop(options: LoopOptions, callbacks: LoopCallbacks): Promise<{ payload: Json; isError: boolean }> {
  const started = callbacks.now()
  const gains = { add: options.add.gain ?? (options.add.kind === 'drag' ? 0.45 : options.tolerance), remove: (options.remove ?? options.add).gain ?? (options.add.kind === 'drag' ? 0.45 : options.tolerance) }
  const rounds: Json[] = []
  let strokesMade = 0
  const fail = (error: string, message: string, extra: Json = {}) => ({
    payload: { error, tool: 'stroke_loop', message, rounds, strokes: strokesMade, ms: callbacks.now() - started, ...extra }, isError: true,
  })
  const look = async (): Promise<{ places: Place[]; origin: { x: number; y: number } } | { fail: ReturnType<typeof fail> }> => {
    const hook = await callbacks.steps('before_measure')
    if (hook?.isError) return { fail: fail('step_failed', 'A step before the measure failed.', { step: body(hook) }) }
    const measured = await callbacks.measure()
    if (measured.isError) return { fail: fail(String(body(measured).error ?? 'measure_failed'), String(body(measured).message ?? 'The measure failed.')) }
    const places = placesOf(options.error, body(measured), options)
    if (!Array.isArray(places)) return { fail: fail('invalid_arguments', places.error) }
    const origin = (body(measured).screen_origin ?? { x: 0, y: 0 }) as { x: number; y: number }
    return { places: options.smooth ? smoothPlaces(places, options.smooth) : places, origin }
  }
  let seen = await look()
  if ('fail' in seen) return seen.fail
  const first = summarise(seen.places, callbacks.requireAllCells)
  const guardStart = options.guard && callbacks.guard ? await callbacks.guard() : undefined
  let guardNow = guardStart
  let undone = 0
  let stale = 0
  let stopped: string | undefined
  const footprints = { ...(options.add.footprint ? { add: options.add.footprint } : {}), ...(options.remove?.footprint ? { remove: options.remove.footprint } : {}) }
  // 8.0: a depth field with a dab's footprint is covered in rows (coverField); everything else is worked place by place
  const covering = options.error === 'depth' && options.add.kind === 'dab' && Boolean(footprints.add)
  const coverOptions = (): CoverOptions => ({
    tolerance: options.tolerance, perRound: options.perRound, undershoot: options.undershoot, maxPasses: options.maxPasses, remove: Boolean(options.remove),
    ...(options.add.direction === 90 ? { direction: 90 as const } : {}), ...(options.add.length !== undefined ? { length: options.add.length } : {}),
    ...(options.add.spacing !== undefined ? { spacing: options.add.spacing } : {}), ...(options.add.pen ? { pen: true } : {}),
  })
  const width = (add: boolean) => (add ? footprints.add : footprints.remove ?? footprints.add) ?? 1
  let lastCover: CoverPlan | undefined
  for (let round = 0; round < options.maxRounds; round++) {
    if (callbacks.aborted()) return fail('aborted', 'The loop was cancelled, paused or stopped.', { start: first })
    const origin = seen && 'origin' in seen ? seen.origin : { x: 0, y: 0 }
    let planned: Planned[] = []
    let runs: CoverRun[] = []
    let list: Json[]
    if (covering) {
      lastCover = coverField(seen.places, coverOptions(), footprints, gains)
      runs = lastCover.runs
      if (!runs.length) {
        const beyond = seen.places.some(place => Math.abs(place.e) > options.tolerance && (place.e > 0 || options.remove))
        if (!beyond) break
        if (lastCover.belowOnePass && lastCover.pen) {
          const least = (value: number) => Math.round(value * PEN_FLOOR * 10_000) / 10_000
          stopped = `Even a pass at the lowest pen pressure (${PEN_FLOOR}) on rows ${lastCover.spacing} points apart changes the surface by about ${least(lastCover.layer.add)}${lastCover.layer.remove !== undefined ? ` (${least(lastCover.layer.remove)} removing)` : ''}, more than the places still beyond the tolerance need. Lower the brush strength or raise the tolerance.`
        } else if (lastCover.belowOnePass) {
          const half = (value: number) => Math.round(value * 5_000) / 10_000
          stopped = `Even one pass on every other row (${2 * lastCover.spacing} points apart) changes the surface by about ${half(lastCover.layer.add)}${lastCover.layer.remove !== undefined ? ` (${half(lastCover.layer.remove)} removing)` : ''}, more than the places still beyond the tolerance need. Lower the brush strength (Draw's height goes with the strength squared) or raise the tolerance.`
        } else {
          stopped = `The places still beyond the tolerance are smaller than rows ${lastCover.spacing} points apart can work (read over a row's width, they are within it). Finish them with a smaller brush and its own footprint.`
        }
        break
      }
      list = coverStrokes(runs, options, origin)
    } else {
      const picked = pick(seen.places, { tolerance: options.tolerance, perRound: options.perRound, minGap: options.minGap, remove: Boolean(options.remove) })
      if (!picked.length) break
      planned = picked.map(place => plan(place, options, gains, origin))
      list = planned.flatMap(item => item.strokes)
    }
    const hook = await callbacks.steps('before_strokes')
    if (hook?.isError) return fail('step_failed', 'A step before the strokes failed.', { step: body(hook), start: first })
    const made = await callbacks.strokes(list)
    strokesMade += num(body(made).ran) ?? 0
    if (made.isError) return fail(String(body(made).error ?? 'strokes_failed'), String(body(made).message ?? 'The strokes did not run.'), { start: first, failed_batch: body(made) })
    const next = await look()
    if ('fail' in next) return next.fail
    const ran = num(body(made).ran) ?? list.length
    const before = summarise(seen.places, callbacks.requireAllCells), after = summarise(next.places, callbacks.requireAllCells)
    const work: Json = covering
      ? { rows: runs.length, ...(lastCover?.everyOtherRow ? { every_other_row: true } : {}), ...(lastCover?.deferred ? { deferred: lastCover.deferred } : {}) }
      : { places: planned.length }
    // what one pass did, from this round: per place for the place-by-place route, fitted over the field for a cover
    const prior = seen.places
    const shown = (add: boolean): number | undefined => {
      if (covering) return learnCover(runs, prior, next.places, width(add), add)
      const byId = new Map(next.places.map(place => [place.id, place]))
      const got = planned.filter(item => item.add === add).map(item => { const now = byId.get(item.place.id); return now ? Math.abs(item.place.e - now.e) / Math.abs(item.amount) : NaN })
        .filter(value => Number.isFinite(value)).sort((a, b) => a - b)
      return got.length ? got[Math.floor(got.length / 2)] : undefined
    }
    // 8.0 (R4): a round that made things worse is undone, not built on. Worse: the error rose, or the guarded number
    // (how rough the surface is) passed its limit.
    const guarded = options.guard && callbacks.guard ? await callbacks.guard() : undefined
    const guardBroke = guarded !== undefined && options.guard !== undefined
      && ((options.guard.max !== undefined && guarded > options.guard.max)
        || (options.guard.rise !== undefined && guardStart !== undefined && guarded > guardStart + options.guard.rise))
    // Worse than the round before, or drifted well away from where the loop began (each round can look fine against
    // the last while the whole shape walks off: seen live, a head that grew past the viewport).
    const worse = (after.rms > before.rms * 1.02 && after.max >= before.max) || after.rms > first.rms * 1.3 + 1e-9
    if (worse || guardBroke) {
      const why = guardBroke ? `the guarded measure reached ${guarded}` : `the error rose from ${before.rms} to ${after.rms}`
      if (options.worse === 'undo' && callbacks.undo) {
        const undoFailed = await callbacks.undo(ran)
        if (undoFailed?.isError) {
          const step = body(undoFailed)
          return callbacks.verifyUndo
            ? fail('sculpt_restore_failed', 'Blender undo failed; inspect the current mesh.', { step })
            : fail('undo_failed', `Undoing round ${round + 1} failed (${String(step.error ?? 'error')}); its strokes may still be there. Look before going on.`, { step })
        }
        strokesMade -= ran
        // the strokes did more than planned: take what they really did as the gain (at least double), and plan less
        gains.add = Math.max(gains.add * 2, shown(true) ?? 0); gains.remove = Math.max(gains.remove * 2, shown(false) ?? 0)
        undone++
        const again = await look()
        if ('fail' in again) return again.fail
        if (callbacks.verifyUndo && (again.places.length !== prior.length || again.places.some((place, i) =>
          place.id !== prior[i].id || Math.abs(place.e - prior[i].e) > 1e-7))) {
          return fail('sculpt_restore_failed', 'Undo did not restore the measured depth field. Stop and inspect the checkpoint.')
        }
        seen = again
        rounds.push({ round, ...work, strokes: ran, undone: true, why, ...summarise(seen.places, callbacks.requireAllCells) })
        if (undone >= 2 || guardBroke) { stopped = `Round ${round + 1} was undone: ${why}.${undone >= 2 ? ' That is the second undone round.' : ''}`; break }
        continue
      }
      seen = next
      if (guarded !== undefined) guardNow = guarded
      rounds.push({ round, ...work, strokes: ran, ...after, worse: true, why })
      stopped = `Round ${round + 1} made it worse (${why}); stopped without undoing. Undo it, or look before going on.`
      break
    }
    undone = 0
    // Strokes that change nothing that is measured (a wrong view, a calibration that does not cover the surface, a
    // brush that is not reaching it) are not worth repeating: three rounds without a hundredth of progress end the loop.
    stale = after.rms > before.rms * 0.99 ? stale + 1 : 0
    if (stale >= 3) {
      seen = next
      rounds.push({ round, ...work, strokes: ran, ...after })
      stopped = 'Three rounds in a row changed nothing that is measured (the error moved less than 1%). If the strokes are landing, what is left is narrower than the brush can work: finish it with a smaller brush. If they are not, check the view, the calibration (does the table cover these grey levels?) and that the brush reaches the surface.'
      break
    }
    if (guarded !== undefined) guardNow = guarded
    if (covering) {
      // the same blend as learn(): half the old gain, half what the round showed, when that is believable
      const blend = (gain: number, got: number | undefined) => got !== undefined && Number.isFinite(got) && got > gain / 5 && got < gain * 5 ? 0.5 * gain + 0.5 * got : gain
      gains.add = blend(gains.add, shown(true)); gains.remove = blend(gains.remove, shown(false))
    } else {
      gains.add = learn(gains.add, planned, next.places, true)
      gains.remove = learn(gains.remove, planned, next.places, false)
    }
    seen = next
    rounds.push({ round, ...work, strokes: ran, ...after, gain: { add: +gains.add.toFixed(4), remove: +gains.remove.toFixed(4) }, ...(guarded !== undefined ? { guard: guarded } : {}) })
  }
  const last = summarise(seen.places, callbacks.requireAllCells)
  const left = seen.places.filter(place => Math.abs(place.e) > options.tolerance && (callbacks.requireAllCells || place.e > 0 || options.remove)).length
  const worst = [...seen.places].sort((a, b) => Math.abs(b.e) - Math.abs(a.e)).slice(0, 5).map(place => ({ at: [Math.round(place.x), Math.round(place.y)], error: Math.round(place.e * 10_000) / 10_000 }))
  return {
    payload: {
      converged: left === 0 && !stopped, start: first, final: last, ...(options.smooth ? { scale: options.smooth } : {}),
      ...(lastCover ? { cover: { spacing: lastCover.spacing, layer: lastCover.layer, ...(lastCover.pen ? { pen: true } : {}) } } : {}),
      rounds, strokes: strokesMade, ms: callbacks.now() - started, worst,
      ...(guardStart !== undefined ? { guard: { start: guardStart, final: guardNow } } : {}),
      ...(stopped ? { stopped, message: stopped } : left ? { message: `${left} places are still beyond the tolerance after ${rounds.length} rounds.` } : {}),
      note: 'The numbers say where the shape is, not whether the surface is right: look at a shaded capture before going on.',
    },
    isError: false,
  }
}
