// Probe: a checked stroke that fails and is rolled back. What does the session's step journal export afterwards?
// Run from the repo root: node <this file>
import net from 'node:net'
import { chmodSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const repo = '/Users/jameskaranja/Developer/projects/mcp-servers/computer-use-mcp'
const TOKEN = 'a'.repeat(64)
const dir = mkdtempSync(join(tmpdir(), 'bridge-probe-'))
process.env.COMPUTER_USE_BLENDER_BRIDGE_DIR = dir
const { createComputerUseServer } = await import(`${repo}/dist/server.js`)
const { connectInProcess } = await import(`${repo}/dist/client.js`)
const { OperatorControl } = await import(`${repo}/dist/session/operator-control.js`)
const control = new OperatorControl({ card: { presenter: { kind: 'fake', start() {}, stop() {} }, directory: mkdtempSync(join(tmpdir(), 'card-')), pollMs: 10 } })
let drags = 0

const FRAME = {
  blender: '5.3.0', file: 'head.blend',
  window: { index: 0, count: 1, x: 2200, y: 120, width: 2800, height: 1900 },
  viewport: { index: 0, count: 1, quad_view: false, shading: 'SOLID' },
  region: { x: 100, y: 60, width: 2000, height: 1600 },
  perspective: 'ORTHO', is_perspective: false,
  view_direction: [0, 1, 0], view_up: [0, 0, 1], view_location: [0, 0, 0], view_distance: 8, eye: null,
  pixels_per_unit: 580, active_object: 'ball', mode: 'SCULPT',
}
const WINDOW = { windowId: 77, bundleId: 'org.blenderfoundation.blender', displayName: 'Blender', pid: process.pid, title: 'head.blend', bounds: { x: 1100, y: 40, width: 1400, height: 980 }, isOnScreen: true, isFocused: true, displayId: 1, layer: 0 }

let undone = false
const requests = []
const answers = {
  state: () => ({ frame: FRAME, context_id: 'ctx-1' }),
  stroke_probe: args => {
    if (args.phase === 'begin') return { baseline: 'b1' }
    if (args.phase === 'release') return { released: true }
    return undone
      ? { intended_max: 0, protected_max: 0, signed_min: 0, signed_max: 0 }
      : { intended_max: 0.05, protected_max: 0.02, signed_min: 0, signed_max: 0.05 }
  },
}
const server = net.createServer(socket => {
  let pending = ''
  socket.on('error', () => {})
  socket.on('data', chunk => {
    pending += chunk
    while (pending.includes('\n')) {
      const line = pending.slice(0, pending.indexOf('\n')); pending = pending.slice(line.length + 1)
      const request = JSON.parse(line); requests.push(request)
      const result = answers[request.command]?.(request.args)
      socket.write(JSON.stringify({ id: request.id, ...(result ? { ok: true, result } : { ok: false, error: 'bad_arguments', message: 'no' }) }) + '\n')
    }
  })
})
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
const file = join(dir, `${process.pid}.json`)
writeFileSync(file, JSON.stringify({ protocol: 1, port: server.address().port, token: TOKEN, pid: process.pid, started: 1 }), { mode: 0o600 })
chmodSync(file, 0o600)

const calls = []
const native = {
  getDisplaySize: () => ({ width: 2560, height: 1440, pixelWidth: 5120, pixelHeight: 2880, scaleFactor: 2 }),
  listDisplays: () => [{ x: 0, y: 0, width: 2560, height: 1440, scaleFactor: 2 }],
  getWindow: id => (id === 77 ? WINDOW : null),
  listWindows: () => [WINDOW],
  getFrontmostApp: () => ({ bundleId: WINDOW.bundleId, displayName: 'Blender', pid: process.pid }),
  listRunningApps: () => [{ bundleId: WINDOW.bundleId, displayName: 'Blender', pid: process.pid, isHidden: false }],
  takeScreenshot: () => ({ base64: 'AAAA', width: 400, height: 300, mimeType: 'image/jpeg', hash: 'h', unchanged: false }),
  activateApp: () => ({ activated: true }), activateWindow: () => ({ activated: true }),
  mouseMove: (...a) => calls.push(['mouseMove', a]),
  mousePress: (...a) => calls.push(['press', a]), mouseDragTo: (...a) => { calls.push(['drag', a]); if (++drags === 3) control.pause('person') }, mouseRelease: (...a) => calls.push(['release', a]),
  keyPress: (...a) => { calls.push(['keyPress', a]); if (String(a[0]).includes('z')) undone = true },
  typeText: (...a) => calls.push(['typeText', a]),
  cursorPosition: () => ({ x: 1, y: 1 }), getUserIdleTimeMs: () => 60_000,
  getFocusedElement: () => null, findElement: () => [], isNativeEmergencyStopActive: () => false,
}
const client = await connectInProcess(createComputerUseServer({ native, blender: true, strokes: true, profile: 'full', disableSessionLock: true, operatorControl: control }))
const body = r => r.structuredContent ?? JSON.parse(r.content.find(c => c.type === 'text').text)
try {
  const state = body(await client.callTool('blender_state', { parts: ['brush'] }))
  console.log('state context_id', state.context_id?.slice(0, 12), state.error ?? '')
  const stroke = await client.callTool('mouse_strokes', {
    target_window_id: 77, strokes: [{ path: [[1650, 590], [1700, 590]] }],
    sculpt_check: { pid: process.pid, context_id: state.context_id, groups: ['lid'], min_movement: 0.01, protected_tolerance: 0, rollback: true },
  })
  const s = body(stroke)
  console.log('mouse_strokes isError', stroke.isError, 'error', s.error, 'restored', s.restored, 'ran', s.ran)
  console.log('press/release', calls.filter(c => c[0] === 'press' || c[0] === 'release').map(c => c[0]), 'drags', drags); console.log('native key presses', calls.filter(c => c[0] === 'keyPress').map(c => c[1][0]))
  const exported = body(await client.callTool('export_steps', {}))
  console.log('export_steps batches', JSON.stringify(exported.batches?.map(b => b.steps.map(step => [step.tool, step.args?.text ?? '']))))
} finally {
  await client.close(); server.close()
}
