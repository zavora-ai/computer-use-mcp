// 8.0 (roadmap B1, B2): background mode. Nothing is activated, the pointer never moves, no hardware input: each
// mutation takes a route that keeps that (accessibility in place, input to the app's process on macOS), or is
// refused as would_take_over with what would work. An operator's background mode cannot be left by the agent.
import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createComputerUseServer } from '../dist/server.js'
import { connectInProcess } from '../dist/client.js'
import { OperatorControl } from '../dist/session/operator-control.js'
import { backgroundRoute, modeFromEnv } from '../dist/session/background-mode.js'

const payload = result => result.structuredContent ?? JSON.parse(result.content.find(c => c.type === 'text').text)
const APP = 'com.apple.TextEdit'

function fakeNative() {
  const calls = []
  const win = { windowId: 1, pid: 100, bundleId: APP, title: 'Untitled', bounds: { x: 100, y: 100, width: 800, height: 600 }, isOnScreen: true, isFocused: false, layer: 0 }
  return {
    calls,
    getDisplaySize: () => ({ width: 2560, height: 1440, pixelWidth: 2560, pixelHeight: 1440, scaleFactor: 1 }),
    listDisplays: () => [{ x: 0, y: 0, width: 2560, height: 1440, scaleFactor: 1 }],
    getWindow: id => (id === 1 ? win : null), listWindows: () => [win],
    // the person works in Notes; TextEdit is behind it
    getFrontmostApp: () => ({ bundleId: 'com.apple.Notes', displayName: 'Notes', pid: 50 }),
    listRunningApps: () => [{ bundleId: APP, displayName: 'TextEdit', pid: 100, isHidden: false }, { bundleId: 'com.apple.Notes', displayName: 'Notes', pid: 50, isHidden: false }],
    activateApp: (...a) => { calls.push(['activateApp', a]); return { activated: true } },
    activateWindow: (...a) => { calls.push(['activateWindow', a]); return { activated: true } },
    mouseMove: (...a) => calls.push(['mouseMove', a]), mouseClick: (...a) => calls.push(['mouseClick', a]),
    keyPress: (...a) => calls.push(['keyPress', a]), typeText: (...a) => calls.push(['typeText', a]),
    mouseClickToPid: (...a) => calls.push(['pidClick', a]), keyPressToPid: (...a) => calls.push(['pidKey', a]),
    typeTextToPid: (...a) => calls.push(['pidText', a]),
    setElementValue: (...a) => { calls.push(['setValue', a]); return { set: true } },
    performAction: (...a) => { calls.push(['performAction', a]); return { performed: true } },
    findElement: () => [{ role: 'AXButton', label: 'Save', bounds: { x: 150, y: 130, width: 80, height: 24 } }],
    cursorPosition: () => ({ x: 1, y: 1 }), getUserIdleTimeMs: () => 0,
    getFocusedElement: () => null, getUiTree: () => null, isNativeEmergencyStopActive: () => false,
  }
}
const intrusive = native => native.calls.filter(([name]) => ['activateApp', 'activateWindow', 'mouseMove', 'mouseClick', 'keyPress', 'typeText'].includes(name))

test('routes: accessibility in place, pid input on macOS, refusals with what would work', () => {
  assert.deepEqual(modeFromEnv({ COMPUTER_USE_MODE: 'background' }), { mode: 'background', locked: true })
  assert.deepEqual(modeFromEnv({}), { mode: 'foreground', locked: false })
  assert.deepEqual(backgroundRoute('set_value', { window_id: 1 }, 'darwin'), { ok: true, args: { window_id: 1, focus_strategy: 'none' }, route: 'ax_in_place' })
  assert.deepEqual(backgroundRoute('click', { coordinate: [1, 2] }, 'darwin'), { ok: true, args: { coordinate: [1, 2], delivery: 'pid' }, route: 'pid' })
  assert.equal(backgroundRoute('click', { coordinate: [1, 2], delivery: 'hid' }, 'darwin').refusal.error, 'would_take_over')
  assert.equal(backgroundRoute('type', { text: 'x' }, 'win32').refusal.message.includes('set_value'), true)
  assert.equal(backgroundRoute('mouse_drag', {}, 'darwin').refusal.next_call.tool, 'hand_off')
  assert.equal(backgroundRoute('open_application', {}, 'darwin').ok, false)
  assert.equal(backgroundRoute('run_script', { script: 'tell application "Safari" to activate' }, 'darwin').ok, false)
  assert.equal(backgroundRoute('run_script', { script: 'tell application "Finder" to get name of every window' }, 'darwin').ok, true)
  assert.equal(backgroundRoute('write_clipboard', { text: 'x' }, 'darwin').ok, true)
})

test('in background mode a click and typing reach the app behind the person\'s without activating it or moving the pointer', { skip: process.platform !== 'darwin' && 'macOS only' }, async () => {
  const native = fakeNative()
  const directory = mkdtempSync(join(tmpdir(), 'bg-card-'))
  const control = new OperatorControl({ card: { presenter: { kind: 'fake', start() {}, stop() {} }, directory, pollMs: 10 } })
  const client = await connectInProcess(createComputerUseServer({ native, profile: 'full', platform: 'darwin', disableSessionLock: true, skills: false, operatorControl: control }))
  try {
    const set = payload(await client.callTool('set_mode', { mode: 'background' }))
    assert.equal(set.mode, 'background')
    await client.callTool('click', { coordinate: [300, 300], target_window_id: 1 })
    await client.callTool('key', { text: 'cmd+s', target_window_id: 1 })
    await client.callTool('set_value', { window_id: 1, role: 'AXTextField', label: 'Name', value: 'Ada' })
    assert.deepEqual(intrusive(native), [], 'nothing activated, no pointer, no HID input')
    assert.ok(native.calls.some(([name]) => name === 'pidClick'))
    assert.ok(native.calls.some(([name]) => name === 'setValue'))

    const drag = await client.callTool('mouse_drag', { path: [[1, 1], [5, 5]], target_window_id: 1 })
    assert.equal(payload(drag).error, 'would_take_over')
    assert.equal(payload(await client.callTool('activate_app', { bundle_id: APP })).error, 'would_take_over')
    const batch = payload(await client.callTool('run_steps', { target_app: APP, steps: [{ tool: 'key', args: { text: 'a' } }, { tool: 'mouse_move', args: { coordinate: [5, 5] } }] }))
    assert.equal(batch.error, 'would_take_over')
    assert.equal(batch.issues[0].index, 1)
    assert.deepEqual(intrusive(native), [])
    assert.equal(JSON.parse(readFileSync(join(directory, 'state.json'), 'utf8')).mode, 'background')

    assert.equal(payload(await client.callTool('set_mode', { mode: 'foreground' })).mode, 'foreground', 'the agent chose it, so it can leave it')
  } finally { await client.close() }
})

test('an operator\'s background mode cannot be left by the agent', async () => {
  const client = await connectInProcess(createComputerUseServer({ native: fakeNative(), profile: 'full', platform: 'darwin', disableSessionLock: true, skills: false, mode: 'background' }))
  try {
    const locked = payload(await client.callTool('set_mode', { mode: 'foreground' }))
    assert.equal(locked.error, 'mode_locked')
    assert.deepEqual(payload(await client.callTool('set_mode', {})), { mode: 'background', locked: true })
  } finally { await client.close() }
})
