import { execFileSync as defaultExecFileSync } from 'node:child_process'
import type { AddonInfo, NativeModule } from '../native.js'
import { offThread } from './native-async.js'
import type { SpawnBounded, SpawnResult } from './spawn.js'
import { utf8Env } from './input-handlers.js'
import type { LegacyPolicyConfig } from './legacy-policy.js'

/**
 * The control permission's row, by macOS version: Accessibility, renamed Device Control and Data Access in 27.0 (Peekaboo
 * #1071 read it from Settings' own strings), then split in 27.3 (see macos-grants.ts). `controlSettings()` gives the one
 * for the running system.
 */
export const ACCESSIBILITY_SETTINGS = 'System Settings > Privacy & Security > Accessibility (macOS 27.0 to 27.2: Device Control and Data Access; macOS 27.3 and later: System & App Protection Override)'

export {
  APP_PROTECTION_OVERRIDE_SETTINGS, STALE_GRANT_FIX, macosVersion, hasAppProtectionOverride, controlSettings,
  controlRemediation, findGrantHolder, parseProcessTable, runningMacosVersion,
} from './macos-grants.js'
export type { GrantHolder } from './macos-grants.js'
import {
  controlRemediation, grantHolder, hasAppProtectionOverride, holderWords, inputMonitoringRemediation, macosVersion,
  runningMacosVersion, screenRecordingRemediation, type GrantHolder,
} from './macos-grants.js'

/** What to tell the person to grant for input and the accessibility tree; a string is a Darwin release (tests). */
export function accessibilityRemediation(darwinRelease?: string, holder?: GrantHolder): string {
  return controlRemediation(darwinRelease ?? runningMacosVersion(), holder ?? grantHolder())
}

/**
 * 8.0: native functions this release calls. An addon without them is older than the TypeScript layer (a checkout
 * whose node_modules holds the previous platform package), and the tools that need them fail.
 */
export function expectedNativeFunctions(platform: NodeJS.Platform): string[] {
  // 8.0: mousePenEvent on every platform (tablet events on macOS, a synthetic pen on Windows, a uinput tablet on Linux).
  const common = ['keyDown', 'keyUp', 'mousePress', 'mouseDragTo', 'mouseRelease', 'mousePenEvent']
  return platform === 'darwin' ? [...common, 'mouseClickModified', 'mouseScrollModified'] : common
}

export type DoctorStatus = 'pass' | 'warn' | 'fail' | 'skip'

export interface DoctorCheck {
  id: string
  status: DoctorStatus
  summary: string
  details?: Record<string, unknown>
  remediation?: string[]
}

/**
 * Read a TCC permission through the native module when the binary exposes it.
 * Older binaries do not, and an unsupported platform reports `supported: false`;
 * both return undefined so the caller falls back to behavioural checks.
 */
function nativePermission(
  native: NativeModule,
  permission: 'accessibility' | 'display_capture' | 'post_event' | 'listen_event',
): { granted: boolean } | undefined {
  try {
    const status = native.getNativePermissionStatus?.(permission)
    if (!status || !status.supported) return undefined
    return { granted: status.granted }
  } catch {
    return undefined
  }
}

/** Run host diagnostics with every external dependency supplied explicitly. */
export async function runDoctor(options: {
  native: NativeModule
  includeRemediation: boolean
  platform?: NodeJS.Platform
  arch?: string
  nodeVersion?: string
  now?: () => number
  spawnBounded: SpawnBounded
  runScript(language: string, script: string, timeoutMs: number): Promise<SpawnResult>
  getPowerShellExe(): string
  policyConfig: LegacyPolicyConfig
  policyStatus(): Record<string, unknown>
  auditEnabled: boolean
  auditLogPath: string
  execFileSync?: typeof defaultExecFileSync
  /** 7.6.1: the operator control state (the desktop status card). */
  controlStatus?: () => Record<string, unknown>
  /** 8.0: the Darwin release (`os.release()`), to name the right macOS permission pane. */
  osRelease?: string
  /** 8.0: which process macOS checks for this server's permissions (tests; else read from the parent chain). */
  grantHolder?: GrantHolder | null
  /** 8.0: which native addon loaded and whether it matches this package. */
  addon?: () => AddonInfo | undefined
  /** 8.0 (desktop extras): the battery, the disk, the network, heat and memory, and what needs attention. */
  machine?: () => { reading: Record<string, unknown>; alerts: Array<{ level: 'warn' | 'critical'; text: string }> }
  /** 8.0 (experimental): the read-only Blender bridge. Supplied only when the option is on; absent, there is no line. */
  blenderBridge?: () => Promise<{ status: DoctorStatus; summary: string; details?: Record<string, unknown>; remediation?: string[] }>
  /** v7.5: agent-desktop state — helper build, user-active guard, pid delivery records. */
  agentDesktop?: () => Promise<{
    helper?: { ok: boolean; path?: string; reason?: string; remediation?: string; sck?: boolean } | null
    guard?: Record<string, unknown>
    pidDelivery?: Array<Record<string, unknown>>
    pidSupported?: boolean
  }>
}): Promise<Record<string, unknown>> {
  const platform = options.platform ?? process.platform
  const isMacos = platform === 'darwin'
  const isWindows = platform === 'win32'
  const isLinux = platform === 'linux'
  const executeFile = options.execFileSync ?? defaultExecFileSync
  const macVersion = options.osRelease ? macosVersion(options.osRelease) : runningMacosVersion()
  const holder = !isMacos ? undefined : options.grantHolder !== undefined ? options.grantHolder ?? undefined : grantHolder()
  const checks: DoctorCheck[] = []
  const add = (input: DoctorCheck) => {
    const check = { ...input }
    if (!options.includeRemediation) delete check.remediation
    checks.push(check)
  }
  const failure = (error: unknown) => error instanceof Error ? error.message : String(error)

  add({
    id: 'platform',
    // 7.7.0: Linux is supported; it used to fail this check.
    status: isMacos || isWindows || isLinux ? 'pass' : 'fail',
    summary: `${platform}-${options.arch ?? process.arch} on Node ${options.nodeVersion ?? process.version}`,
    remediation: ['Use macOS, Windows, or Linux on arm64/x64 with Node.js 20+.'],
  })
  try {
    add({
      id: 'native_binary', status: 'pass',
      summary: 'Native NAPI module loaded and display APIs responded.',
      details: options.native.getDisplaySize(),
    })
  } catch (error) {
    add({
      id: 'native_binary', status: 'fail', summary: failure(error),
      remediation: ['Run npm run build for source checkouts, or reinstall @zavora-ai/computer-use-mcp for your platform.'],
    })
  }
  // 8.0 (Blender review, open item 9): an addon older than this TypeScript layer fails the tools that need what it lacks,
  // with errors that contradict themselves ("Unknown key numpad_decimal … Valid keys: … numpad_decimal").
  {
    const nativeFunctions = options.native as unknown as Record<string, unknown>
    const missing = expectedNativeFunctions(platform).filter(name => typeof nativeFunctions[name] !== 'function')
    const info = options.addon?.()
    const mismatch = info?.addonVersion && info.packageVersion && info.addonVersion !== info.packageVersion
      ? `the addon is ${info.addonVersion} and this package is ${info.packageVersion}` : undefined
    const problems = [
      ...(missing.length ? [`the addon lacks ${missing.join(', ')}`] : []),
      ...(mismatch ? [mismatch] : []),
      ...(info?.shadowedBuild ? [`a newer build at ${info.shadowedBuild} is not the one loaded`] : []),
    ]
    add({
      id: 'native_addon',
      status: problems.length ? 'warn' : 'pass',
      summary: problems.length
        ? `The native addon does not match this release: ${problems.join('; ')}.`
        : `The native addon has every function this release calls${info ? ` (${info.source}${info.addonVersion ? ` ${info.addonVersion}` : ''})` : ''}.`,
      details: { ...(info ?? {}), ...(missing.length ? { missing } : {}) },
      remediation: [
        info?.source === 'platform_package'
          ? `Install the platform package at ${info.packageVersion ?? 'this package\'s version'}, or point COMPUTER_USE_NATIVE_PATH at a build from this checkout (npm run build:native).`
          : 'Rebuild the addon from this checkout (npm run build:native), or reinstall the package so the platform package matches it.',
      ],
    })
  }
  // macOS reports permission through TCC. A capture can still return an image
  // without Screen Recording access — the desktop wallpaper with every window
  // missing — so the permission itself is the fact, not the image payload.
  const captureTrust = isMacos ? nativePermission(options.native, 'display_capture') : undefined
  try {
    const shot = await offThread(options.native, 'takeScreenshot', 320, undefined, 80, undefined, undefined)
    const captureDenied = captureTrust?.granted === false
    add({
      id: 'display_capture', status: captureDenied || !shot.base64 ? 'fail' : 'pass',
      summary: captureDenied
        ? `Screen Recording is not granted to this host process; captured ${shot.width}x${shot.height} but application windows are omitted.`
        : shot.base64 ? `Captured ${shot.width}x${shot.height}.` : 'Screenshot returned no image payload.',
      details: {
        width: shot.width, height: shot.height, mimeType: shot.mimeType,
        ...(captureTrust ? { screenRecordingGranted: captureTrust.granted } : {}),
      },
      remediation: isMacos
        ? [screenRecordingRemediation(holder)]
        : ['Run from an interactive desktop session. If using RDP/VMs, ensure Desktop Duplication or GDI capture is available.'],
    })
  } catch (error) {
    add({
      id: 'display_capture', status: 'fail', summary: failure(error),
      remediation: isMacos
        ? [screenRecordingRemediation(holder)]
        : ['Run from an interactive desktop session. If using RDP/VMs, ensure Desktop Duplication or GDI capture is available.'],
    })
  }
  try {
    const marker = `computer-use-mcp-doctor-${(options.now ?? Date.now)()}`
    let saved = ''
    try {
      saved = isWindows && options.native.readClipboard
        ? options.native.readClipboard()
        : executeFile('pbpaste', [], { env: utf8Env() }).toString()
    } catch { /* clipboard may be empty */ }
    let roundTrip: string
    if (isWindows && options.native.writeClipboard && options.native.readClipboard) {
      options.native.writeClipboard(marker)
      roundTrip = options.native.readClipboard()
      if (saved) options.native.writeClipboard(saved)
    } else {
      executeFile('pbcopy', [], { input: marker, env: utf8Env() })
      roundTrip = executeFile('pbpaste', [], { env: utf8Env() }).toString()
      executeFile('pbcopy', [], { input: saved, env: utf8Env() })
    }
    add({
      id: 'clipboard', status: roundTrip === marker ? 'pass' : 'fail',
      summary: 'Clipboard read/write round trip completed.',
    })
  } catch (error) {
    add({
      id: 'clipboard', status: 'fail', summary: failure(error),
      remediation: ['Ensure the agent host can access the user clipboard and is running in an interactive desktop session.'],
    })
  }
  // Frontmost-app and window enumeration need no Accessibility grant on macOS,
  // so they cannot stand in for it: the UI tree, element actions and input
  // injection are all refused without AXIsProcessTrusted. Ask TCC directly.
  const axTrust = isMacos ? nativePermission(options.native, 'accessibility') : undefined
  try {
    const frontmost = options.native.getFrontmostApp()
    const windows = options.native.listWindows(frontmost?.bundleId)
    const axDenied = axTrust?.granted === false
    add({
      id: isWindows ? 'ui_automation' : 'accessibility',
      status: axDenied ? 'fail' : frontmost ? 'pass' : 'warn',
      summary: axDenied
        ? `Accessibility is not granted to this host process${frontmost ? ` (frontmost app: ${frontmost.bundleId})` : ''}; UI tree, element and input tools will be refused.`
        : frontmost ? `Frontmost app detected: ${frontmost.bundleId}.` : 'No frontmost app detected.',
      details: {
        frontmost, topLevelWindows: windows.length,
        ...(axTrust ? { accessibilityGranted: axTrust.granted } : {}),
      },
      remediation: isMacos
        ? [controlRemediation(macVersion, holder)]
        : ['UI Automation is built into Windows. If controls are missing, run the agent at the same integrity level as the target app.'],
    })
  } catch (error) {
    add({
      id: isWindows ? 'ui_automation' : 'accessibility', status: 'fail', summary: failure(error),
      remediation: isMacos
        ? [controlRemediation(macVersion, holder)]
        : ['Run the agent from an interactive desktop session and avoid crossing elevated/non-elevated integrity boundaries.'],
    })
  }
  if (isMacos) {
    // 8.0: which program macOS checks for every permission above and below. Usually the app above the server; under
    // Claude Desktop the server's own node (Claude starts it through a launcher that disclaims responsibility).
    add({
      id: 'grant_holder',
      status: holder === undefined ? 'warn' : holder.kind === 'server' && holder.version_managed ? 'warn' : 'pass',
      summary: holder === undefined
        ? 'Could not tell which program macOS checks for this server\'s permissions.'
        : holder.kind === 'app'
          ? `macOS checks ${holder.name} for this server's permissions: grant them to ${holder.name}.`
          : `macOS checks this server's own program, ${holder.path}, for its permissions${holder.launched_by ? `, not ${holder.launched_by}: ${holder.launched_by} starts it through a launcher that hands it that responsibility` : ''}.`
            + (holder.version_managed ? ' That path changes when Node is upgraded, and a grant made to it then stops matching.' : ''),
      ...(holder ? { details: { ...holder } } : {}),
      remediation: [holder?.kind === 'server'
        ? `Grant the permissions to ${holder.path} (add it with +, then Cmd+Shift+G and paste the path), or run the server from a terminal app and grant the terminal.${holder.version_managed ? ' A Node at a fixed path (not under Homebrew\'s Cellar or a version manager) keeps its grants across upgrades.' : ''}`
        : 'Grant each permission to the app named here, then restart it.'],
    })
    // 8.0: posting events and listening to them are their own permissions. On macOS 27.3 a host allowed only some apps
    // (Choose Apps) reads as trusted for Accessibility yet may not post events, and its clicks are dropped without an error.
    const post = nativePermission(options.native, 'post_event')
    const listen = nativePermission(options.native, 'listen_event')
    if (post || listen) {
      const limited = axTrust?.granted === true && post?.granted === false
      add({
        id: 'input_events',
        status: limited ? 'warn' : post?.granted === false ? 'fail' : 'pass',
        summary: limited
          ? (hasAppProtectionOverride(macVersion)
            ? 'macOS trusts this host for accessibility but not for posting events: it looks allowed only some apps (Choose Apps). On the 27.3 betas that dropped clicks, drags and scrolls without an error, even to a chosen app; accessibility actions and keys sent with delivery "pid" still reached the chosen apps.'
            : 'macOS trusts this host for accessibility but says it may not post events, so clicks and keys may be dropped without an error.')
          : post?.granted === false
            ? 'macOS says this host may not post events: clicks and keys are refused.'
            : 'macOS lets this host post events.',
        details: {
          ...(post ? { postEvent: post.granted } : {}),
          ...(listen ? { listenEvent: listen.granted } : {}),
          ...(axTrust ? { accessibility: axTrust.granted } : {}),
        },
        remediation: [controlRemediation(macVersion, holder)],
      })
    }
    const result = await options.runScript(
      'applescript', 'tell application "System Events" to count processes', 5_000,
    )
    add({
      id: 'automation', status: result.code === 0 ? 'pass' : 'warn',
      summary: result.code === 0
        ? 'System Events automation responded.'
        : (result.stderr || result.stdout || 'System Events automation did not respond.').trim(),
      remediation: [`Open System Settings > Privacy & Security > Automation and allow ${holderWords(holder)} to control System Events and the target apps when macOS asks.`
        + (holder?.kind === 'server'
          ? ' If macOS never asks, it refused without asking: a Node built with the hardened runtime and no Apple Events entitlement (the nodejs.org installer) cannot be granted Automation; run the server from a terminal app instead.'
          : '')
        + (hasAppProtectionOverride(macVersion) ? ' On macOS 27.3, scripting an app\'s interface through System Events also needs that app under System & App Protection Override.' : '')],
    })
  } else {
    add({ id: 'automation', status: 'skip', summary: 'macOS Automation permissions do not apply on Windows.' })
  }
  if (isWindows) {
    try {
      const executable = options.getPowerShellExe()
      const result = await options.spawnBounded(
        executable,
        ['-NoProfile', '-NonInteractive', '-Command', '$PSVersionTable.PSVersion.ToString()'],
        5_000,
      )
      add({
        id: 'powershell', status: result.code === 0 ? 'pass' : 'fail',
        summary: result.code === 0 ? `${executable}: ${result.stdout.trim()}` : (result.stderr || result.stdout).trim(),
        remediation: ['Install PowerShell 7 or ensure Windows PowerShell is available on PATH.'],
      })
    } catch (error) {
      add({
        id: 'powershell', status: 'fail', summary: failure(error),
        remediation: ['Install PowerShell 7 or ensure Windows PowerShell is available on PATH.'],
      })
    }
  } else {
    add({ id: 'powershell', status: 'skip', summary: 'PowerShell is only required for Windows-specific scripting.' })
  }

  // 7.7.0 (K7): which Linux backends this session uses (window list, capture, input), so a missing one is named.
  if (isLinux && typeof options.native.getLinuxBackends === 'function') {
    try {
      const backends = options.native.getLinuxBackends()
      const listed = typeof backends.windowList === 'string'
      const capture = Boolean(backends.screenshot) || backends.screenshotPortal === true
      const partial = backends.windowList === 'wmctrl-xwayland'
      add({
        id: 'linux_backends', status: listed && capture && backends.input && !partial ? 'pass' : 'warn',
        summary: `${backends.session} (${backends.compositor}): windows via ${listed ? backends.windowList : 'nothing'}, `
          + `capture via ${backends.screenshot ?? (backends.screenshotPortal ? 'the desktop portal' : 'nothing')}, input via ${backends.input ?? 'nothing'}.`,
        details: backends,
        remediation: [
          ...(!listed ? [`Window listing failed: ${(backends.windowList as { error?: string } | undefined)?.error ?? 'unknown'}.`] : []),
          ...(partial ? ['GNOME on Wayland lists only XWayland windows to other programs (Shell.Eval is disabled since GNOME 41).'] : []),
          ...(!capture ? ['Install grim (sway, Hyprland), scrot or ImageMagick (X11), or python3-gi for the desktop portal (GNOME, KDE).'] : []),
          ...(!backends.input ? [backends.session === 'wayland'
            ? 'Use GNOME 46 or KDE Plasma 6.1 or later (input through the RemoteDesktop portal and libei), or an X11 session. ydotool with its daemon is the last resort: it needs /dev/uinput, which lets any program type anywhere.'
            : 'Install xdotool.'] : []),
        ],
      })
    } catch (error) {
      add({ id: 'linux_backends', status: 'warn', summary: failure(error) })
    }
  }

  const config = options.policyConfig
  add({
    id: 'policy',
    status: config.approvalTokenConfigured
      || (!config.approvalRequiredForAll && config.requireApprovalFor.length === 0
        && !config.destructiveRequiresApproval)
      ? 'pass' : 'warn',
    summary: 'Policy configuration loaded.',
    details: options.policyStatus(),
    remediation: ['Set COMPUTER_USE_APPROVAL_TOKEN when enabling approval-gated tools. Use COMPUTER_USE_ALLOWED_APPS / COMPUTER_USE_BLOCKED_APPS to constrain app control.'],
  })
  add({
    id: 'audit', status: options.auditEnabled ? 'pass' : 'warn',
    summary: options.auditEnabled
      ? `Audit JSONL enabled at ${options.auditLogPath}.`
      : 'Audit logging disabled.',
    remediation: ['Set COMPUTER_USE_AUDIT_LOG=/path/to/audit.jsonl to enable structured audit logging, or COMPUTER_USE_AUDIT_LOG=false to disable explicitly.'],
  })
  try {
    const overlay = options.native.agentPointerOverlayStatus?.()
    add({
      id: 'native_agent_pointer_overlay', status: overlay ? 'pass' : 'warn',
      summary: overlay
        ? 'Native non-activating overlay pointer is available.'
        : 'Native overlay pointer is not exposed by this native binary.',
      details: overlay,
      remediation: ['Rebuild or reinstall the native module. The virtual pointer state and screenshot overlay remain available as a fallback.'],
    })
  } catch (error) {
    add({
      id: 'native_agent_pointer_overlay', status: 'warn', summary: failure(error),
      remediation: ['Rebuild or reinstall the native module. The virtual pointer state and screenshot overlay remain available as a fallback.'],
    })
  }

  if (options.agentDesktop) {
    try {
      const state = await options.agentDesktop()
      if (!isMacos) {
        add({ id: 'agent_helper', status: 'skip', summary: 'The ScreenCaptureKit/Vision helper (read_window_text, click_text) is macOS only.' })
      } else if (state.helper) {
        add({
          id: 'agent_helper', status: state.helper.ok ? 'pass' : 'warn',
          summary: state.helper.ok
            ? `Agent helper ready${state.helper.sck ? ' (ScreenCaptureKit window and display capture + Vision OCR)' : ' (Vision OCR; capture needs macOS 14)'}.`
            : `Agent helper unavailable: ${state.helper.reason}`,
          details: state.helper.path ? { path: state.helper.path } : undefined,
          remediation: [state.helper.remediation ?? 'Install the Xcode Command Line Tools (xcode-select --install) so swiftc can build the helper.'],
        })
      }
      if (state.guard) {
        const clock = state.guard.clockAvailable
        add({
          id: 'user_active_guard',
          status: state.guard.enabled === false ? 'skip' : clock ? 'pass' : 'warn',
          summary: state.guard.enabled === false
            ? 'User-active guard disabled (COMPUTER_USE_USER_IDLE_MS=0).'
            : clock
              ? `Refusing focus changes and HID input within ${String(state.guard.thresholdMs)} ms of physical input (last input ${String(state.guard.msSinceInput)} ms ago).`
              : 'The physical-input clock is unavailable, so the user-active guard cannot tell when the user is working and allows every call'
                + (isMacos ? '; taking over and the emergency chord listen through the same Input Monitoring grant and are off too.' : '.'),
          details: state.guard,
          remediation: [isMacos
            ? inputMonitoringRemediation(macVersion, holder)
            : 'Set COMPUTER_USE_USER_IDLE_MS to tune the threshold (0 disables).'],
        })
      }
      if (isMacos) {
        const records = state.pidDelivery ?? []
        add({
          id: 'pid_delivery', status: state.pidSupported ? 'pass' : 'warn',
          summary: state.pidSupported
            ? `Pid delivery available; observed for ${records.length} app(s): ${records.map(r => {
              const keyboard = (r.keyboard as { outcome?: string } | undefined)?.outcome
              const pointer = (r.pointer as { outcome?: string } | undefined)?.outcome
              return `${String(r.bundleId)} (keyboard ${keyboard ?? 'untried'}, pointer ${pointer ?? 'untried'})`
            }).join(', ') || 'none yet'}.`
            : 'This native module has no pid delivery (CGEventPostToPid).',
          details: { records },
          remediation: ['Rebuild the native module (npm run build:native) or reinstall the package.'],
        })
      }
    } catch (error) {
      add({ id: 'agent_helper', status: 'warn', summary: failure(error) })
    }
  }

  if (options.blenderBridge) {
    try {
      add({ id: 'blender_bridge', ...await options.blenderBridge() })
    } catch (error) {
      add({ id: 'blender_bridge', status: 'warn', summary: failure(error) })
    }
  }

  if (options.controlStatus) {
    try {
      const control = options.controlStatus()
      const card = control.card as { enabled?: boolean; presenter?: string; launched?: boolean; error?: string | null } | undefined
      // Linux: the card needs an X display (XWayland on Wayland) and python3-gi with GTK 3; say so before it is needed.
      let linuxProblem: string | undefined
      if (isLinux && card?.enabled && !card.launched && !card.error) {
        if (!process.env.DISPLAY) linuxProblem = 'no X display (DISPLAY is unset; on Wayland, XWayland must be running)'
        else {
          const probe = await options.spawnBounded('python3', ['-c', "import gi; gi.require_version('Gtk', '3.0'); from gi.repository import Gtk"], 5_000)
            .catch(error => ({ code: 1, stdout: '', stderr: failure(error), timedOut: false }))
          if (probe.code !== 0) linuxProblem = `python3-gi with GTK 3 is missing (${probe.stderr.trim().split('\n').pop() ?? 'import failed'})`
        }
      }
      add({
        id: 'status_card',
        status: !card?.enabled ? 'skip' : card.error || linuxProblem ? 'warn' : 'pass',
        summary: !card?.enabled
          ? isWindows
            // 7.7.0: on by default on Windows, so off means someone set it off.
            ? 'Desktop status card off (COMPUTER_USE_STATUS_CARD=false; unset it to show the person what the agent does, with Pause and Stop).'
            : 'Desktop status card off (set COMPUTER_USE_STATUS_CARD=true to show the person what the agent does, with Pause and Stop).'
          : card.error
            ? `Desktop status card could not start: ${card.error}`
            : linuxProblem
              ? `Desktop status card cannot start: ${linuxProblem}.`
              : `Desktop status card ${card.launched ? 'shown' : 'ready'} (${card.presenter}); control state ${String(control.state)}.`
                + (isLinux ? ' It reserves a strip on the right of the desktop; captures paint it grey and clicks on it are refused.' : ''),
        details: control,
        remediation: [platform === 'darwin'
          ? 'The macOS card is compiled on first use with swiftc (Xcode Command Line Tools).'
          : platform === 'win32' ? 'The Windows card needs powershell.exe on PATH.'
            : isLinux ? 'The Linux card needs python3-gi and GTK 3 (Debian and Ubuntu: sudo apt install python3-gi gir1.2-gtk-3.0) and an X display, which GNOME and KDE Wayland provide through XWayland.'
              : 'No card on this platform yet; the control state still applies.'],
      })
    } catch (error) {
      add({ id: 'status_card', status: 'warn', summary: failure(error) })
    }
  }

  // 8.0 (desktop extras): what the status card shows as icons, for an agent that asks before a long job.
  if (options.machine) {
    try {
      const { reading, alerts } = options.machine()
      add({
        id: 'machine',
        status: alerts.length ? 'warn' : 'pass',
        summary: alerts.length ? alerts.map(alert => alert.text).join(' ') : 'Battery, disk, network, temperature and memory are fine.',
        details: reading,
        remediation: ['A low battery, a nearly full disk, no network, heat or low memory can end a long task partway: tell the person before starting one.'],
      })
    } catch (error) {
      add({ id: 'machine', status: 'warn', summary: `The machine could not be read: ${failure(error)}` })
    }
  }

  const count = (status: DoctorStatus) => checks.filter(check => check.status === status).length
  return {
    ok: count('fail') === 0,
    summary: { passed: count('pass'), warned: count('warn'), failed: count('fail'), skipped: count('skip') },
    platform: {
      os: platform,
      arch: options.arch ?? process.arch,
      node: options.nodeVersion ?? process.version,
    },
    checks,
  }
}
