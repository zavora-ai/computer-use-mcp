/**
 * The result contract (7.7.0, K1).
 *
 * Every action reply says what happened, honestly, and every refusal says what to do next, from this one table:
 *
 * - `effect`: `verified` (the result was read back and matches), `changed` (the target visibly changed after the
 *   action, but the intended state was not read back), `no_visible_change` (it looked the same before and after: the
 *   action probably did nothing) or `unverified` (the input was posted and nothing confirms it landed).
 * - `route`: how the action was carried out (`input`, `accessibility`, `window`, `script`, `system`, `clipboard`,
 *   `pointer_overlay`, `batch`), and `delivery` (`hid` or `pid`) for input.
 * - `hint`: what to do now, at most 240 characters.
 * - `next_call`: one call that is always safe to run as is: a read-only tool, never one that changes anything.
 *
 * Competitors converged on this in October 2026 (cua-driver #5493 and #5586, Peekaboo 4.9.5): agents stopped at the
 * first refusal even when a working route existed, and reported success for clicks nothing had confirmed.
 */

import { callMutates, getToolMeta } from '../tool-catalog.js'
import { APP_PROTECTION_OVERRIDE_SETTINGS, controlRemediation, hasAppProtectionOverride, screenRecordingRemediation } from './macos-grants.js'
import type { ToolResult } from '../result.js'

export type Effect = 'verified' | 'changed' | 'no_visible_change' | 'unverified'
export type Route = 'input' | 'accessibility' | 'window' | 'script' | 'system' | 'clipboard' | 'pointer_overlay' | 'batch'

export interface NextCall {
  tool: string
  arguments: Record<string, unknown>
}

export interface ActionContract {
  effect: Effect
  route: Route
  delivery?: 'hid' | 'pid'
  hint?: string
  next_call?: NextCall
  /** 8.0: with `verify`, where the target changed and by how much (window points). */
  change?: Record<string, unknown>
  /** 8.0: a likely reason an action changed nothing, or why it may be dropped (macOS 27.3's per-app grant). */
  possible_cause?: string
  /** 8.0: `type {check}`: whether the text was read back, and how. */
  check?: Record<string, unknown>
}

export const HINT_MAX = 240

/** Whether a tool can be called in this session (its profile and platform); defaults to every catalog tool. */
export type ToolAvailable = (tool: string) => boolean

/**
 * Calls that may be suggested: never one that changes anything, and one this session can call. A read-only mode of a
 * tool that can change things counts (8.0: `status_items {}`, `notification {action: "list"}`, `system_settings {}`).
 */
function safe(call: NextCall | undefined, available: ToolAvailable = () => true): NextCall | undefined {
  if (!call) return undefined
  const meta = getToolMeta(call.tool)
  return meta && !callMutates(call.tool, call.arguments) && available(call.tool) ? call : undefined
}

function clip(text: string): string {
  return text.length <= HINT_MAX ? text : `${text.slice(0, HINT_MAX - 1)}…`
}

const INPUT_TOOLS = new Set([
  'click', 'left_click', 'right_click', 'middle_click', 'double_click', 'triple_click', 'click_text',
  'mouse_move', 'left_click_drag', 'mouse_drag', 'left_mouse_down', 'left_mouse_up', 'scroll', 'type', 'key', 'hold_key',
  'multi_select', 'multi_edit', 'openai_computer',
])
const ACCESSIBILITY_TOOLS = new Set(['click_element', 'set_value', 'press_button', 'select_menu_item', 'fill_form'])
const WINDOW_TOOLS = new Set([
  'open_application', 'activate_app', 'activate_window', 'hide_app', 'unhide_app', 'resize_window', 'arrange_windows',
  'create_agent_space', 'move_window_to_space', 'remove_window_from_space', 'destroy_space',
])

export function routeFor(tool: string): Route {
  if (INPUT_TOOLS.has(tool)) return 'input'
  if (ACCESSIBILITY_TOOLS.has(tool)) return 'accessibility'
  if (WINDOW_TOOLS.has(tool)) return 'window'
  if (tool === 'run_script') return 'script'
  if (tool === 'write_clipboard') return 'clipboard'
  if (tool === 'agent_pointer') return 'pointer_overlay'
  if (tool === 'run_steps') return 'batch'
  return 'system'
}

/** The window or app a call was aimed at, as arguments for an observation of it. */
export function targetArgs(args: Record<string, unknown>): Record<string, unknown> {
  if (typeof args.target_window_id === 'number') return { target_window_id: args.target_window_id }
  if (typeof args.window_id === 'number') return { target_window_id: args.window_id }
  if (typeof args.target_app === 'string' && args.target_app) return { target_app: args.target_app }
  return {}
}

/** The cheapest way to see whether an action landed, for this platform. */
export function observeCall(args: Record<string, unknown>, platform: NodeJS.Platform = process.platform): NextCall {
  const target = targetArgs(args)
  if (platform === 'darwin' && Object.keys(target).length) {
    return { tool: 'wait_for_stable', arguments: { ...target, quiet_ms: 300, timeout_ms: 3000 } }
  }
  return { tool: 'screenshot', arguments: target }
}

/** What an action did by default, when its handler did not say more. */
export function defaultContract(tool: string, args: Record<string, unknown>, platform: NodeJS.Platform = process.platform): ActionContract {
  const route = routeFor(tool)
  switch (route) {
    case 'input':
      return {
        effect: 'unverified', route, delivery: args.delivery === 'pid' ? 'pid' : 'hid',
        hint: 'The input was posted; nothing confirms it landed. Look before relying on it: a screenshot (a region is cheapest) or a wait.',
        next_call: observeCall(args, platform),
      }
    case 'accessibility':
      return {
        effect: 'unverified', route,
        hint: 'The control accepted the action; its effect was not read back. Check the result before the next step.',
        next_call: observeCall(args, platform),
      }
    case 'clipboard':
      return { effect: 'verified', route }
    case 'pointer_overlay':
      return { effect: 'verified', route }
    case 'script':
      return {
        effect: 'unverified', route,
        hint: 'The script ran; its output above is the only evidence of what it did. Check the app if it changed state.',
      }
    case 'window':
      return { effect: 'unverified', route, next_call: { tool: 'get_frontmost_app', arguments: {} } }
    case 'batch':
      return { effect: 'unverified', route }
    default:
      return { effect: tool === 'filesystem' || tool === 'registry' ? 'verified' : 'unverified', route }
  }
}

// ── Refusals ────────────────────────────────────────────────────────────────

interface RefusalAdvice {
  hint: string
  next?: (args: Record<string, unknown>, tool: string, payload: Record<string, unknown>) => NextCall | undefined
  /** 8.0: what the person changes, for the running system (a macOS permission's pane moved twice in macOS 27). */
  fix?: () => string | undefined
}

const wait = (seconds: number): NextCall => ({ tool: 'wait', arguments: { duration: seconds } })
const controlStatus: NextCall = { tool: 'control_status', arguments: {} }

/** One table: every refusal code the server returns, with what to do and one safe call to make. */
export const REFUSALS: Readonly<Record<string, RefusalAdvice>> = {
  user_active: {
    hint: 'The person is using the keyboard or mouse; the call was refused, not queued. Wait a moment and retry, use delivery "pid" where supported, or ask them. Never force it unless they asked.',
    next: () => wait(2),
  },
  paused_by_user: {
    hint: 'The person paused the agent from the status card. Observation still works; wait and retry, or report what you have.',
    next: () => controlStatus,
  },
  stopped_by_user: {
    hint: 'The person stopped the agent. Nothing that changes the desktop runs again in this session: report what you have and finish.',
    next: () => controlStatus,
  },
  session_finished: {
    hint: 'The person ended the computer-use session from the end-of-work card. Nothing on the desktop runs again: report what you did and finish.',
    next: () => controlStatus,
  },
  asks_for_secret: {
    hint: 'A status-card question may not ask for a password, a code or a key. Use hand_off so the person types it into the app themselves.',
  },
  looks_like_control: {
    hint: 'A status-card button may not read like the card\'s own controls or a decision. Name the answer itself ("Use the blue one", "Skip").',
  },
  strokes_stopped: {
    hint: 'The batch of strokes was stopped part way (a pause, a stop, the person taking over, or a cancel). The reply says how many ran; measure or look before doing the rest.',
    next: () => controlStatus,
  },
  measure_unavailable: {
    hint: 'Measuring a capture needs the macOS capture helper (macOS 14 or later). Look with screenshot or zoom instead.',
  },
  target_not_found: {
    hint: 'The target image must be an existing PNG or JPEG file: a white shape on black, placed with place [scale, x, y].',
  },
  taken_over: {
    hint: 'The person took over the mouse or keyboard. Wait until control_status says running again, then look before acting.',
    next: () => controlStatus,
  },
  status_card_protected: {
    hint: 'That point is on the status card the person uses to pause or stop the agent. Never press it; aim elsewhere.',
    next: () => controlStatus,
  },
  card_mask_unavailable: {
    hint: 'The status card could not be masked out of the capture, so it was withheld. Report it; the person can rebuild or turn the card off.',
    next: () => controlStatus,
  },
  emergency_stop_active: {
    hint: 'The emergency stop is latched; nothing that changes the desktop runs until the host resets it. Report and finish.',
    next: () => controlStatus,
  },
  screen_locked: {
    hint: 'The screen is locked, so input and captures go nowhere. Ask the person to unlock it; do not try to type a password.',
    next: () => controlStatus,
  },
  // 8.0.2: locked mode.
  locked_route_unavailable: {
    hint: 'Behind the lock only scripts addressed to the apps the person allowed, file work and the clipboard run. Anything else waits until they unlock: ask_person or confirm_action show their card then.',
    next: () => ({ tool: 'locked_mode', arguments: {} }),
  },
  locked_mode_other_session: {
    hint: 'Another session armed locked mode; only it works behind the lock. Wait until the person unlocks.',
    next: () => controlStatus,
  },
  locked_mode_unavailable: {
    hint: 'Locked mode is off here (the operator did not turn it on, or an administrator blocked it). Work only while the screen is unlocked.',
  },
  locked_mode_needs_unlocked_screen: {
    hint: 'Arm locked mode before the person locks: they agree on the status card, which the lock hides. Ask them when they are back.',
    next: () => controlStatus,
  },
  locked_mode_needs_consent: {
    hint: 'Locked mode needs the person to agree on the status card or through the host, and neither is available. Work while the screen is unlocked.',
  },
  locked_mode_declined: {
    hint: 'The person did not agree to work behind the lock. Do the work while the screen is unlocked, or ask them again later.',
  },
  locked_mode_armed: {
    hint: 'Locked mode is already armed. locked_mode {} shows it; disarm first to change the task, apps or time.',
    next: () => ({ tool: 'locked_mode', arguments: {} }),
  },
  locked_app_refused: {
    hint: 'The lock screen and sign-in prompts can never be allowed. Name the apps the task needs.',
  },
  session_disconnected: {
    hint: 'The Remote Desktop session is disconnected; input and captures go nowhere until someone reconnects. Report it.',
    next: () => controlStatus,
  },
  secure_desktop: {
    hint: 'A UAC prompt or the sign-in screen has the input, and Windows keeps other processes out of it. Ask the person to answer it.',
    next: () => wait(3),
  },
  input_blocked: {
    hint: 'Windows blocked the input: the foreground window is elevated (administrator) or protected. Use accessibility tools, run elevated, or ask the person.',
    next: () => ({ tool: 'get_frontmost_app', arguments: {} }),
  },
  focus_failed: {
    hint: 'The target could not be brought to the front. Follow suggestedRecovery (activate_window, unhide_app or open_application), or use delivery "pid".',
    next: (_args, _tool, payload) => {
      const bundle = typeof payload.requestedBundleId === 'string' && payload.requestedBundleId ? payload.requestedBundleId : undefined
      return { tool: 'list_windows', arguments: bundle ? { bundle_id: bundle } : {} }
    },
  },
  window_not_found: {
    hint: 'That window is gone or the id is wrong. List the windows and pick it again.',
    next: (args) => ({ tool: 'list_windows', arguments: typeof args.target_app === 'string' ? { bundle_id: args.target_app } : {} }),
  },
  window_minimized: {
    hint: 'The window is minimised, so there is nothing on screen to capture or click. Restore it with activate_window or unhide_app.',
    next: (args) => ({ tool: 'list_windows', arguments: typeof args.target_app === 'string' ? { bundle_id: args.target_app } : {} }),
  },
  app_not_found: {
    hint: 'No running app matches. Find its id, then open it.',
    next: (args) => ({ tool: 'discover_applications', arguments: typeof args.bundle_id === 'string' ? { query: args.bundle_id } : {} }),
  },
  activation_failed: {
    hint: 'The app or window did not come to the front. It may be hidden, still launching, or behind a dialog: look at what is in front, then retry or unhide it.',
    next: () => ({ tool: 'get_frontmost_app', arguments: {} }),
  },
  not_activated: {
    hint: 'The app did not come to the front. It may be hidden, launching, or behind a dialog; check, then activate it again.',
    next: () => ({ tool: 'get_frontmost_app', arguments: {} }),
  },
  approval_required: {
    hint: 'A person must approve this call (the host asks them, or a configured approval token goes in _meta). Ask them; do not retry unchanged.',
    next: () => ({ tool: 'policy_status', arguments: {} }),
  },
  policy_denied: {
    hint: 'Policy forbids this action or target. Choose another route, or ask the person to change the policy.',
    next: () => ({ tool: 'policy_status', arguments: {} }),
  },
  locked_by_pid: {
    hint: 'Another computer-use server holds the desktop lock. Wait for it, or stop that session.',
    next: () => wait(2),
  },
  invalid_arguments: {
    hint: 'The arguments do not match the tool\'s schema; the errors name each path. Fix them and call again.',
    next: (_args, tool) => ({ tool: 'get_tool_metadata', arguments: { tool_name: tool } }),
  },
  platform_unsupported: {
    hint: 'This platform cannot do that. Follow remediation, or ask get_tool_guide for the route that works here.',
    next: (_args, tool) => ({ tool: 'get_tool_guide', arguments: { task: tool.replace(/_/g, ' ') } }),
  },
  pid_delivery_unsupported: {
    hint: 'Background (pid) delivery is not available for this tool or platform. Use delivery "hid" with the target focused.',
    next: () => ({ tool: 'get_target', arguments: {} }),
  },
  pid_target_missing: {
    hint: 'Background delivery needs a running target: pass target_app or target_window_id, or set_target first.',
    next: () => ({ tool: 'get_target', arguments: {} }),
  },
  native_capability_missing: {
    hint: 'The native module predates this capability. Rebuild it (npm run build:native) or reinstall the package.',
    next: () => ({ tool: 'doctor', arguments: { include_remediation: true } }),
  },
  // 8.0: mouse_drag {pressure}, a pen on every platform.
  pressure_unsupported: {
    hint: 'No pen for this call: the native module has none here, or the button is not left (a pen draws with its tip). Follow remediation, or omit pressure for a mouse drag.',
    next: () => ({ tool: 'doctor', arguments: { include_remediation: true } }),
  },
  pen_unavailable: {
    hint: 'The pen device could not be made or used; the message says why and what the person changes (Linux: access to /dev/uinput; Windows 10 1809 or later). Nothing was drawn as a mouse instead: omit pressure for that.',
    next: () => ({ tool: 'doctor', arguments: { include_remediation: true } }),
  },
  pen_misplaced: {
    hint: 'The pen did not land where it was sent, so the tip never went down and nothing was drawn. The message says where it went and why; omit pressure for a mouse drag.',
    next: (args) => ({ tool: 'screenshot', arguments: targetArgs(args) }),
  },
  accessibility_permission_denied: {
    hint: 'macOS refused this: the program it checks is not trusted for control, or (macOS 27.3) this app is not among those it may control. `fix` says what the person changes; then they restart the host.',
    next: () => ({ tool: 'doctor', arguments: { include_remediation: true } }),
    fix: () => (process.platform === 'darwin' ? controlRemediation() : undefined),
  },
  // 8.0: the capture paths name Screen Recording when it is missing; macOS asks the person again about once a month.
  screen_recording_permission_denied: {
    hint: 'The program macOS checks may not record the screen, so the capture is empty or misses windows. `fix` says what the person changes; a grant that worked may need confirming again.',
    next: () => ({ tool: 'doctor', arguments: { include_remediation: true } }),
    fix: () => (process.platform === 'darwin' ? screenRecordingRemediation() : undefined),
  },
  screen_recording_denied: {
    hint: 'The program macOS checks may not record the screen, so the capture is empty or misses windows. `fix` says what the person changes; a grant that worked may need confirming again.',
    next: () => ({ tool: 'doctor', arguments: { include_remediation: true } }),
    fix: () => (process.platform === 'darwin' ? screenRecordingRemediation() : undefined),
  },
  helper_busy: {
    hint: 'Another capture is running; this one gave up waiting. Retry in a moment.',
    next: () => wait(1),
  },
  helper_timeout: {
    hint: 'The capture helper did not answer in time and was stopped. Retry once; if it repeats, run doctor.',
    next: () => ({ tool: 'doctor', arguments: { include_remediation: true } }),
  },
  element_not_found: {
    hint: 'No control matched. Use similarLabels if offered, or look at the tree (find_element with a looser label) before trying coordinates.',
    next: (args) => typeof args.window_id === 'number' ? { tool: 'get_ui_tree', arguments: { window_id: args.window_id, max_depth: 6 } } : undefined,
  },
  // 7.7.0 (Windows): a role UI Automation has no control type for.
  unknown_role: {
    hint: 'That role is not one Windows reports. Use a role from valid_roles (similar_roles are the closest), as get_ui_tree shows them.',
    next: (args) => typeof args.window_id === 'number' ? { tool: 'get_ui_tree', arguments: { window_id: args.window_id, max_depth: 6 } } : undefined,
  },
  outside_display: {
    hint: 'Those coordinates are not on any display. Take a screenshot and map the point again with the mapping it states.',
    next: (args) => ({ tool: 'screenshot', arguments: targetArgs(args) }),
  },
  step_failed: {
    hint: 'A run_steps step failed; the steps before it ran. Look at the current state, then continue from the failed step.',
    next: (args) => ({ tool: 'screenshot', arguments: targetArgs(args) }),
  },
  // 8.0: the person's turn.
  sign_in_required: {
    hint: 'A sign-in or verification screen is the person\'s to complete; they were asked on the status card. Tell them, then wait until control_status says running and look before going on.',
    next: () => controlStatus,
  },
  handed_off: {
    hint: 'The person has the desktop to finish something only they should do. Wait until control_status says running, then look before acting.',
    next: () => controlStatus,
  },
  touch_unsupported: {
    hint: 'No touch route here (macOS has none; on Linux /dev/uinput must be writable). Use the app\'s keyboard or scroll equivalent.',
    next: () => ({ tool: 'doctor', arguments: {} }),
  },
  would_take_over: {
    hint: 'Background mode: this would take the person\'s screen (activate an app, move the pointer, post hardware input). Use the route next_call names, hand the step to the person, or ask them to allow foreground mode.',
    next: () => ({ tool: 'set_mode', arguments: {} }),
  },
  agent_display_unsupported: {
    hint: 'No agent display on this system (the message says why). Background mode works without taking the person\'s screen.',
    next: () => ({ tool: 'set_mode', arguments: {} }),
  },
  agent_display_unavailable: {
    hint: 'The agent display could not start; the remediation names what to install. Background mode works meanwhile.',
    next: () => ({ tool: 'doctor', arguments: {} }),
  },
  mode_locked: {
    hint: 'The operator keeps this session in background mode. Work through accessibility and per-process input, or hand steps to the person.',
    next: () => controlStatus,
  },
  desktop_handed_off: {
    hint: 'The desktop was handed between agents on this machine. control_status shows who has it; hand_off {action: "claim"} takes it if it was offered to you.',
    next: () => controlStatus,
  },
  handoff_not_for_you: {
    hint: 'The desktop was offered to another agent by name. Wait for it, or ask the person.',
    next: () => controlStatus,
  },
  handoff_local_only: {
    hint: 'The desktop is handed only between MCP clients on this machine.',
    next: () => controlStatus,
  },
  handoff_unavailable: {
    hint: 'Hand-off between agents needs the session lock, which is off here. Coordinate in the conversation instead.',
    next: () => controlStatus,
  },
  drop_refused: {
    hint: 'The point you dropped on took nothing. Look: drop on the app\'s drop area (an attachment well, an upload box, a folder), or use its own upload or attach command.',
    next: (args) => ({ tool: 'screenshot', arguments: targetArgs(args) }),
  },
  drop_not_started: {
    hint: 'The drag never started: the press did not reach the drag source. Pass a from point on a clear part of the screen and retry once.',
    next: (args) => ({ tool: 'screenshot', arguments: targetArgs(args) }),
  },
  drag_source_unavailable: {
    hint: 'The drag source could not be built or started (it needs the Xcode Command Line Tools). Attach the file through the app\'s own command instead.',
    next: () => ({ tool: 'doctor', arguments: {} }),
  },
  file_not_found: {
    hint: 'No file is at that path. Check it (an absolute path) before trying again.',
    next: () => undefined,
  },
  recording_active: {
    hint: 'A recording is already running. Stop it with record_screen {action: "stop"} before starting another.',
    next: () => ({ tool: 'record_screen', arguments: { action: 'status' } }),
  },
  not_recording: {
    hint: 'Nothing is being recorded. record_screen {action: "start"} starts a recording.',
    next: () => ({ tool: 'record_screen', arguments: { action: 'status' } }),
  },
  recording_refused: {
    hint: 'That window belongs to a credential manager and is never recorded. Record another window or the display (it leaves them out).',
    next: () => ({ tool: 'list_windows', arguments: {} }),
  },
  recorder_unavailable: {
    hint: 'The recorder could not be built or started; the remediation says what is missing. doctor reports the capture helper the same way.',
    next: () => ({ tool: 'doctor', arguments: {} }),
  },
  recorder_failed: {
    hint: 'The recorder stopped before it started recording; the message says why. A closed window ends a window recording too.',
    next: () => ({ tool: 'record_screen', arguments: { action: 'status' } }),
  },
  stale_ref: {
    hint: 'That ref no longer matches a control where it was. Observe the window again and use a current ref.',
    next: (args) => ({ tool: 'observe', arguments: targetArgs(args) }),
  },
  drag_and_drop_session: {
    hint: 'A drag from a background (pid) delivery never drops. Drag with delivery hid while the app is in front.',
    next: (args) => ({ tool: 'screenshot', arguments: targetArgs(args) }),
  },
  // 8.0 (dock): the Dock, the taskbar, the panel.
  dock_unsupported: {
    hint: 'This desktop does not let a program make that change (the message says why). Tell the person, or hand_off for them to do it.',
    next: (args, _tool, payload) => typeof args.app === 'string' && /person/.test(String(payload.message ?? ''))
      ? { tool: 'hand_off', arguments: { message: `Please ${args.action === 'unpin' ? 'unpin' : 'pin'} ${args.app} for me: the system does not let a program do it.` } }
      : controlStatus,
  },
  dock_failed: {
    hint: 'The desktop refused the change or could not be read (the message has its words). Read it again with dock {action: "get"} before retrying.',
    next: () => controlStatus,
  },
  not_pinned: {
    hint: 'That app is not pinned, so there was nothing to unpin. dock {action: "get"} lists what is pinned.',
    next: () => controlStatus,
  },
  // 8.0 (system keys): a key this platform has no event for, a chord that is the person's, a press that failed.
  system_key_unavailable: {
    hint: 'This platform has no such key or shortcut; the message says what does the job here.',
    next: () => controlStatus,
  },
  key_refused: {
    hint: 'That chord ends or leaves the person\'s session, or only the person may press it. Ask them if it is needed.',
    next: (args) => ({ tool: 'hand_off', arguments: { message: `Please press ${typeof args.text === 'string' ? args.text : 'the keys'} yourself if you want it: I may not.` } }),
  },
  system_key_failed: {
    hint: 'The system refused the key or the command (its words are in the message). Do not retry blindly.',
    next: () => controlStatus,
  },
  // 8.0 (desktop extras): opening files and links, default apps, the clipboard, notifications, status icons, the disk.
  disk_full: {
    hint: 'Too little space is free for a recording. Tell the person; they can free space or point COMPUTER_USE_RECORDING_DIR at another disk.',
    next: () => controlStatus,
  },
  option_not_found: {
    hint: 'That is not one of the choices here; options in the reply lists them (pass an id or a name).',
    next: () => ({ tool: 'system_settings', arguments: {} }),
  },
  unknown_type: {
    hint: 'The system knows no such file type or link scheme. Name an extension (pdf), a MIME type (application/pdf) or a scheme (mailto:).',
    next: () => controlStatus,
  },
  would_run_code: {
    hint: 'Opening that file would run code. Use run_script, held to its approval rules, or open_application with bundle_id for an app.',
    next: () => controlStatus,
  },
  scheme_refused: {
    hint: 'Links of that kind can make an app act, so they are not opened. http, https and mailto open; the operator can allow more.',
    next: () => controlStatus,
  },
  open_failed: {
    hint: 'The system would not open it (its words are in the message). Check the path, and that the app can open that kind of file.',
    next: () => controlStatus,
  },
  clipboard_failed: {
    hint: 'The clipboard could not be read or written (the message has the system\'s words). Retry once; on Linux check wl-clipboard or xclip.',
    next: () => controlStatus,
  },
  not_an_image: {
    hint: 'That file is not an image the system can read. Pass a PNG, JPEG, GIF, TIFF, BMP, HEIC or WebP file.',
    next: () => controlStatus,
  },
  notification_failed: {
    hint: 'The notification could not be sent or read (the message has the system\'s words).',
    next: () => controlStatus,
  },
  notifications_unsupported: {
    hint: 'This system keeps other apps\' notifications from this server; it can only send them. Ask the person what a notification said.',
    next: () => controlStatus,
  },
  notification_not_found: {
    hint: 'That notification is no longer on screen (banners leave after a few seconds). List them again.',
    next: () => ({ tool: 'notification', arguments: { action: 'list' } }),
  },
  no_such_button: {
    hint: 'The notification has no button by that label; buttons in the reply lists the ones it has.',
    next: () => ({ tool: 'notification', arguments: { action: 'list' } }),
  },
  status_items_unsupported: {
    hint: 'This desktop shows no status icons a program can reach (the message says why).',
    next: () => controlStatus,
  },
  status_items_failed: {
    hint: 'The status icon could not be read or pressed (the message has the reason). List them again before retrying.',
    next: () => ({ tool: 'status_items', arguments: {} }),
  },
  status_item_not_found: {
    hint: 'No status icon by that id or name; names in the reply lists them.',
    next: () => ({ tool: 'status_items', arguments: {} }),
  },
  status_item_moved: {
    hint: 'The status icons changed since they were listed. List them again and use the new id.',
    next: () => ({ tool: 'status_items', arguments: {} }),
  },
  ambiguous_item: {
    hint: 'Several match; pass one of the ids in matches.',
    next: () => controlStatus,
  },
  menu_item_not_found: {
    hint: 'The menu has no item by that label; available lists what it has. Labels match without case; keep any ellipsis (…).',
    next: () => ({ tool: 'status_items', arguments: {} }),
  },
  menu_item_disabled: {
    hint: 'That item is greyed out, so pressing it does nothing. Something else must happen first.',
    next: () => controlStatus,
  },
  no_submenu: {
    hint: 'That item opens no submenu, so the rest of path cannot be reached. Shorten path.',
    next: () => controlStatus,
  },
  // 8.0 (desktop controls): the trash, shortcuts, system settings.
  settings_unsupported: {
    hint: 'This system has no public route for that (the message says why). Tell the person, or hand_off for them to do it.',
    next: () => controlStatus,
  },
  settings_failed: {
    hint: 'The system refused the change or could not be read (its words are in the message). Read the settings again before retrying.',
    next: () => controlStatus,
  },
  shortcut_not_found: {
    hint: 'No shortcut by that name; available lists the shortcuts there are. If none fits, ask the person to make one.',
    next: () => controlStatus,
  },
  shortcut_failed: {
    hint: 'The shortcut ran and failed (its words are in the message). Do not retry blindly: tell the person.',
    next: () => controlStatus,
  },
  trash_failed: {
    hint: 'The trash refused it (the system\'s words are in the message). Check the path, and whether the person may change it.',
    next: () => controlStatus,
  },
  restore_failed: {
    hint: 'The item could not be moved back (the system\'s words are in the message). It is still in the trash.',
    next: () => controlStatus,
  },
  not_in_trash: {
    hint: 'Nothing in the trash came from that path. On macOS only what this server trashed can be put back; Finder\'s Put Back does the rest.',
    next: (args, _tool, payload) => typeof args.path === 'string' && /Put Back/.test(String(payload.message ?? ''))
      ? { tool: 'hand_off', arguments: { message: `Please put ${args.path} back from the Trash (select it in the Trash, then File > Put Back).` } }
      : controlStatus,
  },
  already_exists: {
    hint: 'Something is already there. Pass overwrite: true only if replacing it is what the person wants; otherwise pick another place.',
    next: () => controlStatus,
  },
  automation_denied: {
    hint: 'macOS asks before one app controls another, and this app was refused. The person allows it in System Settings > Privacy & Security > Automation.',
    next: () => controlStatus,
  },
  not_found: {
    hint: 'Nothing by that name or at that path (the message says which). Check the name, or list what there is first.',
    next: () => controlStatus,
  },
  confirmation_declined: {
    hint: 'The person did not confirm this action, so nothing happened. Do not retry it; tell them, or ask what to do instead.',
    next: () => controlStatus,
  },
  confirmation_timeout: {
    hint: 'Nobody confirmed this action in time, so nothing happened. The person may be away: ask again later, or in the conversation.',
    next: () => controlStatus,
  },
  confirmation_unavailable: {
    hint: 'This control needs the person\'s confirmation and there is no status card or elicitation to ask on. Ask in the conversation.',
    next: () => controlStatus,
  },
  waiting_for_answer: {
    hint: 'A question is on the status card. Wait for the ask_person result, then look before acting.',
    next: () => controlStatus,
  },
  // 8.0 (P2-11): replaying recorded steps.
  expect_failed: {
    hint: 'A run_steps step ran but its expect did not hold; the steps before it ran. Look at the current state, fix that one step, then continue from the next.',
    next: (args) => ({ tool: 'screenshot', arguments: targetArgs(args) }),
  },
  frame_changed: {
    hint: 'No step ran: the window is not the size the steps were recorded at. Resize it back, or record the steps again at this size.',
    next: () => ({ tool: 'get_target', arguments: {} }),
  },
  // 8.0 (experimental): the read-only Blender bridge (blender_view, blender_locate, blender_measure).
  blender_bridge_not_running: {
    hint: 'No Blender with the bridge add-on answered. Start Blender with the command in `start` (--python and the add-on file in `addon`), or enable the add-on in Blender, then call again.',
    next: () => ({ tool: 'doctor', arguments: { include_remediation: true } }),
  },
  blender_bridge_refused: {
    hint: 'The bridge\'s discovery file or token was not accepted: the file must be yours and readable by you alone (mode 600), and its token this Blender\'s. Restart Blender with the add-on to write a fresh one.',
    next: () => ({ tool: 'doctor', arguments: { include_remediation: true } }),
  },
  blender_bridge_busy: {
    hint: 'Blender did not answer in time: its main thread is busy (a long operation, a render, a very large mesh). Wait and ask again, and ask for less on a large mesh (a smaller grid, no self_intersections).',
    next: () => wait(2),
  },
  sculpt_context_changed: {
    hint: 'Read blender_state again for the window, object, brush and view before projecting a new stroke.',
    next: (args) => ({ tool: 'screenshot', arguments: targetArgs(args) }),
  },
  sculpt_target_missed: {
    hint: 'Project a fresh starting point and check the visible hit inside the intended group or world sphere.',
    next: (args) => ({ tool: 'screenshot', arguments: targetArgs(args) }),
  },
  sculpt_check_failed: {
    hint: 'Inspect intended and protected displacement and the restoration result. Remeasure and adjust the brush before the next stroke.',
    next: (args) => ({ tool: 'screenshot', arguments: targetArgs(args) }),
  },
  sculpt_surface_stale: {
    hint: 'Inspect mode, dynamic topology and modifier levels. Re-register the edit on a readable fixed-topology sculpt surface.',
    next: (args) => ({ tool: 'screenshot', arguments: targetArgs(args) }),
  },
  no_viewport: {
    hint: 'That Blender window shows no 3D viewport with that index (or Blender runs in the background). Look at the window, open a 3D Viewport in it, or pass another window or viewport index.',
    next: (args) => ({ tool: 'screenshot', arguments: targetArgs(args) }),
  },
  object_not_found: {
    hint: 'No mesh object has that name in the view layer (or nothing is active). Pick a name from `meshes` in this reply, or list the objects with blender_locate and no arguments.',
  },
  aborted: {
    hint: 'The call was cancelled before it finished (the person paused or stopped, or the host cancelled). Look before retrying.',
    next: () => controlStatus,
  },
  tool_failed: {
    hint: 'The tool failed; the message says why. Look at the current state before retrying a different way.',
    next: (args, tool) => (getToolMeta(tool)?.mutates ? { tool: 'screenshot', arguments: targetArgs(args) } : undefined),
  },
}

/** Native and handler errors that carry a code: `window_minimized: …`, `EmergencyStop: …`. */
export function classifyError(message: string): { code: string; message: string } {
  const prefixed = /^([a-z][a-z0-9_]{2,40}):\s*(.*)$/s.exec(message)
  if (prefixed && REFUSALS[prefixed[1]]) return { code: prefixed[1], message: prefixed[2] }
  if (/^EmergencyStop:/i.test(message)) return { code: 'emergency_stop_active', message }
  if (/accessibility_permission_denied/.test(message)) return { code: 'accessibility_permission_denied', message }
  if (/outside display bounds/i.test(message)) return { code: 'outside_display', message }
  if (/\baborted\b|AbortError|paused by|stopped by|Desktop session closed/i.test(message)) return { code: 'aborted', message }
  if (/^Invalid [a-z_]+:/.test(message)) return { code: 'invalid_arguments', message }
  return { code: 'tool_failed', message }
}

/** A structured refusal for a thrown error, with the table's advice. */
export function errorResult(tool: string, args: Record<string, unknown>, error: unknown, available?: ToolAvailable): ToolResult {
  const raw = error instanceof Error ? error.message : String(error)
  const { code, message } = classifyError(raw)
  return withRefusalAdvice(tool, args, {
    content: [{ type: 'text', text: JSON.stringify({ error: code, message }) }],
    structuredContent: { error: code, message },
    isError: true,
  }, available)
}

function firstJson(result: ToolResult): Record<string, unknown> | undefined {
  if (result.structuredContent) return result.structuredContent
  const first = result.content[0]
  if (first?.type !== 'text') return undefined
  try {
    const parsed = JSON.parse(first.text)
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : undefined
  } catch { return undefined }
}

/**
 * Add a JSON block after a plain-text reply: merged into a trailing JSON block when there is one (prepare_display's
 * hiddenBundleIds), so a reply never ends in two. Returns the content, the merged block and the text before it.
 */
function appendJsonBlock(result: ToolResult, block: Record<string, unknown>): {
  content: ToolResult['content']; merged: Record<string, unknown>; message: string
} {
  const last = result.content.length > 1 ? result.content[result.content.length - 1] : undefined
  let trailing: Record<string, unknown> | undefined
  if (last?.type === 'text') {
    try {
      const parsed = JSON.parse(last.text)
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) trailing = parsed
    } catch { /* plain text */ }
  }
  const before = trailing ? result.content.slice(0, -1) : result.content
  const message = before.filter(entry => entry.type === 'text').map(entry => (entry as { text: string }).text).join('\n')
  const merged = { ...(trailing ?? {}), ...block }
  return { content: [...before, { type: 'text' as const, text: JSON.stringify(merged) }], merged, message }
}

/** Rewrite a JSON reply with extra fields, keeping its text and structuredContent identical. */
function rewriteJson(result: ToolResult, payload: Record<string, unknown>): ToolResult {
  const text = JSON.stringify(payload)
  const [first, ...rest] = result.content
  const content = first?.type === 'text' ? [{ type: 'text' as const, text }, ...rest] : [{ type: 'text' as const, text }, ...result.content]
  return { ...result, content, structuredContent: payload }
}

/** 8.0: add fields to a reply (a JSON reply gains them; a text reply gains them in a trailing JSON block). */
export function addResultFields(result: ToolResult, fields: Record<string, unknown>): ToolResult {
  const payload = firstJson(result)
  if (payload && !Array.isArray(payload)) return rewriteJson(result, { ...payload, ...fields })
  const { content, merged, message } = appendJsonBlock(result, fields)
  return { ...result, content, structuredContent: { message, ...merged } }
}

/** Add the table's hint and next_call to a refusal, unless it already carries its own. */
export function withRefusalAdvice(tool: string, args: Record<string, unknown>, result: ToolResult, available?: ToolAvailable): ToolResult {
  const payload = firstJson(result)
  if (!payload) {
    // A plain-text refusal (a script's stderr, a thrown error) keeps its text first and gains the advice after it.
    const first = result.content.find(block => block.type === 'text')
    const { code } = classifyError(first && first.type === 'text' ? first.text.replace(/^Error:\s*/, '') : '')
    const advice = REFUSALS[code] ?? REFUSALS.tool_failed
    const next = safe(advice.next?.(args, tool, {}), available)
    const fix = advice.fix?.()
    const { content, merged, message } = appendJsonBlock(result, { error: code, hint: clip(advice.hint), ...(fix ? { fix } : {}), ...(next ? { next_call: next } : {}) })
    return { ...result, content, structuredContent: { ...merged, message } }
  }
  const code = typeof payload.error === 'string' ? payload.error : 'tool_failed'
  const advice = REFUSALS[code] ?? REFUSALS.tool_failed
  const next = payload.next_call === undefined ? safe(advice.next?.(args, tool, payload), available) : undefined
  const fix = payload.fix === undefined ? advice.fix?.() : undefined
  return rewriteJson(result, {
    ...payload,
    error: code,
    ...(payload.hint === undefined ? { hint: clip(advice.hint) } : {}),
    ...(fix ? { fix } : {}),
    ...(next ? { next_call: next } : {}),
  })
}

/**
 * Decorate a dispatch result: the contract on every successful action, advice on every refusal. Read-only tools'
 * successes are left alone.
 */
export function applyContract(
  tool: string,
  args: Record<string, unknown>,
  result: ToolResult,
  platform: NodeJS.Platform = process.platform,
  available?: ToolAvailable,
): ToolResult {
  const { contract: given, ...rest } = result
  if (result.isError) return withRefusalAdvice(tool, args, rest, available)
  if (!callMutates(tool, args) && tool !== 'run_steps') return rest
  const base = defaultContract(tool, args, platform)
  const contract: ActionContract = { ...base, ...given }
  if (contract.effect === 'verified') {
    delete contract.hint
    delete contract.next_call
  } else if (given?.effect && given.effect !== base.effect && !given.hint) {
    contract.hint = EFFECT_HINTS[contract.effect] ?? base.hint
  }
  if (contract.hint) contract.hint = clip(contract.hint)
  // 8.0: on macOS 27.3 the person may allow the host only some apps (Choose Apps). Developers testing the betas saw input
  // to an app not chosen dropped, and system-wide clicks, drags and scrolls dropped even to a chosen app, while
  // `AXIsProcessTrusted` still said yes; not yet seen here on a 27.3 machine. When macOS says the host may not post
  // events, every system-wide input carries the cause; otherwise an action that changed nothing does.
  if (platform === 'darwin' && hasAppProtectionOverride()) {
    const app = typeof args.target_app === 'string' && args.target_app ? args.target_app : 'the target app'
    if (contract.delivery === 'hid' && postingAllowed() === false) {
      contract.possible_cause = `macOS says this host may not post events system-wide, as when it is allowed only some apps (${APP_PROTECTION_OVERRIDE_SETTINGS} > Choose Apps). On the 27.3 betas such clicks, drags and scrolls were dropped without an error, even to a chosen app, while accessibility actions and keys sent with delivery "pid" arrived. Prefer those, or ask the person to choose Override System Protections for the host.`
    } else if (contract.effect === 'no_visible_change') {
      contract.possible_cause = `On macOS 27.3 and later the host may control only the apps the person chose (${APP_PROTECTION_OVERRIDE_SETTINGS} > Choose Apps), and under Choose Apps the betas dropped clicks, drags and scrolls even to a chosen app. If ${app} is not chosen, or this was a click, drag or scroll, macOS may have dropped it.`
    }
  }
  const next = safe(contract.next_call, available)
  if (next) contract.next_call = next
  else delete contract.next_call
  const payload = firstJson(rest)
  if (payload && !Array.isArray(payload)) return rewriteJson(rest, { ...payload, ...contract })
  // A plain-text reply keeps its text first; the contract follows as a JSON block and as structuredContent.
  const { content, merged, message } = appendJsonBlock(rest, { ...contract })
  return { ...rest, content, structuredContent: { message, ...merged } }
}

let postEventProbe: (() => boolean | undefined) | undefined
let postEventRead: { at: number; value: boolean | undefined } | undefined

/** 8.0: the session supplies CGPreflightPostEventAccess (no prompt); it is read at most every 30 s. */
export function setPostEventProbe(probe?: () => boolean | undefined): void {
  postEventProbe = probe
  postEventRead = undefined
}

function postingAllowed(): boolean | undefined {
  if (!postEventProbe) return undefined
  const now = Date.now()
  if (!postEventRead || now - postEventRead.at > 30_000) {
    let value: boolean | undefined
    try { value = postEventProbe() } catch { value = undefined }
    postEventRead = { at: now, value }
  }
  return postEventRead.value
}

const EFFECT_HINTS: Partial<Record<Effect, string>> = {
  changed: 'The target changed after the action; that it changed the way you meant was not read back. Look before the next step.',
  no_visible_change: 'The target looked the same before and after: the action probably did nothing (wrong spot, a dialog, or the app ignores this input). Look, then try another route.',
}
