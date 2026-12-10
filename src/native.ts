/**
 * Native NAPI module loader — loads the compiled .node addon.
 * Supports macOS (darwin), Windows (win32) and Linux with platform-specific binaries.
 */

import { createRequire } from 'module'
import { existsSync, readFileSync, statSync } from 'fs'
import { dirname, join } from 'path'
import { fileURLToPath } from 'url'

/**
 * Supported platform + architecture combinations.
 * Each entry maps to a binary named `computer-use-napi.${platform}-${arch}.node`.
 */
const SUPPORTED_TARGETS: ReadonlyArray<{ platform: string; arch: string }> = [
  { platform: 'darwin', arch: 'arm64' },
  { platform: 'darwin', arch: 'x64' },
  { platform: 'win32', arch: 'x64' },
  { platform: 'win32', arch: 'arm64' },
  { platform: 'linux', arch: 'x64' },
  { platform: 'linux', arch: 'arm64' },
]

const require = createRequire(import.meta.url)

/**
 * Resolve the path to the platform-specific native binary.
 *
 * Resolution order (Appendix D — additive, back-compatible):
 *   1. `COMPUTER_USE_NATIVE_PATH` env override
 *   2. optional platform package `@zavora-ai/computer-use-mcp-${platform}-${arch}`
 *   3. package-root `computer-use-napi.${platform}-${arch}.node` (a source checkout's build)
 *   4. package-root generic `computer-use-napi.node`
 * Throws a doctor-friendly error when none resolve.
 *
 * Exported for tests. Since 7.7.0 the npm package carries no binary of its own: an install gets the addon only from
 * the platform package, so 3 and 4 serve source checkouts.
 */
export interface AddonResolverOptions {
  /** Test/embedding seam that avoids mutating the process-wide node_modules tree. */
  resolveOptionalPackage?: (specifier: string) => string
}

/** What to do when no addon resolves (7.7.0): npm skips an optional dependency without failing the install. */
export function missingAddonFix(platform: string, arch: string): string {
  const name = `@zavora-ai/computer-use-mcp-${platform}-${arch}`
  return `npm installs the addon as the optional package ${name}: reinstall without --omit=optional (or --no-optional), ` +
    `or install ${name} at the same version as @zavora-ai/computer-use-mcp. In a checkout, run \`npm run build:native\`. ` +
    `Or set COMPUTER_USE_NATIVE_PATH to an explicit .node path.`
}

export function resolveAddonPath(options: AddonResolverOptions = {}): string {
  const platform = process.platform
  const arch = process.arch

  const isSupported = SUPPORTED_TARGETS.some(
    (t) => t.platform === platform && t.arch === arch,
  )

  if (!isSupported) {
    const supported = SUPPORTED_TARGETS.map((t) => `${t.platform}-${t.arch}`).join(', ')
    throw new Error(
      `Unsupported platform: ${platform}-${arch}. ` +
      `Supported platforms: ${supported}.`,
    )
  }

  const binaryName = `computer-use-napi.${platform}-${arch}.node`
  const pkgRoot = join(fileURLToPath(import.meta.url), '..', '..')
  const attempts: string[] = []

  // 1. Explicit override.
  const override = process.env.COMPUTER_USE_NATIVE_PATH
  if (override) {
    attempts.push(override)
    if (existsSync(override)) return override
  }

  // 2. Optional platform package (npm optionalDependencies pattern).
  try {
    const resolveOptionalPackage = options.resolveOptionalPackage ?? ((specifier: string) => require.resolve(specifier))
    const resolved = resolveOptionalPackage(`@zavora-ai/computer-use-mcp-${platform}-${arch}/${binaryName}`)
    attempts.push(resolved)
    if (existsSync(resolved)) return resolved
  } catch {
    // optional package not installed — fall through to legacy resolution
  }

  // 3. Legacy package-root platform-specific binary.
  const legacy = join(pkgRoot, binaryName)
  attempts.push(legacy)
  if (existsSync(legacy)) return legacy

  // 4. Legacy package-root generic binary (build copies here too).
  const generic = join(pkgRoot, 'computer-use-napi.node')
  attempts.push(generic)
  if (existsSync(generic)) return generic

  throw new Error(
    `Native binary missing for ${platform}-${arch}. ${missingAddonFix(platform, arch)} ` +
    `Tried: ${attempts.join(', ')}.`,
  )
}

let cachedPath: string | undefined
function addonPath(): string {
  if (cachedPath === undefined) cachedPath = resolveAddonPath()
  return cachedPath
}

/** 8.0: which addon loaded, from where, and whether it matches this package (for `doctor`). */
export interface AddonInfo {
  path: string
  source: 'override' | 'platform_package' | 'checkout'
  /** This package's version. */
  packageVersion?: string
  /** The platform package's version, when the addon came from one. */
  addonVersion?: string
  /** A build at the package root newer than the addon that loaded: in a checkout, the platform package shadows it. */
  shadowedBuild?: string
}

/**
 * 8.0 (Blender review, open item 9): describe the addon `loadNative` loaded. In a checkout with node_modules, the
 * platform package (an older release) resolves before the checkout's own build, so new TypeScript ran against an old
 * addon and refused key names it listed as valid. Undefined until the addon has loaded.
 */
export function describeLoadedAddon(options: { path?: string; packageRoot?: string; env?: NodeJS.ProcessEnv } = {}): AddonInfo | undefined {
  const path = options.path ?? cachedPath
  if (path === undefined) return undefined
  const packageRoot = options.packageRoot ?? join(fileURLToPath(import.meta.url), '..', '..')
  const version = (file: string): string | undefined => {
    try { return JSON.parse(readFileSync(file, 'utf8')).version } catch { return undefined }
  }
  const override = (options.env ?? process.env).COMPUTER_USE_NATIVE_PATH
  const fromPackage = /[\\/]node_modules[\\/]@zavora-ai[\\/]computer-use-mcp-[^\\/]+[\\/]/.test(path)
  const source: AddonInfo['source'] = override && path === override ? 'override' : fromPackage ? 'platform_package' : 'checkout'
  const info: AddonInfo = { path, source }
  const packageVersion = version(join(packageRoot, 'package.json'))
  if (packageVersion) info.packageVersion = packageVersion
  const addonVersion = fromPackage ? version(join(dirname(path), 'package.json')) : undefined
  if (addonVersion) info.addonVersion = addonVersion
  if (source !== 'checkout') {
    const local = join(packageRoot, `computer-use-napi.${process.platform}-${process.arch}.node`)
    try {
      if (local !== path && existsSync(local) && statSync(local).mtimeMs > statSync(path).mtimeMs) info.shadowedBuild = local
    } catch { /* a file vanished between the checks: nothing to report */ }
  }
  return info
}

// ── v5 Accessibility shapes ───────────────────────────────────────────────────

export interface AXBounds {
  x: number
  y: number
  width: number
  height: number
}

export interface AXElement {
  role: string
  label: string | null
  value: string | null
  /** Trusted native classification; protected values are always returned as null. */
  sensitive: boolean
  /** Disclosure-safe native reasons such as secure_role or uia_is_password. */
  sensitivitySignals: string[]
  bounds: AXBounds
  actions: string[]
  /** Present on full tree nodes; omitted by flat find_element results. */
  children?: AXElement[]
  /** Present on find_element results — indices from the walk root. */
  path?: number[]
  /** Set when a subtree or the whole tree hit the depth / node cap. */
  truncated?: boolean
}

export interface MenuItem {
  title: string
  enabled: boolean
  shortcut?: string
  submenu?: MenuItem[]
}

export interface MenuBarEntry {
  title: string
  enabled: boolean
  items: MenuItem[]
}

export interface WindowRecord {
  windowId: number
  bundleId: string | null
  displayName: string
  pid: number
  title: string | null
  bounds: AXBounds
  isOnScreen: boolean
  isFocused: boolean
  displayId: number
}

/** 8.0 (arrange_windows): what to change; a missing field is left as it is. */
export interface WindowFrameRequest { x?: number; y?: number; width?: number; height?: number; state?: 'normal' | 'minimized' | 'maximized' | 'fullscreen' }
export interface WindowFrameReply {
  windowId: number
  ok: boolean
  frame: { x: number; y: number; width: number; height: number } | null
  state: 'normal' | 'minimized' | 'maximized' | 'fullscreen' | null
  reason?: 'window_not_found' | 'refused' | 'unsupported' | 'failed' | null
  detail?: string | null
}

/** 8.0: a status icon in the macOS menu bar. */
export interface MenuExtra { pid: number; app: string; app_name: string; index: number; name: string | null; value: string | null; id: string | null; frame: { x: number; y: number; width: number; height: number } | null }
/** 8.0: a notification banner or alert on screen (macOS). */
export interface NotificationEntry { id: string | null; kind: string; app: string | null; title: string | null; subtitle: string | null; body: string | null; description?: string | null; actions: string[]; frame: { x: number; y: number; width: number; height: number } | null }

export interface NativeModule {
  /** Host-only macOS Keychain access. Never registered as an MCP tool. */
  keychainGetGenericPassword?(service: string, account: string): string | null | undefined
  /** Host-only macOS Keychain access. Never registered as an MCP tool. */
  keychainSetGenericPassword?(service: string, account: string, value: string): void
  /** Host-only permission status. Never registered as an MCP tool. */
  /** 8.0: `post_event` (CGPreflightPostEventAccess) and `listen_event` (Input Monitoring) too; none of them prompts. */
  getNativePermissionStatus?(permission: 'accessibility' | 'display_capture' | 'post_event' | 'listen_event'): NativePermissionResult
  /** Host-only present-user OS prompt. Never registered as an MCP tool. */
  requestNativePermission?(permission: 'accessibility' | 'display_capture'): NativePermissionResult
  // User activity clock for host-side input attribution.
  getUserIdleTimeMs?(): number | null
  getInputMonitorCapability?(): {
    supported: boolean
    backend: string
    distinguishesInjected: boolean
    recommendedPollMs: number
    reason?: string
  }
  configureEmergencyStopChord?(chord: string): {
    supported: boolean
    backend: string
    physicalOnly: boolean
    latched: boolean
    generation: number
    chord?: string
    reason?: string
  }
  getEmergencyStopGeneration?(): number
  /** 7.7.0 (K5): physical input since the monitor started (pointer travel, key presses, button presses). */
  getPhysicalInputCounters?(): { supported: boolean; movement: number; keys: number; buttons: number }
  isNativeEmergencyStopActive?(): boolean
  triggerNativeEmergencyStop?(): void
  /** Host-only reset. This is intentionally never exposed as an MCP tool. */
  resetNativeEmergencyStop?(): void
  waitForNativeEmergencyStop?(timeoutMs: number): {
    triggered: boolean
    generation: number
    observerLatencyMs?: number
  }
  // Mouse and keyboard. On macOS every call below throws
  // `accessibility_permission_denied` when the process is not trusted for
  // Accessibility, because macOS would otherwise discard the event with no error.
  mouseMove(x: number, y: number): void
  mouseClickAdditive?(x: number, y: number, button: string, count: number): void
  mouseClick(x: number, y: number, button: string, count: number): void  // throws on invalid button
  mouseButton(action: string, x: number, y: number): void                // throws on invalid action
  mouseScroll(dy: number, dx: number): void
  mouseDrag(x: number, y: number): void
  // Button- and modifier-aware pointer gestures. Optional: an older native module
  // predates them, and the handler reports that rather than failing obscurely.
  mousePress?(x: number, y: number, button: string, modifiers: string[]): void
  mouseDragTo?(x: number, y: number, button: string, modifiers: string[]): void
  mouseRelease?(x: number, y: number, button: string, modifiers: string[]): void
  /**
   * 8.0 (macOS): click with modifiers pressed as keys around it (and carried as flags), so apps that track modifiers
   * from flagsChanged events (Blender) see them. Elsewhere the handler uses mousePress/mouseRelease, which already
   * press the real keys.
   */
  mouseClickModified?(x: number, y: number, button: string, count: number, modifiers: string[]): void
  /** 8.0 (macOS): scroll with modifiers pressed as keys around it. */
  mouseScrollModified?(dy: number, dx: number, modifiers: string[]): void
  /**
   * One event of a pen stroke, `phase` 0 press, 1 drag, 2 release, with pressure 0-1.
   *
   * 8.0 (macOS): mouse events with the tablet-point subtype. End a stroke with a release at 1.0: an app keeps the
   * last pressure until the pen leaves proximity, which a synthetic event cannot signal.
   *
   * 8.0 (Windows, Linux; written, not yet run there): a pen device of the server's own, a synthetic pen
   * (InjectSyntheticPointerInput, Windows 10 1809) or a uinput tablet. `button` must be `left` (the tip). Modifiers
   * go down as keys at the press and come up at the release. The release lifts the pen where it is and takes it out
   * of range; its point and pressure are not used. Throws `pen_unavailable: …` when the device cannot be made
   * (no access to /dev/uinput, an older Windows) and `pen_misplaced: …` when an X11 pointer does not follow the pen.
   */
  mousePenEvent?(x: number, y: number, button: string, modifiers: string[], phase: number, pressure: number): void
  cursorPosition(): { x: number; y: number }
  // Keyboard
  keyPress(combo: string, repeat?: number): void   // throws on unknown key
  typeText(text: string): void
  /**
   * v7.5: type each character as its virtual key's down/up (shift/option as the
   * layout needs), falling back to Unicode text for characters the layout lacks.
   * macOS only; optional because older binaries and other platforms lack it.
   */
  typeKeys?(text: string): { keys: number; unicode: number; layout: string }
  // ── v7.5 pid delivery (macOS): post to one process, no activation, no cursor move ──
  keyPressToPid?(pid: number, combo: string, repeat?: number): void
  typeTextToPid?(pid: number, text: string): void
  typeKeysToPid?(pid: number, text: string): { keys: number; unicode: number; layout: string }
  /** Screen-point click posted to `pid`; `windowId` tags the event for routing. */
  mouseClickToPid?(pid: number, x: number, y: number, button: string, count: number, windowId?: number): void
  mouseScrollToPid?(pid: number, x: number, y: number, dy: number, dx: number, windowId?: number): void
  holdKey(keys: string[], durationMs: number): void // throws on unknown key
  /**
   * 7.7.0: press keys and keep them down until `keyUp` (or the emergency latch) releases them. Every name is resolved
   * before anything is pressed; an unknown key throws with nothing held. Optional: older native modules lack it.
   */
  keyDown?(keys: string[]): void
  /** 7.7.0: release keys pressed by `keyDown`, in reverse order; `[]` releases everything held. Never refused by the latch. */
  keyUp?(keys: string[]): void
  // Apps
  activateApp(bundleId: string, timeoutMs?: number): { bundleId: string; activated: boolean; displayName?: string }
  /**
   * 7.7.x (Linux): start an installed app from its desktop entry with `gio launch`, returning at once. `process` is the
   * program the entry runs, for `linuxProcessRunning`; an app with no entry is `{ launched: false, reason: 'not_installed' }`.
   */
  launchApp?(bundleId: string): {
    launched: boolean; reason?: string; bundleId: string; desktopEntry?: string; desktopId?: string; name?: string
    process?: string | null; launcher?: string; searched?: string[]
  }
  /** 7.7.x (Linux): is a process with this name running? */
  linuxProcessRunning?(name: string): boolean
  getFrontmostApp(): { bundleId: string; displayName: string; pid: number } | null
  getWindow(windowId: number): WindowRecord | null
  getCursorWindow(): WindowRecord | null
  activateWindow(windowId: number, timeoutMs?: number): {
    windowId: number
    activated: boolean
    reason: string | null
  }
  listWindows(bundleId?: string): Array<WindowRecord>
  /** 8.0 (arrange_windows, macOS): on-screen windows first, then off-screen ones with a title (minimised, hidden). */
  listWindowsAll?(bundleId?: string): Array<WindowRecord>
  /** v7.5 (macOS): AX title/role/subrole/modal/bounds for each AXWindow of `pid`. */
  getWindowAxInfo?(pid: number): Array<{
    title: string | null
    role: string | null
    subrole: string | null
    modal: boolean | null
    bounds: AXBounds | null
  }>
  listRunningApps(): Array<{ bundleId: string; displayName: string; pid: number; isHidden: boolean }>
  hideApp(bundleId: string): boolean
  unhideApp(bundleId: string): boolean
  // Display
  getDisplaySize(displayId?: number): { x?: number; y?: number; width: number; height: number; pixelWidth: number; pixelHeight: number; scaleFactor: number; displayId: number }
  listDisplays(): Array<{ x?: number; y?: number; width: number; height: number; scaleFactor: number; displayId: number }>
  /** 8.0 (arrange_windows): each display's bounds and work area (without the menu bar and Dock, or the taskbar). */
  displayWorkAreas?(): Array<{ displayId: number; x: number; y: number; width: number; height: number; work: { x: number; y: number; width: number; height: number }; main: boolean; builtIn: boolean | null; name?: string | null }>
  /** 8.0 (arrange_windows): set a window's state and frame, and read them back. */
  setWindowFrame?(windowId: number, request: WindowFrameRequest): WindowFrameReply
  setWindowFrameAsync?(windowId: number, request: WindowFrameRequest): Promise<WindowFrameReply>
  /** 8.0 (dock, macOS): the Dock's items from its accessibility tree; null elsewhere. */
  dockItems?(): { running: boolean; rect: { x: number; y: number; width: number; height: number } | null; items: Array<{ title: string | null; kind: string; running: boolean; badge: string | null; url: string | null }> } | null
  /** 8.0 (dock, Windows): the taskbar's edge, rectangle, autohide and alignment; null elsewhere. */
  taskbarState?(): { found: boolean; edge: 'bottom' | 'left' | 'right' | 'top' | null; rect: { x: number; y: number; width: number; height: number } | null; autohide: boolean; alignment: 'left' | 'center' | null; build: number } | null
  /** 8.0 (dock, Windows): set autohide and alignment, then the state with `failures`; null elsewhere. */
  taskbarSet?(request: { autohide?: boolean; alignment?: string }): Record<string, unknown> | null
  // Screenshot
  takeScreenshot(width?: number, targetApp?: string, quality?: number, previousHash?: string, windowId?: number, displayId?: number): {
    base64?: string
    width: number
    height: number
    mimeType: string
    hash: string
    unchanged: boolean
    /**
     * 7.7.0 (Windows): how the image was captured (`print_window`, `graphics_capture`, `screen_crop`, `bitblt` for a
     * window; `screen` for a display), whether a screen crop was partly covered, and the screen rectangle the image
     * shows, in the same coordinates input uses.
     */
    capture?: { method: string; occluded: boolean; x: number; y: number; width: number; height: number }
    /** Linux: the status card was painted out of this capture (`card-guard.ts`). */
    cardMasked?: boolean
  }

  /**
   * 7.7.0 (K4): the slow calls on a worker thread, resolving with what the synchronous call returns. The JavaScript
   * thread (and the status card's Stop) is not held while a window is walked, captured or brought to the front. Optional:
   * older native modules lack them, and activation stays synchronous on macOS. Callers go through `native-async.ts`.
   */
  takeScreenshotAsync?(...args: Parameters<NativeModule['takeScreenshot']>): Promise<ReturnType<NativeModule['takeScreenshot']>>
  getUiTreeAsync?(...args: Parameters<NativeModule['getUiTree']>): Promise<ReturnType<NativeModule['getUiTree']>>
  findElementAsync?(...args: Parameters<NativeModule['findElement']>): Promise<ReturnType<NativeModule['findElement']>>
  getMenuBarAsync?(...args: Parameters<NativeModule['getMenuBar']>): Promise<ReturnType<NativeModule['getMenuBar']>>
  activateWindowAsync?(...args: Parameters<NativeModule['activateWindow']>): Promise<ReturnType<NativeModule['activateWindow']>>
  activateAppAsync?(...args: Parameters<NativeModule['activateApp']>): Promise<ReturnType<NativeModule['activateApp']>>

  // ── 7.7.0 (K5): is the desktop usable, and keep it awake while an agent works ──
  getSessionState?(): {
    locked: boolean | null
    disconnected: boolean
    secureDesktop: boolean
    offConsole: boolean
    backend: string
    detail?: string | null
    /** 8.0.2: every signal that said locked (`cgsession`, `loginwindow_shield`, `wts_locked`, `logind`, `screensaver:...`, `locker:...`). */
    signals?: string[]
  }
  holdDisplayAwake?(reason: string): boolean
  /** 7.7.0 (K7, Linux): the session type, compositor, and the window-list, capture and input backends in use. */
  getLinuxBackends?(): {
    session: 'wayland' | 'x11'
    compositor: string
    windowList: string | { error: string }
    screenshot: string | null
    screenshotPortal: boolean
    input: string | null
    /** 7.7.x: the input route (`libei`, `ydotool`, `xtest`, `none`) and, for libei, whether the portal session is open. */
    inputDetail?: { route: string; detail: string }
  }
  releaseDisplayAwake?(): void

  // ── v5: Accessibility ──────────────────────────────────────────────────
  /** Depth-limited AX tree rooted at the window; caps at 500 nodes. */
  getUiTree(windowId: number, maxDepth?: number): AXElement
  /**
   * Currently focused AX element (or null). 8.0 (macOS): with `pid`, that app's focused element; the system-wide one is
   * refused on macOS 27.3 to a host allowed only some apps.
   */
  getFocusedElement(pid?: number): AXElement | null
  /** 8.0 (Windows, Linux): multi-touch injection. macOS has no public route and says so. */
  touchSupported?(): { supported: boolean; route: string; maxContacts: number; reason?: string }
  touchFrame?(contacts: Array<{ id: number; x: number; y: number; phase: 'down' | 'move' | 'up'; pressure?: number }>): void
  touchReleaseAll?(): void
  /** 8.0 (B3, Linux): input to the agent's own X display through XTest; answers whether the platform has the route. */
  setAgentDisplayInput?(on: boolean): boolean
  /** 8.0 (macOS): the AX element under a screen point, with its app's pid, or null. */
  elementAtPoint?(x: number, y: number, pid?: number): (AXElement & { pid?: number }) | null
  /** Depth-first search within the window's AX tree. */
  findElement(
    windowId: number,
    role?: string,
    label?: string,
    value?: string,
    maxResults?: number,
  ): AXElement[]
  /** Perform an AX action (e.g. AXPress) on the first (role, label) match. */
  performAction(
    windowId: number,
    role: string,
    label: string,
    action: string,
  ): { performed: boolean; reason?: string; bounds?: AXBounds }
  /** Set AXValue on the first (role, label) match. */
  setElementValue(
    windowId: number,
    role: string,
    label: string,
    value: string,
  ): { set: boolean; reason?: string }
  /** 7.7.0, Windows only: the roles a UI Automation search accepts (what get_ui_tree reports, plus aliases). */
  uiaRoles?(): string[]
  /** Walk the app's menu bar and return nested menu structure. */
  getMenuBar(bundleId: string): MenuBarEntry[]
  /** Press a named menu item, optionally nested under a submenu. */
  pressMenuItem(
    bundleId: string,
    menu: string,
    item: string,
    submenu?: string,
  ): { pressed: boolean; reason?: string }

  // ── v5: Spaces (best effort) ────────────────────────────────────────────
  /** List user Spaces grouped by display, with the active Space ID. */
  listSpaces(): {
    supported: boolean
    reason?: string
    active_space_id: number | null
    displays: Array<{
      display_id: string
      spaces: Array<{ id: number; type: number; uuid: string }>
    }>
  }
  /** Active Space ID or null if CGS is unreachable. */
  getActiveSpace(): number | null
  /** Create a new Space. Reports `attached: false` when the created Space is
   *  orphaned (not visible in Mission Control). */
  createAgentSpace(): {
    supported: boolean
    spaceId?: number
    attached?: boolean
    reason?: string
    note?: string
  }
  /** Move a window into a Space. `verified: true` only when the window
   *  visibly disappears from the on-screen window list. */
  moveWindowToSpace(windowId: number, spaceId: number): {
    moved: boolean
    verified?: boolean
    reason?: string
    note?: string
    window_on_screen_before?: boolean
    window_on_screen_after?: boolean
  }
  /** Remove a window from a Space (restores visibility). */
  removeWindowFromSpace(windowId: number, spaceId: number): { removed: boolean; reason?: string }
  /** Destroy a Space created via createAgentSpace. */
  destroySpace(spaceId: number): { destroyed: boolean; reason?: string }

  // ── v5.2 Runloop pump ───────────────────────────────────────────────────
  /**
   * Pump the main CFRunLoop once. Used by the session layer during a CU
   * session to keep NSWorkspace / AX state fresh. Cheap when idle.
   */
  drainRunloop(): void

  // ── Windows-only: native clipboard ──────────────────────────────────────
  /** Read clipboard text (Windows native). Undefined on macOS. */
  readClipboard?(): string
  /** Write text to clipboard (Windows native). Undefined on macOS. */
  writeClipboard?(text: string): void
  /** 7.7.0 (K9): the clipboard holds an image, a PDF or files (every platform). */
  clipboardHasNonText?(): boolean
  /** 8.0 (desktop extras): battery, thermal state and memory pressure (macOS, Windows); null on Linux. */
  machineStatus?(): unknown
  /** 8.0: the keyboard input sources (macOS: Text Input Sources; Windows: keyboard layouts). Main thread only on macOS. */
  inputSources?(): { current?: { id: string | null; name: string | null } | null; sources?: Array<{ id: string; name: string }>; error?: string } | null
  selectInputSource?(wanted: string): { ok: boolean; id?: string; name?: string; error?: string; sources?: Array<{ id: string; name: string }> } | null
  /** 8.0 (macOS): sound devices through Core Audio. */
  audioDevices?(): { output: Array<{ id: string; name: string }>; input: Array<{ id: string; name: string }>; default_output: string | null; default_input: string | null; input_volume: number | null; input_mute: boolean | null } | null
  setDefaultAudioDevice?(kind: 'output' | 'input', id: string): { ok: boolean; error?: string } | null
  setInputLevel?(volume?: number | null, mute?: boolean | null): { ok: boolean; error?: string } | null
  /** 8.0 (macOS): the menu bar's status icons. */
  menuExtras?(): { items: MenuExtra[] } | null
  menuExtrasAsync?(): Promise<{ items: MenuExtra[] } | null>
  menuExtraPress?(pid: number, index: number, expect?: string | null, path?: string[] | null, close?: boolean | null): Record<string, unknown> | null
  menuExtraPressAsync?(pid: number, index: number, expect?: string | null, path?: string[] | null, close?: boolean | null): Promise<Record<string, unknown> | null>
  menuExtraClose?(pid: number, index: number): { closed: boolean } | null
  /** 8.0 (macOS): notification banners and alerts on screen. */
  notifications?(): { notifications: NotificationEntry[] } | null
  notificationsAsync?(): Promise<{ notifications: NotificationEntry[] } | null>
  notificationAct?(id: string, index: number | null | undefined, action: string): Record<string, unknown> | null
  notificationActAsync?(id: string, index: number | null | undefined, action: string): Promise<Record<string, unknown> | null>
  /** 8.0 (macOS): the app that opens a type (`ext`, `uti`, `mime`) or a URL `scheme`, and the apps that can. */
  defaultApp?(kind: string, value: string): Record<string, unknown> | null
  /** 8.0 (macOS): make an app the default; waits up to `waitMs` for the system (the person confirms a new browser). */
  setDefaultAppAsync?(kind: string, value: string, bundleId: string, waitMs?: number | null): Promise<Record<string, unknown> | null>
  /** Draw annotations and grid lines on an image. Cross-platform. */
  annotateImage(base64Jpeg: string, annotations: string | null, gridCols: number | null, gridRows: number | null, quality: number | null): { base64: string; width: number; height: number; mimeType: string }
  /** Crop a region from a base64 image at full resolution. Cross-platform. */
  cropImage(base64Image: string, x1: number, y1: number, x2: number, y2: number, quality: number | null): { base64: string; width: number; height: number; mimeType: string }
  /** Linux: fill flat `[x, y, width, height, ...]` image rectangles grey and re-encode (the status card mask). */
  maskImage?(base64Image: string, rects: number[], quality: number | null): { base64: string; width: number; height: number; mimeType: string }

  // ── Native virtual pointer overlay ─────────────────────────────────────
  /** Show a non-activating, always-on-top native overlay pointer. */
  agentPointerOverlayShow?(x: number, y: number): Record<string, unknown>
  /** Move the native overlay pointer without changing visibility. */
  agentPointerOverlayMove?(x: number, y: number): Record<string, unknown>
  /** Hide the native overlay pointer. */
  agentPointerOverlayHide?(): Record<string, unknown>
  /** Return native overlay status/capability metadata. */
  agentPointerOverlayStatus?(): Record<string, unknown>

  // ── v5.2 prepareDisplay ─────────────────────────────────────────────────
  /**
   * Hide every regular running app except the target and the keep-visible
   * set. Defends against focus-stealing background apps (screenshot
   * watchers, notification panels) before input dispatch.
   *
   * Returns the bundle IDs we actually hid — apps already hidden are NOT
   * included, so callers can restore exactly the state they changed.
   */
  prepareDisplay(
    targetBundleId: string,
    keepVisible: string[],
  ): {
    targetBundleId: string
    hiddenBundleIds: string[]
  }
}

export interface NativePermissionResult {
  permission: 'accessibility' | 'display_capture'
  supported: boolean
  canPrompt: boolean
  granted: boolean
  promptRequested: boolean
  backend: string
  restartMayBeRequired: boolean
  reason?: string | null
}

let cached: NativeModule | undefined

export function loadNative(): NativeModule {
  if (cached) return cached
  cached = require(addonPath()) as NativeModule
  return cached
}
