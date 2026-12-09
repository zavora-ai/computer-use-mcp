// 8.0: mouse_drag {pressure} on Windows and Linux. The pen is whatever the native addon offers as mousePenEvent: a
// synthetic pen on Windows (InjectSyntheticPointerInput), a uinput tablet on Linux (native/src/pen.rs). The native
// halves compile for both targets and have not been run there yet; these tests pin the server's half with a fake
// native module: the stroke goes to the pen where the addon has one, and is refused by name where it has not.
import assert from 'node:assert/strict'
import test from 'node:test'
import { InputHandler } from '../dist/session/input-handlers.js'
import { TargetStateController } from '../dist/session/target-state.js'
import { REFUSALS, HINT_MAX, classifyError, errorResult } from '../dist/session/contract.js'
import { expectedNativeFunctions } from '../dist/session/doctor.js'

function fixture({ platform, pen = true, native: extra = {} } = {}) {
  const calls = []
  const native = {
    calls,
    getDisplaySize: () => ({ width: 1920, height: 1080 }),
    getWindow: () => null,
    getFrontmostApp: () => ({ bundleId: 'krita.exe' }),
    mouseMove: (...args) => calls.push(['move', ...args]),
    mousePress: (...args) => calls.push(['press', ...args]),
    mouseDragTo: (...args) => calls.push(['dragTo', ...args]),
    mouseRelease: (...args) => calls.push(['release', ...args]),
    keyPress: (...args) => calls.push(['key', ...args]),
    keyDown: (...args) => calls.push(['keyDown', ...args]),
    keyUp: (...args) => calls.push(['keyUp', ...args]),
    cursorPosition: () => ({ x: 0, y: 0 }),
    ...(pen ? { mousePenEvent: (...args) => calls.push(['pen', ...args]) } : {}),
    ...extra,
  }
  const targets = new TargetStateController(native, () => 100)
  const focus = { strategyFor: () => 'none', ensure: async () => ({}) }
  const handler = new InputHandler({ native, targets, focus, platform, sleep: async () => {} })
  return { native, calls, handler }
}

const text = result => result.content.map(block => block.text).join('\n')
const kinds = calls => calls.map(call => call[0])
const pens = calls => calls.filter(call => call[0] === 'pen').map(call => call.slice(1))
const refusal = promise => promise.then(() => assert.fail('expected a refusal'), error => error)

for (const platform of ['win32', 'linux']) {
  test(`${platform}: a stroke with pressure goes to the native pen, press to release`, async () => {
    const f = fixture({ platform })
    const result = await f.handler.handle('mouse_drag', {
      path: [[100, 200], [140, 200], [180, 240]], steps: 2, pressure: [0.2, 1, 0.2], modifiers: ['shift'],
    })
    const events = pens(f.calls)
    // x, y, button, modifiers, phase, pressure: the same call as macOS.
    assert.deepEqual(events.map(event => event[4]), [0, 1, 1, 1, 1, 2])
    assert.deepEqual(events.map(event => Number(event[5].toFixed(3))), [0.2, 0.6, 1, 0.6, 0.2, 1])
    assert.deepEqual(events.map(event => event.slice(0, 2)), [[100, 200], [120, 200], [140, 200], [160, 220], [180, 240], [180, 240]])
    assert.ok(events.every(event => event[2] === 'left' && event[3].join() === 'shift'), 'the tip, with the modifiers on every event')
    assert.equal(f.calls.some(call => ['press', 'dragTo', 'release'].includes(call[0])), false, 'no mouse button beside the pen')
    assert.match(text(result), /Dragged left with shift, as a pen at pressure 0\.2→1→0\.2 through 3 waypoints/)
  })

  test(`${platform}: hold_keys and key_presses work around a pen stroke as around a mouse drag`, async () => {
    const f = fixture({ platform })
    await f.handler.handle('mouse_drag', {
      path: [[10, 10], [50, 10]], steps: 1, pressure: 0.5, hold_keys: ['d'], key_presses: [{ at: 1, key: 'r' }],
    })
    assert.deepEqual(kinds(f.calls), ['move', 'keyDown', 'pen', 'pen', 'key', 'pen', 'keyUp'])
    assert.deepEqual(pens(f.calls).map(event => event[4]), [0, 1, 2])
  })

  test(`${platform}: an aborted stroke still lifts the pen`, async () => {
    const controller = new AbortController()
    let drags = 0
    const f = fixture({ platform })
    f.native.mousePenEvent = (...args) => { f.calls.push(['pen', ...args]); if (args[4] === 1 && ++drags === 2) controller.abort() }
    await assert.rejects(f.handler.handle('mouse_drag', { path: [[0, 0], [80, 0]], steps: 8, pressure: 0.4 }, controller.signal))
    assert.equal(pens(f.calls).at(-1)[4], 2, 'the last pen event is the release')
    assert.equal(pens(f.calls).filter(event => event[4] === 2).length, 1)
  })

  test(`${platform}: an addon without the pen is refused by name before anything moves`, async () => {
    const f = fixture({ platform, pen: false })
    const refused = await refusal(f.handler.handle('mouse_drag', { path: [[0, 0], [5, 5]], pressure: 0.5 }))
    assert.equal(refused.details.error, 'pressure_unsupported')
    assert.equal(refused.details.platform, platform)
    assert.match(refused.details.remediation[0], /predates pen pressure on this platform.*build:native.*Omit pressure/)
    assert.deepEqual(f.calls, [])
    // Without pressure the same drag is a mouse drag.
    await f.handler.handle('mouse_drag', { path: [[0, 0], [5, 5]], steps: 1 })
    assert.deepEqual(kinds(f.calls), ['move', 'press', 'dragTo', 'release'])
  })

  test(`${platform}: a pen draws with its tip, so pressure with another button is refused`, async () => {
    const f = fixture({ platform })
    for (const button of ['right', 'middle']) {
      const refused = await refusal(f.handler.handle('mouse_drag', { path: [[0, 0], [5, 5]], pressure: 0.5, button }))
      assert.equal(refused.details.error, 'pressure_unsupported')
      assert.equal(refused.details.button, button)
      assert.match(refused.details.remediation[0], /button "left" with pressure/)
    }
    assert.deepEqual(f.calls, [])
  })

  test(`${platform}: a pen the system will not give is the native error, with nothing left held`, async () => {
    const message = platform === 'linux'
      ? 'pen_unavailable: the pen is a virtual tablet made through /dev/uinput, and this user may not open /dev/uinput. A person with sudo decides whether to allow it: a udev rule such as KERNEL=="uinput", SUBSYSTEM=="misc", TAG+="uaccess". Omit pressure for a mouse drag.'
      : 'pen_unavailable: this Windows has no synthetic pen (CreateSyntheticPointerDevice needs Windows 10 version 1809 or later). Omit pressure for a mouse drag.'
    const f = fixture({ platform, native: { mousePenEvent: () => { throw new Error(message) } } })
    const args = { path: [[0, 0], [5, 5]], pressure: 0.5, hold_keys: ['shift'] }
    const error = await refusal(f.handler.handle('mouse_drag', args))
    // The press failed, so there is no stroke to release and no fall-back to a mouse drag; the held key comes up.
    assert.deepEqual(kinds(f.calls), ['move', 'keyDown', 'keyUp'])
    const result = errorResult('mouse_drag', args, error)
    assert.equal(result.isError, true)
    assert.equal(result.structuredContent.error, 'pen_unavailable')
    assert.match(result.structuredContent.message, platform === 'linux' ? /udev rule/ : /Windows 10 version 1809/)
    assert.equal(result.structuredContent.hint, REFUSALS.pen_unavailable.hint)
    assert.deepEqual(result.structuredContent.next_call, { tool: 'doctor', arguments: { include_remediation: true } })
  })
}

test('macOS keeps a pen on any button, and a platform with no pen says so', async () => {
  const mac = fixture({ platform: 'darwin' })
  await mac.handler.handle('mouse_drag', { path: [[0, 0], [10, 0]], steps: 1, pressure: 0.5, button: 'middle' })
  assert.deepEqual(pens(mac.calls).map(event => event[2]), ['middle', 'middle', 'middle'])

  const other = fixture({ platform: 'freebsd', pen: false })
  const refused = await refusal(other.handler.handle('mouse_drag', { path: [[0, 0], [5, 5]], pressure: 0.5 }))
  assert.equal(refused.details.error, 'pressure_unsupported')
  assert.match(refused.details.remediation[0], /This platform has no pen/)
})

test('the pen refusals are in the contract table, each with a hint that fits', () => {
  for (const code of ['pressure_unsupported', 'pen_unavailable', 'pen_misplaced']) {
    assert.ok(REFUSALS[code], code)
    assert.ok(REFUSALS[code].hint.length <= HINT_MAX, `${code}: ${REFUSALS[code].hint.length} characters`)
    assert.match(REFUSALS[code].hint, /omit pressure/i)
  }
  assert.equal(classifyError('pen_misplaced: the pen was sent to (10, 10) and the pointer is at (0, 0)').code, 'pen_misplaced')
  assert.equal(classifyError('pressure_unsupported: a pen stroke here is the pen\'s tip').code, 'pressure_unsupported')
  const misplaced = errorResult('mouse_drag', { target_app: 'krita' }, new Error('pen_misplaced: the pen was sent to (10, 10) and the pointer is at (0, 0), so nothing was drawn.'))
  assert.deepEqual(misplaced.structuredContent.next_call, { tool: 'screenshot', arguments: { target_app: 'krita' } })
})

test('doctor expects the pen in the addon on every platform', () => {
  for (const platform of ['darwin', 'win32', 'linux']) {
    assert.ok(expectedNativeFunctions(platform).includes('mousePenEvent'), platform)
  }
})
