// 8.0: system keys (sound, media, brightness, the browser and launch keys) and system shortcuts by name, on every OS.
process.env.COMPUTER_USE_AUDIT_LOG = 'false'
import assert from 'node:assert/strict'
import test from 'node:test'
import {
  isSystemKeyText,
  linuxDesktop,
  normalizeHeldKeys,
  normalizeKeyCombo,
  systemKeyPress,
  validKeyNames,
} from '../dist/session/keys.js'
import { backgroundRoute } from '../dist/session/background-mode.js'
import { REFUSALS } from '../dist/session/contract.js'
import { createSession } from '../dist/session.js'
import { lookupToolGuide } from '../dist/session/tool-guide.js'

const refusedWith = code => error => error.details?.error === code

test('system keys and their aliases resolve on every platform that has them', () => {
  for (const platform of ['darwin', 'win32', 'linux']) {
    for (const [text, combo] of Object.entries({
      volume_up: 'volume_up', VolumeUp: 'volume_up', vol_down: 'volume_down', audio_mute: 'mute', play: 'play_pause',
      next: 'next_track', prev: 'previous_track', 'shift+alt+volume_up': 'shift+alt+volume_up',
    })) assert.equal(normalizeKeyCombo(text, platform), combo, `${text} on ${platform}`)
  }
  assert.equal(normalizeKeyCombo('brightness_up', 'darwin'), 'brightness_up')
  assert.equal(normalizeKeyCombo('eject', 'linux'), 'eject')
  assert.equal(normalizeKeyCombo('print_screen', 'win32'), 'printscreen')
  assert.equal(normalizeKeyCombo('ins', 'darwin'), 'insert')
  assert.equal(normalizeKeyCombo('context_menu', 'linux'), 'menu')
  for (const name of ['volume_up', 'play_pause', 'spotlight', 'show_desktop', 'mission_control']) assert.ok(validKeyNames().includes(name), name)
})

test('a key a platform has no event for is refused with what does the job there', () => {
  assert.throws(() => normalizeKeyCombo('brightness_up', 'win32'), error => refusedWith('system_key_unavailable')(error) && /system_settings/.test(error.message))
  assert.throws(() => normalizeKeyCombo('printscreen', 'darwin'), error => refusedWith('system_key_unavailable')(error) && /cmd\+shift\+3/.test(error.message))
  assert.throws(() => normalizeKeyCombo('browser_back', 'darwin'), error => /cmd\+\[/.test(error.message))
  assert.throws(() => normalizeKeyCombo('media_stop', 'darwin'), refusedWith('system_key_unavailable'))
  assert.throws(() => normalizeKeyCombo('rewind', 'win32'), refusedWith('system_key_unavailable'))
  assert.equal(normalizeKeyCombo('browser_back', 'win32'), 'browser_back')
})

test('chords that end or leave the session, or that only the person may press, are refused', () => {
  assert.throws(() => normalizeKeyCombo('ctrl+alt+delete', 'win32'), error => refusedWith('key_refused')(error) && /secure attention/.test(error.message))
  assert.throws(() => normalizeKeyCombo('ctrl+alt+backspace', 'linux'), refusedWith('key_refused'))
  assert.throws(() => normalizeKeyCombo('ctrl+alt+del', 'linux'), refusedWith('key_refused'))
  assert.throws(() => normalizeKeyCombo('ctrl+alt+f2', 'linux'), error => /virtual terminal/.test(error.message))
  assert.throws(() => normalizeKeyCombo('cmd+alt+shift+q', 'darwin'), refusedWith('key_refused'))
  assert.throws(() => normalizeKeyCombo('ctrl+eject', 'darwin'), refusedWith('key_refused'))
  // The same keys without the dangerous part, and on a platform where they mean nothing special, pass.
  assert.equal(normalizeKeyCombo('ctrl+alt+delete', 'darwin'), 'ctrl+alt+delete')
  assert.equal(normalizeKeyCombo('ctrl+alt+f13', 'linux'), 'ctrl+alt+f13')
  assert.equal(normalizeKeyCombo('cmd+shift+q', 'darwin'), 'cmd+shift+q')
  assert.equal(normalizeKeyCombo('ctrl+alt+t', 'linux'), 'ctrl+alt+t')
  assert.equal(REFUSALS.key_refused.next({ text: 'ctrl+alt+f2' }, 'key', {}).tool, 'hand_off')
  for (const code of ['system_key_unavailable', 'system_key_failed']) assert.ok(REFUSALS[code], code)
})

test('shortcuts by name resolve to each platform\'s own default key, or a command, or a refusal', () => {
  const keys = (text, platform, env = {}) => systemKeyPress(text, platform, env)
  assert.deepEqual(keys('spotlight', 'darwin'), { kind: 'keys', name: 'spotlight', combo: 'cmd+space', shortcut: true })
  assert.equal(keys('spotlight', 'win32').combo, 'win+s')
  assert.equal(keys('spotlight', 'linux', { XDG_CURRENT_DESKTOP: 'KDE' }).combo, 'alt+space')
  assert.equal(keys('spotlight', 'linux', { XDG_CURRENT_DESKTOP: 'ubuntu:GNOME' }).combo, 'super')
  assert.match(keys('spotlight', 'linux', { XDG_CURRENT_DESKTOP: 'ubuntu:GNOME' }).note, /GNOME's default key/)
  assert.equal(keys('Show Desktop', 'win32').combo, 'win+d')
  assert.equal(keys('show-desktop', 'linux', { XDG_CURRENT_DESKTOP: 'XFCE' }).combo, 'ctrl+alt+d')
  assert.equal(keys('mission control', 'darwin').name, 'overview')
  assert.equal(keys('mission control', 'darwin').combo, 'ctrl+up')
  assert.equal(keys('task_view', 'win32').combo, 'win+tab')
  assert.equal(keys('start_menu', 'win32').combo, 'win')
  assert.equal(keys('app_switcher', 'darwin').combo, 'cmd+tab')
  assert.equal(keys('screenshot', 'win32').combo, 'win+printscreen')
  assert.equal(keys('task_manager', 'darwin').combo, 'cmd+alt+escape')
  assert.deepEqual(keys('lock_screen', 'win32'), { kind: 'command', name: 'lock_screen', argv: ['rundll32.exe', 'user32.dll,LockWorkStation'] })
  assert.deepEqual(keys('lock', 'linux', { XDG_CURRENT_DESKTOP: 'GNOME' }).argv, ['loginctl', 'lock-session'])
  assert.equal(keys('lock_screen', 'darwin').combo, 'ctrl+cmd+q')
  assert.throws(() => keys('launchpad', 'darwin'), error => refusedWith('system_key_unavailable')(error) && /open_application/.test(error.message))
  assert.throws(() => keys('overview', 'linux', { XDG_CURRENT_DESKTOP: 'XFCE' }), refusedWith('system_key_unavailable'))
  assert.throws(() => keys('emoji_picker', 'linux'), refusedWith('system_key_unavailable'))
  assert.equal(linuxDesktop({ XDG_CURRENT_DESKTOP: 'sway' }), 'other')
})

test('only system keys and shortcuts take the system route; every other combo is left to key as before', () => {
  assert.deepEqual(systemKeyPress('shift+alt+volume_up', 'darwin'), { kind: 'keys', name: 'volume_up', combo: 'shift+alt+volume_up', shortcut: false })
  assert.equal(systemKeyPress('cmd+c', 'darwin'), undefined)
  assert.equal(systemKeyPress('return', 'win32'), undefined)
  assert.equal(systemKeyPress('not a key at all', 'linux'), undefined)
  assert.equal(isSystemKeyText('volume_up', 'darwin'), true)
  assert.equal(isSystemKeyText('brightness_up', 'win32'), true, 'unavailable here still names a system key')
  assert.equal(isSystemKeyText('cmd+c', 'darwin'), false)
  assert.equal(isSystemKeyText(undefined, 'darwin'), false)
})

test('system keys are pressed, never held', () => {
  assert.throws(() => normalizeHeldKeys(['volume_up'], 'win32'), refusedWith('invalid_arguments'))
  assert.deepEqual(normalizeHeldKeys(['shift', 'c'], 'darwin'), ['shift', 'c'])
})

test('background mode refuses system keys and shortcuts, and points at system_settings', () => {
  const refused = backgroundRoute('key', { text: 'volume_up' }, 'darwin')
  assert.equal(refused.ok, false)
  assert.equal(refused.refusal.next_call.tool, 'system_settings')
  assert.equal(backgroundRoute('key', { text: 'show_desktop' }, 'darwin').ok, false)
  assert.equal(backgroundRoute('key', { text: 'cmd+c' }, 'darwin').route, 'pid')
})

test('the tool guide sends media, lock and desktop shortcuts to key', () => {
  for (const task of ['pause the music', 'lock the screen', 'show the desktop', 'open mission control', 'open the start menu', 'skip to the next track']) {
    assert.deepEqual(lookupToolGuide(task).toolSequence, ['key'], task)
  }
  assert.deepEqual(lookupToolGuide('set the volume to 30').toolSequence, ['system_settings'])
  // A task in a named player is the app's own route (Music's AppleScript), not the media keys.
  assert.notDeepEqual(lookupToolGuide('play a song in Music').toolSequence, ['key'])
})

/** A session on a fake Linux desktop whose volume moves when the native layer presses a sound key. */
function linuxSession({ step = 5, start = 40 } = {}) {
  const state = { volume: start, mute: false, pressed: [], spawned: [] }
  const native = {
    getDisplaySize: () => ({ width: 1280, height: 800, pixelWidth: 1280, pixelHeight: 800, scaleFactor: 1 }),
    listDisplays: () => [{ id: 1, x: 0, y: 0, width: 1280, height: 800 }],
    getFrontmostApp: () => ({ bundleId: 'org.gnome.Nautilus', pid: 10 }),
    listRunningApps: () => [{ bundleId: 'org.gnome.Nautilus', pid: 10, isHidden: false }],
    activateApp: () => { throw new Error('a system key must not activate anything') },
    activateWindow: () => { throw new Error('a system key must not activate anything') },
    getUserIdleTimeMs: () => 60_000,
    keyPress: combo => {
      state.pressed.push(combo)
      if (combo === 'volume_up') state.volume = Math.min(100, state.volume + step)
      if (combo === 'volume_down') state.volume = Math.max(0, state.volume - step)
      if (combo === 'mute') state.mute = !state.mute
    },
  }
  const spawnBounded = async (cmd, args) => {
    state.spawned.push([cmd, ...args])
    if (cmd === 'wpctl' && args[0] === '--version') return { code: 0, stdout: 'wpctl 0.5', stderr: '', timedOut: false }
    if (cmd === 'wpctl' && args[0] === 'get-volume') {
      return { code: 0, stdout: `Volume: ${(state.volume / 100).toFixed(2)}${state.mute ? ' [MUTED]' : ''}`, stderr: '', timedOut: false }
    }
    if (cmd === 'loginctl') return { code: 0, stdout: '', stderr: '', timedOut: false }
    return { code: 1, stdout: '', stderr: `${cmd}: not here`, timedOut: false }
  }
  const session = createSession({ native, macosHelper: null, profile: 'full', platform: 'linux', spawnBounded })
  return { session, state }
}

const reply = result => result.structuredContent ?? JSON.parse(result.content.find(c => c.type === 'text').text)

test('a sound key is pressed without focusing anything, and the volume is read back', async () => {
  const { session, state } = linuxSession()
  try {
    const result = await session.dispatch('key', { text: 'volume_up' })
    assert.equal(result.isError, undefined, JSON.stringify(result.content))
    const body = reply(result)
    assert.equal(body.pressed, 'volume_up')
    assert.deepEqual(body.before, { volume: 40, mute: false })
    assert.deepEqual(body.after, { volume: 45, mute: false })
    assert.equal(body.effect, 'verified')
    assert.deepEqual(state.pressed, ['volume_up'])
  } finally { session.close() }
})

test('a sound key at its limit says so instead of claiming a change', async () => {
  const { session } = linuxSession({ start: 100 })
  try {
    const body = reply(await session.dispatch('key', { text: 'volume_up' }))
    assert.equal(body.effect, 'no_visible_change')
    assert.match(body.hint, /already at 100/)
  } finally { session.close() }
})

test('a shortcut presses the desktop\'s key; lock_screen runs the lock command; pid delivery is refused', async () => {
  process.env.XDG_CURRENT_DESKTOP = 'KDE'
  const { session, state } = linuxSession()
  try {
    const shown = reply(await session.dispatch('key', { text: 'show_desktop' }))
    assert.equal(shown.keys, 'super+d')
    assert.equal(shown.effect, 'unverified')
    const locked = reply(await session.dispatch('key', { text: 'lock_screen' }))
    assert.equal(locked.ran, 'loginctl lock-session')
    assert.match(locked.hint, /screen_locked/)
    assert.ok(state.spawned.some(argv => argv[0] === 'loginctl'))
    const pid = await session.dispatch('key', { text: 'play_pause', delivery: 'pid' })
    assert.equal(pid.isError, true)
    assert.deepEqual(state.pressed, ['super+d'])
  } finally {
    delete process.env.XDG_CURRENT_DESKTOP
    session.close()
  }
})
