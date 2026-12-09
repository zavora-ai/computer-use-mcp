/**
 * 8.0 `mouse_strokes` (opt-in group `strokes`): turn stroke descriptions into the points a pen or mouse travels.
 *
 * A stroke is a path of waypoints, or a shape the server draws: a curve through points, an arc, or a hatch of parallel
 * lines across a rectangle (how a sculptor builds up or smooths an area). Every stroke is resampled at an even
 * spacing, because paint and sculpt tools place dabs by distance travelled, and may carry a pressure profile. Pure, so
 * it is tested without a screen.
 */

export type Point = [number, number]

export interface Stroke {
  points: Point[]
  /** One value per point, 0 to 1; absent for a mouse stroke. */
  pressure?: number[]
  button: 'left' | 'middle' | 'right'
  modifiers: string[]
  holdKeys: string[]
}

export const STROKE_LIMITS = { strokes: 200, pointsPerStroke: 400, points: 30_000, repeat: 20 } as const
const PROFILES = new Set(['taper', 'ramp_up', 'ramp_down'])

const isPoint = (value: unknown): value is Point =>
  Array.isArray(value) && value.length === 2 && typeof value[0] === 'number' && typeof value[1] === 'number' && Number.isFinite(value[0]) && Number.isFinite(value[1])

const distance = (a: Point, b: Point): number => Math.hypot(b[0] - a[0], b[1] - a[1])

/** Points every `spacing` pixels along a polyline, keeping its first and last point. */
export function resample(path: readonly Point[], spacing: number): Point[] {
  if (path.length < 2) return [...path]
  const out: Point[] = [[path[0][0], path[0][1]]]
  let carried = 0
  for (let index = 1; index < path.length; index++) {
    const from = path[index - 1], to = path[index]
    const length = distance(from, to)
    if (length === 0) continue
    let along = spacing - carried
    while (along <= length) {
      const t = along / length
      out.push([from[0] + (to[0] - from[0]) * t, from[1] + (to[1] - from[1]) * t])
      along += spacing
    }
    carried = length - (along - spacing)
  }
  const last = path[path.length - 1], tail = out[out.length - 1]
  if (distance(tail, last) > 0.5) out.push([last[0], last[1]])
  return out.map(([x, y]) => [Math.round(x), Math.round(y)] as Point)
}

/** A smooth curve through the given points (Catmull-Rom), as a dense polyline. */
export function curveThrough(points: readonly Point[]): Point[] {
  if (points.length < 3) return [...points]
  const out: Point[] = []
  for (let index = 0; index < points.length - 1; index++) {
    const p0 = points[Math.max(0, index - 1)], p1 = points[index], p2 = points[index + 1], p3 = points[Math.min(points.length - 1, index + 2)]
    const pieces = Math.max(4, Math.ceil(distance(p1, p2) / 3))
    for (let step = 0; step < pieces; step++) {
      const t = step / pieces, t2 = t * t, t3 = t2 * t
      out.push([
        0.5 * (2 * p1[0] + (-p0[0] + p2[0]) * t + (2 * p0[0] - 5 * p1[0] + 4 * p2[0] - p3[0]) * t2 + (-p0[0] + 3 * p1[0] - 3 * p2[0] + p3[0]) * t3),
        0.5 * (2 * p1[1] + (-p0[1] + p2[1]) * t + (2 * p0[1] - 5 * p1[1] + 4 * p2[1] - p3[1]) * t2 + (-p0[1] + 3 * p1[1] - 3 * p2[1] + p3[1]) * t3),
      ])
    }
  }
  out.push([...points[points.length - 1]] as Point)
  return out
}

/** An arc as a polyline; angles in degrees, counterclockwise on screen from the positive x axis. */
export function arcPoints(center: Point, radius: number, from: number, to: number): Point[] {
  const sweep = to - from
  const pieces = Math.max(8, Math.ceil(Math.abs(sweep) * Math.PI / 180 * radius / 3))
  const out: Point[] = []
  for (let step = 0; step <= pieces; step++) {
    const angle = (from + sweep * step / pieces) * Math.PI / 180
    out.push([center[0] + radius * Math.cos(angle), center[1] - radius * Math.sin(angle)])
  }
  return out
}

/** Parallel lines across a rectangle, alternating direction: `angle` 0 draws horizontal lines, 90 vertical ones. */
export function hatchLines(rect: readonly number[], gap: number, angle: 0 | 90): Point[][] {
  const [x, y, width, height] = rect
  const lines: Point[][] = []
  if (angle === 90) {
    for (let at = x, n = 0; at <= x + width + 1e-9; at += gap, n++) lines.push(n % 2 ? [[at, y + height], [at, y]] : [[at, y], [at, y + height]])
  } else {
    for (let at = y, n = 0; at <= y + height + 1e-9; at += gap, n++) lines.push(n % 2 ? [[x + width, at], [x, at]] : [[x, at], [x + width, at]])
  }
  return lines
}

/** A pressure value per point from a number, a list spread along the stroke, or a named profile. */
export function pressureProfile(raw: unknown, count: number, low = 0.15, high = 1): number[] | undefined {
  if (raw === undefined || raw === null) return undefined
  const at = (index: number) => count <= 1 ? 1 : index / (count - 1)
  if (typeof raw === 'number') return Array.from({ length: count }, () => raw)
  if (Array.isArray(raw)) {
    const values = raw as number[]
    return Array.from({ length: count }, (_, index) => {
      const position = at(index) * (values.length - 1), base = Math.floor(position)
      return base >= values.length - 1 ? values[values.length - 1] : values[base] + (values[base + 1] - values[base]) * (position - base)
    })
  }
  if (raw === 'taper') return Array.from({ length: count }, (_, index) => low + (high - low) * Math.sin(Math.PI * at(index)))
  if (raw === 'ramp_up') return Array.from({ length: count }, (_, index) => low + (high - low) * at(index))
  if (raw === 'ramp_down') return Array.from({ length: count }, (_, index) => high - (high - low) * at(index))
  return undefined
}

const MODIFIERS = new Set(['shift', 'ctrl', 'alt', 'cmd'])

/**
 * Expand `strokes` (and the call's defaults) into the strokes to draw. Problems are returned, not thrown, so the
 * caller refuses the whole call before anything moves.
 */
export function expandStrokes(raw: unknown, defaults: Record<string, unknown> = {}): { strokes: Stroke[]; problems: string[] } {
  const problems: string[] = []
  const strokes: Stroke[] = []
  if (!Array.isArray(raw) || raw.length === 0) return { strokes, problems: ['strokes: expected a list of at least one stroke'] }
  raw.forEach((entry, index) => {
    const spec = { ...defaults, ...(entry as Record<string, unknown>) }
    const where = `strokes[${index}]`
    const spacing = typeof spec.spacing === 'number' && spec.spacing >= 1 && spec.spacing <= 50 ? spec.spacing : 4
    const button = spec.button === 'middle' || spec.button === 'right' ? spec.button : 'left'
    const modifiers = Array.isArray(spec.modifiers) ? [...new Set(spec.modifiers as string[])] : []
    if (!modifiers.every(name => MODIFIERS.has(name))) { problems.push(`${where}.modifiers: expected shift, ctrl, alt or cmd`); return }
    const holdKeys = Array.isArray(spec.hold_keys) ? (spec.hold_keys as unknown[]).filter((key): key is string => typeof key === 'string') : []
    const shapes = ['path', 'curve', 'arc', 'hatch'].filter(key => spec[key] !== undefined)
    if (shapes.length !== 1) { problems.push(`${where}: give exactly one of path, curve, arc, hatch`); return }
    let lines: Point[][] = []
    if (spec.path !== undefined || spec.curve !== undefined) {
      const points = (spec.path ?? spec.curve) as unknown[]
      if (!Array.isArray(points) || points.length < 2 || !points.every(isPoint)) { problems.push(`${where}.${shapes[0]}: expected at least two [x, y] points`); return }
      lines = [spec.curve !== undefined ? curveThrough(points) : points]
    } else if (spec.arc !== undefined) {
      const arc = spec.arc as Record<string, unknown>
      if (!isPoint(arc?.center) || typeof arc.radius !== 'number' || arc.radius <= 0 || typeof arc.from !== 'number' || typeof arc.to !== 'number') {
        problems.push(`${where}.arc: expected {center: [x, y], radius, from, to} with angles in degrees`); return
      }
      lines = [arcPoints(arc.center, arc.radius, arc.from, arc.to)]
    } else {
      const hatch = spec.hatch as Record<string, unknown>
      const rect = hatch?.rect
      if (!Array.isArray(rect) || rect.length !== 4 || !rect.every(value => typeof value === 'number' && Number.isFinite(value)) || (rect[2] as number) <= 0 || (rect[3] as number) <= 0
        || typeof hatch.gap !== 'number' || hatch.gap < 1) {
        problems.push(`${where}.hatch: expected {rect: [x, y, width, height], gap, angle?: 0 | 90}`); return
      }
      lines = hatchLines(rect as number[], hatch.gap, hatch.angle === 90 ? 90 : 0)
    }
    const repeat = typeof spec.repeat === 'number' ? Math.floor(spec.repeat) : 1
    if (repeat < 1 || repeat > STROKE_LIMITS.repeat) { problems.push(`${where}.repeat: expected 1 to ${STROKE_LIMITS.repeat}`); return }
    const pressureRaw = spec.pressure
    if (pressureRaw !== undefined && !(typeof pressureRaw === 'number' && pressureRaw >= 0 && pressureRaw <= 1)
      && !(Array.isArray(pressureRaw) && pressureRaw.length >= 1 && pressureRaw.length <= 64 && pressureRaw.every(value => typeof value === 'number' && value >= 0 && value <= 1))
      && !(typeof pressureRaw === 'string' && PROFILES.has(pressureRaw))) {
      problems.push(`${where}.pressure: expected a number from 0 to 1, a list of them, or taper, ramp_up, ramp_down`); return
    }
    for (let pass = 0; pass < repeat; pass++) {
      for (const line of lines) {
        const points = resample(pass % 2 ? [...line].reverse() : line, spacing)
        if (points.length < 2) { problems.push(`${where}: the stroke is shorter than a pixel`); return }
        if (points.length > STROKE_LIMITS.pointsPerStroke) { problems.push(`${where}: ${points.length} points; at most ${STROKE_LIMITS.pointsPerStroke} per stroke (raise spacing or split it)`); return }
        // A pass drawn back the other way keeps each place's pressure: the list is spread along the stroke, not along the
        // pen's travel (8.0; before, a repeated stroke's odd passes had the list mirrored).
        const profile = pressureProfile(pressureRaw, points.length)
        const pressure = profile && pass % 2 ? profile.reverse() : profile
        strokes.push({ points, ...(pressure ? { pressure } : {}), button, modifiers, holdKeys })
      }
    }
  })
  if (strokes.length > STROKE_LIMITS.strokes) problems.push(`strokes: ${strokes.length} after expansion; at most ${STROKE_LIMITS.strokes} per call`)
  const total = strokes.reduce((sum, stroke) => sum + stroke.points.length, 0)
  if (total > STROKE_LIMITS.points) problems.push(`strokes: ${total} points in all; at most ${STROKE_LIMITS.points} per call`)
  return { strokes, problems }
}
