// 8.0 (roadmap T1, T2): touch as a finger makes it. Contacts or a gesture (tap, swipe, pinch, rotate) become frames
// 16 ms apart, each contact going down, moving and coming up; a stop lifts every contact. get_app_capabilities says
// whether touch can be sent. macOS has no public route: the tool is not listed there.
import assert from 'node:assert/strict'
import test from 'node:test'
import { createComputerUseServer } from '../dist/server.js'
import { connectInProcess } from '../dist/client.js'
import { touchPaths } from '../dist/session/input-handlers.js'

const payload = result => result.structuredContent ?? JSON.parse(result.content.find(c => c.type === 'text').text)
const APP = 'gimp'

function fakeNative(support = { supported: true, route: 'uinput', maxContacts: 10 }) {
  const frames = []
  let released = 0
  const win = { windowId: 1, pid: 100, bundleId: APP, title: 'Canvas', bounds: { x: 0, y: 0, width: 1200, height: 800 }, isOnScreen: true, isFocused: true, layer: 0 }
  return {
    frames, released: () => released,
    getDisplaySize: () => ({ width: 1920, height: 1080, pixelWidth: 1920, pixelHeight: 1080, scaleFactor: 1 }),
    listDisplays: () => [{ x: 0, y: 0, width: 1920, height: 1080, scaleFactor: 1 }],
    getWindow: id => (id === 1 ? win : null), listWindows: () => [win],
    getFrontmostApp: () => ({ bundleId: APP, displayName: 'GIMP', pid: 100 }),
    listRunningApps: () => [{ bundleId: APP, displayName: 'GIMP', pid: 100, isHidden: false }],
    activateApp: () => ({ activated: true }), activateWindow: () => ({ activated: true }),
    mouseMove: () => {}, mouseClick: () => {}, keyPress: () => {}, typeText: () => {},
    cursorPosition: () => ({ x: 1, y: 1 }), getUserIdleTimeMs: () => 60_000,
    getFocusedElement: () => null, findElement: () => [], getUiTree: () => null, isNativeEmergencyStopActive: () => false,
    touchSupported: () => support,
    touchFrame: contacts => frames.push(contacts),
    touchReleaseAll: () => { released++ },
  }
}
const connect = (native, platform = 'linux') => connectInProcess(createComputerUseServer({ native, profile: 'full', platform, disableSessionLock: true, skills: false }))

test('gestures become contacts: a tap, a two-finger swipe, a pinch, a rotation', () => {
  assert.deepEqual(touchPaths({ gesture: { kind: 'tap', at: [10, 20] } }), [{ points: [[10, 20], [10, 20]] }])
  const swipe = touchPaths({ gesture: { kind: 'swipe', from: [100, 100], to: [300, 100], fingers: 2 } })
  assert.equal(swipe.length, 2)
  assert.deepEqual(swipe.map(c => c.points[0][1]), [91, 109], 'two fingers side by side across the swipe')
  const pinch = touchPaths({ gesture: { kind: 'pinch', center: [500, 400], from_distance: 200, to_distance: 40 } })
  assert.deepEqual(pinch.map(c => [c.points[0][0], c.points[1][0]]), [[400, 480], [600, 520]])
  const rotate = touchPaths({ gesture: { kind: 'rotate', center: [0, 0], radius: 100, degrees: 90 } })
  assert.equal(rotate.length, 2)
  const end = rotate[0].points.at(-1)
  assert.ok(Math.abs(end[0]) < 1e-9 && Math.abs(end[1] - 100) < 1e-9, 'a quarter turn')
  assert.deepEqual(touchPaths({ contacts: [{ path: [[1, 2], [3, 4]], pressure: 0.5 }, { path: [] }] }), [{ points: [[1, 2], [3, 4]], pressure: 0.5 }])
})

test('touch sends frames: every contact down first, moving, then up; capabilities say touch works', async () => {
  const native = fakeNative()
  const client = await connect(native)
  try {
    const result = await client.callTool('touch', { gesture: { kind: 'pinch', center: [600, 400] }, duration_ms: 160, target_window_id: 1 })
    assert.equal(result.isError, undefined, JSON.stringify(payload(result)))
    assert.equal(native.frames.length, 10)
    assert.deepEqual(native.frames[0].map(c => [c.id, c.phase]), [[0, 'down'], [1, 'down']])
    assert.ok(native.frames.slice(1, -1).every(frame => frame.every(c => c.phase === 'move')))
    assert.deepEqual(native.frames.at(-1).map(c => c.phase), ['up', 'up'])
    assert.deepEqual(native.frames.at(-1).map(c => c.x), [570, 630], 'the fingers end 60 apart')
    const caps = payload(await client.callTool('get_app_capabilities', { bundle_id: APP }))
    assert.deepEqual(caps.touch, { supported: true, route: 'uinput' })
  } finally { await client.close() }
})

test('a platform or addon with no touch is refused by name; too many fingers is invalid', async () => {
  const none = fakeNative({ supported: false, route: 'none', maxContacts: 0, reason: '/dev/uinput is not writable' })
  const client = await connect(none)
  try {
    const refused = await client.callTool('touch', { gesture: { kind: 'tap', at: [10, 10] }, target_window_id: 1 })
    assert.equal(payload(refused).error, 'touch_unsupported')
    assert.match(payload(refused).message, /uinput/)
    assert.equal(none.frames.length, 0)
  } finally { await client.close() }

  const two = fakeNative({ supported: true, route: 'uinput', maxContacts: 2 })
  const second = await connect(two)
  try {
    const bad = await second.callTool('touch', { gesture: { kind: 'swipe', from: [10, 10], to: [200, 10], fingers: 3 }, target_window_id: 1 })
    assert.equal(bad.isError, true)
    assert.equal(two.frames.length, 0)
  } finally { await second.close() }

  const mac = await connect(fakeNative(), 'darwin')
  try {
    const names = (await mac.listTools()).map(t => t.name)
    assert.equal(names.includes('touch'), false, 'not listed on macOS')
  } finally { await mac.close() }
})
