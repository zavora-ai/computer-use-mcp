// Calibrate the depth view on a unit sphere placed for the purpose (head hidden), in the front view: gray -> how far
// the surface reaches toward the viewer (metres, -Y). Written to depthcal.json. Also checks the screen mapping.
import { init, q, view, done, win, steps } from '/Users/jameskaranja/Developer/projects/mcp-servers/computer-use-mcp/skills/blender-sculpt/scripts/lib.mjs'
import { setPark, setView, seeDepth, seeOutline, eye, flat } from '/Users/jameskaranja/Developer/projects/mcp-servers/computer-use-mcp/skills/blender-sculpt/scripts/sculpt.mjs'
import fs from 'node:fs'
const W = process.env.SCULPT_WORK, M = JSON.parse(fs.readFileSync(W + '/map.json', 'utf8'))
await init(); setPark([M.region.x + M.region.width - 30, M.region.y + M.region.height - 30])
try { await q(`import bpy\nctx()["area"].spaces.active.show_region_asset_shelf=False`) } catch {}
await flat(); await setView('numpad1', M.region)
const v = await view([[0, 0, 0], [1, 0, 0]])
console.log('mapping now', JSON.stringify(v.pts), 'saved', M.cx, M.cy, M.K, 'region', JSON.stringify(v.region))
await q(`import bpy
h=bpy.data.objects["ball"]; bpy.ops.object.mode_set(mode='OBJECT'); h.hide_set(True)
bpy.ops.mesh.primitive_uv_sphere_add(radius=1, segments=96, ring_count=48, location=(0,0,0)); bpy.ops.object.shade_smooth(); bpy.context.view_layer.objects.active.name="calball"`)
const f = await seeDepth('cal')
const ix = x => Math.round(M.cx - win.bounds.x + x * M.K), iy = z => Math.round(M.cy - win.bounds.y - z * M.K)
const table = []
for (let x = 0; x <= 0.975; x += 0.0125) table.push([eye('gray', f, ix(x), iy(0), ix(x), iy(0), 1).rows[0][0], +Math.sqrt(1 - x * x).toFixed(4)])
table.sort((a, b) => a[0] - b[0])
await q(`import bpy
bpy.data.objects.remove(bpy.data.objects["calball"], do_unlink=True)
h=bpy.data.objects["ball"]; h.hide_set(False); bpy.context.view_layer.objects.active=h; h.select_set(True); bpy.ops.object.mode_set(mode='SCULPT')`)
fs.writeFileSync(W + '/depthcal.json', JSON.stringify(table))
console.log('table', table.filter((_, i) => i % 10 === 0).map(r => r.join(':')).join(' '))
const o = await seeOutline('head_back'); console.log('head outline rows', o.rows.length)
await done()
