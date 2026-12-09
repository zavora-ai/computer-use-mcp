// node frontface.mjs : tick Front Faces Only on the current brush if it is off (Brush popover)
import { execFileSync } from 'node:child_process'
import path from 'node:path'
const HERE = path.dirname(new URL(import.meta.url).pathname)
const run = cmd => JSON.parse(execFileSync('node', [path.join(HERE, 'do.mjs'), JSON.stringify(cmd)], { env: { ...process.env, FISH: HERE, MAXOUT: '200000' } }).toString())
const on = () => run({ op: 'q', py: 'import bpy\nres["f"]=bpy.context.tool_settings.sculpt.brush.use_frontface' }).result.f
if (on()) { console.log('already on'); process.exit(0) }
run({ op: 'steps', steps: [{ tool: 'click', args: { coordinate: [1634, 127] } }, { tool: 'wait', args: { duration: 0.7 } }] })
const lines = run({ op: 'call', tool: 'read_window_text', args: { region: [400, 100, 500, 400] } }).result.structured?.lines ?? []
const hit = lines.find(l => l.text.includes('Front Faces Only'))
if (!hit) { run({ op: 'steps', steps: [{ tool: 'key', args: { text: 'escape' } }] }); console.log('not found'); process.exit(1) }
run({ op: 'steps', steps: [{ tool: 'click', args: { coordinate: [1100 + hit.box.x - 9, 30 + hit.box.y + hit.box.h / 2] } }, { tool: 'wait', args: { duration: 0.4 } }, { tool: 'key', args: { text: 'escape' } }, { tool: 'mouse_move', args: { coordinate: [1500, 900] } }] })
console.log('front faces only:', on())
