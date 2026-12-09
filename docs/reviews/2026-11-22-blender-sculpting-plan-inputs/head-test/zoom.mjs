// Zoom onto the lower face: front view, frame all, then a Shift+B box around the nose, lips and chin. The box centres
// the view on the face's front surface, so the side view shows the profile too. The new mapping is read through the
// fixture (the bridge's job): after a zoom the screen alone no longer says where a point of the head is.
import { init, done, steps, view } from '/Users/jameskaranja/Developer/projects/mcp-servers/computer-use-mcp/skills/blender-sculpt/scripts/lib.mjs'
import { setPark, setView, flat } from '/Users/jameskaranja/Developer/projects/mcp-servers/computer-use-mcp/skills/blender-sculpt/scripts/sculpt.mjs'
import fs from 'node:fs'
const W = process.env.SCULPT_WORK, M = JSON.parse(fs.readFileSync(W + '/map.json', 'utf8'))
await init(); setPark([M.region.x + M.region.width - 30, M.region.y + M.region.height - 30])
const c = [M.region.x + M.region.width / 2, M.region.y + M.region.height / 2]
await flat()
await steps([{ tool: 'mouse_move', args: { coordinate: c } }, { tool: 'key', args: { text: 'numpad1' } }, { tool: 'wait', args: { duration: 0.3 } }, { tool: 'key', args: { text: 'home' } }, { tool: 'wait', args: { duration: 0.6 } }])
const [x0, x1, z0, z1] = [-0.45, 0.45, -0.13, -1.0]
const box = (await view([[x0, -0.8, z0], [x1, -0.8, z1]])).pts.map(p => p.map(Math.round))
await steps([{ tool: 'mouse_move', args: { coordinate: c } }, { tool: 'key', args: { text: 'shift+b' } }, { tool: 'wait', args: { duration: 0.3 } },
  { tool: 'mouse_drag', args: { path: box, button: 'left', steps: 10 } }, { tool: 'wait', args: { duration: 0.7 } }])
const front = await view([[0, 0, 0], [1, 0, 0], [0, 0, 1]])
await setView('numpad3', M.region)
const side = await view([[0, 0, 0], [0, -1, 0], [0, 0, 1]])
await setView('numpad1', M.region)
const K = front.pts[1][0] - front.pts[0][0]
const map2 = { cx: front.pts[0][0], cy: front.pts[0][1], scx: side.pts[0][0], scy: side.pts[0][1], K, region: M.region }
fs.writeFileSync(W + '/map2.json', JSON.stringify(map2)); console.log('box', JSON.stringify(box), 'map2', JSON.stringify(map2))
await done()
