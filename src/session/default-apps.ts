/**
 * 8.0 (docs/specs/v8/desktop-extras.md, X1): which app opens a file type or a link, and changing it.
 *
 * - macOS: NSWorkspace through the native module (`URLForApplicationToOpenContentType`, `setDefaultApplicationAtURL`,
 *   macOS 12+). The system asks the person before it changes the web browser, and the change waits for the answer.
 * - Windows: read through `AssocQueryString`. Windows lets only the person choose a default app (the choice is kept
 *   with a hash only Windows can make), so a change is refused with where the person makes it.
 * - Linux: `xdg-mime` for types and schemes and `xdg-settings` for the web browser; the apps that can open a type come
 *   from the desktop's `mimeinfo.cache`.
 */
import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { posix } from 'node:path'
import type { NativeModule } from '../native.js'
import type { SpawnBounded } from './spawn.js'
import { windowsPowerShellArgs } from './admin-handlers.js'

export type AppTypeKind = 'ext' | 'uti' | 'mime' | 'scheme'
export interface AppType { kind: AppTypeKind; value: string; browser?: boolean }
export interface DefaultApp { id: string | null; name: string | null; path?: string | null }
export interface DefaultAppRead { type: string; app: DefaultApp | null; candidates: Array<{ id: string | null; name: string | null }> }

/** `pdf`, `.pdf`, `com.adobe.pdf`, `application/pdf`, `mailto:`, `https://`, `browser` or `email` into what to look up. */
export function parseAppType(input: string): AppType | null {
  const text = input.trim()
  const lower = text.toLowerCase()
  if (lower === 'browser' || lower === 'web' || lower === 'web_browser') return { kind: 'scheme', value: 'https', browser: true }
  if (lower === 'email' || lower === 'mail') return { kind: 'scheme', value: 'mailto' }
  const scheme = /^([a-z][a-z0-9+.-]{0,31}):(?:\/\/)?$/i.exec(text)
  if (scheme) return { kind: 'scheme', value: scheme[1].toLowerCase(), ...(['http', 'https'].includes(scheme[1].toLowerCase()) ? { browser: true } : {}) }
  if (/^[a-z0-9.+-]+\/[a-z0-9.+-]+$/i.test(text)) return { kind: 'mime', value: lower }
  if (/^\.?[a-z0-9_-]{1,15}$/i.test(text)) return { kind: 'ext', value: lower.replace(/^\./, '') }
  if (/^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i.test(text)) return { kind: 'uti', value: text }
  return null
}

export interface DefaultAppsContext {
  platform: NodeJS.Platform
  spawn: SpawnBounded
  signal?: AbortSignal
  env?: NodeJS.ProcessEnv
  native?: Partial<Pick<NativeModule, 'defaultApp' | 'setDefaultAppAsync'>>
  readText?: (path: string) => string | null
}

export interface DefaultAppsBackend {
  read(type: AppType): Promise<DefaultAppRead>
  /** Make `app` (a bundle id, an app name among the candidates, or a .desktop id) the default. */
  set?(type: AppType, app: string): Promise<{ ok: boolean; error?: string; via?: string }>
  /** Why this system cannot change it, when `set` is absent. */
  setUnsupported?: string
}

const readTextDefault = (path: string) => { try { return readFileSync(path, 'utf8') } catch { return null } }

/** The app a value names among the candidates (id, then name), else the value itself as an id. */
export function resolveApp(read: DefaultAppRead, app: string): string {
  const lower = app.toLowerCase()
  const match = read.candidates.find(candidate => candidate.id?.toLowerCase() === lower)
    ?? read.candidates.find(candidate => candidate.name?.toLowerCase() === lower)
  return match?.id ?? app
}

export function defaultAppsBackend(context: DefaultAppsContext): DefaultAppsBackend {
  if (context.platform === 'darwin') return macosDefaultApps(context)
  if (context.platform === 'win32') return windowsDefaultApps(context)
  return linuxDefaultApps(context)
}

function macosDefaultApps(context: DefaultAppsContext): DefaultAppsBackend {
  const native = context.native
  return {
    async read(type) {
      const raw = native?.defaultApp?.(type.kind, type.value) as (DefaultAppRead & { error?: string }) | null | undefined
      if (!raw) throw new Error('This build has no default-app route.')
      if (raw.error === 'unknown_type' || (!raw.app && /^dyn\./.test(raw.type ?? ''))) throw new Error(`unknown_type: ${type.value} is not a type this Mac knows.`)
      if (raw.error) throw new Error(raw.error)
      return raw
    },
    async set(type, app) {
      if (!native?.setDefaultAppAsync) return { ok: false, error: 'This build has no default-app route.' }
      // The web browser: the system asks the person, and the answer can take a while.
      const done = await native.setDefaultAppAsync(type.kind, type.browser ? 'http' : type.value, app, type.browser ? 120_000 : 15_000) as { ok: boolean; error?: string } | null
      if (!done) return { ok: false, error: 'This build has no default-app route.' }
      if (done.ok && type.browser && type.value === 'https') {
        const https = await native.setDefaultAppAsync('scheme', 'https', app, 15_000) as { ok: boolean; error?: string } | null
        if (https && !https.ok) return { ok: false, error: https.error, via: 'nsworkspace' }
      }
      return { ...done, via: 'nsworkspace' }
    },
  }
}

/** Windows: the app's friendly name and program for an extension or a protocol (AssocQueryString). */
export function windowsAssocScript(type: AppType): string {
  const key = type.kind === 'scheme' ? type.value : `.${type.value}`
  const flags = type.kind === 'scheme' ? '0x1000' : '0'
  return String.raw`Add-Type -TypeDefinition @'
using System; using System.Runtime.InteropServices; using System.Text;
public static class CuAssoc {
  [DllImport("shlwapi.dll", CharSet = CharSet.Unicode)] static extern int AssocQueryStringW(int flags, int str, string assoc, string extra, StringBuilder output, ref int size);
  public static string Get(string assoc, int flags, int str) { int size = 1024; var b = new StringBuilder(size); return AssocQueryStringW(flags, str, assoc, null, b, ref size) == 0 ? b.ToString() : null; }
}
'@
$out = @{ type = '${key}' }
$out.name = [CuAssoc]::Get('${key}', ${flags}, 4)
$out.path = [CuAssoc]::Get('${key}', ${flags}, 2)
$out.progid = [CuAssoc]::Get('${key}', ${flags}, 20)
$out | ConvertTo-Json -Compress`
}

function windowsDefaultApps(context: DefaultAppsContext): DefaultAppsBackend {
  return {
    async read(type) {
      if (type.kind !== 'ext' && type.kind !== 'scheme') throw new Error('unknown_type: on Windows name a file extension (pdf) or a link scheme (mailto:).')
      const result = await context.spawn('powershell.exe', windowsPowerShellArgs(windowsAssocScript(type)), 20_000, context.signal)
      if (result.code !== 0) throw new Error(result.stderr.trim().slice(0, 300) || `PowerShell exited ${result.code}`)
      const raw = JSON.parse(result.stdout.trim() || '{}') as { type?: string; name?: string | null; path?: string | null; progid?: string | null }
      const app = raw.name || raw.path ? { id: raw.progid ?? null, name: raw.name ?? null, path: raw.path ?? null } : null
      return { type: raw.type ?? type.value, app, candidates: [] }
    },
    setUnsupported: 'Windows lets only the person choose a default app: Settings › Apps › Default apps (hand_off can ask them, or open_application with path "ms-settings:defaultapps" opens the page).',
  }
}

/** The MIME type of an extension, from shared-mime-info's globs2, then /etc/mime.types. */
export function mimeForExtension(ext: string, readText: (path: string) => string | null): string | null {
  const globs = readText('/usr/share/mime/globs2')
  if (globs) {
    let best: { weight: number; mime: string } | null = null
    for (const line of globs.split('\n')) {
      const [weight, mime, glob] = line.split(':')
      if (!mime || glob?.toLowerCase() !== `*.${ext}`) continue
      if (!best || Number(weight) > best.weight) best = { weight: Number(weight), mime }
    }
    if (best) return best.mime
  }
  const types = readText('/etc/mime.types')
  if (types) {
    for (const line of types.split('\n')) {
      if (line.startsWith('#')) continue
      const [mime, ...exts] = line.trim().split(/\s+/)
      if (mime && exts.includes(ext)) return mime
    }
  }
  return null
}

/** The .desktop ids that can open a MIME type, from the desktop's mimeinfo.cache files. */
export function candidatesFromCache(mime: string, caches: Array<string | null>): string[] {
  const out: string[] = []
  for (const cache of caches) {
    if (!cache) continue
    for (const line of cache.split('\n')) {
      if (!line.startsWith(`${mime}=`)) continue
      for (const id of line.slice(mime.length + 1).split(';')) if (id && !out.includes(id)) out.push(id)
    }
  }
  return out
}

function linuxDefaultApps(context: DefaultAppsContext): DefaultAppsBackend {
  const readText = context.readText ?? readTextDefault
  const env = context.env ?? process.env
  const run = (command: string, args: string[]) => context.spawn(command, args, 10_000, context.signal)
  const missing = (result: { code: number; stderr: string }) => result.code === -1 && /ENOENT/.test(result.stderr)
  const mimeOf = (type: AppType): string => {
    if (type.kind === 'scheme') return `x-scheme-handler/${type.value}`
    if (type.kind === 'mime') return type.value
    if (type.kind === 'ext') {
      const mime = mimeForExtension(type.value, readText)
      if (!mime) throw new Error(`unknown_type: no MIME type is registered for .${type.value} here.`)
      return mime
    }
    throw new Error('unknown_type: on Linux name a file extension (pdf), a MIME type (application/pdf) or a link scheme (mailto:).')
  }
  const dataDirs = (env.XDG_DATA_DIRS || '/usr/local/share:/usr/share').split(':')
  const caches = () => [posix.join(env.XDG_DATA_HOME || posix.join(homedir(), '.local', 'share'), 'applications', 'mimeinfo.cache'), ...dataDirs.map(dir => posix.join(dir, 'applications', 'mimeinfo.cache'))].map(readText)
  return {
    async read(type) {
      const mime = mimeOf(type)
      const query = type.browser ? await run('xdg-settings', ['get', 'default-web-browser']) : await run('xdg-mime', ['query', 'default', mime])
      if (missing(query)) throw new Error('xdg-utils is not here (xdg-mime, xdg-settings).')
      const id = query.stdout.trim() || null
      const candidates = candidatesFromCache(mime, caches()).slice(0, 30).map(app => ({ id: app, name: app.replace(/\.desktop$/, '') }))
      return { type: mime, app: id ? { id, name: id.replace(/\.desktop$/, '') } : null, candidates }
    },
    async set(type, app) {
      const id = app.endsWith('.desktop') ? app : `${app}.desktop`
      if (!/^[A-Za-z0-9._-]+\.desktop$/.test(id)) return { ok: false, error: 'An app on Linux is its .desktop id, such as org.gnome.Evince.desktop.' }
      const result = type.browser ? await run('xdg-settings', ['set', 'default-web-browser', id]) : await run('xdg-mime', ['default', id, mimeOf(type)])
      if (missing(result)) return { ok: false, error: 'xdg-utils is not here (xdg-mime, xdg-settings).' }
      return result.code === 0 ? { ok: true, via: type.browser ? 'xdg-settings' : 'xdg-mime' } : { ok: false, error: result.stderr.trim().slice(0, 300) || `exit ${result.code}` }
    },
  }
}
