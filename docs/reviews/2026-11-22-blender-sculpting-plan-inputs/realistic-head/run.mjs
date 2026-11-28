// The realistic-head test, through the server's stroke tools only (measure_capture, mouse_strokes, stroke_loop).
// node run.mjs outline | profile | sockets | measure
import { init, call, steps, sleep, done, body, q } from '/Users/jameskaranja/Developer/projects/mcp-servers/computer-use-mcp/skills/blender-sculpt/scripts/lib.mjs'
import { setBrush, setSize, setStrength, flat, mistOn } from '/Users/jameskaranja/Developer/projects/mcp-servers/computer-use-mcp/skills/blender-sculpt/scripts/sculpt.mjs'
import fs from 'node:fs'
const W = process.env.SCULPT_WORK, stage = process.argv[2]
const M = JSON.parse(fs.readFileSync(W + '/map.json', 'utf8')), T = JSON.parse(fs.readFileSync(W + '/targets.json', 'utf8'))
await init()
const { C, K, park, centre } = M, Ytop = C[1] - K, Hpx = T.height_m * K
const af = T.front.m_per_px * K, as = T.side.m_per_px * K
const target = { front: { image: `${W}/target_front.png`, place: [af, C[0] - T.front.cx * af, Ytop - T.front.top * af] },
  side: { image: `${W}/target_side.png`, place: [as, C[0] - T.side.widest_cx * as, Ytop - T.side.top * as] } }
const hover = { tool: 'mouse_move', args: { coordinate: centre } }, parkStep = [{ tool: 'mouse_move', args: { coordinate: park } }, { tool: 'wait', args: { duration: 0.2 } }]
const viewKey = key => [hover, { tool: 'key', args: { text: key } }, { tool: 'wait', args: { duration: 0.35 } }]
const log = []; const t0 = Date.now()
const note = row => { log.push({ at_s: +((Date.now() - t0) / 1000).toFixed(1), ...row }); console.log(JSON.stringify(log.at(-1))) }
const compare = async which => { await steps([...viewKey(which === 'front' ? 'numpad1' : 'numpad3'), ...parkStep]); const m = body(await call('measure_capture', { mode: 'compare', rays: 72, origin: C, target: target[which] })); return { overlap: m.target.overlap, max: m.gaps.max, rms: m.gaps.rms } }

if (stage === 'outline') {
  console.log('brush', await setBrush('Grab')); await setStrength(0.5)
  // the teacher's Grab is several times the size of the head, so a pull stretches the whole form, not its edge
  for (const [size, tol, cycles] of JSON.parse(process.argv[3] ?? '[[900, 10, 4], [450, 7, 3]]')) {
    await setSize(size)
    for (let cycle = 0; cycle < cycles; cycle++) {
      for (const which of ['front', 'side']) {
        const r = body(await call('stroke_loop', {
          error: 'gaps', tolerance: tol, max_rounds: 4, per_round: 5, min_gap: size * 0.5, max_drag: size * 0.45, inset: 8, undo_key: 'cmd+z',
          ...(which === 'front' ? { half: 'right' } : {}),
          measure: { rays: 72, origin: C, target: target[which] }, add: { kind: 'drag', gain: 0.45 }, remove: { kind: 'drag', gain: 0.45 },
          before_measure: [...viewKey(which === 'front' ? 'numpad1' : 'numpad3'), ...parkStep],
        }))
        note({ stage, size, cycle, view: which, start: r.start, final: r.final, rounds: r.rounds?.length, strokes: r.strokes, ms: r.ms, stopped: r.stopped ?? r.error ?? null })
        // an even mesh again after the pulls, as the teacher does (Ctrl+R)
      }
    }
    note({ stage, size, front: await compare('front'), side: await compare('side') })
  }
}
if (stage === 'profile') {
  // the face's centre-line profile: strokes from the front view, as wide as the face is there; read from the side
  console.log('brush', await setBrush('Draw')); await setSize(70); await setStrength(0.5)
  for (const [name, from, to, widthM, tol] of [['brow to nose', 0.24, 0.47, 0.34, 6], ['mouth and chin', 0.47, 0.71, 0.46, 6], ['whole face', 0.24, 0.71, 0.36, 5]]) {
    const r = body(await call('stroke_loop', {
      error: 'rows_left', tolerance: tol, max_rounds: 8, per_round: 4, min_gap: 40, max_passes: 3, undo_key: 'cmd+z', inset: 0,
      y_range: [Ytop + from * Hpx, Ytop + to * Hpx],
      measure: { rows: 4, target: target.side },
      add: { kind: 'dab', length: widthM * K, offset: [12, 0], gain: 2.5 }, remove: { kind: 'dab', length: widthM * K, offset: [12, 0], gain: 2.5, modifiers: ['ctrl'] },
      place: { x: C[0] },
      before_measure: [...viewKey('numpad3'), ...parkStep], before_strokes: viewKey('numpad1'),
    }))
    note({ stage, name, start: r.start, final: r.final, rounds: r.rounds?.length, strokes: r.strokes, ms: r.ms, stopped: r.stopped ?? r.error ?? null })
  }
  note({ stage, front: await compare('front'), side: await compare('side') })
}
if (stage === 'sockets') {
  // the depth view has to be calibrated on a known shape that reaches as far forward as the face does: a 1.6 m sphere,
  // shown alone for a moment (set-up through the fixture)
  await steps([...viewKey('numpad1'), ...parkStep])
  await q(`import bpy
h=bpy.data.objects["ball"]; bpy.ops.object.mode_set(mode='OBJECT'); h.hide_set(True)
bpy.ops.mesh.primitive_uv_sphere_add(radius=1.6, segments=96, ring_count=48, location=(0,0,0)); bpy.ops.object.shade_smooth(); bpy.context.view_layer.objects.active.name="calball"`)
  await mistOn()
  const row = body(await call('measure_capture', { mode: 'depth', grid: { x0: C[0] - 1.5 * K, y0: C[1], x1: C[0], y1: C[1], step: 0.03 * K } }))
  const table = row.values[0].map((grey, i) => { const x = -1.5 + i * 0.03; return [grey, +Math.sqrt(Math.max(0, 2.56 - x * x)).toFixed(4)] }).filter(([grey, depth]) => depth > 0.4 && grey < 250)
  await q(`import bpy
bpy.data.objects.remove(bpy.data.objects["calball"], do_unlink=True)
h=bpy.data.objects["ball"]; h.hide_set(False); bpy.context.view_layer.objects.active=h; h.select_set(True); bpy.ops.object.mode_set(mode='SCULPT')`)
  console.log('table', table.length, JSON.stringify([table[0], table.at(-1)]))
  console.log('brush', await setBrush('Draw')); await setSize(70); await setStrength(0.5)
  await steps(parkStep); await mistOn()
  const grid = { x0: C[0] + 0.08 * K, y0: C[1] + 0.02 * K, x1: C[0] + 0.80 * K, y1: C[1] + 0.52 * K, step: 0.06 * K }
  const base = body(await call('measure_capture', { mode: 'depth', grid, scale: table }))
  const E = { x: 0.42, z: -0.27, a: 0.30, b: 0.17, d: 0.14 }
  const values = base.values.map((r, j) => r.map((d, i) => { if (d === null) return null; const x = (grid.x0 + i * grid.step - C[0]) / K, z = -(grid.y0 + j * grid.step - C[1]) / K; return +(d - E.d * Math.max(0, 1 - ((x - E.x) / E.a) ** 2 - ((z - E.z) / E.b) ** 2)).toFixed(4) }))
  const r = body(await call('stroke_loop', {
    error: 'depth', tolerance: 0.025, max_rounds: 12, per_round: 5, max_passes: 3, undo_key: 'cmd+z',
    measure: { grid, scale: table }, target_values: values,
    add: { kind: 'dab', length: 12, gain: 0.02, footprint: 45 }, remove: { kind: 'dab', length: 12, gain: 0.02, footprint: 45, modifiers: ['ctrl'] },
    before_measure: parkStep,
  }))
  await flat()
  note({ stage, clamped_at_start: base.clamped ?? 0, start: r.start, final: r.final, rounds: r.rounds?.length, strokes: r.strokes, ms: r.ms, undone: (r.rounds ?? []).filter(x => x.undone).length, stopped: r.stopped ?? r.error ?? r.message ?? null })
  note({ stage, front: await compare('front'), side: await compare('side') })
}
if (stage === 'measure') note({ stage, front: await compare('front'), side: await compare('side') })
fs.appendFileSync(W + '/run_log.jsonl', log.map(r => JSON.stringify(r)).join('\n') + '\n')
console.log('stage seconds', ((Date.now() - t0) / 1000).toFixed(1))
await done()
