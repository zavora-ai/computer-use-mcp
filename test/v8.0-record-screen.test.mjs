// 8.0 (roadmap R): record_screen. The recorder runs as its own process; the card says it is recording and the card's
// Pause pauses it (the paused span leaves the video), Resume resumes it, Stop ends it; credential managers' windows are
// refused and left out of a display recording; files older than the retention go, and only this server's; the actions
// taken while recording become chapters (WebVTT beside the video).
import assert from 'node:assert/strict'
import test from 'node:test'
import { EventEmitter } from 'node:events'
import { mkdtempSync, readFileSync, readdirSync, utimesSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createComputerUseServer } from '../dist/server.js'
import { connectInProcess } from '../dist/client.js'
import { OperatorControl } from '../dist/session/operator-control.js'
import { ScreenRecorder, chaptersFor, chaptersVtt, pruneRecordings, videoOffset } from '../dist/session/screen-recorder.js'

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
const payload = result => result.structuredContent ?? JSON.parse(result.content.find(c => c.type === 'text').text)
const APP = 'com.apple.TextEdit'

/** A recorder process that answers like macos-recorder: started, paused, resumed, stopped. */
function fakeSpawn(log, { fail } = {}) {
  return (file, args) => {
    const child = new EventEmitter()
    child.stdout = new EventEmitter()
    child.stderr = new EventEmitter()
    const out = args[args.indexOf('--out') + 1]
    const say = event => setImmediate(() => child.stdout.emit('data', Buffer.from(`${JSON.stringify(event)}\n`)))
    log.push({ file, args, lines: [] })
    const entry = log.at(-1)
    let ended = false
    const end = reason => {
      if (ended) return
      ended = true
      writeFileSync(out, 'mp4', { mode: 0o600 })
      say({ event: 'stopped', path: out, seconds: 2.5, frames: 70, bytes: 1234, reason })
      setTimeout(() => child.emit('exit', 0, null), 5)
    }
    child.stdin = {
      write: data => { for (const line of String(data).split('\n').filter(Boolean)) { entry.lines.push(line); if (line === 'stop') end('stop'); else say({ event: line === 'pause' ? 'paused' : 'resumed' }) } },
      end: () => end('stdin_closed'),
    }
    child.kill = signal => { entry.killed = signal; end('signal') }
    if (fail) { say({ event: 'error', code: fail, message: 'Screen Recording is not allowed' }); setTimeout(() => child.emit('exit', 2, null), 5) }
    else say({ event: 'started', width: 800, height: 600, fps: 30 })
    return child
  }
}

function fakeNative() {
  const calls = []
  const windows = [
    { windowId: 1, pid: 100, bundleId: APP, title: 'Untitled', bounds: { x: 100, y: 100, width: 800, height: 600 }, isOnScreen: true, isFocused: true, layer: 0 },
    { windowId: 2, pid: 200, bundleId: 'com.apple.Passwords', title: 'Passwords', bounds: { x: 0, y: 0, width: 600, height: 400 }, isOnScreen: true, layer: 0 },
  ]
  return {
    calls,
    getDisplaySize: () => ({ width: 2560, height: 1440, pixelWidth: 2560, pixelHeight: 1440, scaleFactor: 1 }),
    listDisplays: () => [{ x: 0, y: 0, width: 2560, height: 1440, scaleFactor: 1 }],
    getWindow: id => windows.find(w => w.windowId === id) ?? null,
    listWindows: bundle => windows.filter(w => !bundle || w.bundleId === bundle),
    getFrontmostApp: () => ({ bundleId: APP, displayName: 'TextEdit', pid: 100 }),
    listRunningApps: () => [{ bundleId: APP, displayName: 'TextEdit', pid: 100, isHidden: false }],
    activateApp: () => ({ activated: true }), activateWindow: () => ({ activated: true }),
    mouseMove: () => {}, mouseClick: (...a) => calls.push(['click', a]), keyPress: (...a) => calls.push(['key', a]), typeText: () => {},
    cursorPosition: () => ({ x: 1, y: 1 }), getUserIdleTimeMs: () => 60_000,
    getFocusedElement: () => null, findElement: () => [], isNativeEmergencyStopActive: () => false,
  }
}

function setup({ fail } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'recordings-'))
  const cardDir = mkdtempSync(join(tmpdir(), 'card-'))
  const control = new OperatorControl({ card: { presenter: { kind: 'fake', start() {}, stop() {} }, directory: cardDir, pollMs: 10 } })
  const log = []
  const recorder = new ScreenRecorder({
    compile: async () => ({ ok: true, path: '/fake/macos-recorder' }), spawn: fakeSpawn(log, { fail }), control, dir,
    exclude: ['com.apple.keychainaccess', 'com.apple.Passwords'], pollMs: 10, platform: 'darwin',
  })
  return { dir, cardDir, control, log, recorder }
}
const card = cardDir => JSON.parse(readFileSync(join(cardDir, 'state.json'), 'utf8'))

test('offsets leave the paused spans out; chapters are WebVTT running to the next one', () => {
  const pauses = [[2000, 5000]]
  assert.equal(videoOffset(1500, 1000, pauses), 500)
  assert.equal(videoOffset(3000, 1000, pauses), 1000, 'a moment in a pause is its start')
  assert.equal(videoOffset(6000, 1000, pauses), 2000)
  const chapters = chaptersFor([{ at: 500, label: 'before' }, { at: 1500, label: 'click (1, 2) in TextEdit' }, { at: 6000, label: 'key cmd+s' }], 1000, 7000, pauses)
  assert.deepEqual(chapters, [{ at_ms: 500, label: 'click (1, 2) in TextEdit' }, { at_ms: 2000, label: 'key cmd+s' }])
  assert.equal(chaptersVtt(chapters, 3000), 'WEBVTT\n\n1\n00:00:00.500 --> 00:00:02.000\nclick (1, 2) in TextEdit\n\n2\n00:00:02.000 --> 00:00:03.000\nkey cmd+s\n')
})

test('retention deletes this server\'s old recordings and nothing else', () => {
  const dir = mkdtempSync(join(tmpdir(), 'recordings-'))
  const old = Date.now() / 1000 - 8 * 86400
  for (const file of ['recording-20261101-101010.mp4', 'recording-20261101-101010.chapters.vtt', 'recording-20261201-101010-demo.mp4', 'holiday.mp4']) {
    writeFileSync(join(dir, file), 'x')
    if (file !== 'recording-20261201-101010-demo.mp4') utimesSync(join(dir, file), old, old)
  }
  assert.deepEqual(pruneRecordings(dir, 7).sort(), ['recording-20261101-101010.chapters.vtt', 'recording-20261101-101010.mp4'])
  assert.deepEqual(readdirSync(dir).sort(), ['holiday.mp4', 'recording-20261201-101010-demo.mp4'])
  assert.deepEqual(pruneRecordings(dir, 0), [], '0 keeps everything')
})

test('a window recording: the card says so; actions become chapters; stop returns the file', { skip: process.platform !== 'darwin' && 'macOS only' }, async () => {
  const { dir, cardDir, control, log, recorder } = setup()
  const client = await connectInProcess(createComputerUseServer({ native: fakeNative(), profile: 'full', disableSessionLock: true, operatorControl: control, screenRecorder: recorder, skills: false }))
  try {
    const started = payload(await client.callTool('record_screen', { action: 'start', target_window_id: 1, name: 'demo', fps: 15 }))
    assert.equal(started.recording, true, JSON.stringify(started))
    assert.match(started.path, /recording-\d{8}-\d{6}-demo\.mp4$/)
    assert.deepEqual(log[0].args.slice(2), ['--window', '1', '--fps', '15', '--max-seconds', '3600'])
    assert.equal(card(cardDir).recording.target, 'TextEdit · Untitled')
    assert.equal(payload(await client.callTool('record_screen', { action: 'start' })).error, 'recording_active')

    await client.callTool('key', { text: 'cmd+n', target_window_id: 1 })
    await client.callTool('click', { coordinate: [300, 300], target_window_id: 1 })
    const stopped = payload(await client.callTool('record_screen', { action: 'stop' }))
    assert.equal(stopped.reason, 'stop')
    assert.equal(stopped.seconds, 2.5)
    assert.equal(stopped.chapters.length, 2)
    assert.match(stopped.chapters[0].label, /cmd\+n/)
    assert.ok(existsSync(stopped.chapters_path))
    assert.match(readFileSync(stopped.chapters_path, 'utf8'), /^WEBVTT/)
    assert.equal(card(cardDir).recording, null, 'the card no longer says recording')
    assert.equal(payload(await client.callTool('record_screen', { action: 'stop' })).error, 'not_recording')
    assert.deepEqual(readdirSync(dir).length, 2)
  } finally { await client.close() }
})

test('a display recording leaves the credential managers out; their windows are refused', { skip: process.platform !== 'darwin' && 'macOS only' }, async () => {
  const { control, log, recorder } = setup()
  const client = await connectInProcess(createComputerUseServer({ native: fakeNative(), profile: 'full', disableSessionLock: true, operatorControl: control, screenRecorder: recorder, skills: false }))
  try {
    // the sensitive-app gate asks first (approval_required); approved or not, the recorder never records it
    const refused = payload(await client.callTool('record_screen', { action: 'start', target_window_id: 2 }))
    assert.ok(['approval_required', 'recording_refused'].includes(refused.error), refused.error)
    assert.equal(log.length, 0)
    payload(await client.callTool('record_screen', { action: 'start' }))
    const args = log[0].args
    assert.deepEqual(args.slice(2, 4), ['--display', 'main'])
    assert.ok(args.includes('com.apple.Passwords') && args.includes('com.apple.keychainaccess'))
    await client.callTool('record_screen', { action: 'stop' })
  } finally { await client.close() }
})

test('the card\'s Pause pauses the recording and the agent cannot lift it; Resume resumes; Stop ends it', { skip: process.platform !== 'darwin' && 'macOS only' }, async () => {
  const { control, log, recorder } = setup()
  const client = await connectInProcess(createComputerUseServer({ native: fakeNative(), profile: 'full', disableSessionLock: true, operatorControl: control, screenRecorder: recorder, skills: false }))
  try {
    payload(await client.callTool('record_screen', { action: 'start', target_window_id: 1 }))
    control.pause('person')
    await sleep(60)
    assert.deepEqual(log[0].lines, ['pause'])
    assert.equal(payload(await client.callTool('record_screen', { action: 'status' })).paused, 'person')
    assert.equal(payload(await client.callTool('record_screen', { action: 'resume' })).error, 'paused_by_user')
    control.resume('person')
    await sleep(60)
    assert.deepEqual(log[0].lines, ['pause', 'resume'])
    control.stop('person')
    await sleep(80)
    assert.deepEqual(log[0].lines, ['pause', 'resume', 'stop'])
    const status = payload(await client.callTool('record_screen', { action: 'status' }))
    assert.equal(status.recording, false)
    assert.equal(status.last.reason, 'stop')
    assert.ok(status.last.paused_ms >= 30)
    // stopped: no new recording this session
    assert.equal(payload(await client.callTool('record_screen', { action: 'start' })).error, 'stopped_by_user')
  } finally { await client.close() }
})

test('a recorder that cannot record is refused by name', { skip: process.platform !== 'darwin' && 'macOS only' }, async () => {
  const { control, recorder } = setup({ fail: 'screen_recording_denied' })
  const client = await connectInProcess(createComputerUseServer({ native: fakeNative(), profile: 'full', disableSessionLock: true, operatorControl: control, screenRecorder: recorder, skills: false }))
  try {
    const result = await client.callTool('record_screen', { action: 'start' })
    assert.equal(result.isError, true)
    assert.equal(payload(result).error, 'screen_recording_denied')
  } finally { await client.close() }
})
