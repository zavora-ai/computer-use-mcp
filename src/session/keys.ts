/**
 * Key names (v7.5, requirement R6).
 *
 * The native key maps know physical keys by their character ("`", "-", "[") plus a
 * few names. Agents reach for names — "grave", "backtick", "tilde", "minus" — and got
 * "Unknown key in combo: grave", with no list of what would have worked. Aliases are
 * resolved here, once, for every platform; unknown names are refused with the list.
 */

import { StructuredToolError } from './errors.js'

/** Modifier names the native layers accept. */
export const MODIFIER_NAMES = [
  'command', 'cmd', 'shift', 'option', 'alt', 'control', 'ctrl', 'fn', 'super', 'win', 'meta',
] as const

/** Physical keys the native layers accept (the union across platforms). */
export const BASE_KEY_NAMES = [
  'return', 'enter', 'tab', 'space', 'delete', 'backspace', 'forwarddelete', 'escape', 'esc', 'capslock',
  'home', 'end', 'pageup', 'pagedown', 'left', 'right', 'up', 'down',
  ...Array.from({ length: 20 }, (_, i) => `f${i + 1}`),
  ...'abcdefghijklmnopqrstuvwxyz0123456789'.split(''),
  '-', '=', '[', ']', '\\', ';', "'", ',', '.', '/', '`',
  // 8.0: the numeric keypad (Blender binds its views to it; the main-row digits do something else there).
  ...Array.from({ length: 10 }, (_, i) => `numpad${i}`),
  'numpad_decimal', 'numpad_enter', 'numpad_add', 'numpad_subtract', 'numpad_multiply', 'numpad_divide', 'numpad_equals',
  // 8.0: the PC keys that had no name.
  'insert', 'printscreen', 'scrolllock', 'pause', 'numlock', 'menu',
] as const

/**
 * 8.0: system keys, the keys a keyboard has beside the typing keys: sound, media, brightness, the keyboard light,
 * eject, and the browser and launch keys. macOS reads the sound, media, brightness, light and eject keys as system
 * events rather than key codes (the native layer posts them so); Windows and Linux as key codes. A key a platform has
 * no event for is refused by name with what does the job there.
 */
export const SYSTEM_KEY_NAMES = [
  'volume_up', 'volume_down', 'mute', 'play_pause', 'next_track', 'previous_track', 'media_stop', 'fast_forward', 'rewind',
  'brightness_up', 'brightness_down', 'keyboard_light_up', 'keyboard_light_down', 'keyboard_light_toggle', 'eject',
  'browser_back', 'browser_forward', 'browser_refresh', 'browser_stop', 'browser_search', 'browser_favorites', 'browser_home',
  'launch_mail', 'launch_calculator',
] as const

type DesktopPlatform = 'darwin' | 'win32' | 'linux'
const MAC_BROWSER = 'Mac keyboards have no browser keys: cmd+[ goes back, cmd+] forward, cmd+r reloads, cmd+l goes to the address bar.'
const WINDOWS_BRIGHTNESS = 'Windows has no key event for brightness: system_settings {action: "set", brightness} sets it.'
const WINDOWS_LIGHT = 'Windows has no key event for the keyboard light; the keyboard\'s own Fn key works it.'

/** Keys a platform has no event for: why, and what does the job there. */
const KEY_UNAVAILABLE: Readonly<Record<string, Partial<Record<DesktopPlatform, string>>>> = {
  media_stop: { darwin: 'Mac keyboards have no stop key: play_pause pauses.' },
  fast_forward: { win32: 'Windows has no fast-forward key event: next_track skips.' },
  rewind: { win32: 'Windows has no rewind key event: previous_track goes back.' },
  brightness_up: { win32: WINDOWS_BRIGHTNESS },
  brightness_down: { win32: WINDOWS_BRIGHTNESS },
  keyboard_light_up: { win32: WINDOWS_LIGHT },
  keyboard_light_down: { win32: WINDOWS_LIGHT },
  keyboard_light_toggle: { win32: WINDOWS_LIGHT },
  eject: { win32: 'Windows has no eject key event: the drive\'s Eject in File Explorer does it.' },
  printscreen: { darwin: 'Mac keyboards have no Print Screen key: key "screenshot" (cmd+shift+3) saves one to the Desktop, and the screenshot tool captures the screen for you.' },
  scrolllock: { darwin: 'Mac keyboards have no Scroll Lock (macOS reads a PC keyboard\'s as F14).' },
  pause: { darwin: 'Mac keyboards have no Pause key (macOS reads a PC keyboard\'s as F15).' },
  numlock: { darwin: 'Mac keyboards have no Num Lock; the keypad\'s Clear key is in its place.' },
  menu: { darwin: 'Mac keyboards have no menu key: click with button "right" opens a context menu.' },
  ...Object.fromEntries(['browser_back', 'browser_forward', 'browser_refresh', 'browser_stop', 'browser_search', 'browser_favorites', 'browser_home']
    .map(name => [name, { darwin: MAC_BROWSER }])),
  launch_mail: { darwin: 'Mac keyboards have no launch keys: open_application opens Mail.' },
  launch_calculator: { darwin: 'Mac keyboards have no launch keys: open_application opens Calculator.' },
}

type ShortcutTarget = string | { refuse: string } | { command: string[] }
type LinuxDesktop = 'gnome' | 'kde' | 'xfce' | 'other'

/**
 * 8.0: system shortcuts by name, the same name on every OS. Each is the platform's own default key (on Linux, the
 * desktop's), or a command where no key can be sent (Windows keeps win+l from programs), or a refusal saying what
 * does the job instead. A person who rebound a shortcut has a different key; the reply says which was pressed.
 */
export const SYSTEM_SHORTCUTS: Readonly<Record<string, { darwin: ShortcutTarget; win32: ShortcutTarget; linux: Partial<Record<LinuxDesktop, ShortcutTarget>> & { other: ShortcutTarget } }>> = {
  spotlight: { darwin: 'cmd+space', win32: 'win+s', linux: { kde: 'alt+space', xfce: 'alt+f3', other: 'super' } },
  app_switcher: { darwin: 'cmd+tab', win32: 'alt+tab', linux: { other: 'alt+tab' } },
  show_desktop: { darwin: 'f11', win32: 'win+d', linux: { xfce: 'ctrl+alt+d', other: 'super+d' } },
  overview: { darwin: 'ctrl+up', win32: 'win+tab', linux: { kde: 'super+w', xfce: { refuse: 'XFCE has no overview of windows.' }, other: 'super' } },
  app_launcher: {
    darwin: { refuse: 'macOS has no default key for Launchpad (Apps since macOS 26): open_application "Launchpad" or "Apps", or key "spotlight".' },
    win32: 'win',
    linux: { gnome: 'super+a', xfce: 'alt+f1', other: 'super' },
  },
  notifications: {
    darwin: { refuse: 'macOS has no default key for Notification Centre: click the date and time in the menu bar.' },
    win32: 'win+n',
    linux: { gnome: 'super+v', other: { refuse: 'This desktop has no default key for its notifications: click them in the panel.' } },
  },
  screenshot: { darwin: 'cmd+shift+3', win32: 'win+printscreen', linux: { gnome: 'shift+printscreen', kde: 'shift+printscreen', other: 'printscreen' } },
  lock_screen: { darwin: 'ctrl+cmd+q', win32: { command: ['rundll32.exe', 'user32.dll,LockWorkStation'] }, linux: { other: { command: ['loginctl', 'lock-session'] } } },
  task_manager: {
    darwin: 'cmd+alt+escape',
    win32: 'ctrl+shift+escape',
    linux: { kde: 'ctrl+escape', other: { refuse: 'This desktop has no default key for a task manager: process_kill {mode: "list"} lists processes.' } },
  },
  emoji_picker: { darwin: 'ctrl+cmd+space', win32: 'win+.', linux: { other: { refuse: 'Linux desktops have no common emoji key: type takes emoji as text.' } } },
  run_dialog: {
    darwin: { refuse: 'macOS has no Run dialog: key "spotlight" opens apps and files by name, and run_script runs a command.' },
    win32: 'win+r',
    linux: { other: 'alt+f2' },
  },
}

/** Other names for the shortcuts. */
export const SHORTCUT_ALIASES: Readonly<Record<string, string>> = {
  search: 'spotlight', system_search: 'spotlight', switch_app: 'app_switcher', switch_apps: 'app_switcher',
  desktop: 'show_desktop', mission_control: 'overview', task_view: 'overview', activities: 'overview', expose: 'overview',
  start_menu: 'app_launcher', start: 'app_launcher', launchpad: 'app_launcher', app_grid: 'app_launcher', applications: 'app_launcher',
  notification_center: 'notifications', notification_centre: 'notifications', action_center: 'notifications',
  take_screenshot: 'screenshot', lock: 'lock_screen', lock_computer: 'lock_screen', force_quit: 'task_manager',
  emoji: 'emoji_picker', run: 'run_dialog',
}

/** Name → native combo fragment. A fragment may carry shift ("shift+`"). */
export const KEY_ALIASES: Readonly<Record<string, string>> = {
  grave: '`', backtick: '`', backquote: '`', tilde: 'shift+`', '~': 'shift+`',
  minus: '-', hyphen: '-', dash: '-', underscore: 'shift+-', _: 'shift+-',
  equal: '=', equals: '=', plus: 'shift+=', '+': 'shift+=',
  leftbracket: '[', bracketleft: '[', lbracket: '[', openbracket: '[',
  rightbracket: ']', bracketright: ']', rbracket: ']', closebracket: ']',
  leftbrace: 'shift+[', braceleft: 'shift+[', '{': 'shift+[',
  rightbrace: 'shift+]', braceright: 'shift+]', '}': 'shift+]',
  backslash: '\\', pipe: 'shift+\\', '|': 'shift+\\',
  semicolon: ';', colon: 'shift+;', ':': 'shift+;',
  quote: "'", apostrophe: "'", singlequote: "'", doublequote: "shift+'", '"': "shift+'",
  comma: ',', lessthan: 'shift+,', less: 'shift+,', '<': 'shift+,',
  period: '.', dot: '.', fullstop: '.', greaterthan: 'shift+.', greater: 'shift+.', '>': 'shift+.',
  slash: '/', forwardslash: '/', question: 'shift+/', questionmark: 'shift+/', '?': 'shift+/',
  exclamation: 'shift+1', '!': 'shift+1', at: 'shift+2', '@': 'shift+2', hash: 'shift+3', '#': 'shift+3',
  dollar: 'shift+4', '$': 'shift+4', percent: 'shift+5', '%': 'shift+5', caret: 'shift+6', '^': 'shift+6',
  ampersand: 'shift+7', '&': 'shift+7', asterisk: 'shift+8', '*': 'shift+8',
  leftparen: 'shift+9', '(': 'shift+9', rightparen: 'shift+0', ')': 'shift+0',
  page_up: 'pageup', page_down: 'pagedown', pgup: 'pageup', pgdn: 'pagedown',
  arrowleft: 'left', arrowright: 'right', arrowup: 'up', arrowdown: 'down',
  del: 'forwarddelete', forward_delete: 'forwarddelete', bksp: 'backspace', spacebar: 'space',
  caps_lock: 'capslock', ' ': 'space',
  // 8.0: keypad spellings. "numpad+" cannot be written (the combo splits on "+"), so the operators have names.
  ...Object.fromEntries(Array.from({ length: 10 }, (_, i) => [[`kp${i}`, `numpad${i}`], [`kp_${i}`, `numpad${i}`], [`keypad${i}`, `numpad${i}`], [`num${i}`, `numpad${i}`]]).flat()),
  'numpad.': 'numpad_decimal', numpad_period: 'numpad_decimal', numpad_dot: 'numpad_decimal', kp_decimal: 'numpad_decimal',
  numpad_plus: 'numpad_add', kp_add: 'numpad_add', 'numpad-': 'numpad_subtract', numpad_minus: 'numpad_subtract',
  kp_subtract: 'numpad_subtract', 'numpad*': 'numpad_multiply', numpad_star: 'numpad_multiply', kp_multiply: 'numpad_multiply',
  'numpad/': 'numpad_divide', numpad_slash: 'numpad_divide', kp_divide: 'numpad_divide', numpad_return: 'numpad_enter',
  kp_enter: 'numpad_enter', 'numpad=': 'numpad_equals', numpad_equal: 'numpad_equals',
  // 8.0: system keys and the PC keys, as people and other tools spell them.
  ins: 'insert', print_screen: 'printscreen', prtsc: 'printscreen', prtscn: 'printscreen', print: 'printscreen', sysrq: 'printscreen',
  scroll_lock: 'scrolllock', pause_break: 'pause', break: 'pause', num_lock: 'numlock', context_menu: 'menu', apps: 'menu',
  volumeup: 'volume_up', vol_up: 'volume_up', audio_volume_up: 'volume_up', volume_increase: 'volume_up',
  volumedown: 'volume_down', vol_down: 'volume_down', audio_volume_down: 'volume_down', volume_decrease: 'volume_down',
  volume_mute: 'mute', audio_mute: 'mute', mute_volume: 'mute',
  playpause: 'play_pause', play: 'play_pause', media_play_pause: 'play_pause', media_play: 'play_pause', media_pause: 'play_pause',
  next: 'next_track', media_next: 'next_track', next_song: 'next_track', nexttrack: 'next_track',
  previous: 'previous_track', prev: 'previous_track', prev_track: 'previous_track', media_previous: 'previous_track',
  media_prev: 'previous_track', previous_song: 'previous_track', prevtrack: 'previous_track',
  stop_media: 'media_stop', fastforward: 'fast_forward', ff: 'fast_forward',
  brightnessup: 'brightness_up', brightness_increase: 'brightness_up', brightnessdown: 'brightness_down', brightness_decrease: 'brightness_down',
  kbd_light_up: 'keyboard_light_up', kbd_light_down: 'keyboard_light_down', kbd_light_toggle: 'keyboard_light_toggle',
  keyboard_backlight_up: 'keyboard_light_up', keyboard_backlight_down: 'keyboard_light_down',
  back: 'browser_back', forward: 'browser_forward', refresh: 'browser_refresh', reload: 'browser_refresh', mail: 'launch_mail',
  calculator: 'launch_calculator', calc: 'launch_calculator',
}

const MODIFIERS = new Set<string>(MODIFIER_NAMES)
const SYSTEM_KEYS = new Set<string>(SYSTEM_KEY_NAMES)
const BASE_KEYS = new Set<string>([...BASE_KEY_NAMES, ...SYSTEM_KEY_NAMES])

/** Every name `key` and `hold_key` accept, for error messages and docs (8.0: the system keys and shortcuts too). */
export function validKeyNames(): string[] {
  return [...MODIFIER_NAMES, ...BASE_KEY_NAMES, ...SYSTEM_KEY_NAMES, ...Object.keys(KEY_ALIASES).filter(k => k.trim()),
    ...Object.keys(SYSTEM_SHORTCUTS), ...Object.keys(SHORTCUT_ALIASES)]
}

export class UnknownKeyError extends Error {
  constructor(readonly key: string, readonly combo: string) {
    super(
      `Unknown key ${JSON.stringify(key)} in ${JSON.stringify(combo)}. `
      + `Valid keys: ${validKeyNames().join(' ')}`,
    )
    this.name = 'UnknownKeyError'
  }
}

/** Split a combo on "+", keeping a literal "+" key ("cmd++", "+"). */
function splitCombo(combo: string): string[] {
  if (combo.trim() === '+') return ['+']
  const parts = combo.split('+')
  const out: string[] = []
  for (let index = 0; index < parts.length; index++) {
    const part = parts[index]
    // "a++" splits into [..., '', ''] — the two empties are one "+" key.
    if (part === '' && index === parts.length - 2 && parts[index + 1] === '') {
      out.push('+')
      break
    }
    out.push(part)
  }
  return out.map(part => (part === ' ' ? part : part.trim())).filter(part => part.length > 0)
}

function resolveToken(token: string, combo: string): string[] {
  const lower = token.length === 1 ? token : token.toLowerCase()
  const name = lower.length === 1 ? lower.toLowerCase() : lower
  if (MODIFIERS.has(name) || BASE_KEYS.has(name)) return [name]
  const alias = KEY_ALIASES[lower] ?? KEY_ALIASES[name]
  if (alias) return alias.split('+')
  throw new UnknownKeyError(token, combo)
}

/**
 * Names the target platform's native map knows. "meta" (and, on macOS, "super" and
 * "win") mean the command/Windows/Super key, which every native map knows as "cmd".
 * Only the macOS map distinguishes forward delete; elsewhere "delete" already is it.
 */
function platformToken(token: string, platform: NodeJS.Platform): string {
  if (token === 'meta') return 'cmd'
  if ((token === 'super' || token === 'win') && platform === 'darwin') return 'cmd'
  if (token === 'forwarddelete' && platform !== 'darwin') return 'delete'
  return token
}

/**
 * Canonical native combo: aliases resolved ("tilde" → "shift+`"), modifiers
 * deduplicated and kept in order before the main key. Throws UnknownKeyError.
 */
export function normalizeKeyCombo(combo: string, platform: NodeJS.Platform = process.platform): string {
  const tokens = splitCombo(combo)
    .flatMap(token => resolveToken(token, combo))
    .map(token => platformToken(token, platform))
  if (tokens.length === 0) throw new UnknownKeyError(combo, combo)
  const modifiers: string[] = []
  const keys: string[] = []
  for (const token of tokens) {
    if (MODIFIERS.has(token)) { if (!modifiers.includes(token)) modifiers.push(token) }
    else keys.push(token)
  }
  for (const key of keys) {
    const why = KEY_UNAVAILABLE[key]?.[platform as DesktopPlatform]
    if (why) throw new StructuredToolError(why, { error: 'system_key_unavailable', key, platform, message: why })
  }
  const refused = refusedCombo(modifiers, keys, platform)
  if (refused) throw new StructuredToolError(refused, { error: 'key_refused', key: combo, platform, message: refused })
  return [...modifiers, ...keys].join('+')
}

/**
 * 8.0: chords that end or leave the person's session without asking, or that only the person may press. They are
 * refused whatever the arguments: the person presses them if they mean to.
 */
function refusedCombo(modifiers: readonly string[], keys: readonly string[], platform: NodeJS.Platform): string | undefined {
  const has = (...names: string[]) => names.some(name => modifiers.includes(name))
  const ctrl = has('ctrl', 'control')
  const alt = has('alt', 'option')
  const cmd = has('cmd', 'command')
  const key = keys[keys.length - 1]
  if (platform === 'win32' && ctrl && alt && key === 'delete') {
    return 'Windows keeps ctrl+alt+delete for the person (the secure attention sequence); no program can send it.'
  }
  if (platform === 'linux' && ctrl && alt && (key === 'delete' || key === 'backspace')) {
    return `ctrl+alt+${key} can restart the machine or end the graphical session; that is the person's to press.`
  }
  if (platform === 'linux' && ctrl && alt && key && /^f([1-9]|1[0-2])$/.test(key)) {
    return `ctrl+alt+${key} switches to another virtual terminal, taking the screen from the person's session.`
  }
  if (platform === 'darwin' && cmd && alt && has('shift') && key === 'q') {
    return 'cmd+option+shift+q logs the person out at once, without asking.'
  }
  if (platform === 'darwin' && key === 'eject' && (ctrl || (cmd && alt))) {
    return 'With control, or command and option, eject puts the Mac to sleep, restarts it or shuts it down.'
  }
  return undefined
}

/** A system key or shortcut, resolved for this platform: keys to press, or a command where no key can be sent. */
export type SystemPress =
  | { kind: 'keys'; name: string; combo: string; shortcut: boolean; note?: string }
  | { kind: 'command'; name: string; argv: string[]; note?: string }

/** The Linux desktop, from XDG_CURRENT_DESKTOP, for its default shortcuts. */
export function linuxDesktop(env: NodeJS.ProcessEnv = process.env): LinuxDesktop {
  const current = `${env.XDG_CURRENT_DESKTOP ?? ''}:${env.DESKTOP_SESSION ?? ''}`.toLowerCase()
  if (/gnome|ubuntu|unity|pop/.test(current)) return 'gnome'
  if (/kde|plasma/.test(current)) return 'kde'
  if (/xfce/.test(current)) return 'xfce'
  return 'other'
}

/**
 * 8.0: `key` text that is a system key ("volume_up", "shift+alt+volume_up") or a system shortcut by name
 * ("show_desktop"), resolved for the platform; undefined for any other combo. Throws `system_key_unavailable` with
 * what does the job when the platform has no such key or shortcut, and `key_refused` for a chord that is the person's.
 */
export function systemKeyPress(text: string, platform: NodeJS.Platform = process.platform, env: NodeJS.ProcessEnv = process.env): SystemPress | undefined {
  const name = text.trim().toLowerCase().replace(/[\s-]+/g, '_')
  const shortcut = SYSTEM_SHORTCUTS[name] ? name : SHORTCUT_ALIASES[name]
  if (shortcut) {
    const entry = SYSTEM_SHORTCUTS[shortcut]
    const desktop = platform === 'linux' ? linuxDesktop(env) : undefined
    const target = platform === 'darwin' ? entry.darwin
      : platform === 'win32' ? entry.win32
        : entry.linux[desktop ?? 'other'] ?? entry.linux.other
    const note = platform === 'linux' ? `${desktop === 'other' ? 'This desktop' : desktop!.toUpperCase()}'s default key; a desktop with other bindings may do something else.` : undefined
    if (typeof target === 'object' && 'refuse' in target) {
      throw new StructuredToolError(target.refuse, { error: 'system_key_unavailable', key: shortcut, platform, message: target.refuse })
    }
    if (typeof target === 'object') return { kind: 'command', name: shortcut, argv: target.command }
    return { kind: 'keys', name: shortcut, combo: normalizeKeyCombo(target, platform), shortcut: true, ...(note ? { note } : {}) }
  }
  let combo: string
  try { combo = normalizeKeyCombo(text, platform) } catch (error) {
    if (error instanceof UnknownKeyError) return undefined
    throw error
  }
  const key = combo.split('+').find(token => SYSTEM_KEYS.has(token))
  return key ? { kind: 'keys', name: key, combo, shortcut: false } : undefined
}

/** True when `key` text names a system key or shortcut (available here or not): it acts on the system, not an app. */
export function isSystemKeyText(text: unknown, platform: NodeJS.Platform = process.platform): boolean {
  if (typeof text !== 'string') return false
  try { return systemKeyPress(text, platform) !== undefined } catch (error) {
    return error instanceof StructuredToolError && error.details.error === 'system_key_unavailable'
  }
}

/** hold_key names: each alias expands, so "tilde" holds shift and the grave key. */
export function normalizeHeldKeys(keys: readonly string[], platform: NodeJS.Platform = process.platform): string[] {
  const out: string[] = []
  for (const key of keys) {
    for (const raw of resolveToken(key, key)) {
      const token = platformToken(raw, platform)
      if (SYSTEM_KEYS.has(token)) {
        const message = `${token} is a system key: key presses it (macOS sends it as a system event, which cannot be held).`
        throw new StructuredToolError(message, { error: 'invalid_arguments', key: token, message })
      }
      if (!out.includes(token)) out.push(token)
    }
  }
  return out
}

/**
 * Rewrap a native "Unknown key" failure with the list of valid names. 8.0 (Blender review, open item 9): when this
 * release knows the name, the list contradicts the error; the reason is either a platform map without that key or an
 * addon older than the TypeScript layer, so say both and point at doctor's `native_addon` check, which tells them apart.
 */
export function explainNativeKeyError(error: unknown): unknown {
  const message = error instanceof Error ? error.message : String(error)
  if (/Unknown key/i.test(message)) {
    // The addon says "Unknown key in combo: cmd+numpad_decimal" or "Unknown key: numpad1".
    const named = /Unknown key(?: in combo)?:\s*([^\s"]+)/i.exec(message)?.[1]?.toLowerCase()
    const valid = validKeyNames()
    const parts = named ? named.split(/[+,]/).filter(Boolean) : []
    const known = parts.length > 0 && parts.every(part => valid.includes(part))
    return new Error(`${message}. This platform's key map lacks it. Valid keys: ${valid.join(' ')}`
      + (known ? `. This release knows "${named}", so the native addon that loaded may be older than this release: doctor's native_addon check says.` : ''))
  }
  return error
}

const US_SHIFTED: Readonly<Record<string, string>> = {
  '~': '`', '!': '1', '@': '2', '#': '3', '$': '4', '%': '5', '^': '6', '&': '7', '*': '8',
  '(': '9', ')': '0', _: '-', '+': '=', '{': '[', '}': ']', '|': '\\', ':': ';', '"': "'",
  '<': ',', '>': '.', '?': '/',
}

/**
 * US-ANSI combo for one character, or undefined when no key produces it.
 * Used by `type mode:"keys"` where the native layout-aware table is unavailable
 * (Windows, Linux, an older native module).
 */
export function charToUsCombo(char: string): string | undefined {
  if (char === '\n' || char === '\r') return 'return'
  if (char === '\t') return 'tab'
  if (char === ' ') return 'space'
  if (/^[a-z0-9]$/.test(char)) return char
  if (/^[A-Z]$/.test(char)) return `shift+${char.toLowerCase()}`
  if ("-=[]\\;',./`".includes(char) && char.length === 1) return char
  const base = US_SHIFTED[char]
  return base ? `shift+${base}` : undefined
}
