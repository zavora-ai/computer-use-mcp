// 8.0 (roadmap X): the full doctor. Every check has a group, a settings link where one exists and auto_fix when the fix
// is safe; new checks find who holds the screen and Secure Input; live: true runs a self-test that changes nothing; the
// support bundle leaves out titles, values, other users and the home folder.
import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtempSync, readFileSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { annotateChecks, applyFixes, extraChecks, liveSelfTest, parseConsoleUsers, redactReport, writeBundle } from '../dist/session/doctor-extra.js'
import { createComputerUseServer } from '../dist/server.js'
import { connectInProcess } from '../dist/client.js'

const IOREG = `+-o Root  <class IORegistryEntry, id 0x100000100, retain 34>
    {
      "IOConsoleUsers" = ({"kCGSSessionOnConsoleKey"=Yes,"kCGSSessionUserNameKey"="other","kCGSSessionSecureInputPID"=812,"kCGSSessionIDKey"=258},{"kCGSSessionOnConsoleKey"=No,"kCGSSessionUserNameKey"="me","kCGSSessionIDKey"=257})
    }`

test('who holds the screen and Secure Input, from ioreg', () => {
  assert.deepEqual(parseConsoleUsers(IOREG, 'me'), { onConsole: false, otherOnConsole: true, secureInputPid: 812, secureInputMine: false })
  assert.deepEqual(parseConsoleUsers(IOREG.replace('=Yes', '=No').replace('"kCGSSessionOnConsoleKey"=No,"kCGSSessionUserNameKey"="me"', '"kCGSSessionOnConsoleKey"=Yes,"kCGSSessionUserNameKey"="me"').replace(',"kCGSSessionSecureInputPID"=812', ''), 'me'),
    { onConsole: true, otherOnConsole: false })
})

test('macOS checks: another account on the console fails by name, and no user name is reported', () => {
  const exec = (file, args) => {
    if (file === 'ioreg') return IOREG
    if (file === 'xcode-select') return '/Library/Developer/CommandLineTools\n'
    if (file === 'defaults') return '1\n'
    throw new Error('unexpected ' + file)
  }
  const checks = extraChecks({ platform: 'darwin', exec, me: 'me', listDisplays: () => [{ width: 2560, height: 1440, scaleFactor: 2 }, { width: 1920, height: 1080, scaleFactor: 1 }], session: () => ({ profile: 'desktop', tools: 42, mode: 'foreground' }) })
  const byId = Object.fromEntries(checks.map(c => [c.id, c]))
  assert.equal(byId.console_owner.status, 'fail')
  assert.ok(!JSON.stringify(checks).includes('"other"'), 'the other account is not named')
  assert.equal(byId.secure_input.status, 'warn')
  assert.equal(byId.command_line_tools.status, 'pass')
  assert.equal(byId.stage_manager.status, 'warn')
  assert.match(byId.displays.summary, /2 displays, scale 2 and 1/)
  assert.match(byId.session.summary, /Profile desktop \(42 tools\), foreground mode/)
})

test('every check has a group; a failing permission has its pane and auto_fix; fix opens each pane once', () => {
  const annotated = annotateChecks([
    { id: 'display_capture', status: 'fail', summary: 'denied' },
    { id: 'accessibility', status: 'pass', summary: 'ok' },
    { id: 'automation', status: 'warn', summary: 'not yet' },
    { id: 'something_new', status: 'pass', summary: 'x' },
  ], 'darwin')
  assert.deepEqual(annotated.map(c => c.group), ['permissions', 'permissions', 'permissions', 'host'])
  assert.equal(annotated[0].auto_fix, true)
  assert.match(annotated[0].link, /Privacy_ScreenCapture/)
  assert.equal(annotated[1].auto_fix, undefined, 'a passing check is not fixed')
  const opened = []
  const fixed = applyFixes(annotated, 'darwin', (file, args) => { opened.push([file, ...args]); return '' })
  assert.deepEqual(fixed.map(f => f.id), ['display_capture', 'automation'])
  assert.deepEqual(opened.map(o => o[0]), ['open', 'open'])
})

test('the live self-test captures, reads and checks the card without input; input is left to the live script', async () => {
  const checks = await liveSelfTest({
    capture: async () => ({ ok: true, detail: '1280x720', imagePath: '/tmp/x.png' }),
    ocr: async () => ({ lines: 12 }),
    accessibility: async () => ({ ok: true, detail: '4 top-level elements' }),
    card: () => ({ enabled: true, launched: false }),
  })
  assert.deepEqual(checks.map(c => [c.id, c.status]), [['live_capture', 'pass'], ['live_ocr', 'pass'], ['live_accessibility', 'pass'], ['live_card', 'warn'], ['live_input', 'skip']])
})

test('the bundle: titles, values and the home folder are taken out; the file is owner-only', () => {
  const home = '/Users/someone'
  const redacted = redactReport({ checks: [{ id: 'x', details: { title: 'Bank statement', path: `${home}/secret.txt`, note: `see ${home}/Library` } }] }, '/opt/pkg', home)
  assert.deepEqual(redacted.checks[0].details, { title: '<redacted>', path: '<redacted>', note: 'see ~/Library' })
  const dir = mkdtempSync(join(tmpdir(), 'bundle-'))
  const file = writeBundle({ ok: true }, '/opt/pkg', dir)
  if (process.platform !== 'win32') assert.equal(statSync(file).mode & 0o777, 0o600, 'owner-only (no POSIX modes on Windows)')
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), { ok: true })
})

test('doctor through the server: groups on every check and the new options are accepted', async () => {
  const native = { getDisplaySize: () => ({ width: 100, height: 100, scaleFactor: 1 }), listDisplays: () => [{ width: 100, height: 100, scaleFactor: 1 }], listWindows: () => [], getFrontmostApp: () => null, listRunningApps: () => [],
    takeScreenshot: () => ({ base64: 'AAAA', width: 10, height: 10, mimeType: 'image/png', hash: 'h' }), readClipboard: () => '', writeClipboard: () => {} }
  const client = await connectInProcess(createComputerUseServer({ native, profile: 'desktop', disableSessionLock: true, skills: false }))
  try {
    const result = JSON.parse((await client.callTool('doctor', { include_remediation: false })).content[0].text)
    assert.ok(result.checks.length > 5)
    assert.ok(result.checks.every(check => typeof check.group === 'string'), 'every check has a group')
    assert.ok(result.checks.some(check => check.id === 'session'))
  } finally { await client.close() }
})
