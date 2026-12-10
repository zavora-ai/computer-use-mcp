// 8.0 (roadmap D2): drop_files drops files on a point as if dragged from Finder. The drag source (an AppKit panel on
// macOS) is a fake here; the drag itself is drag_and_drop's gesture, from the panel to the target. Paths are checked
// against the filesystem roots before anything is looked at.
import assert from 'node:assert/strict'
import test from 'node:test'
import { EventEmitter } from 'node:events'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createComputerUseServer } from '../dist/server.js'
import { connectInProcess } from '../dist/client.js'
import { createMacDragSource } from '../dist/session/drag-source.js'

const payload = result => result.structuredContent ?? JSON.parse(result.content.find(c => c.type === 'text').text)
const APP = 'com.apple.mail'

function fakeNative() {
  const calls = []
  const win = { windowId: 1, pid: 100, bundleId: APP, title: 'New Message', bounds: { x: 400, y: 100, width: 900, height: 700 }, isOnScreen: true, isFocused: true, layer: 0 }
  return {
    calls,
    getDisplaySize: () => ({ x: 0, y: 0, width: 2560, height: 1440, pixelWidth: 2560, pixelHeight: 1440, scaleFactor: 1 }),
    listDisplays: () => [{ x: 0, y: 0, width: 2560, height: 1440, scaleFactor: 1 }],
    getWindow: id => (id === 1 ? win : null), listWindows: () => [win],
    getFrontmostApp: () => ({ bundleId: APP, displayName: 'Mail', pid: 100 }),
    listRunningApps: () => [{ bundleId: APP, displayName: 'Mail', pid: 100, isHidden: false }],
    activateApp: () => ({ activated: true }), activateWindow: () => ({ activated: true }),
    mouseMove: () => {}, mouseButton: (...a) => calls.push(['button', a]), mouseDrag: (...a) => calls.push(['drag', a]), mouseClick: () => {},
    keyPress: () => {}, typeText: () => {},
    cursorPosition: () => ({ x: 1, y: 1 }), getUserIdleTimeMs: () => 60_000,
    getFocusedElement: () => null, findElement: () => [], getUiTree: () => null, isNativeEmergencyStopActive: () => false,
  }
}
/** A drag source that ends with `operation` once the press reached its point. */
function fakeSource(native, operation = 'copy') {
  const opened = []
  return {
    opened,
    async open(request) {
      opened.push(request)
      return {
        async ended() {
          const pressed = native.calls.find(c => c[0] === 'button' && c[1][0] === 'press')
          return pressed && Math.abs(pressed[1][1] - request.at[0]) < 2 ? { operation } : undefined
        },
        close() { opened.at(-1).closed = true },
      }
    },
  }
}

test('drop_files: the drag starts on the source panel and ends on the target; the result says what it did', { skip: process.platform !== 'darwin' && 'macOS only' }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'drop-'))
  const file = join(dir, 'invoice.pdf'); writeFileSync(file, 'pdf')
  const native = fakeNative()
  const source = fakeSource(native)
  const client = await connectInProcess(createComputerUseServer({ native, profile: 'full', disableSessionLock: true, skills: false, dragSource: source }))
  try {
    const result = await client.callTool('drop_files', { paths: [file], to: [800, 500], target_window_id: 1, hover_ms: 0 })
    assert.equal(result.isError, undefined, JSON.stringify(payload(result)))
    const body = payload(result)
    assert.deepEqual([body.dropped, body.operation], [1, 'copy'])
    assert.deepEqual(source.opened[0].at, [580, 500], 'the panel goes beside the target')
    assert.deepEqual(source.opened[0].files, [file])
    assert.equal(source.opened[0].closed, true, 'the helper is closed after')
    const buttons = native.calls.filter(c => c[0] === 'button').map(c => c[1])
    assert.deepEqual(buttons, [['press', 580, 500], ['release', 800, 500]])
  } finally { await client.close() }
})

test('drop_files: a target that takes nothing is drop_refused; a missing file and a relative path are refused first', { skip: process.platform !== 'darwin' && 'macOS only' }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'drop-'))
  const file = join(dir, 'a.txt'); writeFileSync(file, 'a')
  const native = fakeNative()
  const client = await connectInProcess(createComputerUseServer({ native, profile: 'full', disableSessionLock: true, skills: false, dragSource: fakeSource(native, 'none') }))
  try {
    assert.equal(payload(await client.callTool('drop_files', { paths: [file], to: [800, 500], target_window_id: 1, hover_ms: 0 })).error, 'drop_refused')
    const before = native.calls.length
    assert.equal(payload(await client.callTool('drop_files', { paths: [join(dir, 'gone.txt')], to: [800, 500] })).error, 'file_not_found')
    assert.equal(payload(await client.callTool('drop_files', { paths: ['relative.txt'], to: [800, 500] })).error, 'invalid_arguments')
    assert.equal(native.calls.length, before, 'nothing moved')
  } finally { await client.close() }
})

test('drop_files: a path outside COMPUTER_USE_FS_ROOTS is refused before it is looked at', { skip: process.platform !== 'darwin' && 'macOS only' }, async () => {
  const inside = mkdtempSync(join(tmpdir(), 'drop-in-'))
  const outside = mkdtempSync(join(tmpdir(), 'drop-out-'))
  const native = fakeNative()
  const previous = process.env.COMPUTER_USE_FS_ROOTS
  process.env.COMPUTER_USE_FS_ROOTS = inside
  const client = await connectInProcess(createComputerUseServer({ native, profile: 'full', disableSessionLock: true, skills: false, dragSource: fakeSource(native) }))
  try {
    const refused = payload(await client.callTool('drop_files', { paths: [join(outside, 'secret.txt')], to: [800, 500] }))
    assert.notEqual(refused.error, 'file_not_found', 'it does not say whether the file exists')
    assert.match(JSON.stringify(refused), /root/i)
  } finally {
    if (previous === undefined) delete process.env.COMPUTER_USE_FS_ROOTS; else process.env.COMPUTER_USE_FS_ROOTS = previous
    await client.close()
  }
})

test('the macOS drag source: waits for ready, passes the files and point, reports the end; an error is named', async () => {
  const spawned = []
  const spawn = script => (file, args) => {
    const child = new EventEmitter(); child.stdout = new EventEmitter(); child.stdin = { write() {}, end() {} }
    child.kill = () => { child.killed = true }
    spawned.push({ file, args, child })
    let at = 0
    for (const event of script) setTimeout(() => child.stdout.emit('data', Buffer.from(JSON.stringify(event) + '\n')), at += 5)
    return child
  }
  const compile = async () => ({ ok: true, path: '/fake/drag' })
  const good = createMacDragSource({ compile, spawn: spawn([{ event: 'ready', frame: {} }, { event: 'dragging', files: 1 }, { event: 'ended', operation: 'copy' }]) })
  const session = await good.open({ files: ['/a b/c.txt'], at: [10.4, 20.6], timeoutMs: 5000 })
  assert.deepEqual(spawned[0].args, ['--files', '/a b/c.txt', '--at', '10,21', '--timeout-ms', '5000'])
  assert.deepEqual(await session.ended(1000), { operation: 'copy' })
  session.close()
  assert.equal(spawned[0].child.killed, true)

  const bad = createMacDragSource({ compile, spawn: spawn([{ event: 'error', code: 'file_not_found', path: '/x' }]) })
  await assert.rejects(bad.open({ files: ['/x'], at: [1, 1], timeoutMs: 1000 }), error => error.code === 'file_not_found' && error.path === '/x')
  const none = createMacDragSource({ compile, spawn: spawn([{ event: 'ready' }, { event: 'timeout', dragging: false }]) })
  assert.equal(await (await none.open({ files: ['/x'], at: [1, 1], timeoutMs: 1000 })).ended(500), undefined)
})
