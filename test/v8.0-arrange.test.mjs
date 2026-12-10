// 8.0 (docs/specs/v8/arrange-windows.md): arrange_windows puts a layout in place in one call, reads every frame back,
// keeps named layouts, and undoes the last arrangement.
import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createComputerUseServer } from '../dist/server.js'
import { connectInProcess } from '../dist/client.js'
import { OperatorControl } from '../dist/session/operator-control.js'
import { PLACES, findWindow, judge, pickDisplay, placeFrame, plainTitle, fractionsOf, savedDisplay, displayOf } from '../dist/session/arrange.js'

const payload = result => result.structuredContent ?? JSON.parse(result.content[0].text)
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

// A laptop (built in, main, menu bar 25 and Dock 70) and a larger external display to its right.
const LAPTOP = { displayId: 1, x: 0, y: 0, width: 1512, height: 982, work: { x: 0, y: 25, width: 1512, height: 887 }, main: true, builtIn: true, name: 'Built-in Retina Display' }
const EXTERNAL = { displayId: 7, x: 1512, y: 0, width: 2560, height: 1440, work: { x: 1512, y: 25, width: 2560, height: 1415 }, main: false, builtIn: false, name: 'LG ULTRAWIDE' }

function fakeDesktop({ minWidth = {}, frames = true, displays = [LAPTOP, EXTERNAL] } = {}) {
  const windows = [
    { windowId: 11, pid: 101, bundleId: 'org.blenderfoundation.blender', displayName: 'Blender', title: 'face.blend', bounds: { x: 100, y: 100, width: 900, height: 600 } },
    { windowId: 21, pid: 102, bundleId: 'com.apple.Safari', displayName: 'Safari', title: 'Reference — Edited', bounds: { x: 200, y: 150, width: 800, height: 500 } },
    { windowId: 22, pid: 102, bundleId: 'com.apple.Safari', displayName: 'Safari', title: 'Docs', bounds: { x: 250, y: 180, width: 800, height: 500 } },
    { windowId: 31, pid: 103, bundleId: 'com.tinyspeck.slackmacgap', displayName: 'Slack', title: 'Slack', bounds: { x: 1600, y: 100, width: 1000, height: 700 } },
  ].map(window => ({ ...window, isOnScreen: true, isFocused: false, displayId: 1, layer: 0 }))
  const calls = []
  const native = {
    calls, windows,
    getDisplaySize: () => ({ width: 1512, height: 982, pixelWidth: 3024, pixelHeight: 1964, scaleFactor: 2, displayId: 1 }),
    listDisplays: () => displays.map(display => ({ displayId: display.displayId, x: display.x, y: display.y, width: display.width, height: display.height, scaleFactor: 2 })),
    listWindows: () => windows.map(window => ({ ...window, bounds: { ...window.bounds } })),
    getWindow: id => windows.find(window => window.windowId === id) ?? null,
    getFrontmostApp: () => ({ bundleId: 'com.apple.Terminal', displayName: 'Terminal', pid: 1 }),
    listRunningApps: () => [],
    cursorPosition: () => ({ x: 2000, y: 500 }),
    getUserIdleTimeMs: () => 60_000,
    isNativeEmergencyStopActive: () => false,
    activateWindow: id => { calls.push(['activateWindow', id]); return { activated: true } },
  }
  if (frames) {
    native.displayWorkAreas = () => displays
    native.setWindowFrame = (id, request) => {
      calls.push(['setWindowFrame', id, request])
      const window = windows.find(candidate => candidate.windowId === id)
      if (!window) return { windowId: id, ok: false, frame: null, state: null, reason: 'window_not_found' }
      // An empty request reads the window back and changes nothing, as every platform does.
      if (!Object.keys(request).length) return { windowId: id, ok: true, frame: { ...window.bounds }, state: window.state ?? 'normal' }
      if (request.state === 'minimized' || request.state === 'fullscreen' || request.state === 'maximized') {
        if (request.x !== undefined) window.bounds = { x: request.x, y: request.y, width: request.width, height: request.height }
        window.state = request.state
        return { windowId: id, ok: true, frame: window.bounds, state: request.state }
      }
      window.state = 'normal'
      const floor = minWidth[window.bundleId] ?? 0
      window.bounds = {
        x: request.x ?? window.bounds.x, y: request.y ?? window.bounds.y,
        width: Math.max(floor, request.width ?? window.bounds.width), height: request.height ?? window.bounds.height,
      }
      return { windowId: id, ok: true, frame: { ...window.bounds }, state: 'normal' }
    }
  }
  return native
}
/** The calls that change a window (an empty request only reads it back). */
const frameCalls = native => native.calls.filter(([name, , request]) => name === 'setWindowFrame' && Object.keys(request).length)
async function server(native, extra = {}) {
  const layoutDir = mkdtempSync(join(tmpdir(), 'layouts-'))
  const client = await connectInProcess(createComputerUseServer({ native, profile: 'full', disableSessionLock: true, layoutDir, platform: 'darwin', ...extra }))
  return { client, layoutDir }
}

test('places are fractions of the work area; a gap leaves the same margin between neighbours as at the edges', () => {
  const work = { x: 0, y: 25, width: 1512, height: 887 }
  assert.deepEqual(placeFrame('fill', work), { x: 0, y: 25, width: 1512, height: 887 })
  assert.deepEqual(placeFrame('left-half', work), { x: 0, y: 25, width: 756, height: 887 })
  assert.deepEqual(placeFrame('right-half', work), { x: 756, y: 25, width: 756, height: 887 })
  assert.deepEqual(placeFrame([0.25, 0, 0.5, 1], work), { x: 378, y: 25, width: 756, height: 887 })
  const left = placeFrame('left-half', work, 10), right = placeFrame('right-half', work, 10)
  assert.equal(left.x, 10, 'the outer edge gets the whole gap')
  assert.equal(right.x - (left.x + left.width), 10, 'neighbours end a gap apart')
  assert.equal(work.x + work.width - (right.x + right.width), 10)
  assert.match(placeFrame('sideways', work).error, /Unknown place/)
  assert.match(placeFrame([0.6, 0, 0.6, 1], work).error, /at most 1/)
  assert.ok(Object.keys(PLACES).includes('right-two-thirds'))
})

test('displays by name: main, largest, smallest, built-in, external, pointer, current, an id or an index', () => {
  const displays = [LAPTOP, EXTERNAL]
  assert.equal(pickDisplay('main', displays, {}).displayId, 1)
  assert.equal(pickDisplay('largest', displays, {}).displayId, 7)
  assert.equal(pickDisplay('smallest', displays, {}).displayId, 1)
  assert.equal(pickDisplay('built-in', displays, {}).displayId, 1)
  assert.equal(pickDisplay('external', displays, {}).displayId, 7)
  assert.equal(pickDisplay('pointer', displays, { pointer: { x: 2000, y: 400 } }).displayId, 7)
  assert.equal(pickDisplay(undefined, displays, { window: { x: 1600, y: 100, width: 500, height: 400 } }).displayId, 7, 'current: where the window is')
  assert.equal(pickDisplay(7, displays, {}).displayId, 7, 'a display id')
  assert.equal(pickDisplay(0, displays, {}).displayId, 1, 'an index')
  assert.match(pickDisplay(9, displays, {}).error, /No display 9/)
  assert.match(pickDisplay('external', [LAPTOP], {}).error, /No external display/)
  assert.equal(displayOf({ x: 1400, y: 100, width: 400, height: 300 }, displays).displayId, 7, 'the display holding its centre')
})

test('windows by app, title (edit marks ignored) and nth; reads within 2 points are verified, beyond that clamped', () => {
  const windows = fakeDesktop().windows
  assert.equal(findWindow({ app: 'com.apple.safari' }, windows).windowId, 21, 'the app is matched without case')
  assert.equal(findWindow({ app: 'com.apple.Safari', nth: 1 }, windows).windowId, 22)
  assert.equal(findWindow({ app: 'com.apple.Safari', title: 'reference' }, windows).windowId, 21)
  assert.equal(findWindow({ window_id: 31 }, windows).bundleId, 'com.tinyspeck.slackmacgap')
  assert.equal(findWindow({ app: 'com.apple.Notes' }, windows), undefined)
  assert.equal(plainTitle('Notes — Edited'), 'Notes')
  assert.deepEqual(judge({ x: 0, y: 25, width: 756, height: 887 }, { x: 1, y: 26, width: 755, height: 887 }), { result: 'verified' })
  const clamped = judge({ x: 0, y: 25, width: 300, height: 887 }, { x: 0, y: 25, width: 500, height: 887 })
  assert.equal(clamped.result, 'clamped')
  assert.match(clamped.detail, /size limits: width 500 \(asked 300\)/)
  assert.deepEqual(fractionsOf({ x: 756, y: 25, width: 756, height: 887 }, LAPTOP.work), [0.5, 0, 0.5, 1])
  assert.equal(savedDisplay({ ...EXTERNAL, displayId: 99 }, [LAPTOP, EXTERNAL]).displayId, 7, 'a display that changed id is found by name')
  assert.equal(savedDisplay({ ...EXTERNAL, displayId: 99, name: 'Gone' }, [LAPTOP]).displayId, 1, 'a display that is gone falls back to the main one')
})

test('a layout in one call: each window placed on its display, read back, and reported; a missing app is not_found', async () => {
  const native = fakeDesktop({ minWidth: { 'com.tinyspeck.slackmacgap': 600 } })
  const { client } = await server(native)
  try {
    const reply = payload(await client.callTool('arrange_windows', { layout: [
      { app: 'org.blenderfoundation.blender', display: 'largest', place: 'fill' },
      { app: 'com.apple.Safari', title: 'Reference', display: 'main', place: 'right-half' },
      { app: 'com.tinyspeck.slackmacgap', display: 'main', place: 'left-third' },
      { app: 'com.apple.Notes', place: 'fill' },
    ] }))
    assert.equal(reply.of, 4)
    assert.equal(reply.arranged, 3)
    const [blender, safari, slack, notes] = reply.windows
    assert.deepEqual([blender.result, blender.frame], ['verified', { x: 1512, y: 25, width: 2560, height: 1415 }])
    assert.equal(blender.display, 'LG ULTRAWIDE')
    assert.deepEqual([safari.result, safari.window_id, safari.frame], ['verified', 21, { x: 756, y: 25, width: 756, height: 887 }])
    assert.equal(slack.result, 'clamped', 'Slack kept its minimum width')
    assert.match(slack.detail, /width 600 \(asked 504\)/)
    assert.equal(notes.result, 'not_found')
    assert.match(notes.detail, /launch_missing/)
    assert.equal(reply.effect, 'changed')
    assert.match(reply.undo, /undo: true/)
    assert.equal(frameCalls(native).length, 3)
  } finally { await client.close() }
})

test('states pass through; on macOS maximised is the work area; focus brings one window to the front last', async () => {
  const native = fakeDesktop()
  const { client } = await server(native)
  try {
    const reply = payload(await client.callTool('arrange_windows', { layout: [
      { app: 'com.tinyspeck.slackmacgap', state: 'minimized' },
      { app: 'com.apple.Safari', nth: 1, state: 'fullscreen' },
      { app: 'org.blenderfoundation.blender', display: 'main', state: 'maximized', focus: true },
    ] }))
    assert.deepEqual(reply.windows.map(window => window.result), ['verified', 'verified', 'verified'])
    const requests = frameCalls(native).map(([, id, request]) => [id, request])
    assert.deepEqual(requests[0], [31, { state: 'minimized' }])
    assert.deepEqual(requests[1], [22, { state: 'fullscreen' }])
    assert.deepEqual(requests[2], [11, { state: 'normal', x: 0, y: 25, width: 1512, height: 887 }], 'macOS: the work area, not a zoom')
    assert.deepEqual(native.calls.at(-1), ['activateWindow', 11])
  } finally { await client.close() }

  const windows = fakeDesktop()
  const { client: onWindows } = await server(windows, { platform: 'win32' })
  try {
    await onWindows.callTool('arrange_windows', { layout: [{ app: 'org.blenderfoundation.blender', state: 'maximized' }] })
    assert.deepEqual(frameCalls(windows)[0][2], { state: 'maximized' }, 'Windows and Linux maximise natively')
  } finally { await onWindows.close() }
})

test('save, move, apply: windows go back to the same place on the same display; list and delete', async () => {
  const native = fakeDesktop()
  const { client, layoutDir } = await server(native)
  try {
    const saved = payload(await client.callTool('arrange_windows', { save: 'desk', apps: ['org.blenderfoundation.blender', 'com.tinyspeck.slackmacgap'] }))
    assert.equal(saved.saved, 'desk')
    assert.equal(saved.windows.length, 2)
    if (process.platform !== 'win32') assert.equal(statSync(saved.path).mode & 0o777, 0o600, 'owner-only')
    const file = JSON.parse(readFileSync(saved.path, 'utf8'))
    assert.deepEqual(file.windows.find(window => window.app === 'com.tinyspeck.slackmacgap').display, 1, 'Slack was on the external display')

    native.windows[0].bounds = { x: 5, y: 30, width: 300, height: 200 }
    native.windows[3].bounds = { x: 10, y: 40, width: 400, height: 300 }
    const applied = payload(await client.callTool('arrange_windows', { apply: 'desk' }))
    assert.equal(applied.layout, 'desk')
    assert.deepEqual(applied.windows.map(window => window.result), ['verified', 'verified'])
    assert.deepEqual(native.windows[0].bounds, { x: 100, y: 100, width: 900, height: 600 })
    assert.deepEqual(native.windows[3].bounds, { x: 1600, y: 100, width: 1000, height: 700 })

    const listed = payload(await client.callTool('arrange_windows', { list: true }))
    assert.deepEqual(listed.layouts.map(layout => layout.name), ['desk'])
    assert.equal(listed.displays.length, 2)
    assert.equal(listed.directory, layoutDir)
    assert.equal(payload(await client.callTool('arrange_windows', { delete: 'desk' })).deleted, true)
    assert.match(payload(await client.callTool('arrange_windows', { apply: 'desk' })).message, /No layout "desk"/)
    assert.equal(payload(await client.callTool('arrange_windows', { save: '../escape' })).error, 'invalid_arguments')
  } finally { await client.close() }
})

test('a layout saved with a display that is gone lands on the main display', async () => {
  const native = fakeDesktop({ displays: [LAPTOP] })
  const { client, layoutDir } = await server(native)
  try {
    writeFileSync(join(layoutDir, 'two.json'), JSON.stringify({ name: 'two', saved_at: '2026-12-09T00:00:00Z', platform: 'darwin', displays: [LAPTOP, EXTERNAL],
      windows: [{ app: 'com.tinyspeck.slackmacgap', title: 'Slack', display: 1, place: [0, 0, 0.5, 1], frame: [1512, 25, 1280, 1415], state: 'normal' }] }))
    const reply = payload(await client.callTool('arrange_windows', { apply: 'two' }))
    assert.deepEqual(reply.windows[0].frame, { x: 0, y: 25, width: 756, height: 887 }, 'the left half of the laptop')
  } finally { await client.close() }
})

test('undo puts back the windows the last arrangement moved', async () => {
  const native = fakeDesktop()
  const { client } = await server(native)
  try {
    assert.equal(payload(await client.callTool('arrange_windows', { undo: true })).error, 'invalid_arguments', 'nothing to undo yet')
    await client.callTool('arrange_windows', { layout: [{ app: 'com.apple.Safari', place: 'fill' }, { app: 'org.blenderfoundation.blender', place: 'left-half' }] })
    assert.deepEqual(native.windows[1].bounds, { x: 0, y: 25, width: 1512, height: 887 })
    const undone = payload(await client.callTool('arrange_windows', { undo: true }))
    assert.equal(undone.arranged, 2)
    assert.deepEqual(native.windows[1].bounds, { x: 200, y: 150, width: 800, height: 500 })
    assert.deepEqual(native.windows[0].bounds, { x: 100, y: 100, width: 900, height: 600 })
    assert.equal(payload(await client.callTool('arrange_windows', { undo: true })).error, 'invalid_arguments', 'one level of undo')
  } finally { await client.close() }
})

test('the policy holds for every window: a blocked app is refused, the rest move', async () => {
  const saved = process.env.COMPUTER_USE_BLOCKED_APPS
  process.env.COMPUTER_USE_BLOCKED_APPS = 'com.tinyspeck.slackmacgap'
  const native = fakeDesktop()
  const { client } = await server(native)
  try {
    const reply = payload(await client.callTool('arrange_windows', { layout: [{ app: 'com.tinyspeck.slackmacgap', place: 'fill' }, { app: 'com.apple.Safari', place: 'fill' }] }))
    assert.equal(reply.windows[0].result, 'refused')
    assert.match(reply.windows[0].detail, /blocked/)
    assert.equal(reply.windows[1].result, 'verified')
    assert.deepEqual(frameCalls(native).map(([, id]) => id), [21], 'the blocked window was never touched')
  } finally {
    await client.close()
    if (saved === undefined) delete process.env.COMPUTER_USE_BLOCKED_APPS
    else process.env.COMPUTER_USE_BLOCKED_APPS = saved
  }
})

test('background mode refuses arranging (would_take_over) but lists, saves and deletes layouts', async () => {
  const native = fakeDesktop()
  const { client } = await server(native)
  try {
    await client.callTool('set_mode', { mode: 'background' })
    const refused = payload(await client.callTool('arrange_windows', { layout: [{ app: 'com.apple.Safari', place: 'fill' }] }))
    assert.equal(refused.error, 'would_take_over')
    assert.match(refused.message, /Arranging windows changes the person's screen/)
    assert.equal(frameCalls(native).length, 0)
    assert.ok(Array.isArray(payload(await client.callTool('arrange_windows', { list: true })).layouts))
    assert.equal(payload(await client.callTool('arrange_windows', { save: 'quiet' })).saved, 'quiet')
  } finally { await client.close() }
})

test('confirm: true shows the plan on the card; Cancel moves nothing, Apply moves the windows', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'arrange-card-'))
  const control = new OperatorControl({ card: { presenter: { kind: 'fake', start() {}, stop() {} }, directory, pollMs: 10 } })
  const native = fakeDesktop()
  const { client } = await server(native, { operatorControl: control })
  const answerWith = async action => {
    for (let i = 0; i < 200; i++) {
      let question
      try { question = JSON.parse(readFileSync(join(directory, 'state.json'), 'utf8')).question } catch { question = null }
      if (question) { writeFileSync(join(directory, 'answer.json'), JSON.stringify({ id: question.id, action })); return question }
      await sleep(10)
    }
    throw new Error('no question')
  }
  try {
    const layout = [{ app: 'com.apple.Safari', place: 'left-half' }, { app: 'org.blenderfoundation.blender', display: 'largest', place: 'fill' }]
    const [declined, question] = await Promise.all([client.callTool('arrange_windows', { layout, confirm: true }), answerWith('cancel')])
    assert.equal(question.title, 'Arrange 2 windows?')
    assert.deepEqual(question.actions.map(action => action.label), ['Apply', 'Cancel'])
    assert.deepEqual(question.rows.map(row => row.label), ['Safari', 'Blender'])
    assert.match(question.rows[1].value, /LG ULTRAWIDE, fill/)
    assert.equal(payload(declined).error, 'confirmation_declined')
    assert.equal(frameCalls(native).length, 0, 'nothing moved')
    const [applied] = await Promise.all([client.callTool('arrange_windows', { layout, confirm: true }), answerWith('apply')])
    assert.equal(payload(applied).arranged, 2)
  } finally { await client.close(); control.close() }
})

test('an addon without window frames says so per window instead of pretending', async () => {
  const native = fakeDesktop({ frames: false })
  const { client } = await server(native)
  try {
    const reply = payload(await client.callTool('arrange_windows', { layout: [{ app: 'com.apple.Safari', place: 'fill' }] }))
    assert.equal(reply.windows[0].result, 'unsupported')
    assert.match(reply.windows[0].detail, /npm run build:native/)
    assert.equal(reply.effect, 'no_visible_change')
  } finally { await client.close() }
})

test('get_tool_guide sends arranging tasks to arrange_windows and file tasks still to the file route', async () => {
  const { lookupToolGuide } = await import('../dist/session/tool-guide.js')
  for (const task of [
    'arrange Blender and Safari side by side', 'put Slack on the external display', 'move Safari to the other monitor',
    'tile my windows', 'restore my window layout', 'snap the two apps into a split screen', 'save my layout',
  ]) {
    assert.deepEqual(lookupToolGuide(task).toolSequence, ['list_windows', 'arrange_windows'], task)
  }
  for (const task of ['move the report file to the desktop', 'copy the folder to Documents']) {
    assert.ok(!lookupToolGuide(task).toolSequence.includes('arrange_windows'), task)
  }
})

test('a window the layout minimised is found again (macOS lists off-screen windows) and is not saved', async () => {
  const native = fakeDesktop()
  const minimised = new Set()
  const setFrame = native.setWindowFrame
  native.setWindowFrame = (id, request) => {
    if (request.state === 'minimized') minimised.add(id)
    else if (request.state) minimised.delete(id)
    return setFrame(id, request)
  }
  // The on-screen list leaves a minimised window out; the full list has it after the on-screen ones.
  const plain = native.listWindows
  native.listWindows = () => plain().filter(window => !minimised.has(window.windowId))
  native.listWindowsAll = () => [...native.listWindows(), ...plain().filter(window => minimised.has(window.windowId))]
  const { client } = await server(native)
  try {
    await client.callTool('arrange_windows', { layout: [{ app: 'com.tinyspeck.slackmacgap', state: 'minimized' }] })
    assert.ok(minimised.has(31))
    const saved = payload(await client.callTool('arrange_windows', { save: 'visible' }))
    assert.ok(!saved.windows.some(window => window.startsWith('com.tinyspeck.slackmacgap')), 'a minimised window is not saved as if it were on screen')
    const restored = payload(await client.callTool('arrange_windows', { layout: [{ app: 'com.tinyspeck.slackmacgap', display: 'main', place: 'left-half' }] }))
    assert.equal(restored.windows[0].result, 'verified')
    assert.ok(!minimised.has(31), 'brought back')
  } finally { await client.close() }
})

test('maximised or full screen on a named display: the window moves there first; with no display it stays put', async () => {
  const native = fakeDesktop()
  const { client } = await server(native, { platform: 'win32' })
  try {
    await client.callTool('arrange_windows', { layout: [
      { app: 'org.blenderfoundation.blender', display: 'largest', state: 'maximized' },
      { app: 'com.tinyspeck.slackmacgap', state: 'fullscreen' },
    ] })
    const [blender, slack] = frameCalls(native).map(([, id, request]) => [id, request])
    // Blender sat at (100, 100) 900x600 on the laptop's work area; the same place on the external one, then maximised.
    assert.equal(blender[0], 11)
    assert.equal(blender[1].state, 'maximized')
    assert.ok(blender[1].x >= 1512, `moved onto the external display first: ${JSON.stringify(blender[1])}`)
    assert.deepEqual(slack, [31, { state: 'fullscreen' }])
  } finally { await client.close() }
})

test('a state the platform gives instead of the one asked is reported as substituted, with its reason', async () => {
  const native = fakeDesktop()
  const setFrame = native.setWindowFrame
  native.setWindowFrame = (id, request) => request.state === 'fullscreen'
    ? { ...setFrame(id, { ...request, state: 'maximized' }), detail: 'Windows has no full screen another program can ask an app for: the window is maximised to the work area instead' }
    : setFrame(id, request)
  const { client } = await server(native, { platform: 'win32' })
  try {
    const reply = payload(await client.callTool('arrange_windows', { layout: [{ app: 'com.apple.Safari', state: 'fullscreen' }] }))
    assert.equal(reply.windows[0].result, 'substituted')
    assert.equal(reply.windows[0].state_now, 'maximized')
    assert.match(reply.windows[0].detail, /maximised to the work area/)
    assert.equal(reply.arranged, 1)
  } finally { await client.close() }
})

test('undo reads the frames before from the platform and puts back a minimised window as minimised', async () => {
  const native = fakeDesktop()
  native.windows[3].state = 'minimized'
  // The platform's own reading differs from the listed bounds (Linux lists decorations twice): undo uses the reading.
  const setFrame = native.setWindowFrame
  native.setWindowFrame = (id, request) => {
    const reply = setFrame(id, request)
    return !Object.keys(request).length && id === 21 ? { ...reply, frame: { x: 190, y: 140, width: 820, height: 520 } } : reply
  }
  const { client } = await server(native)
  try {
    await client.callTool('arrange_windows', { layout: [{ app: 'com.apple.Safari', place: 'fill' }, { app: 'com.tinyspeck.slackmacgap', place: 'left-half' }] })
    await client.callTool('arrange_windows', { undo: true })
    const undo = frameCalls(native).slice(-2).map(([, id, request]) => [id, request])
    assert.deepEqual(undo[0], [21, { state: 'normal', x: 190, y: 140, width: 820, height: 520 }])
    assert.deepEqual(undo[1], [31, { state: 'minimized' }])
  } finally { await client.close() }
})
