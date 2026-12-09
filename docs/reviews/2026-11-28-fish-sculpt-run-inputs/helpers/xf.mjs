// node xf.mjs "s x 0.09" "r x 20" "g y 0.3" ... : typed transforms with the pointer over the viewport
import { execFileSync } from 'node:child_process'
import path from 'node:path'
const HERE = path.dirname(new URL(import.meta.url).pathname)
const steps = [{ tool: 'mouse_move', args: { coordinate: [1600, 520] } }]
for (const spec of process.argv.slice(2)) {
  const [op, axis, value] = spec.split(/\s+/)
  steps.push({ tool: 'key', args: { text: op } })
  if (axis && axis !== '-') for (const ch of axis) steps.push({ tool: 'key', args: { text: ch } })
  if (value !== undefined) steps.push({ tool: 'type', args: { text: value } })
  steps.push({ tool: 'key', args: { text: 'return' } }, { tool: 'wait', args: { duration: 0.15 } })
}
let all = 'ok'
for (let i = 0; i < steps.length; i += 28) {
  const out = execFileSync('node', [path.join(HERE, 'do.mjs'), JSON.stringify({ op: 'steps', steps: steps.slice(i, i + 28) })], { env: { ...process.env, FISH: HERE } }).toString()
  if (!out.includes('"ok": true')) { all = out.slice(0, 600); break }
}
console.log(all)
