/**
 * 8.0 (docs/specs/v8/desktop-controls.md, S1): the `filesystem` modes that work with the desktop rather than with
 * bytes: `shortcut`, `trash`, `restore`, `empty_trash` and `find`. Each goes through the system's own route (Foundation
 * and Spotlight on macOS, the shell and Windows Search on Windows, gio, `.desktop` files and the desktop's index on
 * Linux) and says which one answered.
 */

import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { pathToFileURL } from 'node:url'
import { enforceFsRoots, fsBoundaryEnforced, fsRootsViolation, openWithinRoots } from './fs-jail.js'
import type { SpawnBounded } from './spawn.js'
import { applicationDirs, resolveDesktopId } from './dock.js'
import { plainPowerShellError, windowsPowerShellArgs } from './admin-handlers.js'
import { errJson, okJson, type ToolResult } from '../result.js'

export interface DesktopFilesContext {
  platform: NodeJS.Platform
  spawn: SpawnBounded
  signal?: AbortSignal
  env?: NodeJS.ProcessEnv
  home?: string
  clientRoots?: readonly string[]
  /** Windows: the PowerShell to run. */
  powershell?: string
}

const lit = (value: string) => `'${value.replace(/'/g, "''")}'`
const xml = (value: string) => value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
const homeOf = (ctx: DesktopFilesContext) => ctx.home ?? os.homedir()
const envOf = (ctx: DesktopFilesContext) => ctx.env ?? process.env

/** Foundation through JXA: an app's path, a Finder alias, the trash. No permission is needed for any of them. */
export const MAC_FILES_SCRIPT = String.raw`ObjC.import('Foundation')
ObjC.import('AppKit')
function run(argv) {
  const req = JSON.parse(argv[0])
  const nil = o => o === undefined || o === null || (typeof o.isNil === 'function' && o.isNil())
  const str = o => { const v = ObjC.unwrap(o); return typeof v === 'string' ? v : null }
  const why = e => nil(e) ? 'unknown error' : str(e.localizedDescription)
  if (req.op === 'app') {
    const ws = $.NSWorkspace.sharedWorkspace
    let url = null
    if (/^[\w-]+(\.[\w-]+)+$/.test(req.app)) { const u = ws.URLForApplicationWithBundleIdentifier(req.app); if (!nil(u)) url = u }
    if (!url) { const p = ws.fullPathForApplication(req.app); if (!nil(p)) url = $.NSURL.fileURLWithPath(p) }
    return JSON.stringify({ path: url ? str(url.path) : null })
  }
  if (req.op === 'alias') {
    const err = Ref()
    const data = $.NSURL.fileURLWithPath(req.target).bookmarkDataWithOptionsIncludingResourceValuesForKeysRelativeToURLError(1024, $(), $(), err)
    if (nil(data)) return JSON.stringify({ ok: false, error: why(err[0]) })
    const wrote = $.NSURL.writeBookmarkDataToURLOptionsError(data, $.NSURL.fileURLWithPath(req.at), 1024, err)
    return JSON.stringify(wrote ? { ok: true } : { ok: false, error: why(err[0]) })
  }
  if (req.op === 'trash') {
    // The resulting-URL out parameter crashes osascript (a segfault), so a bookmark follows the item into the Trash.
    const err = Ref()
    const url = $.NSURL.fileURLWithPath(req.path)
    const mark = url.bookmarkDataWithOptionsIncludingResourceValuesForKeysRelativeToURLError(0, $(), $(), err)
    const done = $.NSFileManager.defaultManager.trashItemAtURLResultingItemURLError(url, $(), err)
    if (!done) return JSON.stringify({ ok: false, error: why(err[0]) })
    let trashed = null
    if (!nil(mark)) { const now = $.NSURL.URLByResolvingBookmarkDataOptionsRelativeToURLBookmarkDataIsStaleError(mark, 0, $(), Ref(), Ref()); if (!nil(now)) trashed = str(now.path) }
    return JSON.stringify({ ok: true, trashed })
  }
  if (req.op === 'move') {
    const err = Ref()
    const done = $.NSFileManager.defaultManager.moveItemAtURLToURLError($.NSURL.fileURLWithPath(req.from), $.NSURL.fileURLWithPath(req.to), err)
    return JSON.stringify(done ? { ok: true } : { ok: false, error: why(err[0]) })
  }
  return JSON.stringify({ ok: false, error: 'unknown op' })
}`

const MAC_EMPTY_TRASH = `tell application "Finder"
  set n to count items of trash
  if n > 0 then
    set w to warns before emptying of trash
    try
      set warns before emptying of trash to false
      empty trash
    on error m number e
      set warns before emptying of trash to w
      error m number e
    end try
    set warns before emptying of trash to w
  end if
  return n
end tell`

/** Items this server moved to the macOS Trash, by where they were: the system keeps no public record of it. */
const trashedHere = new Map<string, string>()

async function macJxa<T>(ctx: DesktopFilesContext, request: Record<string, unknown>): Promise<T> {
  const result = await ctx.spawn('osascript', ['-l', 'JavaScript', '-e', MAC_FILES_SCRIPT, JSON.stringify(request)], 15_000, ctx.signal)
  if (result.code !== 0) throw new Error((result.stderr || result.stdout).trim().slice(0, 300) || `osascript exited ${result.code}`)
  return JSON.parse(result.stdout.trim()) as T
}

async function powershell(ctx: DesktopFilesContext, script: string, timeoutMs = 20_000): Promise<string> {
  const result = await ctx.spawn(ctx.powershell ?? 'powershell.exe', windowsPowerShellArgs(script), timeoutMs, ctx.signal)
  if (result.code !== 0) throw new Error(plainPowerShellError(result.stderr) || `PowerShell exited ${result.code}`)
  return result.stdout.trim()
}

const automationDenied = (text: string) => /-1743|-1744|not authori[sz]ed|not allowed to send/i.test(text)

/** The person's Desktop folder (Windows may have moved it into OneDrive; Linux names it per language). */
export async function desktopDir(ctx: DesktopFilesContext): Promise<string> {
  const home = homeOf(ctx)
  if (ctx.platform === 'win32') {
    try { const dir = await powershell(ctx, `[Environment]::GetFolderPath('Desktop')`); if (dir) return dir } catch { /* the default below */ }
    return path.join(home, 'Desktop')
  }
  if (ctx.platform === 'linux') {
    const result = await ctx.spawn('xdg-user-dir', ['DESKTOP'], 5_000, ctx.signal)
    const dir = result.code === 0 ? result.stdout.trim() : ''
    return dir && dir !== home ? dir : path.join(home, 'Desktop')
  }
  return path.join(home, 'Desktop')
}

// ── shortcut ─────────────────────────────────────────────────────────────────────────────────────────────────────

export interface ShortcutRequest { target: string; destination?: string; overwrite?: boolean }

/** A `.desktop` entry that opens a URL or a file. */
export function linkDesktopEntry(name: string, url: string, folder: boolean): string {
  return `[Desktop Entry]\nType=Link\nName=${name.replace(/\n/g, ' ')}\nURL=${url}\nIcon=${url.startsWith('file:') ? (folder ? 'folder' : 'text-x-generic') : 'text-html'}\n`
}

export function weblocFile(url: string): string {
  return `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0">\n<dict>\n\t<key>URL</key>\n\t<string>${xml(url)}</string>\n</dict>\n</plist>\n`
}

export function internetShortcut(url: string): string {
  return `[InternetShortcut]\r\nURL=${url.replace(/[\r\n]/g, '')}\r\n`
}

/** The name a shortcut gets from what it opens: a URL's host, a file's name, an app's name. */
export function shortcutName(target: string, isUrl: boolean): string {
  if (isUrl) {
    try { return new URL(target).hostname.replace(/^www\./, '') || 'Link' } catch { return 'Link' }
  }
  return path.basename(target.replace(/[\\/]+$/, '')).replace(/\.(app|desktop|lnk)$/i, '') || 'Shortcut'
}

function writeWithinRoots(at: string, content: string, overwrite: boolean, ctx: DesktopFilesContext, mode = 0o644): Record<string, unknown> | undefined {
  const flags = fs.constants.O_WRONLY | fs.constants.O_CREAT | (overwrite ? fs.constants.O_TRUNC : fs.constants.O_EXCL)
  const opened = openWithinRoots(at, flags, ctx.clientRoots, mode)
  if (opened.violation) return opened.violation as unknown as Record<string, unknown>
  try { fs.writeFileSync(opened.fd, content, 'utf8') } finally { try { fs.closeSync(opened.fd) } catch { /* closed */ } }
  return undefined
}

export async function makeShortcut(request: ShortcutRequest, ctx: DesktopFilesContext): Promise<ToolResult> {
  const tool = 'filesystem'
  const raw = request.target.trim()
  const isUrl = /^https?:\/\/\S+$/i.test(raw)
  let target = raw
  let kind: 'url' | 'file' | 'folder' | 'app' = 'url'
  let windowsAppId: string | undefined
  let linuxEntry: string | undefined
  let name = shortcutName(raw, isUrl)

  if (!isUrl) {
    const absolute = path.isAbsolute(raw) ? raw : path.join(homeOf(ctx), 'Desktop', raw)
    if (fs.existsSync(absolute)) {
      const decision = enforceFsRoots(absolute, ctx.clientRoots)
      if (decision.violation) return errJson({ ...decision.violation })
      target = decision.path
      kind = /\.app\/?$/i.test(target) ? 'app' : fs.statSync(target).isDirectory() ? 'folder' : 'file'
    } else if (ctx.platform === 'darwin') {
      const found = await macJxa<{ path: string | null }>(ctx, { op: 'app', app: raw }).catch(() => ({ path: null }))
      if (!found.path) return errJson({ error: 'not_found', tool, path: raw, message: `${raw} is neither a file nor an app this Mac knows.` })
      target = found.path; kind = 'app'; name = shortcutName(found.path, false)
    } else if (ctx.platform === 'win32') {
      const json = await powershell(ctx, `$all = @(Get-StartApps); $hit = @($all | Where-Object { $_.Name -eq ${lit(raw)} }); if (-not $hit) { $hit = @($all | Where-Object { $_.Name -like ${lit(`*${raw.replace(/[[\]*?]/g, '')}*`)} }) }; if ($hit) { $hit[0] | Select-Object Name, AppID | ConvertTo-Json -Compress } else { 'null' }`).catch(() => 'null')
      const app = JSON.parse(json || 'null') as { Name: string; AppID: string } | null
      if (!app) return errJson({ error: 'not_found', tool, path: raw, message: `${raw} is neither a file nor an app in the Start menu.` })
      windowsAppId = app.AppID; target = app.Name; kind = 'app'; name = app.Name
    } else {
      const found = resolveDesktopId(raw, applicationDirs(envOf(ctx), homeOf(ctx)), {
        list: dir => { try { return fs.readdirSync(dir) } catch { return [] } },
        read: file => { try { return fs.readFileSync(file, 'utf8') } catch { return undefined } },
        exists: file => fs.existsSync(file),
      })
      const source = found && applicationDirs(envOf(ctx), homeOf(ctx)).map(dir => path.join(dir, found.id)).find(file => fs.existsSync(file))
      if (!found || !source) return errJson({ error: 'not_found', tool, path: raw, message: `${raw} is neither a file nor an installed app (.desktop).` })
      linuxEntry = fs.readFileSync(source, 'utf8'); target = found.id; kind = 'app'; name = found.name ?? found.id.replace(/\.desktop$/, '')
    }
  }

  const extension = ctx.platform === 'win32' ? (isUrl ? '.url' : '.lnk') : ctx.platform === 'linux' ? '.desktop' : isUrl ? '.webloc' : ''
  const safeName = name.replace(/[\\/:*?"<>|]/g, '-')
  let at: string
  if (request.destination) {
    const destination = path.isAbsolute(request.destination) ? request.destination : path.join(homeOf(ctx), 'Desktop', request.destination)
    at = fs.existsSync(destination) && fs.statSync(destination).isDirectory() ? path.join(destination, safeName + extension)
      : extension && !destination.toLowerCase().endsWith(extension) ? destination + extension : destination
  } else {
    at = path.join(await desktopDir(ctx), safeName + extension)
  }
  const placed = enforceFsRoots(at, ctx.clientRoots)
  if (placed.violation) return errJson({ ...placed.violation })
  at = placed.path
  if (fs.existsSync(at) && !request.overwrite) {
    return errJson({ error: 'already_exists', tool, path: at, message: `${at} already exists; pass overwrite: true to replace it.` })
  }
  fs.mkdirSync(path.dirname(at), { recursive: true })
  let via: string
  try {
    if (ctx.platform === 'darwin') {
      if (isUrl) { const refused = writeWithinRoots(at, weblocFile(target), true, ctx); if (refused) return errJson(refused); via = 'webloc' } else {
        if (request.overwrite && fs.existsSync(at)) fs.rmSync(at, { force: true })
        const made = await macJxa<{ ok: boolean; error?: string }>(ctx, { op: 'alias', target, at })
        if (!made.ok) return errJson({ error: 'shortcut_failed', tool, path: at, message: `The alias could not be made: ${made.error}` })
        via = 'finder_alias'
      }
    } else if (ctx.platform === 'win32') {
      if (isUrl) { const refused = writeWithinRoots(at, internetShortcut(target), true, ctx); if (refused) return errJson(refused); via = 'url_file' } else {
        await powershell(ctx, `$s = (New-Object -ComObject WScript.Shell).CreateShortcut(${lit(at)})\n${windowsAppId
          ? `$s.TargetPath = "$env:WINDIR\\explorer.exe"; $s.Arguments = ${lit(`shell:AppsFolder\\${windowsAppId}`)}`
          : `$s.TargetPath = ${lit(target)}`}\n$s.Save()\n'done'`)
        via = windowsAppId ? 'lnk_apps_folder' : 'lnk'
      }
    } else {
      const entry = linuxEntry ?? linkDesktopEntry(name, isUrl ? target : pathToFileURL(target).href, kind === 'folder')
      const refused = writeWithinRoots(at, entry, true, ctx, 0o755)
      if (refused) return errJson(refused)
      fs.chmodSync(at, 0o755)
      // GNOME's desktop icons run only a launcher marked trusted; elsewhere this does nothing.
      await ctx.spawn('gio', ['set', at, 'metadata::trusted', 'true'], 5_000, ctx.signal).catch(() => undefined)
      via = linuxEntry ? 'desktop_entry_copy' : 'desktop_link'
    }
  } catch (error) {
    return errJson({ error: 'shortcut_failed', tool, path: at, message: error instanceof Error ? error.message : String(error) })
  }
  if (!fs.existsSync(at)) return errJson({ error: 'shortcut_failed', tool, path: at, message: 'The system reported success, but no shortcut is there.' })
  return okJson({ shortcut: at, opens: target, kind, via })
}

// ── trash and restore ────────────────────────────────────────────────────────────────────────────────────────────

const linuxTrashDir = (ctx: DesktopFilesContext) => path.join(envOf(ctx).XDG_DATA_HOME || path.join(homeOf(ctx), '.local/share'), 'Trash')

/** The home trash's entry for `original`, the most recently deleted one (freedesktop trash spec: `info/*.trashinfo`). */
export function linuxTrashEntry(trash: string, original: string): { file: string; info: string } | undefined {
  let best: { file: string; info: string; at: string } | undefined
  let names: string[]
  try { names = fs.readdirSync(path.join(trash, 'info')) } catch { return undefined }
  for (const name of names) {
    if (!name.endsWith('.trashinfo')) continue
    const info = path.join(trash, 'info', name)
    let text: string
    try { text = fs.readFileSync(info, 'utf8') } catch { continue }
    const where = /^Path=(.+)$/m.exec(text)?.[1]
    let decoded: string | undefined
    try { decoded = where ? decodeURIComponent(where.trim()) : undefined } catch { decoded = where }
    if (decoded !== original) continue
    const at = /^DeletionDate=(.+)$/m.exec(text)?.[1] ?? ''
    if (!best || at > best.at) best = { file: path.join(trash, 'files', name.slice(0, -'.trashinfo'.length)), info, at }
  }
  return best && { file: best.file, info: best.info }
}

export async function trashItem(target: string, ctx: DesktopFilesContext): Promise<ToolResult> {
  const tool = 'filesystem'
  if (!fs.existsSync(target)) return errJson({ error: 'not_found', tool, path: target, message: `Nothing at ${target}.` })
  try {
    if (ctx.platform === 'darwin') {
      const done = await macJxa<{ ok: boolean; trashed?: string | null; error?: string }>(ctx, { op: 'trash', path: target })
      if (!done.ok) return errJson({ error: 'trash_failed', tool, path: target, message: done.error ?? 'The Trash refused it.' })
      if (done.trashed) trashedHere.set(target, done.trashed)
      return okJson({ trashed: target, now_at: done.trashed ?? null, restore: 'filesystem {mode: "restore", path} puts it back.' })
    }
    if (ctx.platform === 'win32') {
      await powershell(ctx, `Add-Type -AssemblyName Microsoft.VisualBasic\n$p = ${lit(target)}\nif (Test-Path -LiteralPath $p -PathType Container) { [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteDirectory($p, 'OnlyErrorDialogs', 'SendToRecycleBin') } else { [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteFile($p, 'OnlyErrorDialogs', 'SendToRecycleBin') }\n'done'`)
      return okJson({ trashed: target, now_at: 'Recycle Bin', restore: 'filesystem {mode: "restore", path} puts it back.' })
    }
    const result = await ctx.spawn('gio', ['trash', '--', target], 15_000, ctx.signal)
    if (result.code !== 0) return errJson({ error: 'trash_failed', tool, path: target, message: (result.stderr || result.stdout).trim().slice(0, 300) || `gio exited ${result.code}` })
    const entry = linuxTrashEntry(linuxTrashDir(ctx), target)
    return okJson({ trashed: target, now_at: entry?.file ?? null, restore: 'filesystem {mode: "restore", path} puts it back.' })
  } catch (error) {
    return errJson({ error: 'trash_failed', tool, path: target, message: error instanceof Error ? error.message : String(error) })
  }
}

export async function restoreItem(original: string, overwrite: boolean, ctx: DesktopFilesContext): Promise<ToolResult> {
  const tool = 'filesystem'
  if (fs.existsSync(original) && !overwrite) return errJson({ error: 'already_exists', tool, path: original, message: `Something is already at ${original}; move it first.` })
  try {
    if (ctx.platform === 'darwin') {
      const trashed = trashedHere.get(original)
      if (!trashed) {
        return errJson({ error: 'not_in_trash', tool, path: original, message: 'This server did not trash that item, and macOS keeps no public record of where Trash items came from. Finder\'s Put Back does it: hand_off to the person.' })
      }
      const moved = await macJxa<{ ok: boolean; error?: string }>(ctx, { op: 'move', from: trashed, to: original })
      if (!moved.ok) return errJson({ error: 'restore_failed', tool, path: original, message: moved.error ?? 'The move back failed.' })
      trashedHere.delete(original)
      return okJson({ restored: original, from: trashed })
    }
    if (ctx.platform === 'win32') {
      const outcome = await powershell(ctx, `$p = ${lit(original)}\n$leaf = Split-Path -Leaf $p; $parent = Split-Path -Parent $p\n$bin = (New-Object -ComObject Shell.Application).Namespace(10)\n$best = $null; $bestAt = $null\nforeach ($item in $bin.Items()) {\n  if ($item.ExtendedProperty('System.Recycle.DeletedFrom') -ne $parent) { continue }\n  if ($item.Name -ne $leaf -and ($item.Name + [IO.Path]::GetExtension($item.Path)) -ne $leaf) { continue }\n  $at = $item.ExtendedProperty('System.Recycle.DateDeleted')\n  if ($best -eq $null -or $at -gt $bestAt) { $best = $item; $bestAt = $at }\n}\nif ($best -eq $null) { 'not_found' } else { Move-Item -LiteralPath $best.Path -Destination $p -Force; 'done' }`)
      if (outcome.endsWith('not_found')) return errJson({ error: 'not_in_trash', tool, path: original, message: `Nothing in the Recycle Bin came from ${original}.` })
      return okJson({ restored: original, from: 'Recycle Bin' })
    }
    const entry = linuxTrashEntry(linuxTrashDir(ctx), original)
    if (!entry || !fs.existsSync(entry.file)) return errJson({ error: 'not_in_trash', tool, path: original, message: `Nothing in the home trash came from ${original}.` })
    fs.mkdirSync(path.dirname(original), { recursive: true })
    fs.renameSync(entry.file, original)
    fs.rmSync(entry.info, { force: true })
    return okJson({ restored: original, from: entry.file })
  } catch (error) {
    return errJson({ error: 'restore_failed', tool, path: original, message: error instanceof Error ? error.message : String(error) })
  }
}

// ── empty_trash ──────────────────────────────────────────────────────────────────────────────────────────────────

/** How many items the trash holds (null when the system would not say). */
export async function trashCount(ctx: DesktopFilesContext): Promise<number | null> {
  try {
    if (ctx.platform === 'darwin') {
      const result = await ctx.spawn('osascript', ['-e', 'tell application "Finder" to count items of trash'], 15_000, ctx.signal)
      return result.code === 0 && /^\d+$/.test(result.stdout.trim()) ? Number(result.stdout.trim()) : null
    }
    if (ctx.platform === 'win32') {
      const out = await powershell(ctx, '(New-Object -ComObject Shell.Application).Namespace(10).Items().Count')
      return /^\d+$/.test(out) ? Number(out) : null
    }
    return fs.readdirSync(path.join(linuxTrashDir(ctx), 'files')).length
  } catch { return null }
}

export async function emptyTrash(ctx: DesktopFilesContext): Promise<ToolResult> {
  const tool = 'filesystem'
  try {
    if (ctx.platform === 'darwin') {
      const result = await ctx.spawn('osascript', ['-e', MAC_EMPTY_TRASH], 120_000, ctx.signal)
      const text = (result.stderr || result.stdout).trim()
      if (result.code !== 0) {
        return errJson({ error: automationDenied(text) ? 'automation_denied' : 'trash_failed', tool,
          message: automationDenied(text) ? 'Emptying the Trash goes through Finder, and this app may not control Finder: allow it in System Settings > Privacy & Security > Automation.' : text.slice(0, 300) })
      }
      return okJson({ emptied: true, items: Number(result.stdout.trim()) || 0, via: 'finder' })
    }
    if (ctx.platform === 'win32') {
      const before = await trashCount(ctx)
      if (before !== 0) await powershell(ctx, `Clear-RecycleBin -Force -ErrorAction Stop\n'done'`, 120_000)
      return okJson({ emptied: true, items: before, via: 'clear_recyclebin' })
    }
    const before = await trashCount(ctx)
    const result = await ctx.spawn('gio', ['trash', '--empty'], 120_000, ctx.signal)
    if (result.code !== 0) return errJson({ error: 'trash_failed', tool, message: (result.stderr || result.stdout).trim().slice(0, 300) || `gio exited ${result.code}` })
    return okJson({ emptied: true, items: before, via: 'gio' })
  } catch (error) {
    return errJson({ error: 'trash_failed', tool, message: error instanceof Error ? error.message : String(error) })
  }
}

// ── find ─────────────────────────────────────────────────────────────────────────────────────────────────────────

export interface FindRequest { pattern: string; scope?: string; limit?: number }

/** File paths from an index's output: absolute paths, or `file://` URIs (tracker, localsearch). */
export function pathsFromIndexOutput(text: string): string[] {
  const paths: string[] = []
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim()
    const uri = /file:\/\/\S+/.exec(trimmed)?.[0]
    if (uri) { try { paths.push(decodeURIComponent(new URL(uri).pathname)) } catch { /* not a URI */ } continue }
    if (trimmed.startsWith('/') || /^[A-Za-z]:\\/.test(trimmed)) paths.push(trimmed)
  }
  return [...new Set(paths)]
}

/** Names containing `pattern` under `scope`, walked when no index answers: names only, `budgetMs` at most. */
export async function walkForNames(scope: string, pattern: string, limit: number, budgetMs: number, signal?: AbortSignal): Promise<{ paths: string[]; complete: boolean; scanned: number }> {
  const needle = pattern.toLowerCase()
  const deadline = Date.now() + budgetMs
  const queue = [scope]
  const paths: string[] = []
  let scanned = 0
  while (queue.length) {
    if (signal?.aborted || Date.now() > deadline || paths.length >= limit) return { paths, complete: false, scanned }
    const dir = queue.shift()!
    let entries: fs.Dirent[]
    try { entries = await fs.promises.readdir(dir, { withFileTypes: true }) } catch { continue }
    for (const entry of entries) {
      scanned += 1
      if (entry.name.startsWith('.')) continue
      const full = path.join(dir, entry.name)
      if (entry.name.toLowerCase().includes(needle)) { paths.push(full); if (paths.length >= limit) return { paths, complete: false, scanned } }
      if (entry.isDirectory() && !/^(node_modules|Library|AppData|\$Recycle\.Bin)$/.test(entry.name) && !/\.(app|bundle|framework)$/.test(entry.name)) queue.push(full)
    }
  }
  return { paths, complete: true, scanned }
}

export async function findIndexed(request: FindRequest, ctx: DesktopFilesContext): Promise<ToolResult> {
  const tool = 'filesystem'
  const pattern = request.pattern.trim()
  if (!pattern || pattern === '*') return errJson({ error: 'invalid_arguments', tool, message: 'find: give pattern, the words or name to look for.' })
  const limit = Math.max(1, Math.min(500, request.limit ?? 50))
  const scope = request.scope ?? homeOf(ctx)
  const scopeDecision = enforceFsRoots(scope, ctx.clientRoots)
  if (scopeDecision.violation) return errJson({ ...scopeDecision.violation })
  const inScope = (p: string) => (p === scope || p.startsWith(scope.endsWith(path.sep) ? scope : scope + path.sep))
    && (!fsBoundaryEnforced(ctx.clientRoots) || fsRootsViolation(p, ctx.clientRoots) === null)

  let index: string | undefined
  let found: string[] = []
  let why: string | undefined
  try {
    if (ctx.platform === 'darwin') {
      const result = await ctx.spawn('mdfind', ['-onlyin', scope, pattern], 30_000, ctx.signal)
      if (result.code === 0) found = pathsFromIndexOutput(result.stdout)
      if (found.length) index = 'spotlight'
      else {
        const status = await ctx.spawn('mdutil', ['-s', scope], 10_000, ctx.signal)
        if (/disabled|unknown indexing state|error/i.test(status.stdout + status.stderr)) why = 'Spotlight indexing is off for this volume (mdutil -s).'
        else index = 'spotlight'
      }
    } else if (ctx.platform === 'win32') {
      const sql = (value: string) => value.replace(/'/g, "''")
      const like = pattern.replace(/[[%_]/g, match => `[${match}]`)
      const out = await powershell(ctx, `$c = New-Object -ComObject ADODB.Connection\n$c.Open("Provider=Search.CollatorDSO;Extended Properties='Application=Windows';")\n$rs = New-Object -ComObject ADODB.Recordset\n$rs.Open(${lit(`SELECT TOP ${limit * 2} System.ItemPathDisplay FROM SYSTEMINDEX WHERE SCOPE='file:${sql(scope)}' AND (System.FileName LIKE '%${sql(like)}%' OR FREETEXT('${sql(pattern)}'))`)}, $c)\n$out = @()\nwhile (-not $rs.EOF) { $out += [string]$rs.Fields.Item('System.ItemPathDisplay').Value; $rs.MoveNext() }\n$rs.Close(); $c.Close()\n$out -join [char]10`, 30_000)
      found = pathsFromIndexOutput(out); index = 'windows_search'
    } else {
      const tries: Array<[string, string, string[]]> = [
        ['localsearch', 'localsearch', ['search', '-l', String(limit * 2), pattern]],
        ['tracker', 'tracker3', ['search', '-l', String(limit * 2), pattern]],
        ['baloo', 'baloosearch6', ['-l', String(limit * 2), pattern]],
        ['baloo', 'baloosearch', ['-l', String(limit * 2), pattern]],
        ['locate', 'plocate', ['-i', '-l', String(limit * 8), pattern]],
        ['locate', 'locate', ['-i', '-l', String(limit * 8), pattern]],
      ]
      for (const [name, command, args] of tries) {
        const result = await ctx.spawn(command, args, 30_000, ctx.signal)
        if (result.code === -1 && /ENOENT/.test(result.stderr)) continue
        if (result.code !== 0) continue
        found = pathsFromIndexOutput(result.stdout); index = name
        break
      }
      if (!index) why = 'No desktop index (localsearch, tracker3, baloosearch, plocate or locate) answered.'
    }
  } catch (error) {
    why = `The index did not answer: ${error instanceof Error ? error.message : String(error)}`
    index = undefined
  }

  if (index) {
    const results = found.filter(inScope).slice(0, limit)
    return okJson({ index, pattern, scope, results, count: results.length, ...(found.length > results.length && results.length === limit ? { more: true } : {}) })
  }
  const walked = await walkForNames(scope, pattern, limit, 8_000, ctx.signal)
  const results = walked.paths.filter(inScope).slice(0, limit)
  return okJson({ index: 'none', why, pattern, scope, results, count: results.length, walked: { complete: walked.complete, scanned: walked.scanned },
    note: 'Names only, from a walk of scope (no index answered). Narrow path for a complete search.' })
}
