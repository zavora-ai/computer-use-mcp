// Sculpt helpers on top of lib.mjs: brush, size and strength through Blender's own header; strokes through
// mouse_drag; the screen-only eye (eye.py on a capture); the fixture's read-back for comparison.
import { execFileSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { call, steps, q, shot, sleep, win, stats, body, client, bridgeRead } from './lib.mjs'
const HERE = path.dirname(fileURLToPath(import.meta.url))
const hx = x => win.bounds.x + x, hy = () => win.bounds.y + 97   // the tool header's row, in window points
const eye = (...args) => JSON.parse(execFileSync('python3', ['-I', path.join(HERE, 'eye.py'), ...args.map(String)], { maxBuffer: 1 << 26 }).toString())

async function field(x, value) {
  await steps([{ tool: 'click', args: { coordinate: [hx(x), hy()], count: 2 } }, { tool: 'wait', args: { duration: 0.25 } },
    { tool: 'key', args: { text: 'cmd+a' } }, { tool: 'type', args: { text: String(value) } }, { tool: 'key', args: { text: 'return' } }, { tool: 'wait', args: { duration: 0.25 } }])
}
/** Brush "Size" in pixels (a diameter in 5.3) and strength, typed into the tool header. */
export const setSize = px => field(215, px)
export const setStrength = v => field(365, v)
/** Pick a brush by name from the header's brush selector. */
export async function setBrush(label) {
  await call('click', { coordinate: [hx(80), hy()] }); await sleep(700)
  await call('type', { text: label.toLowerCase() }); await sleep(600)
  const r = body(await call('read_window_text', { region: [150, 110, 1100, 420] }))
  const lines = r.lines.filter(l => l.box.y > 170)
  // A long name is cut short under its thumbnail ("Clay St..."): match what is left of it. An exact name wins.
  const want = label.toLowerCase()
  const cut = l => { const t = l.text.trim().toLowerCase(); const stem = t.replace(/(\.{2,}|…)$/, ''); return stem !== t && stem.length >= 4 && want.startsWith(stem) }
  const hit = lines.find(l => l.text.trim().toLowerCase() === want) ?? lines.find(cut) ?? lines.find(l => l.text.toLowerCase().startsWith(want))
  if (!hit) { await call('key', { text: 'escape' }); throw new Error(`brush not found: ${label} in ${JSON.stringify(lines.map(l => l.text))}`) }
  await call('click', { coordinate: [r.screen_origin.x + hit.box.x + hit.box.w / 2, r.screen_origin.y + hit.box.y - 30] }); await sleep(500)
  const state = body(await bridgeRead('blender_state', { parts: ['brush'] }))
  if (state.brush?.name.toLowerCase() !== want) throw new Error('Brush selection did not take effect: ' + state.brush?.name)
  return state.brush.name
}
/** One or more strokes in one batch: each is {path, modifiers?, pressure?, steps?}. Hover first, as a hand does. */
export async function strokes(list) {
  let batch = []
  const flush = async () => { if (batch.length) { await steps(batch); batch = [] } }
  for (const s of list) {
    batch.push({ tool: 'mouse_move', args: { coordinate: s.path[0] } }, { tool: 'wait', args: { duration: 0.06 } },
      { tool: 'mouse_drag', args: { path: s.path, button: 'left', steps: s.steps ?? 6, ...(s.modifiers ? { modifiers: s.modifiers } : {}), ...(s.pressure !== undefined ? { pressure: s.pressure } : {}) } })
    stats.strokes++
    if (batch.length >= 27) await flush()
  }
  await flush()
}
/** Set a numpad view with the pointer over the viewport, then park the pointer in the corner (its ring is drawn). */
export async function setView(key, region) {
  const c = [region.x + region.width / 2, region.y + region.height / 2]
  await steps([{ tool: 'mouse_move', args: { coordinate: c } }, { tool: 'key', args: { text: key } }, { tool: 'wait', args: { duration: 0.35 } },
    { tool: 'mouse_move', args: { coordinate: [region.x + region.width - 30, region.y + region.height - 30] } }, { tool: 'wait', args: { duration: 0.25 } }])
}
/** The screen-only eye: capture the window and read the mesh's outline from the pixels. Screen coordinates. */
let park = null
export const setPark = p => { park = p }
export async function seeOutline(name) {
  if (park) { await steps([{ tool: 'mouse_move', args: { coordinate: park } }, { tool: 'wait', args: { duration: 0.2 } }]) }
  const s = await shot(name, { width: win.bounds.width })
  const o = eye('outline', s.file)
  const X = x => win.bounds.x + x, Y = y => win.bounds.y + y
  return { file: s.file, cx: X(o.cx), cy: Y(o.cy), r: o.r, rows: o.rows.map(([y, l, r]) => [Y(y), X(l), X(r)]) }
}
export { eye }
/** Reset the mesh to the saved base shape (test set-up, through the fixture). */
export async function saveBase() {
  await q(`import bpy
o=bpy.data.objects["ball"]; bpy.ops.object.mode_set(mode='OBJECT')
co=[0.0]*(3*len(o.data.vertices)); o.data.vertices.foreach_get('co', co); bpy.app.driver_namespace['base']=co
bpy.ops.object.mode_set(mode='SCULPT')`)
}
export async function reset() {
  await q(`import bpy
o=bpy.data.objects["ball"]; bpy.ops.object.mode_set(mode='OBJECT')
o.data.vertices.foreach_set('co', bpy.app.driver_namespace['base']); o.data.update()
bpy.ops.object.mode_set(mode='SCULPT')`)
  await sleep(150)
}
/** Truth from the mesh: the outline as the largest extent along +axis in bands of the other axis (metres). */
export async function truthExtent(axis, bandAxis, sign, values, half = 0.03, slab = null) {
  return (await q(`import bpy, json
o=bpy.data.objects["ball"]; mw=o.matrix_world; vs=[mw @ v.co for v in o.data.vertices]
A="xyz".index("${axis}"); B="xyz".index("${bandAxis}")
out=[]
for b in json.loads('${JSON.stringify(values)}'):
    band=[${sign}*v[A] for v in vs if abs(v[B]-b)<${half}${slab ? ` and abs(v["xyz".index("${slab[0]}")])<${slab[1]}` : ''}]
    out.append(round(max(band),4) if band else None)
res["out"]=out`)).out
}
/** Truth from the mesh, exact: how far the surface reaches toward the front (-Y) at each [x, z], by a ray cast. */
export async function truthDepth(points) {
  return (await q(`import bpy, json
from mathutils import Vector
from mathutils.bvhtree import BVHTree
o=bpy.data.objects["ball"]; me=o.data
tree=BVHTree.FromPolygons([tuple(v.co) for v in me.vertices], [tuple(p.vertices) for p in me.polygons])
out=[]
for x,z in json.loads('${JSON.stringify(points)}'):
    hit=tree.ray_cast(Vector((x,-10.0,z)), Vector((0,1,0)))
    out.append(None if hit[0] is None else round(-hit[0].y,5))
res["out"]=out`)).out
}

/** The depth view: Blender's Mist pass in the viewport (set through the fixture here; in the interface it is
 *  Material Preview, Render Pass, Mist). flat() goes back to the flat white view the outline is read from. */
export const mistOn = async (start = 0.1, depth = 1.2) => { await q(`import bpy
sc=bpy.context.scene
if sc.world is None: sc.world=bpy.data.worlds.new("W")
sc.view_settings.view_transform='Standard'; sc.view_settings.look='None'
ms=sc.world.mist_settings; ms.falloff='LINEAR'; ms.start=${start}; ms.depth=${depth}
sh=ctx()["area"].spaces.active.shading; sh.type='MATERIAL'; sh.render_pass='MIST'`); await sleep(1200) }
export const flat = () => q(`import bpy
sh=ctx()["area"].spaces.active.shading; sh.type='SOLID'; sh.light='FLAT'; sh.color_type='SINGLE'; sh.single_color=(1,1,1); sh.background_type='VIEWPORT'; sh.background_color=(0,0,0)`)
/** Capture the depth view with the pointer parked. */
export async function seeDepth(name) {
  if (park) await steps([{ tool: 'mouse_move', args: { coordinate: park } }, { tool: 'wait', args: { duration: 0.2 } }])
  await mistOn(); const s = await shot(name, { width: win.bounds.width }); await flat(); return s.file
}
/** The normal view: a matcap whose colour is the surface normal (set through the fixture here; in the interface it is
 *  Solid shading, MatCap, the check_normal+y matcap, on a black viewport background). */
export const normalView = async () => { await q(`import bpy
sh=ctx()["area"].spaces.active.shading; sh.type='SOLID'; sh.light='MATCAP'; sh.studio_light='check_normal+y.exr'; sh.color_type='SINGLE'; sh.single_color=(1,1,1); sh.background_type='VIEWPORT'; sh.background_color=(0,0,0)
sh.show_cavity=False; sh.show_object_outline=False; sh.show_specular_highlight=False`); await sleep(400) }
