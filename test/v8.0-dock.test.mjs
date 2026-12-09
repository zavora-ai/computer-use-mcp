// 8.0 (docs/specs/v8/dock-taskbar.md): dock reads and changes the macOS Dock, the Windows taskbar and a Linux dock or
// panel, pins and unpins apps, reads every change back and undoes the last one. Each platform runs through a fake
// spawnBounded that plays the desktop's own commands, and a fake addon.
import assert from 'node:assert/strict'
import test from 'node:test'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createComputerUseServer } from '../dist/server.js'
import { connectInProcess } from '../dist/client.js'
import {
  MAC_DOCK_SCRIPT, applicationDirs, gvariantString, gvariantStrings, kdeScript, launcherId, linuxDesktopKind,
  parseGVariantStrings, parseGdbusString, resolveDesktopId,
} from '../dist/session/dock.js'

const payload = result => result.structuredContent ?? JSON.parse(result.content[0].text)
const ok = stdout => ({ stdout, stderr: '', code: 0, timedOut: false })
const failed = (stderr, code = 1) => ({ stdout: '', stderr, code, timedOut: false })

function baseNative(extra = {}) {
  return {
    getDisplaySize: () => ({ width: 1512, height: 982, pixelWidth: 3024, pixelHeight: 1964, scaleFactor: 2, displayId: 1 }),
    listDisplays: () => [{ displayId: 1, x: 0, y: 0, width: 1512, height: 982, scaleFactor: 2 }],
    listWindows: () => [],
    getWindow: () => null,
    getFrontmostApp: () => ({ bundleId: 'com.apple.Terminal', displayName: 'Terminal', pid: 1 }),
    listRunningApps: () => [{ bundleId: 'com.tinyspeck.slackmacgap', displayName: 'Slack', pid: 7, isHidden: false }],
    cursorPosition: () => ({ x: 10, y: 10 }),
    getUserIdleTimeMs: () => 60_000,
    isNativeEmergencyStopActive: () => false,
    ...extra,
  }
}

async function server(native, spawnBounded, extra = {}) {
  return connectInProcess(createComputerUseServer({ native, spawnBounded, profile: 'full', disableSessionLock: true, ...extra }))
}

// ── macOS: the Dock's preferences, System Events and the accessibility read, played by a fake ────────────────────

const INSTALLED = {
  'com.apple.Safari': ['Safari', 'file:///Applications/Safari.app/'],
  'com.apple.mail': ['Mail', 'file:///System/Applications/Mail.app/'],
  'com.apple.Notes': ['Notes', 'file:///System/Applications/Notes.app/'],
  'com.apple.TextEdit': ['TextEdit', 'file:///System/Applications/TextEdit.app/'],
}

function fakeMac({ automation = true } = {}) {
  const prefs = {
    autohide: false, orientation: null, tilesize: 48, magnification: null, show_recents: null,
    pinned: ['com.apple.Safari', 'com.apple.mail', 'com.apple.Notes'].map(app => ({ name: INSTALLED[app][0], app, url: INSTALLED[app][1] })),
  }
  const calls = []
  const resolve = app => Object.keys(INSTALLED).find(id => id.toLowerCase() === app.toLowerCase() || INSTALLED[id][0].toLowerCase() === app.toLowerCase())
  const spawn = async (cmd, args) => {
    calls.push([cmd, ...args])
    if (cmd === 'killall') return ok('')
    if (cmd === 'osascript' && args[0] === '-l') {
      assert.equal(args[3], MAC_DOCK_SCRIPT, 'the real script is what runs')
      const request = JSON.parse(args.at(-1))
      if (request.op === 'read') return ok(JSON.stringify(prefs))
      if (request.op === 'write') {
        for (const [key, value] of Object.entries(request.values)) prefs[key === 'show-recents' ? 'show_recents' : key] = value
        return ok('{"ok":true}')
      }
      const id = resolve(request.app)
      const at = prefs.pinned.findIndex(tile => tile.app === id || tile.name.toLowerCase() === request.app.toLowerCase())
      if (request.op === 'unpin') {
        if (at < 0) return ok(JSON.stringify({ ok: false, changed: false, reason: 'not_pinned', app: request.app }))
        const [was] = prefs.pinned.splice(at, 1)
        return ok(JSON.stringify({ ok: true, changed: true, removedAt: at, app: was.app, name: was.name }))
      }
      if (at >= 0) {
        const target = Math.max(0, Math.min(request.index ?? at, prefs.pinned.length - 1))
        if (target === at) return ok(JSON.stringify({ ok: true, changed: false, index: at, app: prefs.pinned[at].app }))
        const [tile] = prefs.pinned.splice(at, 1)
        prefs.pinned.splice(target, 0, tile)
        return ok(JSON.stringify({ ok: true, changed: true, index: target, from: at, app: tile.app, name: tile.name }))
      }
      if (!id) return ok(JSON.stringify({ ok: false, changed: false, reason: 'app_not_found', app: request.app }))
      const target = request.index === undefined ? prefs.pinned.length : Math.min(request.index, prefs.pinned.length)
      prefs.pinned.splice(target, 0, { name: INSTALLED[id][0], app: id, url: INSTALLED[id][1] })
      return ok(JSON.stringify({ ok: true, changed: true, index: target, app: id, name: INSTALLED[id][0] }))
    }
    if (cmd === 'osascript' && args[0] === '-e') {
      if (!automation) return failed('execution error: Not authorized to send Apple events to System Events. (-1743)')
      for (const line of args[1].split('\n')) {
        let match
        if ((match = /^set autohide to (true|false)$/.exec(line))) prefs.autohide = match[1] === 'true'
        if ((match = /^set screen edge to (\w+)$/.exec(line))) prefs.orientation = match[1]
        if ((match = /^set dock size to ([\d.]+)$/.exec(line))) prefs.tilesize = Math.round(16 + Number(match[1]) * 112)
        if ((match = /^set magnification to (true|false)$/.exec(line))) prefs.magnification = match[1] === 'true'
        if ((match = /^set show recents to (true|false)$/.exec(line))) prefs.show_recents = match[1] === 'true'
      }
      return ok('')
    }
    return failed(`unexpected ${cmd}`)
  }
  const native = baseNative({
    dockItems: () => ({
      running: true,
      rect: { x: 400, y: 900, width: 700, height: 80 },
      items: [
        { title: 'Finder', kind: 'app', running: true, badge: null, url: 'file:///System/Library/CoreServices/Finder.app/' },
        ...prefs.pinned.map(tile => ({ title: tile.name, kind: 'app', running: tile.app === 'com.apple.Safari' || tile.app === 'com.apple.mail', badge: tile.app === 'com.apple.mail' ? '3' : null, url: tile.url })),
        { title: 'Slack', kind: 'app', running: true, badge: '1', url: 'file:///Applications/Slack.app/' },
        { title: 'Downloads', kind: 'folder', running: false, badge: null, url: 'file:///Users/me/Downloads/' },
        { title: 'Bin', kind: 'trash', running: false, badge: null, url: null },
      ],
    }),
  })
  return { prefs, calls, spawn, native }
}

const dockScripts = calls => calls.filter(([cmd, first]) => cmd === 'osascript' && first === '-l').map(call => JSON.parse(call.at(-1)).op)
const restarts = calls => calls.filter(([cmd]) => cmd === 'killall').length

test('macOS: get merges the preferences with the accessibility read (Finder, pinned, running, badges, the frame)', async () => {
  const mac = fakeMac()
  const client = await server(mac.native, mac.spawn, { platform: 'darwin' })
  try {
    const dock = payload(await client.callTool('dock', {}))
    assert.equal(dock.source, 'macos_dock')
    assert.equal(dock.position, 'bottom', 'no orientation in the preferences is the bottom')
    assert.equal(dock.autohide, false)
    assert.equal(dock.size, 48)
    assert.equal(dock.show_recents, true)
    assert.deepEqual(dock.rect, { x: 400, y: 900, width: 700, height: 80 })
    assert.deepEqual(dock.items.map(item => [item.name, item.pinned, item.running]), [
      ['Finder', true, true], ['Safari', true, true], ['Mail', true, true], ['Notes', true, false], ['Slack', false, true],
    ])
    assert.equal(dock.items[0].fixed, true)
    assert.equal(dock.items[2].badge, '3')
    assert.equal(dock.items[4].app, 'com.tinyspeck.slackmacgap', 'a running app that is not pinned is named from the running apps')
    assert.deepEqual(dock.can, { set: ['autohide', 'position', 'size', 'magnification', 'show_recents'], pin: true, unpin: true })
    assert.equal(restarts(mac.calls), 0, 'reading never restarts the Dock')
  } finally { await client.close() }
})

test('macOS: set goes through System Events live, reads each setting back, refuses what the Dock lacks, and undoes', async () => {
  const mac = fakeMac()
  const client = await server(mac.native, mac.spawn, { platform: 'darwin' })
  try {
    const reply = payload(await client.callTool('dock', { action: 'set', autohide: true, size: 40, position: 'left', alignment: 'left' }))
    const script = mac.calls.find(([cmd, first]) => cmd === 'osascript' && first === '-e')[2]
    assert.match(script, /tell application "System Events" to tell dock preferences/)
    assert.match(script, /set autohide to true\nset screen edge to left\nset dock size to 0\.2143/)
    assert.deepEqual(reply.settings.map(item => [item.setting, item.result]), [['autohide', 'verified'], ['position', 'verified'], ['size', 'verified']])
    assert.deepEqual(reply.unsupported.map(item => item.setting), ['alignment'])
    assert.equal(reply.via, 'system_events')
    assert.equal(reply.effect, 'verified', 'every setting that was applied read back; the one the Dock lacks is listed apart')
    assert.equal(restarts(mac.calls), 0, 'System Events applies them without restarting the Dock')
    assert.match(reply.undo, /undo/)

    const top = payload(await client.callTool('dock', { action: 'set', position: 'top' }))
    assert.match(top.unsupported[0].reason, /never at the top/)

    const undone = payload(await client.callTool('dock', { action: 'undo' }))
    assert.deepEqual(undone.settings.map(item => [item.setting, item.now, item.result]), [['autohide', false, 'verified'], ['position', 'bottom', 'verified'], ['size', 48, 'verified']])
    assert.equal(mac.prefs.autohide, false)
    assert.equal(payload(await client.callTool('dock', { action: 'undo' })).error, 'invalid_arguments', 'one level of undo')
  } finally { await client.close() }
})

test('macOS: without Automation for System Events the preferences are written and the Dock restarted, and the reply says so', async () => {
  const mac = fakeMac({ automation: false })
  const client = await server(mac.native, mac.spawn, { platform: 'darwin' })
  try {
    const reply = payload(await client.callTool('dock', { action: 'set', autohide: true, show_recents: false }))
    assert.equal(reply.via, 'dock_restart')
    assert.match(reply.note, /Automation/)
    assert.equal(restarts(mac.calls), 1)
    assert.equal(mac.prefs.autohide, true)
    assert.equal(mac.prefs.show_recents, false)
    assert.equal(reply.effect, 'verified')
  } finally { await client.close() }
})

test('macOS: pin at an index, move an app already pinned, unpin, and undo each; the Dock restarts only when something changed', async () => {
  const mac = fakeMac()
  const client = await server(mac.native, mac.spawn, { platform: 'darwin' })
  const pinnedApps = () => mac.prefs.pinned.map(tile => tile.app)
  try {
    const pinned = payload(await client.callTool('dock', { action: 'pin', app: 'TextEdit', index: 1 }))
    assert.equal(pinned.pinned, 'com.apple.TextEdit')
    assert.equal(pinned.index, 1)
    assert.equal(pinned.effect, 'verified')
    assert.equal(pinned.via, 'dock_restart')
    assert.deepEqual(pinnedApps(), ['com.apple.Safari', 'com.apple.TextEdit', 'com.apple.mail', 'com.apple.Notes'])
    assert.equal(restarts(mac.calls), 1)

    payload(await client.callTool('dock', { action: 'undo' }))
    assert.deepEqual(pinnedApps(), ['com.apple.Safari', 'com.apple.mail', 'com.apple.Notes'], 'undo of a new pin unpins it')

    const moved = payload(await client.callTool('dock', { action: 'pin', app: 'com.apple.Notes', index: 0 }))
    assert.equal(moved.moved_from, 2)
    assert.deepEqual(pinnedApps(), ['com.apple.Notes', 'com.apple.Safari', 'com.apple.mail'])
    payload(await client.callTool('dock', { action: 'undo' }))
    assert.deepEqual(pinnedApps(), ['com.apple.Safari', 'com.apple.mail', 'com.apple.Notes'], 'undo of a move puts it back')

    const before = restarts(mac.calls)
    const same = payload(await client.callTool('dock', { action: 'pin', app: 'com.apple.Safari' }))
    assert.equal(same.changed, false)
    assert.equal(same.effect, 'no_visible_change')
    assert.equal(restarts(mac.calls), before, 'nothing changed, so the Dock was not restarted')

    const removed = payload(await client.callTool('dock', { action: 'unpin', app: 'Mail' }))
    assert.equal(removed.unpinned, 'com.apple.mail')
    assert.equal(removed.effect, 'verified')
    payload(await client.callTool('dock', { action: 'undo' }))
    assert.deepEqual(pinnedApps(), ['com.apple.Safari', 'com.apple.mail', 'com.apple.Notes'], 'undo of an unpin pins it where it was')

    assert.equal(payload(await client.callTool('dock', { action: 'unpin', app: 'com.apple.TextEdit' })).error, 'not_pinned')
    assert.equal(payload(await client.callTool('dock', { action: 'unpin', app: 'Finder' })).error, 'dock_unsupported')
    assert.equal(payload(await client.callTool('dock', { action: 'pin', app: 'NoSuchApp' })).error, 'app_not_found')
    assert.equal(payload(await client.callTool('dock', { action: 'pin' })).error, 'invalid_arguments')
    assert.equal(payload(await client.callTool('dock', { action: 'set' })).error, 'invalid_arguments')
  } finally { await client.close() }
})

test('the policy holds: a blocked app is neither pinned nor unpinned', async () => {
  const saved = process.env.COMPUTER_USE_BLOCKED_APPS
  process.env.COMPUTER_USE_BLOCKED_APPS = 'com.apple.TextEdit'
  const mac = fakeMac()
  const client = await server(mac.native, mac.spawn, { platform: 'darwin' })
  try {
    const refused = payload(await client.callTool('dock', { action: 'pin', app: 'com.apple.TextEdit' }))
    assert.equal(refused.error, 'policy_denied')
    assert.ok(!dockScripts(mac.calls).includes('pin'), 'the Dock was never touched')
  } finally {
    await client.close()
    if (saved === undefined) delete process.env.COMPUTER_USE_BLOCKED_APPS
    else process.env.COMPUTER_USE_BLOCKED_APPS = saved
  }
})

test('background mode reads the Dock but refuses changing it; the user-active guard holds changes, not reads', async () => {
  const mac = fakeMac()
  const client = await server(mac.native, mac.spawn, { platform: 'darwin' })
  try {
    await client.callTool('set_mode', { mode: 'background' })
    assert.equal(payload(await client.callTool('dock', {})).source, 'macos_dock')
    const refused = payload(await client.callTool('dock', { action: 'set', autohide: true }))
    assert.equal(refused.error, 'would_take_over')
    assert.match(refused.message, /Dock or taskbar/)
  } finally { await client.close() }

  const busy = fakeMac()
  busy.native.getUserIdleTimeMs = () => 10
  const active = await server(busy.native, busy.spawn, { platform: 'darwin' })
  try {
    assert.equal(payload(await active.callTool('dock', { action: 'get' })).source, 'macos_dock')
    const refused = payload(await active.callTool('dock', { action: 'set', autohide: true }))
    assert.equal(refused.error, 'user_active')
    assert.equal(busy.prefs.autohide, false)
  } finally { await active.close() }
})

// ── Windows ──────────────────────────────────────────────────────────────────────────────────────────────────────

function fakeWindows({ build = 22631 } = {}) {
  const state = { found: true, edge: 'bottom', rect: { x: 0, y: 1032, width: 1920, height: 48 }, autohide: false, alignment: build >= 22000 ? 'center' : null, build }
  let pinned = [{ name: 'File Explorer', app: 'C:\\Windows\\explorer.exe' }, { name: 'Notepad', app: 'C:\\Windows\\System32\\notepad.exe' }]
  const scripts = []
  const spawn = async (cmd, args) => {
    assert.match(cmd, /^(powershell|pwsh)/)
    const script = Buffer.from(args.at(-1), 'base64').toString('utf16le')
    scripts.push(script)
    if (script.includes('ConvertTo-Json -InputObject $items')) return ok(JSON.stringify(pinned.length === 1 ? pinned[0] : pinned))
    if (script.includes('Unpin from taskbar')) {
      const want = /\$want = '([^']*)'/.exec(script)[1].toLowerCase()
      const before = pinned.length
      pinned = pinned.filter(item => item.name.toLowerCase() !== want && !item.app.toLowerCase().endsWith(want))
      return ok(pinned.length < before ? 'done' : 'not_found')
    }
    if (script.includes('Pin to taskbar')) return ok('no_verb')
    return failed('unexpected script')
  }
  const native = baseNative({
    taskbarState: () => ({ ...state }),
    taskbarSet: request => {
      if (request.autohide !== undefined) state.autohide = request.autohide
      if (request.alignment) state.alignment = request.alignment
      return { ...state, failures: [] }
    },
  })
  return { state, scripts, spawn, native }
}

test('Windows: the taskbar read (edge, autohide, alignment, pinned shortcuts) and what it can change', async () => {
  const win = fakeWindows()
  const client = await server(win.native, win.spawn, { platform: 'win32' })
  try {
    const bar = payload(await client.callTool('dock', {}))
    assert.equal(bar.source, 'windows_taskbar')
    assert.equal(bar.position, 'bottom')
    assert.equal(bar.alignment, 'center')
    assert.deepEqual(bar.items.map(item => item.name), ['File Explorer', 'Notepad'])
    assert.deepEqual(bar.can, { set: ['autohide', 'alignment'], pin: false, unpin: true })

    const set = payload(await client.callTool('dock', { action: 'set', autohide: true, alignment: 'left', position: 'left', size: 32 }))
    assert.deepEqual(set.settings.map(item => [item.setting, item.result]), [['autohide', 'verified'], ['alignment', 'verified']])
    assert.deepEqual(set.unsupported.map(item => item.setting), ['position', 'size'])
    assert.match(set.unsupported[0].reason, /keeps the taskbar at the bottom/)
    payload(await client.callTool('dock', { action: 'undo' }))
    assert.equal(win.state.autohide, false)
    assert.equal(win.state.alignment, 'center')
  } finally { await client.close() }
})

test('Windows: unpin through the shell verb and read back; pin is the person\'s, and the refusal offers hand_off', async () => {
  const win = fakeWindows()
  const client = await server(win.native, win.spawn, { platform: 'win32' })
  try {
    const removed = payload(await client.callTool('dock', { action: 'unpin', app: 'notepad.exe' }))
    assert.equal(removed.effect, 'verified')
    assert.deepEqual(removed.items, ['File Explorer'])
    const refused = payload(await client.callTool('dock', { action: 'pin', app: 'Notepad' }))
    assert.equal(refused.error, 'dock_unsupported')
    assert.match(refused.message, /only the person pin/)
    assert.equal(refused.next_call.tool, 'hand_off')
    assert.match(refused.next_call.arguments.message, /pin Notepad/)
  } finally { await client.close() }

  const old = fakeWindows({ build: 19045 })
  const ten = await server(old.native, old.spawn, { platform: 'win32' })
  try {
    assert.deepEqual(payload(await ten.callTool('dock', {})).can.set, ['autohide'])
    assert.match(payload(await ten.callTool('dock', { action: 'set', alignment: 'left' })).unsupported[0].reason, /Windows 10/)
  } finally { await ten.close() }
})

// ── Linux ────────────────────────────────────────────────────────────────────────────────────────────────────────

function desktopFiles() {
  const root = mkdtempSync(join(tmpdir(), 'dock-apps-'))
  const apps = join(root, 'applications')
  mkdirSync(apps)
  const entry = (file, name) => writeFileSync(join(apps, file), `[Desktop Entry]\nType=Application\nName=${name}\nName[de]=Anders\nExec=${file}\n`)
  entry('firefox.desktop', 'Firefox')
  entry('org.gnome.Nautilus.desktop', 'Files')
  entry('org.gnome.TextEditor.desktop', 'Text Editor')
  entry('org.kde.dolphin.desktop', 'Dolphin')
  return root
}

async function withEnv(values, run) {
  const saved = Object.fromEntries(Object.keys(values).map(key => [key, process.env[key]]))
  Object.assign(process.env, values)
  try { return await run() } finally {
    for (const [key, value] of Object.entries(saved)) { if (value === undefined) delete process.env[key]; else process.env[key] = value }
  }
}

function fakeGnome({ dock = true } = {}) {
  const settings = new Map([
    ['org.gnome.shell favorite-apps', "['firefox.desktop', 'org.gnome.Nautilus.desktop']"],
    ['dash-to-dock dock-position', "'BOTTOM'"], ['dash-to-dock dock-fixed', 'true'], ['dash-to-dock autohide', 'true'],
    ['dash-to-dock dash-max-icon-size', '48'],
  ])
  const calls = []
  const spawn = async (cmd, args) => {
    calls.push([cmd, ...args])
    assert.equal(cmd, 'gsettings')
    const [verb, schema, key, value] = args
    const short = schema === 'org.gnome.shell.extensions.dash-to-dock' ? 'dash-to-dock' : schema
    if (short === 'dash-to-dock' && !dock) return failed('No such schema')
    if (verb === 'list-keys') return ok('dock-position\ndock-fixed\n')
    if (verb === 'list-recursively') {
      return ok([...settings].filter(([name]) => name.startsWith('dash-to-dock ')).map(([name, text]) => `${schema} ${name.split(' ')[1]} ${text}`).join('\n'))
    }
    if (verb === 'get') return ok(settings.get(`${short} ${key}`) ?? '')
    if (verb === 'set') { settings.set(`${short} ${key}`, value); return ok('') }
    return failed('unexpected')
  }
  return { settings, calls, spawn }
}

test('GNOME with a dock: settings through dash-to-dock, pins through favorite-apps, by desktop id or by name', async () => {
  const root = desktopFiles()
  await withEnv({ XDG_CURRENT_DESKTOP: 'ubuntu:GNOME', XDG_DATA_HOME: root, XDG_DATA_DIRS: '/nonexistent' }, async () => {
    const gnome = fakeGnome()
    const client = await server(baseNative(), gnome.spawn, { platform: 'linux' })
    try {
      const dock = payload(await client.callTool('dock', {}))
      assert.equal(dock.source, 'gnome_dash_to_dock')
      assert.equal(dock.position, 'bottom')
      assert.equal(dock.autohide, false, 'a fixed dock does not hide')
      assert.equal(dock.size, 48)
      assert.deepEqual(dock.items.map(item => [item.name, item.app]), [['Firefox', 'firefox.desktop'], ['Files', 'org.gnome.Nautilus.desktop']])

      const set = payload(await client.callTool('dock', { action: 'set', autohide: true, position: 'left', size: 36, magnification: true }))
      assert.deepEqual(set.settings.map(item => [item.setting, item.result]), [['autohide', 'verified'], ['position', 'verified'], ['size', 'verified']])
      assert.deepEqual(set.unsupported.map(item => item.setting), ['magnification'])
      assert.equal(gnome.settings.get('dash-to-dock dock-fixed'), 'false')
      assert.equal(gnome.settings.get('dash-to-dock dock-position'), "'LEFT'")

      const pinned = payload(await client.callTool('dock', { action: 'pin', app: 'Text Editor', index: 0 }))
      assert.equal(pinned.pinned, 'org.gnome.TextEditor.desktop')
      assert.equal(pinned.effect, 'verified')
      assert.equal(gnome.settings.get('org.gnome.shell favorite-apps'), "['org.gnome.TextEditor.desktop', 'firefox.desktop', 'org.gnome.Nautilus.desktop']")
      const removed = payload(await client.callTool('dock', { action: 'unpin', app: 'nautilus' }))
      assert.equal(removed.unpinned, 'org.gnome.Nautilus.desktop')
      payload(await client.callTool('dock', { action: 'undo' }))
      assert.equal(gnome.settings.get('org.gnome.shell favorite-apps'), "['org.gnome.TextEditor.desktop', 'firefox.desktop', 'org.gnome.Nautilus.desktop']")
      assert.equal(payload(await client.callTool('dock', { action: 'pin', app: 'Blender' })).error, 'app_not_found')
    } finally { await client.close() }

    const plain = fakeGnome({ dock: false })
    const bare = await server(baseNative(), plain.spawn, { platform: 'linux' })
    try {
      const dock = payload(await bare.callTool('dock', {}))
      assert.equal(dock.source, 'gnome_favorites')
      assert.deepEqual(dock.can.set, [])
      const set = payload(await bare.callTool('dock', { action: 'set', autohide: true }))
      assert.match(set.unsupported[0].reason, /only in the overview/)
      assert.equal(set.effect, 'no_visible_change')
      assert.equal(payload(await bare.callTool('dock', { action: 'pin', app: 'firefox' })).changed, false, 'already pinned')
    } finally { await bare.close() }
  })
})

function fakeKde() {
  const panels = [
    { location: 'top', hiding: 'none', height: 28, tasks: null, launchers: null },
    { location: 'bottom', hiding: 'none', height: 44, tasks: 'org.kde.plasma.icontasks', launchers: ['applications:org.kde.dolphin.desktop', 'preferred://browser'] },
  ]
  const scripts = []
  const spawn = async (cmd, args) => {
    assert.equal(cmd, 'gdbus')
    assert.deepEqual(args.slice(0, 8), ['call', '--session', '--dest', 'org.kde.plasmashell', '--object-path', '/PlasmaShell', '--method', 'org.kde.PlasmaShell.evaluateScript'])
    const script = parseGVariantStrings(args[8])[0]
    scripts.push(script)
    const request = JSON.parse(/^var req = (.*);$/m.exec(script)[1])
    const chosen = panels.findIndex(panel => panel.tasks)
    if (request.op === 'set') Object.assign(panels[chosen], { ...(request.location ? { location: request.location } : {}), ...(request.hiding ? { hiding: request.hiding } : {}), ...(request.height ? { height: request.height } : {}) })
    if (request.op === 'launchers') panels[chosen].launchers = request.launchers
    return ok(`(${gvariantString(JSON.stringify({ chosen, panels }))},)\n`)
  }
  return { panels, scripts, spawn }
}

test('KDE Plasma: the panel with the task manager, its launchers, location, hiding and thickness', async () => {
  const root = desktopFiles()
  await withEnv({ XDG_CURRENT_DESKTOP: 'KDE', XDG_DATA_HOME: root, XDG_DATA_DIRS: '/nonexistent' }, async () => {
    const kde = fakeKde()
    const client = await server(baseNative(), kde.spawn, { platform: 'linux' })
    try {
      const panel = payload(await client.callTool('dock', {}))
      assert.equal(panel.source, 'kde_panel')
      assert.equal(panel.position, 'bottom')
      assert.equal(panel.size, 44)
      assert.deepEqual(panel.items.map(item => item.app), ['org.kde.dolphin.desktop', 'preferred://browser'])
      const set = payload(await client.callTool('dock', { action: 'set', autohide: true, position: 'left', size: 56 }))
      assert.deepEqual(set.settings.map(item => item.result), ['verified', 'verified', 'verified'])
      assert.equal(kde.panels[1].hiding, 'autohide')
      const pinned = payload(await client.callTool('dock', { action: 'pin', app: 'firefox', index: 1 }))
      assert.equal(pinned.effect, 'verified')
      assert.deepEqual(kde.panels[1].launchers, ['applications:org.kde.dolphin.desktop', 'applications:firefox.desktop', 'preferred://browser'])
      assert.equal(payload(await client.callTool('dock', { action: 'unpin', app: 'dolphin' })).unpinned, 'org.kde.dolphin.desktop')
    } finally { await client.close() }
  })
})

test('another Linux desktop is refused by name, and XFCE sets autohide and size but pins nothing', async () => {
  await withEnv({ XDG_CURRENT_DESKTOP: 'LXQt', DESKTOP_SESSION: 'lxqt' }, async () => {
    const client = await server(baseNative(), async () => failed('nothing should run'), { platform: 'linux' })
    try {
      const dock = payload(await client.callTool('dock', {}))
      assert.equal(dock.source, 'linux_unsupported')
      assert.match(dock.note, /LXQt/)
      assert.equal(payload(await client.callTool('dock', { action: 'pin', app: 'firefox' })).error, 'dock_unsupported')
    } finally { await client.close() }
  })
  await withEnv({ XDG_CURRENT_DESKTOP: 'XFCE', DESKTOP_SESSION: 'xfce' }, async () => {
    const values = new Map([['/panels/panel-1/autohide-behavior', '0'], ['/panels/panel-1/size', '30']])
    const spawn = async (cmd, args) => {
      assert.equal(cmd, 'xfconf-query')
      const path = args[args.indexOf('-p') + 1]
      if (path === '/panels') return ok('Value is an array with 2 items:\n\n1\n2\n')
      const set = args.indexOf('-s')
      if (set >= 0) { values.set(path, args[set + 1]); return ok('') }
      return values.has(path) ? ok(`${values.get(path)}\n`) : failed('no such property')
    }
    const client = await server(baseNative(), spawn, { platform: 'linux' })
    try {
      const set = payload(await client.callTool('dock', { action: 'set', autohide: true, size: 40, position: 'left' }))
      assert.deepEqual(set.settings.map(item => [item.setting, item.result]), [['autohide', 'verified'], ['size', 'verified']])
      assert.equal(values.get('/panels/panel-1/autohide-behavior'), '2')
      assert.equal(payload(await client.callTool('dock', { action: 'pin', app: 'firefox' })).error, 'dock_unsupported')
    } finally { await client.close() }
  })
})

// ── The parsers ──────────────────────────────────────────────────────────────────────────────────────────────────

test('GVariant strings and gdbus replies parse and quote both ways; launcher ids; desktop kinds', () => {
  assert.deepEqual(parseGVariantStrings("['a.desktop', 'it\\'s.desktop', \"b.desktop\"]"), ['a.desktop', "it's.desktop", 'b.desktop'])
  assert.deepEqual(parseGVariantStrings('@as []'), [])
  assert.deepEqual(parseGVariantStrings(gvariantStrings(['x\\y.desktop', "o'k.desktop"])), ['x\\y.desktop', "o'k.desktop"])
  assert.equal(gvariantStrings([]), '@as []')
  assert.equal(parseGdbusString("('{\"a\":\"it\\'s\\\\n\"}',)"), '{"a":"it\'s\\n"}')
  assert.equal(parseGdbusString("('caf\\u00e9',)"), 'café')
  assert.equal(parseGdbusString('()'), null)
  assert.equal(launcherId('applications:firefox.desktop'), 'firefox.desktop')
  assert.equal(launcherId('file:///usr/share/applications/org.kde.konsole.desktop'), 'org.kde.konsole.desktop')
  assert.equal(launcherId('preferred://browser'), 'preferred://browser')
  assert.equal(linuxDesktopKind({ XDG_CURRENT_DESKTOP: 'ubuntu:GNOME' }), 'gnome')
  assert.equal(linuxDesktopKind({ XDG_CURRENT_DESKTOP: 'KDE' }), 'kde')
  assert.equal(linuxDesktopKind({ DESKTOP_SESSION: 'plasma' }), 'kde')
  assert.equal(linuxDesktopKind({ XDG_CURRENT_DESKTOP: 'XFCE' }), 'xfce')
  assert.equal(linuxDesktopKind({ XDG_CURRENT_DESKTOP: 'sway' }), 'other')
  assert.match(kdeScript({ op: 'launchers', launchers: ['applications:a.desktop'] }), /^var req = \{"op":"launchers","launchers":\["applications:a.desktop"\]\};/)
})

test('a .desktop id is found by id, by the last part of a reverse-DNS id, or by Name, never by a translated Name', () => {
  const root = desktopFiles()
  const dirs = applicationDirs({ XDG_DATA_HOME: root, XDG_DATA_DIRS: '/nonexistent' }, '/home/nobody')
  assert.equal(dirs[0], join(root, 'applications'))
  const files = { list: dir => { try { return readdirSync(dir) } catch { return [] } }, read: path => { try { return readFileSync(path, 'utf8') } catch { return undefined } }, exists: () => true }
  assert.deepEqual(resolveDesktopId('firefox', dirs, files), { id: 'firefox.desktop', name: 'Firefox' })
  assert.deepEqual(resolveDesktopId('FIREFOX.desktop', dirs, files), { id: 'firefox.desktop', name: 'Firefox' })
  assert.deepEqual(resolveDesktopId('nautilus', dirs, files), { id: 'org.gnome.Nautilus.desktop', name: 'Files' })
  assert.deepEqual(resolveDesktopId('text editor', dirs, files), { id: 'org.gnome.TextEditor.desktop', name: 'Text Editor' })
  assert.equal(resolveDesktopId('Anders', dirs, files), null)
})

test('get_tool_guide sends Dock and taskbar tasks to dock, and arranging tasks still to arrange_windows', async () => {
  const { lookupToolGuide } = await import('../dist/session/tool-guide.js')
  for (const task of ['hide the dock', 'pin Safari to the taskbar', 'move the taskbar to the left', 'make the Dock icons smaller', 'unpin Mail from the dock', 'auto-hide the panel']) {
    assert.deepEqual(lookupToolGuide(task).toolSequence, ['dock'], task)
  }
  assert.deepEqual(lookupToolGuide('arrange Blender and Safari side by side').toolSequence, ['list_windows', 'arrange_windows'])
})

// ── The real JXA script, against a scratch preferences domain (the person's Dock is never touched) ──────────────

test('macOS: the Dock script reads, pins at an index, moves, unpins and writes settings in a scratch domain', { skip: process.platform !== 'darwin' }, () => {
  const domain = `com.zavora.computer-use-mcp.dock-test-${process.pid}`
  const run = request => JSON.parse(execFileSync('osascript', ['-l', 'JavaScript', '-e', MAC_DOCK_SCRIPT, JSON.stringify({ ...request, domain })], { encoding: 'utf8' }).trim())
  try {
    assert.deepEqual(run({ op: 'read' }).pinned, [])
    assert.equal(run({ op: 'pin', app: '/System/Applications/TextEdit.app' }).index, 0)
    const calculator = run({ op: 'pin', app: 'com.apple.calculator', index: 0 })
    assert.deepEqual([calculator.index, calculator.app, calculator.name], [0, 'com.apple.calculator', 'Calculator'])
    const moved = run({ op: 'pin', app: 'TextEdit', index: 0 })
    assert.deepEqual([moved.from, moved.index, moved.changed], [1, 0, true])
    assert.deepEqual(run({ op: 'read' }).pinned.map(tile => tile.app), ['com.apple.TextEdit', 'com.apple.calculator'])
    assert.equal(run({ op: 'pin', app: 'NoSuchApp123' }).reason, 'app_not_found')
    assert.equal(run({ op: 'unpin', app: 'com.apple.calculator' }).removedAt, 1)
    assert.equal(run({ op: 'unpin', app: 'com.apple.calculator' }).reason, 'not_pinned')
    run({ op: 'write', values: { autohide: true, orientation: 'left', tilesize: 40, 'show-recents': false } })
    const read = run({ op: 'read' })
    assert.deepEqual([read.autohide, read.orientation, read.tilesize, read.show_recents], [true, 'left', 40, false])
  } finally {
    try { execFileSync('defaults', ['delete', domain], { stdio: 'ignore' }) } catch { /* never written */ }
    try { execFileSync('rm', ['-f', join(process.env.HOME, 'Library/Preferences', `${domain}.plist`)]) } catch { /* gone */ }
  }
})
