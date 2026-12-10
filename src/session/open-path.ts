/**
 * 8.0 (docs/specs/v8/desktop-extras.md, X1): `open_application {path, bundle_id?}` opens a file, a folder or a link in
 * the app named, or in the app that opens it. What would run code (a script, an installer, a program, a shortcut file
 * that points anywhere) is refused: that is `run_script`'s job, with its own approval rules. Links are held to a list
 * of schemes, since an app's own scheme can act (join a meeting, install an extension).
 */
import { extname } from 'node:path'
import { fileUrlToPath } from './file-url.js'
import { windowsPowerShellArgs } from './admin-handlers.js'

/** Schemes a link may use; `COMPUTER_USE_OPEN_SCHEMES` adds more (comma-separated). */
export const OPEN_SCHEMES = ['http', 'https', 'mailto', 'tel', 'sms', 'facetime', 'maps', 'ms-settings', 'x-apple.systempreferences'] as const

/** Files that run code or point somewhere else when opened. */
export const RUNS_CODE = new Set([
  // macOS
  'app', 'command', 'tool', 'scpt', 'scptd', 'applescript', 'workflow', 'action', 'terminal', 'pkg', 'mpkg', 'webloc', 'inetloc', 'fileloc', 'shortcut',
  // Windows
  'exe', 'bat', 'cmd', 'com', 'msi', 'msix', 'msixbundle', 'appx', 'appxbundle', 'ps1', 'psm1', 'vbs', 'vbe', 'js', 'jse', 'wsf', 'wsh', 'hta',
  'scr', 'pif', 'cpl', 'inf', 'reg', 'lnk', 'url', 'application', 'gadget', 'msc',
  // Linux and any
  'sh', 'bash', 'zsh', 'fish', 'csh', 'ksh', 'py', 'pl', 'rb', 'php', 'jar', 'desktop', 'appimage', 'run', 'deb', 'rpm', 'flatpakref', 'snap',
])

export type OpenTarget =
  | { kind: 'url'; url: string; scheme: string }
  | { kind: 'file'; path: string }
  | { kind: 'refused'; error: 'scheme_refused' | 'invalid_arguments'; message: string }

export function allowedSchemes(env: NodeJS.ProcessEnv = process.env): string[] {
  const extra = (env.COMPUTER_USE_OPEN_SCHEMES ?? '').split(',').map(scheme => scheme.trim().toLowerCase().replace(/:.*$/, '')).filter(Boolean)
  return [...OPEN_SCHEMES, ...extra]
}

/** A link (by its scheme), a `file:` URL, or a path. A Windows drive path is a path, not a scheme. */
export function classifyOpen(raw: string, env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): OpenTarget {
  const text = raw.trim()
  if (!text) return { kind: 'refused', error: 'invalid_arguments', message: 'path is empty.' }
  const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(text)?.[1]?.toLowerCase()
  if (scheme && !/^[a-z]:[\\/]/i.test(text)) {
    if (scheme === 'file') {
      const path = fileUrlToPath(text, platform)
      return path ? { kind: 'file', path } : { kind: 'refused', error: 'invalid_arguments', message: 'That file: URL does not name a file.' }
    }
    const allowed = allowedSchemes(env)
    if (!allowed.includes(scheme)) {
      return { kind: 'refused', error: 'scheme_refused', message: `${scheme}: links can make an app act (join a call, install something), so only ${allowed.join(', ')} open here. The operator can add schemes with COMPUTER_USE_OPEN_SCHEMES.` }
    }
    return { kind: 'url', url: text, scheme }
  }
  return { kind: 'file', path: text }
}

/**
 * Why a file must not be opened, or null. `mode` is its stat mode, `directory` whether it is one: an executable with no
 * extension opens in a terminal and runs, and a folder is opened in the file manager (a macOS .app is a folder too).
 */
export function runsCode(path: string, mode: number, directory: boolean, platform: NodeJS.Platform): string | null {
  const ext = extname(path).slice(1).toLowerCase()
  if (RUNS_CODE.has(ext)) return `.${ext} files run code or open something else; use run_script (held to its approval rules), or open_application with bundle_id for an app.`
  if (!directory && platform !== 'win32' && (mode & 0o111) && !ext) return 'An executable file with no extension runs when it is opened; use run_script.'
  return null
}

/** The command that opens it: `open` (macOS), `Start-Process` (Windows), `xdg-open` or `gtk-launch` (Linux). */
export function openCommand(target: string, app: string | undefined, platform: NodeJS.Platform, quote: (value: string) => string): { command: string; args: string[] } {
  if (platform === 'darwin') {
    if (!app) return { command: '/usr/bin/open', args: [target] }
    return { command: '/usr/bin/open', args: [/^[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$/.test(app) && !/\.app$/i.test(app) ? '-b' : '-a', app, target] }
  }
  if (platform === 'win32') {
    const script = app
      ? `Start-Process -FilePath ${quote(app)} -ArgumentList ${quote(`"${target}"`)}`
      : `Start-Process -FilePath ${quote(target)}`
    return { command: 'powershell.exe', args: windowsPowerShellArgs(script) }
  }
  if (!app) return { command: 'xdg-open', args: [target] }
  return { command: 'gtk-launch', args: [app.replace(/\.desktop$/, ''), target] }
}
