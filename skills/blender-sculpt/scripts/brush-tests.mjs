// Brush tests M1 and M3 (docs/reviews/2026-11-25-agent-sculpting-limits-research.md).
// M1: Draw's height and width, predicted from Blender 5.3's brush code, against what a real mouse stroke does, at two
//     strengths, two zooms, and in View and Scene size units.
// M3: the same raise made as a few long strokes and as many short dabs (stroke_loop's dab: a 12-point drag), scored by
//     how rough the result is.
// cover: stroke_loop's row cover (runStrokeLoop) against a 40 mm plateau, rows half a footprint apart and one radius
//     apart; DRY=1 prints the first round's plan and strokes nothing.
// Every stroke goes through computer-use-mcp's mouse (mouse_strokes). The fixture (fixture.py) only loads the test
// file, sets the brush and the view, and reads the mesh back. The viewport stays in its shaded Solid view throughout.
//
//   SCULPT_WORK=<work dir of the running Blender> BRUSH_OUT=<results dir> node brush-tests.mjs open <sphere.blend>
//   ... node brush-tests.mjs m1 | m3 | look
import fs from 'node:fs'
import path from 'node:path'
import { init, call, q, sleep, steps, shot, done, view, win } from './lib.mjs'
import { setBrush } from './sculpt.mjs'

const OUT = process.env.BRUSH_OUT
if (!OUT) throw new Error('set BRUSH_OUT')
fs.mkdirSync(OUT, { recursive: true })
const log = o => fs.appendFileSync(path.join(OUT, 'log.jsonl'), JSON.stringify({ t: new Date().toISOString(), ...o }) + '\n')
const save = (name, o) => fs.writeFileSync(path.join(OUT, name), JSON.stringify(o, null, 1))
const [stage, arg] = process.argv.slice(2)

// --- Blender's brush mathematics as read at v5.3.0 (the review's table), used for the predictions ---------------------
function falloff(preset, t) {               // t = distance / radius
  if (t >= 1) return 0
  const p = 1 - t
  switch (preset) {
    case 'SMOOTH': return 3 * p * p - 2 * p * p * p
    case 'SMOOTHER': return p * p * p * (p * (p * 6 - 15) + 10)
    case 'SPHERE': return Math.sqrt(2 * p - p * p)
    case 'ROOT': return Math.sqrt(p)
    case 'SHARP': return p * p
    case 'LIN': return p
    case 'POW4': return p ** 4
    case 'INVSQUARE': return p * (2 - p)
    case 'CONSTANT': return 1
    default: throw new Error('falloff preset not modelled: ' + preset)
  }
}
/** Dabs laid `spacing` percent of the diameter apart: the largest sum of their falloff at a point on the line. */
function overlapSum(preset, spacing) {
  const n = Math.floor(100 / spacing), h = spacing / 50
  let max = 0
  for (let i = 0; i < 10; i++) {
    const x0 = i / 10 - 1
    let sum = 0
    for (let k = 0; k < n; k++) { const xx = Math.abs(x0 + k * h); if (xx < 1) sum += falloff(preset, xx) }
    max = Math.max(max, sum)
  }
  return max
}
/** Predicted centre-line height of one long Draw pass, and its height profile across the stroke (z / R from 0 to 1). */
function predictDraw({ R, s, p, preset, spacing, atten }) {
  const S = overlapSum(preset, spacing), o = atten && spacing < 100 ? 1 / S : 1
  const h = spacing / 50
  const across = []
  for (let zz = 0; zz <= 1.0001; zz += 0.05) {
    let best = 0
    for (let i = 0; i < 10; i++) {          // the phase between dabs that gives the most, as on the centre line
      const x0 = i / 10 - 1
      let sum = 0
      for (let k = -Math.ceil(1 / h) - 1; k <= Math.ceil(2 / h) + 1; k++) { const dx = x0 + k * h; sum += falloff(preset, Math.hypot(dx, zz)) }
      best = Math.max(best, sum)
    }
    across.push([Math.round(zz * 100) / 100, R * s * s * p * o * best])
  }
  return { height: R * s * s * p * o * S, o, S, across, linear_in_s: R * s * p * o * S }
}

/** The predicted profile (pairs of z / R and height) read at one offset from the stroke's line. */
function atOffset(across, t) {
  for (let i = 1; i < across.length; i++) if (across[i][0] >= t) { const [t0, h0] = across[i - 1], [t1, h1] = across[i]; return h0 + (h1 - h0) * (t - t0) / (t1 - t0) }
  return 0
}

// --- set-up and read-back through the fixture --------------------------------------------------------------------------
const brushState = `ts=bpy.context.tool_settings; b=ts.sculpt.brush; u=ts.sculpt.unified_paint_settings
res["brush"]=dict(name=b.name, size=b.size, unprojected_size=b.unprojected_size, strength=b.strength, unit=b.use_locked_size, spacing=b.spacing, atten=b.use_space_attenuation, preset=getattr(b,"curve_distance_falloff_preset",None) or getattr(b,"curve_preset",None), pressure_strength=b.use_pressure_strength, hardness=b.hardness, auto_smooth=b.auto_smooth_factor, stroke=b.stroke_method, scene_spacing=b.use_scene_spacing, unified_size=b.use_unified_size, unified_strength=b.use_unified_strength)
res["ups"]=dict(size=u.size, unprojected_size=u.unprojected_size, unit=u.use_locked_size, unified_size=u.use_unified_size, strength=u.strength, unified_strength=u.use_unified_strength)`
const readBrush = () => q(`import bpy\n${brushState}`)
async function brushSet({ unit, size, strength, sceneDiam }) {
  return q(`import bpy
ts=bpy.context.tool_settings; b=ts.sculpt.brush; u=ts.sculpt.unified_paint_settings
for t in (b, u):
    t.use_locked_size='${unit}'
    t.size=${size}
${sceneDiam ? `    t.unprojected_size=${sceneDiam}` : ''}
b.strength=${strength}; u.strength=${strength}
${brushState}`)
}
let V = null                                  // the current view: screen centre of the origin and points per metre
async function frontView(ppu) {
  let dist = 6
  for (let i = 0; i < 4; i++) {
    await q(`import bpy, math
from mathutils import Euler, Vector
a=ctx()["area"]; r3d=a.spaces.active.region_3d
r3d.view_perspective='ORTHO'; r3d.view_rotation=Euler((math.pi/2,0,0)).to_quaternion(); r3d.view_location=Vector((0,0,0)); r3d.view_distance=${dist}
a.tag_redraw()`)
    await sleep(350)
    const v = await view([[0, 0, 0], [1, 0, 0]])
    const got = v.pts[1][0] - v.pts[0][0]
    if (Math.abs(got - ppu) < 0.3) { V = { c: v.pts[0], ppu: got, dist, region: v.region, dir: v.dir }; return V }
    dist *= got / ppu
  }
  throw new Error('could not set the view')
}
/** Turn the view to look across the front at a grazing angle, under the same studio light (for the look only). */
async function oblique() {
  await q(`import bpy, math
from mathutils import Euler
a=ctx()["area"]; r3d=a.spaces.active.region_3d; r3d.view_rotation=Euler((math.radians(75),0,math.radians(-30))).to_quaternion(); a.tag_redraw()`)
  await sleep(400)
}
const P = (x, z) => [Math.round((V.c[0] + V.ppu * x) * 10) / 10, Math.round((V.c[1] - V.ppu * z) * 10) / 10]
const park = () => [V.region.x + V.region.width - 70, V.region.y + V.region.height - 70]

async function measure(spec) {
  return q(`import bpy, numpy as np, json
spec=json.loads('${JSON.stringify(spec)}')
o=bpy.data.objects["ball"]; me=o.data; n=len(me.vertices)
co=np.empty(n*3, np.float32); me.vertices.foreach_get('co', co); co=co.reshape(-1,3).astype(np.float64)
ns=bpy.app.driver_namespace
if spec.get('save'):
    ns['cu_base']=co.copy(); res['saved']=n; res['sum']=float(np.abs(co).sum())
else:
    B=ns['cu_base']; d=co-B; nr=B/np.linalg.norm(B,axis=1)[:,None]; h=(d*nr).sum(1); mag=np.linalg.norm(d,axis=1)
    front=B[:,1]<0
    res['moved']=int((mag>1e-6).sum()); res['max_mag']=float(mag.max()); res['h_max']=float(h.max()); res['h_min']=float(h.min())
    if 'line' in spec:
        z0,xa,xb=spec['line']; mid=(xa+xb)/2; half=(xb-xa)/2
        band=front&(np.abs(B[:,2]-z0)<0.0125)&(np.abs(B[:,0]-mid)<half*0.4); hb=h[band]
        res['centre']=dict(median=float(np.median(hb)), mean=float(hb.mean()), sd=float(hb.std()), n=int(band.sum()), offset=float(np.abs(B[band,2]-z0).mean()))
        cross=front&(np.abs(B[:,0]-mid)<0.0125); zs=B[cross,2]-z0; hs=h[cross]
        k=np.floor(zs/0.0125).astype(int); prof={}
        for kk,v in zip(k,hs): prof.setdefault(int(kk),[]).append(float(v))
        res['cross']=[[round((kk+0.5)*0.0125,5), round(float(np.mean(v)),6)] for kk,v in sorted(prof.items()) if abs((kk+0.5)*0.0125)<0.4]
        c=res['centre']['median']; sel=hs>0.01*c
        res['extent']=[float(zs[sel].min()), float(zs[sel].max())] if sel.any() else None
        pr=np.array(res['cross']); above=pr[pr[:,1]>=c/2,0]
        res['fwhm']=float(above.max()-above.min()) if len(above) else None
        al=front&(np.abs(B[:,2]-z0)<0.0125)&(np.abs(B[:,0]-mid)<half*0.8)
        res['along']=dict(sd=float(h[al].std()), mean=float(h[al].mean()))
    if 'rect' in spec:
        xa,xb,za,zb=spec['rect']
        sel=front&(B[:,0]>xa)&(B[:,0]<xb)&(B[:,2]>za)&(B[:,2]<zb)
        x=B[sel,0]; z=B[sel,2]; hv=h[sel]
        A=np.stack([np.ones_like(x),x,z,x*x,x*z,z*z],1); coef,*_=np.linalg.lstsq(A,hv,rcond=None); r=hv-A@coef
        gx=np.floor(x/0.025).astype(int); gz=np.floor(z/0.025).astype(int); cells={}
        for a,b2,v in zip(gx,gz,r): cells.setdefault((int(a),int(b2)),[]).append(float(v))
        m={k:float(np.mean(v)) for k,v in cells.items()}
        rows={}; cols={}
        for (a,b2),v in m.items(): rows.setdefault(b2,[]).append(v); cols.setdefault(a,[]).append(v)
        res['rect']=dict(n=int(sel.sum()), mean=float(hv.mean()), sd=float(hv.std()), resid_rms=float(np.sqrt((r*r).mean())),
            resid_p2v=float(np.percentile(r,99)-np.percentile(r,1)),
            ripple_along_x=float(np.mean([np.std(v) for v in rows.values() if len(v)>5])),
            ripple_along_z=float(np.mean([np.std(v) for v in cols.values() if len(v)>5])))
        from mathutils import kdtree
        kd=kdtree.KDTree(len(x))
        for i,(xi,zi) in enumerate(zip(x,z)): kd.insert((xi,zi,0.0),i)
        kd.balance(); ang=[]
        for xi,zi in zip(x,z):
            idx=[j for (_,j,_) in kd.find_range((xi,zi,0.0),0.02)]
            if len(idx)<6: continue
            M=np.stack([np.ones(len(idx)),x[idx]-xi,z[idx]-zi],1); c2,*_=np.linalg.lstsq(M,r[idx],rcond=None)
            ang.append(np.degrees(np.arctan(np.hypot(c2[1],c2[2]))))
        ang=np.array(ang); res['rect'].update(slope_deg_mean=float(ang.mean()), slope_deg_p95=float(np.percentile(ang,95)))
${brushState}`)
}
async function stroke(strokes, extra = {}) {
  const t0 = Date.now()
  const r = await call('mouse_strokes', { strokes, hover_ms: 80, ...extra })
  await steps([{ tool: 'mouse_move', args: { coordinate: park() } }, { tool: 'wait', args: { duration: 0.35 } }])
  return { ms: Date.now() - t0, reply: r.structuredContent ?? null }
}
async function undo(times = 1) {
  for (let i = 0; i < times; i++) await steps([{ tool: 'mouse_move', args: { coordinate: park() } }, { tool: 'key', args: { text: 'cmd+z' } }, { tool: 'wait', args: { duration: 0.45 } }])
  const back = await measure({})
  if (back.max_mag > 1e-6) throw new Error(`undo did not restore the sphere: ${back.max_mag}`)
  return back.max_mag
}

// --- stages -------------------------------------------------------------------------------------------------------
await init()
if (stage === 'open') {
  try { await q(`import bpy\nbpy.ops.wm.open_mainfile(filepath=${JSON.stringify(arg)}, load_ui=False)`) } catch (e) { log({ open: String(e.message).slice(0, 200) }) }
  await sleep(1500)
  const st = await q(`import bpy\nres["mode"]=bpy.context.mode; res["obj"]=bpy.context.object.name; res["verts"]=len(bpy.context.object.data.vertices); res["file"]=bpy.data.filepath; res["sym"]=[bpy.context.object.data.use_mirror_x, bpy.context.object.data.use_mirror_y, bpy.context.object.data.use_mirror_z]`)
  log({ stage, st }); console.log(st)
  if (st.mode !== 'SCULPT') throw new Error('not in Sculpt Mode')
  await frontView(180)
  console.log('brush', await setBrush('Draw'))
  const b = await readBrush(); log({ stage, brush: b }); console.log(JSON.stringify(b))
  await steps([{ tool: 'mouse_move', args: { coordinate: park() } }])
  await measure({ save: true })
  await shot('open', { width: win.bounds.width })
}

if (stage === 'undo') { await frontView(180); console.log('undone, largest leftover', await undo(Number(arg ?? 1))) }

if (stage === 'm1') {
  const R1 = 30 / 180                                         // a 60-point brush at 180 points per metre
  const conds = []
  for (const unit of ['VIEW', 'SCENE']) for (const zoom of [1, 2]) for (const s of [0.5, 0.25]) conds.push({ unit, zoom, s, p: 1 })
  conds.push({ unit: 'VIEW', zoom: 1, s: 0.5, p: 0.5, pen: true })
  const results = []
  await measure({ save: true })
  for (const c of conds) {
    await frontView(180 * c.zoom)
    const set = await brushSet({ unit: c.unit, size: 60, strength: c.s, sceneDiam: c.unit === 'SCENE' ? 2 * R1 : null })
    for (let rep = 0; rep < 2; rep++) {
      const line = [0, -0.5, 0.5]
      const st = await stroke([{ path: [P(-0.5, 0), P(0.5, 0)], spacing: 3, ...(c.pen ? { pressure: c.p } : {}) }])
      const m = await measure({ line })
      if (rep === 0 && c.s === 0.5 && c.p === 1) await shot(`m1_${c.unit}_z${c.zoom}`, { width: win.bounds.width })
      const undone = await undo()
      // the radius Blender used: in View units it writes the scene diameter back after the stroke
      const diam = c.unit === 'SCENE' ? 2 * R1 : (m.brush.unified_size ? m.ups.unprojected_size : m.brush.unprojected_size)
      const R = diam / 2, Rview = 30 / V.ppu
      const pred = predictDraw({ R, s: c.s, p: c.p, preset: m.brush.preset, spacing: m.brush.spacing, atten: m.brush.atten })
      const row = { ...c, rep, ppu: V.ppu, R_blender: R, R_from_view: Rview, set: set.brush, ups: set.ups,
        measured: { centre: m.centre, h_max: m.h_max, moved: m.moved, extent: m.extent, fwhm: m.fwhm, along: m.along },
        predicted: { height: pred.height, o: pred.o, S: pred.S, linear_in_s: pred.linear_in_s },
        pred_at_band: atOffset(pred.across, m.centre.offset / R), ratio: m.centre.median / atOffset(pred.across, m.centre.offset / R), stroke_ms: st.ms, undone, cross: m.cross, pred_across: pred.across }
      results.push(row); log({ stage, row: { ...row, cross: undefined, pred_across: undefined } })
      console.log(`${c.unit} zoom ${c.zoom} s ${c.s} p ${c.p} rep ${rep}: R ${R.toFixed(4)} (view ${Rview.toFixed(4)}) measured ${m.centre.median.toFixed(5)} ±${m.centre.sd.toFixed(5)} predicted ${pred.height.toFixed(5)} (at the band ${row.pred_at_band.toFixed(5)}) ratio ${row.ratio.toFixed(3)} extent ${m.extent?.map(v => v.toFixed(3))} fwhm ${m.fwhm?.toFixed(3)}`)
    }
  }
  save('m1.json', results)
}

if (stage === 'm3') {
  // Each stroke is its own undo step and Blender keeps 32, so every arm starts from a fresh load of the sphere file.
  const FILE = arg
  if (!FILE) throw new Error('m3 needs the sphere file')
  let firstSum = null
  const fresh = async () => {
    try { await q(`import bpy\nbpy.ops.wm.open_mainfile(filepath=${JSON.stringify(FILE)}, load_ui=False)`) } catch { /* the load ends the snippet */ }
    await sleep(1500)
    await frontView(180)
    if ((await readBrush()).brush.name.replace(/^\* /, '') !== 'Draw') await setBrush('Draw')
    const set = await brushSet({ unit: 'VIEW', size: 40, strength: 0.5 })
    await steps([{ tool: 'mouse_move', args: { coordinate: park() } }])
    const saved = await measure({ save: true })
    if (firstSum === null) firstSum = saved.sum
    else if (Math.abs(saved.sum - firstSum) > 1e-6 * firstSum) throw new Error(`the reload did not give the clean sphere: ${saved.sum} against ${firstSum}`)
    return set
  }
  const set = await fresh()
  const Rpx = 20, g = Rpx / V.ppu                              // row and column spacing: one brush radius
  const rows = [-2, -1, 0, 1, 2].map(k => k * g)
  const rect = [-0.17, 0.17, -0.15, 0.15]                       // the interior both arms cover fully
  const longStrokes = rows.map(z => ({ path: [P(-0.3, z), P(0.3, z)], spacing: 3 }))
  const dabAt = (x, z, repeat) => { const [sx, sy] = P(x, z); return { path: [[sx - 6, sy], [sx + 6, sy]], spacing: 3, ...(repeat > 1 ? { repeat } : {}) } }
  const cols = [0, 1, 2, 3, 4, 5].map(j => (j - 2.5) * g)
  const dabs = repeat => rows.flatMap(z => cols.map(x => dabAt(x, z, repeat)))
  const out = { R: g, ppu: V.ppu, set: set.brush, ups: set.ups, rect }
  // A: five long strokes, one pass each
  let st = await stroke(longStrokes)
  out.long = { ...(await measure({ rect })).rect, strokes: longStrokes.length, ms: st.ms }
  await shot('m3_long_front', { width: win.bounds.width })
  await oblique(); await shot('m3_long_oblique', { width: win.bounds.width })
  // B, one pass of 30 dabs, to find how many passes match A's height
  await fresh()
  st = await stroke(dabs(1))
  const one = (await measure({ rect })).rect
  out.dab_one_pass = { ...one, ms: st.ms }
  const passes = Math.max(1, Math.min(20, Math.round(out.long.mean / one.mean)))
  out.passes = passes
  await fresh()
  st = await stroke(dabs(passes))
  out.dabs = { ...(await measure({ rect })).rect, strokes: 30 * passes, ms: st.ms }
  await shot('m3_dabs_front', { width: win.bounds.width })
  await oblique(); await shot('m3_dabs_oblique', { width: win.bounds.width })
  await fresh()
  save('m3.json', out)
  console.log(JSON.stringify({ long: out.long, one: out.dab_one_pass, dabs: out.dabs, passes }, null, 1))
}
if (stage === 'm3b') {
  const FILE = arg
  let firstSum = null
  const fresh = async strength => {
    try { await q(`import bpy\nbpy.ops.wm.open_mainfile(filepath=${JSON.stringify(FILE)}, load_ui=False)`) } catch { /* the load ends the snippet */ }
    await sleep(1500)
    await frontView(180)
    if ((await readBrush()).brush.name.replace(/^\* /, '') !== 'Draw') await setBrush('Draw')
    const set = await brushSet({ unit: 'VIEW', size: 40, strength })
    await steps([{ tool: 'mouse_move', args: { coordinate: park() } }])
    const saved = await measure({ save: true })
    if (firstSum === null) firstSum = saved.sum
    else if (Math.abs(saved.sum - firstSum) > 1e-6 * firstSum) throw new Error(`the reload did not give the clean sphere: ${saved.sum} against ${firstSum}`)
    return set
  }
  await frontView(180)
  const R = 20 / 180, rect = [-0.17, 0.17, -0.15, 0.15]
  const range = (from, to, step) => { const out = []; for (let v = from; v <= to + 1e-9; v += step) out.push(v); return out }
  const arms = [
    { name: 'long_R', s: 0.5, rows: range(-2 * R, 2 * R, R), long: true },
    { name: 'dabs_R', s: 0.5, rows: range(-2 * R, 2 * R, R), cols: range(-2.5 * R, 2.5 * R, R) },
    { name: 'long_half', s: Math.SQRT1_2 / 2 * 1, rows: range(-2 * R, 2 * R, R / 2), long: true },
    { name: 'dabs_half', s: Math.SQRT1_2 / 2 * 1, rows: range(-2 * R, 2 * R, R / 2), cols: range(-2.5 * R, 2.5 * R, R / 2) },
  ]
  const out = { R, rect, arms: [] }
  for (const arm of arms) {
    await fresh(arm.s)
    const list = arm.long ? arm.rows.map(z => ({ path: [P(-0.3, z), P(0.3, z)], spacing: 3 }))
      : arm.rows.flatMap(z => arm.cols.map(x => { const [sx, sy] = P(x, z); return { path: [[sx - 6, sy], [sx + 6, sy]], spacing: 3 } }))
    const st = await stroke(list)
    const m = (await measure({ rect })).rect
    const row = { name: arm.name, strength: arm.s, strokes: list.length, ms: st.ms, ...m, rough_pct: 100 * m.resid_rms / m.mean, along_pct: 100 * m.ripple_along_x / m.mean, across_pct: 100 * m.ripple_along_z / m.mean, slope_per_cm: m.slope_deg_mean / (m.mean * 100) }
    out.arms.push(row); log({ stage, row })
    console.log(`${arm.name}: ${list.length} strokes, raise ${(m.mean * 1000).toFixed(1)} mm, residual ${(m.resid_rms * 1000).toFixed(2)} mm (${row.rough_pct.toFixed(1)}%), along ${(m.ripple_along_x * 1000).toFixed(2)} mm, across ${(m.ripple_along_z * 1000).toFixed(2)} mm, lump tilt ${m.slope_deg_mean.toFixed(2)} deg mean, ${m.slope_deg_p95.toFixed(2)} p95`)
    await shot(`m3b_${arm.name}_front`, { width: win.bounds.width })
    await oblique(); await shot(`m3b_${arm.name}_oblique`, { width: win.bounds.width })
  }
  await fresh(0.5)
  save('m3b.json', out)
}

// Pen pressure on Draw (2026-11-28): is the height linear in pressure down to 0.1, does a pressure list along a stroke
// give the profile it says, and does the release (sent at pressure 1, so Blender is left at full pressure) add a dab at
// the end? One 0.6 m stroke across the front at a time, read along its line, then undone.
if (stage === 'pen') {
  const FILE = arg
  try { await q(`import bpy\nbpy.ops.wm.open_mainfile(filepath=${JSON.stringify(FILE)}, load_ui=False)`) } catch { /* the load ends the snippet */ }
  await sleep(1500)
  await frontView(180)
  if ((await readBrush()).brush.name.replace(/^\* /, '') !== 'Draw') await setBrush('Draw')
  const strength = Number(process.env.PEN_STRENGTH ?? 0.5)
  const set = await brushSet({ unit: 'SCENE', size: 40, strength, sceneDiam: 0.222 })
  await steps([{ tool: 'mouse_move', args: { coordinate: park() } }])
  await measure({ save: true })
  const along = async () => (await q(`import bpy, numpy as np
o=bpy.data.objects["ball"]; me=o.data; n=len(me.vertices)
co=np.empty(n*3, np.float32); me.vertices.foreach_get('co', co); co=co.reshape(-1,3).astype(np.float64)
B=bpy.app.driver_namespace['cu_base']; nr=B/np.linalg.norm(B,axis=1)[:,None]; h=((co-B)*nr).sum(1)
band=(B[:,1]<0)&(np.abs(B[:,2])<0.0125)
k=np.floor(B[band,0]/0.025).astype(int); hv=h[band]; prof={}
for kk,v in zip(k,hv): prof.setdefault(int(kk),[]).append(float(v))
res['along']=[[round((kk+0.5)*0.025,4), round(float(np.median(v))*1000,3)] for kk,v in sorted(prof.items()) if abs((kk+0.5)*0.025)<=0.45]
mid=band&(np.abs(B[:,0])<0.12); res['centre']=round(float(np.median(h[mid]))*1000,3)`))
  const arms = [
    { name: 'mouse' }, { name: 'p1.0', pressure: 1 }, { name: 'p0.75', pressure: 0.75 }, { name: 'p0.5', pressure: 0.5 },
    { name: 'p0.25', pressure: 0.25 }, { name: 'p0.1', pressure: 0.1 }, { name: 'ramp 0.2 to 1', pressure: [0.2, 1] }, { name: 'ramp 1 to 0.2', pressure: [1, 0.2] },
    { name: 'p0.25 again', pressure: 0.25 },
  ]
  const out = { strength, brush: set.brush, arms: [] }
  for (const arm of arms) {
    const st = await stroke([{ path: [P(-0.3, 0), P(0.3, 0)], spacing: 3, ...(arm.pressure !== undefined ? { pressure: arm.pressure } : {}) }])
    const r = await along()
    await undo()
    out.arms.push({ ...arm, ms: st.ms, centre_mm: r.centre, along: r.along }); log({ stage, arm: arm.name, centre: r.centre })
    const at = x => r.along.find(([c]) => Math.abs(c - x) < 0.013)?.[1]
    console.log(`${arm.name.padEnd(15)} centre ${r.centre.toFixed(2)} mm   x=-0.29 ${at(-0.2875)}  -0.24 ${at(-0.2375)}  0 ${at(0.0125)}  +0.24 ${at(0.2375)}  +0.29 ${at(0.2875)}  +0.34 ${at(0.3375)}`)
  }
  save('pen.json', out)
}

// Live check of stroke_loop's row cover (src/session/stroke-loop.ts, 2026-11-27): the server's own runStrokeLoop plans
// and learns; every stroke is a real mouse_strokes call into Blender. The measure is the mesh's raise along the
// sphere's normal, read back through the fixture and binned onto a screen grid, because measure_capture's depth needs
// Blender's mist view and the viewport stays in its shaded Solid view while a person watches. Target: a plateau 40 mm
// high with 0.12 m cosine edges on the sphere's front. Brush: Draw in Scene units, 0.222 m across (20 points of radius
// at 180 points per metre), strength 0.2: one long pass raises about 0.111 x 0.2^2 x 0.97 = 4.3 mm (M1's formula).
if (stage === 'cover') {
  const FILE = arg
  const { runStrokeLoop } = await import(new URL('../../../dist/session/stroke-loop.js', import.meta.url))
  let firstSum = null
  const strength = 0.2, sceneDiam = 0.222, R = sceneDiam / 2
  const fresh = async () => {
    try { await q(`import bpy\nbpy.ops.wm.open_mainfile(filepath=${JSON.stringify(FILE)}, load_ui=False)`) } catch { /* the load ends the snippet */ }
    await sleep(1500)
    await frontView(180)
    if ((await readBrush()).brush.name.replace(/^\* /, '') !== 'Draw') await setBrush('Draw')
    const set = await brushSet({ unit: 'SCENE', size: 40, strength, sceneDiam })
    await steps([{ tool: 'mouse_move', args: { coordinate: park() } }])
    const saved = await measure({ save: true })
    if (firstSum === null) firstSum = saved.sum
    else if (Math.abs(saved.sum - firstSum) > 1e-6 * firstSum) throw new Error(`the reload did not give the clean sphere: ${saved.sum} against ${firstSum}`)
    return set
  }
  await frontView(180)
  const step = 4
  const [x0] = P(-0.45, 0), [, y0] = P(0, 0.37)
  const cols = Math.floor(0.9 * V.ppu / step) + 1, rows = Math.floor(0.74 * V.ppu / step) + 1
  const ramp = (v, a, b, w) => { const t = Math.min(1, Math.max(0, Math.min(v - a, b - v) / w)); return 0.5 - 0.5 * Math.cos(Math.PI * t) }
  const world = (i, j) => [(x0 + i * step - V.c[0]) / V.ppu, (V.c[1] - (y0 + j * step)) / V.ppu]
  const target = Array.from({ length: rows }, (_, j) => Array.from({ length: cols }, (_, i) => { const [x, z] = world(i, j); return +(0.04 * ramp(x, -0.36, 0.36, 0.12) * ramp(z, -0.28, 0.28, 0.12)).toFixed(6) }))
  const grid = async () => {
    const r = await q(`import bpy, numpy as np
o=bpy.data.objects["ball"]; me=o.data; n=len(me.vertices)
co=np.empty(n*3, np.float32); me.vertices.foreach_get('co', co); co=co.reshape(-1,3).astype(np.float64)
B=bpy.app.driver_namespace['cu_base']; nr=B/np.linalg.norm(B,axis=1)[:,None]; h=((co-B)*nr).sum(1)
sx=${V.c[0]}+${V.ppu}*B[:,0]; sy=${V.c[1]}-${V.ppu}*B[:,2]
i=np.round((sx-${x0})/${step}).astype(int); j=np.round((sy-${y0})/${step}).astype(int)
ok=(B[:,1]<-0.5)&(i>=0)&(i<${cols})&(j>=0)&(j<${rows})
s=np.zeros((${rows},${cols})); c=np.zeros((${rows},${cols}))
np.add.at(s,(j[ok],i[ok]),h[ok]); np.add.at(c,(j[ok],i[ok]),1)
res['values']=[[None if c[a,b]==0 else round(float(s[a,b]/c[a,b]),6) for b in range(${cols})] for a in range(${rows})]`)
    return { content: [], structuredContent: { screen_origin: { x: 0, y: 0 }, grid: { x0, y0, step }, values: r.values } }
  }
  const rect = [-0.17, 0.17, -0.12, 0.12]                        // the middle, inside the full-height part
  const allArms = [{ name: 'half_footprint' }, { name: 'pen', pen: true }, { name: 'one_radius', spacing: Math.round(R * V.ppu) }]
  const arms = process.env.COVER_ARMS ? allArms.filter(a => process.env.COVER_ARMS.split(',').includes(a.name)) : allArms
  const out = { strength, sceneDiam, ppu: V.ppu, centre: V.c, grid: { x0, y0, step, cols, rows }, rect, target, arms: [] }
  if (process.env.DRY) {                                         // the first round's plan, with no strokes
    const { coverField, coverStrokes, placesOf } = await import(new URL('../../../dist/session/stroke-loop.js', import.meta.url))
    await fresh()
    const measured = (await grid()).structuredContent
    const places = placesOf('depth', measured, { targetValues: target, inset: 0, half: 'all' })
    const footprint = +(0.86 * R * V.ppu).toFixed(1), gain = R * strength * strength * 0.97
    const plan = coverField(places, { tolerance: 0.004, perRound: 7, undershoot: 0.6, maxPasses: 4, remove: false }, { add: footprint }, { add: gain, remove: gain })
    const list = coverStrokes(plan.runs, { add: { kind: 'dab' } }, { x: 0, y: 0 })
    console.log(JSON.stringify({ cells: places.length, filled: measured.values.flat().filter(v => v !== null).length, of: rows * cols, centre: V.c, footprint, gain, spacing: plan.spacing, layer: plan.layer,
      deferred: plan.deferred, presses: plan.runs.reduce((a, r) => a + r.passes, 0), strokes: list.map(s => `${s.path[0][1]}: ${s.path[0][0]}-${s.path[1][0]}${s.repeat ? ' x' + s.repeat : ''}`) }))
    await done()
  }
  for (const arm of arms) {
    await fresh()
    const footprint = +(0.86 * R * V.ppu).toFixed(1)
    const gain = R * strength * strength * 0.97
    const presses = [], made = [], trace = []
    const t0 = Date.now()
    const result = await runStrokeLoop({
      error: 'depth', add: { kind: 'dab', gain, footprint, ...(arm.spacing ? { spacing: arm.spacing } : {}), ...(arm.pen ? { pen: true } : {}) }, tolerance: 0.004,
      maxRounds: 12, perRound: 7, minGap: 0, undershoot: 0.6, maxDrag: 80, maxPasses: 4, inset: 0, half: 'all', worse: 'undo', targetValues: target,
    }, {
      measure: async () => { const r = await grid(); if (made.length) { const dr = (await measure({ rect: [-0.12, 0.12, -0.07, 0.07] })).rect; trace.push({ round: made.length - 1, raise_mm: +(dr.mean * 1000).toFixed(2), rough_pct: +(100 * dr.resid_rms / dr.mean).toFixed(2), across_pct: +(100 * dr.ripple_along_z / dr.mean).toFixed(2), along_pct: +(100 * dr.ripple_along_x / dr.mean).toFixed(2), tilt: +dr.slope_deg_mean.toFixed(2) }) } return r },
      strokes: async list => { const r = await call('mouse_strokes', { strokes: list, hover_ms: 80 }); presses.push(r.structuredContent?.ran ?? 0); made.push(list.map(s => [s.path, s.repeat ?? 1, s.pressure ?? null]))
        await steps([{ tool: 'mouse_move', args: { coordinate: park() } }, { tool: 'wait', args: { duration: 0.35 } }]); return r },
      steps: async () => undefined, aborted: () => false, now: () => Date.now(),
      undo: async count => { for (let k = 0; k < count; k += 14) await steps(Array.from({ length: Math.min(14, count - k) }, () => [{ tool: 'key', args: { text: 'cmd+z' } }, { tool: 'wait', args: { duration: 0.3 } }]).flat()) },
    })
    const m = (await measure({ rect })).rect
    const deep = (await measure({ rect: [-0.12, 0.12, -0.07, 0.07] })).rect
    const map = (await grid()).structuredContent.values
    console.log(arm.name, JSON.stringify(trace))
    const row = { name: arm.name, map, made, trace, deep: { raise: deep.mean, rough_pct: 100 * deep.resid_rms / deep.mean, along_pct: 100 * deep.ripple_along_x / deep.mean, across_pct: 100 * deep.ripple_along_z / deep.mean, tilt_mean: deep.slope_deg_mean, tilt_p95: deep.slope_deg_p95 }, footprint, spacing: result.payload.cover?.spacing, gain_given: +gain.toFixed(5), ms: Date.now() - t0, presses, payload: result.payload,
      raise: m.mean, rough_pct: 100 * m.resid_rms / m.mean, along_pct: 100 * m.ripple_along_x / m.mean, across_pct: 100 * m.ripple_along_z / m.mean, tilt_mean: m.slope_deg_mean, tilt_p95: m.slope_deg_p95 }
    out.arms.push(row); log({ stage, row: { ...row, payload: { ...result.payload, rounds: result.payload.rounds?.length } } })
    console.log(`${arm.name}: rows ${row.spacing} pt apart, ${presses.reduce((a, b) => a + b, 0)} presses in ${result.payload.rounds?.length} rounds, ${(row.ms / 1000).toFixed(0)} s;`,
      `middle ${(m.mean * 1000).toFixed(1)} mm (target 40), roughness ${row.rough_pct.toFixed(2)}% (deep middle ${row.deep.rough_pct.toFixed(2)}%, tilt ${deep.slope_deg_mean.toFixed(2)}), tilt ${m.slope_deg_mean.toFixed(2)} deg mean, ${m.slope_deg_p95.toFixed(2)} p95;`,
      `error max ${(result.payload.final?.max * 1000).toFixed(1)} mm rms ${(result.payload.final?.rms * 1000).toFixed(1)} mm; gain learnt ${JSON.stringify(result.payload.rounds?.map(r => r.gain?.add && +(r.gain.add * 1000).toFixed(2)))} mm;`,
      result.payload.stopped ?? result.payload.message ?? (result.payload.converged ? 'converged' : ''), result.payload.error ?? '')
    await shot(`cover_${arm.name}_front`, { width: win.bounds.width })
    await oblique(); await shot(`cover_${arm.name}_oblique`, { width: win.bounds.width })
    await frontView(180)
  }
  await fresh()
  save('cover.json', out)
}
await done()
