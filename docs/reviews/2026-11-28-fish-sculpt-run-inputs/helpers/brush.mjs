// node brush.mjs <name> [size] [strength]: pick a brush by name in the header picker, then set size and strength
import { execFileSync } from 'node:child_process'
import path from 'node:path'
const HERE = path.dirname(new URL(import.meta.url).pathname)
const run = cmd => JSON.parse(execFileSync('node', [path.join(HERE, 'do.mjs'), JSON.stringify(cmd)], { env: { ...process.env, FISH: HERE, MAXOUT: '200000' } }).toString())
const [name, size, strength] = process.argv.slice(2)
run({ op: 'steps', steps: [{ tool: 'click', args: { coordinate: [1160, 127] } }, { tool: 'wait', args: { duration: 0.7 } }, { tool: 'type', args: { text: name.toLowerCase() } }, { tool: 'wait', args: { duration: 0.7 } }] })
const lines = run({ op: 'call', tool: 'read_window_text', args: { region: [220, 190, 600, 60] } }).result.structured?.lines ?? []
const want = name.toLowerCase()
const hit = lines.find(l => l.text.trim().toLowerCase() === want) ?? lines.find(l => { const t = l.text.trim().toLowerCase(); const stem = t.replace(/(\.{2,}|…)$/, ''); return stem !== t && want.startsWith(stem) })
if (!hit) { run({ op: 'steps', steps: [{ tool: 'key', args: { text: 'escape' } }] }); console.log('not found', JSON.stringify(lines.map(l => l.text))); process.exit(1) }
const steps = [{ tool: 'click', args: { coordinate: [1100 + hit.box.x + hit.box.w / 2, 30 + hit.box.y - 30] } }, { tool: 'wait', args: { duration: 0.6 } }, { tool: 'mouse_move', args: { coordinate: [1500, 900] } }]
if (size) steps.push({ tool: 'key', args: { text: 'f' } }, { tool: 'wait', args: { duration: 0.3 } }, { tool: 'type', args: { text: size } }, { tool: 'key', args: { text: 'return' } }, { tool: 'wait', args: { duration: 0.3 } })
if (strength) steps.push({ tool: 'key', args: { text: 'shift+f' } }, { tool: 'wait', args: { duration: 0.3 } }, { tool: 'type', args: { text: strength } }, { tool: 'key', args: { text: 'return' } }, { tool: 'wait', args: { duration: 0.3 } })
run({ op: 'steps', steps })
const q = run({ op: 'q', py: 'import bpy\nb=bpy.context.tool_settings.sculpt.brush; u=bpy.context.tool_settings.sculpt.unified_paint_settings\nres["b"]=(b.name, round(b.strength,3), u.size)' })
console.log(JSON.stringify(q.result.b))
