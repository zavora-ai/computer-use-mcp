// 8.0 (docs/specs/v8/desktop-extras.md): the desktop extras, against fakes. The machine's state on the status card,
// opening files and links, default apps, the clipboard beyond text, notifications, status icons, the keyboard input
// source and the sound devices. Nothing here changes the person's settings, clipboard or notifications.
import assert from 'node:assert/strict'
import test from 'node:test'
import { chmodSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { alertAdvice, machineAlerts, readMachine } from '../dist/session/machine-status.js'
import {
  canonicalChoice, findOption, parseGnomeSources, parseKdeLayouts, parsePactlDevices, parseWindowsDevices, settingsBackend,
} from '../dist/session/system-settings.js'
import { candidatesFromCache, defaultAppsBackend, mimeForExtension, parseAppType, resolveApp } from '../dist/session/default-apps.js'
import { allowedSchemes, classifyOpen, openCommand, runsCode } from '../dist/session/open-path.js'
import { pathsFromUriList, pngSize, windowsWriteScript } from '../dist/session/clipboard-extra.js'
import { gvariantText, listNotifications, notificationTarget, redactNotification } from '../dist/session/notifications.js'
import { findStatusItem, macStatusItems, parseDbusMenu, parseSniList, sniProperty } from '../dist/session/status-items.js'
import { backgroundRoute } from '../dist/session/background-mode.js'
import { callMutates, getToolMeta, toolAvailableOn, toolInProfile } from '../dist/tool-catalog.js'
import { REFUSALS } from '../dist/session/contract.js'
import { lookupToolGuide } from '../dist/session/tool-guide.js'
import { createSession } from '../dist/session.js'

const scratch = () => mkdtempSync(join(tmpdir(), 'cu-desktop-extras-'))
const done = (stdout = '') => ({ stdout, stderr: '', code: 0, timedOut: false })
const body = result => JSON.parse(result.content.find(c => c.type === 'text').text)
const GB = 1024 ** 3

// ── The machine on the status card ──────────────────────────────────────────────────────────────────────────────

test('machine alerts: battery, disk, network, heat and memory, critical first, with labels and meters for the card', () => {
  const base = { at: 0, battery: null, disk: { free_bytes: 200 * GB, total_bytes: 500 * GB, used_percent: 60 }, network: { online: true }, thermal: 'nominal', memory: 'normal' }
  assert.deepEqual(machineAlerts(base), [])
  const low = machineAlerts({ ...base, battery: { percent: 18, charging: false, on_battery: true, minutes_left: 40 } })
  assert.equal(low[0].kind, 'battery')
  assert.equal(low[0].level, 'warn')
  assert.equal(low[0].short, 'Battery 18%')
  assert.equal(low[0].meter, 0.18, 'the card draws the battery to its charge')
  assert.equal(machineAlerts({ ...base, battery: { percent: 8, charging: false, on_battery: true, minutes_left: 9 } })[0].level, 'critical')
  assert.deepEqual(machineAlerts({ ...base, battery: { percent: 8, charging: true, on_battery: false, minutes_left: null } }), [], 'charging is fine')
  const mixed = machineAlerts({ ...base, disk: { free_bytes: 3 * GB, total_bytes: 500 * GB, used_percent: 99 }, memory: 'warn', network: { online: false } })
  assert.deepEqual(new Set(mixed.map(alert => alert.kind)), new Set(['disk', 'network', 'memory']))
  assert.equal(mixed[0].level, 'critical', 'critical first')
  assert.deepEqual(mixed.map(alert => alert.short), ['Disk 99% full', 'Offline', 'Memory low'], 'plain words on the card; the detail is the tooltip')
  assert.equal(mixed[0].meter, 0.99)
  assert.match(mixed[0].text, /3\.0 GB free/)
  const countdown = machineAlerts({ ...base, network: { online: false } }, { wifiBackOnAt: 30_000, now: 0 })
  assert.equal(countdown[0].short, 'Wi-Fi back in 30 s')
  for (const alert of mixed) assert.ok(alertAdvice(alert).length > 10)
})

test('readMachine reads the disk and network without a native module, and Linux battery and memory from /sys and /proc', () => {
  const reading = readMachine({
    platform: 'linux', home: '/home/ada',
    statfs: () => ({ bavail: 10, bsize: GB, blocks: 100 }),
    interfaces: () => ({ lo: [{ internal: true, family: 'IPv4' }], wlan0: [{ internal: false, family: 'IPv4' }] }),
    listDir: () => ['BAT0', 'AC'],
    readText: path => path.endsWith('BAT0/type') ? 'Battery' : path.endsWith('BAT0/capacity') ? '15' : path.endsWith('BAT0/status') ? 'Discharging'
      : path === '/proc/meminfo' ? 'MemTotal: 16000000 kB\nMemAvailable: 400000 kB\n' : null,
  })
  assert.equal(reading.disk.free_bytes, 10 * GB)
  assert.equal(reading.network.online, true)
  assert.equal(reading.battery.percent, 15)
  assert.equal(reading.battery.on_battery, true)
  assert.equal(reading.memory, 'critical')
})

// ── system_settings: input source, sound devices ────────────────────────────────────────────────────────────────

test('options are found by id or name, and the read reports input sources by id and devices by name', () => {
  const options = [{ id: 'com.apple.keylayout.ABC', name: 'ABC' }, { id: 'com.apple.keylayout.German', name: 'German' }]
  assert.equal(findOption(options, 'german').id, 'com.apple.keylayout.German')
  assert.equal(findOption(options, 'com.apple.keylayout.ABC').name, 'ABC')
  assert.equal(findOption(options, 'French'), undefined)
  assert.equal(canonicalChoice('input_source', options[1]), 'com.apple.keylayout.German')
  assert.equal(canonicalChoice('output_device', { id: 'uid-1', name: 'Speakers' }), 'Speakers')
})

test('the Linux and Windows readers parse input sources and sound devices', () => {
  assert.deepEqual(parseGnomeSources("[('xkb', 'us'), ('ibus', 'mozc-jp')]"), [{ id: 'xkb:us', name: 'us' }, { id: 'ibus:mozc-jp', name: 'mozc-jp' }])
  assert.deepEqual(parseKdeLayouts("([('us', '', 'English (US)'), ('de', 'nodeadkeys', 'German')],)"), [{ id: 'us', name: 'English (US)' }, { id: 'de(nodeadkeys)', name: 'German' }])
  const sinks = 'Sink #45\n\tState: RUNNING\n\tName: alsa_output.pci.analog-stereo\n\tDescription: Built-in Audio Analog Stereo\n\nSink #46\n\tName: bluez_output.AA\n\tDescription: Headphones\n'
  assert.deepEqual(parsePactlDevices(sinks), [{ id: 'alsa_output.pci.analog-stereo', name: 'Built-in Audio Analog Stereo' }, { id: 'bluez_output.AA', name: 'Headphones' }])
  assert.deepEqual(parsePactlDevices('Source #1\n\tName: alsa_output.pci.analog-stereo.monitor\n\tDescription: Monitor\n'), [], 'monitors of outputs are left out')
  assert.deepEqual(parseWindowsDevices(['{0.0.0.00000000}.{a}\tSpeakers (Realtek)', 'bad']), [{ id: '{0.0.0.00000000}.{a}', name: 'Speakers (Realtek)' }])
})

test('macOS: input source and sound devices come from the native module, with options and what cannot change', async () => {
  const spawn = async (cmd, args) => cmd === 'networksetup' ? done('Hardware Port: Wi-Fi\nDevice: en0\n')
    : cmd === 'osascript' && args[0] === '-l' ? done(JSON.stringify({ volume: 0, muted: true, dark: false, wallpapers: [] })) : done()
  const native = {
    inputSources: () => ({ current: { id: 'com.apple.keylayout.ABC', name: 'ABC' }, sources: [{ id: 'com.apple.keylayout.ABC', name: 'ABC' }] }),
    audioDevices: () => ({ output: [{ id: 'spk', name: 'Speakers' }, { id: 'lg', name: 'LG' }], input: [], default_output: 'spk', default_input: null, input_volume: null, input_mute: null }),
  }
  const state = await settingsBackend('darwin', { spawn, native }).read()
  assert.equal(state.values.input_source, 'com.apple.keylayout.ABC')
  assert.equal(state.values.output_device, 'Speakers')
  assert.deepEqual(state.options.output_device.map(d => d.name), ['Speakers', 'LG'])
  for (const setting of ['input_device', 'input_volume', 'input_mute']) assert.ok(state.unsupported.some(u => u.setting === setting), setting)
  assert.ok(!state.can.includes('input_volume'))
  assert.ok(state.can.includes('output_device'))
})

test('system_settings: an output device that is not one of the options is refused before anything changes', async () => {
  process.env.COMPUTER_USE_STATUS_CARD = 'false'
  const set = []
  const spawn = async (cmd, args) => cmd === 'networksetup' ? done('Hardware Port: Wi-Fi\nDevice: en0\n')
    : cmd === 'osascript' && args[0] === '-l' ? done(JSON.stringify({ volume: 0, muted: true, dark: false, wallpapers: [] })) : done()
  const native = {
    getDisplaySize: () => ({ width: 1280, height: 800, pixelWidth: 1280, pixelHeight: 800, scaleFactor: 1 }),
    getFrontmostApp: () => ({ bundleId: 'com.apple.finder', pid: 10 }), listRunningApps: () => [], getUserIdleTimeMs: () => 60_000,
    audioDevices: () => ({ output: [{ id: 'spk', name: 'Speakers' }], input: [], default_output: 'spk', default_input: null, input_volume: null, input_mute: null }),
    setDefaultAudioDevice: (...args) => { set.push(args); return { ok: true } },
  }
  const session = createSession({ native, macosHelper: null, profile: 'full', platform: 'darwin', spawnBounded: spawn })
  try {
    const refused = body(await session.dispatch('system_settings', { action: 'set', output_device: 'Headphones' }))
    assert.equal(refused.error, 'option_not_found')
    assert.deepEqual(refused.options, [{ id: 'spk', name: 'Speakers' }])
    assert.deepEqual(set, [])
  } finally {
    session.close()
    delete process.env.COMPUTER_USE_STATUS_CARD
  }
})

// ── Default apps ────────────────────────────────────────────────────────────────────────────────────────────────

test('default_app: a change that lands after macOS stops answering is verified and can be undone (macOS 27.2)', async () => {
  process.env.COMPUTER_USE_STATUS_CARD = 'false'
  let current = 'com.apple.TextEdit'
  let reads = 0
  const app = id => ({ id, name: id.split('.').pop(), path: `/Applications/${id}.app` })
  const native = {
    getDisplaySize: () => ({ width: 1280, height: 800, pixelWidth: 1280, pixelHeight: 800, scaleFactor: 1 }),
    getFrontmostApp: () => ({ bundleId: 'com.apple.finder', pid: 10 }), listRunningApps: () => [], getUserIdleTimeMs: () => 60_000,
    defaultApp: (kind, value) => { reads++; return { type: 'public.json', app: app(current), candidates: [app('com.apple.TextEdit'), app('com.microsoft.VSCode')] } },
    // Measured on macOS 27.2: no answer within the wait, and the change lands a moment later.
    setDefaultAppAsync: async (kind, value, bundleId) => { setTimeout(() => { current = bundleId }, 700); return { ok: false, error: 'timeout' } },
  }
  const session = createSession({ native, macosHelper: null, profile: 'full', platform: 'darwin', spawnBounded: async () => done() })
  try {
    const set = body(await session.dispatch('system_settings', { action: 'default_app', type: 'json', app: 'com.microsoft.VSCode' }))
    assert.equal(set.result, 'verified', JSON.stringify(set))
    assert.equal(set.now.id, 'com.microsoft.VSCode')
    assert.ok(reads > 2, 'it read again after the timeout')
    const undone = body(await session.dispatch('system_settings', { action: 'undo' }))
    assert.equal(undone.error, undefined, JSON.stringify(undone))
    assert.equal(current, 'com.apple.TextEdit', 'undo put the first app back')
  } finally {
    session.close()
    delete process.env.COMPUTER_USE_STATUS_CARD
  }
})

test('default_app types: an extension, a UTI, a MIME type, a scheme, the browser and mail', () => {
  assert.deepEqual(parseAppType('pdf'), { kind: 'ext', value: 'pdf' })
  assert.deepEqual(parseAppType('.PDF'), { kind: 'ext', value: 'pdf' })
  assert.deepEqual(parseAppType('com.adobe.pdf'), { kind: 'uti', value: 'com.adobe.pdf' })
  assert.deepEqual(parseAppType('application/pdf'), { kind: 'mime', value: 'application/pdf' })
  assert.deepEqual(parseAppType('mailto:'), { kind: 'scheme', value: 'mailto' })
  assert.deepEqual(parseAppType('https://'), { kind: 'scheme', value: 'https', browser: true })
  assert.deepEqual(parseAppType('browser'), { kind: 'scheme', value: 'https', browser: true })
  assert.deepEqual(parseAppType('email'), { kind: 'scheme', value: 'mailto' })
  assert.equal(parseAppType('two words'), null)
  const read = { type: 'com.adobe.pdf', app: null, candidates: [{ id: 'com.apple.Preview', name: 'Preview' }, { id: 'com.google.Chrome', name: 'Google Chrome' }] }
  assert.equal(resolveApp(read, 'google chrome'), 'com.google.Chrome')
  assert.equal(resolveApp(read, 'com.other.App'), 'com.other.App')
})

test('Linux default apps: the MIME type from globs2, the candidates from mimeinfo.cache, xdg-mime to set', async () => {
  const files = {
    '/usr/share/mime/globs2': '50:application/pdf:*.pdf\n60:application/x-pdf-better:*.pdf\n',
    '/usr/share/applications/mimeinfo.cache': '[MIME Cache]\napplication/x-pdf-better=org.gnome.Evince.desktop;okular.desktop;\n',
  }
  const readText = path => files[path] ?? null
  assert.equal(mimeForExtension('pdf', readText), 'application/x-pdf-better', 'the heaviest glob wins')
  assert.equal(mimeForExtension('zzz', readText), null)
  assert.deepEqual(candidatesFromCache('application/x-pdf-better', [files['/usr/share/applications/mimeinfo.cache'], null]), ['org.gnome.Evince.desktop', 'okular.desktop'])
  const calls = []
  const spawn = async (cmd, args) => { calls.push([cmd, ...args]); return done(cmd === 'xdg-mime' && args[0] === 'query' ? 'org.gnome.Evince.desktop\n' : '') }
  const backend = defaultAppsBackend({ platform: 'linux', spawn, env: { XDG_DATA_DIRS: '/usr/share', XDG_DATA_HOME: '/nowhere' }, readText })
  const read = await backend.read(parseAppType('pdf'))
  assert.equal(read.app.id, 'org.gnome.Evince.desktop')
  assert.equal(read.candidates.length, 2)
  assert.deepEqual(await backend.set(parseAppType('pdf'), 'okular'), { ok: true, via: 'xdg-mime' })
  assert.deepEqual(calls.at(-1), ['xdg-mime', 'default', 'okular.desktop', 'application/x-pdf-better'])
  await backend.set(parseAppType('browser'), 'firefox.desktop')
  assert.deepEqual(calls.at(-1), ['xdg-settings', 'set', 'default-web-browser', 'firefox.desktop'])
  assert.match((await backend.set(parseAppType('pdf'), 'bad name; rm')).error, /desktop id/)
})

test('Windows default apps are read only: a change names where the person makes it', () => {
  const backend = defaultAppsBackend({ platform: 'win32', spawn: async () => done('{}') })
  assert.equal(backend.set, undefined)
  assert.match(backend.setUnsupported, /only the person/)
})

test('default_app without app only reads (not a change), with app it changes; background mode refuses a new browser', () => {
  assert.equal(callMutates('system_settings', { action: 'default_app', type: 'pdf' }), false)
  assert.equal(callMutates('system_settings', { action: 'default_app', type: 'pdf', app: 'com.apple.Preview' }), true)
  assert.equal(backgroundRoute('system_settings', { action: 'default_app', type: 'pdf', app: 'com.apple.Preview' }, 'darwin').ok, true)
  assert.equal(backgroundRoute('system_settings', { action: 'default_app', type: 'browser', app: 'com.apple.Safari' }, 'darwin').ok, false)
  assert.equal(backgroundRoute('system_settings', { action: 'set', input_source: 'ABC' }, 'darwin').ok, false, 'the input source is the person\'s keyboard too')
  assert.equal(backgroundRoute('system_settings', { action: 'set', output_device: 'LG' }, 'darwin').ok, true)
})

// ── Opening files and links ─────────────────────────────────────────────────────────────────────────────────────

test('open_application path: links by scheme, file URLs and Windows drives as paths, unknown schemes refused', () => {
  assert.deepEqual(classifyOpen('https://example.com/a'), { kind: 'url', url: 'https://example.com/a', scheme: 'https' })
  assert.equal(classifyOpen('mailto:ada@example.com').kind, 'url')
  assert.equal(classifyOpen('zoommtg://zoom.us/join?confno=1').kind, 'refused')
  assert.equal(classifyOpen('zoommtg://x', { COMPUTER_USE_OPEN_SCHEMES: 'zoommtg' }).kind, 'url')
  assert.deepEqual(classifyOpen('file:///tmp/a%20b.pdf', {}, 'darwin'), { kind: 'file', path: '/tmp/a b.pdf' })
  assert.deepEqual(classifyOpen('file:///C:/Users/ada/a%20b.pdf', {}, 'win32'), { kind: 'file', path: 'C:\\Users\\ada\\a b.pdf' })
  assert.deepEqual(classifyOpen('file://server/share/a.pdf', {}, 'win32'), { kind: 'file', path: '\\\\server\\share\\a.pdf' })
  assert.equal(classifyOpen('file:///tmp/a.pdf', {}, 'win32').kind, 'refused', 'no drive on Windows')
  assert.equal(classifyOpen('file://server/share/a.pdf', {}, 'linux').kind, 'refused', 'another host is not a local file')
  assert.equal(classifyOpen('file:///tmp/a%2Fb.pdf', {}, 'linux').kind, 'refused', 'an encoded slash')
  assert.deepEqual(classifyOpen('C:\\Users\\ada\\report.pdf'), { kind: 'file', path: 'C:\\Users\\ada\\report.pdf' })
  assert.equal(classifyOpen('javascript:alert(1)').kind, 'refused')
  assert.ok(allowedSchemes({}).includes('ms-settings'))
})

test('open_application path: what would run code is refused, documents and folders are not', () => {
  for (const file of ['setup.exe', 'run.command', 'x.sh', 'Tool.app', 'a.ps1', 'b.lnk', 'c.desktop', 'd.webloc', 'e.reg', 'f.jar']) {
    assert.ok(runsCode(`/tmp/${file}`, 0o644, file.endsWith('.app'), 'darwin'), file)
  }
  assert.equal(runsCode('/tmp/report.pdf', 0o755, false, 'darwin'), null, 'an executable bit on a document is common and harmless')
  assert.ok(runsCode('/tmp/script', 0o755, false, 'linux'), 'an executable with no extension runs')
  assert.equal(runsCode('/tmp/Folder', 0o755, true, 'darwin'), null)
  assert.equal(runsCode('C:\\x\\notes', 0o755, false, 'win32'), null)
})

test('open_application path: the command per OS, the app by bundle id or name', () => {
  const quote = value => `'${value}'`
  assert.deepEqual(openCommand('/tmp/a.pdf', undefined, 'darwin', quote), { command: '/usr/bin/open', args: ['/tmp/a.pdf'] })
  assert.deepEqual(openCommand('/tmp/a.pdf', 'com.apple.Preview', 'darwin', quote).args, ['-b', 'com.apple.Preview', '/tmp/a.pdf'])
  assert.deepEqual(openCommand('/tmp/a.pdf', 'Preview', 'darwin', quote).args, ['-a', 'Preview', '/tmp/a.pdf'])
  assert.deepEqual(openCommand('/tmp/a.pdf', undefined, 'linux', quote), { command: 'xdg-open', args: ['/tmp/a.pdf'] })
  assert.deepEqual(openCommand('/tmp/a.pdf', 'org.gnome.Evince.desktop', 'linux', quote), { command: 'gtk-launch', args: ['org.gnome.Evince', '/tmp/a.pdf'] })
  const windows = openCommand('C:\\a.pdf', undefined, 'win32', quote)
  assert.equal(windows.command, 'powershell.exe')
  assert.ok(windows.args.includes('-EncodedCommand'))
  assert.match(Buffer.from(windows.args.at(-1), 'base64').toString('utf16le'), /Start-Process -FilePath 'C:\\a\.pdf'/)
})

test('open_application path: a session refuses a script and an unknown scheme, and opens a document with the system', async () => {
  process.env.COMPUTER_USE_STATUS_CARD = 'false'
  const dir = scratch()
  const script = join(dir, 'run.sh')
  writeFileSync(script, 'echo hi')
  chmodSync(script, 0o755)
  const doc = join(dir, 'notes.txt')
  writeFileSync(doc, 'hi')
  const calls = []
  const spawn = async (cmd, args) => { calls.push([cmd, ...args]); return done() }
  const native = {
    getDisplaySize: () => ({ width: 1280, height: 800, pixelWidth: 1280, pixelHeight: 800, scaleFactor: 1 }),
    getFrontmostApp: () => ({ bundleId: 'com.apple.TextEdit', pid: 10 }), listRunningApps: () => [], getUserIdleTimeMs: () => 60_000,
    defaultApp: () => ({ type: 'public.plain-text', app: { id: 'com.apple.TextEdit', name: 'TextEdit' }, candidates: [] }),
  }
  const session = createSession({ native, macosHelper: null, profile: 'full', platform: 'darwin', spawnBounded: spawn })
  try {
    assert.equal(body(await session.dispatch('open_application', { path: script })).error, 'would_run_code')
    assert.equal(body(await session.dispatch('open_application', { path: 'vscode://extension/x' })).error, 'scheme_refused')
    assert.equal(body(await session.dispatch('open_application', { path: join(dir, 'missing.pdf') })).error, 'file_not_found')
    assert.deepEqual(calls, [], 'nothing was opened')
    const opened = body(await session.dispatch('open_application', { path: doc }))
    assert.equal(opened.opened, doc)
    assert.equal(opened.opened_with, 'com.apple.TextEdit')
    assert.deepEqual(calls.at(-1), ['/usr/bin/open', doc])
  } finally {
    session.close()
    delete process.env.COMPUTER_USE_STATUS_CARD
  }
})

// ── The clipboard beyond text ───────────────────────────────────────────────────────────────────────────────────

test('clipboard: PNG size from its header, file paths from a uri-list, Windows paths quoted for PowerShell', () => {
  const png = Buffer.alloc(24)
  Buffer.from([0x89, 0x50, 0x4e, 0x47]).copy(png, 0)
  png.writeUInt32BE(640, 16)
  png.writeUInt32BE(480, 20)
  assert.deepEqual(pngSize(png), { width: 640, height: 480 })
  assert.equal(pngSize(Buffer.from('not a png at all, really not')), null)
  assert.deepEqual(pathsFromUriList('# comment\r\nfile:///home/ada/A%20B.pdf\r\nhttps://x\r\nfile:///tmp/c\n'), ['/home/ada/A B.pdf', '/tmp/c'])
  assert.match(windowsWriteScript('files', ["C:\\it's.txt"]), /\[void\]\$c\.Add\('C:\\it''s\.txt'\)/)
})

test('write_clipboard takes exactly one of text, image or files, and checks the paths', async () => {
  process.env.COMPUTER_USE_STATUS_CARD = 'false'
  const calls = []
  const spawn = async (cmd, args) => { calls.push([cmd, ...args]); return done('{"ok":true}') }
  const native = {
    getDisplaySize: () => ({ width: 1280, height: 800, pixelWidth: 1280, pixelHeight: 800, scaleFactor: 1 }),
    getFrontmostApp: () => ({ bundleId: 'com.apple.finder', pid: 10 }), listRunningApps: () => [], getUserIdleTimeMs: () => 60_000,
  }
  const session = createSession({ native, macosHelper: null, profile: 'full', platform: 'darwin', spawnBounded: spawn })
  try {
    assert.equal(body(await session.dispatch('write_clipboard', { text: 'a', files: ['/tmp'] })).error, 'invalid_arguments')
    assert.equal(body(await session.dispatch('write_clipboard', { files: [join(scratch(), 'none.txt')] })).error, 'file_not_found')
    const notImage = join(scratch(), 'a.txt')
    writeFileSync(notImage, 'x')
    assert.equal(body(await session.dispatch('write_clipboard', { image: notImage })).error, 'not_an_image')
    assert.deepEqual(calls, [])
  } finally {
    session.close()
    delete process.env.COMPUTER_USE_STATUS_CARD
  }
})

// ── Notifications ───────────────────────────────────────────────────────────────────────────────────────────────

test('notifications: a code in one that talks about a code is hidden; others are left alone', () => {
  const code = redactNotification({ title: 'Bank', body: 'Your verification code is 482913. It expires in 10 minutes.' })
  assert.equal(code.body, 'Your verification code is ••••. It expires in 10 minutes.')
  assert.equal(code.redacted, true)
  assert.equal(redactNotification({ title: 'Google', body: 'G-123456 is your Google verification code' }).body, '•••• is your Google verification code')
  assert.equal(redactNotification({ title: 'Login', body: 'Use 482 913 to sign in' }).body, 'Use •••• to sign in')
  const plain = redactNotification({ title: 'Calendar', body: 'Meeting at 1500 in room 2024' })
  assert.equal(plain.body, 'Meeting at 1500 in room 2024')
  assert.equal(plain.redacted, undefined)
  const listed = listNotifications([{ id: null, kind: 'banner', app: 'Mail', title: 'Hi', subtitle: null, body: 'x', actions: ['Close'], frame: null }])
  assert.equal(listed[0].id, '#0')
  assert.deepEqual(notificationTarget('#3'), { id: '', index: 3 })
  assert.deepEqual(notificationTarget('ABC-123'), { id: 'ABC-123', index: null })
  assert.equal(gvariantText("it's"), "'it\\'s'")
})

test('notification: list on macOS through the native module, hidden codes, and press by button', async () => {
  process.env.COMPUTER_USE_STATUS_CARD = 'false'
  const acted = []
  let showing = [{ id: 'U1', kind: 'banner', app: 'Messages', title: 'Bank', subtitle: null, body: 'Your code is 123456', actions: ['Show', 'Close'], frame: null }]
  const native = {
    getDisplaySize: () => ({ width: 1280, height: 800, pixelWidth: 1280, pixelHeight: 800, scaleFactor: 1 }),
    getFrontmostApp: () => ({ bundleId: 'com.apple.finder', pid: 10 }), listRunningApps: () => [], getUserIdleTimeMs: () => 60_000,
    notificationsAsync: async () => ({ notifications: showing }),
    notificationActAsync: async (id, index, action) => { acted.push([id, index, action]); showing = []; return { done: true } },
  }
  const session = createSession({ native, macosHelper: null, profile: 'full', platform: 'darwin', spawnBounded: async () => done() })
  try {
    const listed = body(await session.dispatch('notification', { action: 'list' }))
    assert.equal(listed.notifications[0].body, 'Your code is ••••')
    assert.ok(listed.redacted)
    assert.ok(listed.untrusted)
    const missing = body(await session.dispatch('notification', { action: 'dismiss', id: 'nope' }))
    assert.equal(missing.error, 'notification_not_found')
    const dismissed = body(await session.dispatch('notification', { action: 'dismiss', id: 'U1' }))
    assert.deepEqual(acted, [['U1', null, 'Close']])
    assert.equal(dismissed.gone, true)
    assert.equal(dismissed.dismissed.body, 'Your code is ••••')
  } finally {
    session.close()
    delete process.env.COMPUTER_USE_STATUS_CARD
  }
})

test('notification exists on every OS now; list is a read; Windows and Linux refuse to read others\' notifications', async () => {
  for (const platform of ['darwin', 'win32', 'linux']) assert.ok(toolAvailableOn('notification', platform), platform)
  assert.equal(callMutates('notification', { action: 'list' }), false)
  assert.equal(callMutates('notification', {}), true, 'send is the default')
  assert.equal(backgroundRoute('notification', { action: 'open', id: 'x' }, 'darwin').ok, false)
  assert.equal(backgroundRoute('notification', { action: 'dismiss', id: 'x' }, 'darwin').ok, true)
  process.env.COMPUTER_USE_STATUS_CARD = 'false'
  const native = { getDisplaySize: () => ({ width: 1, height: 1, pixelWidth: 1, pixelHeight: 1, scaleFactor: 1 }), getFrontmostApp: () => null, listRunningApps: () => [], getUserIdleTimeMs: () => 60_000 }
  const session = createSession({ native, macosHelper: null, profile: 'full', platform: 'linux', spawnBounded: async () => done() })
  try {
    assert.equal(body(await session.dispatch('notification', { action: 'list' })).error, 'notifications_unsupported')
  } finally {
    session.close()
    delete process.env.COMPUTER_USE_STATUS_CARD
  }
})

// ── Status icons ────────────────────────────────────────────────────────────────────────────────────────────────

test('status items: macOS ids, finding one by id or name, Linux SNI and dbusmenu replies', () => {
  const items = macStatusItems([
    { pid: 1, app: 'com.apple.controlcenter', app_name: 'Control Center', index: 0, name: 'Wi-Fi', value: null, id: 'com.apple.menuextra.wifi', frame: null },
    { pid: 2, app: 'com.getdropbox.dropbox', app_name: 'Dropbox', index: 0, name: 'Dropbox', value: null, id: null, frame: null },
    { pid: 3, app: 'com.example.two', app_name: 'Two', index: 0, name: 'Sync', value: null, id: null, frame: null },
    { pid: 4, app: 'com.example.three', app_name: 'Three', index: 0, name: 'Sync', value: null, id: null, frame: null },
  ])
  assert.equal(items[1].id, 'com.getdropbox.dropbox/Dropbox')
  assert.equal(findStatusItem(items, 'com.apple.menuextra.wifi').item.name, 'Wi-Fi')
  assert.equal(findStatusItem(items, 'dropbox').item.pid, 2)
  assert.equal(findStatusItem(items, 'sync').ambiguous.length, 2)
  assert.deepEqual(findStatusItem(items, 'nothing'), {})
  assert.deepEqual(parseSniList("(<['org.kde.StatusNotifierItem-12-1/StatusNotifierItem', ':1.45/org/ayatana/NotificationItem/nm']>,)"),
    [{ service: 'org.kde.StatusNotifierItem-12-1', path: '/StatusNotifierItem' }, { service: ':1.45', path: '/org/ayatana/NotificationItem/nm' }])
  assert.equal(sniProperty("({'Id': <'nm-applet'>, 'Menu': <objectpath '/MenuBar'>},)", 'Menu'), '/MenuBar')
  assert.deepEqual(parseDbusMenu("(uint32 3, (0, {'children-display': <'submenu'>}, [<(1, {'label': <'_Open'>}, [])>, <(2, {'label': <'Quit'>, 'enabled': <false>}, [])>]))"),
    [{ id: 1, title: 'Open', enabled: true }, { id: 2, title: 'Quit', enabled: false }])
})

test('status_items: list and choose on macOS through the native module; the owning app passes the policy', async () => {
  process.env.COMPUTER_USE_STATUS_CARD = 'false'
  const presses = []
  const native = {
    getDisplaySize: () => ({ width: 1280, height: 800, pixelWidth: 1280, pixelHeight: 800, scaleFactor: 1 }),
    getFrontmostApp: () => ({ bundleId: 'com.apple.finder', pid: 10 }), listRunningApps: () => [], getUserIdleTimeMs: () => 60_000,
    menuExtrasAsync: async () => ({ items: [{ pid: 7, app: 'com.getdropbox.dropbox', app_name: 'Dropbox', index: 0, name: 'Dropbox', value: null, id: null, frame: null }] }),
    menuExtraPressAsync: async (...args) => { presses.push(args); return { pressed: true, name: 'Dropbox', opened: 'menu', chosen: ['Preferences…'] } },
  }
  const session = createSession({ native, macosHelper: null, profile: 'full', platform: 'darwin', spawnBounded: async () => done() })
  try {
    const listed = body(await session.dispatch('status_items', {}))
    assert.deepEqual(listed.items.map(item => item.id), ['com.getdropbox.dropbox/Dropbox'])
    const chose = body(await session.dispatch('status_items', { action: 'choose', item: 'Dropbox', path: ['Preferences…'] }))
    assert.deepEqual(chose.chosen, ['Preferences…'])
    assert.deepEqual(presses, [[7, 0, 'Dropbox', ['Preferences…'], true]])
    assert.equal(body(await session.dispatch('status_items', { action: 'choose', item: 'Dropbox' })).error, 'invalid_arguments')
    assert.equal(body(await session.dispatch('status_items', { action: 'open', item: 'Nothing' })).error, 'status_item_not_found')
  } finally {
    session.close()
    delete process.env.COMPUTER_USE_STATUS_CARD
  }
})

test('status_items is in ax and full on every OS; list is a read and background mode refuses opening one', () => {
  for (const platform of ['darwin', 'win32', 'linux']) assert.ok(toolAvailableOn('status_items', platform), platform)
  const meta = getToolMeta('status_items')
  assert.ok(toolInProfile(meta, 'ax'))
  assert.ok(toolInProfile(meta, 'full'))
  assert.ok(!toolInProfile(meta, 'desktop'))
  assert.ok(!toolInProfile(meta, 'guide'), 'guide mode acts on nothing')
  assert.equal(callMutates('status_items', {}), false)
  assert.equal(callMutates('status_items', { action: 'open', item: 'x' }), true)
  assert.equal(backgroundRoute('status_items', {}, 'darwin').ok, true)
  assert.equal(backgroundRoute('status_items', { action: 'open', item: 'x' }, 'darwin').ok, false)
})

// ── Every new refusal has advice, and the guide finds the new routes ─────────────────────────────────────────────

test('every new refusal code has advice, and get_tool_guide finds the new routes', () => {
  for (const code of ['disk_full', 'option_not_found', 'unknown_type', 'would_run_code', 'scheme_refused', 'open_failed', 'clipboard_failed', 'not_an_image',
    'notification_failed', 'notifications_unsupported', 'notification_not_found', 'no_such_button', 'status_items_unsupported', 'status_items_failed',
    'status_item_not_found', 'status_item_moved', 'ambiguous_item', 'menu_item_not_found', 'menu_item_disabled', 'no_submenu']) {
    assert.ok(REFUSALS[code], code)
  }
  assert.deepEqual(lookupToolGuide('switch the keyboard layout to German').toolSequence, ['system_settings'])
  assert.deepEqual(lookupToolGuide('make Firefox the default browser').toolSequence, ['system_settings'])
  assert.deepEqual(lookupToolGuide('use the headphones as the output device').toolSequence, ['system_settings'])
  assert.deepEqual(lookupToolGuide('dismiss that notification').toolSequence, ['notification'])
  assert.deepEqual(lookupToolGuide('open the file report.pdf in Preview').toolSequence, ['open_application'])
})
