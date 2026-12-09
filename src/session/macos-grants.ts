/**
 * 8.0: macOS 27.3 (beta 2, 2026-11-16) splits Device Control and Data Access. Automation tools get System & App
 * Protection Override, with the apps they may control chosen per app ("Choose Apps", each "At Any Time" or "Ask
 * First"); Accessibility becomes an entitlement for assistive technologies. Written from Apple's notes before a 27.3
 * machine was run: the pane name is what Apple published.
 */
export const APP_PROTECTION_OVERRIDE_SETTINGS = 'System Settings > Privacy & Security > System & App Protection Override'

/** The macOS version from the Darwin release (`os.release()`): Darwin 25.2 is macOS 26.2, Darwin 26.3 is macOS 27.3. */
export function macosVersion(darwinRelease: string): { major: number; minor: number } | undefined {
  const match = /^(\d+)\.(\d+)/.exec(darwinRelease)
  if (!match) return undefined
  const darwin = Number(match[1])
  // Darwin 20 was macOS 11; Apple then numbered macOS 26 after macOS 15 (Darwin 25).
  const major = darwin >= 25 ? darwin + 1 : darwin - 9
  return { major, minor: Number(match[2]) }
}

/** Whether this macOS has the per-app automation grant (27.3 and later). */
export function hasAppProtectionOverride(darwinRelease: string): boolean {
  const version = macosVersion(darwinRelease)
  return version !== undefined && (version.major > 27 || (version.major === 27 && version.minor >= 3))
}
