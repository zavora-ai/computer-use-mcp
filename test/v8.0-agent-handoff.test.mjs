// 8.0 (roadmap H2, H3): one agent hands the desktop to another on the same machine. A record beside the session lock
// says whose turn it is: the agent that offers it is refused until it claims it back, the named agent claims it and
// reads the message, a desktop a live agent owns cannot be taken, and control_status shows it all.
import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtempSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createComputerUseServer } from '../dist/server.js'
import { connectInProcess } from '../dist/client.js'
import { AgentHandOff } from '../dist/session/agent-handoff.js'

const payload = result => result.structuredContent ?? JSON.parse(result.content.find(c => c.type === 'text').text)
const APP = 'com.apple.TextEdit'
function fakeNative() {
  const calls = []
  const win = { windowId: 1, pid: 100, bundleId: APP, title: 'Untitled', bounds: { x: 100, y: 100, width: 800, height: 600 }, isOnScreen: true, isFocused: true, layer: 0 }
  return {
    calls,
    getDisplaySize: () => ({ width: 2560, height: 1440, pixelWidth: 2560, pixelHeight: 1440, scaleFactor: 1 }),
    listDisplays: () => [{ x: 0, y: 0, width: 2560, height: 1440, scaleFactor: 1 }],
    getWindow: id => (id === 1 ? win : null), listWindows: () => [win],
    getFrontmostApp: () => ({ bundleId: APP, displayName: 'TextEdit', pid: 100 }),
    listRunningApps: () => [{ bundleId: APP, displayName: 'TextEdit', pid: 100, isHidden: false }],
    activateApp: () => ({ activated: true }), activateWindow: () => ({ activated: true }),
    mouseMove: () => {}, mouseClick: (...a) => calls.push(['click', a]), keyPress: (...a) => calls.push(['key', a]), typeText: () => {},
    cursorPosition: () => ({ x: 1, y: 1 }), getUserIdleTimeMs: () => 60_000,
    getFocusedElement: () => null, findElement: () => [], isNativeEmergencyStopActive: () => false,
  }
}

test('the record: an offer refuses everyone until claimed; a named offer is only for that name; an exited owner frees it', () => {
  const dir = mkdtempSync(join(tmpdir(), 'handoff-'))
  const path = join(dir, 'lock.handoff.json')
  const alive = new Set([1, 2, 3])
  const a = new AgentHandOff({ path, self: () => ({ pid: 1, session: 'coder' }), alive: pid => alive.has(pid) })
  const b = new AgentHandOff({ path, self: () => ({ pid: 2, session: 'desk', client: 'Claude Desktop' }), alive: pid => alive.has(pid) })
  const c = new AgentHandOff({ path, self: () => ({ pid: 3, session: 'other' }), alive: pid => alive.has(pid) })
  assert.equal(a.refusal('click'), undefined, 'no record: everyone acts')
  assert.equal(a.offer('Claude Desktop', 'Attach the report').ok, true)
  if (process.platform !== 'win32') assert.equal(statSync(path).mode & 0o777, 0o600, 'owner-only (no POSIX modes on Windows)')
  assert.equal(a.refusal('click').error, 'desktop_handed_off')
  assert.equal(b.refusal('click').error, 'desktop_handed_off')
  assert.equal(c.claim(['other']).error, 'handoff_not_for_you')
  const claimed = b.claim(['desk', 'Claude Desktop'])
  assert.deepEqual([claimed.ok, claimed.message], [true, 'Attach the report'])
  assert.equal(b.refusal('click'), undefined, 'the owner acts')
  assert.equal(a.refusal('click').error, 'desktop_handed_off', 'the one that handed it on waits')
  assert.equal(a.claim(['coder']).ok, false, 'a live owner keeps it')
  assert.equal(a.release().ok, false, 'and only it releases it')
  alive.delete(2)
  assert.equal(a.claim(['coder']).ok, true, 'an owner that exited frees it')
  assert.equal(a.release().ok, true)
  assert.equal(c.refusal('click'), undefined, 'released: everyone acts again')
})

test('two servers: hand_off to agent, the other claims, actions follow the turn; control_status shows it', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'handoff-'))
  const lockPath = join(dir, 'session.lock')
  const coderNative = fakeNative(), deskNative = fakeNative()
  const coder = await connectInProcess(createComputerUseServer({ native: coderNative, profile: 'desktop', lockPath, sessionId: 'coder', skills: false }))
  const desk = await connectInProcess(createComputerUseServer({ native: deskNative, profile: 'desktop', lockPath, sessionId: 'desk', skills: false }))
  try {
    const offered = payload(await coder.callTool('hand_off', { to: 'agent', agent: 'desk', message: 'Attach report.pdf to the open email and send it.' }))
    assert.equal(offered.handed_off, true)
    const refused = await coder.callTool('click', { coordinate: [300, 300], target_window_id: 1 })
    assert.equal(payload(refused).error, 'desktop_handed_off')
    assert.equal(coderNative.calls.length, 0)
    const status = payload(await desk.callTool('control_status', {}))
    assert.equal(status.agent_handoff.offered.to, 'desk')
    assert.equal(status.session, 'desk')

    const claimed = payload(await desk.callTool('hand_off', { action: 'claim' }))
    assert.equal(claimed.message, 'Attach report.pdf to the open email and send it.')
    const clicked = await desk.callTool('click', { coordinate: [300, 300], target_window_id: 1 })
    assert.equal(clicked.isError, undefined, JSON.stringify(payload(clicked)))
    assert.equal(payload(await desk.callTool('control_status', {})).agent_handoff.yours, true)

    // the desk agent hands it back to anyone; the coder takes it back
    payload(await desk.callTool('hand_off', { to: 'agent', message: 'Sent.' }))
    const back = payload(await coder.callTool('hand_off', { action: 'claim' }))
    assert.equal(back.message, 'Sent.')
    assert.equal((await coder.callTool('key', { text: 'cmd+s', target_window_id: 1 })).isError, undefined)
    assert.equal(payload(await coder.callTool('hand_off', { action: 'release' })).released, true)
    assert.equal((await desk.callTool('key', { text: 'cmd+s', target_window_id: 1 })).isError, undefined, 'released: both act again')
  } finally { await coder.close(); await desk.close() }
})
