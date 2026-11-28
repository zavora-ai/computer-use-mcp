// Smooth a rectangle of the front view with light Shift-held strokes (a zigzag of vertical passes).
// node smooth.mjs x0 x1 z0 z1 [pressure] [size]   (metres on the head)
import { init, done, stats, q } from '/Users/jameskaranja/Developer/projects/mcp-servers/computer-use-mcp/skills/blender-sculpt/scripts/lib.mjs'
import { setSize, strokes, setPark, setView } from '/Users/jameskaranja/Developer/projects/mcp-servers/computer-use-mcp/skills/blender-sculpt/scripts/sculpt.mjs'
import fs from 'node:fs'
const W = process.env.SCULPT_WORK, M = JSON.parse(fs.readFileSync(W + '/' + (process.env.SCULPT_MAP ?? 'map.json'), 'utf8'))
const [x0, x1, z0, z1, pressure = 0.4, size = 90] = process.argv.slice(2).map(Number)
await init(); setPark([M.region.x + M.region.width - 30, M.region.y + M.region.height - 30])
await setSize(size); await setView('numpad1', M.region)
const X = x => Math.round(M.cx + x * M.K), Y = z => Math.round(M.cy - z * M.K)
const list = []; const step = size * 0.35 / M.K
for (let x = x0, n = 0; x <= x1 + 1e-9; x += step, n++) list.push({ path: n % 2 ? [[X(x), Y(z1)], [X(x), Y(z0)]] : [[X(x), Y(z0)], [X(x), Y(z1)]], steps: 12, modifiers: ['shift'], pressure })
await strokes(list); console.log('smoothed with', list.length, 'strokes'); await done()
