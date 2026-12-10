// 8.0, from the Blender sculpting runs (docs/reviews/2026-11-22-blender-sculpting-plan.md): calls that wait for the
// person keep the request alive; labels cut short or contained in longer ones are matched as a person would; brush
// work gets its own guidance; and the stroke and measuring tools.
import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createComputerUseServer } from '../dist/server.js'
import { connectInProcess } from '../dist/client.js'
import { OperatorControl } from '../dist/session/operator-control.js'
import { findText, preferWhole, cutShort } from '../dist/session/agent-desktop-handlers.js'
import { buildInstructions } from '../dist/instructions.js'

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
const payload = result => result.structuredContent ?? JSON.parse(result.content.find(c => c.type === 'text').text)
const APP = 'com.example.app'
export function fakeNative(extra = {}) {
  const calls = []
  const win = { windowId: 1, pid: 100, bundleId: APP, title: 'Doc', bounds: { x: 100, y: 100, width: 800, height: 600 }, isOnScreen: true, isFocused: true, layer: 0 }
  return {
    calls,
    getDisplaySize: () => ({ width: 2560, height: 1440, pixelWidth: 5120, pixelHeight: 2880, scaleFactor: 2 }),
    listDisplays: () => [{ x: 0, y: 0, width: 2560, height: 1440, scaleFactor: 2 }],
    getWindow: id => (id === 1 ? win : null),
    listWindows: () => [win],
    getFrontmostApp: () => ({ bundleId: APP, displayName: 'App', pid: 100 }),
    listRunningApps: () => [{ bundleId: APP, displayName: 'App', pid: 100, isHidden: false }],
    takeScreenshot: () => ({ base64: 'AAAA', width: 400, height: 300, mimeType: 'image/jpeg', hash: 'h', unchanged: false }),
    activateApp: () => ({ activated: true }), activateWindow: () => ({ activated: true }),
    mouseMove: (...a) => calls.push(['mouseMove', a]), mouseClick: (...a) => calls.push(['mouseClick', a]),
    mouseDrag: (...a) => calls.push(['mouseDrag', a]), mouseDragPath: (...a) => calls.push(['mouseDragPath', a]),
    keyPress: (...a) => calls.push(['keyPress', a]), typeText: (...a) => calls.push(['typeText', a]),
    cursorPosition: () => ({ x: 1, y: 1 }), getUserIdleTimeMs: () => 60_000,
    getFocusedElement: () => null, findElement: () => [], isNativeEmergencyStopActive: () => false,
    ...extra,
  }
}

test('ask_person reports progress while it waits, so a short client timeout does not lose a slow answer', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'keepalive-test-'))
  const presenter = { kind: 'fake', start() {}, stop() {} }
  const control = new OperatorControl({ card: { presenter, directory, pollMs: 10 } })
  const client = await connectInProcess(createComputerUseServer({ native: fakeNative(), profile: 'desktop', disableSessionLock: true, operatorControl: control, keepAliveMs: 60 }))
  // the person answers after 700 ms; the client would give up after 300 ms without progress
  const answerLater = async () => {
    await sleep(700)
    const question = JSON.parse(readFileSync(join(directory, 'state.json'), 'utf8')).question
    writeFileSync(join(directory, 'answer.json'), JSON.stringify({ id: question.id, action: 'yes' }))
  }
  try {
    let beats = 0
    const pending = answerLater()
    const answered = payload(await client.callTool('ask_person', { question: 'Still there?' }, { timeoutMs: 300, onProgress: () => { beats++ } }))
    await pending
    assert.equal(answered.answered, true)
    assert.equal(answered.action, 'yes')
    assert.ok(beats >= 5, `progress arrived while waiting (${beats})`)
    assert.ok(answered.waitedMs >= 600)
    // and the same wait without progress is what a default client sees: it gives up
    await assert.rejects(client.callTool('ask_person', { question: 'And now?' }, { timeoutMs: 200 }), /timed out|timeout/i)
  } finally { await client.close(); control.close() }
})

test('a label cut short on screen is the name it starts; the whole word beats a longer label that contains it', () => {
  const line = (text, y) => ({ text, confidence: 1, box: { x: 10, y, w: 80, h: 12 } })
  const lines = [line('Clay', 10), line('Clay St...', 30), line('Clay Thumb', 50), line('Crease Polish', 70), line('Crease', 90), line('Crease Sh…', 110)]
  assert.equal(cutShort('Clay St...'), true)
  assert.equal(cutShort('Crease Sh…'), true)
  assert.equal(cutShort('Clay Strips'), false)
  assert.deepEqual(findText(lines, 'Clay Strips', 'exact').map(m => m.line.text), ['Clay St...'])
  assert.deepEqual(findText(lines, 'Crease Sharp', 'exact').map(m => m.line.text), ['Crease Sh…'])
  assert.deepEqual(findText(lines, 'Clay', 'exact').map(m => m.line.text), ['Clay'], 'a short stem does not swallow other names')
  const contains = findText(lines, 'Crease', 'contains')
  assert.deepEqual(contains.map(m => m.line.text), ['Crease Polish', 'Crease', 'Crease Sh…'], 'reading order is kept')
  assert.equal(contains[preferWhole(contains, 'Crease')].line.text, 'Crease')
  assert.equal(preferWhole(findText(lines, 'Clay T', 'contains'), 'Clay T'), 0, 'no whole match: the first')
})

test('brush work has its own guidance: zoom until the feature is large, measure a test stroke, look at the surface', async () => {
  const client = await connectInProcess(createComputerUseServer({ native: fakeNative(), profile: 'desktop', disableSessionLock: true }))
  try {
    const guide = payload(await client.callTool('get_tool_guide', { task_description: 'sculpt the lips of the head with brush strokes' }))
    assert.match(guide.explanation, /at least 100 pixels/)
    assert.match(guide.explanation, /test stroke/)
    assert.match(guide.explanation, /matching outline is not a matching form/)
  } finally { await client.close() }
  assert.match(buildInstructions('darwin', 'desktop'), /at least 100 pixels/)
})

// ── the opt-in group `strokes` ───────────────────────────────────────────────────────────────────────────────────

import zlib from 'node:zlib'
import { createSession } from '../dist/session.js'
import { expandStrokes, resample, hatchLines, pressureProfile, curveThrough, STROKE_LIMITS } from '../dist/session/stroke-shapes.js'
import { measureWindow, describeShape, describeChange, mapThroughTable, calibrationTable } from '../dist/session/measure-handlers.js'
import { placesOf, pick, plan, learn, summarise, runStrokeLoop, smoothPlaces } from '../dist/session/stroke-loop.js'
import { createMacosHelper } from '../dist/session/macos-helper.js'

const text = result => result.content.find(c => c.type === 'text').text
const stubTargets = { observationWindow: () => undefined }

/** A capture helper that answers from a script, for tests without a screen. */
function fakeHelper(script = {}) {
  const calls = []
  let hash = 0
  return {
    calls,
    ensure: async () => ({ ok: true, path: '' }), supportsCapture: () => true, close() {},
    capture: async options => {
      calls.push(['capture', options])
      const diff = options.diff ? (script.diff ? script.diff(options, calls) : { changed: false, area: 0 }) : undefined
      return { width: 800, height: 600, hash: `h${script.sameHash ? 0 : hash++}`, scale: 1, frame: { x: 100, y: 100, width: 800, height: 600 }, mimeType: 'image/jpeg', bytes: 0, data: Buffer.alloc(0), ...(diff ? { diff } : {}) }
    },
    ocr: async options => { calls.push(['ocr', options]); return { lines: script.lines ?? [], width: 800, height: 600, scale: 1 } },
    measure: async options => { calls.push(['measure', options]); return script.measure(options, calls) },
  }
}

test('the stroke tools are an opt-in group: off, they are neither listed nor callable and cost nothing', async () => {
  const off = await connectInProcess(createComputerUseServer({ native: fakeNative(), profile: 'full', disableSessionLock: true }))
  try {
    const tools = await off.listTools()
    for (const name of ['mouse_strokes', 'measure_capture', 'stroke_loop']) assert.equal(tools.some(t => t.name === name), false, name)
    const steps = tools.find(t => t.name === 'run_steps').inputSchema.properties.steps.items.properties
    assert.equal(steps.tool.enum.includes('mouse_strokes'), false, 'a step cannot name a tool that is off')
    assert.equal('measure' in steps.expect.properties, false)
    assert.ok('within' in steps.expect.properties, 'where a change happened is checked everywhere')
    const called = await off.callTool('mouse_strokes', { strokes: [{ path: [[1, 1], [9, 9]] }] }).catch(error => ({ isError: true, thrown: String(error) }))
    assert.equal(called.isError, true)
  } finally { await off.close() }
  assert.doesNotMatch(buildInstructions('darwin', 'desktop'), /mouse_strokes/)
  assert.match(buildInstructions('darwin', 'desktop', ['strokes']), /measure, do not guess/)

  const on = await connectInProcess(createComputerUseServer({ native: fakeNative(), profile: 'desktop', disableSessionLock: true, strokes: true }))
  try {
    const tools = await on.listTools()
    // measure_capture and stroke_loop are macOS only; mouse_strokes is on every platform.
    const listed = process.platform === 'darwin' ? ['mouse_strokes', 'measure_capture', 'stroke_loop'] : ['mouse_strokes']
    for (const name of listed) assert.ok(tools.some(t => t.name === name), name)
    if (process.platform === 'darwin') assert.equal(tools.find(t => t.name === 'measure_capture').annotations.readOnlyHint, true)
    assert.ok(tools.find(t => t.name === 'run_steps').inputSchema.properties.steps.items.properties.tool.enum.includes('mouse_strokes'))
  } finally { await on.close() }
})

test('stroke shapes: even spacing, hatches that alternate, curves through their points, pressure profiles, limits', () => {
  assert.deepEqual(resample([[0, 0], [10, 0]], 4), [[0, 0], [4, 0], [8, 0], [10, 0]])
  const corner = resample([[0, 0], [10, 0], [10, 10]], 5)
  assert.deepEqual(corner[0], [0, 0]); assert.deepEqual(corner.at(-1), [10, 10]); assert.ok(corner.some(p => p[0] === 10 && p[1] === 5))
  assert.deepEqual(hatchLines([0, 0, 20, 10], 5, 0), [[[0, 0], [20, 0]], [[20, 5], [0, 5]], [[0, 10], [20, 10]]])
  assert.deepEqual(hatchLines([0, 0, 10, 20], 10, 90)[1], [[10, 20], [10, 0]])
  const curve = curveThrough([[0, 0], [50, 40], [100, 0]])
  assert.ok(curve.some(p => Math.abs(p[0] - 50) < 2 && Math.abs(p[1] - 40) < 2), 'the curve passes through its middle point')
  const taper = pressureProfile('taper', 5)
  assert.ok(taper[2] > taper[0] && taper[2] > taper[4] && taper[0] < 0.2)
  assert.deepEqual(pressureProfile([0, 1], 3), [0, 0.5, 1])
  assert.equal(pressureProfile(undefined, 3), undefined)

  const { strokes, problems } = expandStrokes([
    { path: [[100, 100], [140, 100]], repeat: 3, pressure: 'ramp_up' },
    { hatch: { rect: [0, 0, 40, 8], gap: 4 }, modifiers: ['shift'] },
    { arc: { center: [200, 200], radius: 30, from: 0, to: 90 } },
  ], { spacing: 10 })
  assert.deepEqual(problems, [])
  assert.equal(strokes.length, 3 + 3 + 1)
  assert.deepEqual(strokes[0].points[0], [100, 100]); assert.deepEqual(strokes[1].points[0], [140, 100], 'a repeated stroke comes back the other way')
  assert.equal(strokes[0].pressure.length, strokes[0].points.length)
  // a pass drawn back the other way keeps each place's pressure (8.0: it used to be mirrored)
  assert.equal(strokes[1].pressure[0], strokes[0].pressure.at(-1)); assert.equal(strokes[1].pressure.at(-1), strokes[0].pressure[0])
  assert.deepEqual(strokes[2].pressure, strokes[0].pressure)
  assert.deepEqual(strokes[3].modifiers, ['shift'])
  assert.deepEqual(strokes[6].points[0], [230, 200]); assert.deepEqual(strokes[6].points.at(-1), [200, 170], 'counterclockwise on screen')
  assert.match(expandStrokes([{ path: [[0, 0], [1, 1]], curve: [[0, 0], [1, 1]] }]).problems[0], /exactly one of/)
  assert.match(expandStrokes([{ path: [[0, 0]] }]).problems[0], /at least two/)
  assert.match(expandStrokes([{ hatch: { rect: [0, 0, 4000, 4000], gap: 1 } }]).problems.join(' '), new RegExp(`at most ${STROKE_LIMITS.pointsPerStroke} per stroke|at most ${STROKE_LIMITS.strokes} per call`))
  assert.match(expandStrokes([{ path: [[0, 0], [9, 9]], pressure: 'wobble' }]).problems[0], /pressure/)
})

test('mouse_strokes draws every stroke in one call, focuses once, and reports how many ran when it is stopped', async () => {
  const native = fakeNative({ mousePress: (...a) => native.calls.push(['press', a]), mouseDragTo: (...a) => native.calls.push(['drag', a]), mouseRelease: (...a) => native.calls.push(['release', a]),
    mousePenEvent: (...a) => native.calls.push(['pen', a]) })
  const control = new OperatorControl({ native })
  const client = await connectInProcess(createComputerUseServer({ native, profile: 'desktop', disableSessionLock: true, strokes: true, operatorControl: control }))
  const count = name => native.calls.filter(([n]) => n === name).length
  try {
    const drawn = await client.callTool('mouse_strokes', { target_window_id: 1, hover_ms: 0, point_ms: 2, spacing: 10, strokes: [
      { path: [[300, 300], [340, 300]], repeat: 2 }, { hatch: { rect: [300, 320, 40, 10], gap: 10 }, modifiers: ['shift'] },
    ] })
    assert.equal(drawn.isError, undefined, text(drawn))
    const body = payload(drawn)
    assert.equal(body.strokes, 4); assert.equal(body.ran, 4)
    assert.equal(count('press'), 4); assert.equal(count('release'), 4)
    assert.equal(count('drag'), body.points - 4, 'one motion event per point after the press')
    assert.deepEqual(native.calls.filter(([n]) => n === 'press')[2][1].slice(0, 2), [300, 320])
    assert.deepEqual(native.calls.filter(([n]) => n === 'press')[2][1][3], ['shift'])

    native.calls.length = 0
    const pen = payload(await client.callTool('mouse_strokes', { target_window_id: 1, hover_ms: 0, point_ms: 2, spacing: 10, strokes: [{ path: [[300, 300], [340, 300]], pressure: 'taper' }] }))
    assert.equal(pen.ran, 1)
    const events = native.calls.filter(([n]) => n === 'pen').map(([, a]) => a)
    assert.equal(events[0][4], 0); assert.equal(events.at(-1)[4], 2); assert.equal(events.at(-1)[5], 1, 'a pen stroke ends at full pressure')
    assert.ok(events[2][5] > events[0][5], 'pressure rises along a taper')

    // nothing moves when one stroke is wrong
    native.calls.length = 0
    const bad = await client.callTool('mouse_strokes', { target_window_id: 1, strokes: [{ path: [[300, 300], [340, 300]] }, { path: [[1, 1]] }] })
    assert.equal(bad.isError, true); assert.equal(count('press'), 0)

    // the person pauses during the second stroke: it is released, the rest do not run, and the reply says so
    native.calls.length = 0
    let moves = 0
    native.mouseDragTo = (...a) => { native.calls.push(['drag', a]); if (++moves === 7) control.pause('person') }
    const stopped = await client.callTool('mouse_strokes', { target_window_id: 1, hover_ms: 0, point_ms: 2, spacing: 10, strokes: [{ path: [[300, 300], [350, 300]], repeat: 4 }] })
    assert.equal(stopped.isError, true)
    const why = payload(stopped)
    assert.equal(why.error, 'strokes_stopped'); assert.equal(why.ran, 1); assert.equal(why.strokes, 4)
    assert.equal(count('press'), 2); assert.equal(count('release'), 2, 'the stroke that was stopped is released')
    assert.match(why.hint, /how many ran/)
  } finally { await client.close(); control.close() }
})

test('measure_capture turns the helper\'s pixels into window points: outline, gaps against a target, depth through a table, change', async () => {
  const win = fakeNative().getWindow(1)
  const native = { getWindow: id => (id === 1 ? win : null), listWindows: () => [win] }
  // a retina capture: 2 pixels per point
  const outline = { mode: 'outline', width: 1600, height: 1200, scale: 2, shape: { area: 40_000, bbox: [200, 100, 400, 200], centroid: [400, 200], circle: { cx: 400, cy: 200, r: 100, residual: 0.4 } },
    origin: [400, 200], rays: [100, 100, 100, 100], rows: [[100, 200.5, 600.5]], measureMs: 3 }
  const helper = fakeHelper({ measure: options => options.mode === 'grid' ? { mode: 'grid', width: 1600, height: 1200, scale: 2, grid: { x0: options.grid[0], y0: options.grid[1], step: options.grid[4], cols: 3, rows: 1 }, values: [[100, 150, 200]], measureMs: 1 }
    : options.mode === 'compare' ? { ...outline, mode: 'compare', target: { area: 50_000, missing: 10_000, extra: 0, overlap: 0.8 }, target_rays: [120, 100, 80, 100] } : outline })
  const shape = payload(await measureWindow({ target_window_id: 1, rays: 4, rows: 1 }, { native, targets: stubTargets, helper }))
  assert.deepEqual(shape.shape.box, [100, 50, 200, 100]); assert.deepEqual(shape.shape.centre, [200, 100]); assert.equal(shape.shape.circle.radius, 50)
  assert.deepEqual(shape.rays.reach, [50, 50, 50, 50]); assert.deepEqual(shape.rows[0], [50, 100.3, 300.3])
  assert.deepEqual(shape.screen_origin, { x: 100, y: 100 })

  const dir = mkdtempSync(join(tmpdir(), 'measure-test-')); const mask = join(dir, 'target.png'); writeFileSync(mask, 'not really a png')
  const compared = payload(await measureWindow({ target_window_id: 1, mode: 'compare', target: { image: mask, place: [0.5, 10, 20] } }, { native, targets: stubTargets, helper }))
  assert.equal(compared.target.overlap, 0.8); assert.equal(compared.target.missing, 0.2)
  assert.equal(compared.gaps.max, 10); assert.deepEqual(compared.gaps.worst[0], { angle: 0, gap: 10, at: [250, 100] }, 'the target reaches 10 points further to the right')
  assert.equal(compared.gaps.worst[1].gap, -10, 'and the shape goes 10 points beyond it on the left')
  const sent = helper.calls.filter(([n, o]) => n === 'measure' && o.mode === 'compare')[0][1]
  assert.deepEqual([sent.target.scale, sent.target.tx, sent.target.ty], [1, 20, 40], 'the placement is sent in pixels')
  assert.equal(payload(await measureWindow({ target_window_id: 1, mode: 'compare', target: { image: join(dir, 'missing.png'), place: [1, 0, 0] } }, { native, targets: stubTargets, helper })).error, 'target_not_found')

  const depth = payload(await measureWindow({ target_window_id: 1, mode: 'depth', grid: { x0: 10, y0: 20, x1: 30, y1: 20, step: 10 }, scale: [[200, 1.0], [100, 0.5]] }, { native, targets: stubTargets, helper }))
  assert.deepEqual(depth.values, [[0.5, 0.75, 1]]); assert.equal(depth.unit, 'calibrated'); assert.deepEqual([depth.min, depth.max], [0.5, 1])
  const short = payload(await measureWindow({ target_window_id: 1, mode: 'depth', grid: { x0: 10, y0: 20, x1: 30, y1: 20, step: 10 }, scale: [[120, 0.6], [160, 0.8]] }, { native, targets: stubTargets, helper }))
  assert.equal(short.clamped, 2); assert.match(short.warning, /outside the calibration table/)
  assert.deepEqual(helper.calls.filter(([n, o]) => n === 'measure' && o.grid?.[4] === 20)[0][1].grid, [20, 40, 60, 40, 20], 'the grid is asked for in pixels')
  assert.equal(mapThroughTable(calibrationTable([[0, 0], [100, 1]]), 25), 0.25)
  assert.equal(calibrationTable([[1, 2]]), undefined)

  const changes = [{ changed: true, area: 1, first: true }, { changed: true, area: 0.02, strength: 0.4, dirty: { x: 0.5, y: 0.5, width: 0.1, height: 0.1 }, boxes: [{ x: 0.5, y: 0.5, width: 0.1, height: 0.1, area: 0.02 }] }]
  const watching = fakeHelper({ measure: () => outline, diff: () => changes.shift() })
  assert.equal(payload(await measureWindow({ target_window_id: 1, mode: 'change' }, { native, targets: stubTargets, helper: watching })).first, true)
  const changed = payload(await measureWindow({ target_window_id: 1, mode: 'change' }, { native, targets: stubTargets, helper: watching }))
  assert.deepEqual(changed.boxes, [{ box: [400, 300, 80, 60], area: 0.02 }]); assert.equal(changed.strength, 0.4)
  assert.equal(watching.calls[0][1].diffOnly, true)
  assert.equal(payload(await measureWindow({ target_window_id: 1 }, { native, targets: stubTargets })).error, 'measure_unavailable')
  assert.equal(describeChange({ changed: false, area: 0 }, { x: 0, y: 0, width: 10, height: 10 }).changed, false)
  assert.equal(describeShape({ mode: 'outline', width: 1, height: 1, scale: 1, shape: null, measureMs: 0 }, { x: 0, y: 0 }).shape, null)
})

// a grey PNG from a function of (x, y), for the real helper
function png(width, height, at) {
  const raw = Buffer.alloc((width + 1) * height)
  for (let y = 0; y < height; y++) { raw[y * (width + 1)] = 0; for (let x = 0; x < width; x++) raw[y * (width + 1) + 1 + x] = at(x, y) }
  const table = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0 })
  const crc = buffer => { let c = 0xffffffff; for (const byte of buffer) c = table[(c ^ byte) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0 }
  const chunk = (type, data) => { const head = Buffer.alloc(4); head.writeUInt32BE(data.length); const body = Buffer.concat([Buffer.from(type), data]); const tail = Buffer.alloc(4); tail.writeUInt32BE(crc(body)); return Buffer.concat([head, body, tail]) }
  const header = Buffer.alloc(13); header.writeUInt32BE(width, 0); header.writeUInt32BE(height, 4); header[8] = 8; header[9] = 0
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))])
}

test('the real helper measures an image: a disc\'s outline and circle, a bump against a target, a grey grid', { skip: process.platform !== 'darwin' }, async () => {
  const helper = createMacosHelper()
  const available = await helper.ensure()
  if (!available.ok) return   // no Swift toolchain here: the wrapper is covered by the test above
  const dir = mkdtempSync(join(tmpdir(), 'measure-real-'))
  const disc = (cx, cy, r) => (x, y) => Math.hypot(x - cx, y - cy) <= r ? 255 : 0
  const bumped = (x, y) => disc(200, 150, 80)(x, y) || disc(290, 150, 20)(x, y) ? 255 : 0   // a disc with a bump on its right
  writeFileSync(join(dir, 'disc.png'), png(400, 300, disc(200, 150, 80)))
  writeFileSync(join(dir, 'bumped.png'), png(400, 300, bumped))
  writeFileSync(join(dir, 'ramp.png'), png(400, 300, x => Math.round(x / 400 * 255)))
  try {
    const outline = await helper.measure({ imagePath: join(dir, 'disc.png'), mode: 'outline', rays: 4, rows: 50 })
    assert.ok(Math.abs(outline.shape.circle.cx - 200) < 1 && Math.abs(outline.shape.circle.cy - 150) < 1 && Math.abs(outline.shape.circle.r - 80.5) < 1.5, JSON.stringify(outline.shape.circle))
    assert.ok(outline.rays.every(reach => Math.abs(reach - 80) <= 1), JSON.stringify(outline.rays))
    assert.ok(outline.rows.length >= 3)
    // the plain disc against the bumped one as its target: the target reaches 30 px further at 0 degrees only
    const compared = await helper.measure({ imagePath: join(dir, 'disc.png'), mode: 'compare', rays: 4, origin: [200, 150], target: { path: join(dir, 'bumped.png'), scale: 1, tx: 0, ty: 0 } })
    assert.ok(compared.target.overlap > 0.9 && compared.target.overlap < 1)
    assert.ok(Math.abs(compared.target_rays[0] - compared.rays[0] - 30) <= 1.5, JSON.stringify([compared.rays, compared.target_rays]))
    assert.ok(Math.abs(compared.target_rays[2] - compared.rays[2]) <= 1)
    const grid = await helper.measure({ imagePath: join(dir, 'ramp.png'), mode: 'grid', grid: [100, 150, 300, 150, 100] })
    assert.deepEqual(grid.values[0].map(Math.round), [64, 128, 191])
  } finally { helper.close?.() }
})

test('the loop\'s planning: places from each kind of measure, the worst first and apart, strokes sized from the gain', () => {
  const base = { inset: 6, half: 'all' }
  const gaps = placesOf('gaps', { rays: { origin: [200, 200], reach: [100, 100, 100, 100] }, target_rays: [120, 100, 90, 100] }, base)
  assert.equal(gaps.length, 4); assert.equal(gaps[0].e, 20); assert.deepEqual([gaps[0].x, gaps[0].y], [294, 200]); assert.equal(gaps[2].e, -10)
  assert.equal(placesOf('gaps', { rays: { origin: [200, 200], reach: [100, 100, 100, 100] }, target_rays: [120, 100, 90, 100] }, { ...base, half: 'right' }).some(p => p.id === 'ray2'), false)
  const rows = placesOf('rows_left', { rows: [[300, 110, 400, 100, 400], [310, 100, 400, 104, 400], [900, 0, 1, 0, 1]] }, { ...base, yRange: [0, 500] })
  assert.deepEqual(rows.map(p => p.e), [10, -4]); assert.deepEqual([rows[0].x, rows[0].ux], [116, -1])
  const depth = placesOf('depth', { grid: { x0: 10, y0: 20, step: 5 }, values: [[0.5, 0.6], [null, 0.7]] }, { ...base, targetValues: [[0.5, 0.5], [0.5, null]] })
  assert.deepEqual(depth.map(p => [p.x, p.y, +p.e.toFixed(2)]), [[10, 20, 0], [15, 20, -0.1]])
  assert.match(placesOf('depth', { grid: {}, values: [[1]] }, { ...base, targetValues: [[1, 2]] }).error, /target_values is 1x2/)
  assert.match(placesOf('gaps', {}, base).error, /mode compare/)

  const picked = pick([{ id: 'a', x: 0, y: 0, e: 9 }, { id: 'b', x: 5, y: 0, e: 8 }, { id: 'c', x: 100, y: 0, e: -7 }, { id: 'd', x: 200, y: 0, e: 0.5 }], { tolerance: 1, perRound: 6, minGap: 30, remove: true })
  assert.deepEqual(picked.map(p => p.id), ['a', 'c'], 'b is too close to a; d is within tolerance')
  assert.deepEqual(pick([{ id: 'c', x: 0, y: 0, e: -7 }], { tolerance: 1, perRound: 6, minGap: 30, remove: false }), [], 'with no remove stroke, going beyond the target is left alone')

  const options = { error: 'gaps', add: { kind: 'drag' }, tolerance: 2, maxRounds: 5, perRound: 6, minGap: 30, undershoot: 0.6, maxDrag: 80, maxPasses: 4, inset: 6, half: 'all' }
  const drag = plan(gaps[0], options, { add: 0.5, remove: 0.5 }, { x: 1000, y: 100 })
  assert.equal(drag.amount, 32); assert.deepEqual(drag.strokes[0].path, [[1294, 300], [1326, 300]], 'screen points; 20 * 0.6 / 0.5 + 8 along the ray')
  const dab = plan({ id: 'row300', x: 116, y: 300, e: -0.05, ux: -1, uy: 0 }, { ...options, add: { kind: 'dab', length: 20 }, remove: { kind: 'dab', length: 20, modifiers: ['ctrl'] }, place: { x: 500 } }, { add: 0.01, remove: 0.012 }, { x: 0, y: 0 })
  assert.equal(dab.amount, 3); assert.deepEqual(dab.strokes[0], { path: [[490, 300], [510, 300]], repeat: 3, modifiers: ['ctrl'] }, 'placed at the fixed x of another view')
  assert.equal(learn(0.5, [drag], [{ ...gaps[0], e: 8 }], true), 0.5 * 0.5 + 0.5 * (12 / 32))
  assert.equal(learn(0.5, [drag], [{ ...gaps[0], e: 19.99 }], true), 0.5, 'a reading far from the gain is not trusted')
  assert.deepEqual(summarise([{ e: 3 }, { e: -4 }]), { max: 4, rms: 3.5355 })
})

test('the loop converges on a simulated shape, corrects its gain, and says when it could not', async () => {
  // a shape whose reach along each ray grows by 0.3 of the drag made there (the loop starts by assuming 0.45)
  const reach = [80, 100, 70, 100], target = [100, 100, 100, 100]
  const world = { measures: 0, strokes: 0 }
  const callbacks = {
    measure: async () => { world.measures++; return { content: [], structuredContent: { screen_origin: { x: 0, y: 0 }, rays: { origin: [200, 200], reach: [...reach] }, target_rays: target } } },
    strokes: async list => {
      for (const stroke of list) {
        const [[x0, y0], [x1, y1]] = stroke.path
        const ray = Math.abs(y1 - y0) < 1 ? (x0 > 200 ? 0 : 2) : 1
        reach[ray] += 0.3 * Math.hypot(x1 - x0, y1 - y0) * Math.sign(ray === 0 ? x1 - x0 : x0 - x1)
        world.strokes++
      }
      return { content: [], structuredContent: { ran: list.length } }
    },
    steps: async () => undefined, aborted: () => false, now: () => 0,
  }
  const options = { error: 'gaps', add: { kind: 'drag', gain: 0.45 }, tolerance: 2, maxRounds: 12, perRound: 6, minGap: 30, undershoot: 0.6, maxDrag: 80, maxPasses: 4, inset: 6, half: 'all' }
  const done = await runStrokeLoop(options, callbacks)
  assert.equal(done.isError, false)
  assert.equal(done.payload.converged, true, JSON.stringify(done.payload.rounds))
  assert.ok(done.payload.final.max <= 2 && done.payload.start.max === 30)
  assert.ok(Math.abs(done.payload.rounds.at(-1).gain.add - 0.3) < 0.08, 'the gain moved toward what the strokes really did')
  assert.equal(world.measures, done.payload.rounds.length + 1); assert.equal(done.payload.strokes, world.strokes)
  assert.match(done.payload.note, /look at a shaded capture/)

  // a shape that walks away from where it began is stopped, however each round looks against the last
  let drift = 0
  const walked = await runStrokeLoop({ ...options, maxRounds: 12 }, { ...callbacks,
    measure: async () => ({ content: [], structuredContent: { rays: { origin: [200, 200], reach: [80 - drift, 100 + drift, 100 + drift, 100 + drift] }, target_rays: target } }),
    strokes: async list => { drift += 9; return { content: [], structuredContent: { ran: list.length } } } })
  assert.equal(walked.payload.converged, false); assert.match(walked.payload.stopped, /made it worse/); assert.ok(walked.payload.rounds.length <= 2)
  // strokes that change nothing measured end the loop after three rounds, not after all of them
  const deaf = await runStrokeLoop({ ...options, maxRounds: 12 }, { ...callbacks, measure: async () => ({ content: [], structuredContent: { rays: { origin: [200, 200], reach: [50, 100, 100, 100] }, target_rays: target } }) })
  assert.equal(deaf.payload.rounds.length, 3); assert.match(deaf.payload.stopped, /changed nothing that is measured/)
  const stuck = await runStrokeLoop({ ...options, maxRounds: 2 }, { ...callbacks, measure: async () => ({ content: [], structuredContent: { rays: { origin: [200, 200], reach: [50, 100, 100, 100] }, target_rays: target } }) })
  assert.equal(stuck.payload.converged, false); assert.match(stuck.payload.message, /still beyond the tolerance after 2 rounds/)
  const failed = await runStrokeLoop(options, { ...callbacks, measure: async () => ({ isError: true, content: [], structuredContent: { error: 'window_not_found', message: 'gone' } }) })
  assert.equal(failed.isError, true); assert.equal(failed.payload.error, 'window_not_found')
  const stopped = await runStrokeLoop(options, { ...callbacks, measure: async () => ({ content: [], structuredContent: { rays: { origin: [200, 200], reach: [50, 100, 100, 100] }, target_rays: target } }), aborted: () => true })
  assert.equal(stopped.payload.error, 'aborted')
})

test('through the server: stroke_loop measures, strokes and stops; a step is checked on a measured number and on where it changed', { skip: process.platform !== 'darwin' && 'macOS only' }, async () => {
  const native = fakeNative({ mousePress: (...a) => native.calls.push(['press', a]), mouseDragTo: () => {}, mouseRelease: (...a) => native.calls.push(['release', a]) })
  // the shape reaches 8 points further each time strokes have been made
  let reach = 70
  const boxes = { changed: true, area: 0.01, strength: 0.5, dirty: { x: 0.5, y: 0.5, width: 0.05, height: 0.05 }, boxes: [{ x: 0.5, y: 0.5, width: 0.05, height: 0.05, area: 0.01 }] }
  const helper = fakeHelper({
    measure: options => options.mode === 'grid'
      ? { mode: 'grid', width: 800, height: 600, scale: 1, grid: { x0: 0, y0: 0, step: 1, cols: 1, rows: 1 }, values: [[0]], measureMs: 0 }
      : { mode: 'compare', width: 800, height: 600, scale: 1, shape: { area: 1, bbox: [0, 0, 1, 1], centroid: [300, 300] }, origin: [300, 300], rays: [reach, reach], target_rays: [100, 100], target: { area: 100, missing: 10, extra: 0, overlap: 0.9 }, measureMs: 0 },
    diff: options => options.diffHold ? boxes : { changed: true, area: 1, first: true },
  })
  native.mousePress = (...a) => { native.calls.push(['press', a]); reach = Math.min(100, reach + 4) }
  const dir = mkdtempSync(join(tmpdir(), 'loop-test-')); const mask = join(dir, 't.png'); writeFileSync(mask, 'x')
  const control = new OperatorControl({ native })
  const session = createSession({ native, macosHelper: helper, profile: 'desktop', disableSessionLock: true, groups: ['strokes'], operatorControl: control })
  const client = await connectInProcess(createComputerUseServer({ native, profile: 'desktop', strokes: true, session }))
  try {
    const looped = await client.callTool('stroke_loop', {
      target_window_id: 1, error: 'gaps', tolerance: 2, max_rounds: 10, min_gap: 5,
      measure: { rays: 2, target: { image: mask, place: [1, 0, 0] } }, add: { kind: 'drag', gain: 0.5 },
      before_measure: [{ tool: 'wait', args: { duration: 0.01 } }],
    })
    const body = payload(looped)
    assert.equal(looped.isError, undefined, text(looped))
    assert.equal(body.converged, true, JSON.stringify(body)); assert.equal(body.start.max, 30); assert.ok(body.final.max <= 2)
    assert.equal(native.calls.filter(([n]) => n === 'press').length, body.strokes)
    assert.ok(body.rounds.length >= 2)

    // a step checked on a number read from the screen
    reach = 97
    const met = payload(await client.callTool('run_steps', { target_window_id: 1, steps: [
      { tool: 'key', args: { text: 'a' }, expect: { measure: { mode: 'compare', rays: 2, target: { image: mask, place: [1, 0, 0] } }, value: 'gaps.max', below: 5 } }] }))
    assert.equal(met.steps[0].expect, 'met'); assert.equal(met.steps[0].measured, 3)
    reach = 80
    const unmet = await client.callTool('run_steps', { target_window_id: 1, steps: [
      { tool: 'key', args: { text: 'a' }, expect: { measure: { mode: 'compare', rays: 2, target: { image: mask, place: [1, 0, 0] } }, value: 'gaps.max', below: 5 } }, { tool: 'key', args: { text: 'b' } }] })
    assert.equal(unmet.isError, true)
    assert.equal(payload(unmet).failed_step.error, 'expect_failed'); assert.match(payload(unmet).failed_step.message, /gaps\.max is 20; expected at most 5/)
    assert.equal(payload(unmet).steps[1].status, 'not_run')

    // where it changed: the change box is at (400..440, 300..330) of an 800x600 window
    const inside = payload(await client.callTool('run_steps', { target_window_id: 1, steps: [{ tool: 'key', args: { text: 'a' }, expect: { changed: true, within: [380, 280, 100, 100] } }] }))
    assert.equal(inside.steps[0].expect, 'met'); assert.deepEqual(inside.steps[0].change.boxes[0].box, [400, 300, 40, 30]); assert.equal(inside.steps[0].change.strength, 0.5)
    const elsewhere = await client.callTool('run_steps', { target_window_id: 1, steps: [{ tool: 'key', args: { text: 'a' }, expect: { changed: true, within: [0, 0, 100, 100] } }] })
    assert.match(payload(elsewhere).failed_step.message, /not inside the expected box/)

    // verify on a single action says where, too
    const verified = payload(await client.callTool('click', { coordinate: [300, 300], target_window_id: 1, verify: true }))
    assert.equal(verified.effect, 'changed'); assert.deepEqual(verified.change.boxes[0].box, [400, 300, 40, 30])
  } finally { await client.close(); control.close() }
})

test('click_text appeared: only what the step before made appear is read, and a line that is the text beats one that contains it', { skip: process.platform !== 'darwin' && 'macOS only' }, async () => {
  const native = fakeNative()
  // "Plane" is the viewport's own label near the top, and an item of the menu that opens lower down
  const lines = [{ text: 'Plane', confidence: 1, box: { x: 60, y: 40, w: 50, h: 14 } }, { text: 'Plane Track', confidence: 1, box: { x: 300, y: 280, w: 90, h: 14 } }, { text: 'Plane', confidence: 1, box: { x: 300, y: 300, w: 50, h: 14 } }]
  const menu = { changed: true, area: 0.03, strength: 0.6, dirty: { x: 0.35, y: 0.4, width: 0.2, height: 0.3 }, boxes: [{ x: 0.35, y: 0.4, width: 0.2, height: 0.3, area: 0.03 }] }
  const helper = fakeHelper({ lines, measure: () => ({}), diff: options => options.diffHold ? menu : { changed: true, area: 1, first: true } })
  const session = createSession({ native, macosHelper: helper, profile: 'desktop', disableSessionLock: true })
  const client = await connectInProcess(createComputerUseServer({ native, profile: 'desktop', session }))
  const clicks = () => native.calls.filter(([name]) => name === 'mouseClick').map(([, a]) => a.slice(0, 2))
  try {
    // without it, the first "Plane" in reading order would be the viewport's label; a whole-word line still wins over "Plane Track"
    const plain = payload(await client.callTool('click_text', { text: 'Plane', target_window_id: 1 }))
    assert.deepEqual(plain.clicked.box, { x: 60, y: 40, w: 50, h: 14 })
    native.calls.length = 0
    const batch = await client.callTool('run_steps', { target_window_id: 1, steps: [{ tool: 'key', args: { text: 'shift+a' } }, { tool: 'click_text', args: { text: 'Plane', appeared: true } }] })
    assert.equal(batch.isError, undefined, text(batch))
    assert.deepEqual(clicks(), [[100 + 325, 100 + 307]], 'the menu\'s Plane, not the label and not Plane Track')
    assert.ok(helper.calls.some(([name, options]) => name === 'capture' && options.diffOnly && !options.diffHold), 'the window was noted before the key')
    // called on its own, there is no "before" to compare with
    const fresh = createSession({ native, macosHelper: helper, profile: 'desktop', disableSessionLock: true })
    const alone = await connectInProcess(createComputerUseServer({ native, profile: 'desktop', session: fresh }))
    try { assert.equal(payload(await alone.callTool('click_text', { text: 'Plane', appeared: true, target_window_id: 1 })).error, 'no_baseline') } finally { await alone.close() }
    // nth still means reading order
    native.calls.length = 0
    assert.deepEqual(payload(await client.callTool('click_text', { text: 'Plane', nth: 2, target_window_id: 1 })).clicked.text, 'Plane Track')
  } finally { await client.close() }
})

// ── fields, not outlines (research review R1 to R4) ─────────────────────────────────────────────────────────────

import { decodeNormal, surfaceOf, gradientOf, compareFields } from '../dist/session/measure-handlers.js'
import { coverField, coverStrokes, rowSum, strokeShare, runShare, learnCover } from '../dist/session/stroke-loop.js'

const colourOf = n => n.map(c => Math.round((c / 2 + 0.5) * 255))
// a grid of unit normals from a height function z = f(x, y) (y down the screen, as a capture has it)
function normalsOf(height, cols, rows, step = 1) {
  return Array.from({ length: rows }, (_, j) => Array.from({ length: cols }, (_, i) => {
    const dx = (height(i + 0.5, j) - height(i - 0.5, j)) / step, dy = (height(i, j + 0.5) - height(i, j - 0.5)) / step
    const n = [-dx, dy, 1], length = Math.hypot(...n)
    return n.map(c => c / length)
  }))
}

test('a normal view is decoded to unit vectors; a background pixel is not surface', () => {
  assert.deepEqual(decodeNormal([128, 128, 255]), [0.004, 0.004, 1])
  const tilted = decodeNormal(colourOf([0.6, 0, 0.8]))
  assert.ok(Math.abs(tilted[0] - 0.6) < 0.01 && Math.abs(tilted[2] - 0.8) < 0.01)
  assert.equal(decodeNormal([0, 0, 0]), null, 'black is not a normal')
  assert.equal(decodeNormal([61, 61, 61]), null, 'a grey background faces away')
  assert.equal(decodeNormal([-1, -1, -1]), null)
  assert.deepEqual(decodeNormal([0, 0, 255], 'unsigned'), [0, 0, 1])
})

test('the surface check tells a smooth dome from a lumpy one and finds a fold, with no one looking', () => {
  const dome = normalsOf((x, y) => -((x - 10) ** 2 + (y - 10) ** 2) / 60, 21, 21)
  const lumpy = normalsOf((x, y) => -((x - 10) ** 2 + (y - 10) ** 2) / 60 + 0.8 * Math.sin(x * 1.7) * Math.sin(y * 1.9), 21, 21)
  const grid = { x0: 100, y0: 200, step: 10 }
  const smooth = surfaceOf(dome, grid), rough = surfaceOf(lumpy, grid)
  assert.equal(smooth.folds, 0)
  assert.ok(rough.roughness > smooth.roughness * 3, JSON.stringify([smooth.roughness, rough.roughness]))
  assert.ok(rough.turn.p95 > smooth.turn.p95)
  // a crease: the surface turns by 90 degrees between two columns
  const creased = dome.map(row => row.map((n, i) => i < 10 ? [-0.7, 0, 0.714] : [0.7, 0, 0.714]))
  const folded = surfaceOf(creased, grid)
  assert.equal(folded.folds, 21); assert.deepEqual(folded.fold_places[0].at.map(Math.round), [195, 200]); assert.ok(folded.fold_places[0].turn > 80)
  assert.match(surfaceOf([[null, null]], grid).message, /No surface was read/)
})

test('a depth grid has a slope; a grid is compared with a saved one, per cell and per named region', () => {
  assert.deepEqual(gradientOf([[1, 2, 3], [2, 3, 4], [3, 4, 5]], 2)[1][1], [0.5, 0.5])
  assert.equal(gradientOf([[1, 2, 3], [2, null, 4], [3, 4, 5]], 2)[1][0], null)
  const grid = { x0: 0, y0: 0, step: 10, cols: 3, rows: 2 }
  const saved = { kind: 'depth', grid, values: [[1, 1, 1], [1, 1, 1]], unit: 'calibrated' }
  const now = { kind: 'depth', grid, values: [[1, 0.9, null], [1, 1, 0.7]] }
  const compared = compareFields(now, saved, [{ name: 'lips', box: [15, 5, 10, 10] }, { name: 'brow', box: [0, 0, 5, 5] }])
  assert.deepEqual(compared.error, [[0, 0.1, null], [0, 0, 0.3]])
  assert.equal(compared.against.max, 0.3); assert.deepEqual(compared.against.worst_at, [20, 10]); assert.equal(compared.against.unit, 'calibrated')
  assert.equal(compared.regions.lips.max, 0.3); assert.equal(compared.regions.brow.max, 0)
  const tilt = compareFields({ kind: 'normals', grid, normals: [[[0, 0, 1], [0.6, 0, 0.8], null], [[0, 0, 1], [0, 0, 1], [0, 0, 1]]] }, { kind: 'normals', grid, normals: [[[0, 0, 1], [0, 0, 1], [0, 0, 1]], [[0, 0, 1], [0, 0, 1], [0, 0, 1]]] })
  assert.equal(tilt.against.unit, 'degrees'); assert.equal(tilt.against.max, 36.9)
  assert.equal(compareFields(now, { ...saved, kind: 'normals' }).error, 'field_mismatch')
  assert.match(compareFields(now, { ...saved, grid: { ...grid, cols: 4 } }).message, /measure the same grid/)
})

test('measure_capture keeps a field under a name and compares the next one with it; normals and surface read a colour grid', async () => {
  const win = fakeNative().getWindow(1)
  const native = { getWindow: id => (id === 1 ? win : null), listWindows: () => [win] }
  let greys = [[100, 150], [200, 200]]
  const flatNormals = [[colourOf([0, 0, 1]), colourOf([0.6, 0, 0.8])], [colourOf([0, 0, 1]), [0, 0, 0]]]
  const helper = fakeHelper({ measure: options => options.rgb
    ? { mode: 'grid', width: 800, height: 600, scale: 1, grid: { x0: 0, y0: 0, step: 10, cols: 2, rows: 2 }, colours: flatNormals, measureMs: 0 }
    : { mode: 'grid', width: 800, height: 600, scale: 1, grid: { x0: 0, y0: 0, step: 10, cols: 2, rows: 2 }, values: greys, measureMs: 0 } })
  const fields = new Map()
  const context = { native, targets: stubTargets, helper, fields }
  const grid = { x0: 0, y0: 0, x1: 10, y1: 10, step: 10 }, scale = [[100, 0.5], [200, 1]]
  const kept = payload(await measureWindow({ target_window_id: 1, mode: 'depth', grid, scale, save_as: 'reference', gradient: true }, context))
  assert.equal(kept.saved_as, 'reference'); assert.equal(fields.get('reference').kind, 'depth'); assert.equal(kept.gradient.length, 2)
  greys = [[100, 130], [200, 180]]
  const now = payload(await measureWindow({ target_window_id: 1, mode: 'depth', grid, scale, against: 'reference', regions: [{ name: 'right', box: [5, 0, 10, 20] }] }, context))
  assert.deepEqual(now.error, [[0, 0.1], [0, 0.1]]); assert.equal(now.regions.right.mean, 0.1, 'the sculpt falls 0.1 short of the reference on the right')
  assert.equal(payload(await measureWindow({ target_window_id: 1, mode: 'depth', grid, against: 'nothing' }, context)).error, 'field_not_found')
  const normals = payload(await measureWindow({ target_window_id: 1, mode: 'normals', grid, save_as: 'n' }, context))
  assert.equal(normals.cells, 3); assert.equal(normals.normals[1][1], null); assert.ok(Math.abs(normals.normals[0][1][0] - 0.6) < 0.01)
  assert.equal(helper.calls.at(-1)[1].rgb, true)
  const surface = payload(await measureWindow({ target_window_id: 1, mode: 'surface', grid, fold_degrees: 30 }, context))
  assert.equal(surface.folds, 1); assert.ok(Math.abs(surface.turn.max - 36.9) < 1, 'an 8-bit colour is within a degree')
})

// a measured grid of places, cells `step` apart, with the error e(x, y)
const fieldOf = (cols, rows, step, e) => {
  const places = []
  for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) places.push({ id: `cell${i},${j}`, x: i * step, y: j * step, e: e(i * step, j * step), ux: 0, uy: 0 })
  return places
}
const coverDefaults = { tolerance: 0.01, perRound: 12, undershoot: 0.6, maxPasses: 4, remove: false }

test('rows of strokes add up: half a footprint apart about twice one row, a footprint apart barely more than one', () => {
  assert.ok(Math.abs(rowSum(30, 15) - 2.129) < 0.005, String(rowSum(30, 15)))
  assert.ok(Math.abs(rowSum(30, 30) - 1.125) < 0.005, String(rowSum(30, 30)))
  assert.ok(rowSum(30, 10) > rowSum(30, 15))
  // what one pass does, against a long stroke's centre line: half at its ends, and a 12 point stroke about half as high
  assert.ok(Math.abs(strokeShare(100, 0, [0, 0], [200, 0], 22) - 1) < 1e-6)
  assert.ok(Math.abs(strokeShare(0, 0, [0, 0], [200, 0], 22) - 0.5) < 1e-6)
  assert.ok(Math.abs(strokeShare(100, 11, [0, 0], [200, 0], 22) - 0.5) < 0.001, 'half as high half a footprint across')
  const dab = strokeShare(6, 0, [0, 0], [12, 0], 22)
  assert.ok(dab > 0.4 && dab < 0.55, String(dab))
  assert.equal(strokeShare(100, 60, [0, 0], [200, 0], 22), 0)
})

test('a depth field is covered in rows of long strokes half a footprint apart, passes stacked where more is needed', () => {
  // a plateau 0.05 high, 120 by 80 points, on cells 4 points apart; a long stroke's mark is 22 points wide, 0.01 a pass
  const plateau = (x, y) => x >= 40 && x <= 160 && y >= 40 && y <= 120 ? 0.05 : 0
  const places = fieldOf(51, 41, 4, plateau)
  const plan = coverField(places, coverDefaults, { add: 22 }, { add: 0.01, remove: 0.01 })
  assert.equal(plan.spacing, 11, 'half the footprint, in whole points')
  assert.equal(plan.layer.add, Math.round(rowSum(22, 11) * 0.01 * 10_000) / 10_000)
  const ys = [...new Set(plan.runs.map(run => run.from[1]))].sort((a, b) => a - b)
  for (let k = 1; k < ys.length; k++) assert.equal(ys[k] - ys[k - 1], 11, `rows ${ys}`)
  assert.ok(ys[0] <= 44 && ys.at(-1) >= 116, `rows reach across the plateau: ${ys}`)
  // each row is one long stroke per layer, not a dab per place: 0.6 x 0.05 / (2.13 x 0.01) = 1.4 passes, so one layer
  for (const run of plan.runs) {
    assert.equal(run.from[1], run.to[1]); assert.ok(run.from[0] <= 44 && run.to[0] >= 156, JSON.stringify(run))
    assert.equal(run.passes, 1); assert.equal(run.add, true)
  }
  assert.equal(plan.runs.length, ys.length)
  assert.equal(plan.deferred, 0)
  assert.equal(coverField(places, { ...coverDefaults, direction: 90 }, { add: 22 }, { add: 0.01, remove: 0.01 }).runs.every(run => run.from[0] === run.to[0]), true, 'direction 90: rows run down the screen')
  assert.equal(coverField(places, { ...coverDefaults, spacing: 20.7 }, { add: 22 }, { add: 0.01, remove: 0.01 }).spacing, 20, 'an explicit spacing, in whole points')
  // more height: more layers, the higher ones inside the lower (a mound 0.15 high in the middle of the plateau)
  const mound = fieldOf(51, 41, 4, (x, y) => plateau(x, y) + (x >= 80 && x <= 120 && y >= 60 && y <= 100 ? 0.1 : 0))
  const stacked = coverField(mound, coverDefaults, { add: 22 }, { add: 0.01, remove: 0.01 })
  // (the lattice is anchored on the worst place, so the plateau's first node is 47 here)
  const row = stacked.runs.filter(run => run.from[1] === 82)
  const outer = row.filter(run => run.from[0] <= 51 && run.to[0] >= 150), inner = row.filter(run => run.from[0] >= 76)
  assert.equal(outer.length, 1, JSON.stringify(row))
  assert.ok(inner.length >= 2 && inner.every(run => run.to[0] <= 124), `layers inside the mound: ${JSON.stringify(inner)}`)
  // 0.6 x 0.15 / (2.13 x 0.01) = 4.2: four passes in the mound's middle, one over the rest of the plateau
  assert.equal(row.filter(run => run.from[0] <= 100 && run.to[0] >= 100).reduce((sum, run) => sum + run.passes, 0), 4)
  // an excess with no remove stroke is left alone; with one, it is removed
  const negative = places.map(place => ({ ...place, e: -place.e }))
  assert.deepEqual(coverField(negative, coverDefaults, { add: 22 }, { add: 0.01, remove: 0.01 }).runs, [])
  const removing = coverField(negative, { ...coverDefaults, remove: true }, { add: 22, remove: 30 }, { add: 0.01, remove: 0.01 })
  assert.ok(removing.runs.length && removing.runs.every(run => !run.add)); assert.equal(removing.spacing, 11, 'the smaller footprint sets the rows')
})

test('a cover round stays within per_round x max_passes presses, worst rows first; the last of the error gets every other row', async () => {
  const places = fieldOf(51, 41, 4, (x, y) => x >= 20 && x <= 180 && y >= 20 && y <= 140 ? 0.05 + (y >= 100 ? 0.05 : 0) : 0)
  const small = coverField(places, { ...coverDefaults, perRound: 2, maxPasses: 2 }, { add: 22 }, { add: 0.01, remove: 0.01 })
  assert.ok(small.runs.reduce((sum, run) => sum + run.passes, 0) <= 4)
  assert.ok(small.deferred > 0)
  assert.ok(small.runs.every(run => run.from[1] >= 100 - 11), 'the deeper rows first')
  // an error of about a third of a layer: no node rounds to a whole one, so one pass on every other row, the worst's
  const thin = fieldOf(51, 41, 4, (x, y) => x >= 40 && x <= 160 && y >= 40 && y <= 120 ? (x === 100 && y === 80 ? 0.013 : 0.012) : 0)
  const half = coverField(thin, coverDefaults, { add: 22 }, { add: 0.01, remove: 0.01 })
  assert.equal(half.everyOtherRow, true)
  const ys = [...new Set(half.runs.map(run => run.from[1]))].sort((a, b) => a - b)
  assert.ok(ys.includes(80), `the worst place's row: ${ys}`)
  for (let k = 1; k < ys.length; k++) assert.equal(ys[k] - ys[k - 1], 22)
  // an error under a quarter of a layer: nothing planned, and the plan says one pass is too much
  const tiny = coverField(fieldOf(51, 41, 4, (x, y) => x >= 40 && x <= 160 && y >= 40 && y <= 120 ? 0.011 : 0), coverDefaults, { add: 22 }, { add: 0.02, remove: 0.02 })
  assert.deepEqual(tiny.runs, []); assert.ok(tiny.belowOnePass > 0)
  // in the loop that ends with what to do about it
  const values = Array.from({ length: 41 }, () => Array(51).fill(0))
  const target = values.map((row, j) => row.map((_, i) => i * 4 >= 40 && i * 4 <= 160 && j * 4 >= 40 && j * 4 <= 120 ? 0.011 : 0))
  const loop = await runStrokeLoop({ error: 'depth', add: { kind: 'dab', gain: 0.02, footprint: 22 }, tolerance: 0.01, maxRounds: 3, perRound: 12, minGap: 0, undershoot: 0.6, maxDrag: 80, maxPasses: 4, inset: 0, half: 'all', worse: 'stop', targetValues: target }, {
    measure: async () => ({ content: [], structuredContent: { screen_origin: { x: 0, y: 0 }, grid: { x0: 0, y0: 0, step: 4 }, values } }),
    strokes: async () => { throw new Error('no strokes expected') }, steps: async () => undefined, aborted: () => false, now: () => 0,
  })
  assert.equal(loop.payload.converged, false); assert.match(loop.payload.stopped, /Lower the brush strength/); assert.equal(loop.payload.cover.spacing, 11)
})

test('with the pen, a row carries the share of a pass each place needs: no layers, no half rows, no broken rows', () => {
  const plateau = (x, y) => x >= 40 && x <= 160 && y >= 40 && y <= 120 ? 0.05 : 0
  const pen = { ...coverDefaults, pen: true }
  // a mound 0.15 high on a plateau 0.05 high: one run per row, drawn 4 times, at the share each place needs
  const mound = fieldOf(51, 41, 4, (x, y) => plateau(x, y) + (x >= 80 && x <= 120 && y >= 60 && y <= 100 ? 0.1 : 0))
  const plan = coverField(mound, pen, { add: 22 }, { add: 0.01, remove: 0.01 })
  assert.equal(plan.pen, true); assert.equal(plan.everyOtherRow, undefined)
  const row = plan.runs.filter(run => run.from[1] === 82)
  assert.equal(row.length, 1, JSON.stringify(row))
  const [run] = row
  assert.ok(run.from[0] <= 51 && run.to[0] >= 150); assert.equal(run.passes, 4)
  const at = x => run.pressure[Math.round((x - run.from[0]) / (run.to[0] - run.from[0]) * (run.pressure.length - 1))]
  // 0.6 x 0.05 / (2.13 x 0.01) = 1.41 passes on the plateau: 0.35 of each of 4; 4.2 on the mound: all of them
  assert.ok(Math.abs(at(62) - 0.352) < 0.03, String(at(62))); assert.equal(at(100), 1)
  const [line] = coverStrokes([run], { add: { kind: 'dab', pressure: 0.5 } }, { x: 0, y: 0 })
  assert.deepEqual(line.pressure, run.pressure, 'the run\'s own pressure, not the stroke\'s'); assert.equal(line.repeat, 4)
  // a third of a layer: every row (not every other one), once, at a third of full pressure
  const thin = coverField(fieldOf(51, 41, 4, (x, y) => x >= 40 && x <= 160 && y >= 40 && y <= 120 ? 0.012 : 0), pen, { add: 22 }, { add: 0.01, remove: 0.01 })
  const ys = [...new Set(thin.runs.map(r => r.from[1]))].sort((a, b) => a - b)
  for (let k = 1; k < ys.length; k++) assert.equal(ys[k] - ys[k - 1], 11)
  assert.ok(thin.runs.every(r => r.passes === 1)); assert.ok(thin.runs.filter(r => r.from[1] <= 106).every(r => Math.abs(r.pressure[Math.floor(r.pressure.length / 2)] - 0.338) < 0.02), 'inner rows (one by the edge reads less)')
  // less than a quarter of a layer, which whole passes could not do, is a light pass
  const tiny = coverField(fieldOf(51, 41, 4, (x, y) => x >= 40 && x <= 160 && y >= 40 && y <= 120 ? 0.011 : 0), pen, { add: 22 }, { add: 0.02, remove: 0.02 })
  assert.ok(tiny.runs.length > 0 && tiny.runs.filter(r => r.from[1] >= 50 && r.from[1] <= 106).every(r => Math.abs(r.pressure[Math.floor(r.pressure.length / 2)] - 0.155) < 0.02))
  // a row with one place beyond the tolerance takes its neighbours that need less in the same stroke
  const spot = coverField(fieldOf(51, 41, 4, (x, y) => y >= 64 && y <= 96 && x >= 60 && x <= 140 ? (x >= 92 && x <= 108 && y >= 72 && y <= 88 ? 0.02 : 0.006) : 0), pen, { add: 22 }, { add: 0.01, remove: 0.01 })
  assert.ok(spot.runs.length > 0 && spot.runs.every(r => r.from[0] <= 62 && r.to[0] >= 134), JSON.stringify(spot.runs))
  for (const r of spot.runs) assert.ok(r.pressure[0] < 0.2 && Math.max(...r.pressure) > 0.3, 'light where little is needed, heavier at the spot')
  // a pass at the lowest pressure is too much: nothing is planned and the plan says so
  const least = coverField(fieldOf(51, 41, 4, (x, y) => x >= 40 && x <= 160 && y >= 40 && y <= 120 ? 0.0105 : 0), pen, { add: 22 }, { add: 0.2, remove: 0.2 })
  assert.deepEqual(least.runs, []); assert.ok(least.belowOnePass > 0)
  // the model of a run: pieces at their own pressure add up to the whole stroke
  const whole = { from: [0, 0], to: [120, 0] }
  // (to the error function's 1.5e-7 and the cut-off four widths out)
  assert.ok(Math.abs(runShare(60, 4, { ...whole, pressure: [1, 1, 1, 1, 1] }, 22) - strokeShare(60, 4, whole.from, whole.to, 22)) < 1e-4)
  assert.ok(Math.abs(runShare(60, 4, { ...whole, pressure: [0.5, 0.5, 0.5] }, 22) - 0.5 * strokeShare(60, 4, whole.from, whole.to, 22)) < 1e-4)
  assert.ok(runShare(110, 0, { ...whole, pressure: [0.2, 1] }, 22) > 2 * runShare(10, 0, { ...whole, pressure: [0.2, 1] }, 22))
  // and the gain is learnt through it
  const before = fieldOf(51, 31, 4, () => 0.05)
  const after = before.map(place => ({ ...place, e: place.e - 0.013 * runShare(place.x, place.y, { ...whole, from: [20, 40], to: [180, 40], pressure: [0.3, 0.9, 0.6] }, 22) * 2 }))
  assert.ok(Math.abs(learnCover([{ add: true, from: [20, 40], to: [180, 40], passes: 2, worst: 0.05, pressure: [0.3, 0.9, 0.6] }], before, after, 22, true) - 0.013) < 1e-9)
})

test('the learnt gain is a long stroke\'s, whatever mix of long and short strokes the round made', () => {
  const runs = [
    { add: true, from: [20, 40], to: [180, 40], passes: 2, worst: 0.05 }, { add: true, from: [20, 51], to: [180, 51], passes: 1, worst: 0.05 },
    { add: true, from: [94, 62], to: [106, 62], passes: 1, worst: 0.05 },
  ]
  const before = fieldOf(51, 31, 4, () => 0.05)
  const gain = 0.013
  const after = before.map(place => ({ ...place, e: place.e - gain * runs.reduce((sum, run) => sum + run.passes * strokeShare(place.x, place.y, run.from, run.to, 22), 0) }))
  assert.ok(Math.abs(learnCover(runs, before, after, 22, true) - gain) < 1e-9)
  assert.equal(learnCover(runs, before, after, 22, false), undefined, 'no removing strokes, nothing learnt for them')
  // to screen points: the place option moves them; a pass count becomes repeat
  const options = { add: { kind: 'dab', modifiers: ['shift'] }, place: { dy: 5 } }
  assert.deepEqual(coverStrokes(runs.slice(0, 1), options, { x: 100, y: 200 }), [{ path: [[120, 245], [280, 245]], repeat: 2, modifiers: ['shift'] }])
  // a round of long rows stays within mouse_strokes' 400 points a stroke and 30,000 a call: fewer motion events, same rows
  const wide = Array.from({ length: 96 }, (_, k) => ({ add: true, from: [0, k * 10], to: [2000, k * 10], passes: 1, worst: 0.05 }))
  const { strokes, problems } = expandStrokes(coverStrokes(wide, { add: { kind: 'dab' } }, { x: 0, y: 0 }))
  assert.deepEqual(problems, []); assert.equal(strokes.length, 96)
  assert.ok(strokes.reduce((sum, stroke) => sum + stroke.points.length, 0) <= STROKE_LIMITS.points)
  assert.deepEqual(strokes[0].points[0], [0, 0]); assert.deepEqual(strokes[0].points.at(-1), [2000, 0])
})

test('in a simulated Draw brush, rows half a footprint apart leave the surface smooth and one radius apart leave grooves', async t => {
  // Blender's Draw, simulated: dabs every 10% of the diameter along a stroke, Smooth falloff, evened so a long
  // stroke's centre line rises 0.012 a pass (Adjust Strength for Spacing). A plateau 0.1 high, cells 4 points apart.
  const R = 24, g = 0.012, step = 4, cols = 80, rows = 60, dab = 0.2 * R
  const f = r => { const t = 1 - r / R; return r >= R ? 0 : 3 * t * t - 2 * t * t * t }
  let most = 0
  for (let phase = 0; phase < dab; phase += 0.2) { let sum = 0; for (let k = -R - dab; k <= R + dab; k += dab) sum += f(Math.abs(k + phase)); most = Math.max(most, sum) }
  const ramp = (v, a, b) => { const t = Math.min(1, Math.max(0, Math.min(v - a, b - v) / 32)); return 0.5 - 0.5 * Math.cos(Math.PI * t) }
  const target = Array.from({ length: rows }, (_, j) => Array.from({ length: cols }, (_, i) => 0.1 * ramp(i * step, 30, 290, 32) * ramp(j * step, 30, 210, 32)))
  const run = async (spacing, pen) => {
    const h = Array.from({ length: rows }, () => Array(cols).fill(0)), presses = []
    const done = await runStrokeLoop({ error: 'depth', add: { kind: 'dab', gain: g, footprint: 22.5, ...(spacing ? { spacing } : {}), ...(pen ? { pen: true } : {}) }, tolerance: 0.01, maxRounds: 12, perRound: 12, minGap: 0,
      undershoot: 0.6, maxDrag: 80, maxPasses: 4, inset: 0, half: 'all', worse: 'stop', targetValues: target }, {
      measure: async () => ({ content: [], structuredContent: { screen_origin: { x: 0, y: 0 }, grid: { x0: 0, y0: 0, step }, values: h.map(row => [...row]) } }),
      strokes: async list => {
        let ran = 0
        for (const stroke of list) {
          const [a, b] = stroke.path, length = Math.hypot(b[0] - a[0], b[1] - a[1]), count = Math.floor(length / dab) + 1
          const values = stroke.pressure === undefined ? [1] : typeof stroke.pressure === 'number' ? [stroke.pressure] : stroke.pressure
          for (let pass = 0; pass < (stroke.repeat ?? 1); pass++, ran++) for (let k = 0; k < count; k++) {
            const t = count > 1 ? k * dab / length : 0, x = a[0] + t * (b[0] - a[0]), y = a[1] + t * (b[1] - a[1])
            const at = t * (values.length - 1), base = Math.floor(at), p = base >= values.length - 1 ? values.at(-1) : values[base] + (values[base + 1] - values[base]) * (at - base)
            for (let j = Math.max(0, Math.floor((y - R) / step)); j <= Math.min(rows - 1, Math.ceil((y + R) / step)); j++)
              for (let i = Math.max(0, Math.floor((x - R) / step)); i <= Math.min(cols - 1, Math.ceil((x + R) / step)); i++) h[j][i] += p * g / most * f(Math.hypot(i * step - x, j * step - y))
          }
        }
        presses.push(ran)
        return { content: [], structuredContent: { ran } }
      },
      steps: async () => undefined, aborted: () => false, now: () => 0,
    })
    // lumps, not slopes: what is left in the middle (two brush radii inside the plateau) after a plane is fitted
    const pts = []
    for (let j = 22; j <= 38; j++) for (let i = 24; i <= 56; i++) pts.push([i - 40, j - 30, h[j][i] - target[j][i]])
    const mean = v => v.reduce((s, x) => s + x, 0) / v.length
    const mx = mean(pts.map(p => p[0])), my = mean(pts.map(p => p[1])), mz = mean(pts.map(p => p[2]))
    const sx = pts.reduce((s, p) => s + (p[0] - mx) ** 2, 0), sy = pts.reduce((s, p) => s + (p[1] - my) ** 2, 0)
    const bx = pts.reduce((s, p) => s + (p[0] - mx) * (p[2] - mz), 0) / sx, by = pts.reduce((s, p) => s + (p[1] - my) * (p[2] - mz), 0) / sy
    const rough = Math.sqrt(mean(pts.map(p => (p[2] - mz - bx * (p[0] - mx) - by * (p[1] - my)) ** 2)))
    return { payload: done.payload, presses, rough: rough / 0.1, interior: mz }
  }
  const near = await run(), far = await run(R), penned = await run(undefined, true)
  t.diagnostic(`roughness: ${(near.rough * 100).toFixed(2)}% at 11 points apart, ${(far.rough * 100).toFixed(2)}% at ${R}; presses ${near.presses.reduce((x, y) => x + y, 0)} and ${far.presses.reduce((x, y) => x + y, 0)}; gain learnt ${near.payload.rounds[2].gain.add} of ${g}`)
  assert.equal(near.payload.cover.spacing, 11)
  assert.ok(near.rough < 0.004, `half a footprint apart: ${(near.rough * 100).toFixed(2)}% of the raise`)
  assert.ok(far.rough > 3 * near.rough, `one radius apart: ${(far.rough * 100).toFixed(2)}% against ${(near.rough * 100).toFixed(2)}%`)
  assert.ok(Math.abs(near.interior) < 0.01, `the middle reaches the plateau (${near.interior.toFixed(4)} off)`)
  assert.ok(near.presses.every(count => count <= 48), `at most per_round x max_passes presses a round: ${near.presses}`)
  const learnt = near.payload.rounds[2].gain.add
  assert.ok(Math.abs(learnt - g) / g < 0.15, `the learnt gain is a long stroke's (${learnt})`)
  // with the pen: as smooth, no half rows, and the gain learnt through each run's pressure
  t.diagnostic(`pen: roughness ${(penned.rough * 100).toFixed(2)}%, middle ${(penned.interior * 1000).toFixed(1)} off, presses ${penned.presses.reduce((x, y) => x + y, 0)}, gain ${penned.payload.rounds.at(-1).gain.add}`)
  assert.equal(penned.payload.cover.pen, true); assert.ok(penned.payload.rounds.every(r => !r.every_other_row))
  assert.ok(penned.rough < 0.004, `pen: ${(penned.rough * 100).toFixed(2)}%`)
  assert.ok(Math.abs(penned.interior) < 0.01)
  assert.ok(Math.abs(penned.payload.rounds.at(-1).gain.add - g) / g < 0.05, `pen gain ${penned.payload.rounds.at(-1).gain.add}`)
})

test('a round that makes it worse is undone and tried smaller; a rough surface stops the loop', async () => {
  // each drag moves the edge by 1.5 times the drag after an 8 point start (as a grab does): the first plan overshoots badly
  let reach = 60; const history = []
  const callbacks = {
    measure: async () => ({ content: [], structuredContent: { screen_origin: { x: 0, y: 0 }, rays: { origin: [200, 200], reach: [reach] }, target_rays: [100] } }),
    strokes: async list => { for (const stroke of list) { history.push(reach); const drag = stroke.path[1][0] - stroke.path[0][0]; reach += 1.5 * Math.sign(drag) * Math.max(0, Math.abs(drag) - 8) } return { content: [], structuredContent: { ran: list.length } } },
    steps: async () => undefined, aborted: () => false, now: () => 0,
    undo: async count => { for (let k = 0; k < count; k++) reach = history.pop() },
  }
  const options = { error: 'gaps', add: { kind: 'drag', gain: 0.2 }, tolerance: 2, maxRounds: 12, perRound: 1, minGap: 0, undershoot: 0.6, maxDrag: 200, maxPasses: 4, inset: 0, half: 'all', worse: 'undo' }
  const done = await runStrokeLoop(options, callbacks)
  assert.equal(done.payload.rounds[0].undone, true, JSON.stringify(done.payload.rounds))
  assert.match(done.payload.rounds[0].why, /the error rose/)
  assert.equal(done.payload.converged, true, 'after the undo it plans less and gets there')
  assert.ok(Math.abs(reach - 100) <= 2)

  // without an undo key the loop stops where it got worse and says so
  reach = 60; history.length = 0
  const { undo, ...noUndo } = callbacks
  const stopped = await runStrokeLoop({ ...options, worse: 'stop' }, noUndo)
  assert.equal(stopped.payload.converged, false); assert.match(stopped.payload.stopped, /made it worse/)

  // the guard: the outline improves but the surface gets rough; the round is undone and the loop stops
  reach = 60; history.length = 0
  let rough = 4
  const guarded = await runStrokeLoop({ ...options, add: { kind: 'drag', gain: 2 }, guard: { rise: 3 } }, {
    ...callbacks, strokes: async list => { rough += 5; return callbacks.strokes(list) }, guard: async () => rough,
    undo: async count => { rough -= 5; return callbacks.undo(count) },
  })
  assert.equal(guarded.payload.converged, false); assert.match(guarded.payload.stopped, /guarded measure reached 9/)
  assert.equal(reach, 60, 'the rough round was undone'); assert.deepEqual(guarded.payload.guard, { start: 4, final: 4 })
})

test('the error read at the scale of the brush: a wide brush is given the wide miss, not the narrow one', async () => {
  // a field 20 cells wide: a broad swell 0.1 high, with one narrow pit of -0.3 in it and a hole in the measure
  const cells = []
  for (let j = 0; j < 9; j++) for (let i = 0; i < 20; i++) {
    if (i === 3 && j === 4) continue   // not measured
    const wide = 0.1 * Math.exp(-(((i - 10) * 10) ** 2 + ((j - 4) * 10) ** 2) / (2 * 60 ** 2))
    cells.push({ id: `cell${i},${j}`, x: i * 10, y: j * 10, e: wide + (i === 10 && j === 4 ? -0.3 : 0), ux: 0, uy: 0 })
  }
  const pit = cells.find(c => c.id === 'cell10,4')
  assert.ok(pit.e < -0.15, 'cell by cell, the worst place is the pit')
  const smooth = smoothPlaces(cells, 80)
  const at = id => smooth.find(c => c.id === id).e
  assert.ok(at('cell10,4') > 0.05, `at 80 points the pit is gone and the swell is left (${at('cell10,4').toFixed(3)})`)
  assert.ok(at('cell10,4') < 0.1, 'and it is not overstated')
  assert.ok(Math.abs(at('cell2,4') - cells.find(c => c.id === 'cell2,4').e) < 0.02, 'beside the hole the mean is over what was measured, not dragged to zero')
  assert.equal(smooth.length, cells.length); assert.deepEqual(smoothPlaces(cells, 0).map(c => c.e), cells.map(c => c.e), 'no width: unchanged')

  // in the loop, place by place: with smooth, the first round adds at the swell; without it, the loop goes for the pit
  // with the remove stroke. A cover with a footprint reads each row's places over the row's width, so it adds too.
  const field = () => { const values = Array.from({ length: 9 }, () => Array(20).fill(0)); return values }
  const run = async (smoothWidth, footprint) => {
    const surface = field(), strokes = []
    const target = surface.map((row, j) => row.map((_, i) => 0.1 * Math.exp(-(((i - 10) * 10) ** 2 + ((j - 4) * 10) ** 2) / (2 * 60 ** 2)) + (i === 10 && j === 4 ? -0.3 : 0)))
    const callbacks = {
      measure: async () => ({ content: [], structuredContent: { screen_origin: { x: 0, y: 0 }, grid: { x0: 0, y0: 0, step: 10 }, values: surface.map(row => [...row]) } }),
      strokes: async list => { for (const stroke of list) { strokes.push(stroke); const [x, y] = stroke.path[0], sign = stroke.modifiers ? -1 : 1, passes = stroke.repeat ?? 1
        surface.forEach((row, j) => row.forEach((_, i) => { row[i] += sign * passes * 0.02 * Math.exp(-((i * 10 - x - 6) ** 2 + (j * 10 - y) ** 2) / (2 * 34 ** 2)) })) } return { content: [], structuredContent: { ran: list.length } } },
      steps: async () => undefined, aborted: () => false, now: () => 0,
    }
    const width = footprint ? { footprint } : {}
    const options = { error: 'depth', add: { kind: 'dab', gain: 0.02, ...width }, remove: { kind: 'dab', gain: 0.02, ...width, modifiers: ['ctrl'] }, tolerance: 0.02, maxRounds: 1, perRound: 1, minGap: 0,
      undershoot: 0.6, maxDrag: 80, maxPasses: 4, inset: 0, half: 'all', worse: 'stop', targetValues: target, ...(smoothWidth ? { smooth: smoothWidth } : {}) }
    const done = await runStrokeLoop(options, callbacks)
    return { first: strokes[0], payload: done.payload }
  }
  const wide = await run(80), raw = await run(0), covered = await run(0, 80)
  assert.equal(wide.first.modifiers, undefined, 'with the error at brush scale the first stroke adds')
  assert.deepEqual(raw.first.modifiers, ['ctrl'], 'cell by cell the first stroke digs at the pit')
  assert.equal(wide.payload.scale, 80)
  assert.equal(covered.first.modifiers, undefined, 'a cover\'s rows read the error over their width')
  assert.equal(covered.payload.cover.spacing, 40)
})
