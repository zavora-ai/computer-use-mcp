// Sculpt a nose-like bump to a target profile with Draw strokes, closed loop: undershoot, measure, correct.
// node nose.mjs screen|fixture   (which eye measures the profile between batches; the other is only logged)
import { init, view, done, stats, q } from '/Users/jameskaranja/Developer/projects/mcp-servers/computer-use-mcp/skills/blender-sculpt/scripts/lib.mjs'
import { setBrush, setSize, setStrength, strokes, seeOutline, saveBase, reset, truthDepth, setPark, setView } from '/Users/jameskaranja/Developer/projects/mcp-servers/computer-use-mcp/skills/blender-sculpt/scripts/sculpt.mjs'
import fs from 'node:fs'
const EYE = process.argv[2] ?? 'screen'
const SIZE = Number(process.argv[3] ?? 70), TOL = 0.01, UNDER = 0.6
const t0 = Date.now()
await init(); const v = await view(); const region = v.region
setPark([region.x + region.width - 30, region.y + region.height - 30])
await reset()
console.log('brush', await setBrush('Draw')); await setSize(SIZE); await setStrength(0.5)
await setView('numpad1', region); const front = await seeOutline('n_front_base')
await setView('numpad3', region); const side = await seeOutline('n_side_base')
const K = side.r
const zs = []; for (let z = 0.40; z >= -0.4501; z -= 0.025) zs.push(+z.toFixed(3))
const target = z => 0.20 * Math.exp(-(((z + 0.05) / (z > -0.05 ? 0.16 : 0.09)) ** 2))
const truth0 = await truthDepth(zs.map(z => [0, z]))
const truthD = async () => (await truthDepth(zs.map(z => [0, z]))).map((y, i) => y - truth0[i])
let frontSide = null
function screenD(o) {
  const rowAt = (rows, y) => rows.find(r => r[0] === Math.round(y))
  const d = zs.map(z => { const y = side.cy - z * K; const a = rowAt(o.rows, y), b = rowAt(side.rows, y); return a && b ? [(b[1] - a[1]) / K, (a[2] - b[2]) / K] : [0, 0] })
  if (!frontSide) frontSide = d.reduce((s, x) => s + Math.abs(x[0]) - Math.abs(x[1]), 0) > 0 ? 0 : 1
  return d.map(x => x[frontSide])
}
const errOf = d => zs.map((z, i) => target(z) - d[i])
const summary = e => ({ max: +Math.max(...e.map(Math.abs)).toFixed(4), rms: +Math.sqrt(e.reduce((a, x) => a + x * x, 0) / e.length).toFixed(4) })
let perPass = 0.038 * (SIZE / 100), log = [], d = zs.map(() => 0), iter = 0
for (; iter < 14; iter++) {
  const e = errOf(d)
  const hi = e.reduce((a, x, i) => x > e[a] ? i : a, 0), lo = e.reduce((a, x, i) => x < e[a] ? i : a, 0)
  if (e[hi] < TOL && e[lo] > -TOL) break
  const add = e[hi] >= -e[lo]
  const i = add ? hi : lo, need = Math.abs(e[i])
  const passes = Math.max(1, Math.min(6, Math.round(UNDER * need / perPass)))
  const y = front.cy - zs[i] * K, x = Math.round(front.cx)
  await setView('numpad1', region)
  await strokes(Array.from({ length: passes }, (_, k) => ({ path: k % 2 ? [[x, y + 8], [x, y - 8]] : [[x, y - 8], [x, y + 8]], steps: 6, ...(add ? {} : { modifiers: ['ctrl'] }) })))
  await setView('numpad3', region)
  const o = await seeOutline(`n_${EYE}_${iter}`)
  const ds = screenD(o), dt = await truthD()
  const before = d[i]
  d = EYE === 'screen' ? ds : dt
  const got = Math.abs(d[i] - before) / passes
  if (got > 0.003) perPass = 0.5 * perPass + 0.5 * got
  const row = { iter, z: zs[i], op: add ? 'add' : 'sub', passes, need: +need.toFixed(3), got_per_pass: +got.toFixed(4), eye_err: summary(errOf(ds)), truth_err: summary(errOf(dt)), eyes_differ_max: +Math.max(...ds.map((x, k) => Math.abs(x - dt[k]))).toFixed(4) }
  log.push(row); console.log(JSON.stringify(row))
}
const dt = await truthD()
const final = { eye: EYE, size: SIZE, iterations: iter, strokes: stats.strokes, seconds: +((Date.now() - t0) / 1000).toFixed(1), truth_err: summary(errOf(dt)), calls: stats.calls, waits: stats.waits }
console.log('FINAL', JSON.stringify(final))
fs.writeFileSync(process.env.SCULPT_WORK + `/nose_${EYE}.json`, JSON.stringify({ final, log, zs, target: zs.map(target), truth: dt }, null, 1))
await q(`import bpy
bpy.ops.wm.save_as_mainfile(filepath="${process.env.SCULPT_WORK}/nose_${EYE}.blend", copy=True)`)
await done()
