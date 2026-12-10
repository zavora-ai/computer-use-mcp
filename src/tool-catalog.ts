/**
 * Tool catalog — single source of truth for ToolMeta, MCP annotations,
 * profile membership, and mutating-tool set (K4, K7, Appendix A/B).
 */

export type FocusRequired = 'scripting' | 'ax' | 'cgevent' | 'none'
/**
 * 8.0 (P2-15): `guide` is the read-only side of `desktop`: it observes, reads text and points with the overlay pointer,
 * and acts on nothing. It sits outside the nesting below (a profile for a person who wants to be shown, not served).
 */
export type ProfileName = 'core' | 'desktop' | 'ax' | 'scripting' | 'windows-admin' | 'full' | 'guide'
/** What a tool is for (v7.6 R7): the axis the instructions and get_tool_guide are organised by. */
export type ToolJob = 'observe' | 'act' | 'semantic' | 'script' | 'admin' | 'browser' | 'spaces' | 'meta'

export interface ToolMeta {
  focusRequired: FocusRequired
  mutates: boolean
  requiresFocus: boolean
  movesUserCursor: boolean
  usesVirtualPointer: boolean
  physicalInput: boolean
  /** MCP annotation: destructiveHint */
  destructiveHint: boolean
  /** MCP annotation: idempotentHint */
  idempotentHint: boolean
  /** MCP annotation: openWorldHint */
  openWorldHint: boolean
  /** Base profile tier before nest expansion (Appendix B) */
  tier: ProfileName
  /** v7.6 R7: the job this tool does. */
  job: ToolJob
  /** v7.6 R7: platforms the tool exists on; undefined = every platform. A tool not for the running platform is neither listed nor callable. */
  platforms?: readonly NodeJS.Platform[]
  /**
   * 7.7.0 (K2): the profile from which the tool is listed, when that is later than where it is callable. The click
   * aliases are callable in every profile (7.6 promised it) but listed only in `full`, which pays for run_steps.
   */
  listedFrom?: ProfileName
  /**
   * 8.0: an opt-in group. A tool in a group is neither listed nor callable until a host turns the group on
   * (`strokes: true`, `COMPUTER_USE_STROKES=true`), so it never counts against a profile's list.
   */
  group?: ToolGroup
}

/**
 * 8.0: `strokes` is brush work: many strokes in one call, measuring a capture, and a loop over both. 8.0.2: `locked` is
 * locked mode (`locked_mode`), listed when the operator turned it on and no administrator blocked it.
 */
export type ToolGroup = 'strokes' | 'locked'

export interface McpToolAnnotations {
  readOnlyHint: boolean
  destructiveHint: boolean
  idempotentHint: boolean
  openWorldHint: boolean
}

export function toMcpAnnotations(meta: ToolMeta): McpToolAnnotations {
  return {
    readOnlyHint: !meta.mutates,
    destructiveHint: meta.destructiveHint,
    idempotentHint: meta.idempotentHint,
    openWorldHint: meta.openWorldHint,
  }
}

export function toToolMetaPublic(meta: ToolMeta) {
  return {
    focusRequired: meta.focusRequired,
    mutates: meta.mutates,
    requiresFocus: meta.requiresFocus,
    movesUserCursor: meta.movesUserCursor,
    usesVirtualPointer: meta.usesVirtualPointer,
    physicalInput: meta.physicalInput,
  }
}

/** Nested inclusion: core ⊆ desktop ⊆ ax/scripting/windows-admin ⊆ full (desktop is the v7.6 default) */
export function profilesForTier(tier: ProfileName): ProfileName[] {
  switch (tier) {
    case 'core':
      return ['core', 'desktop', 'ax', 'scripting', 'windows-admin', 'full']
    case 'desktop':
      return ['desktop', 'ax', 'scripting', 'windows-admin', 'full']
    case 'ax':
      return ['ax', 'full']
    case 'scripting':
      return ['scripting', 'windows-admin', 'full']
    case 'windows-admin':
      return ['windows-admin', 'full']
    case 'full':
      return ['full']
    case 'guide':
      return ['guide']
  }
}

export function toolInProfile(meta: ToolMeta, profile: ProfileName): boolean {
  if (profile === 'full') return true
  // 8.0: guide keeps what desktop observes and the overlay pointer; nothing that types, clicks or changes the machine.
  if (profile === 'guide') return toolInProfile(meta, 'desktop') && (!meta.mutates || (meta.usesVirtualPointer && !meta.physicalInput))
  return profilesForTier(meta.tier).includes(profile)
}

/** Whether a profile lists the tool in tools/list (7.7.0): callable there, and not held back to a later profile. */
export function toolListedInProfile(meta: ToolMeta, profile: ProfileName): boolean {
  if (!toolInProfile(meta, profile)) return false
  return !meta.listedFrom || profile === 'full' || profilesForTier(meta.listedFrom).includes(profile)
}

/** The default profile is `desktop` since v7.6 (core plus the OCR and wait tools); `full` lists everything. */
export const DEFAULT_PROFILE: ProfileName = 'desktop'

export function parseProfile(raw: string | undefined | null): ProfileName {
  const v = (raw ?? DEFAULT_PROFILE).toLowerCase()
  if (v === 'core' || v === 'desktop' || v === 'ax' || v === 'scripting' || v === 'windows-admin' || v === 'full' || v === 'guide') {
    return v
  }
  return DEFAULT_PROFILE
}

/** Whether a tool exists on a platform (v7.6 R7). */
export function toolAvailableOn(meta: ToolMeta, platform: NodeJS.Platform, groups: readonly string[] = []): boolean {
  if (meta.group && !groups.includes(meta.group)) return false
  return !meta.platforms || meta.platforms.includes(platform)
}

/** 8.0: the opt-in groups an environment turns on. */
export function groupsFromEnv(env: NodeJS.ProcessEnv = process.env): ToolGroup[] {
  return env.COMPUTER_USE_STROKES === 'true' ? ['strokes'] : []
}

// Shorthand factories
const m = (
  focusRequired: FocusRequired,
  mutates: boolean,
  opts: Partial<Pick<ToolMeta, 'requiresFocus' | 'movesUserCursor' | 'usesVirtualPointer' | 'physicalInput' | 'destructiveHint' | 'idempotentHint' | 'openWorldHint'>> & { tier: ProfileName },
): ToolMeta => ({
  focusRequired,
  mutates,
  requiresFocus: opts.requiresFocus ?? ((focusRequired === 'cgevent' || focusRequired === 'ax') && mutates),
  movesUserCursor: opts.movesUserCursor ?? false,
  usesVirtualPointer: opts.usesVirtualPointer ?? false,
  physicalInput: opts.physicalInput ?? false,
  destructiveHint: opts.destructiveHint ?? false,
  idempotentHint: opts.idempotentHint ?? !mutates,
  openWorldHint: opts.openWorldHint ?? false,
  tier: opts.tier,
  job: 'act',
})

const CG_MUT = (tier: ProfileName = 'core'): ToolMeta =>
  m('cgevent', true, { requiresFocus: true, movesUserCursor: true, physicalInput: true, tier })
const AX_MUT = (tier: ProfileName = 'ax'): ToolMeta =>
  m('ax', true, { requiresFocus: true, tier })
const AX_READ = (tier: ProfileName = 'ax'): ToolMeta =>
  m('ax', false, { requiresFocus: false, tier })
const SCRIPTING = (tier: ProfileName = 'scripting'): ToolMeta =>
  m('scripting', true, { requiresFocus: false, destructiveHint: true, openWorldHint: true, tier })
const SCRIPT_READ = (tier: ProfileName = 'scripting'): ToolMeta =>
  m('scripting', false, { requiresFocus: false, tier })
const NONE_READ = (tier: ProfileName = 'core', extra?: Partial<ToolMeta>): ToolMeta =>
  m('none', false, { requiresFocus: false, tier, ...extra })
const NONE_MUT = (tier: ProfileName = 'core', extra?: Partial<ToolMeta>): ToolMeta =>
  m('none', true, { requiresFocus: false, tier, ...extra })

/** Appendix A + B — every tool (73 in v7.5; 78 in v7.6 with click, set_target, get_target, wait_for_text, wait_for_stable; 79 in 7.6.1 with control_status; 80 in 7.7.0 with run_steps) */
export const TOOL_CATALOG: Record<string, ToolMeta> = {
  doctor: NONE_READ('core'),
  policy_status: NONE_READ('core'),
  agent_pointer: NONE_MUT('desktop', { usesVirtualPointer: true }),
  openai_computer: m('cgevent', true, {
    requiresFocus: true, movesUserCursor: true, usesVirtualPointer: true, physicalInput: true,
    openWorldHint: true, tier: 'full',
  }),
  screenshot: NONE_READ('core'),
  zoom: NONE_READ('core'),
  // v7.6 R7: one click; the five variants stay as thin aliases so existing agents keep working. 7.7.0: still callable
  // in every profile, listed only in `full`.
  click: CG_MUT('core'),
  left_click: { ...CG_MUT('core'), listedFrom: 'full' },
  right_click: { ...CG_MUT('core'), listedFrom: 'full' },
  middle_click: { ...CG_MUT('core'), listedFrom: 'full' },
  double_click: { ...CG_MUT('core'), listedFrom: 'full' },
  triple_click: { ...CG_MUT('core'), listedFrom: 'full' },
  // 7.7.0 (K2): several actions in one call, validated first, stopped at the first failure.
  run_steps: CG_MUT('desktop'),
  // 8.0: the person's turn (sign-in, 2FA, CAPTCHA, payment); also what the server does by itself on a sign-in screen.
  hand_off: NONE_READ('core', { idempotentHint: false }),
  set_mode: NONE_READ('desktop', { idempotentHint: false }),
  // 8.0: a question on the status card (genui-shaped), answered there; finish asks to end the session.
  ask_person: NONE_READ('core', { idempotentHint: false }),
  // 8.0 (P2-11): the actions that worked, as run_steps batches to replay.
  export_steps: NONE_READ('desktop', { idempotentHint: false }),
  mouse_move: CG_MUT('core'),
  left_click_drag: CG_MUT('ax'),
  mouse_drag: CG_MUT('ax'),
  // 8.0, opt-in group `strokes` (from the Blender sculpting runs): many strokes in one call, a capture read into
  // numbers, and a stroke-measure-correct loop that runs here with no model turn inside it.
  mouse_strokes: CG_MUT('desktop'),
  measure_capture: NONE_READ('desktop', { idempotentHint: false }),
  stroke_loop: CG_MUT('desktop'),
  cursor_position: NONE_READ('core'),
  left_mouse_down: CG_MUT('ax'),
  left_mouse_up: CG_MUT('ax'),
  scroll: CG_MUT('core'),
  type: CG_MUT('core'),
  key: CG_MUT('core'),
  hold_key: CG_MUT('core'),
  read_clipboard: NONE_READ('core'),
  write_clipboard: NONE_MUT('core'),
  open_application: m('ax', true, { requiresFocus: true, openWorldHint: true, tier: 'core' }),
  get_frontmost_app: AX_READ('core'),
  list_windows: AX_READ('core'),
  list_running_apps: AX_READ('ax'),
  discover_applications: NONE_READ('core'),
  hide_app: AX_MUT('ax'),
  // 7.6.1: prepare_display (on every input tool in `desktop`) hides apps; the profile that can hide must be able to restore.
  unhide_app: AX_MUT('core'),
  get_display_size: NONE_READ('core'),
  list_displays: NONE_READ('core'),
  get_window: AX_READ('core'),
  get_cursor_window: AX_READ('ax'),
  activate_app: AX_MUT('core'),
  activate_window: AX_MUT('core'),
  resize_window: AX_MUT('ax'),
  // 8.0: a whole layout in one call, frames read back; named layouts and undo (docs/specs/v8/arrange-windows.md).
  arrange_windows: AX_MUT('ax'),
  // 8.0: the Dock, the taskbar, a Linux dock or panel (docs/specs/v8/dock-taskbar.md).
  dock: AX_MUT('ax'),
  // 8.0: menu bar status icons, the system tray, status notifier items (docs/specs/v8/desktop-extras.md, X4).
  status_items: AX_MUT('ax'),
  wait: NONE_READ('core', { idempotentHint: false }),
  snapshot: NONE_READ('full'),
  get_ui_tree: AX_READ('ax'),
  get_focused_element: AX_READ('ax'),
  find_element: AX_READ('ax'),
  click_element: AX_MUT('ax'),
  set_value: AX_MUT('ax'),
  press_button: AX_MUT('ax'),
  select_menu_item: AX_MUT('ax'),
  fill_form: AX_MUT('ax'),
  run_script: SCRIPTING('scripting'),
  get_app_dictionary: SCRIPT_READ('scripting'),
  list_menu_bar: AX_READ('ax'),
  get_tool_guide: NONE_READ('core'),
  get_app_capabilities: AX_READ('core'),
  list_spaces: NONE_READ('windows-admin'),
  get_active_space: NONE_READ('windows-admin'),
  create_agent_space: AX_MUT('windows-admin'),
  move_window_to_space: AX_MUT('windows-admin'),
  remove_window_from_space: AX_MUT('windows-admin'),
  destroy_space: AX_MUT('windows-admin'),
  get_tool_metadata: NONE_READ('core'),
  filesystem: NONE_MUT('scripting', { destructiveHint: true }),
  process_kill: NONE_MUT('windows-admin', { destructiveHint: true }),
  // 8.0: Wi-Fi, volume, dark mode, wallpaper and the rest; Shortcuts; KDE widgets (docs/specs/v8/desktop-controls.md).
  system_settings: NONE_MUT('windows-admin'),
  registry: NONE_MUT('windows-admin', { destructiveHint: true }),
  notification: NONE_MUT('windows-admin'),
  multi_select: CG_MUT('full'),
  multi_edit: CG_MUT('full'),
  scrape: NONE_READ('full', { openWorldHint: true }),
  web_search: NONE_READ('full', { openWorldHint: true }),
  browser_tabs: NONE_READ('full', { openWorldHint: true }),
  browser_page_text: NONE_READ('full', { openWorldHint: true }),
  browser_find: NONE_READ('full', { openWorldHint: true }),
  // v7.5 agent desktop
  read_window_text: NONE_READ('core'),
  click_text: CG_MUT('core'),
  // 8.0 (fish run): menus an app draws itself, and the tooltips of icon-only controls, by OCR
  click_menu: CG_MUT('full'),
  // 8.0 (roadmap C1): the person confirms an irreversible step on the card
  confirm_action: NONE_READ('full', { idempotentHint: false }),
  // 8.0 (roadmap A1, D1): the cheapest observation with refs, and drag and drop as a person does it
  observe: NONE_READ('desktop'),
  drag_and_drop: CG_MUT('full'),
  // 8.0 (roadmap P): verified task trees
  tree_run: CG_MUT('full'),
  // 8.0 (roadmap T1): touch contacts and gestures where a touch route exists (Windows, Linux)
  touch: CG_MUT('full'),
  tree_status: NONE_READ('full'),
  record_screen: NONE_READ('full', { idempotentHint: false }),
  drop_files: CG_MUT('full'),
  read_tooltips: CG_MUT('full'),
  wait_for_window: NONE_READ('core', { idempotentHint: false }),
  // v7.6 R3 waits and R7 session target
  wait_for_text: NONE_READ('desktop', { idempotentHint: false }),
  wait_for_stable: NONE_READ('desktop', { idempotentHint: false }),
  set_target: NONE_READ('core', { idempotentHint: false }),
  get_target: NONE_READ('core'),
  // 7.6.1: the person's pause/stop state (the desktop status card), readable by the model.
  control_status: NONE_READ('core'),
  // 8.0.2, opt-in group `locked`: background work behind the lock, armed with the person's consent.
  locked_mode: NONE_READ('core', { idempotentHint: false }),
}

/** v7.6 R7: the job of every tool (the instructions and get_tool_guide are organised by it). */
const TOOL_JOBS: Record<ToolJob, readonly string[]> = {
  meta: ['doctor', 'policy_status', 'set_mode', 'get_tool_guide', 'get_tool_metadata', 'get_app_capabilities', 'discover_applications', 'set_target', 'get_target', 'control_status', 'export_steps', 'hand_off', 'ask_person', 'confirm_action', 'tree_status', 'locked_mode'],
  observe: ['observe', 'screenshot', 'zoom', 'snapshot', 'read_window_text', 'list_windows', 'get_window', 'get_cursor_window', 'get_frontmost_app',
    'list_running_apps', 'get_display_size', 'list_displays', 'cursor_position', 'read_clipboard', 'wait', 'wait_for_window', 'wait_for_text', 'wait_for_stable', 'measure_capture', 'record_screen'],
  act: ['click', 'left_click', 'right_click', 'middle_click', 'double_click', 'triple_click', 'run_steps', 'tree_run', 'touch', 'click_text', 'click_menu', 'read_tooltips', 'drag_and_drop', 'drop_files', 'mouse_move', 'left_click_drag', 'mouse_drag', 'mouse_strokes', 'stroke_loop',
    'left_mouse_down', 'left_mouse_up', 'scroll', 'type', 'key', 'hold_key', 'write_clipboard', 'agent_pointer', 'openai_computer', 'multi_select', 'multi_edit',
    'open_application', 'hide_app', 'unhide_app', 'activate_app', 'activate_window', 'resize_window', 'arrange_windows', 'dock'],
  semantic: ['get_ui_tree', 'get_focused_element', 'find_element', 'click_element', 'set_value', 'press_button', 'select_menu_item', 'fill_form', 'list_menu_bar', 'status_items'],
  script: ['run_script', 'get_app_dictionary'],
  admin: ['filesystem', 'process_kill', 'registry', 'notification', 'system_settings'],
  browser: ['scrape', 'web_search', 'browser_tabs', 'browser_page_text', 'browser_find'],
  spaces: ['list_spaces', 'get_active_space', 'create_agent_space', 'move_window_to_space', 'remove_window_from_space', 'destroy_space'],
}
/** v7.6 R7: tools that exist on some platforms only. Everything else is on every platform. */
const TOOL_PLATFORMS: Record<string, readonly NodeJS.Platform[]> = {
  registry: ['win32'],
  read_window_text: ['darwin', 'win32'],
  click_text: ['darwin', 'win32'],
  click_menu: ['darwin'],
  touch: ['win32', 'linux'],
  read_tooltips: ['darwin'],
  record_screen: ['darwin'],
  drop_files: ['darwin'],
  wait_for_text: ['darwin', 'win32'],
  wait_for_stable: ['darwin'],
  measure_capture: ['darwin'],
  stroke_loop: ['darwin'],
  list_spaces: ['darwin', 'win32'],
  get_active_space: ['darwin', 'win32'],
  create_agent_space: ['darwin', 'win32'],
  move_window_to_space: ['darwin', 'win32'],
  remove_window_from_space: ['darwin', 'win32'],
  destroy_space: ['darwin', 'win32'],
}
for (const [job, names] of Object.entries(TOOL_JOBS) as [ToolJob, readonly string[]][]) {
  for (const name of names) {
    const meta = TOOL_CATALOG[name]
    if (!meta) throw new Error(`TOOL_JOBS names unknown tool ${name}`)
    meta.job = job
  }
}
/** 8.0: the opt-in groups. */
const TOOL_GROUPS: Record<string, ToolGroup> = { mouse_strokes: 'strokes', measure_capture: 'strokes', stroke_loop: 'strokes', locked_mode: 'locked' }
for (const [name, group] of Object.entries(TOOL_GROUPS)) {
  const meta = TOOL_CATALOG[name]
  if (!meta) throw new Error(`TOOL_GROUPS names unknown tool ${name}`)
  meta.group = group
}
for (const [name, platforms] of Object.entries(TOOL_PLATFORMS)) {
  const meta = TOOL_CATALOG[name]
  if (!meta) throw new Error(`TOOL_PLATFORMS names unknown tool ${name}`)
  meta.platforms = platforms
}
{
  const jobbed = new Set(Object.values(TOOL_JOBS).flat())
  const missing = Object.keys(TOOL_CATALOG).filter(name => !jobbed.has(name))
  if (missing.length) throw new Error(`tools without a job: ${missing.join(', ')}`)
}

/**
 * 7.7.0 (K2): what a run_steps step may be: input, accessibility actions, activation, the clipboard and the waits. Not
 * scripts, admin tools or another batch: those keep their own call, with their own approval.
 */
export const RUN_STEP_TOOLS = [
  'click', 'left_click', 'right_click', 'middle_click', 'double_click', 'triple_click',
  'type', 'key', 'hold_key', 'scroll', 'mouse_move', 'mouse_drag', 'mouse_strokes', 'left_click_drag', 'click_text', 'click_menu', 'drag_and_drop',
  'click_element', 'set_value', 'press_button', 'select_menu_item', 'fill_form',
  'activate_app', 'activate_window', 'write_clipboard',
  'wait', 'wait_for_window', 'wait_for_text', 'wait_for_stable', 'measure_capture',
] as const

/** Tools that acquire the session lock (derived from catalog mutates flag). */
export const MUTATING_TOOLS = new Set(
  Object.entries(TOOL_CATALOG).filter(([, meta]) => meta.mutates).map(([name]) => name),
)

/**
 * 7.7.0: the read-only modes of the admin tools. `filesystem`, `registry` and `process_kill` are mutating tools, but a
 * search, a registry read or a process list changes nothing: it takes no desktop lock, is not paused by the person,
 * and is never refused because another server is typing. (A search used to fail with `locked_by_pid` while another
 * server held the lock.)
 */
const READ_ONLY_MODES: Readonly<Record<string, readonly string[]>> = {
  filesystem: ['read', 'list', 'search', 'info', 'find'],
  registry: ['get', 'list'],
  process_kill: ['list'],
  dock: ['get'],
  system_settings: ['get', 'widgets'],
  notification: ['list'],
  status_items: ['list'],
}

/** 8.0: tools whose mode is another argument, with its default (`dock {action}`: no action is a read). */
const MODE_ARGUMENT: Readonly<Record<string, { name: string; default: string }>> = {
  dock: { name: 'action', default: 'get' },
  system_settings: { name: 'action', default: 'get' },
  notification: { name: 'action', default: 'send' },
  status_items: { name: 'action', default: 'list' },
}

/** 8.0: modes that only read unless an argument is given (`system_settings {action: "default_app"}` sets with `app`). */
const READ_UNLESS: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  system_settings: { default_app: 'app' },
}

/** Whether this call changes anything: a mutating tool, unless its `mode` is one of the tool's read-only modes. */
export function callMutates(tool: string, args: Record<string, unknown>): boolean {
  if (!MUTATING_TOOLS.has(tool)) return false
  const named = MODE_ARGUMENT[tool]
  const mode = named ? (args[named.name] ?? named.default) : args.mode
  if (typeof mode === 'string') {
    const setter = READ_UNLESS[tool]?.[mode]
    if (setter) return args[setter] !== undefined
  }
  return !(typeof mode === 'string' && READ_ONLY_MODES[tool]?.includes(mode))
}

export function getToolMeta(name: string): ToolMeta | undefined {
  return TOOL_CATALOG[name]
}
