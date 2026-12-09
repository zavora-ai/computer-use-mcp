/**
 * 8.0 (roadmap B1, B2): background mode. `COMPUTER_USE_MODE=background`, or `set_mode {mode: "background"}`, is a
 * guarantee: the server never activates an app, never moves the person's pointer and never posts hardware input. Each
 * mutating tool takes a route that keeps that promise, or is refused as `would_take_over` with the route that would
 * work:
 *
 * - accessibility actions (click_element, set_value, press_button, fill_form, select_menu_item) run with no focus
 *   change (`focus_strategy: "none"`): the element is pressed or set where it is;
 * - on macOS, click, scroll, type, key and click_text are posted to the target's process (`delivery: "pid"`): no
 *   activation, no pointer movement (Windows and Linux have no such route, so there they are refused with the
 *   accessibility tool to use instead);
 * - the clipboard, files, processes, the registry, the overlay pointer and the person-facing tools change nothing on
 *   screen and run as they are; a script runs unless it brings an app to the front;
 * - everything else (activation, launching, drags, held keys and buttons, strokes, touch, window moves) is refused.
 *
 * When the operator sets `COMPUTER_USE_MODE=background`, the agent cannot leave it.
 */
import { isSystemKeyText } from './keys.js'
import { PID_DELIVERY_TOOLS } from './input-handlers.js'

export type SessionMode = 'foreground' | 'background' | 'agent_display'

/** Accessibility actions that need no focus: run with focus_strategy none. */
const AX_IN_PLACE = new Set(['click_element', 'set_value', 'press_button', 'fill_form', 'select_menu_item'])
/** Mutations that change nothing on screen (or only what the person is shown on purpose). */
const OFF_SCREEN = new Set([
  'write_clipboard', 'agent_pointer', 'filesystem', 'registry', 'notification', 'process_kill',
  'hand_off', 'ask_person', 'confirm_action', 'set_target', 'set_mode', 'export_steps', 'record_screen', 'live_watch',
  // batches: every step is checked on its own
  'run_steps', 'tree_run',
])
/** A script that brings an app to the front breaks the promise. */
const FRONTING_SCRIPT = /\bactivate\b|\bset\s+frontmost\b|\breopen\b|AppActivate|SetForegroundWindow|Start-Process|\bxdotool\s+(windowactivate|windowfocus|mousemove|click|key|type)\b|\bwmctrl\s+-a\b/i

export function modeFromEnv(env: NodeJS.ProcessEnv = process.env): { mode: SessionMode; locked: boolean } {
  const raw = (env.COMPUTER_USE_MODE ?? '').trim().toLowerCase()
  return raw === 'background' ? { mode: 'background', locked: true } : { mode: 'foreground', locked: false }
}

export type BackgroundRoute =
  | { ok: true; args: Record<string, unknown>; route: 'as_is' | 'ax_in_place' | 'pid' }
  | { ok: false; refusal: Record<string, unknown> }

const refuse = (tool: string, message: string, next?: { tool: string; arguments: Record<string, unknown> }): BackgroundRoute => ({
  ok: false,
  refusal: { error: 'would_take_over', tool, mode: 'background', message, ...(next ? { next_call: next } : {}) },
})

/** The background route for a mutating call, with the arguments that take it, or the refusal. */
export function backgroundRoute(tool: string, args: Record<string, unknown>, platform: NodeJS.Platform): BackgroundRoute {
  if (args.focus_strategy === 'prepare_display') return refuse(tool, 'prepare_display hides the person\'s apps; background mode never does.')
  if (tool === 'notification' && args.action === 'open') return refuse(tool, 'Opening a notification brings its app to the front. dismiss and press act on the notification alone.')
  if (OFF_SCREEN.has(tool)) {
    if (tool === 'agent_pointer' && args.action === 'click') return refuse(tool, 'A pointer click posts input; background mode only shows the overlay pointer.')
    return { ok: true, args, route: 'as_is' }
  }
  // Listing, saving and deleting layouts change nothing on screen; arranging does.
  if (tool === 'arrange_windows' && !args.layout && !args.apply && args.undo !== true) return { ok: true, args, route: 'as_is' }
  // Listing the status icons changes nothing; opening one shows its menu over the person's work.
  if (tool === 'status_items' && (args.action === undefined || args.action === 'list')) return { ok: true, args, route: 'as_is' }
  // Reading the Dock or taskbar changes nothing.
  if (tool === 'dock' && (args.action === undefined || args.action === 'get')) return { ok: true, args, route: 'as_is' }
  // Settings that change nothing on screen (Wi-Fi, the network, sound, Do Not Disturb, Bluetooth) and reads run as they are.
  if (tool === 'system_settings') {
    const action = args.action ?? 'get'
    if (action === 'get' || action === 'widgets' || action === 'undo') return { ok: true, args, route: 'as_is' }
    // The input source is the person's keyboard too: a switch changes what they type.
    if (action === 'set' && !['dark_mode', 'wallpaper', 'brightness', 'input_source'].some(name => args[name] !== undefined)) return { ok: true, args, route: 'as_is' }
    // A default app changes nothing on screen, but a new web browser is confirmed in a system dialog.
    if (action === 'default_app' && (args.app === undefined || !/^(browser|web|web_browser|https?:(\/\/)?)$/i.test(String(args.type ?? '').trim()))) return { ok: true, args, route: 'as_is' }
  }
  if (tool === 'run_script') {
    const body = typeof args.script === 'string' ? args.script : ''
    if (FRONTING_SCRIPT.test(body)) {
      return refuse(tool, 'This script brings an app to the front or posts input (activate, set frontmost, Start-Process, xdotool). In background mode a script may only work through the app\'s own commands.')
    }
    return { ok: true, args, route: 'as_is' }
  }
  // A system key or shortcut acts on the whole system (an indicator, a menu, the app playing media), not inside one app.
  if (tool === 'key' && isSystemKeyText(args.text, platform)) {
    return refuse(tool, 'A system key or shortcut acts on the whole system (an indicator on screen, a menu, another app), not inside one app. system_settings sets the volume and mute without one.',
      { tool: 'system_settings', arguments: {} })
  }
  if (AX_IN_PLACE.has(tool)) return { ok: true, args: { ...args, focus_strategy: 'none' }, route: 'ax_in_place' }
  if (PID_DELIVERY_TOOLS.has(tool) || tool === 'click_text') {
    if (platform !== 'darwin') {
      const semantic = tool === 'type' ? 'set_value' : tool === 'scroll' ? 'find_element' : 'click_element'
      return refuse(tool, `Input to a window that is not in front needs macOS (posted to the app's process). Here, use ${semantic} through the accessibility tree.`,
        { tool: 'find_element', arguments: {} })
    }
    if (args.delivery === 'hid') return refuse(tool, 'delivery "hid" moves the person\'s pointer and needs the app in front; background mode posts to the app\'s process instead (omit delivery).')
    return { ok: true, args: { ...args, delivery: 'pid' }, route: 'pid' }
  }
  const why: Record<string, string> = {
    open_application: 'Launching an app brings it to the front.',
    activate_app: 'Background mode never activates an app.',
    activate_window: 'Background mode never activates a window.',
    unhide_app: 'Unhiding an app shows it over the person\'s work.',
    hide_app: 'Hiding an app changes the person\'s screen.',
    resize_window: 'Moving or resizing a window changes the person\'s screen.',
    arrange_windows: 'Arranging windows changes the person\'s screen.',
    dock: 'Changing the Dock or taskbar changes the person\'s screen.',
    status_items: 'Opening a status icon shows its menu or panel over the person\'s work.',
    system_settings: 'Dark mode, the wallpaper, brightness, a shortcut, a widget and a new web browser (a system dialog) change what the person sees; the input source changes what they type.',
    mouse_move: 'Moving the pointer is the person\'s pointer.',
  }
  const message = why[tool]
    ?? (/drag|drop|stroke|touch|mouse|hold_key|multi_select|multi_edit|openai_computer|click_menu|read_tooltips/.test(tool)
      ? 'This needs the person\'s pointer or keyboard (a drag, a hover, a held key or button, a stroke): there is no background route for it.'
      : 'This has no background route.')
  return refuse(tool, `${message} Hand the step to the person, or switch to foreground mode if they agree.`, { tool: 'hand_off', arguments: { message: `Please do this for me: ${tool}` } })
}
