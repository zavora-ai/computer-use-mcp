/**
 * 8.0 (roadmap X): the full doctor.
 *
 * - X1 one check model: every check gains its `group` (install, permissions, capture, input, accessibility, person
 *   control, policy, host), a settings `link` where one exists, and `auto_fix` when `doctor {fix: true}` may apply the
 *   fix itself. Only safe fixes qualify: opening the right settings pane, and building a helper. `details` is the
 *   evidence: what was measured.
 * - X2 more checks: who holds the screen (fast user switching leaves a session that captures and types into nothing),
 *   Secure Input and the process holding it, the Xcode Command Line Tools, Stage Manager, the displays and their scale;
 *   on Windows the integrity level (UIPI) and console or remote session; on Linux the session type and a Flatpak or Snap
 *   sandbox; everywhere the session (profile, tool count, mode, the session lock's holder, the MCP client).
 * - X3 `doctor {live: true}`: a self-test that changes nothing on screen: a capture, OCR of it, an accessibility read
 *   of the app in front, and whether the status card is up. Input, touch and drag round trips need a scratch window the
 *   person is not using; `scripts/live-v8-mac.mjs` runs those.
 * - X4 `doctor {bundle: true}` writes a redacted report for a bug report (no window titles, values, other users' names
 *   or paths outside the package; the home folder reads `~`), owner-only, and `computer-use-mcp doctor` runs it all from
 *   a terminal (warning that a terminal's grants are not the host app's).
 */
import { execFileSync as defaultExecFileSync } from 'node:child_process'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { homedir, userInfo } from 'node:os'
import { join } from 'node:path'
import type { DoctorCheck, DoctorStatus } from './doctor.js'
import { hasAppProtectionOverride } from './macos-grants.js'

export type CheckGroup = 'install' | 'permissions' | 'capture' | 'input' | 'accessibility' | 'person control' | 'policy' | 'host'

const PANE = 'x-apple.systempreferences:com.apple.preference.security?'
/**
 * 8.0: on macOS 27.3 the control permission is System & App Protection Override, and Apple DTS says the
 * `Privacy_Accessibility` anchor "has never been documented" and opens nothing there (Forums 857997); no anchor for the
 * new pane is published. The top of Privacy & Security opens, and the remediation says where to go from it.
 */
const PRIVACY_TOP = 'x-apple.systempreferences:com.apple.preference.security'
const CONTROL_CHECKS = new Set(['accessibility', 'input_events'])
interface CheckMeta { group: CheckGroup; mac?: string; win?: string; autoFix?: boolean }
const META: Record<string, CheckMeta> = {
  platform: { group: 'install' },
  native_binary: { group: 'install' },
  native_addon: { group: 'install' },
  display_capture: { group: 'permissions', mac: `${PANE}Privacy_ScreenCapture`, autoFix: true },
  clipboard: { group: 'input' },
  accessibility: { group: 'permissions', mac: `${PANE}Privacy_Accessibility`, autoFix: true },
  input_events: { group: 'permissions', mac: `${PANE}Privacy_Accessibility`, autoFix: true },
  grant_holder: { group: 'permissions' },
  ui_automation: { group: 'accessibility' },
  automation: { group: 'permissions', mac: `${PANE}Privacy_Automation`, autoFix: true },
  powershell: { group: 'host' },
  linux_backends: { group: 'input' },
  approval: { group: 'policy' },
  policy: { group: 'policy' },
  audit: { group: 'policy' },
  native_agent_pointer_overlay: { group: 'person control' },
  agent_helper: { group: 'capture', autoFix: true },
  user_active_guard: { group: 'input', mac: `${PANE}Privacy_ListenEvent`, autoFix: true },
  pid_delivery: { group: 'input' },
  blender_bridge: { group: 'host' },
  status_card: { group: 'person control' },
  console_owner: { group: 'host', win: 'ms-settings:signinoptions' },
  secure_input: { group: 'input' },
  command_line_tools: { group: 'install' },
  stage_manager: { group: 'host', mac: 'x-apple.systempreferences:com.apple.Desktop-Settings.extension' },
  displays: { group: 'capture', mac: 'x-apple.systempreferences:com.apple.Displays-Settings.extension', win: 'ms-settings:display' },
  integrity_level: { group: 'permissions' },
  windows_session: { group: 'host' },
  linux_session: { group: 'host' },
  sandbox: { group: 'host' },
  session: { group: 'host' },
  locked_mode: { group: 'policy' },
}

/** X1: group, settings link and auto_fix on every check. */
export function annotateChecks(checks: DoctorCheck[], platform: NodeJS.Platform): Array<DoctorCheck & { group: CheckGroup; link?: string; auto_fix?: boolean }> {
  return checks.map(check => {
    const meta = META[check.id] ?? { group: 'host' as const }
    const link = platform === 'darwin'
      ? (CONTROL_CHECKS.has(check.id) && meta.mac && hasAppProtectionOverride() ? PRIVACY_TOP : meta.mac)
      : platform === 'win32' ? meta.win : undefined
    const fixable = check.status !== 'pass' && check.status !== 'skip' && meta.autoFix === true && (link !== undefined || check.id === 'agent_helper')
    return { ...check, group: meta.group, ...(link ? { link } : {}), ...(fixable ? { auto_fix: true } : {}) }
  })
}

type Exec = (file: string, args: string[], options: { encoding: 'utf8'; timeout: number; stdio?: unknown }) => string
const run = (exec: Exec, file: string, args: string[], timeout = 3000): string | undefined => {
  try { return exec(file, args, { encoding: 'utf8', timeout, stdio: ['ignore', 'pipe', 'ignore'] }) } catch { return undefined }
}

/** The console sessions ioreg reports: whose is on the console, and a Secure Input holder in any. */
export function parseConsoleUsers(text: string, me: string): { onConsole: boolean | undefined; otherOnConsole: boolean; secureInputPid?: number; secureInputMine?: boolean } {
  const start = text.indexOf('"IOConsoleUsers"')
  if (start < 0) return { onConsole: undefined, otherOnConsole: false }
  const sessions = text.slice(start).split(/\},\s*\{/)
  let onConsole: boolean | undefined
  let otherOnConsole = false
  let secureInputPid: number | undefined
  let secureInputMine: boolean | undefined
  for (const session of sessions) {
    const name = /"kCGSSessionUserNameKey"\s*=\s*"([^"]*)"/.exec(session)?.[1]
    if (name === undefined) continue
    const console = /"kCGSSessionOnConsoleKey"\s*=\s*Yes/.test(session)
    const secure = /"kCGSSessionSecureInputPID"\s*=\s*(\d+)/.exec(session)
    if (name === me) onConsole = console
    else if (console) otherOnConsole = true
    if (secure && Number(secure[1]) > 0) { secureInputPid = Number(secure[1]); secureInputMine = name === me }
  }
  return { onConsole, otherOnConsole, ...(secureInputPid ? { secureInputPid, secureInputMine } : {}) }
}

/** X2: the checks the base doctor does not run. */
export function extraChecks(options: {
  platform: NodeJS.Platform
  exec?: Exec
  env?: NodeJS.ProcessEnv
  listDisplays?: () => Array<{ width: number; height: number; scaleFactor: number }>
  session?: () => Record<string, unknown>
  exists?: (path: string) => boolean
  me?: string
}): DoctorCheck[] {
  const exec = options.exec ?? (defaultExecFileSync as unknown as Exec)
  const env = options.env ?? process.env
  const exists = options.exists ?? existsSync
  const checks: DoctorCheck[] = []
  const add = (check: DoctorCheck) => checks.push(check)

  if (options.platform === 'darwin') {
    const me = options.me ?? userInfo().username
    const ioreg = run(exec, 'ioreg', ['-n', 'Root', '-d1'])
    if (ioreg) {
      const users = parseConsoleUsers(ioreg, me)
      add({
        id: 'console_owner',
        status: users.onConsole === false ? 'fail' : 'pass',
        summary: users.onConsole === false
          ? `Another account holds the screen (fast user switching${users.otherOnConsole ? '' : ', or the login window'}): this session's captures and input reach nothing the person sees.`
          : 'This account holds the screen.',
        details: { on_console: users.onConsole ?? null, another_account_on_console: users.otherOnConsole },
        remediation: ['Switch back to this account (the menu bar\'s user menu, or the login window), or run the agent in the account that holds the screen.'],
      })
      add({
        id: 'secure_input',
        status: users.secureInputPid ? 'warn' : 'pass',
        summary: users.secureInputPid
          ? `Secure Input is on (held by pid ${users.secureInputPid}${users.secureInputMine === false ? ', in another session' : ''}): typed keys reach only the field that turned it on.`
          : 'Secure Input is off.',
        details: users.secureInputPid ? { pid: users.secureInputPid } : {},
        remediation: ['A password field or a terminal with Secure Keyboard Entry holds it: leave the field, close the app, or turn off Secure Keyboard Entry (Terminal menu). Activity Monitor finds the pid.'],
      })
    }
    const developer = run(exec, 'xcode-select', ['-p'])
    add({
      id: 'command_line_tools',
      status: developer ? 'pass' : 'warn',
      summary: developer ? `Developer tools at ${developer.trim().replace(homedir(), '~')}: the capture helper, card, recorder and drag source can be built.`
        : 'No Xcode Command Line Tools: the capture helper, OCR, the status card, recording and drop_files cannot be built.',
      remediation: ['Run xcode-select --install in a terminal and finish the installer.'],
    })
    const stage = run(exec, 'defaults', ['read', 'com.apple.WindowManager', 'GloballyEnabled'])
    if (stage !== undefined) {
      const on = stage.trim() === '1'
      add({ id: 'stage_manager', status: on ? 'warn' : 'pass',
        summary: on ? 'Stage Manager is on: windows of other apps are moved aside, so a target can be off screen until it is activated.' : 'Stage Manager is off.',
        remediation: ['Turn Stage Manager off in Control Center, or let the agent activate the target before each step.'] })
    }
  }

  if (options.listDisplays) {
    try {
      const displays = options.listDisplays()
      const scales = [...new Set(displays.map(d => d.scaleFactor))]
      add({ id: 'displays', status: displays.length ? 'pass' : 'warn',
        summary: displays.length ? `${displays.length} display${displays.length === 1 ? '' : 's'}, scale ${scales.join(' and ')}${scales.length > 1 ? ': coordinates are points on each; a capture states its own mapping' : ''}.` : 'No display reported.',
        details: { displays: displays.map(d => ({ width: d.width, height: d.height, scale: d.scaleFactor })) } })
    } catch { /* the base doctor reports the addon */ }
  }

  if (options.platform === 'win32') {
    const groups = run(exec, 'whoami', ['/groups'])
    if (groups !== undefined) {
      const high = /S-1-16-12288|S-1-16-16384/.test(groups)
      add({ id: 'integrity_level', status: 'pass',
        summary: high ? 'The host runs elevated (high integrity): it can drive elevated apps too.'
          : 'The host runs at medium integrity: an app run as administrator ignores its input (UIPI) and hides its controls.',
        details: { elevated: high },
        remediation: ['To drive an elevated app, run the host as administrator too, or leave that step to the person.'] })
    }
    const sessionName = env.SESSIONNAME ?? ''
    add({ id: 'windows_session', status: /^RDP/i.test(sessionName) ? 'warn' : 'pass',
      summary: /^RDP/i.test(sessionName) ? 'A Remote Desktop session: minimising the RDP window stops capture and input.' : `A console session (${sessionName || 'unnamed'}).`,
      remediation: ['Keep the Remote Desktop window open and not minimised while the agent works.'] })
  }

  if (options.platform === 'linux') {
    const type = env.XDG_SESSION_TYPE ?? (env.WAYLAND_DISPLAY ? 'wayland' : env.DISPLAY ? 'x11' : 'unknown')
    add({ id: 'linux_session', status: type === 'unknown' ? 'warn' : 'pass',
      summary: `${type} session${env.XDG_CURRENT_DESKTOP ? ` (${env.XDG_CURRENT_DESKTOP})` : ''}.`,
      details: { type, desktop: env.XDG_CURRENT_DESKTOP ?? null, display: Boolean(env.DISPLAY), wayland: Boolean(env.WAYLAND_DISPLAY) } })
    const flatpak = exists('/.flatpak-info'), snap = Boolean(env.SNAP)
    add({ id: 'sandbox', status: flatpak || snap ? 'warn' : 'pass',
      summary: flatpak ? 'The host runs in a Flatpak sandbox: portals and /dev/uinput may be out of reach.' : snap ? 'The host runs as a Snap: confinement may block input devices and the session bus.' : 'The host is not sandboxed.',
      remediation: ['Grant the sandbox the session bus and devices it needs, or run the host outside it.'] })
  }

  if (options.session) {
    try {
      const session = options.session()
      add({ id: 'session', status: 'pass', summary: `Profile ${String(session.profile)} (${String(session.tools)} tools), ${String(session.mode)} mode${session.client ? `, client ${String(session.client)}` : ''}.`, details: session })
    } catch { /* optional */ }
  }
  return checks
}

/** X1 `doctor {fix: true}`: open the settings pane of each failing check that has one (macOS, Windows). */
export function applyFixes(checks: Array<DoctorCheck & { link?: string; auto_fix?: boolean }>, platform: NodeJS.Platform, exec: Exec = defaultExecFileSync as unknown as Exec): Array<{ id: string; action: string; ok: boolean }> {
  const done: Array<{ id: string; action: string; ok: boolean }> = []
  const opened = new Set<string>()
  for (const check of checks) {
    if (!check.auto_fix || !check.link || opened.has(check.link)) continue
    opened.add(check.link)
    const ok = platform === 'darwin' ? run(exec, 'open', [check.link], 5000) !== undefined
      : platform === 'win32' ? run(exec, 'cmd.exe', ['/c', 'start', '', check.link], 5000) !== undefined : false
    done.push({ id: check.id, action: `opened ${check.link}`, ok })
  }
  return done
}

/** X4: the report with what could identify the person taken out. */
export function redactReport(value: unknown, packageRoot: string, home = homedir()): unknown {
  const SENSITIVE_KEY = /^(title|titles|label|value|text|path|paths|window|windows|name|user|users|bundle_ids|frontmost)$/i
  const walk = (input: unknown, key?: string): unknown => {
    if (typeof input === 'string') {
      if (key && SENSITIVE_KEY.test(key) && !input.startsWith(packageRoot)) return '<redacted>'
      return input.split(home).join('~')
    }
    if (Array.isArray(input)) return input.map(item => walk(item, key))
    if (input && typeof input === 'object') return Object.fromEntries(Object.entries(input).map(([k, v]) => [k, walk(v, k)]))
    return input
  }
  return walk(value)
}

export function writeBundle(report: unknown, packageRoot: string, dir = join(homedir(), '.computer-use-mcp', 'support')): string {
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true, mode: 0o700 })
  const stamp = new Date().toISOString().replace(/[:.]/g, '-')
  const path = join(dir, `doctor-${stamp}.json`)
  writeFileSync(path, JSON.stringify(redactReport(report, packageRoot), null, 2), { mode: 0o600 })
  return path
}

/** X3: a self-test that changes nothing on screen. */
export async function liveSelfTest(options: {
  capture: () => Promise<{ ok: boolean; detail?: string; imagePath?: string }>
  ocr?: (imagePath: string) => Promise<{ lines: number }>
  accessibility: () => Promise<{ ok: boolean; detail?: string }>
  card?: () => { enabled: boolean; launched: boolean }
}): Promise<DoctorCheck[]> {
  const checks: DoctorCheck[] = []
  const status = (ok: boolean): DoctorStatus => (ok ? 'pass' : 'fail')
  let imagePath: string | undefined
  try {
    const shot = await options.capture()
    imagePath = shot.imagePath
    checks.push({ id: 'live_capture', status: status(shot.ok), summary: shot.ok ? `A capture came back${shot.detail ? ` (${shot.detail})` : ''}.` : `No capture: ${shot.detail ?? 'unknown'}.` })
  } catch (error) { checks.push({ id: 'live_capture', status: 'fail', summary: (error as Error).message }) }
  if (options.ocr && imagePath) {
    try {
      const read = await options.ocr(imagePath)
      checks.push({ id: 'live_ocr', status: read.lines > 0 ? 'pass' : 'warn', summary: read.lines > 0 ? `OCR read ${read.lines} lines of the capture.` : 'OCR read no text in the capture (an empty screen, or a capture of nothing).' })
    } catch (error) { checks.push({ id: 'live_ocr', status: 'fail', summary: (error as Error).message }) }
  } else checks.push({ id: 'live_ocr', status: 'skip', summary: 'No OCR route here.' })
  try {
    const ax = await options.accessibility()
    checks.push({ id: 'live_accessibility', status: ax.ok ? 'pass' : 'warn', summary: ax.ok ? `The accessibility tree of the app in front was read${ax.detail ? ` (${ax.detail})` : ''}.` : `No accessibility read: ${ax.detail ?? 'unknown'}.` })
  } catch (error) { checks.push({ id: 'live_accessibility', status: 'fail', summary: (error as Error).message }) }
  const card = options.card?.()
  if (card) checks.push({ id: 'live_card', status: !card.enabled ? 'skip' : card.launched ? 'pass' : 'warn', summary: !card.enabled ? 'The status card is off.' : card.launched ? 'The status card is up.' : 'The status card has not appeared yet (it opens on the first action).' })
  checks.push({ id: 'live_input', status: 'skip', summary: 'Input, touch and drag round trips need a scratch window the person is not using: run scripts/live-v8-mac.mjs (or the platform\'s live checks) with the person\'s hands off.' })
  return checks
}
