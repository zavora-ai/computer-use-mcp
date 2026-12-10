// 8.0 (docs/specs/v8/desktop-controls.md): filesystem's desktop modes (shortcut, trash, restore, empty_trash, find)
// and system_settings, against fakes for each platform. Nothing here touches the person's trash, settings or desktop;
// the macOS-only checks make an alias and a .webloc in a temporary folder and walk it.
import assert from 'node:assert/strict'
import test from 'node:test'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  findIndexed, internetShortcut, linkDesktopEntry, linuxTrashEntry, makeShortcut, pathsFromIndexOutput, restoreItem,
  shortcutName, trashItem, walkForNames, weblocFile,
} from '../dist/session/desktop-files.js'
import {
  kdeDndActive, kdeWidgetsScript, macSsid, macWifiDevice, parseBrightnessctl, parseNmcliActive, parseWpctl,
  settingsBackend, windowsReadScript, windowsSetScript,
} from '../dist/session/system-settings.js'
import { backgroundRoute } from '../dist/session/background-mode.js'
import { callMutates } from '../dist/tool-catalog.js'
import { createSession } from '../dist/session.js'
import { confirmationQuestion } from '../dist/session/confirm.js'
import { createLegacyPolicyRuntime } from '../dist/session/legacy-policy.js'
import { REFUSALS } from '../dist/session/contract.js'
import { lookupToolGuide } from '../dist/session/tool-guide.js'
import { defaultSpawnBounded } from '../dist/session/spawn.js'

const scratch = () => mkdtempSync(join(tmpdir(), 'cu-desktop-controls-'))
const body = result => ({ isError: Boolean(result.isError), ...(result.structuredContent ?? JSON.parse(result.content[0].text)) })
const missing = { stdout: '', stderr: 'spawn x ENOENT', code: -1, timedOut: false }
const done = (stdout = '') => ({ stdout, stderr: '', code: 0, timedOut: false })
/** The script a Windows call ran, decoded from -EncodedCommand. */
const powershellOf = args => Buffer.from(args[args.indexOf('-EncodedCommand') + 1], 'base64').toString('utf16le')

// ── parsers ──────────────────────────────────────────────────────────────────────────────────────────────────────

test('the macOS readers find the Wi-Fi device and tell a hidden network name from none', () => {
  const listing = 'Hardware Port: Thunderbolt Bridge\nDevice: bridge0\nEthernet Address: N/A\n\nHardware Port: Wi-Fi\nDevice: en1\nEthernet Address: aa\n'
  assert.equal(macWifiDevice(listing), 'en1')
  assert.equal(macWifiDevice('Hardware Port: Ethernet\nDevice: en0\n'), undefined)
  assert.equal(macSsid('<dictionary> {\n  SSID : <redacted>\n}'), 'redacted')
  assert.equal(macSsid('  BSSID : aa\n  SSID : Home Net\n'), 'Home Net')
  assert.equal(macSsid('  InterfaceType : WiFi\n'), undefined)
})

test('the Linux readers parse wpctl, nmcli, brightnessctl and KDE\'s Do Not Disturb', () => {
  assert.deepEqual(parseWpctl('Volume: 0.40'), { volume: 40, mute: false })
  assert.deepEqual(parseWpctl('Volume: 0.73 [MUTED]'), { volume: 73, mute: true })
  assert.equal(parseWpctl('nothing'), undefined)
  assert.equal(parseNmcliActive('no:Cafe\nyes:Home\\:5G\nno:Other\n'), 'Home:5G')
  assert.equal(parseNmcliActive('no:Cafe\n'), undefined)
  assert.equal(parseBrightnessctl('intel_backlight,backlight,500,50%,1000\n'), 50)
  assert.equal(parseBrightnessctl('garbage'), undefined)
  const now = new Date(2026, 11, 9, 12, 0, 0)
  assert.equal(kdeDndActive('2100,1,1,0,0,0', now), true)
  assert.equal(kdeDndActive('2026,12,9,11,0,0', now), false)
  assert.equal(kdeDndActive('', now), false)
})

test('index output becomes paths: absolute paths and file URIs, once each', () => {
  const text = 'Results:\n  file:///home/ada/Documents/Invoice%20March.pdf\n    snippet\n/home/ada/notes.txt\nElapsed: 2 ms\nC:\\Users\\ada\\x.txt\n/home/ada/notes.txt\n'
  assert.deepEqual(pathsFromIndexOutput(text), ['/home/ada/Documents/Invoice March.pdf', '/home/ada/notes.txt', 'C:\\Users\\ada\\x.txt'])
})

test('shortcut files: names, a .webloc, a .url and a .desktop link', () => {
  assert.equal(shortcutName('https://www.example.com/a?b=1', true), 'example.com')
  assert.equal(shortcutName('/Applications/Safari.app/', false), 'Safari')
  assert.equal(shortcutName('/home/ada/report.pdf', false), 'report.pdf')
  assert.match(weblocFile('https://x.test/?a=1&b=2'), /<string>https:\/\/x\.test\/\?a=1&amp;b=2<\/string>/)
  assert.equal(internetShortcut('https://x.test/\nInjected=1'), '[InternetShortcut]\r\nURL=https://x.test/Injected=1\r\n')
  const entry = linkDesktopEntry('Report\nExec=evil', 'file:///home/ada/r.pdf', false)
  assert.match(entry, /^\[Desktop Entry\]\nType=Link\nName=Report Exec=evil\nURL=file:\/\/\/home\/ada\/r\.pdf\nIcon=text-x-generic\n$/)
})

// ── filesystem: Linux and Windows against fakes ──────────────────────────────────────────────────────────────────

test('Linux: a URL shortcut is a trusted .desktop link on the Desktop xdg-user-dir names, and an existing one is kept', async () => {
  const home = scratch()
  const desk = join(home, 'Schreibtisch')
  mkdirSync(desk)
  const calls = []
  const spawn = async (cmd, args) => {
    calls.push([cmd, ...args].join(' '))
    return cmd === 'xdg-user-dir' ? done(`${desk}\n`) : done()
  }
  const ctx = { platform: 'linux', spawn, home, env: { XDG_DATA_HOME: join(home, 'data') } }
  const made = body(await makeShortcut({ target: 'https://example.com/docs' }, ctx))
  assert.equal(made.shortcut, join(desk, 'example.com.desktop'))
  assert.equal(made.via, 'desktop_link')
  assert.match(readFileSync(made.shortcut, 'utf8'), /Type=Link\nName=example\.com\nURL=https:\/\/example\.com\/docs/)
  if (process.platform !== 'win32') assert.equal(statSync(made.shortcut).mode & 0o777, 0o755, 'executable, so the desktop trusts it')
  assert.ok(calls.some(call => call === `gio set ${made.shortcut} metadata::trusted true`))
  const again = body(await makeShortcut({ target: 'https://example.com/docs' }, ctx))
  assert.equal(again.error, 'already_exists')
  rmSync(home, { recursive: true, force: true })
})

test('Linux: an app named by its .desktop name is copied as its own entry', async () => {
  const home = scratch()
  const apps = join(home, 'data', 'applications')
  mkdirSync(apps, { recursive: true })
  writeFileSync(join(apps, 'org.gnome.TextEditor.desktop'), '[Desktop Entry]\nName=Text Editor\nExec=gnome-text-editor\nType=Application\n')
  const ctx = { platform: 'linux', spawn: async cmd => cmd === 'xdg-user-dir' ? missing : done(), home, env: { XDG_DATA_HOME: join(home, 'data'), XDG_DATA_DIRS: join(home, 'none') } }
  const made = body(await makeShortcut({ target: 'Text Editor', destination: home }, ctx))
  assert.equal(made.kind, 'app')
  assert.equal(made.shortcut, join(home, 'Text Editor.desktop'))
  assert.match(readFileSync(made.shortcut, 'utf8'), /Exec=gnome-text-editor/)
  assert.equal(body(await makeShortcut({ target: 'No Such App' }, ctx)).error, 'not_found')
  rmSync(home, { recursive: true, force: true })
})

test('Linux: trash and restore follow the freedesktop trash (the newest entry from that path)', async () => {
  const home = scratch()
  const trash = join(home, 'data', 'Trash')
  mkdirSync(join(trash, 'files'), { recursive: true })
  mkdirSync(join(trash, 'info'), { recursive: true })
  const file = join(home, 'My Notes.txt')
  writeFileSync(file, 'notes')
  // An older entry from the same path, which restore must not pick.
  writeFileSync(join(trash, 'files', 'My Notes.txt'), 'old')
  writeFileSync(join(trash, 'info', 'My Notes.txt.trashinfo'), `[Trash Info]\nPath=${encodeURI(file)}\nDeletionDate=2026-01-01T10:00:00\n`)
  const spawn = async (cmd, args) => {
    if (cmd === 'gio' && args[0] === 'trash') {
      renameSync(args[2], join(trash, 'files', 'My Notes.2.txt'))
      writeFileSync(join(trash, 'info', 'My Notes.2.txt.trashinfo'), `[Trash Info]\nPath=${encodeURI(file)}\nDeletionDate=2026-12-09T08:00:00\n`)
      return done()
    }
    return done()
  }
  const ctx = { platform: 'linux', spawn, home, env: { XDG_DATA_HOME: join(home, 'data') } }
  const trashed = body(await trashItem(file, ctx))
  assert.equal(trashed.now_at, join(trash, 'files', 'My Notes.2.txt'))
  assert.ok(!existsSync(file))
  assert.deepEqual(linuxTrashEntry(trash, file), { file: join(trash, 'files', 'My Notes.2.txt'), info: join(trash, 'info', 'My Notes.2.txt.trashinfo') })
  const restored = body(await restoreItem(file, false, ctx))
  assert.equal(restored.restored, file)
  assert.equal(readFileSync(file, 'utf8'), 'notes')
  assert.ok(!existsSync(join(trash, 'info', 'My Notes.2.txt.trashinfo')))
  assert.equal(body(await restoreItem(file, false, ctx)).error, 'already_exists')
  assert.equal(body(await restoreItem(join(home, 'never.txt'), false, ctx)).error, 'not_in_trash')
  assert.equal(body(await trashItem(join(home, 'never.txt'), ctx)).error, 'not_found')
  rmSync(home, { recursive: true, force: true })
})

test('Linux find: the first index that answers, kept to the scope; a walk when none does', async () => {
  const home = scratch()
  mkdirSync(join(home, 'docs', 'deep'), { recursive: true })
  writeFileSync(join(home, 'docs', 'deep', 'invoice-march.pdf'), '')
  writeFileSync(join(home, 'docs', 'other.txt'), '')
  const tried = []
  const indexed = async cmd => {
    tried.push(cmd)
    if (cmd === 'localsearch' || cmd === 'tracker3' || cmd === 'baloosearch6' || cmd === 'baloosearch') return missing
    if (cmd === 'plocate') return done(`/elsewhere/invoice.pdf\n${join(home, 'docs', 'deep', 'invoice-march.pdf')}\n`)
    return done()
  }
  const found = body(await findIndexed({ pattern: 'invoice', scope: home }, { platform: 'linux', spawn: indexed, home }))
  assert.equal(found.index, 'locate')
  assert.deepEqual(found.results, [join(home, 'docs', 'deep', 'invoice-march.pdf')])
  assert.deepEqual(tried, ['localsearch', 'tracker3', 'baloosearch6', 'baloosearch', 'plocate'])
  const walked = body(await findIndexed({ pattern: 'INVOICE', scope: home }, { platform: 'linux', spawn: async () => missing, home }))
  assert.equal(walked.index, 'none')
  assert.match(walked.why, /No desktop index/)
  assert.deepEqual(walked.results, [join(home, 'docs', 'deep', 'invoice-march.pdf')])
  assert.equal(body(await findIndexed({ pattern: '*', scope: home }, { platform: 'linux', spawn: indexed, home })).error, 'invalid_arguments')
  rmSync(home, { recursive: true, force: true })
})

test('the walk stops at its limit and says it did not finish', async () => {
  const home = scratch()
  for (let i = 0; i < 5; i++) writeFileSync(join(home, `match-${i}.txt`), '')
  const walked = await walkForNames(home, 'match', 3, 5_000)
  assert.equal(walked.paths.length, 3)
  assert.equal(walked.complete, false)
  rmSync(home, { recursive: true, force: true })
})

test('Windows: a URL shortcut is a .url file; an app is a .lnk to shell:AppsFolder; trash goes to the Recycle Bin', async () => {
  const home = scratch()
  const scripts = []
  const spawn = async (_cmd, args) => {
    const script = powershellOf(args)
    scripts.push(script)
    if (script.includes("GetFolderPath('Desktop')")) return done(`${home}\r\n`)
    if (script.includes('Get-StartApps')) return done('{"Name":"Calculator","AppID":"Microsoft.WindowsCalculator_8wekyb3d8bbwe!App"}')
    if (script.includes('CreateShortcut')) { writeFileSync(join(home, 'Calculator.lnk'), 'lnk'); return done('done') }
    if (script.includes('SendToRecycleBin')) return done('done')
    return done()
  }
  const ctx = { platform: 'win32', spawn, home, powershell: 'powershell.exe' }
  const url = body(await makeShortcut({ target: 'https://example.com' }, ctx))
  assert.equal(url.shortcut, join(home, 'example.com.url'))
  assert.equal(readFileSync(url.shortcut, 'utf8'), '[InternetShortcut]\r\nURL=https://example.com\r\n')
  const app = body(await makeShortcut({ target: 'Calculator' }, ctx))
  assert.equal(app.via, 'lnk_apps_folder')
  const lnk = scripts.find(script => script.includes('CreateShortcut'))
  assert.match(lnk, /shell:AppsFolder\\Microsoft\.WindowsCalculator_8wekyb3d8bbwe!App/)
  const file = join(home, "it's.txt")
  writeFileSync(file, 'x')
  const trashed = body(await trashItem(file, ctx))
  assert.equal(trashed.now_at, 'Recycle Bin')
  assert.ok(scripts.some(script => script.includes(`$p = '${file.replace(/'/g, "''")}'`)), 'the path is quoted as a PowerShell literal')
  rmSync(home, { recursive: true, force: true })
})

test('Windows find asks SYSTEMINDEX with the pattern escaped for SQL and LIKE', async () => {
  let script = ''
  const spawn = async (_cmd, args) => { script = powershellOf(args); return done('C:\\Users\\ada\\a_b.txt\nC:\\Other\\x.txt') }
  const found = body(await findIndexed({ pattern: "a_b'%", scope: 'C:\\Users\\ada' }, { platform: 'win32', spawn, home: 'C:\\Users\\ada' }))
  assert.equal(found.index, 'windows_search')
  assert.match(script, /FROM SYSTEMINDEX WHERE SCOPE=''file:C:\\Users\\ada''/)
  assert.match(script, /LIKE ''%a\[_\]b''''\[%\]%''/)
})

// ── filesystem on this Mac: an alias and a .webloc in a temporary folder ─────────────────────────────────────────

test('macOS: an alias to a file and to an app, and a .webloc, made in a temporary folder', { skip: process.platform !== 'darwin' }, async () => {
  const dir = scratch()
  writeFileSync(join(dir, 'target.txt'), 'x')
  const ctx = { platform: 'darwin', spawn: defaultSpawnBounded }
  const alias = body(await makeShortcut({ target: join(dir, 'target.txt'), destination: join(dir, 'links') }, ctx))
  assert.equal(alias.isError, false, JSON.stringify(alias))
  assert.equal(alias.via, 'finder_alias')
  assert.equal(readFileSync(alias.shortcut).subarray(0, 4).toString(), 'book', 'a bookmark (alias) file')
  const app = body(await makeShortcut({ target: 'com.apple.TextEdit', destination: dir }, ctx))
  assert.equal(app.kind, 'app')
  assert.match(app.opens, /TextEdit\.app$/)
  const link = body(await makeShortcut({ target: 'https://example.com', destination: dir }, ctx))
  assert.equal(link.shortcut, join(dir, 'example.com.webloc'))
  const found = body(await findIndexed({ pattern: 'target', scope: dir }, ctx))
  assert.ok(found.results.includes(join(dir, 'target.txt')))
  rmSync(dir, { recursive: true, force: true })
})

// ── system_settings backends ─────────────────────────────────────────────────────────────────────────────────────

test('macOS settings: reads without permission, a hidden network name is null with a note, Focus/Bluetooth/brightness point at Shortcuts', async () => {
  const calls = []
  const spawn = async (cmd, args) => {
    calls.push([cmd, ...args.slice(0, 2)].join(' '))
    if (cmd === 'networksetup' && args[0] === '-listallhardwareports') return done('Hardware Port: Wi-Fi\nDevice: en1\n')
    if (cmd === 'networksetup' && args[0] === '-getairportpower') return done('Wi-Fi Power (en1): On\n')
    if (cmd === 'networksetup' && args[0] === '-setairportnetwork') return done('Could not find network Nope.\n')
    if (cmd === 'networksetup') return done()
    if (cmd === 'ipconfig') return done('  SSID : <redacted>\n')
    if (cmd === 'osascript' && args[0] === '-l') return done('{"volume":24,"muted":false,"dark":true,"wallpapers":["/a.heic","/a.heic"]}')
    if (cmd === 'osascript') return { stdout: '', stderr: 'execution error: Not authorized to send Apple events to System Events. (-1743)', code: 1, timedOut: false }
    return done()
  }
  const backend = settingsBackend('darwin', { spawn })
  const state = await backend.read()
  // 8.0 (desktop extras): the input source and sound devices come from the native module, absent from this fake.
  assert.deepEqual(state.values, { wifi: true, wifi_network: null, volume: 24, mute: false, dark_mode: true, wallpaper: '/a.heic', do_not_disturb: null, bluetooth: null, brightness: null, input_source: null, output_device: null, input_device: null, input_volume: null, input_mute: null })
  assert.deepEqual(state.can, ['wifi', 'wifi_network', 'volume', 'mute', 'dark_mode', 'wallpaper'])
  const extras = new Set(['input_source', 'output_device', 'input_device', 'input_volume', 'input_mute'])
  assert.ok(state.unsupported.filter(item => !extras.has(item.setting)).every(item => /Shortcuts/.test(item.reason)))
  assert.ok(state.unsupported.filter(item => extras.has(item.setting)).every(item => /no (input-source|sound-device) route/.test(item.reason)), 'no native module in this fake')
  assert.ok(state.notes.some(note => /Location Services/.test(note)))
  assert.deepEqual(await backend.set('wifi', false), { ok: true, via: 'networksetup' })
  assert.ok(calls.includes('networksetup -setairportpower en1'))
  const join = await backend.set('wifi_network', 'Nope')
  assert.equal(join.ok, false, 'networksetup says "Could not find" with exit 0')
  const dark = await backend.set('dark_mode', true)
  assert.match(dark.error, /Automation/)
  assert.deepEqual(await backend.wifiWatchdog(300), { command: '/bin/sh', args: ['-c', 'sleep "$1"; shift; exec "$@"', 'computer-use-wifi-watchdog', '300', '/usr/sbin/networksetup', '-setairportpower', 'en1', 'on'] })
  assert.equal(backend.widgets, undefined)
  assert.match(backend.widgetsUnsupported, /no public API/)
})

test('macOS run_shortcut: an unknown name lists the shortcuts there are; input goes in a file that is removed after', async () => {
  const seen = []
  const tmp = scratch()
  const spawn = async (cmd, args) => {
    if (cmd === 'shortcuts' && args[0] === 'list') return done('Focus On\nMake GIF\n')
    if (cmd === 'shortcuts' && args[0] === 'run') {
      const input = args[args.indexOf('-i') + 1]
      seen.push(readFileSync(input, 'utf8'), statSync(input).mode & 0o777)
      writeFileSync(args[args.indexOf('-o') + 1], 'focus is on')
      return done()
    }
    return done()
  }
  const backend = settingsBackend('darwin', { spawn, tmpdir: tmp })
  const missingOne = await backend.runShortcut('Nope')
  assert.deepEqual(missingOne, { ok: false, reason: 'not_found', available: ['Focus On', 'Make GIF'] })
  const ran = await backend.runShortcut('focus on', 'work')
  assert.deepEqual(ran, { ok: true, output: 'focus is on' })
  assert.equal(seen[0], 'work')
  if (process.platform !== 'win32') assert.equal(seen[1], 0o600, 'the input file is owner-only')
  assert.deepEqual(readdirSync(tmp), [], 'the input and output files are gone')
  rmSync(tmp, { recursive: true, force: true })
})

test('Windows settings: one script reads everything; radios report Allowed; Do Not Disturb has no API', async () => {
  const scripts = []
  const spawn = async (cmd, args) => {
    assert.equal(cmd, 'powershell.exe', 'WinRT needs Windows PowerShell 5.1')
    const script = powershellOf(args)
    scripts.push(script)
    if (script.includes('ConvertTo-Json')) return done('{"wifi":true,"bluetooth":false,"wifi_network":"Home","volume":35,"mute":false,"dark_mode":true,"wallpaper":"C:\\\\w.jpg","brightness_none":true}')
    if (script.includes('SetStateAsync')) return done('Allowed')
    return done('done')
  }
  const backend = settingsBackend('win32', { spawn })
  const state = await backend.read()
  assert.equal(state.values.volume, 35)
  assert.equal(state.values.wallpaper, 'C:\\w.jpg')
  // 8.0 (desktop extras): this fake has no native module (input source) and no sound devices; those are listed too.
  const before = new Set(['wifi', 'wifi_network', 'volume', 'mute', 'dark_mode', 'wallpaper', 'do_not_disturb', 'bluetooth', 'brightness'])
  assert.deepEqual(state.unsupported.map(item => item.setting).filter(setting => before.has(setting)), ['do_not_disturb', 'brightness'])
  assert.ok(state.unsupported.some(item => item.setting === 'output_device' && /only the person|Settings/.test(item.reason)), 'Windows lets only the person choose the default device')
  assert.deepEqual(await backend.set('wifi', false), { ok: true, via: 'radios' })
  assert.match(scripts.at(-1), /RadioState\]::Off/)
  assert.deepEqual(await backend.set('volume', 42), { ok: true, via: 'win32' })
  assert.match(scripts.at(-1), /\[CuSystem\]::Volume = \[float\]\(42 \/ 100\.0\)/)
  const watchdog = await backend.wifiWatchdog(120)
  assert.equal(watchdog.command, 'powershell.exe')
  assert.match(powershellOf(watchdog.args), /Start-Sleep -Seconds 120[\s\S]*RadioState\]::On/)
})

test('Windows scripts: the reads, the network join quoted, dark mode broadcast, brightness through WMI', () => {
  const read = windowsReadScript()
  for (const part of ['GetRadiosAsync', 'netsh wlan show interfaces', 'AppsUseLightTheme', 'WmiMonitorBrightness', "'^\\s*SSID\\s*:'", '[ComImport, Guid("5CDF2C82']) assert.ok(read.includes(part), part)
  assert.ok(read.includes("$types = @'\nusing System;"), 'the C# is a here-string that starts on its own line')
  assert.match(windowsSetScript('wifi_network', "Ada's"), /"name=" \+ 'Ada''s'/)
  assert.match(windowsSetScript('dark_mode', true), /AppsUseLightTheme -Value 0[\s\S]*Broadcast\('ImmersiveColorSet'\)/)
  assert.match(windowsSetScript('brightness', 60), /WmiSetBrightness -Arguments @\{ Timeout = 1; Brightness = \[byte\]60 \}/)
  assert.match(windowsSetScript('do_not_disturb', true), /no public API/)
})

test('Linux settings on GNOME: nmcli, wpctl, gsettings, bluetoothctl; a missing brightnessctl is unsupported with the fix', async () => {
  const calls = []
  const spawn = async (cmd, args) => {
    calls.push([cmd, ...args].join(' '))
    if (cmd === 'nmcli' && args[0] === 'radio') return done('enabled\n')
    if (cmd === 'nmcli' && args[0] === '-t') return done('no:Cafe\nyes:Home\n')
    if (cmd === 'wpctl' && args[0] === 'get-volume') return done('Volume: 0.55\n')
    if (cmd === 'wpctl') return done()
    if (cmd === 'gsettings' && args.includes('color-scheme') && args[0] === 'get') return done("'prefer-dark'\n")
    if (cmd === 'gsettings' && args.includes('picture-uri')) return done("'file:///home/ada/Pictures/sea%20view.jpg'\n")
    if (cmd === 'gsettings' && args.includes('show-banners')) return done('false\n')
    if (cmd === 'bluetoothctl') return done('Controller aa\n\tPowered: yes\n')
    if (cmd === 'brightnessctl') return missing
    return done()
  }
  const backend = settingsBackend('linux', { spawn, env: { XDG_CURRENT_DESKTOP: 'ubuntu:GNOME' } })
  const state = await backend.read()
  assert.equal(state.source, 'gnome')
  assert.deepEqual(state.values, { wifi: true, wifi_network: 'Home', volume: 55, mute: false, dark_mode: true, wallpaper: '/home/ada/Pictures/sea view.jpg', do_not_disturb: true, bluetooth: true, brightness: null, input_source: null, output_device: null, input_device: null, input_volume: null, input_mute: null })
  // 8.0 (desktop extras): this fake's pactl lists no microphone, so its device, volume and mute are listed too.
  assert.deepEqual(state.unsupported.map(item => item.setting), ['input_device', 'input_volume', 'input_mute', 'brightness'])
  await backend.set('volume', 30)
  assert.ok(calls.includes('wpctl set-volume @DEFAULT_AUDIO_SINK@ 0.30'))
  await backend.set('wallpaper', '/home/ada/new pic.png')
  assert.ok(calls.includes("gsettings set org.gnome.desktop.background picture-uri file:///home/ada/new%20pic.png"))
  assert.ok(calls.includes("gsettings set org.gnome.desktop.background picture-uri-dark file:///home/ada/new%20pic.png"))
  await backend.set('do_not_disturb', false)
  assert.ok(calls.includes('gsettings set org.gnome.desktop.notifications show-banners true'))
  assert.match(backend.widgetsUnsupported, /GNOME has no desktop widgets/)
  assert.deepEqual((await backend.wifiWatchdog(60)).args.slice(-4), ['60', 'nmcli', 'radio', 'wifi', 'on'].slice(-4))
})

test('Linux settings on KDE: Do Not Disturb through plasmanotifyrc, pactl without wpctl, widgets through evaluateScript', async () => {
  const calls = []
  const spawn = async (cmd, args) => {
    calls.push([cmd, ...args].join(' '))
    if (cmd === 'wpctl' || cmd === 'kwriteconfig6') return missing
    if (cmd === 'pactl' && args[0] === 'get-sink-volume') return done('Volume: front-left: 32768 /  50% / -18.06 dB\n')
    if (cmd === 'pactl' && args[0] === 'get-sink-mute') return done('Mute: yes\n')
    if (cmd === 'pactl') return done('pactl 16.1')
    if (cmd === 'kreadconfig6' && args.includes('ColorScheme')) return done('BreezeDark\n')
    if (cmd === 'kreadconfig6' && args.includes('Until')) return done('2100,1,1,0,0,0\n')
    if (cmd === 'gdbus') return done(`('${JSON.stringify({ widgets: [{ id: 7, plugin: 'org.kde.plasma.analogclock', where: 'desktop', screen: 0 }], added: 7 }).replace(/'/g, "\\'")}',)\n`)
    return done()
  }
  const backend = settingsBackend('linux', { spawn, env: { XDG_CURRENT_DESKTOP: 'KDE' } })
  const state = await backend.read()
  assert.equal(state.source, 'kde')
  assert.equal(state.values.volume, 50)
  assert.equal(state.values.mute, true)
  assert.equal(state.values.dark_mode, true)
  assert.equal(state.values.do_not_disturb, true)
  await backend.set('do_not_disturb', false)
  assert.ok(calls.includes('kwriteconfig5 --file plasmanotifyrc --group DoNotDisturb --key Until --delete'), 'kwriteconfig5 when 6 is missing')
  await backend.set('volume', 20)
  assert.ok(calls.includes('pactl set-sink-volume @DEFAULT_SINK@ 20%'))
  const added = await backend.widgets.add('org.kde.plasma.analogclock')
  assert.equal(added.added, 7)
  const script = kdeWidgetsScript({ op: 'remove', id: 7 })
  assert.match(script, /widgetById\(7\)/)
  assert.match(kdeWidgetsScript({ op: 'add', plugin: 'a"b' }), /addWidget\("a\\"b"\)/)
})

// ── the tool's rules: read-only modes, background mode, policy, the card, the refusals, the guide ────────────────

test('find, get and widgets are reads; the rest change something', () => {
  assert.equal(callMutates('filesystem', { mode: 'find' }), false)
  assert.equal(callMutates('filesystem', { mode: 'trash' }), true)
  assert.equal(callMutates('filesystem', { mode: 'empty_trash' }), true)
  assert.equal(callMutates('system_settings', {}), false)
  assert.equal(callMutates('system_settings', { action: 'widgets' }), false)
  assert.equal(callMutates('system_settings', { action: 'set', volume: 3 }), true)
  assert.equal(callMutates('system_settings', { action: 'run_shortcut' }), true)
})

test('background mode lets through settings that change nothing on screen and refuses the rest', () => {
  assert.equal(backgroundRoute('system_settings', { action: 'set', volume: 10, wifi: true }, 'darwin').ok, true)
  assert.equal(backgroundRoute('system_settings', { action: 'get' }, 'linux').ok, true)
  const dark = backgroundRoute('system_settings', { action: 'set', dark_mode: true }, 'darwin')
  assert.equal(dark.ok, false)
  assert.equal(dark.refusal.error, 'would_take_over')
  assert.equal(backgroundRoute('system_settings', { action: 'run_shortcut', shortcut: 'x' }, 'darwin').ok, false)
  assert.equal(backgroundRoute('system_settings', { action: 'add_widget', widget: 'x' }, 'linux').ok, false)
})

test('policy: the new modes are destructive, and run_shortcut is held to run_script\'s rules', () => {
  const policy = env => createLegacyPolicyRuntime({ activeProfile: 'full', nativeInjected: true, isWindows: false, hasElicitation: false, targetApp: args => args.target_app, env, homeDirectory: '/tmp' })
  const strict = policy({ COMPUTER_USE_DESTRUCTIVE_REQUIRES_APPROVAL: 'true' })
  for (const mode of ['shortcut', 'trash', 'restore', 'empty_trash']) assert.equal(strict.evaluate('filesystem', { mode }, true).approval, 'required', mode)
  assert.equal(strict.evaluate('filesystem', { mode: 'find' }, false).approval, 'not_required')
  assert.equal(strict.evaluate('system_settings', { action: 'run_shortcut' }, true).approval, 'required')
  assert.equal(strict.evaluate('system_settings', { action: 'set', volume: 1 }, true).approval, 'not_required')
  const open = policy({})
  assert.equal(open.evaluate('system_settings', { action: 'run_shortcut' }, true).approval, 'not_required')
  const scripts = policy({ COMPUTER_USE_REQUIRE_APPROVAL_FOR: 'run_script' })
  const decision = scripts.evaluate('system_settings', { action: 'run_shortcut' }, true)
  assert.equal(decision.approval, 'required')
  assert.deepEqual(decision.reasons, ['shortcut_held_to_run_script_rules'])
  assert.equal(policy({ COMPUTER_USE_ALLOWED_APPS: 'com.apple.TextEdit' }).evaluate('system_settings', { action: 'run_shortcut' }, true).approval, 'required')
})

test('a once-only confirmation (emptying the trash, Wi-Fi off) offers no Always', () => {
  assert.deepEqual(confirmationQuestion('q', { action: 'Empty the Trash', once: true }).actions.map(action => action.id), ['confirm', 'cancel'])
  assert.deepEqual(confirmationQuestion('q', { action: 'Send', app: 'com.apple.mail' }).actions.map(action => action.id), ['confirm', 'cancel', 'always'])
})

test('every new refusal has a hint and a read-only next call', () => {
  for (const code of ['settings_unsupported', 'settings_failed', 'shortcut_not_found', 'shortcut_failed', 'trash_failed', 'restore_failed', 'not_in_trash', 'already_exists', 'automation_denied', 'not_found']) {
    assert.ok(REFUSALS[code]?.hint, code)
  }
  const putBack = REFUSALS.not_in_trash.next({ path: '/Users/ada/x.txt' }, 'filesystem', { message: 'Finder\'s Put Back does it' })
  assert.equal(putBack.tool, 'hand_off')
})

test('get_tool_guide sends trash, shortcut and index jobs to filesystem and settings to system_settings', () => {
  for (const task of ['empty the trash', 'make a desktop shortcut to Safari', 'restore report.pdf from the trash', 'search spotlight for invoices']) {
    assert.deepEqual(lookupToolGuide(task).toolSequence, ['filesystem'], task)
  }
  for (const task of ['turn off wifi', 'set the volume to 30', 'switch to dark mode', 'change the wallpaper', 'turn on do not disturb', 'add a clock widget', 'run my shortcut called Focus']) {
    assert.deepEqual(lookupToolGuide(task).toolSequence, ['system_settings'], task)
  }
  assert.notDeepEqual(lookupToolGuide('open the trash can in a game').toolSequence, ['filesystem'])
})

test('macOS: a system wallpaper (reported as DefaultDesktop.heic) is named in the notes, and changing it asks the person first', async () => {
  const { MAC_SYSTEM_WALLPAPER } = await import('../dist/session/system-settings.js')
  const ops = []
  const spawn = async (cmd, args) => {
    if (cmd === 'networksetup' && args[0] === '-listallhardwareports') return done('Hardware Port: Wi-Fi\nDevice: en0\n')
    if (cmd === 'osascript' && args[0] === '-l') {
      const op = JSON.parse(args.at(-1) ?? '{}').op ?? 'read'
      ops.push(op)
      return done(op === 'read' ? JSON.stringify({ volume: 20, muted: false, dark: false, wallpapers: [MAC_SYSTEM_WALLPAPER] }) : '{"ok":true}')
    }
    return done()
  }
  const state = await settingsBackend('darwin', { spawn }).read()
  assert.ok(state.notes.some(note => /system one chosen in System Settings/.test(note)), state.notes.join(' | '))
  process.env.COMPUTER_USE_STATUS_CARD = 'false'
  const native = {
    getDisplaySize: () => ({ width: 1280, height: 800, pixelWidth: 1280, pixelHeight: 800, scaleFactor: 1 }),
    getFrontmostApp: () => ({ bundleId: 'com.apple.finder', pid: 10 }), listRunningApps: () => [],
    getUserIdleTimeMs: () => 60_000,
  }
  const session = createSession({ native, macosHelper: null, profile: 'full', platform: 'darwin', spawnBounded: spawn })
  try {
    const picture = join(scratch(), 'p.png')
    writeFileSync(picture, 'png')
    const result = await session.dispatch('system_settings', { action: 'set', wallpaper: picture })
    const body = JSON.parse(result.content.find(c => c.type === 'text').text)
    assert.equal(body.error, 'confirmation_unavailable', JSON.stringify(body))
    assert.ok(!ops.includes('wallpaper'), 'nothing was set')
  } finally {
    session.close()
    delete process.env.COMPUTER_USE_STATUS_CARD
  }
})

test('macOS: when the settings read fails, the volume and mute are read through AppleScript and the note says why', async () => {
  const { parseMacVolumeSettings } = await import('../dist/session/system-settings.js')
  assert.deepEqual(parseMacVolumeSettings('output volume:24, input volume:missing value, alert volume:60, output muted:false'), { volume: 24, mute: false })
  assert.deepEqual(parseMacVolumeSettings('output volume:missing value, output muted:missing value'), { volume: null, mute: null })
  assert.equal(parseMacVolumeSettings('nothing'), undefined)
  const spawn = async (cmd, args) => {
    if (cmd === 'osascript' && args[0] === '-l') return { stdout: '', stderr: '', code: 1, timedOut: true }
    if (cmd === 'osascript' && args[1] === 'get volume settings') return done('output volume:30, input volume:50, alert volume:100, output muted:false\n')
    return done()
  }
  const state = await settingsBackend('darwin', { spawn }).read()
  assert.equal(state.values.volume, 30)
  assert.equal(state.values.mute, false)
  assert.ok(state.notes.some(note => /no answer in 8 s.*read through AppleScript/.test(note)), state.notes.join(' | '))
})
