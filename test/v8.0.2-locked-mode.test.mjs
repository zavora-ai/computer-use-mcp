// 8.0.2: lock detection that fails closed, and locked mode (docs/specs/v8/locked-mode.md).
import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtempSync, readFileSync, existsSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const auditDir = mkdtempSync(join(tmpdir(), 'cu-locked-'))
process.env.COMPUTER_USE_AUDIT_LOG = join(auditDir, 'audit.jsonl')
delete process.env.COMPUTER_USE_ALLOW_LOCKED

const { createComputerUseServer } = await import('../dist/server.js')
const { connectInProcess } = await import('../dist/client.js')
const { LockedMode, lockedModeConfig, lockedRoute, readAdminBlock, summaryLine } = await import('../dist/session/locked-mode.js')
const { measuredRoutes, osKey } = await import('../dist/session/locked-routes.js')

test.after(() => rmSync(auditDir, { recursive: true, force: true }))

const noBlock = () => ({ blockedBy: null, warning: null })
const parse = result => result.structuredContent ?? JSON.parse(result.content.find(block => block.type === 'text').text)

function fakeNative(screen) {
  const calls = { hold: 0, release: 0, clipboard: [] }
  const native = {
    getDisplaySize: () => ({ width: 100, height: 100, scaleFactor: 1 }),
    listDisplays: () => [{ width: 100, height: 100, scaleFactor: 1 }],
    listWindows: () => [], getFrontmostApp: () => null, listRunningApps: () => [],
    takeScreenshot: () => ({ base64: 'AAAA', width: 10, height: 10, mimeType: 'image/png', hash: 'h' }),
    readClipboard: () => '', writeClipboard: text => { calls.clipboard.push(text) },
    getSessionState: () => ({ disconnected: false, secureDesktop: false, offConsole: false, backend: 'fake', ...screen }),
    holdDisplayAwake: () => { calls.hold++; return true },
    releaseDisplayAwake: () => { calls.release++ },
  }
  return { native, calls }
}

async function connect(screen, options = {}) {
  const { native, calls } = fakeNative(screen)
  const client = await connectInProcess(createComputerUseServer({
    native, profile: 'full', disableSessionLock: true, skills: false, platform: 'darwin',
    allowLocked: true, lockedModeAdmin: noBlock, elicitApproval: async () => true, ...options,
  }))
  return { client, calls }
}

// ── The flag and the administrator ───────────────────────────────────────

test('locked mode is off without the flag, on with it, and an administrator\'s block wins', () => {
  assert.equal(lockedModeConfig({ env: {}, readBlock: noBlock }).available, false)
  assert.equal(lockedModeConfig({ env: { COMPUTER_USE_ALLOW_LOCKED: 'true' }, readBlock: noBlock }).available, true)
  const blocked = lockedModeConfig({ allowLocked: true, readBlock: () => ({ blockedBy: 'policy says no', warning: null }) })
  assert.equal(blocked.available, false)
  assert.equal(blocked.blockedBy, 'policy says no')
  assert.equal(lockedModeConfig({ allowLocked: true, env: { COMPUTER_USE_LOCKED_MAX_MINUTES: '9999' }, readBlock: noBlock }).maxMinutes, 480)
  assert.equal(lockedModeConfig({ allowLocked: true, env: { COMPUTER_USE_LOCKED_MAX_MINUTES: 'x' }, readBlock: noBlock }).maxMinutes, 60)
})

test('the administrator\'s block is read only from places a user cannot write', () => {
  const plist = '/Library/Managed Preferences/ai.zavora.computer-use-mcp.plist'
  const mac = owner => readAdminBlock('darwin', {
    exists: path => path === plist, stat: () => ({ uid: owner, mode: 0o644 }), user: () => 'ada',
    run: () => ({ status: 0, stdout: 'false\n' }),
  })
  assert.match(mac(0).blockedBy, /AllowLocked = false/)
  assert.equal(mac(501).blockedBy, null, 'a preference file the user owns is not a managed one')

  const win = value => readAdminBlock('win32', { run: () => ({ status: 0, stdout: `\r\n    AllowLocked    REG_DWORD    ${value}\r\n` }) })
  assert.match(win('0x0').blockedBy, /AllowLocked = 0/)
  assert.equal(win('0x1').blockedBy, null)

  const linux = (uid, mode, body) => readAdminBlock('linux', { exists: () => true, stat: () => ({ uid, mode }), read: () => body })
  assert.match(linux(0, 0o644, '{"allow_locked": false}').blockedBy, /allow_locked = false/)
  assert.equal(linux(0, 0o644, '{"allow_locked": true}').blockedBy, null)
  const writable = linux(0, 0o666, '{"allow_locked": false}')
  assert.equal(writable.blockedBy, null)
  assert.match(writable.warning, /ignored/)
  assert.equal(linux(1000, 0o644, '{"allow_locked": false}').blockedBy, null)
})

// ── Routes behind the lock ───────────────────────────────────────────────

test('behind the lock only screen-free work runs, and scripts must address an allowed app', () => {
  const route = (tool, args, extra = {}) => lockedRoute(tool, args, { platform: 'darwin', apps: ['com.apple.mail', 'Numbers'], ...extra })
  assert.equal(route('run_script', { language: 'applescript', script: 'tell application "Mail" to count every mailbox' }).ok, true)
  assert.equal(route('run_script', { language: 'applescript', script: 'tell application "Numbers" to get name of every document' }).ok, true)
  for (const script of [
    'tell application "System Events" to keystroke "a"',
    'tell application "Mail" to activate',
    'tell application "Mail" to send (make new outgoing message)',
    'tell application "Safari" to get URL of document 1',
  ]) {
    const refused = route('run_script', { language: 'applescript', script })
    assert.equal(refused.ok, false, script)
    assert.equal(refused.refusal.error, 'locked_route_unavailable')
  }
  assert.equal(route('filesystem', { mode: 'write', path: '/tmp/x', content: 'x' }).ok, true)
  assert.equal(route('filesystem', { mode: 'delete', path: '/tmp/x' }).ok, false)
  assert.equal(route('write_clipboard', { text: 'x' }).ok, true)
  assert.equal(route('registry', { mode: 'get', path: 'HKCU:\\Software', name: 'x' }, { platform: 'win32' }).ok, true)
  assert.equal(route('registry', { mode: 'set', path: 'HKCU:\\Software', name: 'x', value: '1' }, { platform: 'win32' }).ok, false)
  assert.equal(route('ask_person', { question: 'Send it?' }).ok, true)
  for (const tool of ['click', 'mouse_drag', 'activate_app', 'open_application', 'system_settings', 'hold_key']) {
    assert.equal(route(tool, {}).ok, false, tool)
  }
})

test('screen routes run only where they have been measured, for an allowed app, and never on the lock screen', () => {
  const apps = ['com.apple.mail']
  const unmeasured = lockedRoute('screenshot', { target_app: 'com.apple.mail' }, { platform: 'darwin', apps, app: 'com.apple.mail' })
  assert.equal(unmeasured.ok, false)
  assert.equal(unmeasured.refusal.route, 'window_capture')
  const measured = new Set(['window_capture', 'pid_keys', 'accessibility_actions'])
  assert.equal(lockedRoute('screenshot', { target_app: 'com.apple.mail' }, { platform: 'darwin', apps, app: 'com.apple.mail', measured }).ok, true)
  assert.equal(lockedRoute('screenshot', { full_screen: true }, { platform: 'darwin', apps, app: 'com.apple.mail', measured }).ok, false)
  assert.equal(lockedRoute('screenshot', { target_app: 'com.apple.Safari' }, { platform: 'darwin', apps, app: 'com.apple.Safari', measured }).ok, false)
  const keys = lockedRoute('type', { text: 'hello' }, { platform: 'darwin', apps, app: 'com.apple.mail', measured })
  assert.equal(keys.ok, true)
  assert.equal(keys.args.delivery, 'pid')
  const press = lockedRoute('press_button', { label: 'OK' }, { platform: 'darwin', apps, app: 'com.apple.mail', measured })
  assert.equal(press.args.focus_strategy, 'none')
  assert.equal(lockedRoute('set_value', {}, { platform: 'darwin', apps: ['loginwindow'], app: 'com.apple.loginwindow', measured }).ok, false)
})

test('measured routes are looked up by OS build', () => {
  const table = [{ platform: 'darwin', os: 'darwin-25.2', routes: ['window_capture'], measured: 'docs/reviews/x.md' }]
  assert.deepEqual([...measuredRoutes('darwin', 'darwin-25.2.0', table)], ['window_capture'])
  assert.deepEqual([...measuredRoutes('darwin', 'darwin-25.3.0', table)], [])
  assert.deepEqual([...measuredRoutes('darwin', 'darwin-25.2.0')], [], 'nothing is measured yet')
  assert.equal(osKey('linux', '6.8.0', { XDG_CURRENT_DESKTOP: 'ubuntu:GNOME' }), 'linux-ubuntu')
})

test('a locked run ends at unlock, at its time, or when someone touches the machine, and is told once', () => {
  let now = 1_000_000
  const mode = new LockedMode(lockedModeConfig({ allowLocked: true, readBlock: noBlock }), () => now)
  assert.equal(mode.validateArm({ apps: ['Mail'] }).ok, false)
  assert.equal(mode.validateArm({ task: 'x', apps: [] }).ok, false)
  assert.equal(mode.validateArm({ task: 'x', apps: ['loginwindow'] }).refusal.error, 'locked_app_refused')
  assert.equal(mode.validateArm({ task: 'x', apps: ['Mail'], until_minutes: 61 }).ok, false)
  const value = mode.validateArm({ task: 'File the receipts', apps: ['com.apple.mail'], until_minutes: 30 })
  mode.arm(value, 'local')
  assert.equal(mode.noteScreen(false), undefined, 'unlocked before any lock: nothing ends')
  mode.noteScreen(true)
  mode.record('run_script', 'com.apple.mail', true)
  mode.record('click', undefined, false)
  const ended = mode.noteScreen(false)
  assert.equal(ended.reason, 'unlock')
  assert.equal(ended.actions, 1)
  assert.equal(ended.refused, 1)
  assert.match(summaryLine(ended), /While locked: 1 action in mail · 1 refused/)
  assert.equal(mode.takeUntold().reason, 'unlock')
  assert.equal(mode.takeUntold(), undefined)

  mode.arm(value, 'local')
  mode.noteScreen(true)
  assert.equal(mode.noteScreen(true, true).reason, 'input')
  mode.arm(value, 'local')
  now += 31 * 60_000
  assert.equal(mode.isArmed(), false)
  assert.equal(mode.status().last.reason, 'time')
})

// ── Through the server ───────────────────────────────────────────────────

test('locked_mode is listed only when the operator turned it on and no administrator blocked it', async () => {
  for (const [options, listed] of [[{ allowLocked: false }, false], [{}, true], [{ lockedModeAdmin: () => ({ blockedBy: 'no', warning: null }) }, false]]) {
    const { client } = await connect({ locked: false, signals: [] }, options)
    try {
      const names = (await client.listTools()).map(tool => tool.name)
      assert.equal(names.includes('locked_mode'), listed, JSON.stringify(options))
    } finally { await client.close() }
  }
})

test('armed before the lock, file work goes on behind it, screen work is refused, and the agent hears what ran at unlock', async () => {
  const screen = { locked: false, signals: [] }
  const { client } = await connect(screen)
  const file = join(auditDir, 'behind.txt')
  try {
    await client.listTools()
    const armed = parse(await client.callTool('locked_mode', { action: 'arm', task: 'Write the summary file', apps: ['com.apple.TextEdit'], until_minutes: 20 }))
    assert.equal(armed.armed, true)
    assert.deepEqual(armed.apps, ['com.apple.TextEdit'])

    Object.assign(screen, { locked: true, signals: ['loginwindow_shield'] })
    await new Promise(resolve => setTimeout(resolve, 1100))   // past the one-second reading cache
    const wrote = await client.callTool('filesystem', { mode: 'write', path: file, content: 'done' })
    assert.ok(!wrote.isError, JSON.stringify(parse(wrote)))
    assert.equal(parse(wrote).behind_lock, true)
    assert.equal(readFileSync(file, 'utf8'), 'done')

    const click = await client.callTool('click', { coordinate: [10, 10] })
    assert.equal(click.isError, true)
    assert.equal(parse(click).error, 'locked_route_unavailable')
    const script = await client.callTool('run_script', { language: 'applescript', script: 'tell application "System Events" to keystroke "x"' })
    assert.equal(parse(script).error, 'locked_route_unavailable', 'refused before anything runs')

    const status = parse(await client.callTool('control_status', {}))
    assert.equal(status.screen.locked, true)
    assert.deepEqual(status.screen.signals, ['loginwindow_shield'])
    assert.equal(status.locked_mode.behind_lock, true)

    Object.assign(screen, { locked: false, signals: [] })
    await new Promise(resolve => setTimeout(resolve, 1100))
    const after = parse(await client.callTool('control_status', {}))
    assert.equal(after.unlocked_summary.reason, 'unlock')
    assert.equal(after.unlocked_summary.actions, 1)
    assert.equal(after.unlocked_summary.refused, 2)
    assert.equal(after.locked_mode.armed, false)

    const audit = readFileSync(process.env.COMPUTER_USE_AUDIT_LOG, 'utf8').trim().split('\n').map(line => JSON.parse(line))
    assert.ok(audit.some(record => record.tool === 'filesystem' && record.behind_lock === true), 'the call behind the lock is marked in the audit log')
    assert.ok(audit.some(record => record.tool === 'locked_mode' && record.locked_mode?.action === 'arm'))
  } finally { await client.close() }
})

test('without arming, a locked screen still refuses everything, and arming needs an unlocked screen', async () => {
  const { client } = await connect({ locked: true, signals: ['cgsession'] })
  try {
    const refused = parse(await client.callTool('write_clipboard', { text: 'x' }))
    assert.equal(refused.error, 'screen_locked')
    assert.deepEqual(refused.signals, ['cgsession'], 'the refusal names the signal that saw the lock')
    const arm = parse(await client.callTool('locked_mode', { action: 'arm', task: 'x', apps: ['Mail'] }))
    assert.equal(arm.error, 'locked_mode_needs_unlocked_screen')
  } finally { await client.close() }
})

test('the person saying no, or no way to ask, leaves locked mode off', async () => {
  for (const [options, error] of [[{ elicitApproval: async () => false }, 'locked_mode_declined'], [{ elicitApproval: undefined }, 'locked_mode_needs_consent']]) {
    const { client } = await connect({ locked: false, signals: [] }, options)
    try {
      const arm = parse(await client.callTool('locked_mode', { action: 'arm', task: 'x', apps: ['Mail'] }))
      assert.equal(arm.error, error)
      assert.equal(parse(await client.callTool('locked_mode', {})).armed, false)
    } finally { await client.close() }
  }
})

test('another session cannot work behind a lock this one armed', async () => {
  const screen = { locked: false, signals: [] }
  const { native } = fakeNative(screen)
  const { createSession } = await import('../dist/session.js')
  const session = createSession({ native, profile: 'full', disableSessionLock: true, allowLocked: true, lockedModeAdmin: noBlock, elicitApproval: async () => true, platform: 'darwin', groups: ['locked'] })
  try {
    const armed = parse(await session.dispatch('locked_mode', { action: 'arm', task: 'x', apps: ['Mail'] }, undefined, undefined, { client: { name: 'host-a' } }))
    assert.equal(armed.armed, true)
    screen.locked = true
    await new Promise(resolve => setTimeout(resolve, 1100))
    const other = parse(await session.dispatch('write_clipboard', { text: 'x' }, undefined, undefined, { client: { name: 'host-b' } }))
    assert.equal(other.error, 'locked_mode_other_session')
    const mine = await session.dispatch('write_clipboard', { text: 'y' }, undefined, undefined, { client: { name: 'host-a' } })
    assert.equal(parse(mine).behind_lock, true)
    const forged = parse(await session.dispatch('write_clipboard', { text: 'z' }, undefined, undefined, { client: { name: 'host-b' }, behindLock: true }))
    assert.equal(forged.error, 'locked_mode_other_session', 'a host cannot mark its own call as admitted')
  } finally { session.close() }
})

test('locked_mode {} reports the flag, the block and the screen, and policy_status is unchanged', async () => {
  const { client } = await connect({ locked: false, signals: [] })
  try {
    await client.listTools()   // a checking client validates results once it has the schemas
    const status = parse(await client.callTool('locked_mode', {}))
    assert.equal(status.available, true)
    assert.equal(status.blocked_by, null)
    assert.equal(status.max_minutes, 60)
    assert.deepEqual(status.screen, { locked: false, since: null, signals: [] })
    const policy = await client.callTool('policy_status', {})
    assert.ok(!policy.isError)
    assert.equal(parse(policy).locked_mode, undefined)
  } finally { await client.close() }
})

// ── Lock detection (L1) ──────────────────────────────────────────────────

test('the display is let go when the screen locks, and never held on Linux', async () => {
  const screen = { locked: false, signals: [] }
  const { client, calls } = await connect(screen, { allowLocked: false })
  try {
    await client.callTool('write_clipboard', { text: 'x' })
    assert.equal(calls.hold, 1)
    screen.locked = true
    await new Promise(resolve => setTimeout(resolve, 1100))
    await client.callTool('control_status', {})
    assert.equal(calls.release, 1, 'released at the lock')
    await client.callTool('write_clipboard', { text: 'y' })
    assert.equal(calls.hold, 1, 'not taken again while locked')
  } finally { await client.close() }

  const linux = await connect({ locked: false, signals: [] }, { allowLocked: false, platform: 'linux' })
  try {
    await linux.client.callTool('write_clipboard', { text: 'x' })
    assert.equal(linux.calls.hold, 0)
  } finally { await linux.client.close() }
})

test('a screen that locks during a batch stops it there', async () => {
  const screen = { locked: false, signals: [] }
  const { client, calls } = await connect(screen, { allowLocked: false })
  try {
    setTimeout(() => { Object.assign(screen, { locked: true, signals: ['logind'] }) }, 300)
    const started = Date.now()
    const result = await client.callTool('run_steps', { steps: [
      { tool: 'wait', args: { duration: 2 } },
      { tool: 'write_clipboard', args: { text: 'after the lock' } },
    ] })
    const body = parse(result)
    assert.ok(Date.now() - started < 1800, 'the wait was cut short')
    assert.ok(body.error === 'screen_locked' || body.stopped_by === 'screen_locked', JSON.stringify(body).slice(0, 300))
    assert.ok(!calls.clipboard.includes('after the lock'), 'the step after the lock never ran')
  } finally { await client.close() }
})

test('the agent display is not refused by the person\'s lock', async () => {
  const { native } = fakeNative({ locked: true, signals: ['logind'] })
  const { createSession } = await import('../dist/session.js')
  const session = createSession({ native, profile: 'full', disableSessionLock: true, mode: 'agent_display', platform: 'linux' })
  try {
    const result = await session.dispatch('write_clipboard', { text: 'x' })
    assert.notEqual(parse(result).error, 'screen_locked')
  } finally { session.close() }
})

test('doctor reports locked mode in the policy group', async () => {
  const { client } = await connect({ locked: false, signals: [] })
  try {
    const report = parse(await client.callTool('doctor', {}))
    const check = report.checks.find(entry => entry.id === 'locked_mode')
    assert.equal(check.status, 'pass')
    assert.equal(check.group, 'policy')
    assert.ok(existsSync(process.env.COMPUTER_USE_AUDIT_LOG))
  } finally { await client.close() }
})
