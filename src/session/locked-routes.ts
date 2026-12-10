/**
 * 8.0.2 (docs/specs/v8/locked-mode.md, L2 and L4): the screen routes measured to work behind the lock, per OS build.
 *
 * Behind the lock, locked mode runs scripts, files and the clipboard everywhere. A route that needs the screen (a
 * window capture, keys to an app's process, accessibility actions) runs only on an OS build listed here, after
 * `scripts/measure-locked.mjs` found it works there and never reaches the lock screen. An OS build not listed gets the
 * screen-free routes only, so a new release that changes the lock cannot turn a measured route into input typed into
 * the lock screen.
 *
 * Empty until the first measurement runs.
 */
export type LockedRouteName = 'window_capture' | 'pid_keys' | 'accessibility_actions'

export interface MeasuredEntry {
  platform: NodeJS.Platform
  /** The OS build the route was measured on, as `osKey` gives it (`darwin-25.2.0`, `win32-10.0.26100`, `linux-gnome-50`). */
  os: string
  routes: readonly LockedRouteName[]
  /** Where the measurement is written up (`docs/reviews/<date>-locked-routes.md`). */
  measured: string
}

export const MEASURED: readonly MeasuredEntry[] = []

/** The key an OS build is measured under: the kernel release on macOS and Windows, the desktop and its version on Linux. */
export function osKey(platform: NodeJS.Platform, release: string, env: NodeJS.ProcessEnv = process.env): string {
  if (platform !== 'linux') return `${platform}-${release}`
  const desktop = String(env.XDG_CURRENT_DESKTOP ?? 'unknown').split(':')[0].toLowerCase()
  return `linux-${desktop}`
}

/** The routes measured on this OS build: an entry matches when its `os` equals the key or is its prefix. */
export function measuredRoutes(platform: NodeJS.Platform, key: string, table: readonly MeasuredEntry[] = MEASURED): Set<LockedRouteName> {
  const routes = new Set<LockedRouteName>()
  for (const entry of table) {
    if (entry.platform === platform && (key === entry.os || key.startsWith(`${entry.os}.`) || key.startsWith(`${entry.os}-`))) {
      for (const route of entry.routes) routes.add(route)
    }
  }
  return routes
}
