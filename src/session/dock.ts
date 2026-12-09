/**
 * 8.0 (`dock`, docs/specs/v8/dock-taskbar.md): the macOS Dock, the Windows taskbar and a Linux dock or panel. Read it,
 * change its settings, pin and unpin apps; every change goes through the desktop's own route and is read back.
 *
 * - macOS: the Dock's preferences through `NSUserDefaults` (JXA, no permission) and its accessibility tree (the native
 *   `dockItems`); settings through System Events' `dock preferences` (live), or, when the person has refused
 *   Automation for System Events, the preferences written and the Dock restarted; pins in `persistent-apps`, then the
 *   Dock restarted to load them.
 * - Windows: the native `taskbarState` / `taskbarSet` (SHAppBarMessage, TaskbarAl); the pinned shortcuts and the
 *   shell's Unpin verb through PowerShell. Pinning is refused: Windows keeps it to the person.
 * - Linux: GNOME (`favorite-apps`, Ubuntu Dock or Dash to Dock settings) through gsettings, KDE Plasma through
 *   `org.kde.PlasmaShell.evaluateScript`, XFCE through xfconf-query.
 */

import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, join } from 'node:path'
import type { SpawnBounded } from './spawn.js'
import { plainPowerShellError, windowsPowerShellArgs } from './admin-handlers.js'

export type DockPosition = 'bottom' | 'left' | 'right' | 'top'
export const DOCK_SETTINGS = ['autohide', 'position', 'size', 'magnification', 'show_recents', 'alignment'] as const
export type DockSettingName = typeof DOCK_SETTINGS[number]

export interface DockSettings {
  autohide?: boolean
  position?: DockPosition
  /** Icon size in points (macOS, GNOME docks) or panel thickness (KDE, XFCE). */
  size?: number
  magnification?: boolean
  show_recents?: boolean
  alignment?: 'left' | 'center'
}

export interface DockItem {
  name: string | null
  app: string | null
  pinned: boolean
  running?: boolean
  badge?: string
  /** macOS: Finder, which is always in the Dock and cannot be unpinned. */
  fixed?: boolean
}

export interface DockState {
  /** Where it was read: `macos_dock`, `windows_taskbar`, `gnome_dash_to_dock`, `gnome_favorites`, `kde_panel`, `xfce_panel`. */
  source: string
  position: DockPosition | null
  autohide: boolean | null
  size: number | null
  magnification?: boolean | null
  show_recents?: boolean | null
  alignment?: 'left' | 'center' | null
  rect: { x: number; y: number; width: number; height: number } | null
  items: DockItem[]
  can: { set: DockSettingName[]; pin: boolean; unpin: boolean }
  note?: string
}

export interface DockSetOutcome {
  unsupported: Array<{ setting: DockSettingName; reason: string }>
  /** How the settings were applied, where there is more than one way (macOS: `system_events` or `dock_restart`). */
  via?: string
  note?: string
  /** The desktop refused the change: its own words. */
  failed?: string
}

export interface DockPinOutcome {
  ok: boolean
  changed: boolean
  reason?: 'not_pinned' | 'app_not_found' | 'unsupported' | 'failed'
  detail?: string
  app?: string
  name?: string
  /** Where the app is pinned now (pin). */
  index?: number
  /** Where it was before a move (pin of an app already pinned). */
  from?: number
  /** Where it was (unpin), for undo. */
  removedAt?: number
}

export interface DockBackend {
  read(): Promise<DockState>
  set(settings: DockSettings): Promise<DockSetOutcome>
  pin(app: string, index?: number): Promise<DockPinOutcome>
  unpin(app: string): Promise<DockPinOutcome>
}

/** The parts of the native addon the tool uses (all optional: an older addon has none of them). */
export interface DockNative {
  dockItems?(): unknown
  taskbarState?(): unknown
  taskbarSet?(request: { autohide?: boolean; alignment?: string }): unknown
  listRunningApps?(): Array<{ bundleId: string; displayName: string }>
}

/** File access for the Linux `.desktop` lookup (replaced in tests). */
export interface DockFiles {
  list(dir: string): string[]
  read(path: string): string | undefined
  exists(path: string): boolean
}

export interface DockContext {
  spawn: SpawnBounded
  native?: DockNative
  signal?: AbortSignal
  env?: NodeJS.ProcessEnv
  home?: string
  files?: DockFiles
  sleep?: (ms: number) => Promise<void>
  powershell?: string
}

const nodeFiles: DockFiles = {
  list: dir => { try { return readdirSync(dir) } catch { return [] } },
  read: path => { try { return readFileSync(path, 'utf8') } catch { return undefined } },
  exists: path => existsSync(path),
}

const ONLY_MACOS = 'macOS only (the Dock).'
const ONLY_WINDOWS_11 = 'Windows 11 only (the taskbar\'s alignment).'

function unsupportedOf(settings: DockSettings, reasons: Partial<Record<DockSettingName, string>>): DockSetOutcome['unsupported'] {
  return DOCK_SETTINGS.filter(name => settings[name] !== undefined && reasons[name]).map(name => ({ setting: name, reason: reasons[name]! }))
}

function without<T extends object>(settings: T, names: Array<keyof T>): T {
  const copy = { ...settings }
  for (const name of names) delete copy[name]
  return copy
}

const clampSize = (size: number) => Math.round(Math.max(16, Math.min(128, size)))

export function dockBackend(platform: string, context: DockContext): DockBackend {
  if (platform === 'darwin') return macDock(context)
  if (platform === 'win32') return windowsTaskbar(context)
  if (platform === 'linux') return linuxDock(context)
  return unsupportedDock(`No Dock or taskbar route on ${platform}.`, 'none')
}

function unsupportedDock(why: string, source: string): DockBackend {
  return {
    read: async () => ({ source, position: null, autohide: null, size: null, rect: null, items: [], can: { set: [], pin: false, unpin: false }, note: why }),
    set: async settings => ({ unsupported: DOCK_SETTINGS.filter(name => settings[name] !== undefined).map(setting => ({ setting, reason: why })) }),
    pin: async () => ({ ok: false, changed: false, reason: 'unsupported', detail: why }),
    unpin: async () => ({ ok: false, changed: false, reason: 'unsupported', detail: why }),
  }
}

// ── macOS ────────────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * One JXA script for the Dock's preferences: `read`, `pin`, `unpin` and `write` (settings, for the fallback without
 * System Events). It works on the `persistent-apps` array in place, so a tile keeps its bookmark data when it moves.
 * `domain` is there for the checks, which run it against a scratch domain instead of the person's Dock.
 */
export const MAC_DOCK_SCRIPT = String.raw`ObjC.import('Foundation')
ObjC.import('AppKit')
function run(argv) {
  const req = JSON.parse(argv[0])
  const d = $.NSUserDefaults.alloc.initWithSuiteName(req.domain || 'com.apple.dock')
  const s = o => { const v = ObjC.unwrap(o); return typeof v === 'string' ? v : null }
  const nil = o => o === undefined || o === null || (typeof o.isNil === 'function' && o.isNil())
  const val = k => { const o = ObjC.deepUnwrap(d.objectForKey(k)); return o === undefined ? null : o }
  const current = d.arrayForKey('persistent-apps')
  const tiles = nil(current) ? $.NSMutableArray.array : current.mutableCopy
  const count = () => Number(tiles.count)
  const tile = i => { const t = tiles.objectAtIndex(i); return { name: s(t.valueForKeyPath('tile-data.file-label')), app: s(t.valueForKeyPath('tile-data.bundle-identifier')), url: s(t.valueForKeyPath('tile-data.file-data._CFURLString')) } }
  const save = () => { d.setObjectForKey(tiles, 'persistent-apps'); d.synchronize }
  if (req.op === 'read') {
    const pinned = []
    for (let i = 0; i < count(); i++) pinned.push(tile(i))
    return JSON.stringify({ autohide: val('autohide'), orientation: val('orientation'), tilesize: val('tilesize'), magnification: val('magnification'), show_recents: val('show-recents'), pinned })
  }
  if (req.op === 'write') {
    const values = req.values || {}
    for (const key of Object.keys(values)) {
      const v = values[key]
      d.setObjectForKey(typeof v === 'boolean' ? $.NSNumber.numberWithBool(v) : typeof v === 'number' ? $.NSNumber.numberWithDouble(v) : $(String(v)), key)
    }
    d.synchronize
    return JSON.stringify({ ok: true })
  }
  const ws = $.NSWorkspace.sharedWorkspace
  const app = String(req.app || '')
  let url = null
  if (app.startsWith('/')) url = $.NSURL.fileURLWithPath(app)
  if (nil(url) && /^[\w-]+(\.[\w-]+)+$/.test(app)) { const u = ws.URLForApplicationWithBundleIdentifier(app); if (!nil(u)) url = u }
  if (nil(url)) { const p = ws.fullPathForApplication(app); if (!nil(p)) url = $.NSURL.fileURLWithPath(p) }
  let bundleId = null, name = null, urlString = null
  if (!nil(url)) {
    const bundle = $.NSBundle.bundleWithURL(url)
    bundleId = nil(bundle) ? null : s(bundle.bundleIdentifier)
    name = s($.NSFileManager.defaultManager.displayNameAtPath(url.path))
    if (name) name = name.replace(/\.app$/, '')
    urlString = s(url.absoluteString)
    if (urlString && !urlString.endsWith('/')) urlString += '/'
  }
  const lower = x => (x || '').toLowerCase()
  let at = -1
  for (let i = 0; i < count() && at < 0; i++) {
    const t = tile(i)
    if ((bundleId && lower(t.app) === lower(bundleId)) || (urlString && t.url === urlString) || lower(t.app) === lower(app) || lower(t.name) === lower(app)) at = i
  }
  if (req.op === 'unpin') {
    if (at < 0) return JSON.stringify({ ok: false, changed: false, reason: 'not_pinned', app: bundleId || app })
    const was = tile(at)
    tiles.removeObjectAtIndex(at)
    save()
    return JSON.stringify({ ok: true, changed: true, removedAt: at, app: was.app || bundleId || app, name: was.name || name })
  }
  const wanted = typeof req.index === 'number' ? req.index : null
  if (at >= 0) {
    const was = tile(at)
    const target = Math.max(0, Math.min(wanted === null ? at : wanted, count() - 1))
    if (target === at) return JSON.stringify({ ok: true, changed: false, index: at, app: was.app || bundleId || app, name: was.name || name })
    const moving = tiles.objectAtIndex(at)
    tiles.removeObjectAtIndex(at)
    tiles.insertObjectAtIndex(moving, target)
    save()
    return JSON.stringify({ ok: true, changed: true, index: target, from: at, app: was.app || bundleId || app, name: was.name || name })
  }
  if (!urlString) return JSON.stringify({ ok: false, changed: false, reason: 'app_not_found', app })
  const fresh = $.NSDictionary.dictionaryWithDictionary({
    'tile-data': { 'file-data': { '_CFURLString': urlString, '_CFURLStringType': 15 }, 'file-label': name || app, 'bundle-identifier': bundleId || '', 'file-type': 41 },
    'tile-type': 'file-tile',
  })
  const target = wanted === null ? count() : Math.max(0, Math.min(wanted, count()))
  tiles.insertObjectAtIndex(fresh, target)
  save()
  return JSON.stringify({ ok: true, changed: true, index: target, app: bundleId || app, name: name || app })
}`

interface MacPrefs {
  autohide: boolean | null
  orientation: string | null
  tilesize: number | null
  magnification: boolean | null
  show_recents: boolean | null
  pinned: Array<{ name: string | null; app: string | null; url: string | null }>
}

interface AxDock {
  running?: boolean
  rect?: { x: number; y: number; width: number; height: number } | null
  items?: Array<{ title?: string | null; kind?: string; running?: boolean; badge?: string | null; url?: string | null }>
}

function macDock(context: DockContext): DockBackend {
  const { spawn, signal } = context
  const sleep = context.sleep ?? ((ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms)))
  const domain = context.env?.COMPUTER_USE_DOCK_DOMAIN

  async function jxa<T>(request: Record<string, unknown>): Promise<T> {
    const result = await spawn('osascript', ['-l', 'JavaScript', '-e', MAC_DOCK_SCRIPT, JSON.stringify({ ...request, ...(domain ? { domain } : {}) })], 10_000, signal)
    if (result.code !== 0) throw new Error(`The Dock's preferences could not be read: ${(result.stderr || result.stdout).trim().slice(0, 300)}`)
    return JSON.parse(result.stdout.trim()) as T
  }

  function axDock(): AxDock | null {
    try {
      const value = context.native?.dockItems?.()
      return value && typeof value === 'object' ? value as AxDock : null
    } catch { return null }
  }

  /** The Dock reads its preferences when it starts: restart it, then wait until its items are back. */
  async function restartDock(): Promise<void> {
    if (domain) return   // a scratch domain: the person's Dock is not involved
    await spawn('killall', ['Dock'], 5_000, signal)
    for (let waited = 0; waited < 4_000; waited += 250) {
      await sleep(250)
      const ax = axDock()
      if (ax?.running && (ax.items?.length ?? 0) > 0) { await sleep(250); return }
      if (!context.native?.dockItems && waited >= 1_250) return
    }
  }

  return {
    async read() {
      const prefs = await jxa<MacPrefs>({ op: 'read' })
      const ax = axDock()
      const axApps = (ax?.items ?? []).filter(item => item.kind === 'app')
      const used = new Set<number>()
      const items: DockItem[] = []
      const finder = axApps.findIndex(item => /\/Finder\.app\/?$/.test(item.url ?? ''))
      if (finder >= 0) {
        used.add(finder)
        items.push({ name: axApps[finder].title ?? 'Finder', app: 'com.apple.finder', pinned: true, fixed: true, running: true })
      }
      for (const pinned of prefs.pinned) {
        const at = axApps.findIndex((item, index) => !used.has(index) && ((item.url && item.url === pinned.url) || (item.title && item.title === pinned.name)))
        if (at >= 0) used.add(at)
        const match = at >= 0 ? axApps[at] : undefined
        items.push({ name: pinned.name, app: pinned.app || null, pinned: true, ...(ax ? { running: match?.running ?? false } : {}), ...(match?.badge ? { badge: match.badge } : {}) })
      }
      // Running apps that are not pinned (and recent ones when the Dock shows them, if running).
      let running: Array<{ bundleId: string; displayName: string }> = []
      try { running = context.native?.listRunningApps?.() ?? [] } catch { /* names only */ }
      axApps.forEach((item, index) => {
        if (used.has(index) || !item.running) return
        const known = running.find(app => app.displayName === item.title)
        items.push({ name: item.title ?? null, app: known?.bundleId ?? null, pinned: false, running: true, ...(item.badge ? { badge: item.badge } : {}) })
      })
      const orientation = prefs.orientation
      return {
        source: 'macos_dock',
        position: orientation === 'left' || orientation === 'right' ? orientation : 'bottom',
        autohide: prefs.autohide ?? false,
        size: typeof prefs.tilesize === 'number' ? Math.round(prefs.tilesize) : null,
        magnification: prefs.magnification ?? false,
        show_recents: prefs.show_recents ?? true,
        rect: ax?.rect ?? null,
        items,
        can: { set: ['autohide', 'position', 'size', 'magnification', 'show_recents'], pin: true, unpin: true },
        ...(ax ? {} : { note: 'Running apps and badges need the native addon\'s Dock reader (npm run build:native).' }),
      }
    },

    async set(settings) {
      const unsupported = unsupportedOf(settings, {
        alignment: 'macOS has no Dock alignment: the Dock is centred on its edge.',
        ...(settings.position === 'top' ? { position: 'The Dock sits at the bottom, left or right; never at the top.' } : {}),
      })
      const apply = without(settings, unsupported.map(item => item.setting))
      const lines: string[] = []
      const values: Record<string, unknown> = {}
      if (apply.autohide !== undefined) { lines.push(`set autohide to ${apply.autohide}`); values.autohide = apply.autohide }
      if (apply.position) { lines.push(`set screen edge to ${apply.position}`); values.orientation = apply.position }
      if (apply.size !== undefined) {
        const size = clampSize(apply.size)
        lines.push(`set dock size to ${((size - 16) / 112).toFixed(4)}`)
        values.tilesize = size
      }
      if (apply.magnification !== undefined) { lines.push(`set magnification to ${apply.magnification}`); values.magnification = apply.magnification }
      if (apply.show_recents !== undefined) { lines.push(`set show recents to ${apply.show_recents}`); values['show-recents'] = apply.show_recents }
      if (!lines.length) return { unsupported }
      if (!domain) {
        const script = `tell application "System Events" to tell dock preferences\n${lines.join('\n')}\nend tell`
        const result = await spawn('osascript', ['-e', script], 15_000, signal)
        if (result.code === 0) { await sleep(400); return { unsupported, via: 'system_events' } }
        if (!/-1743|-1744|-10004|not authori[sz]ed|not allowed|not permitted/i.test(`${result.stderr} ${result.stdout}`)) {
          return { unsupported, failed: (result.stderr || result.stdout).trim().slice(0, 300) || `osascript exited ${result.code}` }
        }
      }
      await jxa({ op: 'write', values })
      await restartDock()
      return {
        unsupported,
        via: 'dock_restart',
        ...(domain ? {} : { note: 'This host may not control System Events (System Settings › Privacy & Security › Automation), so the Dock\'s preferences were written and the Dock restarted. Allowing it applies Dock settings without a restart.' }),
      }
    },

    async pin(app, index) {
      const outcome = await jxa<DockPinOutcome>({ op: 'pin', app, ...(index !== undefined ? { index } : {}) })
      if (outcome.ok && outcome.changed) await restartDock()
      return outcome.ok ? outcome : { ...outcome, detail: outcome.reason === 'app_not_found' ? `No app "${app}": give a bundle id (com.apple.TextEdit), an app name or the path to a .app.` : outcome.detail }
    },

    async unpin(app) {
      if (/^com\.apple\.finder$|^finder$/i.test(app)) return { ok: false, changed: false, reason: 'unsupported', detail: 'Finder is always in the Dock.' }
      const outcome = await jxa<DockPinOutcome>({ op: 'unpin', app })
      if (outcome.ok && outcome.changed) await restartDock()
      return outcome.ok ? outcome : { ...outcome, detail: `${app} is not pinned in the Dock.` }
    },
  }
}

// ── Windows ──────────────────────────────────────────────────────────────────────────────────────────────────────

const PINNED_FOLDER = `Join-Path $env:APPDATA 'Microsoft\\Internet Explorer\\Quick Launch\\User Pinned\\TaskBar'`

const WINDOWS_PINNED_SCRIPT = `$dir = ${PINNED_FOLDER}
$wsh = New-Object -ComObject WScript.Shell
$items = @(Get-ChildItem -LiteralPath $dir -Filter *.lnk -ErrorAction SilentlyContinue | ForEach-Object {
  $target = ''
  try { $target = $wsh.CreateShortcut($_.FullName).TargetPath } catch {}
  [pscustomobject]@{ name = $_.BaseName; app = $target }
})
ConvertTo-Json -InputObject $items -Compress`

const psLiteral = (value: string) => `'${value.replace(/'/g, "''")}'`

/**
 * The shell's own verb on the app: the pinned shortcut first (unpin), then the Apps folder by name, or the file when
 * a path is given. Prints `done`, `not_found` or `no_verb` (Windows hides "Pin to taskbar" from programs; an
 * English verb name is matched, so another display language answers `no_verb` too).
 */
function windowsVerbScript(app: string, verb: 'pin' | 'unpin'): string {
  const pattern = verb === 'pin' ? '^Pin to taskbar$' : '^Unpin from taskbar$'
  return `$want = ${psLiteral(app)}
$leaf = [IO.Path]::GetFileName($want)
$shell = New-Object -ComObject Shell.Application
$wsh = New-Object -ComObject WScript.Shell
$found = $null
${verb === 'unpin' ? `$folder = $shell.NameSpace((${PINNED_FOLDER}))
if ($folder) {
  foreach ($item in @($folder.Items())) {
    $target = ''
    try { $target = $wsh.CreateShortcut($item.Path).TargetPath } catch {}
    $base = [IO.Path]::GetFileNameWithoutExtension($item.Path)
    if ($base -ieq $want -or $item.Name -ieq $want -or ($target -and ($target -ieq $want -or [IO.Path]::GetFileName($target) -ieq $leaf -or [IO.Path]::GetFileNameWithoutExtension($target) -ieq $want))) { $found = $item; break }
  }
}` : `if ([IO.Path]::IsPathRooted($want) -and (Test-Path -LiteralPath $want)) {
  $parent = $shell.NameSpace([IO.Path]::GetDirectoryName($want))
  if ($parent) { $found = $parent.ParseName($leaf) }
}`}
if (-not $found) {
  $apps = $shell.NameSpace('shell:::{4234d49b-0245-4df3-b780-3893943456e1}')
  $found = @($apps.Items()) | Where-Object { $_.Name -ieq $want -or $_.Name -ieq [IO.Path]::GetFileNameWithoutExtension($want) } | Select-Object -First 1
}
if (-not $found) { 'not_found'; exit 0 }
$action = @($found.Verbs()) | Where-Object { ($_.Name -replace '&', '') -match '${pattern}' } | Select-Object -First 1
if (-not $action) { 'no_verb'; exit 0 }
$action.DoIt()
'done'`
}

interface TaskbarNative {
  found?: boolean
  edge?: DockPosition | null
  rect?: { x: number; y: number; width: number; height: number } | null
  autohide?: boolean
  alignment?: 'left' | 'center' | null
  build?: number
  failures?: string[]
}

function windowsTaskbar(context: DockContext): DockBackend {
  const { spawn, signal } = context
  const sleep = context.sleep ?? ((ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms)))
  const powershell = context.powershell ?? 'powershell.exe'
  const ps = (script: string) => spawn(powershell, windowsPowerShellArgs(script), 20_000, signal)

  function taskbar(): TaskbarNative | null {
    try {
      const value = context.native?.taskbarState?.()
      return value && typeof value === 'object' ? value as TaskbarNative : null
    } catch { return null }
  }

  async function pinned(): Promise<DockItem[]> {
    const result = await ps(WINDOWS_PINNED_SCRIPT)
    if (result.code !== 0 || !result.stdout.trim()) return []
    try {
      const parsed = JSON.parse(result.stdout.trim()) as unknown
      const list = Array.isArray(parsed) ? parsed : parsed && typeof parsed === 'object' ? [parsed] : []
      return list.map(item => {
        const entry = item as { name?: unknown; app?: unknown }
        return { name: typeof entry.name === 'string' ? entry.name : null, app: typeof entry.app === 'string' && entry.app ? entry.app : null, pinned: true }
      })
    } catch { return [] }
  }

  const windows11 = (state: TaskbarNative | null) => (state?.build ?? 0) >= 22000

  async function verb(app: string, which: 'pin' | 'unpin'): Promise<DockPinOutcome> {
    const before = await pinned()
    const result = await ps(windowsVerbScript(app, which))
    const said = result.stdout.trim().split(/\r?\n/).pop() ?? ''
    if (result.code !== 0) return { ok: false, changed: false, reason: 'failed', detail: plainPowerShellError(result.stderr) || `PowerShell exited ${result.code}` }
    if (said === 'not_found') {
      return { ok: false, changed: false, reason: which === 'unpin' ? 'not_pinned' : 'app_not_found', detail: which === 'unpin' ? `${app} is not pinned to the taskbar.` : `No app "${app}" in the Apps folder: give its name as the Start menu shows it, or the path to its .exe.` }
    }
    if (said === 'no_verb') {
      return which === 'pin'
        ? { ok: false, changed: false, reason: 'unsupported', detail: 'Windows lets only the person pin an app to the taskbar (programs are not offered the Pin verb). Ask them: hand_off with the app\'s name (right-click it in Start, then Pin to taskbar).' }
        : { ok: false, changed: false, reason: 'unsupported', detail: 'The shell offered no "Unpin from taskbar" verb for it (a display language other than English names the verb differently). Ask the person: right-click its taskbar button, then Unpin from taskbar.' }
    }
    await sleep(500)
    const removedAt = before.findIndex(item => (item.name ?? '').toLowerCase() === app.toLowerCase() || (item.app ?? '').toLowerCase().endsWith(app.toLowerCase()))
    return { ok: true, changed: true, app, ...(which === 'unpin' && removedAt >= 0 ? { removedAt } : {}) }
  }

  return {
    async read() {
      const state = taskbar()
      const items = await pinned()
      if (!state) {
        return { source: 'windows_taskbar', position: null, autohide: null, size: null, alignment: null, rect: null, items, can: { set: [], pin: false, unpin: true }, note: 'This native addon cannot read the taskbar: rebuild it (npm run build:native).' }
      }
      return {
        source: 'windows_taskbar',
        position: state.edge ?? null,
        autohide: state.autohide ?? null,
        size: null,
        alignment: state.alignment ?? null,
        rect: state.rect ?? null,
        items,
        can: { set: windows11(state) ? ['autohide', 'alignment'] : ['autohide'], pin: false, unpin: true },
        note: 'Pinned shortcuts are listed in no particular order; Windows lets only the person pin an app.',
      }
    },

    async set(settings) {
      const state = taskbar()
      const unsupported = unsupportedOf(settings, {
        position: 'Windows 11 keeps the taskbar at the bottom, and moving it on Windows 10 needs Explorer restarted, which this tool does not do.',
        size: 'Windows has no taskbar size setting (Windows 11), or only small icons (Windows 10).',
        magnification: ONLY_MACOS,
        show_recents: ONLY_MACOS,
        ...(state && !windows11(state) ? { alignment: 'Windows 10 has no taskbar alignment setting.' } : {}),
      })
      const apply = without(settings, unsupported.map(item => item.setting))
      if (apply.autohide === undefined && apply.alignment === undefined) return { unsupported }
      if (!context.native?.taskbarSet) return { unsupported, failed: 'This native addon cannot change the taskbar: rebuild it (npm run build:native).' }
      const reply = context.native.taskbarSet({ ...(apply.autohide !== undefined ? { autohide: apply.autohide } : {}), ...(apply.alignment ? { alignment: apply.alignment } : {}) }) as TaskbarNative | null
      const failures = reply?.failures ?? []
      return { unsupported, ...(failures.length ? { failed: failures.join(' ') } : {}) }
    },

    pin: (app) => verb(app, 'pin'),
    unpin: (app) => verb(app, 'unpin'),
  }
}

// ── Linux ────────────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * Every string literal in GVariant text, unescaped (`\n`, `\t`, `\r`, `\uXXXX`, `\UXXXXXXXX`, and `\` before any other
 * character): a gsettings string array (`['a.desktop', 'b.desktop']`, `@as []`) or a gdbus reply (`('text',)`).
 */
export function parseGVariantStrings(text: string): string[] {
  const out: string[] = []
  const body = text.trim().replace(/^@as\s*/, '')
  let index = 0
  while (index < body.length) {
    const quote = body[index]
    if (quote !== '\'' && quote !== '"') { index++; continue }
    let value = ''
    index++
    while (index < body.length && body[index] !== quote) {
      const char = body[index++]
      if (char !== '\\' || index >= body.length) { value += char; continue }
      const next = body[index++]
      if (next === 'n') value += '\n'
      else if (next === 't') value += '\t'
      else if (next === 'r') value += '\r'
      else if (next === 'u' || next === 'U') {
        const width = next === 'u' ? 4 : 8
        const hex = body.slice(index, index + width)
        if (hex.length === width && /^[0-9a-fA-F]+$/.test(hex)) { value += String.fromCodePoint(parseInt(hex, 16)); index += width } else value += next
      } else value += next
    }
    out.push(value)
    index++
  }
  return out
}

/** A GVariant string literal (for gsettings and gdbus arguments). */
export function gvariantString(value: string): string {
  return `'${value.replace(/\\/g, '\\\\').replace(/'/g, '\\\'').replace(/\n/g, '\\n')}'`
}

export function gvariantStrings(values: string[]): string {
  return values.length ? `[${values.map(gvariantString).join(', ')}]` : '@as []'
}

/** The string in gdbus's reply, `('text',)`, unescaped; null when the reply holds no string. */
export function parseGdbusString(reply: string): string | null {
  return parseGVariantStrings(reply)[0] ?? null
}

export function linuxDesktopKind(env: NodeJS.ProcessEnv): 'gnome' | 'kde' | 'xfce' | 'other' {
  const desktop = `${env.XDG_CURRENT_DESKTOP ?? ''}:${env.DESKTOP_SESSION ?? ''}`.toLowerCase()
  if (/kde|plasma/.test(desktop)) return 'kde'
  if (/xfce/.test(desktop)) return 'xfce'
  if (/gnome|ubuntu|pop/.test(desktop)) return 'gnome'
  return 'other'
}

export function applicationDirs(env: NodeJS.ProcessEnv, home: string): string[] {
  const dataHome = env.XDG_DATA_HOME || join(home, '.local/share')
  const dataDirs = (env.XDG_DATA_DIRS || '/usr/local/share:/usr/share').split(':').filter(Boolean)
  return [...new Set([
    join(dataHome, 'applications'),
    ...dataDirs.map(dir => join(dir, 'applications')),
    join(home, '.local/share/flatpak/exports/share/applications'),
    '/var/lib/flatpak/exports/share/applications',
    '/var/lib/snapd/desktop/applications',
  ])]
}

/** A `.desktop` file's Name (the [Desktop Entry] one, not a translation). */
function desktopName(text: string | undefined): string | null {
  const match = /^\[Desktop Entry\][\s\S]*?^Name=(.+)$/m.exec(text ?? '')
  return match ? match[1].trim() : null
}

/**
 * The desktop id (`firefox.desktop`, `org.gnome.Nautilus.desktop`) for what the caller named: an id, a file name, the
 * last part of a reverse-DNS id (`nautilus`), or the app's Name (`Files`), case-insensitively. Null when none of the
 * application folders has it.
 */
export function resolveDesktopId(app: string, dirs: string[], files: DockFiles): { id: string; name: string | null } | null {
  const want = app.trim().toLowerCase()
  const wantId = want.endsWith('.desktop') ? want : `${want}.desktop`
  const entries: Array<{ id: string; path: string }> = []
  for (const dir of dirs) for (const file of files.list(dir)) if (file.endsWith('.desktop')) entries.push({ id: file, path: join(dir, file) })
  const byId = entries.find(entry => entry.id.toLowerCase() === wantId)
    ?? entries.find(entry => entry.id.toLowerCase().replace(/\.desktop$/, '').split('.').pop() === want.replace(/\.desktop$/, ''))
  if (byId) return { id: byId.id, name: desktopName(files.read(byId.path)) }
  for (const entry of entries) {
    const name = desktopName(files.read(entry.path))
    if (name && name.toLowerCase() === want) return { id: entry.id, name }
  }
  return null
}

const DASH_TO_DOCK = 'org.gnome.shell.extensions.dash-to-dock'

function linuxDock(context: DockContext): DockBackend {
  const env = context.env ?? process.env
  const kind = linuxDesktopKind(env)
  if (kind === 'gnome') return gnomeDock(context, env)
  if (kind === 'kde') return kdeDock(context, env)
  if (kind === 'xfce') return xfceDock(context)
  const name = env.XDG_CURRENT_DESKTOP || env.DESKTOP_SESSION || 'this desktop'
  return unsupportedDock(`No dock or panel route for ${name}: GNOME (with Ubuntu Dock or Dash to Dock for the settings), KDE Plasma and XFCE are supported.`, 'linux_unsupported')
}

function desktopLookup(context: DockContext, env: NodeJS.ProcessEnv) {
  const files = context.files ?? nodeFiles
  const dirs = applicationDirs(env, context.home ?? homedir())
  return {
    resolve: (app: string) => resolveDesktopId(app, dirs, files),
    nameOf: (id: string): string | null => {
      for (const dir of dirs) {
        const text = files.read(join(dir, id))
        if (text !== undefined) return desktopName(text)
      }
      return null
    },
  }
}

/** Move `id` in a pinned list (or add it): the new list, where it went, and where it was. */
function placeIn(list: string[], id: string, index: number | undefined): { list: string[]; index: number; from: number } {
  const from = list.indexOf(id)
  const rest = list.filter(entry => entry !== id)
  const target = index === undefined ? (from >= 0 ? from : rest.length) : Math.max(0, Math.min(index, rest.length))
  return { list: [...rest.slice(0, target), id, ...rest.slice(target)], index: target, from }
}

function gnomeDock(context: DockContext, env: NodeJS.ProcessEnv): DockBackend {
  const { spawn, signal } = context
  const files = context.files ?? nodeFiles
  const home = context.home ?? homedir()
  const gsettings = (args: string[]) => spawn('gsettings', args, 5_000, signal)
  const lookup = desktopLookup(context, env)
  let dockArgs: string[] | null | undefined

  /** The dock's schema: installed (Ubuntu Dock), or in an extension's own folder. Null without a dock. */
  async function dock(): Promise<string[] | null> {
    if (dockArgs !== undefined) return dockArgs
    if ((await gsettings(['list-keys', DASH_TO_DOCK])).code === 0) return (dockArgs = [])
    for (const dir of [
      join(home, '.local/share/gnome-shell/extensions/dash-to-dock@micxgx.gmail.com/schemas'),
      '/usr/share/gnome-shell/extensions/dash-to-dock@micxgx.gmail.com/schemas',
      '/usr/share/gnome-shell/extensions/ubuntu-dock@ubuntu.com/schemas',
    ]) {
      if (files.exists(dir) && (await gsettings(['--schemadir', dir, 'list-keys', DASH_TO_DOCK])).code === 0) return (dockArgs = ['--schemadir', dir])
    }
    return (dockArgs = null)
  }

  async function favorites(): Promise<string[]> {
    const result = await gsettings(['get', 'org.gnome.shell', 'favorite-apps'])
    if (result.code !== 0) throw new Error(`gsettings could not read favorite-apps: ${result.stderr.trim()}`)
    return parseGVariantStrings(result.stdout)
  }

  async function setFavorites(list: string[]): Promise<string | undefined> {
    const result = await gsettings(['set', 'org.gnome.shell', 'favorite-apps', gvariantStrings(list)])
    return result.code === 0 ? undefined : result.stderr.trim() || `gsettings exited ${result.code}`
  }

  const NO_DOCK = 'GNOME without a dock shows its dash only in the overview, so there is no position, autohide or size to set (Ubuntu Dock or the Dash to Dock extension adds them). Pinning works.'

  return {
    async read() {
      const pinned = await favorites()
      const args = await dock()
      const values = new Map<string, string>()
      if (args) {
        const listed = await gsettings([...args, 'list-recursively', DASH_TO_DOCK])
        for (const line of listed.stdout.split('\n')) {
          const match = /^\S+\s+(\S+)\s+(.*)$/.exec(line.trim())
          if (match) values.set(match[1], match[2].trim())
        }
      }
      const position = (values.get('dock-position') ?? '').replace(/'/g, '').toLowerCase()
      const size = Number(values.get('dash-max-icon-size')?.replace(/^\w+\s+/, ''))
      return {
        source: args ? 'gnome_dash_to_dock' : 'gnome_favorites',
        position: args ? (['bottom', 'left', 'right', 'top'].includes(position) ? position as DockPosition : null) : null,
        autohide: args ? values.get('dock-fixed') === 'false' : null,
        size: args && Number.isFinite(size) ? size : null,
        rect: null,
        items: pinned.map(id => ({ name: lookup.nameOf(id) ?? id.replace(/\.desktop$/, ''), app: id, pinned: true })),
        can: { set: args ? ['autohide', 'position', 'size'] : [], pin: true, unpin: true },
        ...(args ? {} : { note: NO_DOCK }),
      }
    },

    async set(settings) {
      const args = await dock()
      const unsupported = unsupportedOf(settings, args
        ? { magnification: ONLY_MACOS, show_recents: ONLY_MACOS, alignment: ONLY_WINDOWS_11 }
        : { autohide: NO_DOCK, position: NO_DOCK, size: NO_DOCK, magnification: ONLY_MACOS, show_recents: ONLY_MACOS, alignment: ONLY_WINDOWS_11 })
      if (!args) return { unsupported }
      const writes: Array<[string, string]> = []
      if (settings.autohide === true) writes.push(['dock-fixed', 'false'], ['autohide', 'true'])
      if (settings.autohide === false) writes.push(['dock-fixed', 'true'])
      if (settings.position) writes.push(['dock-position', `'${settings.position.toUpperCase()}'`])
      if (settings.size !== undefined) writes.push(['dash-max-icon-size', String(clampSize(settings.size))])
      const failures: string[] = []
      for (const [key, value] of writes) {
        const result = await gsettings([...args, 'set', DASH_TO_DOCK, key, value])
        if (result.code !== 0) failures.push(`${key}: ${result.stderr.trim() || `gsettings exited ${result.code}`}`)
      }
      return { unsupported, ...(failures.length ? { failed: failures.join(' ') } : {}) }
    },

    async pin(app, index) {
      const found = lookup.resolve(app)
      if (!found) return { ok: false, changed: false, reason: 'app_not_found', detail: `No application "${app}": give its desktop id (firefox.desktop) or its name as the app grid shows it.` }
      const list = await favorites()
      const placed = placeIn(list, found.id, index)
      if (placed.from === placed.index && placed.from >= 0) return { ok: true, changed: false, app: found.id, ...(found.name ? { name: found.name } : {}), index: placed.index }
      const failed = await setFavorites(placed.list)
      if (failed) return { ok: false, changed: false, reason: 'failed', detail: failed }
      return { ok: true, changed: true, app: found.id, ...(found.name ? { name: found.name } : {}), index: placed.index, ...(placed.from >= 0 ? { from: placed.from } : {}) }
    },

    async unpin(app) {
      const list = await favorites()
      const id = list.find(entry => entry.toLowerCase() === app.toLowerCase() || entry.toLowerCase() === `${app.toLowerCase()}.desktop`) ?? lookup.resolve(app)?.id
      const at = id ? list.indexOf(id) : -1
      if (!id || at < 0) return { ok: false, changed: false, reason: 'not_pinned', detail: `${app} is not in the dash.` }
      const failed = await setFavorites(list.filter(entry => entry !== id))
      if (failed) return { ok: false, changed: false, reason: 'failed', detail: failed }
      return { ok: true, changed: true, app: id, removedAt: at }
    },
  }
}

/**
 * KDE Plasma: one script through `org.kde.PlasmaShell.evaluateScript` reads every panel (location, hiding, thickness,
 * the task manager's launchers) and, for `set` and `launchers`, changes the panel that holds the task manager (else
 * the first). It prints the panels as JSON.
 */
export function kdeScript(request: { op: 'read' } | { op: 'set'; location?: string; hiding?: string; height?: number } | { op: 'launchers'; launchers: string[] }): string {
  return `var req = ${JSON.stringify(request)};
function tasksOf(panel) {
  var widgets = panel.widgets();
  for (var j = 0; j < widgets.length; j++) {
    var type = widgets[j].type;
    if (type === 'org.kde.plasma.icontasks' || type === 'org.kde.plasma.taskmanager') return widgets[j];
  }
  return null;
}
function launchersOf(widget) {
  widget.currentConfigGroup = ['General'];
  var value = widget.readConfig('launchers', '');
  if (typeof value === 'string') return value ? value.split(',') : [];
  var out = [];
  for (var k = 0; k < value.length; k++) out.push(String(value[k]));
  return out;
}
var all = panels();
var chosen = 0;
for (var i = 0; i < all.length; i++) { if (tasksOf(all[i])) { chosen = i; break; } }
if (all.length && req.op === 'set') {
  var p = all[chosen];
  if (req.location) p.location = req.location;
  if (req.hiding) p.hiding = req.hiding;
  if (req.height) p.height = req.height;
}
if (all.length && req.op === 'launchers') {
  var w = tasksOf(all[chosen]);
  if (w) { w.currentConfigGroup = ['General']; w.writeConfig('launchers', req.launchers); w.reloadConfig(); }
}
var out = { chosen: chosen, panels: [] };
for (var n = 0; n < all.length; n++) {
  var t = tasksOf(all[n]);
  out.panels.push({ location: String(all[n].location), hiding: String(all[n].hiding), height: Number(all[n].height), tasks: t ? String(t.type) : null, launchers: t ? launchersOf(t) : null });
}
print(JSON.stringify(out));`
}

interface KdePanels { chosen: number; panels: Array<{ location: string; hiding: string; height: number; tasks: string | null; launchers: string[] | null }> }

/** A launcher entry's desktop id: `applications:firefox.desktop`, `file:///usr/share/applications/x.desktop`. */
export function launcherId(entry: string): string {
  if (entry.startsWith('applications:')) return entry.slice('applications:'.length)
  if (entry.startsWith('file://')) return basename(decodeURIComponent(entry.slice('file://'.length)))
  return entry
}

function kdeDock(context: DockContext, env: NodeJS.ProcessEnv): DockBackend {
  const { spawn, signal } = context
  const lookup = desktopLookup(context, env)

  async function run(request: Parameters<typeof kdeScript>[0]): Promise<KdePanels> {
    const result = await spawn('gdbus', ['call', '--session', '--dest', 'org.kde.plasmashell', '--object-path', '/PlasmaShell',
      '--method', 'org.kde.PlasmaShell.evaluateScript', gvariantString(kdeScript(request))], 10_000, signal)
    if (result.code !== 0) throw new Error(`Plasma refused the panel script: ${result.stderr.trim().slice(0, 300) || `gdbus exited ${result.code}`}`)
    const text = parseGdbusString(result.stdout)
    if (!text) throw new Error('Plasma printed nothing for the panel script (this Plasma may not return script output).')
    return JSON.parse(text) as KdePanels
  }

  const panelOf = (panels: KdePanels) => panels.panels[panels.chosen]

  async function setLaunchers(list: string[]): Promise<string[] | null> {
    const after = await run({ op: 'launchers', launchers: list })
    return panelOf(after)?.launchers ?? null
  }

  return {
    async read() {
      const panels = await run({ op: 'read' })
      const panel = panelOf(panels)
      if (!panel) return { source: 'kde_panel', position: null, autohide: null, size: null, rect: null, items: [], can: { set: [], pin: false, unpin: false }, note: 'Plasma has no panel.' }
      const location = panel.location.toLowerCase()
      return {
        source: 'kde_panel',
        position: ['bottom', 'left', 'right', 'top'].includes(location) ? location as DockPosition : null,
        autohide: panel.hiding === 'autohide' || panel.hiding === 'dodgewindows',
        size: Number.isFinite(panel.height) ? panel.height : null,
        rect: null,
        items: (panel.launchers ?? []).map(entry => { const id = launcherId(entry); return { name: lookup.nameOf(id) ?? id.replace(/\.desktop$/, ''), app: id, pinned: true } }),
        can: { set: ['autohide', 'position', 'size'], pin: panel.launchers !== null, unpin: panel.launchers !== null },
        ...(panel.launchers === null ? { note: 'This panel has no task manager, so there is nothing to pin to.' } : {}),
      }
    },

    async set(settings) {
      const unsupported = unsupportedOf(settings, { magnification: ONLY_MACOS, show_recents: ONLY_MACOS, alignment: ONLY_WINDOWS_11 })
      const request = {
        op: 'set' as const,
        ...(settings.position ? { location: settings.position } : {}),
        ...(settings.autohide !== undefined ? { hiding: settings.autohide ? 'autohide' : 'none' } : {}),
        ...(settings.size !== undefined ? { height: Math.round(Math.max(16, Math.min(200, settings.size))) } : {}),
      }
      if (Object.keys(request).length === 1) return { unsupported }
      try { await run(request) } catch (error) { return { unsupported, failed: (error as Error).message } }
      return { unsupported }
    },

    async pin(app, index) {
      const found = lookup.resolve(app)
      if (!found) return { ok: false, changed: false, reason: 'app_not_found', detail: `No application "${app}": give its desktop id (org.kde.dolphin.desktop) or its name.` }
      const panel = panelOf(await run({ op: 'read' }))
      if (!panel || panel.launchers === null) return { ok: false, changed: false, reason: 'unsupported', detail: 'No panel with a task manager to pin to.' }
      const ids = panel.launchers.map(launcherId)
      const from = ids.indexOf(found.id)
      const entries = panel.launchers.filter((_, at) => at !== from)
      const target = index === undefined ? (from >= 0 ? from : entries.length) : Math.max(0, Math.min(index, entries.length))
      if (from >= 0 && from === target) return { ok: true, changed: false, app: found.id, ...(found.name ? { name: found.name } : {}), index: target }
      const entry = from >= 0 ? panel.launchers[from] : `applications:${found.id}`
      const after = await setLaunchers([...entries.slice(0, target), entry, ...entries.slice(target)])
      if (!after?.map(launcherId).includes(found.id)) return { ok: false, changed: false, reason: 'failed', detail: 'Plasma did not keep the launcher.' }
      return { ok: true, changed: true, app: found.id, ...(found.name ? { name: found.name } : {}), index: target, ...(from >= 0 ? { from } : {}) }
    },

    async unpin(app) {
      const panel = panelOf(await run({ op: 'read' }))
      if (!panel || panel.launchers === null) return { ok: false, changed: false, reason: 'not_pinned', detail: 'No panel with a task manager.' }
      const ids = panel.launchers.map(launcherId)
      const want = app.toLowerCase()
      let at = ids.findIndex(id => id.toLowerCase() === want || id.toLowerCase() === `${want}.desktop`)
      if (at < 0) { const found = lookup.resolve(app); if (found) at = ids.indexOf(found.id) }
      if (at < 0) return { ok: false, changed: false, reason: 'not_pinned', detail: `${app} is not pinned to the panel.` }
      const after = await setLaunchers(panel.launchers.filter((_, index) => index !== at))
      if (after?.map(launcherId).includes(ids[at])) return { ok: false, changed: false, reason: 'failed', detail: 'Plasma kept the launcher.' }
      return { ok: true, changed: true, app: ids[at], removedAt: at }
    },
  }
}

/** XFCE: the first panel's autohide and size through xfconf-query. Launchers are separate plugins: no pinning. */
function xfceDock(context: DockContext): DockBackend {
  const { spawn, signal } = context
  const xfconf = (args: string[]) => spawn('xfconf-query', ['-c', 'xfce4-panel', ...args], 5_000, signal)
  const NO_PIN = 'XFCE launchers are separate panel plugins; add or remove them in the panel\'s preferences.'

  async function panel(): Promise<string> {
    const result = await xfconf(['-p', '/panels'])
    const ids = result.stdout.split('\n').slice(1).map(line => line.trim()).filter(line => /^\d+$/.test(line))
    return `/panels/panel-${ids[0] ?? '1'}`
  }

  async function value(path: string): Promise<number | null> {
    const result = await xfconf(['-p', path])
    const number = Number(result.stdout.trim())
    return result.code === 0 && Number.isFinite(number) ? number : null
  }

  return {
    async read() {
      const base = await panel()
      const behavior = await value(`${base}/autohide-behavior`)
      const size = await value(`${base}/size`)
      return {
        source: 'xfce_panel',
        position: null,
        autohide: (behavior ?? 0) !== 0,
        size,
        rect: null,
        items: [],
        can: { set: ['autohide', 'size'], pin: false, unpin: false },
        note: `The first panel (${base}). ${NO_PIN}`,
      }
    },

    async set(settings) {
      const unsupported = unsupportedOf(settings, {
        position: 'XFCE keeps a panel\'s position as a snap code: move it in the panel\'s preferences.',
        magnification: ONLY_MACOS, show_recents: ONLY_MACOS, alignment: ONLY_WINDOWS_11,
      })
      const base = await panel()
      const failures: string[] = []
      const write = async (key: string, number: number) => {
        const result = await xfconf(['-p', `${base}/${key}`, '-n', '-t', 'uint', '-s', String(number)])
        if (result.code !== 0) failures.push(`${key}: ${result.stderr.trim() || `xfconf-query exited ${result.code}`}`)
      }
      if (settings.autohide !== undefined) await write('autohide-behavior', settings.autohide ? 2 : 0)
      if (settings.size !== undefined) await write('size', Math.round(Math.max(16, Math.min(128, settings.size))))
      return { unsupported, ...(failures.length ? { failed: failures.join(' ') } : {}) }
    },

    pin: async () => ({ ok: false, changed: false, reason: 'unsupported', detail: NO_PIN }),
    unpin: async () => ({ ok: false, changed: false, reason: 'unsupported', detail: NO_PIN }),
  }
}
