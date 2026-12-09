// Live check of the 8.0 stroke tools against Blender: measure_capture, mouse_strokes, stroke_loop, and the step checks.
import { init, view, done, call, q, sleep, win, body, client } from '/Users/jameskaranja/Developer/projects/mcp-servers/computer-use-mcp/skills/blender-sculpt/scripts/lib.mjs'
import { setBrush, setSize, setStrength, saveBase, reset, truthDepth, mistOn, flat } from '/Users/jameskaranja/Developer/projects/mcp-servers/computer-use-mcp/skills/blender-sculpt/scripts/sculpt.mjs'
import fs from 'node:fs'
const W = process.env.SCULPT_WORK, out = {}
const check = (name, ok, detail) => { out[name] = { ok, detail }; console.log(ok ? 'PASS' : 'FAIL', name, JSON.stringify(detail)) }
await init(); const v = await view(); const park = [v.region.x + v.region.width - 30, v.region.y + v.region.height - 30]
const parkStep = [{ tool: 'mouse_move', args: { coordinate: park } }, { tool: 'wait', args: { duration: 0.2 } }]
await saveBase(); await flat()
await call('run_steps', { steps: parkStep })

// 1. the outline of the sphere
let t = Date.now()
const o = body(await call('measure_capture', { rays: 8 }))
check('outline', Math.abs(o.shape.circle.radius - 290) < 2 && o.rays.reach.every(r => Math.abs(r - 290) < 3), { circle: o.shape.circle, ms: Date.now() - t })
const C = o.shape.circle.centre, K = o.shape.circle.radius, S = o.screen_origin

// 2. one Grab stroke through mouse_strokes; where it changed
console.log('brush', await setBrush('Grab')); await setSize(200); await setStrength(0.5)
await call('run_steps', { steps: parkStep })
await call('measure_capture', { mode: 'change' })
const edge = [S.x + C[0] + K - 6, S.y + C[1]]
const drawn = body(await call('mouse_strokes', { strokes: [{ path: [edge, [edge[0] + 60, edge[1]]] }] }))
await call('run_steps', { steps: parkStep })
const ch = body(await call('measure_capture', { mode: 'change' }))
const o2 = body(await call('measure_capture', {}))
check('one stroke moved the edge, and the change is at the two edges (mirror)', drawn.ran === 1 && o2.shape.box[2] - o.shape.box[2] > 20 && ch.changed === true && ch.boxes.length >= 2,
  { ran: drawn.ran, width_before: o.shape.box[2], width_after: o2.shape.box[2], boxes: ch.boxes })

// 3. the loop: grab the sphere out to an ellipse 315 wide, right side only (the mirror does the left)
await reset()
t = Date.now()
const loop = body(await call('stroke_loop', {
  error: 'gaps', tolerance: 3, max_rounds: 10, half: 'right', min_gap: 80, per_round: 5,
  measure: { rays: 72, origin: C, target: { image: `${W}/target_ellipse.png`, place: [1, 0, 0] } },
  add: { kind: 'drag', gain: 0.45 }, before_measure: parkStep,
}))
const o3 = body(await call('measure_capture', { mode: 'compare', rays: 72, origin: C, target: { image: `${W}/target_ellipse.png`, place: [1, 0, 0] } }))
check('stroke_loop reached the target outline', loop.converged === true && o3.target.overlap > 0.985,
  { start: loop.start, final: loop.final, rounds: loop.rounds.length, strokes: loop.strokes, loop_ms: loop.ms, wall_ms: Date.now() - t, overlap: o3.target.overlap, gaps_max: o3.gaps.max })

// 4. a step checked on where it changed and on a measured number
await reset(); console.log('brush', await setBrush('Draw')); await setSize(70)
const centre = [S.x + C[0], S.y + C[1]]
const stepped = body(await call('run_steps', { steps: [
  ...parkStep,
  { tool: 'mouse_strokes', args: { strokes: [{ path: [[centre[0], centre[1] - 8], [centre[0], centre[1] + 8]], repeat: 2 }] }, expect: { changed: true, within: [C[0] - 80, C[1] - 80, 160, 160], timeout_ms: 2500 } },
  ...parkStep,
  { tool: 'wait', args: { duration: 0.1 }, expect: { measure: { mode: 'outline' }, value: 'shape.circle.radius', above: 280, below: 300 } },
] }))
check('a stroke step checked on where it changed, then on a measured radius', stepped.steps[2].expect === 'met' && stepped.steps[5].expect === 'met',
  { change: stepped.steps[2].change, measured: stepped.steps[5].measured })

// 5. depth: the Mist view read on a grid and calibrated on the sphere itself; then a dent measured against the mesh
await reset(); await call('run_steps', { steps: parkStep }); await mistOn()
const row = body(await call('measure_capture', { mode: 'depth', grid: { x0: C[0] - 0.9 * K, y0: C[1] + 0.3 * K, x1: C[0], y1: C[1] + 0.3 * K, step: 0.05 * K } }))
const table = row.values[0].map((grey, i) => { const x = -0.9 + i * 0.05; return [grey, +Math.sqrt(Math.max(0, 1 - x * x - 0.09)).toFixed(4)] })
const grid = { x0: C[0] + 0.25 * K, y0: C[1] - 0.35 * K, x1: C[0] + 0.45 * K, y1: C[1] - 0.15 * K, step: 0.05 * K }
const before = body(await call('measure_capture', { mode: 'depth', grid, scale: table }))
await flat()
const dent = [S.x + C[0] + 0.35 * K, S.y + C[1] - 0.25 * K]
await call('mouse_strokes', { strokes: [{ path: [[dent[0], dent[1] - 8], [dent[0], dent[1] + 8]], repeat: 4, modifiers: ['ctrl'] }] })
await call('run_steps', { steps: parkStep }); await mistOn()
const after = body(await call('measure_capture', { mode: 'depth', grid, scale: table }))
await flat()
const eyeDent = Math.max(...before.values.flatMap((r, j) => r.map((d, i) => d - after.values[j][i])))
const pts = []; for (let j = 0; j < before.values.length; j++) for (let i = 0; i < before.values[0].length; i++) pts.push([0.25 + i * 0.05, 0.35 - j * 0.05])
const truthNow = await truthDepth(pts); await reset(); const truthBase = await truthDepth(pts)
const truthDent = Math.max(...truthNow.map((d, i) => truthBase[i] - d))
check('depth view through measure_capture agrees with the mesh on a dent', Math.abs(eyeDent - truthDent) < 0.012, { screen_m: +eyeDent.toFixed(4), mesh_m: +truthDent.toFixed(4), unit: before.unit })
fs.writeFileSync(W + '/live_tools.json', JSON.stringify(out, null, 1))
await done()
