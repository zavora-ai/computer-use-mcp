// Eyeballs by exact operations through the keyboard: add a sphere from the Add menu's search, then typed scale and
// moves, then a typed duplicate for the other eye. The socket's depth comes from the depth view.
import { init, done, stats, win, q, steps, sleep, call } from '/Users/jameskaranja/Developer/projects/mcp-servers/computer-use-mcp/skills/blender-sculpt/scripts/lib.mjs'
import { setPark, setView, eye, seeDepth, flat } from '/Users/jameskaranja/Developer/projects/mcp-servers/computer-use-mcp/skills/blender-sculpt/scripts/sculpt.mjs'
import fs from 'node:fs'
const W = process.env.SCULPT_WORK, t0 = Date.now()
const M = JSON.parse(fs.readFileSync(W + '/map.json', 'utf8')), CAL = JSON.parse(fs.readFileSync(W + '/depthcal.json', 'utf8'))
await init(); setPark([M.region.x + M.region.width - 30, M.region.y + M.region.height - 30])
const depthOf = g => { if (g <= CAL[0][0]) return CAL[0][1]; for (let i = 1; i < CAL.length; i++) if (g <= CAL[i][0]) { const [g0, d0] = CAL[i - 1], [g1, d1] = CAL[i]; return d0 + (d1 - d0) * (g - g0) / Math.max(1e-6, g1 - g0) } return CAL.at(-1)[1] }
const f = await seeDepth('eye_floor')
const px = Math.round(M.cx - win.bounds.x + 0.337 * M.K), py = Math.round(M.cy - win.bounds.y + 0.12 * M.K)
const floor = depthOf(eye('gray', f, px, py, px, py, 1).rows[0][0])
const R = 0.14, y = -(floor - R + 0.035)   // the ball's front stands 3.5 cm proud of the socket's floor
console.log('socket floor reaches', floor.toFixed(3), 'm; eyeball centre y', y.toFixed(3))
await q(`import bpy
bpy.ops.object.mode_set(mode='OBJECT'); bpy.ops.object.select_all(action='DESELECT')`)
const c = [M.region.x + M.region.width / 2, M.region.y + M.region.height / 2]
const k = text => ({ tool: 'key', args: { text } }), t = text => ({ tool: 'type', args: { text } }), w = s => ({ tool: 'wait', args: { duration: s } })
await steps([{ tool: 'mouse_move', args: { coordinate: c } }, k('shift+a'), w(0.5), t('UV Sphere'), w(0.7), k('return'), w(0.6)])
let st = await q(`import bpy
o=bpy.context.view_layer.objects.active; res["active"]=o.name if o else None; res["objects"]=[x.name for x in bpy.data.objects]`)
console.log('after add', JSON.stringify(st))
if (st.objects.length < 2) { console.log('ADD FAILED'); await call('key', { text: 'escape' }); await done(1) }
await steps([{ tool: 'mouse_move', args: { coordinate: c } },
  k('s'), t(String(R)), k('return'), w(0.2),
  k('g'), k('x'), t('0.337'), k('return'), w(0.2),
  k('g'), k('y'), t(y.toFixed(3)), k('return'), w(0.2),
  k('g'), k('z'), t('-0.12'), k('return'), w(0.2),
  k('shift+d'), k('x'), t('-0.674'), k('return'), w(0.3)])
st = await q(`import bpy
res["objs"]=[[o.name,[round(v,3) for v in o.location],[round(v,3) for v in o.scale]] for o in bpy.data.objects]
for o in bpy.data.objects:
    if o.name!="ball": bpy.ops.object.select_all(action='DESELECT'); o.select_set(True); bpy.context.view_layer.objects.active=o; bpy.ops.object.shade_smooth()
bpy.ops.object.select_all(action='DESELECT'); h=bpy.data.objects["ball"]; h.select_set(True); bpy.context.view_layer.objects.active=h; bpy.ops.object.mode_set(mode='SCULPT')`)
console.log(JSON.stringify(st.objs))
console.log('DONE', JSON.stringify({ seconds: +((Date.now() - t0) / 1000).toFixed(1), waits: stats.waits }))
await done()
