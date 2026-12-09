// Send one command to driver.mjs and print its result.
//   node do.mjs '{"op":"steps","steps":[...]}'      node do.mjs shot name [width]      node do.mjs q 'python'
import fs from 'node:fs'
import path from 'node:path'
const DIR = process.env.FISH ?? path.dirname(new URL(import.meta.url).pathname)
const [a, b, c] = process.argv.slice(2)
let cmd
if (a === 'shot') cmd = { op: 'shot', name: b, args: { width: Number(c ?? 1000) } }
else if (a === 'q') cmd = { op: 'q', py: b }
else if (a === 'ocr') cmd = { op: 'call', tool: 'read_window_text', args: b ? { region: JSON.parse(b) } : {}, ocr: true }
else cmd = JSON.parse(a)
const id = `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`
cmd.id = id
fs.writeFileSync(path.join(DIR, 'cmd', `${id}.json.tmp`), JSON.stringify(cmd)); fs.renameSync(path.join(DIR, 'cmd', `${id}.json.tmp`), path.join(DIR, 'cmd', `${id}.json`))
const out = path.join(DIR, 'out', `${id}.json`)
const limit = Date.now() + (cmd.waitMs ?? 600_000)
while (!fs.existsSync(out)) { if (Date.now() > limit) { console.log('timeout'); process.exit(2) } await new Promise(r => setTimeout(r, 80)) }
const res = JSON.parse(fs.readFileSync(out, 'utf8'))
if (cmd.ocr && res.ok) {
  const st = res.result.structured ?? {}
  for (const line of st.lines ?? []) console.log(`${line.text}  @ ${line.box.x},${line.box.y} ${line.box.w}x${line.box.h}`)
  console.log('screen_origin', JSON.stringify(st.screen_origin)); process.exit(0)
}
console.log(JSON.stringify(res, null, 1).slice(0, Number(process.env.MAXOUT ?? 3000)))
process.exit(res.ok ? 0 : 1)
