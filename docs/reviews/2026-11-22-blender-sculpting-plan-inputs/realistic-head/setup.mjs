// Set-up for the realistic-head test: a sphere in Sculpt Mode (fixture), then the view through the interface: front,
// zoomed out and panned so a head and neck four metres tall fit, and the mapping read from the sphere's own outline.
import { init, q, view, call, steps, sleep, done, win, body } from '/Users/jameskaranja/Developer/projects/mcp-servers/computer-use-mcp/skills/blender-sculpt/scripts/lib.mjs'
import { saveBase, flat, mistOn } from '/Users/jameskaranja/Developer/projects/mcp-servers/computer-use-mcp/skills/blender-sculpt/scripts/sculpt.mjs'
import fs from 'node:fs'
const W = process.env.SCULPT_WORK
const w = await init()
if (process.argv[2] === 'splash') { await call('click', { coordinate: [w.bounds.x + 699, w.bounds.y + 693] }); await sleep(900) }
console.log(JSON.stringify(await q(`import bpy
for o in list(bpy.data.objects): bpy.data.objects.remove(o, do_unlink=True)
bpy.ops.mesh.primitive_uv_sphere_add(radius=1, segments=64, ring_count=32, location=(0,0,0))
o=bpy.context.view_layer.objects.active; o.name="ball"
o.data.remesh_voxel_size=0.07
bpy.ops.object.voxel_remesh(); bpy.ops.object.shade_smooth()
o.use_mesh_mirror_x=True
bpy.ops.object.mode_set(mode='SCULPT')
sp=ctx()["area"].spaces.active
sp.overlay.show_overlays=False; sp.show_gizmo=False
bpy.context.preferences.view.show_splash=False; bpy.context.preferences.edit.undo_steps=256
res["verts"]=len(o.data.vertices)`)))
await sleep(400); try { await q(`import bpy\nctx()["area"].spaces.active.show_region_asset_shelf=False`) } catch {}
await flat()
const v = await view(); const reg = v.region
const c = [reg.x + reg.width / 2, reg.y + reg.height / 2], park = [reg.x + reg.width - 30, reg.y + reg.height - 30]
await steps([{ tool: 'mouse_move', args: { coordinate: park } }, { tool: 'key', args: { text: 'escape' } }, { tool: 'wait', args: { duration: 0.3 } },
  { tool: 'mouse_move', args: { coordinate: c } }, { tool: 'key', args: { text: 'numpad1' } }, { tool: 'wait', args: { duration: 0.4 } }, { tool: 'key', args: { text: 'home' } }, { tool: 'wait', args: { duration: 0.5 } },
  { tool: 'mouse_move', args: { coordinate: park } }, { tool: 'wait', args: { duration: 0.3 } }])
let o = body(await call('measure_capture', {}))
// zoom out a notch at a time, measuring the sphere, until a metre is at most 180 points
for (let n = 0; n < 14 && o.shape.circle.radius > 180; n++) {
  await steps([{ tool: 'scroll', args: { coordinate: c, direction: 'up', amount: 1 } }, { tool: 'wait', args: { duration: 0.4 } }, { tool: 'mouse_move', args: { coordinate: park } }, { tool: 'wait', args: { duration: 0.3 } }])
  o = body(await call('measure_capture', {}))
}
console.log('after zoom', JSON.stringify(o.shape.circle))
// pan: the sphere's top goes 45 points under the viewport's top (Shift + middle drag)
const K0 = o.shape.circle.radius, wantCy = (reg.y - w.bounds.y) + 45 + K0, dy = Math.round(wantCy - o.shape.circle.centre[1])
await steps([{ tool: 'mouse_move', args: { coordinate: c } }, { tool: 'mouse_drag', args: { path: [c, [c[0], c[1] + dy]], button: 'middle', modifiers: ['shift'], steps: 12 } }, { tool: 'wait', args: { duration: 0.4 } },
  { tool: 'mouse_move', args: { coordinate: park } }, { tool: 'wait', args: { duration: 0.3 } }])
o = body(await call('measure_capture', {}))
const C = o.shape.circle.centre, K = o.shape.circle.radius
console.log('after pan', JSON.stringify(o.shape.circle), 'fits', (reg.y - w.bounds.y) + reg.height - (C[1] + 3.08 * K) > 0)
// depth calibration on the sphere, for later
await mistOn()
const row = body(await call('measure_capture', { mode: 'depth', grid: { x0: C[0] - 0.85 * K, y0: C[1], x1: C[0], y1: C[1], step: 0.025 * K } }))
const table = row.values[0].map((grey, i) => { const x = -0.85 + i * 0.025; return [grey, +Math.sqrt(Math.max(0, 1 - x * x)).toFixed(4)] }).filter(([grey, depth]) => depth > 0.2 && grey < 250)
await flat()
await saveBase()
fs.writeFileSync(W + '/map.json', JSON.stringify({ C, K, screen_origin: o.screen_origin, region: reg, park, centre: c, table }))
console.log('map', JSON.stringify({ C, K, table: [table[0], table.at(-1)] }))
await done()
