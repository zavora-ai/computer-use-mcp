// node paintcolor.mjs RRGGBB : set the texture paint colour through the Tool tab's Color Picker swatch, checked
import { execFileSync } from 'node:child_process'
import path from 'node:path'
const HERE = path.dirname(new URL(import.meta.url).pathname)
const run = cmd => JSON.parse(execFileSync('node', [path.join(HERE, 'do.mjs'), JSON.stringify(cmd)], { env: { ...process.env, FISH: HERE, MAXOUT: '200000' } }).toString())
const hex = process.argv[2]
const lin = c => { c /= 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4 }
const want = [0, 2, 4].map(i => lin(parseInt(hex.slice(i, i + 2), 16)))
const read = () => run({ op: 'q', py: 'import bpy\nres["c"]=list(bpy.context.tool_settings.image_paint.unified_paint_settings.color)' }).result.c
for (let attempt = 0; attempt < 3; attempt++) {
  run({ op: 'steps', steps: [{ tool: 'click', args: { coordinate: [2330, 799] } }, { tool: 'wait', args: { duration: 0.8 } }] })
  const lines = run({ op: 'call', tool: 'read_window_text', args: { region: [900, 400, 500, 560] } }).result.structured?.lines ?? []
  const field = lines.find(l => /^#?[0-9A-Fa-f]{6}/.test(l.text.trim()))
  if (!field) { console.log('no hex field'); process.exit(1) }
  run({ op: 'steps', steps: [{ tool: 'click', args: { coordinate: [1100 + field.box.x + field.box.w / 2, 30 + field.box.y + field.box.h / 2], count: 2 } }, { tool: 'wait', args: { duration: 0.6 } }, { tool: 'key', args: { text: 'cmd+a' } }, { tool: 'wait', args: { duration: 0.2 } }, { tool: 'type', args: { text: hex } }, { tool: 'wait', args: { duration: 0.3 } }, { tool: 'key', args: { text: 'return' } }, { tool: 'wait', args: { duration: 0.6 } }] })
  // close the picker with a click on empty viewport space (off the mesh)
  run({ op: 'steps', steps: [{ tool: 'click', args: { coordinate: [1753, 900] } }, { tool: 'wait', args: { duration: 0.5 } }, { tool: 'mouse_move', args: { coordinate: [1800, 950] } }] })
  const got = read()
  if (got.every((v, i) => Math.abs(v - want[i]) < 0.01)) { console.log('colour', hex, 'set'); process.exit(0) }
  console.log('attempt', attempt, 'got', got.map(v => v.toFixed(3)).join(','))
}
process.exit(1)
