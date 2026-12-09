// The typed start: the skull and the neck by exact transforms through the keyboard (Object Mode), then joined.
// Numbers are read off the teacher's silhouettes (targets.json): a skull 2 m wide, 2.4 m deep, 2.86 m crown to chin;
// a neck 1.64 m wide and 1.48 m deep under the back of it. Applying the scale, the remesh and the mode change after
// the join are set-up through the fixture.
import { init, q, steps, done, sleep } from '/Users/jameskaranja/Developer/projects/mcp-servers/computer-use-mcp/skills/blender-sculpt/scripts/lib.mjs'
import { flat, saveBase } from '/Users/jameskaranja/Developer/projects/mcp-servers/computer-use-mcp/skills/blender-sculpt/scripts/sculpt.mjs'
import fs from 'node:fs'
const W = process.env.SCULPT_WORK, M = JSON.parse(fs.readFileSync(W + '/map.json', 'utf8'))
await init()
const t0 = Date.now()
await q(`import bpy\nbpy.ops.object.mode_set(mode='OBJECT')\nbpy.ops.object.select_all(action='DESELECT')\no=bpy.data.objects["ball"]; o.select_set(True); bpy.context.view_layer.objects.active=o`)
const k = text => ({ tool: 'key', args: { text } }), t = text => ({ tool: 'type', args: { text } }), w = s => ({ tool: 'wait', args: { duration: s } })
const hover = { tool: 'mouse_move', args: { coordinate: M.centre } }
const typed = (op, axis, value) => [k(op), k(axis), t(String(value)), k('return'), w(0.15)]
await steps([hover, ...typed('s', 'y', 1.2), ...typed('s', 'z', 1.43), ...typed('g', 'y', 0.2), ...typed('g', 'z', -0.43)])
await steps([hover, k('shift+a'), w(0.5), t('UV Sphere'), w(0.7), k('return'), w(0.6), ...typed('s', 'x', 0.82), ...typed('s', 'y', 0.74), ...typed('s', 'z', 1.15)])
await steps([hover, ...typed('g', 'y', 0.62), ...typed('g', 'z', -1.95)])
const before = await q(`import bpy\nres["objs"]=[[o.name,[round(v,3) for v in o.location],[round(v,3) for v in o.scale]] for o in bpy.data.objects]`)
console.log(JSON.stringify(before.objs))
await steps([hover, k('a'), w(0.2), k('ctrl+j'), w(0.5)])
const typedMs = Date.now() - t0
console.log(JSON.stringify(await q(`import bpy
res["count"]=len(bpy.data.objects)
o=bpy.context.view_layer.objects.active; o.name="ball"
bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)
o.data.remesh_voxel_size=0.07; bpy.ops.object.voxel_remesh(); bpy.ops.object.shade_smooth()
o.use_mesh_mirror_x=True
bpy.ops.object.mode_set(mode='SCULPT'); res["verts"]=len(o.data.vertices)`)), 'typed ms', typedMs)
await flat(); await sleep(300)
await done()
