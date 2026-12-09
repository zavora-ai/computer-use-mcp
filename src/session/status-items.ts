/**
 * 8.0 (docs/specs/v8/desktop-extras.md, X4): `status_items`, the icons apps put beside the clock.
 *
 * - macOS: each app's menu bar extras (`AXExtrasMenuBar`), through the native module: list them, press one and read
 *   the menu or panel it opened, press an item in it by its labels.
 * - Windows: the notification area's buttons through UI Automation (Windows PowerShell): list them, invoke one, and
 *   invoke an item of the menu it opened by its labels. Written, not yet run on Windows.
 * - Linux: StatusNotifierItems through the session bus (KDE Plasma; GNOME with the AppIndicator extension): list them,
 *   activate one, and click an item of its dbusmenu by its labels. Written, not yet run on Linux.
 */
import type { MenuExtra } from '../native.js'
import type { SpawnBounded } from './spawn.js'

export interface StatusItem { id: string; name: string | null; app: string | null; app_name?: string | null; value?: string | null; frame?: MenuExtra['frame'] }

/** macOS entries into status items: the id is the system's own (`com.apple.menuextra.clock`) or app/name. */
export function macStatusItems(extras: MenuExtra[]): Array<StatusItem & { pid: number; index: number; expect: string | null }> {
  return extras.map(extra => ({
    id: extra.id ?? `${extra.app}/${extra.name ?? extra.index}`,
    name: extra.name, app: extra.app, app_name: extra.app_name, value: extra.value, frame: extra.frame,
    pid: extra.pid, index: extra.index, expect: extra.id ?? extra.name,
  }))
}

/** The item an argument names: its id, else its name or its app's name (any case); several of the same name are ambiguous. */
export function findStatusItem<T extends StatusItem>(items: T[], wanted: string): { item?: T; ambiguous?: T[] } {
  const exact = items.find(item => item.id === wanted)
  if (exact) return { item: exact }
  const lower = wanted.toLowerCase()
  const named = items.filter(item => item.name?.toLowerCase() === lower || item.app_name?.toLowerCase() === lower || item.app?.toLowerCase() === lower)
  if (named.length === 1) return { item: named[0] }
  if (named.length > 1) return { ambiguous: named }
  const partial = items.filter(item => item.name?.toLowerCase().includes(lower))
  return partial.length === 1 ? { item: partial[0] } : partial.length > 1 ? { ambiguous: partial } : {}
}

// ── Windows ─────────────────────────────────────────────────────────────────────────────────────────────────────────

const quotePs = (value: string) => `'${value.replace(/'/g, "''")}'`

const WIN_PRELUDE = String.raw`Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
$A = [System.Windows.Automation.AutomationElement]; $S = [System.Windows.Automation.TreeScope]
function Tray-Buttons {
  $out = @()
  foreach ($class in @('Shell_TrayWnd', 'NotifyIconOverflowWindow', 'TopLevelWindowForOverflowXamlIsland')) {
    $win = $A::RootElement.FindFirst($S::Children, (New-Object System.Windows.Automation.PropertyCondition($A::ClassNameProperty, $class)))
    if (-not $win) { continue }
    $buttons = $win.FindAll($S::Descendants, (New-Object System.Windows.Automation.PropertyCondition($A::ControlTypeProperty, [System.Windows.Automation.ControlType]::Button)))
    foreach ($b in $buttons) {
      $c = $b.Current
      $parent = [System.Windows.Automation.TreeWalker]::ControlViewWalker.GetParent($b)
      $area = if ($parent) { $parent.Current.Name } else { '' }
      if ($c.ClassName -eq 'SystemTray.NormalButton' -or $c.AutomationId -eq 'NotifyItemIcon' -or $area -match 'Notification Area|Overflow') { $out += ,@($b, $c, $class) }
    }
  }
  return ,$out
}`

export function windowsListScript(): string {
  return `${WIN_PRELUDE}
$items = @(); $i = 0
foreach ($t in (Tray-Buttons)) { $c = $t[1]; $r = $c.BoundingRectangle
  $items += @{ index = $i; name = $c.Name; id = $c.AutomationId; hidden = ($t[2] -ne 'Shell_TrayWnd'); frame = @{ x = $r.X; y = $r.Y; width = $r.Width; height = $r.Height } }; $i++ }
@{ items = $items } | ConvertTo-Json -Compress -Depth 4`
}

/** Invoke tray button `index` (expected to be named `name`), then read or walk the menu it opened. */
export function windowsPressScript(index: number, name: string, path: string[]): string {
  return `${WIN_PRELUDE}
$all = Tray-Buttons
if ($all.Count -le ${index} -or $all[${index}][1].Name -ne ${quotePs(name)}) { @{ pressed = $false; reason = 'moved' } | ConvertTo-Json -Compress; exit }
$button = $all[${index}][0]
try { $button.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke() } catch { @{ pressed = $false; reason = 'press_failed'; error = $_.Exception.Message } | ConvertTo-Json -Compress; exit }
Start-Sleep -Milliseconds 500
$menuCond = New-Object System.Windows.Automation.PropertyCondition($A::ControlTypeProperty, [System.Windows.Automation.ControlType]::Menu)
$menu = $A::RootElement.FindFirst($S::Children, $menuCond)
if (-not $menu) { @{ pressed = $true; opened = 'nothing' } | ConvertTo-Json -Compress; exit }
$itemCond = New-Object System.Windows.Automation.PropertyCondition($A::ControlTypeProperty, [System.Windows.Automation.ControlType]::MenuItem)
$path = @(${path.map(quotePs).join(', ')})
$chosen = @()
foreach ($label in $path) {
  $items = $menu.FindAll($S::Descendants, $itemCond)
  $hit = $null; foreach ($m in $items) { if (($m.Current.Name -replace '&', '') -ieq $label) { $hit = $m; break } }
  if (-not $hit) { @{ pressed = $true; opened = 'menu'; chosen = $chosen; reason = 'item_not_found'; missing = $label; available = @($items | ForEach-Object { $_.Current.Name -replace '&', '' }) } | ConvertTo-Json -Compress -Depth 3; exit }
  try { $hit.GetCurrentPattern([System.Windows.Automation.ExpandCollapsePattern]::Pattern).Expand(); Start-Sleep -Milliseconds 300; $menu = $A::RootElement.FindFirst($S::Children, $menuCond) }
  catch { $hit.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke() }
  $chosen += $label
}
$names = @(); if ($path.Count -eq 0) { foreach ($m in $menu.FindAll($S::Descendants, $itemCond)) { $names += @{ title = ($m.Current.Name -replace '&', ''); enabled = $m.Current.IsEnabled } } }
@{ pressed = $true; opened = 'menu'; chosen = $chosen; items = $names } | ConvertTo-Json -Compress -Depth 4`
}

// ── Linux ───────────────────────────────────────────────────────────────────────────────────────────────────────────

/** `(<['org.kde.StatusNotifierItem-1-1/StatusNotifierItem', ':1.45/org/ayatana/NotificationItem/x']>,)` into bus and path. */
export function parseSniList(reply: string): Array<{ service: string; path: string }> {
  const out: Array<{ service: string; path: string }> = []
  for (const match of reply.matchAll(/'([^']+)'/g)) {
    const entry = match[1]
    const slash = entry.indexOf('/')
    out.push(slash > 0 ? { service: entry.slice(0, slash), path: entry.slice(slash) } : { service: entry, path: '/StatusNotifierItem' })
  }
  return out
}

/** One property from a gdbus GetAll reply: `'Title': <'Dropbox'>` or `'Menu': <objectpath '/MenuBar'>`. */
export function sniProperty(reply: string, name: string): string | null {
  const match = new RegExp(`'${name}': <(?:objectpath )?'([^']*)'>`).exec(reply)
  return match ? match[1] : null
}

/** A dbusmenu GetLayout reply's items (`(1, {'label': <'_Open'>, 'enabled': <false>}, [...])`), labels without mnemonics. */
export function parseDbusMenu(reply: string): Array<{ id: number; title: string; enabled: boolean }> {
  const out: Array<{ id: number; title: string; enabled: boolean }> = []
  for (const match of reply.matchAll(/\((\d+), \{([^{}]*)\}/g)) {
    const label = /'label': <'((?:[^'\\]|\\.)*)'>/.exec(match[2])?.[1]
    if (label === undefined || match[1] === '0') continue
    out.push({ id: Number(match[1]), title: label.replace(/_(?=\w)/g, ''), enabled: !/'enabled': <false>/.test(match[2]) })
  }
  return out
}

export interface LinuxStatusContext { spawn: SpawnBounded; signal?: AbortSignal }

const gdbus = (context: LinuxStatusContext, args: string[]) => context.spawn('gdbus', ['call', '--session', ...args], 5_000, context.signal)

export async function linuxStatusItems(context: LinuxStatusContext): Promise<Array<StatusItem & { service: string; path: string; menu: string | null }>> {
  const list = await gdbus(context, ['--dest', 'org.kde.StatusNotifierWatcher', '--object-path', '/StatusNotifierWatcher', '--method', 'org.freedesktop.DBus.Properties.Get', 'org.kde.StatusNotifierWatcher', 'RegisteredStatusNotifierItems'])
  if (list.code === -1 && /ENOENT/.test(list.stderr)) throw new Error('gdbus is not here (it comes with GLib).')
  if (list.code !== 0) throw new Error('unsupported: no status notifier host is running (KDE Plasma has one; GNOME needs the AppIndicator extension).')
  const out: Array<StatusItem & { service: string; path: string; menu: string | null }> = []
  for (const { service, path } of parseSniList(list.stdout)) {
    const props = await gdbus(context, ['--dest', service, '--object-path', path, '--method', 'org.freedesktop.DBus.Properties.GetAll', 'org.kde.StatusNotifierItem'])
    if (props.code !== 0) continue
    const id = sniProperty(props.stdout, 'Id') ?? service
    out.push({ id, name: sniProperty(props.stdout, 'Title') ?? id, app: id, service, path, menu: sniProperty(props.stdout, 'Menu') })
  }
  return out
}

export async function linuxStatusPress(context: LinuxStatusContext, item: { service: string; path: string; menu: string | null }, path: string[]): Promise<Record<string, unknown>> {
  if (!item.menu || item.menu === '/NO_DBUSMENU') {
    const done = await gdbus(context, ['--dest', item.service, '--object-path', item.path, '--method', 'org.kde.StatusNotifierItem.Activate', '0', '0'])
    return done.code === 0 ? { pressed: true, opened: 'nothing' } : { pressed: false, reason: 'press_failed', error: done.stderr.trim().slice(0, 200) }
  }
  const layout = await gdbus(context, ['--dest', item.service, '--object-path', item.menu, '--method', 'com.canonical.dbusmenu.GetLayout', '0', '-1', '[]'])
  if (layout.code !== 0) return { pressed: false, reason: 'press_failed', error: layout.stderr.trim().slice(0, 200) }
  const entries = parseDbusMenu(layout.stdout)
  if (!path.length) return { pressed: true, opened: 'menu', items: entries.map(({ title, enabled }) => ({ title, enabled })) }
  // dbusmenu is flat once read whole: the last label is the item to click.
  const label = path[path.length - 1].toLowerCase()
  const hit = entries.find(entry => entry.title.toLowerCase() === label)
  if (!hit) return { pressed: true, opened: 'menu', chosen: [], reason: 'item_not_found', missing: path[path.length - 1], available: entries.map(entry => entry.title) }
  if (!hit.enabled) return { pressed: true, opened: 'menu', chosen: [], reason: 'item_disabled', missing: hit.title }
  const clicked = await gdbus(context, ['--dest', item.service, '--object-path', item.menu, '--method', 'com.canonical.dbusmenu.Event', String(hit.id), "'clicked'", '<0>', '0'])
  return clicked.code === 0 ? { pressed: true, opened: 'menu', chosen: path } : { pressed: true, opened: 'menu', chosen: [], reason: 'press_failed', missing: hit.title, error: clicked.stderr.trim().slice(0, 200) }
}
