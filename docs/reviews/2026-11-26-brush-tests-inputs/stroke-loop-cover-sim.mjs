// stroke_loop's cover before and after, on a simulated Draw brush: discrete dabs every 10% of the diameter along the
// stroke, Smooth falloff, evened so a long stroke's centre line rises by `g` per pass (Adjust Strength for Spacing).
// The old cover (greedy bells, 12-point dabs with repeat) is rebuilt here from the code it replaced, on the same plan()
// and learn() the server still exports.
// Run from the repository after `npm run build:ts`: node docs/reviews/2026-11-26-brush-tests-inputs/stroke-loop-cover-sim.mjs
const { runStrokeLoop, placesOf, plan, learn, summarise } = await import(new URL('../../../dist/session/stroke-loop.js', import.meta.url))

const R = 24, g = 0.012, step = 4, cols = 96, rows = 72, dabStep = 0.2 * R
const f = r => { const t = 1 - r / R; return r >= R ? 0 : 3 * t * t - 2 * t * t * t }
// the evening factor: the most a point under a long line of dabs collects
let most = 0; for (let phase = 0; phase < dabStep; phase += 0.1) { let s = 0; for (let k = -R - dabStep; k <= R + dabStep; k += dabStep) s += f(Math.abs(k + phase)); most = Math.max(most, s) }
const amp = g / most
// the footprint of a long stroke: full width at half height across it
const across = x => { let s = 0; for (let k = -200; k <= 200; k += dabStep) s += f(Math.hypot(x, k)); return s / most }
let half = 0; while (across(half) > 0.5) half += 0.05
const footprint = +(2 * half).toFixed(1)
const ramp = (v, a, b, w) => { const t = Math.min(1, Math.max(0, Math.min(v - a, b - v) / w)); return 0.5 - 0.5 * Math.cos(Math.PI * t) }
const target = Array.from({ length: rows }, (_, j) => Array.from({ length: cols }, (_, i) => 0.1 * ramp(i * step, 40, 344, 32) * ramp(j * step, 32, 256, 32)))

function makeField() {
  const h = Array.from({ length: rows }, () => Array(cols).fill(0)); let presses = 0
  const apply = list => {
    for (const s of list) {
      const n = s.repeat ?? 1; presses += n
      const [a, b] = s.path, len = Math.hypot(b[0] - a[0], b[1] - a[1]), count = Math.max(1, Math.floor(len / dabStep) + 1)
      for (let pass = 0; pass < n; pass++) for (let k = 0; k < count; k++) {
        const t = count > 1 ? k * dabStep / len : 0, x = a[0] + t * (b[0] - a[0]), y = a[1] + t * (b[1] - a[1])
        for (let j = Math.max(0, Math.floor((y - R) / step)); j <= Math.min(rows - 1, Math.ceil((y + R) / step)); j++)
          for (let i = Math.max(0, Math.floor((x - R) / step)); i <= Math.min(cols - 1, Math.ceil((x + R) / step)); i++) h[j][i] += amp * f(Math.hypot(i * step - x, j * step - y))
      }
    }
    return list.reduce((t, s) => t + (s.repeat ?? 1), 0)
  }
  const measured = () => ({ screen_origin: { x: 0, y: 0 }, grid: { x0: 0, y0: 0, step }, values: h.map(r => [...r]) })
  return { h, apply, measured, presses: () => presses }
}

function score(h) {
  const res = [], tilt = []
  for (let j = 28; j <= 44; j++) for (let i = 30; i <= 66; i++) {
    res.push(h[j][i] - target[j][i]); tilt.push(Math.atan(Math.hypot(h[j][i + 1] - h[j][i - 1], h[j + 1][i] - h[j - 1][i]) / (2 * step)) * 180 / Math.PI)
  }
  const mean = res.reduce((a, b) => a + b, 0) / res.length
  // lumps, not slopes: the rms left after a quadratic surface fitted to the interior (as the Blender test measured)
  const pts = []; for (let j = 28; j <= 44; j++) for (let i = 30; i <= 66; i++) pts.push([i - 48, j - 36])
  const basis = ([x, y]) => [1, x, y, x * x, x * y, y * y]
  const A = Array.from({ length: 6 }, () => Array(7).fill(0))
  pts.forEach((pt, k) => { const b = basis(pt); for (let r = 0; r < 6; r++) { for (let c = 0; c < 6; c++) A[r][c] += b[r] * b[c]; A[r][6] += b[r] * res[k] } })
  for (let c = 0; c < 6; c++) { let piv = c; for (let r = c + 1; r < 6; r++) if (Math.abs(A[r][c]) > Math.abs(A[piv][c])) piv = r; [A[c], A[piv]] = [A[piv], A[c]]
    for (let r = 0; r < 6; r++) if (r !== c) { const m = A[r][c] / A[c][c]; for (let k = c; k < 7; k++) A[r][k] -= m * A[c][k] } }
  const coef = A.map((row, r) => row[6] / row[r])
  const fit = pts.map(pt => basis(pt).reduce((t, b, k) => t + b * coef[k], 0))
  const rough = Math.sqrt(res.reduce((a, v, k) => a + (v - fit[k]) ** 2, 0) / res.length)
  let over = 0, under = 0
  h.forEach((row, j) => row.forEach((v, i) => { const e = target[j][i] - v; over = Math.max(over, -e); under = Math.max(under, e) }))
  return { interior_mean: +mean.toFixed(4), roughness_pct: +(100 * rough / 0.1).toFixed(2), over: +over.toFixed(4), under: +under.toFixed(4) }
}

const base = { error: 'depth', tolerance: 0.01, maxRounds: 20, perRound: 12, minGap: 0, undershoot: 0.6, maxDrag: 80, maxPasses: 4, inset: 0, half: 'all', worse: 'stop', targetValues: target }

async function newCover(spacing) {
  const field = makeField()
  const done = await runStrokeLoop({ ...base, add: { kind: 'dab', gain: g, footprint, ...(spacing ? { spacing } : {}) } }, {
    measure: async () => ({ content: [], structuredContent: field.measured() }),
    strokes: async list => ({ content: [], structuredContent: { ran: field.apply(list) } }),
    steps: async () => undefined, aborted: () => false, now: () => 0,
  })
  return { rounds: done.payload.rounds.length, presses: field.presses(), converged: done.payload.converged, ...score(field.h), gain: done.payload.rounds.at(-1)?.gain?.add }
}

// the cover this replaced, verbatim in effect
function oldCover(places, options, footprints, gains) {
  const left = places.map(place => ({ ...place })), picked = []
  while (picked.length < options.perRound) {
    let worst
    for (const place of left) { if (Math.abs(place.e) <= options.tolerance || (place.e < 0 && !options.remove)) continue; if (!worst || Math.abs(place.e) > Math.abs(worst.e)) worst = place }
    if (!worst) break
    const width = footprints.add, gain = gains.add
    const passes = Math.max(1, Math.min(options.maxPasses, Math.round(options.undershoot * Math.abs(worst.e) / gain)))
    const original = places.find(place => place.id === worst.id)
    picked.push({ ...original, e: Math.sign(worst.e) * passes * gain / options.undershoot })
    const sigma = Math.max(1, width) / 2.3548, done = Math.sign(worst.e) * Math.max(Math.abs(worst.e), passes * gain / options.undershoot)
    for (const place of left) place.e -= done * Math.exp(-((place.x - worst.x) ** 2 + (place.y - worst.y) ** 2) / (2 * sigma * sigma))
  }
  return picked
}
async function oldLoop(fp, dabGain) {
  const field = makeField(), options = { ...base, add: { kind: 'dab', gain: dabGain, footprint: fp } }
  const gains = { add: dabGain, remove: dabGain }
  let places = placesOf('depth', field.measured(), options), first = summarise(places), rounds = 0
  for (; rounds < options.maxRounds; rounds++) {
    const picked = oldCover(places, { ...options, remove: false }, { add: fp }, gains)
    if (!picked.length) break
    const planned = picked.map(p => plan(p, options, gains, { x: 0, y: 0 }))
    field.apply(planned.flatMap(p => p.strokes))
    const next = placesOf('depth', field.measured(), options)
    const before = summarise(places), after = summarise(next)
    if ((after.rms > before.rms * 1.02 && after.max >= before.max) || after.rms > first.rms * 1.3) { places = next; rounds++; break }
    gains.add = learn(gains.add, planned, next, true); places = next
  }
  const left = places.filter(p => p.e > options.tolerance).length
  return { rounds, presses: field.presses(), converged: left === 0, ...score(field.h), gain: +gains.add.toFixed(4) }
}

// a 12-point dab's own height, for the old loop's gain (as a test stroke would give it)
const probe = makeField(); probe.apply([{ path: [[192 - 6, 144], [192 + 6, 144]] }]); const dabGain = +probe.h[36][48].toFixed(4)
console.log(JSON.stringify({ R, footprint, footprint_over_R: +(footprint / R).toFixed(2), line_gain: g, dab_gain: dabGain }))
console.log('new, rows half a footprint apart ', JSON.stringify(await newCover()))
console.log('new, rows one radius apart       ', JSON.stringify(await newCover(R)))
console.log('old greedy, footprint as measured', JSON.stringify(await oldLoop(footprint, dabGain)))
console.log('old greedy, footprint 1.24 R     ', JSON.stringify(await oldLoop(1.24 * R, dabGain)))
