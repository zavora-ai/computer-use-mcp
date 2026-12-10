import type { NativeModule } from '../native.js'

type Found<T> = T | null

/**
 * 8.0: accessibility reads that start from the system-wide element (the focused element, the element under a point) are
 * refused on macOS 27.3 to a host the person allowed only some apps (kAXErrorCannotComplete, from developers' reports on
 * the betas), and the sign-in check and the confirm-labels check would then see nothing and let the action through. When
 * the system-wide read gives nothing, ask the app itself, which a per-app grant allows.
 */
function withAppFallback<T>(
  platform: NodeJS.Platform,
  systemWide: () => Found<T>,
  forApp: (pid: number) => Found<T>,
  pid: () => number | undefined,
): Found<T> {
  let found: Found<T> = null
  let failure: Error | undefined
  try { found = systemWide() } catch (error) { failure = error instanceof Error ? error : new Error(String(error)) }
  if (found || platform !== 'darwin') {
    if (failure !== undefined) throw failure
    return found
  }
  const appPid = pid()
  if (appPid !== undefined && appPid > 0) {
    try { return forApp(appPid) } catch { /* keep the first answer */ }
  }
  if (failure !== undefined) throw failure
  return null
}

/** The focused element: system-wide, else the given app's, else the frontmost app's. */
export function focusedElement(native: NativeModule, pid?: number, platform: NodeJS.Platform = process.platform): ReturnType<NativeModule['getFocusedElement']> {
  if (typeof native.getFocusedElement !== 'function') return null
  return withAppFallback(platform, () => native.getFocusedElement(), appPid => native.getFocusedElement(appPid),
    () => pid ?? native.getFrontmostApp()?.pid)
}

/** The element under a screen point: system-wide, else asked of the given app (or the frontmost one). */
export function elementAt(native: NativeModule, x: number, y: number, pid?: () => number | undefined, platform: NodeJS.Platform = process.platform): ReturnType<NonNullable<NativeModule['elementAtPoint']>> {
  const at = native.elementAtPoint
  if (typeof at !== 'function') return null
  return withAppFallback(platform, () => at.call(native, x, y), appPid => at.call(native, x, y, appPid),
    () => pid?.() ?? native.getFrontmostApp()?.pid)
}
