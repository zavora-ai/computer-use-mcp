// Walk a Blender menu by reading it: node menu.mjs '<key to open>' 'Item' 'Sub item' ...
// Opens the menu with the key at the pointer (1600,520), then for each label finds it by OCR near the pointer,
// hovers it (submenus open on hover) and clicks the last one.
import { execFileSync } from 'node:child_process'
import path from 'node:path'
const HERE = path.dirname(new URL(import.meta.url).pathname)
const run = cmd => JSON.parse(execFileSync('node', [path.join(HERE, 'do.mjs'), JSON.stringify(cmd)], { env: { ...process.env, FISH: HERE, MAXOUT: '200000' } }).toString())
const sleep = ms => new Promise(r => setTimeout(r, ms))
const [key, ...labels] = process.argv.slice(2)
const origin = { x: 1100, y: 30 }
run({ op: 'steps', steps: [{ tool: 'mouse_move', args: { coordinate: [1600, 520] } }, { tool: 'key', args: { text: key } }, { tool: 'wait', args: { duration: 0.5 } }] })
let at = [1600, 520]
for (const [index, label] of labels.entries()) {
  const read = run({ op: 'call', tool: 'read_window_text', args: { region: [Math.max(0, at[0] - origin.x - 420), Math.max(0, at[1] - origin.y - 520), 900, 1000] } })
  const lines = read.result.structured?.lines ?? []
  const clean = t => t.replace(/^[^A-Za-z0-9]+/, '').trim()
  const near = t => clean(t) === label || (t.endsWith(' ' + label) && t.length <= label.length + 3)
  const hit = lines.find(l => near(l.text)) ?? lines.find(l => clean(l.text).startsWith(label))
  if (!hit) { console.log(JSON.stringify({ missing: label, seen: lines.map(l => l.text) })); run({ op: 'steps', steps: [{ tool: 'key', args: { text: 'escape' } }] }); process.exit(1) }
  const target = [origin.x + hit.box.x + Math.min(hit.box.w / 2, 30), origin.y + hit.box.y + hit.box.h / 2]
  const last = index === labels.length - 1
  // move along the current row first, then down, so a submenu is not closed on the way
  run({ op: 'steps', steps: [{ tool: 'mouse_move', args: { coordinate: [target[0], at[1]] } }, { tool: 'wait', args: { duration: 0.12 } }, { tool: 'mouse_move', args: { coordinate: target } }, { tool: 'wait', args: { duration: 0.5 } }, ...(last ? [{ tool: 'click', args: { coordinate: target } }, { tool: 'wait', args: { duration: 0.4 } }] : [])] })
  at = target
  await sleep(50)
}
console.log('ok')
