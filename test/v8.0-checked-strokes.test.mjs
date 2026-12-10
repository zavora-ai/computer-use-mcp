// 8.0: checked strokes against a fake Blender bridge. A checked stroke is accepted on its measured movement, rolled
// back when it moves what it must not (and the rollback stays out of the recording), refused before input when the
// view or object changed, and says what it moved when the person pauses it mid-gesture. stroke_loop {blender_depth}
// converges on the bridge's depth reading and ends with its rounds when an undo does not restore the surface.
import assert from 'node:assert/strict'
import net from 'node:net'
import test from 'node:test'
import { chmodSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const dir = mkdtempSync(join(tmpdir(), 'checked-strokes-'))
process.env.COMPUTER_USE_BLENDER_BRIDGE_DIR = dir
const { createComputerUseServer } = await import('../dist/server.js')
const { connectInProcess } = await import('../dist/client.js')
const { OperatorControl } = await import('../dist/session/operator-control.js')

const FRAME = {
  blender: '5.3.0', file: 'head.blend',
  window: { index: 0, count: 1, x: 2200, y: 120, width: 2800, height: 1900 },
  viewport: { index: 0, count: 1, quad_view: false, shading: 'SOLID' },
  region: { x: 100, y: 60, width: 2000, height: 1600 },
  perspective: 'ORTHO', is_perspective: false,
  view_direction: [0, 1, 0], view_up: [0, 0, 1], view_location: [0, 0, 0], view_distance: 8, eye: null,
  pixels_per_unit: 580, active_object: 'ball', mode: 'SCULPT',
}
const WINDOW = { windowId: 77, bundleId: 'org.blenderfoundation.blender', displayName: 'Blender', pid: process.pid, title: 'head.blend',
  bounds: { x: 1100, y: 40, width: 1400, height: 980 }, isOnScreen: true, isFocused: true, displayId: 1, layer: 0 }
const body = result => result.structuredContent ?? JSON.parse(result.content.find(c => c.type === 'text').text)
const isUndo = key => /(cmd|ctrl)\+z/.test(String(key))

/**
 * A Blender stand-in: a bridge on a local socket (the discovery file the server reads) and a native module whose
 * presses and releases move a mesh the bridge then reports. `world.stroke()` says what one stroke does.
 */
async function fakeBlender(world) {
  const requests = []
  const answers = {
    state: () => ({ frame: FRAME, context_id: world.context ?? 'ctx-1' }),
    view: () => ({ frame: FRAME, viewports: [], projected: [], rays: [] }),
    measure: args => ({ frame: FRAME, object: 'ball', mode: 'SCULPT', counts: {}, positions: { current: true, lag: [] }, modifiers: [],
      bounds: { min: [0, 0, 0], max: [1, 1, 1], region_rect: [0, 0, 10, 10] }, origin: [0, 0, 0],
      depth: { columns: args.depth.columns, rows: args.depth.rows, rect: args.depth.rect ?? args.depth.region, first_cell: [10, 10], step: [20, 20],
        values: Array.from({ length: args.depth.rows }, () => Array.from({ length: args.depth.columns }, () => world.level)) } }),
    stroke_probe: args => {
      if (args.phase === 'begin') { world.baseline = { ...world.moved }; return { baseline: `b${requests.length}` } }
      if (args.phase === 'release') return { released: true }
      const intended = world.moved.intended - world.baseline.intended, protectedMove = world.moved.protected - world.baseline.protected
      return { intended_max: intended, protected_max: protectedMove, signed_min: 0, signed_max: intended }
    },
  }
  const server = net.createServer(socket => {
    let pending = ''
    socket.on('error', () => {})
    socket.on('data', chunk => {
      pending += chunk
      while (pending.includes('\n')) {
        const line = pending.slice(0, pending.indexOf('\n'))
        pending = pending.slice(line.length + 1)
        const request = JSON.parse(line)
        requests.push(request)
        const result = answers[request.command]?.(request.args)
        socket.write(`${JSON.stringify({ id: request.id, ...(result ? { ok: true, result } : { ok: false, error: 'bad_arguments', message: 'no' }) })}\n`)
      }
    })
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const file = join(dir, `${process.pid}.json`)
  writeFileSync(file, JSON.stringify({ protocol: 1, port: server.address().port, token: 'a'.repeat(64), pid: process.pid, started: 1 }), { mode: 0o600 })
  chmodSync(file, 0o600)

  world.moved ??= { intended: 0, protected: 0 }
  world.level ??= 0
  const history = []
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
    mouseMove: (...a) => calls.push(['move', a]),
    mousePress: (...a) => { calls.push(['press', a]); history.push({ moved: { ...world.moved }, level: world.level }) },
    mouseDragTo: (...a) => { calls.push(['drag', a]); world.onDrag?.(calls.filter(([name]) => name === 'drag').length) },
    mouseRelease: (...a) => { calls.push(['release', a]); world.stroke?.(world) },
    keyPress: (...a) => {
      calls.push(['key', a])
      if (isUndo(a[0]) && history.length && world.undoWorks !== false) {
        const last = history.pop()
        world.moved = last.moved
        world.level = last.level
      }
    },
    typeText: (...a) => calls.push(['type', a]),
    cursorPosition: () => ({ x: 1, y: 1 }), getUserIdleTimeMs: () => 60_000,
    getFocusedElement: () => null, findElement: () => [], isNativeEmergencyStopActive: () => false,
  }
  return { native, calls, requests, close: () => new Promise(resolve => server.close(resolve)) }
}

async function connect(blender, extra = {}) {
  return connectInProcess(createComputerUseServer({ native: blender.native, blender: true, strokes: true, profile: 'full', disableSessionLock: true, ...extra }))
}
const check = (context, extra = {}) => ({ pid: process.pid, context_id: context, groups: ['lid'], min_movement: 0.01, protected_tolerance: 0.001, rollback: true, ...extra })
const STROKE = [{ path: [[1650, 590], [1660, 590], [1670, 590]] }]

test('a checked stroke that moves the intended surface is accepted and verified', async () => {
  const blender = await fakeBlender({ stroke: world => { world.moved.intended += 0.05 } })
  const client = await connect(blender)
  try {
    const state = body(await client.callTool('blender_state', { parts: ['brush'] }))
    const result = await client.callTool('mouse_strokes', { target_window_id: 77, strokes: STROKE, sculpt_check: check(state.context_id) })
    assert.equal(result.isError, undefined, JSON.stringify(body(result)))
    assert.equal(body(result).effect, 'verified')
    assert.equal(body(result).ran, 1)
    assert.ok(blender.requests.some(r => r.command === 'stroke_probe' && r.args.phase === 'release'), 'the baseline is released')
  } finally { await client.close(); await blender.close() }
})

test('a checked stroke that moves the protected surface is rolled back, and the rollback is not recorded', async () => {
  const blender = await fakeBlender({ stroke: world => { world.moved.intended += 0.05; world.moved.protected += 0.02 } })
  const client = await connect(blender)
  try {
    const state = body(await client.callTool('blender_state', { parts: ['brush'] }))
    const result = await client.callTool('mouse_strokes', { target_window_id: 77, strokes: STROKE, sculpt_check: check(state.context_id) })
    assert.equal(result.isError, true)
    assert.equal(body(result).error, 'sculpt_check_failed')
    assert.equal(body(result).restored, true)
    assert.equal(blender.calls.filter(([name, args]) => name === 'key' && isUndo(args[0])).length, 1, 'one undo')
    const exported = body(await client.callTool('export_steps', {}))
    const recorded = (exported.batches ?? []).flatMap(batch => batch.steps)
    assert.ok(!recorded.some(step => step.tool === 'key' && isUndo(step.args?.text)), `no stray undo in the recording: ${JSON.stringify(recorded)}`)
  } finally { await client.close(); await blender.close() }
})

test('a stroke planned in another view or on another object is refused before any input', async () => {
  const blender = await fakeBlender({ context: 'ctx-now', stroke: world => { world.moved.intended += 0.05 } })
  const client = await connect(blender)
  try {
    const checked = await client.callTool('mouse_strokes', { target_window_id: 77, strokes: STROKE, sculpt_check: check('f'.repeat(64)) })
    assert.equal(checked.isError, true)
    assert.equal(body(checked).error, 'sculpt_context_changed')
    const guarded = await client.callTool('mouse_strokes', { target_window_id: 77, strokes: STROKE,
      sculpt_context: { pid: process.pid, context_id: 'f'.repeat(64) } })
    assert.equal(guarded.isError, true)
    assert.equal(body(guarded).error, 'sculpt_context_changed')
    assert.equal(blender.calls.filter(([name]) => name === 'press').length, 0, 'the button never went down')
  } finally { await client.close(); await blender.close() }
})

test('a checked stroke paused mid-gesture says it started and what it moved', async () => {
  const control = new OperatorControl({ card: { presenter: { kind: 'fake', start() {}, stop() {} }, directory: mkdtempSync(join(tmpdir(), 'card-')), pollMs: 10 } })
  const world = { onDrag: count => { world.moved.intended += 0.01; if (count === 2) control.pause('person') } }
  const blender = await fakeBlender(world)
  const client = await connect(blender, { operatorControl: control })
  try {
    const state = body(await client.callTool('blender_state', { parts: ['brush'] }))
    const result = await client.callTool('mouse_strokes', { target_window_id: 77, strokes: [{ path: Array.from({ length: 12 }, (_, i) => [1600 + i * 10, 590]) }],
      sculpt_check: check(state.context_id) })
    assert.equal(result.isError, true)
    const reply = body(result)
    assert.equal(reply.error, 'sculpt_check_interrupted')
    assert.equal(reply.started, true)
    assert.equal(reply.moved, true, JSON.stringify(reply))
    assert.ok(reply.movement.intended_max > 0)
    assert.ok(blender.calls.some(([name]) => name === 'release'), 'the button came up')
  } finally { await client.close(); await blender.close(); control.close?.() }
})

test('stroke_loop with blender_depth converges on the bridge reading, verified', { skip: process.platform !== 'darwin' && 'macOS only' }, async () => {
  const blender = await fakeBlender({ level: 0.2, stroke: world => { world.level = Math.min(1, world.level + 0.3); world.moved.intended += 0.05 } })
  const client = await connect(blender)
  try {
    const state = body(await client.callTool('blender_state', { parts: ['brush'] }))
    const loop = await client.callTool('stroke_loop', {
      target_window_id: 77, error: 'depth', tolerance: 0.05, max_rounds: 8, target_values: [[1, 1], [1, 1]],
      add: { kind: 'dab', gain: 0.3 },
      blender_depth: { check: check(state.context_id), region: [1620, 560, 80, 40], rows: 2, columns: 2 },
    })
    const reply = body(loop)
    assert.equal(loop.isError, undefined, JSON.stringify(reply))
    assert.equal(reply.converged, true, JSON.stringify(reply))
    assert.equal(reply.effect, 'verified')
  } finally { await client.close(); await blender.close() }
})

test('stroke_loop ends with its rounds when an undo does not restore the surface', { skip: process.platform !== 'darwin' && 'macOS only' }, async () => {
  // Each stroke moves the surface away from the target, so the round is worse and is undone; the undo does nothing.
  const blender = await fakeBlender({ level: 0.6, undoWorks: false, stroke: world => { world.level -= 0.3; world.moved.intended += 0.05 } })
  const client = await connect(blender)
  try {
    const state = body(await client.callTool('blender_state', { parts: ['brush'] }))
    const loop = await client.callTool('stroke_loop', {
      target_window_id: 77, error: 'depth', tolerance: 0.05, max_rounds: 6, target_values: [[1, 1], [1, 1]],
      add: { kind: 'dab', gain: 0.3 },
      blender_depth: { check: check(state.context_id), region: [1620, 560, 80, 40], rows: 2, columns: 2 },
    })
    const reply = body(loop)
    assert.equal(loop.isError, true)
    assert.equal(reply.error, 'sculpt_restore_failed', JSON.stringify(reply))
    assert.ok(Array.isArray(reply.rounds), 'the rounds so far come back')
  } finally { await client.close(); await blender.close() }
})
