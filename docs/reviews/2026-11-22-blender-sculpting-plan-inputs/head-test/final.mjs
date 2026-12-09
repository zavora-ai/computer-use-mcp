// Frame the whole head again and measure both outlines against the drawing (eyeballs hidden for the outline).
import { init, done, steps, view, win, q } from '/Users/jameskaranja/Developer/projects/mcp-servers/computer-use-mcp/skills/blender-sculpt/scripts/lib.mjs'
import { setPark, setView, flat, seeOutline, eye } from '/Users/jameskaranja/Developer/projects/mcp-servers/computer-use-mcp/skills/blender-sculpt/scripts/sculpt.mjs'
import fs from 'node:fs'
const W = process.env.SCULPT_WORK, M = JSON.parse(fs.readFileSync(W + '/map.json', 'utf8')), T = JSON.parse(fs.readFileSync(W + '/targets.json', 'utf8'))
await init(); setPark([M.region.x + M.region.width - 30, M.region.y + M.region.height - 30])
const c = [M.region.x + M.region.width / 2, M.region.y + M.region.height / 2]
await flat()
await steps([{ tool: 'mouse_move', args: { coordinate: c } }, { tool: 'key', args: { text: 'numpad1' } }, { tool: 'wait', args: { duration: 0.3 } }, { tool: 'key', args: { text: 'home' } }, { tool: 'wait', args: { duration: 0.6 } }])
const out = {}
for (const [which, key, pts] of [['front', 'numpad1', [[0, 0, 0], [1, 0, 0]]], ['side', 'numpad3', [[0, 0, 0], [0, -1, 0]]]]) {
  await setView(key, M.region)
  const v = await view(pts); const K = Math.abs(v.pts[1][0] - v.pts[0][0]), ox = v.pts[0][0] - win.bounds.x, oy = v.pts[0][1] - win.bounds.y
  const o = await seeOutline(`final_${which}`); const a = T.m_per_px * K, t = T[which]
  const cmp = eye('compare', o.file, `${W}/target_${which}.png`, a, ox - t.cx * a, oy - t.cz * a, 72, ox, oy, `${W}/final_${which}_cmp.png`)
  const e = cmp.cur.map((r, i) => cmp.tgt[i] - r)
  out[which] = { iou: cmp.iou, K: +K.toFixed(1), max_cm: +(100 * Math.max(...e.map(Math.abs)) / K).toFixed(1), rms_cm: +(100 * Math.sqrt(e.reduce((s, x) => s + x * x, 0) / e.length) / K).toFixed(1) }
}
console.log(JSON.stringify(out))
fs.writeFileSync(W + '/final.json', JSON.stringify(out))
await q(`import bpy
bpy.ops.wm.save_as_mainfile(filepath="${W}/head_v2.blend", copy=True)`)
await done()
