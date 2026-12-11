#!/usr/bin/env node
// 8.0 live checks on macOS, against this machine's desktop and the native addon built from this checkout
// (`npm run build:native` first). Each check prints a line and the whole run is written to a JSON report.
//   node scripts/live-v8-mac.mjs                       every check
//   node scripts/live-v8-mac.mjs --only scroll,replay  some of them
//   node scripts/live-v8-mac.mjs --no-person           skip the checks that need someone to answer the status card
// It opens TextEdit (a scratch file), Safari (a local sign-in page) and, when present, a scratch Blender; it closes
// what it opened. The `dock` check changes the Dock's autohide and size and pins TextEdit, and puts each back; the
// `desktop_controls` check changes the volume and the wallpaper and puts them back, and makes a link on the Desktop and
// deletes it; the `system_keys` check steps the volume and brightness and puts them back, and shows the desktop twice. The person sees the status card throughout and can Pause or Stop it.
import { execFileSync, spawn } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir, userInfo } from 'node:os'
import { inflateSync } from 'node:zlib'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import http from 'node:http'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const nativePath = join(root, `computer-use-napi.${process.platform}-${process.arch}.node`)
if (process.platform !== 'darwin') { console.error('live-v8-mac runs on macOS only'); process.exit(2) }
if (!existsSync(nativePath)) { console.error('Build the native addon first: npm run build:native'); process.exit(2) }
process.env.COMPUTER_USE_NATIVE_PATH ??= nativePath
// 8.0: never drive a session that does not hold the screen (fast user switching): its input and captures reach
// nothing the person sees, or worse, another account's screen.
{
  const owner = execFileSync('stat', ['-f', '%Su', '/dev/console'], { encoding: 'utf8' }).trim()
  if (owner !== userInfo().username) { console.error(`Another account (or the login window) holds the screen; switch back to ${userInfo().username} first.`); process.exit(3) }
}
const argv = process.argv.slice(2)
const only = argv.includes('--only') ? new Set(argv[argv.indexOf('--only') + 1].split(',')) : undefined
const person = !argv.includes('--no-person')
const work = mkdtempSync(join(tmpdir(), 'live-v8-'))

const { createComputerUseServer } = await import(join(root, 'dist/server.js'))
const { connectInProcess } = await import(join(root, 'dist/client.js'))

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
const body = result => {
  if (result?.structuredContent) return result.structuredContent
  const text = result?.content?.find(c => c.type === 'text')?.text
  try { return JSON.parse(text) } catch { return { text } }
}
const osa = script => execFileSync('osascript', ['-e', script], { encoding: 'utf8' }).trim()

const client = await connectInProcess(createComputerUseServer({ profile: 'full', strokes: true, blender: true }))
const glide = await connectInProcess(createComputerUseServer({ profile: 'full', pointerMotion: 'glide', skills: false }))

/** Call a tool; wait out the person's own input (user_active, taken_over) instead of failing on it. */
async function act(tool, args = {}, on = client) {
  for (let attempt = 0; attempt < 80; attempt++) {
    const result = await on.callTool(tool, args, { timeoutMs: 600_000, onProgress: () => {} })
    const reply = body(result)
    if (result.isError && ['user_active', 'taken_over'].includes(reply.error)) { await sleep(1500); continue }
    return { result, reply }
  }
  throw new Error(`${tool}: the person kept using the machine; try again later`)
}

const closeFinderWindows = names => {
  try {
    osa(`tell application "Finder"
      repeat with w in (get every Finder window)
        if name of w is in {${names.map(name => `"${name}"`).join(', ')}} then close w
      end repeat
    end tell`)
  } catch { /* none open */ }
}
const report = { started: new Date().toISOString(), macos: execFileSync('sw_vers', ['-productVersion'], { encoding: 'utf8' }).trim(), checks: [] }
async function check(name, fn) {
  if (only && !only.has(name)) return
  const t0 = Date.now()
  try {
    const details = await fn()
    report.checks.push({ name, ok: true, ms: Date.now() - t0, details })
    console.log(`ok    ${name}  ${JSON.stringify(details).slice(0, 220)}`)
  } catch (error) {
    report.checks.push({ name, ok: false, ms: Date.now() - t0, error: String(error?.message ?? error) })
    console.log(`FAIL  ${name}  ${String(error?.message ?? error).slice(0, 300)}`)
  }
}
const expect = (condition, message, details) => { if (!condition) throw new Error(`${message}${details ? `: ${JSON.stringify(details).slice(0, 400)}` : ''}`) }

// ── the server itself ─────────────────────────────────────────────────────────

await check('doctor', async () => {
  const { reply } = await act('doctor', {})
  const checks = reply.checks ?? reply
  const find = name => (Array.isArray(checks) ? checks.find(c => c.name === name || c.id === name) : checks[name])
  const addon = find('native_addon'), card = find('status_card')
  expect(addon && addon.ok !== false && addon.status !== 'fail', 'native_addon', addon)
  return { native_addon: addon?.status ?? addon?.ok, status_card: card?.status ?? card?.ok }
})

await check('skills_stdio', async () => {
  const child = spawn(process.execPath, [join(root, 'dist/server.js')], { stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env, COMPUTER_USE_STATUS_CARD: 'false' } })
  const replies = new Map(); let buffer = ''
  child.stdout.on('data', chunk => {
    buffer += chunk
    for (let i = buffer.indexOf('\n'); i >= 0; i = buffer.indexOf('\n')) {
      const line = buffer.slice(0, i); buffer = buffer.slice(i + 1)
      try { const message = JSON.parse(line); if (message.id !== undefined) replies.set(message.id, message) } catch { /* not JSON */ }
    }
  })
  const send = async (id, method, params = {}) => {
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`)
    for (let i = 0; i < 100 && !replies.has(id); i++) await sleep(50)
    return replies.get(id)
  }
  try {
    await send(1, 'initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'live-v8', version: '1' } })
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`)
    const resources = (await send(2, 'resources/list')).result.resources
    const tools = (await send(3, 'tools/list')).result.tools
    const skills = resources.filter(r => r.uri.startsWith('skill://'))
    expect(skills.length === 9, 'nine skills over stdio', skills.map(r => r.uri))
    return { skills: skills.length, tools: tools.length }
  } finally { child.kill('SIGTERM') }
})

await check('http_body_limit', async () => {
  const port = 39000 + Math.floor(Math.random() * 500)
  const child = spawn(process.execPath, [join(root, 'dist/http.js')], { stdio: 'ignore', env: { ...process.env, COMPUTER_USE_HTTP_PORT: String(port), COMPUTER_USE_STATUS_CARD: 'false' } })
  try {
    await sleep(1500)
    const status = await new Promise((resolve, reject) => {
      const request = http.request({ host: '127.0.0.1', port, path: '/mcp', method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' } }, response => { response.resume(); resolve(response.statusCode) })
      request.on('error', reject)
      request.end(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: { padding: 'a'.repeat(5 * 1024 * 1024) } }))
    })
    expect(status === 413, 'a 5 MB body is refused 413', { status })
    return { status }
  } finally { child.kill('SIGTERM') }
})

// ── TextEdit: scroll, glide, replay, pointer ──────────────────────────────────

const lines = Array.from({ length: 400 }, (_, i) => `line ${String(i + 1).padStart(3, '0')} of the v8 live check`).join('\n')
const textFile = join(work, 'v8-live.txt')
writeFileSync(textFile, `${lines}\n`)
let textEdit
async function openTextEdit() {
  if (textEdit) return textEdit
  execFileSync('open', ['-a', 'TextEdit', textFile])
  const { reply } = await act('wait_for_window', { target_app: 'com.apple.TextEdit', title: 'v8-live', timeout_ms: 15000 })
  expect(reply.found !== false && !reply.error, 'TextEdit opened the scratch file', reply)
  // 8.0.1: TextEdit opens a new document where its last window was, which can be partly off the display (measured on
  // macOS 27.2: x = -242), and then the scroll and glide points miss the window. Put it on the display first.
  try { osa('tell application "TextEdit" to set bounds of (first window whose name contains "v8-live") to {200, 150, 1000, 850}') } catch { /* read back below */ }
  await sleep(400)
  const windows = body((await client.callTool('list_windows', { bundle_id: 'com.apple.TextEdit' }))).windows ?? []
  textEdit = (Array.isArray(windows) ? windows : []).find(w => String(w.title).includes('v8-live')) ?? reply.window
  await act('activate_window', { window_id: textEdit.windowId })
  return textEdit
}
const topLine = async window => {
  const { reply } = await act('read_window_text', { target_window_id: window.windowId, region: [0, 0, window.bounds.width, Math.min(300, window.bounds.height)] })
  const numbers = (reply.lines ?? []).map(l => /line (\d{3})/.exec(l.text)?.[1]).filter(Boolean).map(Number)
  return numbers.length ? Math.min(...numbers) : undefined
}

await check('scroll_direction', async () => {
  const window = await openTextEdit()
  const centre = [window.bounds.x + window.bounds.width / 2, window.bounds.y + window.bounds.height / 2]
  const start = await topLine(window)
  const down = await act('scroll', { coordinate: centre, direction: 'down', amount: 10, target_window_id: window.windowId })
  expect(!down.result.isError, 'scroll down was sent', down.reply)
  await sleep(1000)
  const afterDown = await topLine(window)
  const up = await act('scroll', { coordinate: centre, direction: 'up', amount: 10, target_window_id: window.windowId })
  expect(!up.result.isError, 'scroll up was sent', up.reply)
  await sleep(1000)
  const afterUp = await topLine(window)
  const natural = (() => { try { return osa('do shell script "defaults read -g com.apple.swipescrolldirection"') } catch { return 'unset' } })()
  expect(start !== undefined && afterDown !== undefined && afterUp !== undefined, 'read the visible lines', { start, afterDown, afterUp })
  expect(afterDown > start, '"down" moves the content toward the end', { start, afterDown, afterUp, natural })
  expect(afterUp < afterDown, '"up" moves it back toward the top', { start, afterDown, afterUp, natural })
  return { start, afterDown, afterUp, natural_scrolling: natural }
})

await check('scroll_horizontal', async () => {
  const page = join(work, 'wide.html')
  const cells = Array.from({ length: 60 }, (_, i) => `<span style="display:inline-block;width:100px">col-${String(i).padStart(2, '0')}</span>`).join('')
  writeFileSync(page, `<!doctype html><title>Wide page</title><div style="white-space:nowrap;width:6000px;font:20px sans-serif;padding-top:40px">${cells}</div>`)
  execFileSync('open', ['-a', 'Safari', page])
  const opened = (await act('wait_for_window', { target_app: 'com.apple.Safari', title: 'Wide page', timeout_ms: 15000 })).reply
  expect(opened.window, 'Safari opened the wide page', opened)
  try { osa('tell application "Safari" to set bounds of (first window whose name contains "Wide page") to {200, 150, 1200, 750}') } catch { /* read back below */ }
  await sleep(600)
  const window = (body(await client.callTool('list_windows', { bundle_id: 'com.apple.Safari' })).windows ?? []).find(w => String(w.title).includes('Wide page')) ?? opened.window
  try {
    await sleep(800)
    const leftmost = async () => {
      const { reply } = await act('read_window_text', { target_window_id: window.windowId })
      const columns = (reply.lines ?? []).flatMap(l => [...l.text.matchAll(/col-(\d{2})/g)].map(m => Number(m[1])))
      return columns.length ? Math.min(...columns) : undefined
    }
    const centre = [window.bounds.x + window.bounds.width / 2, window.bounds.y + window.bounds.height / 2]
    const start = await leftmost()
    const right = await act('scroll', { coordinate: centre, direction: 'right', amount: 10, target_window_id: window.windowId })
    expect(!right.result.isError, 'scroll right was sent', right.reply)
    await sleep(1500)   // Safari scrolls smoothly: on macOS 27.2 a read 500 ms after missed the move
    const afterRight = await leftmost()
    const left = await act('scroll', { coordinate: centre, direction: 'left', amount: 10, target_window_id: window.windowId })
    expect(!left.result.isError, 'scroll left was sent', left.reply)
    await sleep(1500)
    const afterLeft = await leftmost()
    expect(start !== undefined && afterRight > start, '"right" moves the content toward the right end', { start, afterRight, afterLeft })
    expect(afterLeft < afterRight, '"left" moves it back', { start, afterRight, afterLeft })
    return { start, afterRight, afterLeft }
  } finally {
    try { osa('tell application "Safari" to close (every window whose name contains "Wide page")') } catch { /* closed */ }
  }
})

await check('glide_and_path', async () => {
  const window = await openTextEdit()
  const { x, y, width, height } = window.bounds
  const path = [[x + 60, y + 80], [x + width / 2, y + height / 2], [x + width - 80, y + height - 80]]
  const moved = await act('mouse_move', { path, duration_ms: 600, target_window_id: window.windowId }, glide)
  expect(!moved.result.isError, 'mouse_move path', moved.reply)
  const target = [x + width / 3, y + height / 3]
  const t0 = Date.now()
  const clicked = await act('click', { coordinate: target, target_window_id: window.windowId }, glide)
  const ms = Date.now() - t0
  expect(!clicked.result.isError, 'glide click', clicked.reply)
  const where = (await client.callTool('cursor_position', {})).content.find(c => c.type === 'text')?.text ?? ''
  const at = (/\((-?[\d.]+),\s*(-?[\d.]+)\)/.exec(where) ?? []).slice(1).map(Number)
  expect(at && Math.abs(at[0] - target[0]) <= 2 && Math.abs(at[1] - target[1]) <= 2, 'the pointer ends on the target', { at, target })
  expect(ms >= 120, 'the click travelled instead of jumping', { ms })
  return { click_ms: ms, effect: clicked.reply.effect }
})

await check('replay', async () => {
  const window = await openTextEdit()
  const marker = `replay-${Date.now().toString(36)}`
  await act('export_steps', { action: 'start' })
  await act('click', { coordinate: [window.bounds.x + 200, window.bounds.y + 200], target_window_id: window.windowId })
  await act('key', { text: 'cmd+down', target_window_id: window.windowId })
  await act('type', { text: ` ${marker}`, target_window_id: window.windowId })
  const exported = (await act('export_steps', { action: 'stop' })).reply
  const count = () => (osa('tell application "TextEdit" to get text of document 1').match(new RegExp(marker, 'g')) ?? []).length
  expect(count() === 1, 'the recorded typing landed once')
  expect(Array.isArray(exported.batches) && exported.batches.length >= 1, 'export_steps returned a batch', exported)
  const replies = []
  for (const batch of exported.batches) replies.push((await act('run_steps', batch)).reply)
  const failed = replies.find(reply => reply.error || reply.failed_step)
  expect(!failed, 'the replay ran to the end', failed)
  expect(count() === 2, 'the replay typed it again', { count: count() })
  return { batches: exported.batches.length, steps: exported.batches.reduce((n, b) => n + b.steps.length, 0), unchecked: exported.unchecked?.length ?? 0 }
})

await check('agent_pointer', async () => {
  const window = await openTextEdit()
  const { reply } = await act('agent_pointer', { action: 'move', text: 'line', target_window_id: window.windowId, label: 'The v8 live check points here' })
  expect(!reply.error, 'agent_pointer found text by OCR', reply)
  await sleep(800)
  await act('agent_pointer', { action: 'hide' })
  return { at: reply.screen ?? reply.position ?? reply.point }
})

// ── a sign-in page in Safari ──────────────────────────────────────────────────

await check('sign_in_refusal', async () => {
  const page = join(work, 'sign-in.html')
  writeFileSync(page, '<!doctype html><title>Sign in</title><h1>Sign in to Example</h1><label>Password <input type="password" autofocus></label>')
  execFileSync('open', ['-a', 'Safari', page])
  const opened = (await act('wait_for_window', { target_app: 'com.apple.Safari', title: 'Sign in', timeout_ms: 15000 })).reply
  const window = opened.window
  expect(window, 'Safari opened the page', opened)
  try {
    // As an agent would: click into the password field first (a new Safari window can leave the address bar focused,
    // and typing there is not typing into the page).
    await sleep(800)
    const read = (await act('read_window_text', { target_window_id: window.windowId })).reply
    const label = (read.lines ?? []).find(line => /^Password/.test(line.text))
    expect(label, 'found the Password label', read.lines?.map(l => l.text))
    const origin = read.screen_origin
    await act('click', { coordinate: [origin.x + label.box.x + label.box.w + 90, origin.y + label.box.y + label.box.h / 2], target_window_id: window.windowId })
    await sleep(300)
    const focusedBefore = body(await client.callTool('get_focused_element', {}))
    const frontBefore = osa('tell application "System Events" to get name of first process whose frontmost is true')
    const typed = await act('type', { text: 'abc', target_window_id: window.windowId })
    expect(typed.result.isError && typed.reply.error === 'sign_in_required', 'typing into a sign-in page is refused',
      { reply: typed.reply.error ?? typed.reply.message, front: frontBefore, focused: focusedBefore, window })
    const blocked = await act('key', { text: 'tab', target_window_id: window.windowId })
    expect(blocked.reply.error === 'handed_off', 'the desktop is the person\'s until they resume', blocked.reply)
    const done = (await act('hand_off', { action: 'done' })).reply
    return { refused: typed.reply.error, kind: typed.reply.kind, seen: typed.reply.seen, resumed: done.resumed }
  } finally {
    try { osa('tell application "Safari" to close (every window whose name contains "Sign in")') } catch { /* closed already */ }
    await client.callTool('hand_off', { action: 'done' }).catch(() => {})
  }
})

// ── the status card: a question with a field, then the keyboard ───────────────

await check('card_keyboard', async () => {
  if (!person) return { skipped: 'no person' }
  const window = await openTextEdit()
  const marker = `card-${Date.now().toString(36)}`
  const asking = client.callTool('ask_person', {
    question: 'v8 live check: type anything in the box and press Send',
    detail: 'This checks that the keyboard goes back to the app after you answer. Nothing you type is used.',
    fields: [{ name: 'note', label: 'Anything', type: 'text' }], timeout_ms: 600_000,
  }, { timeoutMs: 700_000, onProgress: () => {} })
  await sleep(1500)
  const refused = body(await client.callTool('key', { text: 'x', target_window_id: window.windowId }))
  const answer = body(await asking)
  expect(answer.answered === true, 'the person answered on the card', answer)
  await act('click', { coordinate: [window.bounds.x + 200, window.bounds.y + 200], target_window_id: window.windowId })
  await act('key', { text: 'cmd+down', target_window_id: window.windowId })
  await act('type', { text: ` ${marker}`, target_window_id: window.windowId })
  await sleep(300)
  const landed = osa('tell application "TextEdit" to get text of document 1').includes(marker)
  expect(refused.error === 'waiting_for_answer', 'an action while the question showed was refused', refused)
  expect(landed, 'the keys reached TextEdit after the answer')
  return { waiting_for_answer: refused.error, keys_reached_app: landed }
})

// ── Blender: the read-only bridge, live ───────────────────────────────────────

await check('blender_bridge', async () => {
  const blenderApp = '/Applications/Blender.app/Contents/MacOS/Blender'
  if (!existsSync(blenderApp)) return { skipped: 'no Blender' }
  const scratch = join(work, 'blender')
  const out = execFileSync('bash', [join(root, 'skills/blender-sculpt/scripts/launch.sh'), scratch, '1100', '40', '1400', '980'], { encoding: 'utf8' })
  const pid = Number(/pid (\d+)/.exec(out)?.[1])
  try {
    let state
    for (let i = 0; i < 40; i++) {
      await sleep(1000)
      const r = await client.callTool('blender_state', { pid, parts: ['brush', 'object'] })
      state = body(r)
      if (!r.isError) break
    }
    expect(state && !state.error && typeof state.context_id === 'string', 'blender_state answered', state)
    const view = body(await client.callTool('blender_view', { pid }))
    expect(!view.error, 'blender_view answered', view)
    return { context_id: state.context_id.length, mode: state.frame?.mode ?? state.mode, viewport: view.region }
  } finally {
    try { process.kill(pid, 'SIGTERM') } catch { /* gone */ }
  }
})

// ── 8.0 from the roadmap: observe, background mode, recording, drops, masks, trees, hand-off ─────────────────

/** Mean brightness (0-255) of an 8-bit RGB or RGBA PNG (no interlace), for the mask check. */
/** An 8-bit, non-interlaced PNG (RGB or RGBA) as rows of bytes. */
function pngPixels(buffer) {
  let offset = 8, width = 0, height = 0, channels = 3
  const idat = []
  while (offset < buffer.length) {
    const length = buffer.readUInt32BE(offset), type = buffer.toString('ascii', offset + 4, offset + 8), data = buffer.subarray(offset + 8, offset + 8 + length)
    if (type === 'IHDR') {
      width = data.readUInt32BE(0); height = data.readUInt32BE(4); channels = data[9] === 6 ? 4 : data[9] === 2 ? 3 : 1
      if (data[8] !== 8 || data[12] !== 0) throw new Error(`unsupported PNG: bit depth ${data[8]}, interlace ${data[12]}`)
    }
    if (type === 'IDAT') idat.push(data)
    offset += 12 + length
  }
  const raw = inflateSync(Buffer.concat(idat)), stride = width * channels
  const pixels = Buffer.alloc(stride * height)
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)], line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1))
    const row = pixels.subarray(y * stride, (y + 1) * stride), previous = y > 0 ? pixels.subarray((y - 1) * stride, y * stride) : Buffer.alloc(stride)
    for (let i = 0; i < stride; i++) {
      const a = i >= channels ? row[i - channels] : 0, b = previous[i], c = i >= channels ? previous[i - channels] : 0
      const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c)
      row[i] = (line[i] + [0, a, b, (a + b) >> 1, pa <= pb && pa <= pc ? a : pb <= pc ? b : c][filter]) & 255
    }
  }
  return { width, height, channels, pixels }
}

function pngBrightness(buffer) {
  const { width, height, channels, pixels } = pngPixels(buffer)
  let sum = 0
  for (let i = 0; i < width * height; i++) sum += (pixels[i * channels] + pixels[i * channels + 1] + pixels[i * channels + 2]) / 3
  return sum / (width * height)
}

/** The share of pixels that differ (any colour channel by more than 32) between two captures of the same region. */
function changedShare(first, second) {
  const a = pngPixels(first), b = pngPixels(second)
  if (a.width !== b.width || a.height !== b.height) throw new Error(`captures differ in size: ${a.width}x${a.height} and ${b.width}x${b.height}`)
  let changed = 0
  for (let i = 0; i < a.width * a.height; i++) {
    for (let k = 0; k < 3; k++) {
      if (Math.abs(a.pixels[i * a.channels + k] - b.pixels[i * b.channels + k]) > 32) { changed++; break }
    }
  }
  return changed / (a.width * a.height)
}

await check('observe_refs', async () => {
  const window = await openTextEdit()
  const seen = (await act('observe', { target_window_id: window.windowId })).reply
  expect(seen.route === 'outline' && (seen.items ?? []).length > 0, 'observe lists TextEdit\'s controls with refs', seen)
  const area = seen.items.find(item => /TextArea|Text/.test(item.role)) ?? seen.items[0]
  const clicked = await act('click', { ref: area.ref })
  expect(!clicked.result.isError, 'a click on a ref', clicked.reply)
  const again = (await act('observe', { target_window_id: window.windowId, since: seen.observation })).reply
  expect(again.changes, 'since returns changes', again)
  return { route: seen.route, items: seen.items.length, tokens: seen.tokens_estimate, clicked: area.role }
})

await check('background_mode', async () => {
  const window = await openTextEdit()
  const background = await connectInProcess(createComputerUseServer({ profile: 'full', skills: false }))
  try {
    execFileSync('open', ['-a', 'Finder'])
    await sleep(800)
    const front = () => osa('tell application "System Events" to get name of first process whose frontmost is true')
    const before = front()
    expect(body(await background.callTool('set_mode', { mode: 'background' })).mode === 'background', 'set_mode background')
    const marker = `BG${Date.now() % 100000}`
    const typed = await act('type', { text: marker, target_window_id: window.windowId }, background)
    expect(!typed.result.isError, 'typing in the background', typed.reply)
    await sleep(500)
    const after = front()
    const text = osa('tell application "TextEdit" to get text of (first document whose name contains "v8-live")')
    const refused = await act('mouse_move', { coordinate: [10, 10] }, background)
    expect(refused.reply.error === 'would_take_over', 'a pointer move is refused', refused.reply)
    expect(after === before, 'the app in front stayed in front', { before, after })
    expect(text.includes(marker), 'the text reached TextEdit behind it', { marker })
    return { front: after, typed: marker, delivery: typed.reply.delivery }
  } finally {
    await background.close()
    await act('activate_window', { window_id: window.windowId })
  }
})

await check('record_screen', async () => {
  const window = await openTextEdit()
  const dir = join(work, 'recordings')
  process.env.COMPUTER_USE_RECORDING_DIR = dir
  const recorder = await connectInProcess(createComputerUseServer({ profile: 'full', skills: false }))
  try {
    const started = (await act('record_screen', { action: 'start', target_window_id: window.windowId, name: 'live', fps: 15 }, recorder)).reply
    expect(started.recording === true, 'recording started', started)
    await act('key', { text: 'end', target_window_id: window.windowId }, recorder)
    await sleep(1500)
    const stopped = (await act('record_screen', { action: 'stop' }, recorder)).reply
    expect(stopped.seconds > 1 && stopped.frames > 0 && existsSync(stopped.path), 'a playable file', stopped)
    let probe = 'no ffprobe'
    try { probe = execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_name,width,height', '-of', 'csv=p=0', stopped.path], { encoding: 'utf8' }).trim() } catch { /* not installed */ }
    return { seconds: stopped.seconds, frames: stopped.frames, chapters: (stopped.chapters ?? []).length, probe }
  } finally {
    await recorder.close()
    delete process.env.COMPUTER_USE_RECORDING_DIR
    rmSync(dir, { recursive: true, force: true })
  }
})

await check('drop_files_finder', async () => {
  const folder = join(work, 'drop-target')
  execFileSync('mkdir', ['-p', folder])
  const file = join(work, 'dropped.txt')
  writeFileSync(file, 'dropped by the v8 live check\n')
  closeFinderWindows(['drop-target'])
  execFileSync('open', [folder])
  const opened = (await act('wait_for_window', { target_app: 'com.apple.finder', title: 'drop-target', timeout_ms: 10000 })).reply
  const window = opened.window
  expect(window, 'Finder opened the folder', opened)
  try {
    const to = [window.bounds.x + window.bounds.width / 2, window.bounds.y + window.bounds.height / 2 + 40]
    const dropped = await act('drop_files', { paths: [file], to, target_window_id: window.windowId })
    await sleep(1000)
    const copied = readdirSync(folder)
    expect(!dropped.result.isError && copied.includes('dropped.txt'), 'the file landed in the folder', { reply: dropped.reply, copied })
    return { operation: dropped.reply.operation, copied }
  } finally {
    closeFinderWindows(['drop-target'])
  }
})

await check('password_mask', async () => {
  const page = join(work, 'masked.html')
  writeFileSync(page, '<!doctype html><title>Mask check</title><p style="font:20px sans-serif">Card number</p><input type="password" value="correct horse battery" style="font:28px sans-serif;width:420px;height:60px;background:white;color:black">')
  execFileSync('open', ['-a', 'Safari', page])
  const opened = (await act('wait_for_window', { target_app: 'com.apple.Safari', title: 'Mask check', timeout_ms: 15000 })).reply
  const window = opened.window
  expect(window, 'Safari opened the page', opened)
  try {
    await sleep(1000)
    // Safari's password field is an AXTextField with the secure subrole, marked sensitive
    const fields = body(await client.callTool('find_element', { window_id: window.windowId, role: 'AXTextField' }))
    const field = (Array.isArray(fields) ? fields : fields.elements ?? []).find(element => element.sensitive)
    expect(field?.bounds, 'Safari exposes the password field', fields)
    const b = field.bounds
    const region = [b.x + 6, b.y + 6, b.x + b.width - 6, b.y + b.height - 6]
    const shot = await client.callTool('zoom', { region, quality: 0 })
    const image = shot.content.find(c => c.type === 'image')
    const brightness = pngBrightness(Buffer.from(image.data, 'base64'))
    expect(brightness < 20, 'the password field is black in the capture', { brightness })
    return { brightness: Math.round(brightness) }
  } finally {
    try { osa('tell application "Safari" to close (every window whose name contains "Mask check")') } catch { /* closed */ }
  }
})

await check('tree_replay', async () => {
  const window = await openTextEdit()
  const treeDir = join(work, 'trees')
  const trees = await connectInProcess(createComputerUseServer({ profile: 'full', skills: false, treeDir }))
  try {
    const tree = { name: 'live-tree', target_app: 'com.apple.TextEdit', target_title: 'v8-live', nodes: [
      { id: 'end', steps: [{ tool: 'key', args: { text: 'cmd+down' } }] },
      { id: 'type', steps: [{ tool: 'type', args: { text: ' TREE' } }] },
    ] }
    const first = (await act('tree_run', { tree }, trees)).reply
    expect(first.finished === true && first.verified === 2, 'the first run verifies both nodes', first)
    const replay = (await act('tree_run', { name: 'live-tree' }, trees)).reply
    expect(replay.finished === true && replay.ran.every(node => node.replayed), 'the replay runs from the saved tree', replay)
    return { verified: first.verified, replayed: replay.ran.length, window: window.windowId }
  } finally { await trees.close(); rmSync(treeDir, { recursive: true, force: true }) }
})

await check('agent_handoff', async () => {
  const window = await openTextEdit()
  const lockPath = join(work, 'handoff.lock')
  const coder = await connectInProcess(createComputerUseServer({ profile: 'desktop', skills: false, lockPath, sessionId: 'coder' }))
  const desk = await connectInProcess(createComputerUseServer({ profile: 'desktop', skills: false, lockPath, sessionId: 'desk' }))
  try {
    await act('hand_off', { to: 'agent', agent: 'desk', message: 'Press End in the live check document.' }, coder)
    const refused = await act('key', { text: 'end', target_window_id: window.windowId }, coder)
    expect(refused.reply.error === 'desktop_handed_off', 'the agent that handed it on is refused', refused.reply)
    const claimed = (await act('hand_off', { action: 'claim' }, desk)).reply
    const pressed = await act('key', { text: 'end', target_window_id: window.windowId }, desk)
    expect(claimed.message && !pressed.result.isError, 'the other agent claims it and acts', { claimed, pressed: pressed.reply })
    await act('hand_off', { action: 'release' }, desk)
    return { message: claimed.message }
  } finally { await coder.close(); await desk.close() }
})

await check('doctor_live', async () => {
  const { reply } = await act('doctor', { live: true, include_remediation: false })
  const get = id => reply.checks.find(c => c.id === id)
  expect(get('console_owner')?.status === 'pass', 'this account holds the screen', get('console_owner'))
  expect(get('live_capture')?.status === 'pass', 'a capture', get('live_capture'))
  expect(get('live_ocr')?.status === 'pass', 'OCR read the capture', get('live_ocr'))
  return { summary: reply.summary, live: ['live_capture', 'live_ocr', 'live_accessibility', 'live_card'].map(id => `${id}:${get(id)?.status}`) }
})

await check('drag_and_drop_finder', async () => {
  const from = join(work, 'drag-from'), to = join(work, 'drag-to')
  execFileSync('mkdir', ['-p', from, to])
  writeFileSync(join(from, 'moveme.txt'), 'dragged by the v8 live check\n')
  closeFinderWindows(['drag-from', 'drag-to'])  // left open by an earlier run, they would be found first
  for (const [folder, bounds] of [[from, '{80, 120, 560, 520}'], [to, '{620, 120, 1100, 520}']]) {
    osa(`tell application "Finder"
      set w to make new Finder window to (POSIX file "${folder}" as alias)
      set current view of w to icon view
      set bounds of w to ${bounds}
    end tell`)
  }
  await sleep(1200)
  const windows = body(await client.callTool('list_windows', { bundle_id: 'com.apple.finder' })).windows ?? []
  const source = windows.find(w => w.title === 'drag-from'), target = windows.find(w => w.title === 'drag-to')
  expect(source && target, 'Finder shows both folders', windows.map(w => w.title))
  try {
    const dragged = await act('drag_and_drop', {
      from: { text: 'moveme' },
      to: [target.bounds.x + target.bounds.width / 2, target.bounds.y + target.bounds.height / 2 + 30],
      target_window_id: source.windowId,
    })
    await sleep(1200)
    const moved = readdirSync(to)
    expect(!dragged.result.isError && moved.includes('moveme.txt'), 'the file moved to the other folder', { reply: dragged.reply, moved, left: readdirSync(from) })
    return { moved, left: readdirSync(from) }
  } finally {
    closeFinderWindows(['drag-from', 'drag-to'])
  }
})

await check('blender_menu_and_tooltips', async () => {
  const blenderApp = '/Applications/Blender.app/Contents/MacOS/Blender'
  if (!existsSync(blenderApp)) return { skipped: 'no Blender' }
  const scratch = join(work, 'blender-menu')
  const out = execFileSync('bash', [join(root, 'skills/blender-sculpt/scripts/launch.sh'), scratch, '100', '40', '1400', '900'], { encoding: 'utf8' })
  const pid = Number(/pid (\d+)/.exec(out)?.[1])
  try {
    let view
    for (let i = 0; i < 40; i++) {
      await sleep(1000)
      const r = await client.callTool('blender_view', { pid })
      view = body(r)
      if (!r.isError) break
    }
    expect(view && !view.error, 'Blender answered', view)
    const windowId = view.window?.window_id
    const region = view.viewport.screen
    const centre = [Math.round(region.x + region.width / 2), Math.round(region.y + region.height / 2)]
    // a fresh settings folder opens on the splash screen: close it with the pointer over the viewport
    await act('mouse_move', { coordinate: centre, target_window_id: windowId })
    await act('key', { text: 'escape', target_window_id: windowId })
    await act('wait_for_stable', { target_window_id: windowId, quiet_ms: 800, timeout_ms: 10000 })
    const before = body(await client.callTool('blender_locate', { pid, objects: true }))
    const added = await act('click_menu', { path: ['Mesh', 'UV Sphere'], open: { key: 'shift+a' }, at: centre, target_window_id: windowId })
    expect(!added.result.isError, 'click_menu went through Add > Mesh > UV Sphere', added.reply)
    await sleep(800)
    const after = body(await client.callTool('blender_locate', { pid, objects: true }))
    const names = list => (list.objects ?? []).map(o => o.name)
    expect(names(after).some(name => /^Sphere/.test(name)) && !names(before).some(name => /^Sphere/.test(name)), 'a UV Sphere was added', { before: names(before), after: names(after) })
    // the toolbar at the viewport's left edge: hover its first icons and read their tooltips
    const points = [0, 1, 2].map(i => [region.x + 22, region.y + 60 + i * 34])
    const tips = (await act('read_tooltips', { points, target_window_id: windowId, wait_ms: 1500 })).reply
    const read = (tips.tooltips ?? tips.results ?? []).filter(t => t.text || t.tooltip)
    expect(read.length > 0, 'at least one tooltip was read', tips)
    return { added: names(after).filter(name => /^Sphere/.test(name)), tooltips: read.map(t => t.text ?? t.tooltip).slice(0, 3) }
  } finally {
    try { process.kill(pid, 'SIGTERM') } catch { /* gone */ }
  }
})

await check('replay_pacing', async () => {
  // 8.0 (18a): run_steps {pace: "recorded"} keeps the gaps between the steps' at_ms; without it, steps run back to back.
  const window = await openTextEdit()
  const steps = [
    { tool: 'key', args: { text: 'cmd+down' }, at_ms: 0 },
    { tool: 'key', args: { text: 'cmd+up' }, at_ms: 1500 },
    { tool: 'key', args: { text: 'cmd+down' }, at_ms: 2300 },
  ]
  const gaps = reply => reply.steps.slice(1).map((step, i) => step.at_ms - reply.steps[i].at_ms)
  const paced = (await act('run_steps', { steps, target_window_id: window.windowId, pace: 'recorded' })).reply
  expect(paced.completed === 3, 'the paced batch ran every step', paced)
  const fast = (await act('run_steps', { steps, target_window_id: window.windowId })).reply
  expect(fast.completed === 3, 'the unpaced batch ran every step', fast)
  const recorded = gaps(paced), unpaced = gaps(fast)
  // a gap may come out a little longer (the step before it took time), never shorter
  expect(recorded[0] >= 1450 && recorded[1] >= 750, 'pace "recorded" kept the 1500 ms and 800 ms gaps', { recorded })
  expect(recorded[0] < 2500 && recorded[1] < 1800, 'and did not wait much longer', { recorded })
  expect(unpaced.every(gap => gap < 1000), 'without pace the steps ran back to back', { unpaced })
  return { recorded_gaps_ms: recorded, unpaced_gaps_ms: unpaced }
})

await check('pointer_capturable', async () => {
  // 8.0 (29): COMPUTER_USE_POINTER_CAPTURABLE=true lets a screen recording (here, screencapture) show the overlay
  // pointer, while the agent's own captures still leave it out. The overlay reads the variable when it is first made,
  // so each case runs in a process of its own: shown, then hidden, captured each time by both.
  const page = join(work, 'pointer.html')
  writeFileSync(page, '<!doctype html><title>Pointer check</title><body style="margin:0;background:#808080;height:100vh"></body>')
  execFileSync('open', ['-a', 'Safari', page])
  const opened = (await act('wait_for_window', { target_app: 'com.apple.Safari', title: 'Pointer check', timeout_ms: 15000 })).reply
  const window = opened.window
  expect(window, 'Safari opened the page', opened)
  const child = join(work, 'pointer-child.mjs')
  writeFileSync(child, `import { execFileSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
const [root, out, x, y, w, h] = process.argv.slice(2)
const [X, Y, W, H] = [x, y, w, h].map(Number)
const { createComputerUseServer } = await import(join(root, 'dist/server.js'))
const { connectInProcess } = await import(join(root, 'dist/client.js'))
const client = await connectInProcess(createComputerUseServer({ profile: 'full', skills: false }))
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
const call = async (tool, args) => {
  for (let attempt = 0; attempt < 40; attempt++) {
    const result = await client.callTool(tool, args)
    const text = result.content.find(c => c.type === 'text')?.text ?? ''
    if (result.isError && /user_active|taken_over/.test(text)) { await sleep(1500); continue }
    if (result.isError) throw new Error(tool + ': ' + text.slice(0, 300))
    return result
  }
  throw new Error(tool + ': the person kept using the machine')
}
const zoom = async name => {
  const image = (await call('zoom', { region: [X, Y, X + W, Y + H], quality: 0 })).content.find(c => c.type === 'image')
  if (!image) throw new Error('zoom returned no image')
  writeFileSync(join(out, name), Buffer.from(image.data, 'base64'))
}
const grab = name => execFileSync('screencapture', ['-x', '-t', 'png', '-R', [X, Y, W, H].join(','), join(out, name)])
try {
  await call('agent_pointer', { action: 'move', coordinate: [X + W / 2, Y + H / 2], visible: true })
  await sleep(800)
  grab('system-shown.png'); await zoom('agent-shown.png')
  await call('agent_pointer', { action: 'hide' })
  await sleep(800)
  grab('system-hidden.png'); await zoom('agent-hidden.png')
} finally { await client.close() }
process.exit(0)
`)
  try {
    await sleep(800)
    const { x, y, width, height } = window.bounds
    const region = [Math.round(x + width / 2 - 40), Math.round(y + height / 2 - 40), 80, 80]
    const run = capturable => {
      const out = mkdtempSync(join(work, capturable ? 'capturable-' : 'default-'))
      const env = { ...process.env, COMPUTER_USE_RESEND_UNCHANGED: 'true', COMPUTER_USE_STATUS_CARD: 'false' }  // the run's own card stays up
      if (capturable) env.COMPUTER_USE_POINTER_CAPTURABLE = 'true'
      else delete env.COMPUTER_USE_POINTER_CAPTURABLE
      execFileSync(process.execPath, [child, root, out, ...region.map(String)], { env, stdio: ['ignore', 'ignore', 'pipe'], timeout: 60_000 })
      const share = (a, b) => changedShare(readFileSync(join(out, a)), readFileSync(join(out, b)))
      return { system: share('system-shown.png', 'system-hidden.png'), agent: share('agent-shown.png', 'agent-hidden.png') }
    }
    const fixed = run(false), open = run(true)
    expect(fixed.system < 0.002, 'by default a screen recording does not see the pointer', { fixed })
    expect(open.system > 0.01, 'with COMPUTER_USE_POINTER_CAPTURABLE=true it does', { open })
    expect(fixed.agent < 0.002 && open.agent < 0.002, 'the agent\'s own captures leave it out either way', { fixed, open })
    const round = value => Math.round(value * 1000) / 1000
    return { default: { system: round(fixed.system), agent: round(fixed.agent) }, capturable: { system: round(open.system), agent: round(open.agent) } }
  } finally {
    try { osa('tell application "Safari" to close (every window whose name contains "Pointer check")') } catch { /* closed */ }
  }
})

// 8.0 (docs/specs/v8/arrange-windows.md): a layout in one call, read back; saved, disturbed, applied; undone.
await check('arrange_windows', async () => {
  const page = join(work, 'arrange.html')
  writeFileSync(page, '<title>Arrange check</title><body style="background:#ddd">arrange</body>')
  execFileSync('open', ['-a', 'Safari', page])
  const window = await openTextEdit()
  await act('wait_for_window', { target_app: 'com.apple.Safari', title: 'Arrange check', timeout_ms: 15000 })
  const layoutDir = join(work, 'layouts')
  const arranger = await connectInProcess(createComputerUseServer({ profile: 'full', skills: false, layoutDir }))
  try {
    const displays = body(await arranger.callTool('arrange_windows', { list: true })).displays
    expect(Array.isArray(displays) && displays.length > 0 && displays[0].work.height < displays[0].height, 'work areas leave out the menu bar and Dock', displays)
    const layout = [
      { window_id: window.windowId, display: 'main', place: 'left-half' },
      { app: 'com.apple.Safari', title: 'Arrange check', display: 'main', place: 'right-half', focus: true },
    ]
    const first = (await act('arrange_windows', { layout, gap: 8 }, arranger)).reply
    expect(first.windows?.length === 2 && first.windows.every(item => item.result === 'verified' || item.result === 'clamped'), 'both windows placed', first)
    const main = displays.find(display => display.main) ?? displays[0]
    const left = first.windows[0].frame, right = first.windows[1].frame
    expect(Math.abs(left.x - (main.work.x + 8)) <= 2 && Math.abs(left.y - (main.work.y + 8)) <= 2, 'TextEdit at the top left of the work area', { left, work: main.work })
    expect(right.x >= left.x + left.width, 'Safari to the right of TextEdit', { left, right })
    // What the window list says now, not only what the tool read back.
    const listed = body(await arranger.callTool('list_windows', {})).windows ?? []
    const textNow = listed.find(item => item.windowId === window.windowId)?.bounds
    expect(textNow && Math.abs(textNow.x - left.x) <= 2 && Math.abs(textNow.width - left.width) <= 2, 'the window list agrees', { textNow, left })

    const saved = (await act('arrange_windows', { save: 'live', apps: ['com.apple.TextEdit', 'com.apple.Safari'] }, arranger)).reply
    expect(saved.saved === 'live', 'layout saved', saved)
    await act('arrange_windows', { layout: [{ window_id: window.windowId, display: 'main', place: 'center' }] }, arranger)
    const applied = (await act('arrange_windows', { apply: 'live' }, arranger)).reply
    const backAgain = applied.windows?.find(item => item.window_id === window.windowId)
    expect(backAgain && Math.abs(backAgain.frame.x - left.x) <= 2 && Math.abs(backAgain.frame.width - left.width) <= 2, 'apply puts TextEdit back on the left', { applied, left })

    const undone = (await act('arrange_windows', { undo: true }, arranger)).reply
    const centred = undone.windows?.find(item => item.window_id === window.windowId)?.frame
    expect(centred && Math.abs(centred.x - left.x) > 20, 'undo puts back the frame before the last arrangement (centred)', { undone, left })

    const minimised = (await act('arrange_windows', { layout: [{ app: 'com.apple.Safari', title: 'Arrange check', state: 'minimized' }] }, arranger)).reply
    expect(minimised.windows?.[0]?.result === 'verified', 'Safari minimised', minimised)
    return { display: main.name, work: main.work, left, right, clamped: first.windows.filter(item => item.result === 'clamped').map(item => item.detail) }
  } finally {
    await arranger.close()
    try { osa('tell application "Safari" to close (every window whose name contains "Arrange check")') } catch { /* closed */ }
  }
})

// 8.0 (docs/specs/v8/dock-taskbar.md): the Dock read, changed, read back and put back; a pin at an index and its undo.
// Whatever happens, the Dock ends as it started.
await check('dock', async () => {
  const docker = await connectInProcess(createComputerUseServer({ profile: 'full', skills: false }))
  const start = body(await docker.callTool('dock', {}))
  const textEditPinned = items => (items ?? []).some(item => item.pinned && item.app === 'com.apple.TextEdit')
  const wasPinned = textEditPinned(start.items)
  try {
    expect(start.source === 'macos_dock' && start.items?.length > 0 && start.rect, 'the Dock read: its items and its frame', start)
    const size = typeof start.size === 'number' && start.size > 40 ? start.size - 8 : 48
    const set = (await act('dock', { action: 'set', autohide: !start.autohide, size }, docker)).reply
    expect(set.settings?.length === 2 && set.settings.every(item => item.result === 'verified'), 'autohide and size read back', set)
    const undone = (await act('dock', { action: 'undo' }, docker)).reply
    expect(undone.settings?.every(item => item.result === 'verified'), 'undo puts them back', undone)
    let order
    if (!wasPinned) {
      const pinned = (await act('dock', { action: 'pin', app: 'com.apple.TextEdit', index: 1 }, docker)).reply
      expect(pinned.effect === 'verified' && pinned.index === 1, 'TextEdit pinned second', pinned)
      order = body(await docker.callTool('dock', {})).items.filter(item => item.pinned && !item.fixed).map(item => item.app)
      expect(order[1] === 'com.apple.TextEdit', 'the Dock shows it there', order)
      const back = (await act('dock', { action: 'undo' }, docker)).reply
      expect(back.effect === 'verified', 'undo unpins it', back)
    }
    return { via: set.via, settings: set.settings, items: start.items.length, ...(order ? { order: order.slice(0, 3) } : { pin: 'skipped: TextEdit was already pinned' }) }
  } finally {
    try {
      const now = body(await docker.callTool('dock', {}))
      const restore = {}
      for (const key of ['autohide', 'size']) if (start[key] !== null && start[key] !== undefined && now[key] !== start[key]) restore[key] = start[key]
      if (Object.keys(restore).length) await docker.callTool('dock', { action: 'set', ...restore, force: true })
      if (!wasPinned && textEditPinned(now.items)) await docker.callTool('dock', { action: 'unpin', app: 'com.apple.TextEdit', force: true })
    } catch { /* the check reports what failed */ }
    await docker.close()
  }
})

// 8.0 (docs/specs/v8/desktop-controls.md): settings changed and undone (volume; the wallpaper when one image is on every
// display), a shortcut on the Desktop made and deleted, a scratch file trashed and restored, a search. The trash is
// never emptied here (it cannot be undone: that is the person's), and everything ends as it started.
await check('desktop_controls', async () => {
  const desk = await connectInProcess(createComputerUseServer({ profile: 'full', skills: false }))
  const start = body(await desk.callTool('system_settings', {}))
  const link = join(homedir(), 'Desktop', 'Live check link.webloc')
  try {
    expect(start.source === 'macos' && typeof start.values?.volume === 'number', 'the settings read', start)
    const volume = start.values.volume > 50 ? start.values.volume - 10 : start.values.volume + 10
    const set = (await act('system_settings', { action: 'set', volume }, desk)).reply
    expect(set.settings?.[0]?.result === 'verified', 'the volume read back', set)
    const undone = (await act('system_settings', { action: 'undo' }, desk)).reply
    expect(undone.settings?.[0]?.result === 'verified' && Math.abs(undone.settings[0].now - start.values.volume) <= 3, 'undo puts the volume back', undone)
    let wallpaper = 'skipped: the displays show different pictures, or the picture is not a file'
    const current = start.values.wallpaper
    // A system wallpaper (dynamic or built in, reported as DefaultDesktop.heic) cannot be put back: never change it here.
    if (current === '/System/Library/CoreServices/DefaultDesktop.heic') wallpaper = 'skipped: a system wallpaper, which no public API can choose again'
    else if (typeof current === 'string' && existsSync(current) && !(start.notes ?? []).some(note => /different wallpapers/.test(note))) {
      const pictures = '/System/Library/Desktop Pictures'
      const other = readdirSync(pictures).map(name => join(pictures, name)).find(file => /\.(heic|jpg|png)$/i.test(file) && file !== current)
      if (other) {
        const changed = (await act('system_settings', { action: 'set', wallpaper: other }, desk)).reply
        expect(changed.settings?.[0]?.result === 'verified', 'the wallpaper read back', changed)
        const back = (await act('system_settings', { action: 'undo' }, desk)).reply
        expect(back.settings?.[0]?.result === 'verified', 'undo puts the wallpaper back', back)
        wallpaper = 'set and undone'
      }
    }
    const made = (await act('filesystem', { mode: 'shortcut', path: 'https://example.com/', destination: link }, desk)).reply
    expect(made.shortcut === link && existsSync(link), 'a .webloc on the Desktop', made)
    await desk.callTool('filesystem', { mode: 'delete', path: link })
    const scratch = join(work, 'trash me.txt')
    writeFileSync(scratch, 'live check')
    const trashed = (await act('filesystem', { mode: 'trash', path: scratch }, desk)).reply
    expect(trashed.now_at && !existsSync(scratch), 'the file went to the Trash', trashed)
    const restored = (await act('filesystem', { mode: 'restore', path: scratch }, desk)).reply
    expect(restored.restored === scratch && readFileSync(scratch, 'utf8') === 'live check', 'restore put it back', restored)
    const found = body(await desk.callTool('filesystem', { mode: 'find', pattern: 'trash me', path: work }))
    expect(found.results?.includes(scratch), 'find found it', found)
    return { volume: set.settings[0], wallpaper, index: found.index, trashedTo: trashed.now_at }
  } finally {
    try {
      const now = body(await desk.callTool('system_settings', {}))
      const restore = {}
      // Put the volume back whenever it is not known to be where it started (a read that failed reads as null).
      if (typeof start.values?.volume === 'number' && !(typeof now.values?.volume === 'number' && Math.abs(now.values.volume - start.values.volume) <= 3)) restore.volume = start.values.volume
      if (typeof start.values?.wallpaper === 'string' && start.values.wallpaper !== '/System/Library/CoreServices/DefaultDesktop.heic'
        && now.values.wallpaper !== start.values.wallpaper && existsSync(start.values.wallpaper)) restore.wallpaper = start.values.wallpaper
      if (Object.keys(restore).length) await desk.callTool('system_settings', { action: 'set', ...restore, force: true })
      if (existsSync(link)) rmSync(link, { force: true })
    } catch { /* the check reports what failed */ }
    await desk.close()
  }
})

// 8.0 (docs/specs/v8/desktop-controls.md S4): system keys. The volume goes up a step and back down, read back each
// time; brightness goes down a step and back up; Show Desktop is pressed twice (F11 moves the windows aside, then back).
// Not play_pause: with nothing playing, macOS opens Music. The volume ends as it started.
await check('system_keys', async () => {
  const keys = await connectInProcess(createComputerUseServer({ profile: 'full', skills: false }))
  const start = body(await keys.callTool('system_settings', {}))
  try {
    expect(typeof start.values?.volume === 'number', 'the volume read', start)
    const first = start.values.volume >= 95 ? 'volume_down' : 'volume_up'
    const second = first === 'volume_up' ? 'volume_down' : 'volume_up'
    const moved = (await act('key', { text: first }, keys)).reply
    expect(moved.effect === 'verified' && moved.after.volume !== moved.before.volume, `${first} moved the volume`, moved)
    const back = (await act('key', { text: second }, keys)).reply
    expect(back.effect === 'verified', `${second} moved it back`, back)
    const dimmer = await act('key', { text: 'brightness_down' }, keys)
    expect(!dimmer.result.isError, 'brightness_down went out', dimmer.reply)
    await sleep(400)
    const brighter = await act('key', { text: 'brightness_up' }, keys)
    expect(!brighter.result.isError, 'brightness_up went out', brighter.reply)
    const shown = await act('key', { text: 'show_desktop' }, keys)
    expect(!shown.result.isError && shown.reply.keys === 'f11', 'show_desktop pressed F11', shown.reply)
    await sleep(800)
    await act('key', { text: 'show_desktop' }, keys)
    const refused = body(await keys.callTool('key', { text: 'printscreen' }))
    expect(refused.error === 'system_key_unavailable', 'Print Screen is refused on a Mac with what to use', refused)
    return { volume: [moved.before.volume, moved.after.volume, back.after.volume], brightness: 'down and up', show_desktop: 'twice' }
  } finally {
    try {
      const now = body(await keys.callTool('system_settings', {}))
      if (typeof start.values?.volume === 'number' && !(typeof now.values?.volume === 'number' && Math.abs(now.values.volume - start.values.volume) <= 3)) {
        await keys.callTool('system_settings', { action: 'set', volume: start.values.volume, force: true })
      }
    } catch { /* the check reports what failed */ }
    await keys.close()
  }
})

// ── 8.0 desktop extras (docs/specs/v8/desktop-extras.md) ──────────────────────────────────────────────────────────

await check('desktop_extras_reads', async () => {
  const settings = body(await client.callTool('system_settings', {}))
  expect(typeof settings.values?.input_source === 'string' && settings.options?.input_source?.length, 'the input source and its options read', settings.values)
  expect(settings.options?.output_device?.length && typeof settings.values.output_device === 'string', 'the output devices read', settings.options)
  const pdf = body(await client.callTool('system_settings', { action: 'default_app', type: 'pdf' }))
  expect(pdf.app?.id && pdf.candidates?.length, 'the app that opens PDFs', pdf)
  const browser = body(await client.callTool('system_settings', { action: 'default_app', type: 'browser' }))
  expect(browser.app?.id, 'the default browser', browser)
  const items = body(await client.callTool('status_items', {}))
  expect(items.items?.length > 0, 'the menu bar status icons', items)
  const notes = await client.callTool('notification', { action: 'list' })
  expect(!notes.isError && Array.isArray(body(notes).notifications), 'the notifications on screen', body(notes))
  const doctor = body(await client.callTool('doctor', {}))
  const machine = doctor.checks?.find(c => c.id === 'machine')
  expect(machine, 'doctor has a machine line', doctor.checks?.map(c => c.id))
  const status = body(await client.callTool('control_status', {}))
  expect(status.machine?.disk?.free_bytes > 0, 'control_status reads the disk', status.machine)
  return { input_source: settings.values.input_source, outputs: settings.options.output_device.length, pdf: pdf.app.id, browser: browser.app.id,
    status_items: items.items.length, notifications: body(notes).notifications.length, machine: machine.summary }
})

await check('notification_roundtrip', async () => {
  const title = `v8 live check ${Date.now()}`
  const sent = (await act('notification', { title, message: 'Sent by the computer-use live check; it is dismissed in a moment.' })).reply
  expect(sent.sent === true, 'the notification was sent', sent)
  if (!sent.shown) return { sent: true, shown: false, note: 'no banner on screen (Focus, or Script Editor notifications are off)' }
  const listed = body(await client.callTool('notification', { action: 'list' }))
  const mine = listed.notifications.find(entry => entry.title === title)
  expect(mine, 'the banner is listed', listed.notifications.map(n => n.title))
  const dismissed = (await act('notification', { action: 'dismiss', id: mine.id })).reply
  expect(!dismissed.error, 'dismissed', dismissed)
  return { shown: true, app: mine.app, buttons: mine.actions, gone: dismissed.gone }
})

await check('clipboard_files_image', async () => {
  // What is on the clipboard is the person's: read it first and put it back at the end.
  const before = body(await client.callTool('read_clipboard', {}))
  const saved = typeof before.text === 'string' && !before.files && !before.image ? { text: before.text }
    : before.files?.length ? { files: before.files } : before.image?.path ? { image: before.image.path } : typeof before.text === 'string' ? { text: before.text } : null
  const file = join(work, 'v8-live clip.txt')
  writeFileSync(file, 'clipboard check')
  // A 2 x 1 PNG.
  const png = join(work, 'v8-live.png')
  writeFileSync(png, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAYAAAD0In+KAAAAEUlEQVR4nGP4z8DwHwYZGBgAOPsH+VNz09gAAAAASUVORK5CYII=', 'base64'))
  try {
    const wroteFiles = (await act('write_clipboard', { files: [file] })).reply
    expect(wroteFiles.effect === 'verified', 'files on the clipboard, read back', wroteFiles)
    const readFiles = body(await client.callTool('read_clipboard', {}))
    expect(readFiles.files?.length === 1 && readFiles.files[0].endsWith('v8-live clip.txt'), 'read_clipboard returns the file', readFiles)
    const wroteImage = (await act('write_clipboard', { image: png })).reply
    expect(wroteImage.effect === 'verified', 'an image on the clipboard, read back', wroteImage)
    const readImage = await client.callTool('read_clipboard', {})
    const image = body(readImage).image
    expect(image?.width === 2 && image?.height === 1, 'read_clipboard returns the image and its size', body(readImage))
    expect(readImage.content.some(c => c.type === 'image'), 'the image is attached')
    return { files: 'verified', image: `${image.width}x${image.height}`, restored: saved ? Object.keys(saved)[0] : 'nothing to restore' }
  } finally {
    if (saved) await client.callTool('write_clipboard', saved)
  }
})

await check('open_path', async () => {
  const file = join(work, 'v8-live open.txt')
  writeFileSync(file, 'opened by the live check')
  const refused = body(await client.callTool('open_application', { path: join(work, 'x.command') }))
  writeFileSync(join(work, 'x.command'), 'echo hi')
  const script = body(await client.callTool('open_application', { path: join(work, 'x.command') }))
  expect(script.error === 'would_run_code', 'a .command file is refused', script)
  const scheme = body(await client.callTool('open_application', { path: 'vscode://settings' }))
  expect(scheme.error === 'scheme_refused', 'an app scheme is refused', scheme)
  const opened = (await act('open_application', { path: file, bundle_id: 'com.apple.TextEdit' })).reply
  expect(!opened.error, 'TextEdit opened the file', opened)
  const window = (await act('wait_for_window', { target_app: 'com.apple.TextEdit', title: 'v8-live open', timeout_ms: 15000 })).reply
  expect(window.window, 'its window appeared', window)
  return { missing: refused.error, opened: opened.effect, frontmost: opened.frontmostAfter }
})

await check('status_items_open', async () => {
  const items = body(await client.callTool('status_items', {})).items
  const pick = items.find(item => /menuextra\.(sound|display|bluetooth)/.test(item.id ?? '')) ?? items.find(item => !/apple/.test(item.app ?? ''))
  expect(pick, 'a status icon to open', items.map(item => item.id))
  const opened = (await act('status_items', { action: 'open', item: pick.id })).reply
  expect(!opened.error && ['menu', 'panel', 'nothing'].includes(opened.opened), 'it opened and was read', opened)
  return { item: pick.id, opened: opened.opened, items: (opened.items ?? []).length }
})

await check('output_device_switch', async () => {
  const settings = body(await client.callTool('system_settings', {}))
  const others = (settings.options?.output_device ?? []).filter(device => device.name !== settings.values.output_device)
  if (!others.length) return { skipped: 'one output device only' }
  const set = (await act('system_settings', { action: 'set', output_device: others[0].name })).reply
  try {
    expect(set.settings?.[0]?.result === 'verified', `the output moved to ${others[0].name}`, set)
  } finally {
    const undone = (await act('system_settings', { action: 'undo' })).reply
    expect(undone.settings?.[0]?.now === settings.values.output_device, 'undo put the output back', undone)
  }
  return { from: settings.values.output_device, to: others[0].name, back: 'verified' }
})

await check('default_app_switch', async () => {
  const read = body(await client.callTool('system_settings', { action: 'default_app', type: 'json' }))
  const other = read.candidates?.find(candidate => candidate.id && candidate.id !== read.app?.id && /TextEdit|Xcode|Code|Sublime|BBEdit/i.test(candidate.name ?? ''))
  if (!read.app?.id || !other) return { skipped: 'no second app for .json', current: read.app?.id }
  const set = (await act('system_settings', { action: 'default_app', type: 'json', app: other.id })).reply
  try {
    expect(set.result === 'verified', `.json now opens in ${other.name}`, set)
  } finally {
    const undone = (await act('system_settings', { action: 'undo' })).reply
    expect(undone.now?.id === read.app.id, 'undo put the app back', undone)
  }
  return { from: read.app.id, to: other.id, back: 'verified' }
})

if (person) {
  await check('card_machine_icons', async () => {
    const status = body(await client.callTool('control_status', {}))
    const alerts = status.machine ? (await import(join(root, 'dist/session/machine-status.js'))).machineAlerts(status.machine) : []
    if (!alerts.length) return { skipped: 'nothing about this machine needs attention, so the card shows no icon' }
    console.log(`      the status card should show: ${alerts.map(a => a.short).join(', ')}`)
    const { reply } = await act('ask_person', { question: 'Do the machine chips on this card look right?',
      detail: `A strip above Pause and Stop: ${alerts.map(a => `"${a.short}"`).join(' and ')}, the detail on hover.`, actions: ['Yes', 'No'], timeout_ms: 180000 })
    expect(reply.answered && reply.action === 'yes', 'the person sees the chips on the card and likes them', reply)
    return { shown: alerts.map(a => a.short) }
  })
}

if (person) {
  // 8.0 (docs/specs/v8/desktop-controls.md S1): empty_trash asks the person every time. A scratch file is trashed
  // first so there is something to empty, and the check stops unless the Trash then holds exactly that one item: it
  // never empties anything of the person's.
  await check('empty_trash', async () => {
    const bin = await connectInProcess(createComputerUseServer({ profile: 'full', skills: false }))
    try {
      const { trashCount } = await import(join(root, 'dist/session/desktop-files.js'))
      const { defaultSpawnBounded } = await import(join(root, 'dist/session/spawn.js'))
      const count = () => trashCount({ platform: 'darwin', spawn: defaultSpawnBounded })
      expect(await count() === 0, 'the Trash is empty before the check (it never empties the person\'s items)', { items: await count() })
      const scratch = join(work, 'empty me.txt')
      writeFileSync(scratch, 'live check')
      const trashed = (await act('filesystem', { mode: 'trash', path: scratch }, bin)).reply
      expect(trashed.now_at, 'the scratch file went to the Trash', trashed)
      expect(await count() === 1, 'the Trash holds only the scratch file', { items: await count() })
      console.log('      the status card asks you to empty the Trash (1 item, the check\'s own file): press Confirm')
      const emptied = await act('filesystem', { mode: 'empty_trash' }, bin)
      expect(!emptied.result.isError, 'the person confirmed and the Trash was emptied', emptied.reply)
      expect(await count() === 0, 'the Trash reads empty after', { items: await count() })
      return { emptied: emptied.reply }
    } finally { await bin.close() }
  })

  // 8.0 (S2): Wi-Fi off asks first, starts a detached process that turns it back on, and only then turns it off. The
  // check asks for 30 s, waits for Wi-Fi to come back by itself and rejoin a network, and turns it on itself if not.
  await check('wifi_off', async () => {
    const radio = await connectInProcess(createComputerUseServer({ profile: 'full', skills: false }))
    const device = /Wi-Fi\nDevice: (\w+)/.exec(execFileSync('networksetup', ['-listallhardwareports'], { encoding: 'utf8' }))?.[1]
    const power = () => /:\s*On\b/.test(execFileSync('networksetup', ['-getairportpower', device], { encoding: 'utf8' }))
    try {
      expect(device && power(), 'Wi-Fi is on before the check', { device })
      console.log('      the status card asks to turn Wi-Fi off (back on by itself after 30 s): press Confirm')
      const off = (await act('system_settings', { action: 'set', wifi: false, restore_after_s: 30 }, radio)).reply
      expect(off.settings?.[0]?.result === 'verified' && off.wifi_back_on_at, 'Wi-Fi off, read back, with the time it comes back', off)
      expect(!power(), 'networksetup agrees Wi-Fi is off', {})
      const t0 = Date.now()
      const due = Date.parse(off.wifi_back_on_at)
      while (!power() && Date.now() - t0 < 90_000) await sleep(2000)
      const backAfter = Date.now() - t0
      expect(power(), 'Wi-Fi came back on', { waitedMs: backAfter })
      // Back well before the restore was due: the person (or macOS) turned it on, and the restore was not exercised.
      const restoredBy = Date.now() >= due - 3000 ? 'the restore process' : 'someone else, before the restore was due (the person, or macOS)'
      let address = ''
      while (!address && Date.now() - t0 < 150_000) {
        try { address = execFileSync('ipconfig', ['getifaddr', device], { encoding: 'utf8' }).trim() } catch { await sleep(2000) }
      }
      expect(address, 'Wi-Fi rejoined a network', { waitedMs: Date.now() - t0 })
      return { back_on_after_ms: backAfter, restored_by: restoredBy, rejoined_after_ms: Date.now() - t0 }
    } finally {
      try { if (device && !power()) execFileSync('networksetup', ['-setairportpower', device, 'on']) } catch { /* reported */ }
      await radio.close()
    }
  })

  await check('label_confirmation', async () => {
    const page = join(work, 'send.html')
    writeFileSync(page, '<!doctype html><title>Send check</title><button style="font:28px sans-serif;padding:20px 40px;margin:60px" onclick="document.title=\'Sent check\'">Send</button>')
    execFileSync('open', ['-a', 'Safari', page])
    const opened = (await act('wait_for_window', { target_app: 'com.apple.Safari', title: 'Send check', timeout_ms: 15000 })).reply
    const window = opened.window
    expect(window, 'Safari opened the page', opened)
    const confirming = await connectInProcess(createComputerUseServer({ profile: 'desktop', skills: false, confirmLabels: ['Send'] }))
    try {
      await sleep(1000)
      const read = (await act('read_window_text', { target_window_id: window.windowId })).reply
      const label = (read.lines ?? []).find(line => line.text.trim() === 'Send')
      expect(label, 'found the Send button', read.lines?.map(l => l.text))
      const point = [read.screen_origin.x + label.box.x + label.box.w / 2, read.screen_origin.y + label.box.y + label.box.h / 2]
      console.log('      the status card asks you to confirm a click on "Send": press Confirm')
      const clicked = await act('click', { coordinate: point, target_window_id: window.windowId }, confirming)
      expect(!clicked.result.isError, 'the click went through after Confirm', clicked.reply)
      const sent = (await act('wait_for_window', { target_app: 'com.apple.Safari', title: 'Sent check', timeout_ms: 5000 })).reply
      expect(sent.window, 'the button was pressed', sent)
      return { confirmed: true }
    } finally {
      await confirming.close()
      try { osa('tell application "Safari" to close (every window whose name contains "check")') } catch { /* closed */ }
    }
  })
}

if (person) {
  await check('confirm_card', async () => {
    console.log('      the status card asks you to confirm a test action: press Confirm')
    const { reply } = await act('confirm_action', { action: 'Confirm this live check (nothing happens)', timeout_ms: 120000 })
    expect(reply.confirmed === true, 'the person confirmed on the card', reply)
    return { outcome: reply.outcome }
  })
}

// ── wrap up ───────────────────────────────────────────────────────────────────

try { osa('tell application "TextEdit" to close (every document whose name contains "v8-live") saving no') } catch { /* closed */ }
await client.close(); await glide.close()
const file = join(work, 'report.json')
writeFileSync(file, JSON.stringify(report, null, 2))
const failed = report.checks.filter(c => !c.ok)
console.log(`\n${report.checks.length - failed.length} of ${report.checks.length} checks passed; report: ${file}`)
process.exit(failed.length ? 1 : 0)
