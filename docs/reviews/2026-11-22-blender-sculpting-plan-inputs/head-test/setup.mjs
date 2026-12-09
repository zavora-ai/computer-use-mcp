// Set-up for the head test (through the fixture): a 1 m sphere scaled to the drawing's width and depth, remeshed,
// in Sculpt Mode with X symmetry, flat white on black. Then the front view through the interface.
import { init, q, view, shot, call, steps, sleep, done, win } from '/Users/jameskaranja/Developer/projects/mcp-servers/computer-use-mcp/skills/blender-sculpt/scripts/lib.mjs'
import { seeOutline, setPark, saveBase } from '/Users/jameskaranja/Developer/projects/mcp-servers/computer-use-mcp/skills/blender-sculpt/scripts/sculpt.mjs'
import fs from 'node:fs'
const W = process.env.SCULPT_WORK
const w = await init()
const v0 = await view(); const corner = [v0.region.x + v0.region.width - 30, v0.region.y + v0.region.height - 30]
// the first-start splash: Continue, then away
await call('click', { coordinate: [w.bounds.x + 699, w.bounds.y + 693] }); await sleep(900)
const r = await q(`import bpy
for o in list(bpy.data.objects): bpy.data.objects.remove(o, do_unlink=True)
bpy.ops.mesh.primitive_uv_sphere_add(radius=1, segments=64, ring_count=32, location=(0,0,0))
o=bpy.context.view_layer.objects.active; o.name="ball"
o.data.remesh_voxel_size=0.05
bpy.ops.object.voxel_remesh(); bpy.ops.object.shade_smooth()
o.use_mesh_mirror_x=True
bpy.ops.object.mode_set(mode='SCULPT')
sp=ctx()["area"].spaces.active
sp.overlay.show_overlays=False; sp.show_gizmo=False
sh=sp.shading; sh.type='SOLID'; sh.light='FLAT'; sh.color_type='SINGLE'; sh.single_color=(1,1,1); sh.background_type='VIEWPORT'; sh.background_color=(0,0,0)
bpy.context.preferences.view.show_splash=False; bpy.context.preferences.edit.undo_steps=256
res["verts"]=len(o.data.vertices)`)
console.log(JSON.stringify(r))
await sleep(400); try { await q(`import bpy
ctx()["area"].spaces.active.show_region_asset_shelf=False`) } catch (e) { console.log('shelf', String(e).slice(0, 120)) }
const v = await view(); const c = [v.region.x + v.region.width / 2, v.region.y + v.region.height / 2]
setPark([v.region.x + v.region.width - 30, v.region.y + v.region.height - 30])
await steps([{ tool: 'mouse_move', args: { coordinate: corner } }, { tool: 'key', args: { text: 'escape' } }, { tool: 'wait', args: { duration: 0.4 } },
  { tool: 'mouse_move', args: { coordinate: c } }, { tool: 'key', args: { text: 'numpad1' } }, { tool: 'wait', args: { duration: 0.5 } }, { tool: 'key', args: { text: 'home' } }, { tool: 'wait', args: { duration: 0.6 } }])
const sphere = await seeOutline('sphere')
console.log('sphere', sphere.cx, sphere.cy, sphere.r)
// the drawing's proportions, then an even mesh again
const T = JSON.parse(fs.readFileSync(W + '/targets.json', 'utf8'))
const sx = (T.front.right - T.front.left) * T.m_per_px / 2, sy = (T.side.right - T.side.left) * T.m_per_px / 2
console.log(JSON.stringify(await q(`import bpy
o=bpy.data.objects["ball"]; bpy.ops.object.mode_set(mode='OBJECT')
o.scale=(${sx}, ${sy}, 1.0); bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)
o.data.remesh_voxel_size=0.05; bpy.ops.object.voxel_remesh(); bpy.ops.object.shade_smooth()
bpy.ops.object.mode_set(mode='SCULPT'); res["verts"]=len(o.data.vertices); res["scale"]=[${sx}, ${sy}]`)))
await saveBase()
fs.writeFileSync(W + '/map.json', JSON.stringify({ cx: sphere.cx, cy: sphere.cy, K: sphere.r, region: v.region }))
const s = await seeOutline('start'); console.log(s.file)
await done()
