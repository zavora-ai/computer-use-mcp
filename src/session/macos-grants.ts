import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { release as osRelease } from 'node:os'

/**
 * Where macOS keeps the permission to control other apps, by version:
 * - macOS 26 and earlier: Privacy & Security > Accessibility.
 * - macOS 27.0 to 27.2: the same list, renamed Device Control and Data Access (the TCC service is still Accessibility).
 * - macOS 27.3 (beta 2 on 2026-11-16; RC 26C60 on 2026-12-07, not public on 2026-12-10): split in two. Apps that control
 *   other apps go to System & App Protection Override, either for apps the person chooses ("Choose Apps", each "At Any
 *   Time" or "Ask First") or for everything ("Override System Protections", five warnings and a password); the
 *   Accessibility list keeps only assistive technology. Grants made before 27.3 carry over. Apple's developer news
 *   (oqng0zjk) and support article 149699; the enforcement under Choose Apps (system-wide clicks, drags and scrolls
 *   dropped, even to a chosen app) is from developers' reports on the betas. Not yet run here on a 27.3 machine.
 */
export const APP_PROTECTION_OVERRIDE_SETTINGS = 'System Settings > Privacy & Security > System & App Protection Override'
export const DEVICE_CONTROL_SETTINGS = 'System Settings > Privacy & Security > Device Control and Data Access'
export const ACCESSIBILITY_PANE_SETTINGS = 'System Settings > Privacy & Security > Accessibility'
export const INPUT_MONITORING_SETTINGS = 'System Settings > Privacy & Security > Input Monitoring'
export const SCREEN_RECORDING_SETTINGS = 'System Settings > Privacy & Security > Screen & System Audio Recording'

/**
 * 8.0 (gaps review P0-4): a grant can be listed and switched on yet not match the program after an update or a re-sign,
 * and then macOS refuses it as if it were off (Codex #18896 stayed open six months on this).
 */
export const STALE_GRANT_FIX = 'If the host is already listed and switched on, remove it with − and add it again: an update can leave an entry that no longer matches the app.'

export interface MacosVersion { major: number; minor: number }
type VersionInput = string | MacosVersion | undefined

/**
 * The macOS version the Darwin release (`os.release()`) suggests: Darwin 25.2 is macOS 26.2. Only a last resort: the
 * offset is not fixed (macOS 27.2.1 runs Darwin 27.2.0, measured 2026-12-11, where this says 28.2).
 */
export function macosVersion(darwinRelease: string): MacosVersion | undefined {
  const match = /^(\d+)\.(\d+)/.exec(darwinRelease)
  if (!match) return undefined
  const darwin = Number(match[1])
  // Darwin 20 was macOS 11; Apple then numbered macOS 26 after macOS 15 (Darwin 25).
  const major = darwin >= 25 ? darwin + 1 : darwin - 9
  return { major, minor: Number(match[2]) }
}

/** `27.3`, `27.3.1` or `27` as a version. */
export function parseMacosVersion(text: string): MacosVersion | undefined {
  const match = /^(\d+)(?:\.(\d+))?/.exec(text.trim())
  return match ? { major: Number(match[1]), minor: Number(match[2] ?? 0) } : undefined
}

let running: MacosVersion | undefined | null = null

/**
 * The running macOS: the kernel's record of the product version (`kern.osproductversion`), else SystemVersion.plist,
 * else the one the Darwin release suggests.
 * `COMPUTER_USE_TEST_MACOS_VERSION` (`27.3`) or `COMPUTER_USE_TEST_DARWIN_RELEASE` (`26.3.0`) stand in for it in tests.
 */
export function runningMacosVersion(): MacosVersion | undefined {
  const testVersion = process.env.COMPUTER_USE_TEST_MACOS_VERSION
  if (testVersion) return parseMacosVersion(testVersion)
  const testDarwin = process.env.COMPUTER_USE_TEST_DARWIN_RELEASE
  if (testDarwin) return macosVersion(testDarwin)
  if (running !== null) return running
  running = productVersion() ?? macosVersion(osRelease())
  return running
}

function productVersion(): MacosVersion | undefined {
  if (process.platform !== 'darwin') return undefined
  // 8.0.1: the kernel keeps the product version itself, and a program built with an old SDK is never shown a
  // compatibility version there. Before, the plist's version was "corrected" from the Darwin release whenever that
  // implied a later macOS, which made macOS 27.2.1 (Darwin 27.2.0) read as 28.2 and name the 27.3 settings pane.
  try {
    const kernel = parseMacosVersion(execFileSync('/usr/sbin/sysctl', ['-n', 'kern.osproductversion'], { encoding: 'utf8', timeout: 2000, stdio: ['ignore', 'pipe', 'ignore'] }))
    if (kernel) return kernel
  } catch { /* fall back to the plist */ }
  try {
    const plist = readFileSync('/System/Library/CoreServices/SystemVersion.plist', 'utf8')
    const product = parseMacosVersion(/<key>ProductVersion<\/key>\s*<string>([^<]+)<\/string>/.exec(plist)?.[1] ?? '')
    // A compatibility version (10.16, or 16.0 on macOS 26) is shown to a program built with an old SDK.
    if (product && (product.major === 16 || (product.major === 10 && product.minor >= 16))) return macosVersion(osRelease()) ?? product
    return product
  } catch {
    return undefined
  }
}

function resolveVersion(version: VersionInput): MacosVersion | undefined {
  return typeof version === 'string' ? macosVersion(version) : version ?? runningMacosVersion()
}

/** Whether this macOS has System & App Protection Override (27.3 and later). A string is a Darwin release. */
export function hasAppProtectionOverride(version?: VersionInput): boolean {
  const v = resolveVersion(version)
  return v !== undefined && (v.major > 27 || (v.major === 27 && v.minor >= 3))
}

/** The pane that holds the permission to control other apps, on this macOS. */
export function controlSettings(version?: VersionInput): string {
  const v = resolveVersion(version)
  if (hasAppProtectionOverride(v)) return APP_PROTECTION_OVERRIDE_SETTINGS
  return v !== undefined && v.major >= 27 ? DEVICE_CONTROL_SETTINGS : ACCESSIBILITY_PANE_SETTINGS
}

// ── Which process macOS checks ───────────────────────────────────────────────

/**
 * The program whose permissions macOS checks for this server. Usually the app above it (Terminal, iTerm, Cursor): macOS
 * holds a program started from an app to that app's grants. Claude Desktop starts a local MCP server through
 * `Claude.app/Contents/Helpers/disclaimer`, which hands that responsibility to the server, so macOS checks the server's
 * own program (`node`), not Claude: measured on macOS 26.2 (Accessibility and Screen Recording true for node started
 * from Terminal, false for the same node started through `disclaimer --pgroup`), as four projects reported.
 */
export interface GrantHolder {
  /** `app`: an app above this server holds the grants. `server`: macOS checks this server's own program. */
  kind: 'app' | 'server'
  name: string
  path: string
  /** For `server` through a launcher that disclaims responsibility: the app that started it. */
  launched_by?: string
  /** The program sits in a folder named for its version (Homebrew's Cellar, nvm, fnm, Volta, asdf, mise), so an upgrade moves it and the grant stops matching. */
  version_managed?: boolean
}

export interface ProcessRow { pid: number; ppid: number; command: string }

/** `ps -axo pid=,ppid=,comm=`: the command is the program's path, which may hold spaces. */
export function parseProcessTable(text: string): ProcessRow[] {
  const rows: ProcessRow[] = []
  for (const line of text.split('\n')) {
    const match = /^\s*(\d+)\s+(\d+)\s+(.+?)\s*$/.exec(line)
    if (match) rows.push({ pid: Number(match[1]), ppid: Number(match[2]), command: match[3] })
  }
  return rows
}

const VERSION_MANAGED = /\/(?:Cellar|\.nvm|\.fnm|fnm|\.volta|\.asdf|mise|\.nodenv|\.nodebrew|n\/versions)\//

/** The outermost `.app` bundle in a program's path: `/Applications/Cursor.app/Contents/Frameworks/… Helper.app/…` is Cursor. */
function appBundle(path: string): { name: string; path: string } | undefined {
  const at = path.indexOf('.app/')
  if (at < 0) return undefined
  const bundle = path.slice(0, at + 4)
  return { name: bundle.slice(bundle.lastIndexOf('/') + 1, -4), path: bundle }
}

/** Walk up from this process: a disclaiming launcher makes the server its own holder; else the nearest app holds it. */
export function findGrantHolder(rows: ProcessRow[], selfPid: number, execPath: string): GrantHolder {
  const byPid = new Map(rows.map(row => [row.pid, row]))
  const server = (): GrantHolder => ({
    kind: 'server', name: execPath.slice(execPath.lastIndexOf('/') + 1) || 'node', path: execPath,
    ...(VERSION_MANAGED.test(execPath) ? { version_managed: true } : {}),
  })
  const seen = new Set<number>()
  let pid = byPid.get(selfPid)?.ppid
  while (pid !== undefined && pid > 1 && !seen.has(pid)) {
    seen.add(pid)
    const row = byPid.get(pid)
    if (!row) break
    const app = appBundle(row.command)
    if (app && /\/Contents\/Helpers\/disclaimer$/.test(row.command)) return { ...server(), launched_by: app.name }
    if (app) return { kind: 'app', name: app.name, path: app.path }
    pid = row.ppid
  }
  return server()
}

let holder: GrantHolder | undefined | null = null

/** The holder for this process (macOS only; read once: the parent chain does not change). */
export function grantHolder(): GrantHolder | undefined {
  if (process.platform !== 'darwin') return undefined
  if (holder !== null) return holder
  try {
    const table = execFileSync('ps', ['-axo', 'pid=,ppid=,comm='], { encoding: 'utf8', timeout: 3000, stdio: ['ignore', 'pipe', 'ignore'] })
    holder = findGrantHolder(parseProcessTable(table), process.pid, process.execPath)
  } catch {
    holder = undefined
  }
  return holder
}

/** Who to switch on, in words. */
export function holderWords(found: GrantHolder | undefined): string {
  if (!found) return 'your terminal, IDE, or agent host'
  return found.kind === 'app' ? `${found.name} (${found.path})` : `the program running this server, ${found.path}`
}

/** How to add a holder that is not listed yet, and why a launcher made the server its own holder. */
function howToAdd(found: GrantHolder | undefined): string {
  if (found?.kind !== 'server') return ''
  const why = found.launched_by ? ` ${found.launched_by} starts this server so that macOS checks the server's own program, not ${found.launched_by}.` : ''
  return ` If it is not listed, click +, press Cmd+Shift+G and paste the path.${why}`
}

function versionManagedNote(found: GrantHolder | undefined): string {
  return found?.kind === 'server' && found.version_managed
    ? ' That path changes when Node is upgraded, and the grant then stops matching: grant it again after an upgrade, or run the server with a Node at a fixed path.'
    : ''
}

/** What to tell the person to grant for input and the accessibility tree, on this macOS. */
export function controlRemediation(version?: VersionInput, found: GrantHolder | undefined = grantHolder()): string {
  const who = holderWords(found)
  if (hasAppProtectionOverride(version)) {
    const add = found?.kind === 'server'
      ? `click +, press Cmd+Shift+G and paste the path${found.launched_by ? ` (${found.launched_by} starts this server so that macOS checks the server's own program, not ${found.launched_by})` : ''}. The 27.3 betas were reported to take only apps here, not a bare program such as node: if it will not take it, run the server from a terminal app and grant the terminal. Then`
      : 'click + (an app that has asked is under Recently Requested), pick it, and'
    return `Open ${APP_PROTECTION_OVERRIDE_SETTINGS} for ${who}. If it is listed from before macOS 27.3, leave it: that grant carried over and covers every app. `
      + `Otherwise ${add} choose how much it may do. `
      + 'Choose Apps lets accessibility actions and typed keys reach the apps chosen there (At Any Time, or Ask First to be asked each time), '
      + 'but on the 27.3 betas macOS dropped clicks, drags and scrolls even to a chosen app, so coordinate, drawing and pen work needs Override System Protections. '
      + 'Apple warns that it lifts its protections for that app: choose it only for a host you trust. '
      + `Restart the host afterwards.${versionManagedNote(found)} `
      + 'If it is listed and switched on and macOS still refuses it, the entry no longer matches (an update, or a new Node): remove it with − and add it again; it then comes back under these rules.'
  }
  return `Open ${controlSettings(version)} and switch on ${who}.${howToAdd(found)} Restart the host app afterwards.${versionManagedNote(found)} ${STALE_GRANT_FIX}`
}

/** Screen & System Audio Recording, which macOS asks the person to confirm again about once a month. */
export function screenRecordingRemediation(found: GrantHolder | undefined = grantHolder()): string {
  return `Open ${SCREEN_RECORDING_SETTINGS} and switch on ${holderWords(found)}.${howToAdd(found)} macOS asks the person to confirm this again about once a month. Restart the host app afterwards.${versionManagedNote(found)} ${STALE_GRANT_FIX}`
}

/** Input Monitoring: the user-active guard, taking over and the emergency chord listen to input through it. */
export function inputMonitoringRemediation(version?: VersionInput, found: GrantHolder | undefined = grantHolder()): string {
  const add = hasAppProtectionOverride(version) ? ' (on macOS 27.3 add it with +: the betas no longer ask)' : ''
  return `Open ${INPUT_MONITORING_SETTINGS} and switch on ${holderWords(found)}${add}, then restart the host app.${howToAdd(found)}${versionManagedNote(found)} Set COMPUTER_USE_USER_IDLE_MS to tune the guard (0 disables it).`
}
