// 8.0 (roadmap A1, A2, D1): observe returns a window's controls with refs; click, set_value and drag_and_drop take a
// ref, found again at use and refused as stale_ref when it no longer matches; since returns only what changed; and
// drag_and_drop makes a drag as a person does.
import assert from 'node:assert/strict'
import test from 'node:test'
import { createComputerUseServer } from '../dist/server.js'
import { connectInProcess } from '../dist/client.js'
import { changesBetween, controlsOf, nearestAgain, visiblePart } from '../dist/session/observe.js'

const payload = result => result.structuredContent ?? JSON.parse(result.content.find(c => c.type === 'text').text)
const APP = 'com.apple.TextEdit'
const el = (role, label, x, y, w = 80, h = 24, extra = {}) => ({ role, label, value: null, sensitive: false, sensitivitySignals: [], bounds: { x, y, width: w, height: h }, actions: [], ...extra })

function fakeNative() {
  const calls = []
  const win = { windowId: 1, pid: 100, bundleId: APP, title: 'Untitled', bounds: { x: 100, y: 100, width: 800, height: 600 }, isOnScreen: true, isFocused: true, layer: 0 }
  const state = {
    tree: { ...el('AXWindow', 'Untitled', 100, 100, 800, 600), children: [
      el('AXButton', 'Save', 150, 130),
      el('AXTextField', 'Name', 300, 130, 200, 24, { value: 'draft' }),
      el('AXSecureTextField', 'Password', 300, 170, 200, 24, { sensitive: true }),
      el('AXStaticText', 'Just text', 150, 220),
      { ...el('AXGroup', null, 100, 300, 400, 200), children: [el('AXCheckBox', 'Bold', 120, 320)] },
    ] },
  }
  const all = () => { const out = []; const walk = n => { out.push(n); (n.children ?? []).forEach(walk) }; walk(state.tree); return out }
  return {
    calls, state, win,
    getDisplaySize: () => ({ width: 2560, height: 1440, pixelWidth: 5120, pixelHeight: 2880, scaleFactor: 2 }),
    listDisplays: () => [{ x: 0, y: 0, width: 2560, height: 1440, scaleFactor: 2 }],
    getWindow: id => (id === 1 ? win : null), listWindows: () => [win],
    getFrontmostApp: () => ({ bundleId: APP, displayName: 'TextEdit', pid: 100 }),
    listRunningApps: () => [{ bundleId: APP, displayName: 'TextEdit', pid: 100, isHidden: false }],
    getUiTree: () => state.tree,
    findElement: (_id, role, label) => all().filter(node => (!role || node.role === role) && (!label || node.label === label)),
    setElementValue: (...a) => { calls.push(['setValue', a]); return { set: true } },
    activateApp: () => ({ activated: true }), activateWindow: () => ({ activated: true }),
    mouseMove: (...a) => calls.push(['move', a]), mouseClick: (...a) => calls.push(['click', a]),
    mouseButton: (...a) => calls.push(['button', a]), mouseDrag: (...a) => calls.push(['drag', a]),
    keyPress: () => {}, typeText: (...a) => calls.push(['type', a]),
    takeScreenshot: () => ({ base64: 'AAAA', width: 400, height: 300, mimeType: 'image/jpeg', hash: 'h', unchanged: false }),
    cursorPosition: () => ({ x: 1, y: 1 }), getUserIdleTimeMs: () => 60_000,
    getFocusedElement: () => null, isNativeEmergencyStopActive: () => false,
  }
}
const connect = native => connectInProcess(createComputerUseServer({ native, profile: 'full', platform: 'linux', disableSessionLock: true, skills: false }))

test('controls: only what can be acted on, with no protected value; changes by role and label, then place', () => {
  const native = fakeNative()
  const controls = controlsOf(native.state.tree)
  assert.deepEqual(controls.map(c => c.label), ['Save', 'Name', 'Password', 'Bold'], 'static text and groups are left out')
  assert.equal(controls.find(c => c.label === 'Password').value, null)
  const before = controls.map((c, i) => ({ ref: `e${i + 1}`, kind: 'element', ...c }))
  const after = [{ ...before[0], bounds: { ...before[0].bounds, x: 400 } }, before[1], { ref: 'e9', kind: 'element', role: 'AXButton', label: 'Cancel', bounds: before[0].bounds }]
  const changes = changesBetween(before, after)
  assert.deepEqual(changes.added.map(i => i.label), ['Cancel'])
  assert.deepEqual(changes.changed.map(i => i.label), ['Save'])
  assert.deepEqual(changes.removed, ['e3', 'e4'])
  assert.equal(nearestAgain({ bounds: { x: 0, y: 0, width: 10, height: 10 } }, [el('AXButton', 'x', 1000, 1000)]), undefined, 'too far is stale')
})

test('observe lists controls with refs; click and set_value take a ref; a moved control is found again; a gone one is stale', async () => {
  const native = fakeNative()
  const client = await connect(native)
  try {
    const seen = payload(await client.callTool('observe', { target_window_id: 1 }))
    assert.equal(seen.route, 'outline')
    assert.deepEqual(seen.items.map(i => [i.ref, i.label]), [['e1', 'Save'], ['e2', 'Name'], ['e3', 'Password'], ['e4', 'Bold']])
    assert.deepEqual(seen.items[0].box, { x: 50, y: 30, w: 80, h: 24 }, 'boxes in window points')
    assert.ok(seen.tokens_estimate > 0)

    // the Save button moved 40 points: the ref still finds it, at its new place
    native.state.tree.children[0] = el('AXButton', 'Save', 190, 130)
    await client.callTool('click', { ref: 'e1' })
    assert.deepEqual(native.calls.find(c => c[0] === 'click')[1].slice(0, 2), [230, 142])

    await client.callTool('set_value', { ref: 'e2', value: 'Final' })
    assert.deepEqual(native.calls.find(c => c[0] === 'setValue')[1].slice(0, 4), [1, 'AXTextField', 'Name', 'Final'])

    // since: only what changed
    native.state.tree.children.push(el('AXButton', 'Cancel', 150, 160))
    const delta = payload(await client.callTool('observe', { target_window_id: 1, since: seen.observation }))
    assert.deepEqual(delta.changes.added.map(i => i.label), ['Cancel'])
    assert.deepEqual(delta.changes.changed.map(i => i.ref), ['e1'], 'Save moved')
    assert.equal(delta.items, undefined)

    // a control that is gone: stale_ref, nothing clicked
    native.state.tree.children = native.state.tree.children.filter(c => c.label !== 'Bold' && c.role !== 'AXGroup')
    const clicks = native.calls.filter(c => c[0] === 'click').length
    const stale = await client.callTool('click', { ref: 'e4' })
    assert.equal(payload(stale).error, 'stale_ref')
    assert.equal(native.calls.filter(c => c[0] === 'click').length, clicks)
    assert.deepEqual(payload(stale).next_call.tool, 'observe')
    assert.equal(payload(await client.callTool('click', { ref: 'e999' })).error, 'stale_ref')
  } finally { await client.close() }
})

test('observe falls back to an image when there are no controls and no OCR', async () => {
  const native = fakeNative()
  native.state.tree = { ...el('AXWindow', 'Blender', 100, 100, 800, 600), children: [el('AXGroup', null, 100, 100, 800, 600)] }
  const client = await connect(native)
  try {
    const result = await client.callTool('observe', { target_window_id: 1 })
    assert.equal(JSON.parse(result.content[0].text).route, 'image')
    assert.ok(result.content.some(c => c.type === 'image'))
  } finally { await client.close() }
})

test('drag_and_drop: press, hold, past the threshold, travel, hover, release; a ref end; pid delivery refused by name', async () => {
  const native = fakeNative()
  const client = await connect(native)
  try {
    payload(await client.callTool('observe', { target_window_id: 1 }))
    const result = await client.callTool('drag_and_drop', { from: { ref: 'e1' }, to: [600, 400], target_window_id: 1, hold_ms: 0, hover_ms: 100 })
    assert.equal(result.isError, undefined, JSON.stringify(payload(result)))
    const buttons = native.calls.filter(c => c[0] === 'button').map(c => c[1])
    assert.deepEqual(buttons, [['press', 190, 142], ['release', 600, 400]])
    const drags = native.calls.filter(c => c[0] === 'drag').map(c => c[1])
    assert.ok(drags.length >= 12, `moved in steps (${drags.length})`)
    assert.ok(Math.hypot(drags[0][0] - 190, drags[0][1] - 142) <= 3, 'the first move is a small step past the threshold')
    assert.deepEqual(drags.at(-1), [600, 400])
    const pid = await client.callTool('drag_and_drop', { from: [200, 200], to: [600, 400], target_window_id: 1, delivery: 'pid' })
    assert.equal(payload(pid).error, 'drag_and_drop_session')
    const bad = await client.callTool('drag_and_drop', { from: { label: 'Nope' }, to: [600, 400], target_window_id: 1 })
    assert.equal(payload(bad).error, 'element_not_found')
  } finally { await client.close() }
})

test('a ref to a control larger than its window is clicked on the part that can be seen; a scrolled-out one is stale', async () => {
  // seen live: TextEdit's text area in a 400-line document reached thousands of points above the window
  assert.deepEqual(visiblePart({ x: 100, y: -3000, width: 800, height: 5000 }, { x: 100, y: 100, width: 800, height: 600 }), { x: 100, y: 100, width: 800, height: 600 })
  assert.equal(visiblePart({ x: 100, y: 900, width: 80, height: 20 }, { x: 100, y: 100, width: 800, height: 600 }), undefined)
  const native = fakeNative()
  native.state.tree.children.push(el('AXTextArea', 'Body', 100, -3000, 800, 5000))
  native.state.tree.children.push(el('AXButton', 'Far below', 150, 2000))
  const client = await connect(native)
  try {
    const seen = payload(await client.callTool('observe', { target_window_id: 1 }))
    const body = seen.items.find(item => item.label === 'Body')
    assert.deepEqual(body.box, { x: 0, y: 0, w: 800, h: 600 }, 'the box is the visible part')
    assert.equal(seen.items.some(item => item.label === 'Far below'), false, 'a control out of the window is not listed')
    await client.callTool('click', { ref: body.ref })
    assert.deepEqual(native.calls.find(c => c[0] === 'click')[1].slice(0, 2), [500, 400], 'the middle of what can be seen')
  } finally { await client.close() }
})

test('a call the person takes over mid-way says taken_over, not the error of the step it cut short (found live)', { skip: process.platform !== 'darwin' && 'macOS only' }, async () => {
  const { OperatorControl } = await import('../dist/session/operator-control.js')
  const { HelperFailure } = await import('../dist/session/macos-helper.js')
  const native = fakeNative()
  const control = new OperatorControl({})
  let reading
  const macosHelper = {
    ensure: async () => ({ ok: true, path: '/fake' }), supportsCapture: () => true,
    capture: async () => { throw new HelperFailure('usage', 'no capture here') },
    ocr: (_options, signal) => new Promise((resolve, reject) => {
      reading = true
      signal?.addEventListener('abort', () => reject(new HelperFailure('aborted', 'helper call aborted')), { once: true })
    }),
  }
  const { createSession } = await import('../dist/session.js')
  const session = createSession({ native, profile: 'full', disableSessionLock: true, operatorControl: control, macosHelper })
  const client = { close: async () => session.close() }
  try {
    let settled
    const call = session.dispatch('drag_and_drop', { from: { text: 'Report' }, to: [600, 400], target_window_id: 1 }).then(result => { settled = result; return result })
    for (let waited = 0; !reading && !settled && waited < 3000; waited += 5) await new Promise(resolve => setTimeout(resolve, 5))
    assert.ok(reading, `the OCR read started (${JSON.stringify(settled && payload(settled))})`)
    control.pause('takeover')
    const result = await call
    assert.equal(payload(result).error, 'taken_over', JSON.stringify(payload(result)))
  } finally { await client.close() }
})
