// A long-lived driver for the fish run: one computer-use-mcp server (one status card) taking commands from a folder.
// Every action is a server tool call (run_steps, click, key, mouse_drag, mouse_strokes...). q() reads Blender back
// through the fixture, for checks only, never to make geometry.
//   SCULPT_WORK=<scratch>/anat FISH=<scratch>/fish node driver.mjs
import fs from 'node:fs'
import path from 'node:path'
const lib = await import('/Users/jameskaranja/Developer/projects/mcp-servers/computer-use-mcp/skills/blender-sculpt/scripts/lib.mjs')
const { init, call, steps, shot, q, view, client, body } = lib
const DIR = process.env.FISH
const CMD = path.join(DIR, 'cmd'), OUT = path.join(DIR, 'out')
fs.mkdirSync(CMD, { recursive: true }); fs.mkdirSync(OUT, { recursive: true })
await init()
fs.writeFileSync(path.join(DIR, 'driver.ready'), String(process.pid))
const textOf = r => (r?.content ?? []).filter(c => c.type === 'text').map(c => c.text).join('\n')
async function run(cmd) {
  switch (cmd.op) {
    case 'steps': return await steps(cmd.steps)
    case 'call': {
      const r = await client.callTool(cmd.tool, { ...(lib.win && cmd.args?.target_window_id === undefined && !cmd.args?.full_screen && cmd.target !== false ? { target_window_id: lib.win.windowId } : {}), ...(cmd.args ?? {}) }, { timeoutMs: cmd.timeoutMs ?? 120_000, ...(cmd.progress ? { onProgress: () => {} } : {}) })
      const image = r.content?.find(c => c.type === 'image')
      let file
      if (image) { file = path.join(DIR, 'shots', `${cmd.id}.png`); fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, Buffer.from(image.data, 'base64')) }
      return { isError: Boolean(r.isError), structured: r.structuredContent ?? null, text: textOf(r).slice(0, 4000), ...(file ? { file } : {}) }
    }
    case 'shot': return await shot(cmd.name ?? cmd.id, cmd.args ?? {})
    case 'q': return await q(cmd.py)
    case 'view': return await view(cmd.points ?? [])
    case 'win': { await init(); return lib.win }
    case 'quit': setTimeout(() => process.exit(0), 200); return { bye: true }
    default: throw new Error('unknown op ' + cmd.op)
  }
}
for (;;) {
  const names = fs.readdirSync(CMD).filter(n => n.endsWith('.json')).sort()
  for (const name of names) {
    const file = path.join(CMD, name)
    let cmd
    try { cmd = JSON.parse(fs.readFileSync(file, 'utf8')) } catch { continue }
    fs.unlinkSync(file)
    let result
    const t0 = Date.now()
    try { result = { ok: true, result: await run(cmd) } } catch (error) { result = { ok: false, error: String(error?.message ?? error).slice(0, 3000) } }
    result.ms = Date.now() - t0
    const tmp = path.join(OUT, `${cmd.id}.json.tmp`)
    fs.writeFileSync(tmp, JSON.stringify(result, null, 1)); fs.renameSync(tmp, path.join(OUT, `${cmd.id}.json`))
  }
  await new Promise(resolve => setTimeout(resolve, 80))
}
