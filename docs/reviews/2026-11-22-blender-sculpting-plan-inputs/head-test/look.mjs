// A shaded look for judging the surface: three-quarter, front and side, studio light. Also a fold check from the mesh.
import { init, q, view, shot, steps, done, win } from '/Users/jameskaranja/Developer/projects/mcp-servers/computer-use-mcp/skills/blender-sculpt/scripts/lib.mjs'
import { execFileSync } from 'node:child_process'
const name = process.argv[2] ?? 'look'
await init(); const v = await view(); const c = [v.region.x + v.region.width / 2, v.region.y + v.region.height / 2]
const park = { tool: 'mouse_move', args: { coordinate: [v.region.x + v.region.width - 30, v.region.y + v.region.height - 30] } }
await q(`import bpy
sh=ctx()["area"].spaces.active.shading; sh.type='SOLID'; sh.light='STUDIO'; sh.color_type='MATERIAL'; sh.background_type='THEME'`)
const files = []
for (const [tag, keys] of [['q', ['numpad1', 'numpad4', 'numpad4', 'numpad4']], ['f', ['numpad1']], ['s', ['numpad3']]]) {
  await steps([{ tool: 'mouse_move', args: { coordinate: c } }, ...keys.map(text => ({ tool: 'key', args: { text } })), { tool: 'wait', args: { duration: 0.4 } }, park, { tool: 'wait', args: { duration: 0.3 } }])
  files.push((await shot(`${name}_${tag}`, { width: win.bounds.width })).file)
}
await q(`import bpy
sh=ctx()["area"].spaces.active.shading; sh.type='SOLID'; sh.light='FLAT'; sh.color_type='SINGLE'; sh.background_type='VIEWPORT'`)
const out = `${process.env.SCULPT_WORK}/${name}.png`
execFileSync('python3', ['-I', '-c', `
import cv2, numpy as np, sys
ims=[cv2.imread(f)[110:880, 230:920] for f in sys.argv[2:]]
cv2.imwrite(sys.argv[1], cv2.resize(np.hstack(ims), None, fx=0.62, fy=0.62, interpolation=cv2.INTER_AREA))`, out, ...files])
// folds: faces whose normal points inward, and sharp edges
const f = await q(`import bpy, bmesh, math
o=bpy.data.objects["ball"]; bm=bmesh.new(); bm.from_mesh(o.data); bm.normal_update()
inward=0
for face in bm.faces:
    c=face.calc_center_median()
    if c.length>1e-6 and face.normal.dot(c.normalized())<-0.2: inward+=1
sharp=sum(1 for e in bm.edges if len(e.link_faces)==2 and e.calc_face_angle(0)>math.radians(60))
res["faces"]=len(bm.faces); res["inward"]=inward; res["sharp_edges"]=sharp; res["verts"]=len(bm.verts); bm.free()`)
console.log(out, JSON.stringify(f))
await done()
