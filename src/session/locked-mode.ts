/**
 * 8.0.2 (docs/specs/v8/locked-mode.md, L3 to L5): background work behind the lock.
 *
 * No system lets an agent go on clicking and typing in the person's own locked session: the lock moves input to the
 * lock screen (on macOS it types into the password field). What survives the lock is work that needs no screen:
 * scripts addressed to an app, files, the clipboard. Locked mode lets that work go on while the screen is locked, and
 * nothing else:
 *
 * - the operator turns it on (`COMPUTER_USE_ALLOW_LOCKED=true`, `allowLocked: true`); no tool argument does, and an
 *   administrator can block it (a managed preference, a policy registry value, a root-owned file);
 * - the person agrees on the status card before locking, for one task, named apps and an end time;
 * - behind the lock each call goes through `lockedRoute`, which admits only routes that need no screen, plus the GUI
 *   routes measured on that OS build (none yet: `locked-routes.ts`);
 * - it ends when the screen is unlocked, when its time is up, when someone uses the keyboard or mouse while the screen
 *   is locked, when the session that armed it closes, on Stop, or on `disarm`; the card and the agent are then told
 *   what ran.
 *
 * It never opens, delays or weakens the lock.
 */
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { userInfo } from 'node:os'
import { measuredRoutes, type LockedRouteName } from './locked-routes.js'

export const LOCKED_DEFAULT_MINUTES = 60
export const LOCKED_LARGEST_MINUTES = 480
/** The admin block's identifiers (spec L3). */
export const ADMIN_DOMAIN = 'ai.zavora.computer-use-mcp'
export const ADMIN_REGISTRY_KEY = 'HKLM\\SOFTWARE\\Policies\\Zavora\\ComputerUseMcp'
export const ADMIN_POLICY_FILE = '/etc/computer-use-mcp/policy.json'

export interface LockedModeConfig {
  /** The operator's flag. */
  flag: boolean
  /** What blocks it (an administrator's setting), or null. */
  blockedBy: string | null
  /** A policy file that exists but was ignored (wrong owner or mode), for doctor. */
  warning: string | null
  /** flag and not blocked: the tool is listed and the mode can be armed. */
  available: boolean
  /** The longest an arm may last, in minutes. */
  maxMinutes: number
}

/** `COMPUTER_USE_LOCKED_MAX_MINUTES`: 1 to 480, default 60. */
export function lockedMaxMinutes(env: NodeJS.ProcessEnv = process.env): number {
  const raw = Number.parseInt(String(env.COMPUTER_USE_LOCKED_MAX_MINUTES ?? ''), 10)
  if (!Number.isFinite(raw) || raw < 1) return LOCKED_DEFAULT_MINUTES
  return Math.min(raw, LOCKED_LARGEST_MINUTES)
}

export interface AdminBlockReading { blockedBy: string | null; warning: string | null }

/**
 * The administrator's block, read only when the operator's flag is on. Each source is one an ordinary user cannot
 * write: a managed preference (installed by a configuration profile), a value under the policies key of HKLM, a file
 * under /etc owned by root and writable by no one else.
 */
export function readAdminBlock(platform: NodeJS.Platform, deps: {
  run?: (command: string, args: string[]) => { status: number | null; stdout: string }
  exists?: (path: string) => boolean
  stat?: (path: string) => { uid: number; mode: number }
  read?: (path: string) => string
  user?: () => string
} = {}): AdminBlockReading {
  const run = deps.run ?? ((command: string, args: string[]) => {
    const out = spawnSync(command, args, { encoding: 'utf8', timeout: 3000 })
    return { status: out.status, stdout: String(out.stdout ?? '') }
  })
  const exists = deps.exists ?? existsSync
  const stat = deps.stat ?? ((path: string) => { const s = statSync(path); return { uid: s.uid, mode: s.mode } })
  const read = deps.read ?? ((path: string) => readFileSync(path, 'utf8'))
  const user = deps.user ?? (() => { try { return userInfo().username } catch { return '' } })
  try {
    if (platform === 'darwin') {
      const paths = [`/Library/Managed Preferences/${ADMIN_DOMAIN}.plist`]
      const name = user()
      if (name) paths.push(`/Library/Managed Preferences/${name}/${ADMIN_DOMAIN}.plist`)
      for (const path of paths) {
        if (!exists(path) || stat(path).uid !== 0) continue
        const out = run('/usr/bin/plutil', ['-extract', 'AllowLocked', 'raw', '-o', '-', path])
        const value = out.stdout.trim().toLowerCase()
        if (out.status === 0 && (value === 'false' || value === '0' || value === 'no')) {
          return { blockedBy: `managed preference ${ADMIN_DOMAIN} AllowLocked = false (${path})`, warning: null }
        }
      }
      return { blockedBy: null, warning: null }
    }
    if (platform === 'win32') {
      const out = run('reg', ['query', ADMIN_REGISTRY_KEY, '/v', 'AllowLocked'])
      if (out.status === 0 && /AllowLocked\s+REG_DWORD\s+0x0+\b/i.test(out.stdout)) {
        return { blockedBy: `policy ${ADMIN_REGISTRY_KEY}\\AllowLocked = 0`, warning: null }
      }
      return { blockedBy: null, warning: null }
    }
    if (!exists(ADMIN_POLICY_FILE)) return { blockedBy: null, warning: null }
    const info = stat(ADMIN_POLICY_FILE)
    if (info.uid !== 0 || (info.mode & 0o022) !== 0) {
      return { blockedBy: null, warning: `${ADMIN_POLICY_FILE} is ignored: it must belong to root and be writable by no one else.` }
    }
    const policy = JSON.parse(read(ADMIN_POLICY_FILE)) as { allow_locked?: unknown }
    return policy.allow_locked === false
      ? { blockedBy: `${ADMIN_POLICY_FILE} allow_locked = false`, warning: null }
      : { blockedBy: null, warning: null }
  } catch (error) {
    return { blockedBy: null, warning: `The administrator's setting could not be read: ${String((error as Error)?.message ?? error).slice(0, 160)}` }
  }
}

const configCache = new Map<string, LockedModeConfig>()

/** The operator's flag and the administrator's block. Read once per process for the real environment. */
export function lockedModeConfig(input: {
  allowLocked?: boolean
  env?: NodeJS.ProcessEnv
  platform?: NodeJS.Platform
  readBlock?: (platform: NodeJS.Platform) => AdminBlockReading
} = {}): LockedModeConfig {
  const env = input.env ?? process.env
  const platform = input.platform ?? process.platform
  const flag = input.allowLocked ?? env.COMPUTER_USE_ALLOW_LOCKED === 'true'
  const maxMinutes = lockedMaxMinutes(env)
  const key = `${platform}:${flag}:${maxMinutes}`
  if (!input.readBlock && configCache.has(key)) return configCache.get(key)!
  const block = flag ? (input.readBlock ?? readAdminBlock)(platform) : { blockedBy: null, warning: null }
  const config: LockedModeConfig = { flag, blockedBy: block.blockedBy, warning: block.warning, available: flag && !block.blockedBy, maxMinutes }
  if (!input.readBlock) configCache.set(key, config)
  return config
}

// ── Routes ────────────────────────────────────────────────────────────────

/** The lock screen and sign-in processes: never a target, never an app the person can allow. */
const LOCK_SCREEN_APPS = new Set([
  'com.apple.loginwindow', 'loginwindow', 'com.apple.securityagent', 'securityagent',
  'logonui', 'logonui.exe', 'winlogon', 'winlogon.exe', 'consent.exe', 'credentialuibroker.exe',
  'gnome-shell', 'org.gnome.shell', 'kscreenlocker_greet', 'org.kde.kscreenlocker', 'xscreensaver', 'light-locker',
  'i3lock', 'swaylock', 'slock', 'xsecurelock', 'xlock', 'hyprlock', 'gtklock', 'waylock',
  'gdm', 'gdm3', 'sddm', 'lightdm', 'lightdm-gtk-greeter', 'unity-greeter', 'slick-greeter', 'xfce4-screensaver',
])

export function isLockScreenApp(app: string): boolean {
  return LOCK_SCREEN_APPS.has(app.trim().toLowerCase())
}

/** Whether `app` (a bundle id, process or name) is one of the apps the person allowed. */
export function appAllowed(app: string | undefined, apps: readonly string[]): boolean {
  if (!app) return false
  const wanted = app.trim().toLowerCase().replace(/\.exe$/, '')
  return apps.some(entry => {
    const allowed = entry.trim().toLowerCase().replace(/\.exe$/, '')
    return allowed === wanted || allowed.split('.').pop() === wanted || wanted.split('.').pop() === allowed
  })
}

/** Whether a script names one of the allowed apps (by name, bundle id or the last part of a bundle id). */
function scriptNamesApp(script: string, apps: readonly string[]): boolean {
  const body = script.toLowerCase()
  return apps.some(entry => {
    const allowed = entry.trim().toLowerCase().replace(/\.exe$/, '')
    const short = allowed.split('.').pop() ?? allowed
    return body.includes(allowed) || (short.length >= 3 && new RegExp(`\\b${short.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`).test(body))
  })
}

/**
 * Script text that drives the screen (UI scripting, activation, synthetic keys or clicks), which behind the lock would
 * type into the lock screen or wait on it.
 */
const SCREEN_SCRIPT = /\bsystem events\b|\bkeystroke\b|\bkey code\b|\bclick at\b|\bactivate\b|\bset\s+frontmost\b|\breopen\b|AppActivate|SetForegroundWindow|SendKeys|SendInput|keybd_event|mouse_event|Start-Process|\bxdotool\b|\bydotool\b|\bwtype\b|\bwmctrl\b|\bdotool\b/i
/** Actions that cannot be undone: they wait for the person. */
const IRREVERSIBLE_SCRIPT = /\bsend\b|\bdelete\b|\bempty\s+(the\s+)?trash\b|\bremove-item\b|\brm\s+-|\bpurchase\b|\bbuy\b|\bpost\b|\bshare\b/i

const OFF_SCREEN = new Set(['ask_person', 'confirm_action', 'hand_off', 'set_target', 'export_steps', 'write_clipboard'])
const WINDOW_CAPTURE = new Set(['screenshot', 'zoom', 'read_window_text', 'wait_for_text', 'wait_for_stable'])
const PID_KEYS = new Set(['key', 'type'])
const AX_ACTIONS = new Set(['click_element', 'set_value', 'press_button', 'fill_form', 'select_menu_item'])

export type LockedRoute =
  | { ok: true; args: Record<string, unknown>; route: 'as_is' | LockedRouteName }
  | { ok: false; refusal: Record<string, unknown> }

const refuse = (tool: string, message: string, extra: Record<string, unknown> = {}): LockedRoute => ({
  ok: false,
  refusal: {
    error: 'locked_route_unavailable', tool, screen: 'locked', message,
    hint: 'Behind the lock only scripts addressed to the apps the person allowed, file work and the clipboard run. Anything else waits until they unlock: ask_person or confirm_action show their card then.',
    next_call: { tool: 'locked_mode', arguments: {} },
    ...extra,
  },
})

/**
 * The route a call takes behind the lock, or the refusal. `app` is the call's target as the policy resolves it;
 * `measured` the GUI routes measured on this OS build (spec L2), none until a measurement passes.
 */
export function lockedRoute(tool: string, args: Record<string, unknown>, context: {
  platform: NodeJS.Platform
  apps: readonly string[]
  app?: string
  measured?: ReadonlySet<LockedRouteName>
}): LockedRoute {
  const measured = context.measured ?? new Set<LockedRouteName>()
  if (context.app && isLockScreenApp(context.app)) return refuse(tool, `${context.app} is the lock screen or a sign-in prompt; nothing is ever sent to it.`)
  if (OFF_SCREEN.has(tool)) return { ok: true, args, route: 'as_is' }
  if (tool === 'filesystem') {
    const mode = String(args.mode ?? '')
    if (mode === 'delete' || mode === 'empty_trash') return refuse(tool, `filesystem ${mode} cannot be undone; it waits for the person.`)
    return { ok: true, args, route: 'as_is' }
  }
  if (tool === 'registry') {
    // Windows: reading the registry needs no screen; writing waits for the person.
    const mode = String(args.mode ?? '')
    if (mode === 'get' || mode === 'list') return { ok: true, args, route: 'as_is' }
    return refuse(tool, `registry ${mode || 'changes'} wait for the person; behind the lock the registry is only read.`)
  }
  if (tool === 'run_script') {
    const script = String(args.script ?? '')
    if (SCREEN_SCRIPT.test(script)) return refuse(tool, 'This script drives the screen (UI scripting, activation or synthetic input); behind the lock that would reach the lock screen.')
    if (IRREVERSIBLE_SCRIPT.test(script)) return refuse(tool, 'This script sends, deletes, buys, posts or shares; that waits for the person.')
    if (!scriptNamesApp(script, context.apps)) return refuse(tool, `A script behind the lock must address one of the apps the person allowed (${context.apps.join(', ')}).`)
    return { ok: true, args, route: 'as_is' }
  }
  const inApps = appAllowed(context.app, context.apps)
  const notMeasured = (route: LockedRouteName) => refuse(tool, `${tool} needs the screen. Behind the lock it runs only where this route (${route}) has been measured on this system, and it has not been.`, { route })
  const notAllowed = () => refuse(tool, `${context.app ?? 'The target'} is not one of the apps the person allowed (${context.apps.join(', ')}).`)
  if (WINDOW_CAPTURE.has(tool)) {
    if (args.full_screen === true || (!args.target_window_id && !args.target_app && !context.app)) return refuse(tool, 'The whole screen shows the lock screen; only one window of an allowed app can be read behind the lock.')
    if (!measured.has('window_capture')) return notMeasured('window_capture')
    return inApps ? { ok: true, args, route: 'window_capture' } : notAllowed()
  }
  if (PID_KEYS.has(tool) && context.platform === 'darwin') {
    if (!measured.has('pid_keys')) return notMeasured('pid_keys')
    if (!inApps) return notAllowed()
    return { ok: true, args: { ...args, delivery: 'pid' }, route: 'pid_keys' }
  }
  if (AX_ACTIONS.has(tool)) {
    if (!measured.has('accessibility_actions')) return notMeasured('accessibility_actions')
    if (!inApps) return notAllowed()
    return { ok: true, args: { ...args, focus_strategy: 'none' }, route: 'accessibility_actions' }
  }
  return refuse(tool, `${tool} needs the screen, the pointer or the keyboard, which the lock screen has.`)
}

// ── State ─────────────────────────────────────────────────────────────────

export type LockedEnd = 'unlock' | 'time' | 'input' | 'session' | 'stop' | 'disarm'

const END_WORDS: Record<LockedEnd, string> = {
  unlock: 'the screen was unlocked',
  time: 'its time was up',
  input: 'someone used the keyboard or mouse while the screen was locked',
  session: 'the session that armed it closed',
  stop: 'the person pressed Stop',
  disarm: 'the agent turned it off',
}

export interface LockedSummary {
  task: string
  apps: string[]
  armed_at: string
  locked_at: string | null
  ended_at: string
  reason: LockedEnd
  ended_because: string
  actions: number
  refused: number
  by_app: Record<string, number>
  by_tool: Record<string, number>
}

interface Armed {
  task: string
  apps: string[]
  until: number
  armedAt: number
  owner: string
  lockedAt?: number
  actions: number
  refused: number
  byApp: Record<string, number>
  byTool: Record<string, number>
}

export class LockedMode {
  #armed: Armed | undefined
  #last: LockedSummary | undefined
  #untold: LockedSummary | undefined
  readonly config: LockedModeConfig
  readonly #now: () => number

  constructor(config: LockedModeConfig, now: () => number = Date.now) {
    this.config = config
    this.#now = now
  }

  /** The arguments of `locked_mode {action: "arm"}`, checked. */
  validateArm(args: Record<string, unknown>): { ok: true; task: string; apps: string[]; minutes: number } | { ok: false; refusal: Record<string, unknown> } {
    const bad = (message: string) => ({ ok: false as const, refusal: { error: 'invalid_arguments', tool: 'locked_mode', message } })
    const task = typeof args.task === 'string' ? args.task.trim() : ''
    if (!task) return bad('arm needs task: what the agent will do while the screen is locked, in a sentence the person can check.')
    const apps = Array.isArray(args.apps) ? args.apps.filter((app): app is string => typeof app === 'string' && app.trim().length > 0).map(app => app.trim()) : []
    if (!apps.length) return bad('arm needs apps: the apps the agent may work with (bundle ids or names).')
    const lockScreen = apps.find(isLockScreenApp)
    if (lockScreen) return { ok: false, refusal: { error: 'locked_app_refused', tool: 'locked_mode', app: lockScreen, message: `${lockScreen} is the lock screen or a sign-in prompt and cannot be allowed.` } }
    const minutes = args.until_minutes === undefined ? Math.min(LOCKED_DEFAULT_MINUTES, this.config.maxMinutes) : Number(args.until_minutes)
    if (!Number.isInteger(minutes) || minutes < 1 || minutes > this.config.maxMinutes) {
      return bad(`until_minutes must be a whole number from 1 to ${this.config.maxMinutes} (COMPUTER_USE_LOCKED_MAX_MINUTES).`)
    }
    return { ok: true, task: task.slice(0, 200), apps: [...new Set(apps)].slice(0, 10), minutes }
  }

  arm(value: { task: string; apps: string[]; minutes: number }, owner: string): void {
    const now = this.#now()
    this.#armed = { task: value.task, apps: value.apps, until: now + value.minutes * 60_000, armedAt: now, owner, actions: 0, refused: 0, byApp: {}, byTool: {} }
  }

  /** Armed and still in time (ends it when the time is up). */
  isArmed(): boolean {
    if (this.#armed && this.#now() >= this.#armed.until) this.end('time')
    return Boolean(this.#armed)
  }

  ownedBy(owner: string): boolean { return this.#armed?.owner === owner }
  apps(): readonly string[] { return this.#armed?.apps ?? [] }
  lockedSince(): number | undefined { return this.#armed?.lockedAt }

  /**
   * The screen as last read. A lock while armed starts the locked part; an unlock after it ends the mode. Someone using
   * the keyboard or mouse while locked ends it too (the person unlocking is input as well; either way the work stops).
   */
  noteScreen(locked: boolean, physicalInput = false): LockedSummary | undefined {
    if (!this.isArmed()) return undefined
    const armed = this.#armed!
    if (locked && armed.lockedAt === undefined) { armed.lockedAt = this.#now(); return undefined }
    if (!locked && armed.lockedAt !== undefined) return this.end('unlock')
    if (locked && physicalInput) return this.end('input')
    return undefined
  }

  record(tool: string, app: string | undefined, ok: boolean): void {
    const armed = this.#armed
    if (!armed) return
    if (ok) {
      armed.actions++
      armed.byTool[tool] = (armed.byTool[tool] ?? 0) + 1
      if (app) armed.byApp[app] = (armed.byApp[app] ?? 0) + 1
    } else {
      armed.refused++
    }
  }

  end(reason: LockedEnd): LockedSummary | undefined {
    const armed = this.#armed
    if (!armed) return undefined
    this.#armed = undefined
    const summary: LockedSummary = {
      task: armed.task,
      apps: armed.apps,
      armed_at: new Date(armed.armedAt).toISOString(),
      locked_at: armed.lockedAt !== undefined ? new Date(armed.lockedAt).toISOString() : null,
      ended_at: new Date(this.#now()).toISOString(),
      reason,
      ended_because: END_WORDS[reason],
      actions: armed.actions,
      refused: armed.refused,
      by_app: armed.byApp,
      by_tool: armed.byTool,
    }
    this.#last = summary
    // The agent hears about a locked run that did something, once, on its next result.
    if (armed.lockedAt !== undefined) this.#untold = summary
    return summary
  }

  /** The summary of a locked run the agent has not been told about, once. */
  takeUntold(): LockedSummary | undefined {
    const untold = this.#untold
    this.#untold = undefined
    return untold
  }

  status(): Record<string, unknown> {
    const armed = this.isArmed() ? this.#armed! : undefined
    return {
      available: this.config.available,
      flag: this.config.flag,
      blocked_by: this.config.blockedBy,
      max_minutes: this.config.maxMinutes,
      armed: Boolean(armed),
      ...(armed ? {
        task: armed.task,
        apps: armed.apps,
        until: new Date(armed.until).toISOString(),
        minutes_left: Math.max(0, Math.ceil((armed.until - this.#now()) / 60_000)),
        behind_lock: armed.lockedAt !== undefined,
        actions: armed.actions,
        refused: armed.refused,
      } : {}),
      ...(this.#last ? { last: this.#last } : {}),
    }
  }
}

/** One line for the status card at unlock. */
export function summaryLine(summary: LockedSummary): string {
  const apps = Object.keys(summary.by_app)
  const what = summary.actions === 1 ? '1 action' : `${summary.actions} actions`
  const where = apps.length ? ` in ${apps.map(app => app.split('.').pop()).join(', ')}` : ''
  const refused = summary.refused ? ` · ${summary.refused} refused` : ''
  return `While locked: ${what}${where}${refused}`.slice(0, 120)
}

export { measuredRoutes }
