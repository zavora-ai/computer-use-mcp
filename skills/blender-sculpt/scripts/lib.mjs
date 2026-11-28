// Harness for the sculpt tests: every action goes through computer-use-mcp's tools; q() reads Blender back through the
// fixture (fixture.py). SCULPT_WORK names the work dir that launch.sh made.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
const HERE = path.dirname(fileURLToPath(import.meta.url))
const REPO = path.resolve(HERE, '../../..')
const { createComputerUseServer } = await import(path.join(REPO, 'dist/server.js'))
const { connectInProcess } = await import(path.join(REPO, 'dist/client.js'))
export const WORK = process.env.SCULPT_WORK
if (!WORK) throw new Error('set SCULPT_WORK to the work dir launch.sh made')
const PROBE = path.join(WORK, 'probe')
export const client = await connectInProcess(createComputerUseServer({ profile: 'full', strokes: true }))
export const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
export const body = r => r.structuredContent ?? JSON.parse(r.content.find(c => c.type === 'text').text)
export let win = null
export const stats = { calls: 0, waits: 0, strokes: 0, batches: 0 }
const WAIT = /user_active|taken_over|paused_by_user|handed_off/
const textOf = r => (r.content ?? []).filter(c => c.type === 'text').map(c => c.text).join('\n')

/** One tool call aimed at the Blender window; waits while the person is using the machine. */
export async function call(tool, args = {}) {
  let r
  for (let attempt = 0; attempt < 60; attempt++) {
    r = await client.callTool(tool, { ...(win && args.target_window_id === undefined && !args.full_screen ? { target_window_id: win.windowId } : {}), ...args }, { timeoutMs: 120_000 })
    stats.calls++
    if (!(r.isError && WAIT.test(textOf(r)))) break
    stats.waits++; await sleep(2500)
  }
  if (r.isError) throw new Error(`${tool} failed: ${textOf(r).slice(0, 500)}`)
  return r
}
/** A run_steps batch; retried from the start only when nothing ran (the person was active before step 0). */
export async function steps(list) {
  for (let attempt = 0; attempt < 60; attempt++) {
    const r = await client.callTool('run_steps', { target_window_id: win.windowId, steps: list }, { timeoutMs: 300_000 })
    stats.calls++; stats.batches++
    const b = body(r)
    if (!r.isError) return b
    if (b.stopped_at === 0 && WAIT.test(b.failed_step?.error ?? '')) { stats.waits++; await sleep(2500); continue }
    if (b.stopped_at === undefined) throw new Error(`run_steps refused: ${b.error} ${b.message ?? ''} ${JSON.stringify(b.issues ?? '').slice(0, 300)}`)
    throw new Error(`run_steps stopped at ${b.stopped_at}: ${b.failed_step?.error} ${b.hint ?? ''}`)
  }
  throw new Error('the person stayed active')
}
/** Run a Python snippet inside Blender (set-up and read-back only) and return what it put in `res`. */
export async function q(py) {
  const out = path.join(PROBE, 'cmd_result.json')
  try { fs.unlinkSync(out) } catch { /* none */ }
  fs.writeFileSync(path.join(PROBE, 'cmd.py.tmp'), py); fs.renameSync(path.join(PROBE, 'cmd.py.tmp'), path.join(PROBE, 'cmd.py'))
  for (let i = 0; i < 100; i++) {
    await sleep(60)
    if (fs.existsSync(out)) { const res = JSON.parse(fs.readFileSync(out, 'utf8')); if (res.error) throw new Error(res.error); return res }
  }
  throw new Error('fixture timeout')
}
export async function init() {
  const pid = Number(fs.readFileSync(path.join(PROBE, 'blender.pid'), 'utf8'))
  for (let i = 0; i < 40; i++) {
    const all = body(await client.callTool('list_windows', { bundle_id: 'org.blenderfoundation.blender' })).windows ?? []
    win = all.find(w => w.pid === pid && w.kind === 'main') ?? all.find(w => w.pid === pid)
    if (win) return win
    await sleep(500)
  }
  throw new Error('no Blender window for pid ' + pid)
}
/** The 3D view's region in screen points, and world points projected to the screen (read-only). */
export async function view(points = []) {
  const r = await q(`import bpy, json
from bpy_extras import view3d_utils
from mathutils import Vector
win=bpy.context.window_manager.windows[0]; area=[a for a in win.screen.areas if a.type=='VIEW_3D'][0]
reg=[r for r in area.regions if r.type=='WINDOW'][0]; r3d=area.spaces.active.region_3d
res["reg"]=[reg.x, reg.y, reg.width, reg.height]; res["winh"]=win.height
res["pts"]=[(lambda v: None if v is None else [v.x, v.y])(view3d_utils.location_3d_to_region_2d(reg, r3d, Vector(p))) for p in json.loads('${JSON.stringify(points)}')]
res["persp"]=r3d.view_perspective; res["dir"]=[round(c,4) for c in (r3d.view_rotation @ Vector((0,0,-1)))]`)
  const b = win.bounds, [rx, ry, rw, rh] = r.reg
  const toScreen = v => v && [Math.round((b.x + rx + v[0]) * 10) / 10, Math.round((b.y + b.height - (ry + v[1])) * 10) / 10]
  return { region: { x: b.x + rx, y: b.y + b.height - (ry + rh), width: rw, height: rh }, pts: r.pts.map(toScreen), persp: r.persp, dir: r.dir }
}
let shotN = 0
/** Capture the Blender window as a PNG; returns the file and the image-to-screen mapping the server reported. */
export async function shot(name, args = {}) {
  const r = await call('screenshot', { quality: 0, resend: true, ...args })
  const image = r.content.find(c => c.type === 'image')
  const file = path.join(WORK, 'shots', `${String(shotN++).padStart(3, '0')}_${name}.png`)
  fs.writeFileSync(file, Buffer.from(image.data, 'base64'))
  return { file, meta: r.structuredContent ?? null, text: textOf(r) }
}
export const done = async code => { await client.close?.(); process.exit(code ?? process.exitCode ?? 0) }
