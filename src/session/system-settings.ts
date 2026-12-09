/**
 * 8.0 (`system_settings`, docs/specs/v8/desktop-controls.md, S2): Wi-Fi, the network, volume, mute, dark mode, the
 * wallpaper, Do Not Disturb, Bluetooth and brightness, read and changed through each system's public route; a
 * Shortcuts shortcut (macOS); desktop widgets (KDE Plasma). What a system has no public route for is listed in
 * `unsupported` with the reason. Since the desktop extras (docs/specs/v8/desktop-extras.md, X5 and X6): the keyboard
 * input source, the sound output and input devices, and the input's volume and mute, with what can be chosen in
 * `options`.
 */

import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { randomBytes } from 'node:crypto'
import { fileURLToPath, pathToFileURL } from 'node:url'
import type { SpawnBounded } from './spawn.js'
import type { NativeModule } from '../native.js'
import { plainPowerShellError, windowsPowerShellArgs } from './admin-handlers.js'
import { gvariantString, linuxDesktopKind, parseGdbusString } from './dock.js'

export const SYSTEM_SETTINGS = ['wifi', 'wifi_network', 'volume', 'mute', 'dark_mode', 'wallpaper', 'do_not_disturb', 'bluetooth', 'brightness',
  'input_source', 'output_device', 'input_device', 'input_volume', 'input_mute'] as const
/** Settings whose value is chosen from a list (`options`): the canonical value is the option's id (input_source) or name. */
export const CHOSEN_SETTINGS = ['input_source', 'output_device', 'input_device'] as const
export type ChosenSetting = typeof CHOSEN_SETTINGS[number]
export interface SettingOption { id: string; name: string }
export type SystemSettingName = typeof SYSTEM_SETTINGS[number]
export type SettingValue = boolean | number | string | null
export type SystemSettingsRequest = Partial<Record<SystemSettingName, boolean | number | string>>

export interface SettingsState {
  /** `macos`, `windows`, `gnome`, `kde`, `xfce` or `linux`. */
  source: string
  values: Record<SystemSettingName, SettingValue>
  /** What `set` can change here. */
  can: SystemSettingName[]
  unsupported: Array<{ setting: SystemSettingName; reason: string }>
  notes: string[]
  /** What input_source, output_device and input_device can be set to. */
  options?: Partial<Record<ChosenSetting, SettingOption[]>>
}

export interface SetOutcome { ok: boolean; error?: string; via?: string }
export interface Widget { id: number; plugin: string; where: 'desktop' | 'panel'; screen: number | null }
export interface ShortcutRun { ok: boolean; reason?: 'not_found' | 'failed'; output?: string; available?: string[]; error?: string }

export interface SettingsBackend {
  read(): Promise<SettingsState>
  set(name: SystemSettingName, value: boolean | number | string): Promise<SetOutcome>
  /** The detached command that turns Wi-Fi back on after `seconds`, so a Wi-Fi off cannot strand the machine. */
  wifiWatchdog(seconds: number): Promise<{ command: string; args: string[] } | undefined>
  runShortcut?(name: string, input?: string): Promise<ShortcutRun>
  widgets?: { list(): Promise<Widget[]>; add(plugin: string): Promise<{ added: number | null; widgets: Widget[] }>; remove(id: number): Promise<{ removed: boolean; widgets: Widget[] }> }
  /** Why widgets are not available here. */
  widgetsUnsupported?: string
}

export type SettingsNative = Partial<Pick<NativeModule, 'inputSources' | 'selectInputSource' | 'audioDevices' | 'setDefaultAudioDevice' | 'setInputLevel'>>

export interface SettingsContext {
  spawn: SpawnBounded
  signal?: AbortSignal
  env?: NodeJS.ProcessEnv
  tmpdir?: string
  /** The native module's input-source and sound-device calls (macOS; input sources on Windows). */
  native?: SettingsNative
}

/** The option a value names, by id or by name (any case). */
export function findOption(options: SettingOption[] | undefined, value: unknown): SettingOption | undefined {
  if (!options || typeof value !== 'string') return undefined
  const lower = value.toLowerCase()
  return options.find(option => option.id === value) ?? options.find(option => option.name.toLowerCase() === lower) ?? options.find(option => option.id.toLowerCase() === lower)
}

/** What the read reports for a chosen option: input_source reads as its id, a device as its name. */
export function canonicalChoice(setting: ChosenSetting, option: SettingOption): string {
  return setting === 'input_source' ? option.id : option.name
}

/** Choose an input source through the native module (macOS, Windows). */
function nativeSelectSource(native: SettingsNative | undefined, value: string, via: string, where: string): SetOutcome {
  let done: ReturnType<NonNullable<SettingsNative['selectInputSource']>> | undefined
  try { done = native?.selectInputSource?.(value) } catch (error) { return { ok: false, error: error instanceof Error ? error.message : String(error) } }
  if (done?.ok) return { ok: true, via }
  return { ok: false, error: done?.error === 'not_enabled' ? `${value} is not one of the enabled input sources (${where}); options lists them.` : done?.error ?? 'This build has no input-source route.' }
}

/** macOS: the sound devices through Core Audio into values and options. */
function nativeAudio(native: SettingsNative | undefined, values: Record<SystemSettingName, SettingValue>, options: NonNullable<SettingsState['options']>, unsupported: SettingsState['unsupported']): void {
  let audio: ReturnType<NonNullable<SettingsNative['audioDevices']>> | undefined
  try { audio = native?.audioDevices?.() } catch { audio = undefined }
  const none = (settings: SystemSettingName[], reason: string) => { for (const setting of settings) unsupported.push({ setting, reason }) }
  if (!audio) { none(['output_device', 'input_device', 'input_volume', 'input_mute'], 'This build has no sound-device route.'); return }
  options.output_device = audio.output
  options.input_device = audio.input
  values.output_device = audio.output.find(device => device.id === audio.default_output)?.name ?? null
  values.input_device = audio.input.find(device => device.id === audio.default_input)?.name ?? null
  if (!audio.input.length || !audio.default_input) { none(['input_device', 'input_volume', 'input_mute'], 'No input device (microphone) is connected.'); return }
  values.input_volume = audio.input_volume
  values.input_mute = audio.input_mute
  if (audio.input_volume === null) none(['input_volume'], 'The input device has no volume control.')
  if (audio.input_mute === null) none(['input_mute'], 'The input device has no mute control.')
}

/** The native input sources (macOS Text Input Sources, Windows keyboard layouts) into values and options. */
function nativeInputSource(native: SettingsNative | undefined, values: Record<SystemSettingName, SettingValue>, options: NonNullable<SettingsState['options']>, unsupported: SettingsState['unsupported']): void {
  let sources: ReturnType<NonNullable<SettingsNative['inputSources']>> | undefined
  try { sources = native?.inputSources?.() } catch (error) { sources = { error: error instanceof Error ? error.message : String(error) } }
  if (!sources || sources.error) { unsupported.push({ setting: 'input_source', reason: sources?.error ?? 'This build has no input-source route.' }); return }
  values.input_source = sources.current?.id ?? null
  options.input_source = sources.sources ?? []
}

const blank = (): Record<SystemSettingName, SettingValue> =>
  Object.fromEntries(SYSTEM_SETTINGS.map(name => [name, null])) as Record<SystemSettingName, SettingValue>

const WATCHDOG = ['-c', 'sleep "$1"; shift; exec "$@"', 'computer-use-wifi-watchdog']
/**
 * 8.0: what NSWorkspace reports for a wallpaper that is not a plain picture: a dynamic or built-in one chosen in System
 * Settings (macOS 15's Sequoia, an aerial). No public API can choose such a wallpaper again, so a change to it cannot
 * be undone. Found live on macOS 26.2 on 2026-12-09: the set reported success and did not hold.
 */
export const MAC_SYSTEM_WALLPAPER = '/System/Library/CoreServices/DefaultDesktop.heic'

const NO_API_MAC = (what: string, action: string) =>
  `macOS has no public API for ${what}. Make a shortcut with the ${action} action in Shortcuts and run it with system_settings {action: "run_shortcut"}.`

export function settingsBackend(platform: string, context: SettingsContext): SettingsBackend {
  if (platform === 'darwin') return macSettings(context)
  if (platform === 'win32') return windowsSettings(context)
  if (platform === 'linux') return linuxSettings(context)
  return {
    read: async () => ({ source: platform, values: blank(), can: [], unsupported: SYSTEM_SETTINGS.map(setting => ({ setting, reason: `No route on ${platform}.` })), notes: [] }),
    set: async () => ({ ok: false, error: `No route on ${platform}.` }),
    wifiWatchdog: async () => undefined,
    widgetsUnsupported: `No route on ${platform}.`,
  }
}

// ── macOS ────────────────────────────────────────────────────────────────────────────────────────────────────────

/** Volume, mute, the appearance and the wallpaper of every display, read without any permission; the wallpaper set. */
export const MAC_SETTINGS_SCRIPT = String.raw`ObjC.import('Foundation')
ObjC.import('AppKit')
function run(argv) {
  const req = JSON.parse(argv[0])
  const nil = o => o === undefined || o === null || (typeof o.isNil === 'function' && o.isNil())
  const str = o => { const v = ObjC.unwrap(o); return typeof v === 'string' ? v : null }
  const ws = $.NSWorkspace.sharedWorkspace
  const screens = $.NSScreen.screens
  if (req.op === 'read') {
    const app = Application.currentApplication()
    app.includeStandardAdditions = true
    let volume = null, muted = null
    try { const v = app.getVolumeSettings(); volume = typeof v.outputVolume === 'number' ? v.outputVolume : null; muted = typeof v.outputMuted === 'boolean' ? v.outputMuted : null } catch (e) {}
    const style = str($.NSUserDefaults.standardUserDefaults.stringForKey('AppleInterfaceStyle'))
    const wallpapers = []
    for (let i = 0; i < Number(screens.count); i++) { const u = ws.desktopImageURLForScreen(screens.objectAtIndex(i)); wallpapers.push(nil(u) ? null : str(u.path)) }
    return JSON.stringify({ volume, muted, dark: style === 'Dark', wallpapers })
  }
  if (req.op === 'wallpaper') {
    const url = $.NSURL.fileURLWithPath(req.path)
    const err = Ref()
    let failed = null
    for (let i = 0; i < Number(screens.count); i++) {
      if (!ws.setDesktopImageURLForScreenOptionsError(url, screens.objectAtIndex(i), $.NSDictionary.dictionary, err)) failed = nil(err[0]) ? 'refused' : str(err[0].localizedDescription)
    }
    return JSON.stringify(failed ? { ok: false, error: failed } : { ok: true })
  }
  return JSON.stringify({ ok: false, error: 'unknown op' })
}`

/** `networksetup -listallhardwareports`: the Wi-Fi device (en0 on most Macs, en1 on some). */
export function macWifiDevice(listing: string): string | undefined {
  const match = /Hardware Port:\s*(?:Wi-Fi|AirPort)\s*\nDevice:\s*(\S+)/i.exec(listing)
  return match?.[1]
}

/** `ipconfig getsummary <device>`: the network's name, `redacted` without Location Services, or undefined (none). */
export function macSsid(summary: string): string | 'redacted' | undefined {
  const match = /^\s*SSID\s*:\s*(.+)$/m.exec(summary)
  if (!match) return undefined
  const name = match[1].trim()
  return name === '<redacted>' ? 'redacted' : name
}

const automationDenied = (text: string) => /-1743|-1744|not authori[sz]ed|not allowed to send/i.test(text)

function macSettings(context: SettingsContext): SettingsBackend {
  const { spawn, signal } = context
  let device: string | null | undefined

  async function wifiDevice(): Promise<string | null> {
    if (device !== undefined) return device
    const result = await spawn('networksetup', ['-listallhardwareports'], 10_000, signal)
    device = (result.code === 0 && macWifiDevice(result.stdout)) || null
    return device
  }
  async function jxa<T>(request: Record<string, unknown>, timeoutMs = 15_000): Promise<T> {
    const result = await spawn('osascript', ['-l', 'JavaScript', '-e', MAC_SETTINGS_SCRIPT, JSON.stringify(request)], timeoutMs, signal)
    if (result.timedOut) throw new Error(`osascript gave no answer in ${timeoutMs / 1000} s`)
    if (result.code !== 0) throw new Error((result.stderr || result.stdout).trim().slice(0, 300))
    return JSON.parse(result.stdout.trim()) as T
  }
  async function applescript(script: string): Promise<SetOutcome> {
    const result = await spawn('osascript', ['-e', script], 15_000, signal)
    if (result.code === 0) return { ok: true }
    const text = (result.stderr || result.stdout).trim()
    return { ok: false, error: automationDenied(text) ? 'This app may not control System Events: allow it in System Settings > Privacy & Security > Automation.' : text.slice(0, 300) }
  }

  return {
    async read() {
      const values = blank()
      const notes: string[] = []
      const dev = await wifiDevice()
      let readError: string | undefined
      const [power, summary, local] = await Promise.all([
        dev ? spawn('networksetup', ['-getairportpower', dev], 10_000, signal) : undefined,
        dev ? spawn('ipconfig', ['getsummary', dev], 10_000, signal) : undefined,
        jxa<{ volume: number | null; muted: boolean | null; dark: boolean; wallpapers: Array<string | null> }>({ op: 'read' }, 8_000)
          .catch((error: unknown) => { readError = error instanceof Error ? error.message : String(error); return undefined }),
      ])
      if (power?.code === 0) values.wifi = /:\s*On\b/i.test(power.stdout)
      const ssid = summary?.code === 0 ? macSsid(summary.stdout) : undefined
      if (ssid === 'redacted') notes.push('The Wi-Fi network\'s name is shown only to an app with Location Services; it reads as null here.')
      else if (ssid) values.wifi_network = ssid
      if (local) {
        values.volume = local.volume
        values.mute = local.muted
        values.dark_mode = local.dark
        values.wallpaper = local.wallpapers[0] ?? null
        if (local.wallpapers.length > 1 && new Set(local.wallpapers).size > 1) notes.push(`The displays have different wallpapers; wallpaper is the main display's (${local.wallpapers.length} displays).`)
        if (values.wallpaper === MAC_SYSTEM_WALLPAPER) {
          notes.push('The wallpaper is a system one chosen in System Settings (dynamic or built in), which macOS reports as DefaultDesktop.heic. No public API can choose it again: a change to it cannot be undone, so the person is asked first.')
        }
        if (local.volume === null) notes.push('The output device has no volume control (HDMI or a digital output).')
      }
      // 8.0: the read above hung once in a live run on macOS 26.2 (the volume then read as null and the check could not put
      // it back). The volume and mute have a second route through AppleScript's own `get volume settings`.
      if (!local) {
        const sound = await spawn('osascript', ['-e', 'get volume settings'], 8_000, signal).catch(() => undefined)
        const parsed = sound?.code === 0 ? parseMacVolumeSettings(sound.stdout) : undefined
        if (parsed) { values.volume = parsed.volume; values.mute = parsed.mute }
        notes.push(`The settings read failed (${readError || 'no answer'})${parsed ? '; the volume and mute were read through AppleScript instead' : ''}.`)
      }
      if (!dev) notes.push('This Mac has no Wi-Fi device.')
      const options: NonNullable<SettingsState['options']> = {}
      const more: SettingsState['unsupported'] = []
      nativeInputSource(context.native, values, options, more)
      nativeAudio(context.native, values, options, more)
      const unsupported: SettingsState['unsupported'] = [
        ...more,
        { setting: 'do_not_disturb', reason: NO_API_MAC('Focus or Do Not Disturb', 'Set Focus') },
        { setting: 'bluetooth', reason: NO_API_MAC('Bluetooth', 'Set Bluetooth') },
        { setting: 'brightness', reason: `${NO_API_MAC('the built-in display\'s brightness', 'Set Brightness')} Or press key brightness_up or brightness_down (a step each).` },
        ...(dev ? [] : (['wifi', 'wifi_network'] as const).map(setting => ({ setting, reason: 'This Mac has no Wi-Fi device.' }))),
      ]
      const off = new Set(unsupported.map(item => item.setting))
      return { source: 'macos', values, can: SYSTEM_SETTINGS.filter(name => !off.has(name)), unsupported, notes, options }
    },

    async set(name, value) {
      if (name === 'wifi' || name === 'wifi_network') {
        const dev = await wifiDevice()
        if (!dev) return { ok: false, error: 'This Mac has no Wi-Fi device.' }
        const args = name === 'wifi' ? ['-setairportpower', dev, value ? 'on' : 'off'] : ['-setairportnetwork', dev, String(value)]
        const result = await spawn('networksetup', args, 30_000, signal)
        const said = (result.stdout + result.stderr).trim()
        // networksetup exits 0 after many failures and says so in words.
        if (result.code !== 0 || /error|could not|failed|unable/i.test(said)) return { ok: false, error: said.slice(0, 300) || `networksetup exited ${result.code}` }
        return { ok: true, via: 'networksetup' }
      }
      if (name === 'volume') return { ...(await applescript(`set volume output volume ${Math.round(Number(value))}`)), via: 'set_volume' }
      if (name === 'mute') return { ...(await applescript(`set volume output muted ${value ? 'true' : 'false'}`)), via: 'set_volume' }
      if (name === 'dark_mode') return { ...(await applescript(`tell application "System Events" to tell appearance preferences to set dark mode to ${value ? 'true' : 'false'}`)), via: 'system_events' }
      if (name === 'wallpaper') {
        const done = await jxa<{ ok: boolean; error?: string }>({ op: 'wallpaper', path: String(value) }).catch(error => ({ ok: false, error: String(error) }))
        return { ...done, via: 'nsworkspace' }
      }
      if (name === 'input_source') return nativeSelectSource(context.native, String(value), 'text_input_sources', 'System Settings › Keyboard › Input Sources')
      if (name === 'output_device' || name === 'input_device') {
        let audio: ReturnType<NonNullable<SettingsNative['audioDevices']>> | undefined
        try { audio = context.native?.audioDevices?.() } catch { audio = undefined }
        const found = findOption(name === 'output_device' ? audio?.output : audio?.input, String(value))
        if (!found) return { ok: false, error: `No ${name === 'output_device' ? 'output' : 'input'} device named ${String(value)}; options lists them.` }
        const done = context.native?.setDefaultAudioDevice?.(name === 'output_device' ? 'output' : 'input', found.id)
        return done?.ok ? { ok: true, via: 'core_audio' } : { ok: false, error: done?.error ?? 'This build has no sound-device route.' }
      }
      if (name === 'input_volume' || name === 'input_mute') {
        const done = context.native?.setInputLevel?.(name === 'input_volume' ? Number(value) : null, name === 'input_mute' ? Boolean(value) : null)
        return done?.ok ? { ok: true, via: 'core_audio' } : { ok: false, error: done?.error ?? 'This build has no sound-device route.' }
      }
      return { ok: false, error: name === 'do_not_disturb' ? NO_API_MAC('Focus', 'Set Focus') : name === 'bluetooth' ? NO_API_MAC('Bluetooth', 'Set Bluetooth') : `${NO_API_MAC('brightness', 'Set Brightness')} Or press key brightness_up or brightness_down (a step each).` }
    },

    async wifiWatchdog(seconds) {
      const dev = await wifiDevice()
      return dev ? { command: '/bin/sh', args: [...WATCHDOG, String(seconds), '/usr/sbin/networksetup', '-setairportpower', dev, 'on'] } : undefined
    },

    async runShortcut(name, input) {
      const listed = await spawn('shortcuts', ['list'], 20_000, signal)
      const available = listed.code === 0 ? listed.stdout.split('\n').map(line => line.trim()).filter(Boolean) : []
      const exact = available.find(item => item === name) ?? available.find(item => item.toLowerCase() === name.toLowerCase())
      if (!exact) return { ok: false, reason: 'not_found', available: available.slice(0, 30) }
      const dir = fs.mkdtempSync(path.join(context.tmpdir ?? os.tmpdir(), 'cu-shortcut-'))
      const inputPath = path.join(dir, `in-${randomBytes(4).toString('hex')}.txt`)
      const outputPath = path.join(dir, 'out')
      try {
        if (input !== undefined) fs.writeFileSync(inputPath, input, { mode: 0o600 })
        const result = await spawn('shortcuts', ['run', exact, ...(input !== undefined ? ['-i', inputPath] : []), '-o', outputPath, '--output-type', 'public.plain-text'], 120_000, signal)
        if (result.code !== 0) return { ok: false, reason: 'failed', error: (result.stderr || result.stdout).trim().slice(0, 500) || `shortcuts exited ${result.code}` }
        let output = ''
        try { output = fs.readFileSync(outputPath, 'utf8') } catch { output = result.stdout }
        return { ok: true, output: output.slice(0, 4000) }
      } finally {
        fs.rmSync(dir, { recursive: true, force: true })
      }
    },

    widgetsUnsupported: 'macOS has no public API for another app to list or place desktop widgets.',
  }
}

// ── Windows ──────────────────────────────────────────────────────────────────────────────────────────────────────

/** Core Audio's default output endpoint (IAudioEndpointVolume), the broadcast and the wallpaper call, for Add-Type. */
const WINDOWS_TYPES = String.raw`using System; using System.Runtime.InteropServices;
[ComImport, Guid("5CDF2C82-841E-4546-9722-0CF74078229A"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IAudioEndpointVolume {
  int f(); int g(); int h(); int i();
  int SetMasterVolumeLevelScalar(float level, Guid context);
  int j();
  int GetMasterVolumeLevelScalar(out float level);
  int k(); int l(); int m(); int n();
  int SetMute([MarshalAs(UnmanagedType.Bool)] bool mute, Guid context);
  int GetMute(out bool mute);
}
[ComImport, Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IMMDevice { int Activate(ref Guid id, int context, IntPtr parameters, [MarshalAs(UnmanagedType.IUnknown)] out object endpoint); }
[ComImport, Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IMMDeviceEnumerator { int f(); int GetDefaultAudioEndpoint(int flow, int role, out IMMDevice device); }
[ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")] class MMDeviceEnumeratorComObject { }
public static class CuSystem {
  static IAudioEndpointVolume Endpoint() {
    var enumerator = (IMMDeviceEnumerator)(new MMDeviceEnumeratorComObject());
    IMMDevice device;
    Marshal.ThrowExceptionForHR(enumerator.GetDefaultAudioEndpoint(0, 1, out device));
    var id = typeof(IAudioEndpointVolume).GUID;
    object endpoint;
    Marshal.ThrowExceptionForHR(device.Activate(ref id, 23, IntPtr.Zero, out endpoint));
    return (IAudioEndpointVolume)endpoint;
  }
  public static float Volume { get { float v; Marshal.ThrowExceptionForHR(Endpoint().GetMasterVolumeLevelScalar(out v)); return v; } set { Marshal.ThrowExceptionForHR(Endpoint().SetMasterVolumeLevelScalar(value, Guid.Empty)); } }
  public static bool Mute { get { bool m; Marshal.ThrowExceptionForHR(Endpoint().GetMute(out m)); return m; } set { Marshal.ThrowExceptionForHR(Endpoint().SetMute(value, Guid.Empty)); } }
  [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  static extern bool SystemParametersInfo(uint action, uint param, string value, uint flags);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)]
  static extern IntPtr SendMessageTimeout(IntPtr window, uint message, UIntPtr wParam, string lParam, uint flags, uint timeout, out UIntPtr result);
  public static bool Wallpaper(string file) { return SystemParametersInfo(0x14, 0, file, 3); }
  public static void Broadcast(string area) { UIntPtr r; SendMessageTimeout((IntPtr)0xffff, 0x1A, UIntPtr.Zero, area, 2, 5000, out r); }
}`

/**
 * 8.0 (X6): the sound endpoints (IMMDeviceEnumerator, each device's friendly name from its property store), the default
 * of each flow, and the default input's volume and mute. Windows has no public API to choose the default device.
 */
const WINDOWS_AUDIO = String.raw`using System; using System.Collections.Generic; using System.Runtime.InteropServices;
[StructLayout(LayoutKind.Sequential)] public struct CuPropKey { public Guid fmtid; public int pid; }
[StructLayout(LayoutKind.Explicit)] public struct CuPropVariant { [FieldOffset(0)] public ushort vt; [FieldOffset(8)] public IntPtr pointer; [FieldOffset(16)] public IntPtr pad; }
[ComImport, Guid("886d8eeb-8cf2-4446-8d02-cdba1dbdcf99"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface ICuPropertyStore { int GetCount(out int count); int GetAt(int index, out CuPropKey key); int GetValue(ref CuPropKey key, out CuPropVariant value); }
[ComImport, Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface ICuDevice {
  int Activate(ref Guid id, int context, IntPtr parameters, [MarshalAs(UnmanagedType.IUnknown)] out object endpoint);
  int OpenPropertyStore(int access, out ICuPropertyStore store);
  int GetId([MarshalAs(UnmanagedType.LPWStr)] out string id);
}
[ComImport, Guid("0BD7A1BE-7A1A-44DB-8397-CC5392387B5E"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface ICuDeviceCollection { int GetCount(out int count); int Item(int index, out ICuDevice device); }
[ComImport, Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface ICuEnumerator { int EnumAudioEndpoints(int flow, int state, out ICuDeviceCollection devices); int GetDefaultAudioEndpoint(int flow, int role, out ICuDevice device); }
[ComImport, Guid("5CDF2C82-841E-4546-9722-0CF74078229A"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface ICuEndpointVolume {
  int f(); int g(); int h(); int i();
  int SetMasterVolumeLevelScalar(float level, Guid context);
  int j();
  int GetMasterVolumeLevelScalar(out float level);
  int k(); int l(); int m(); int n();
  int SetMute([MarshalAs(UnmanagedType.Bool)] bool mute, Guid context);
  int GetMute(out bool mute);
}
[ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")] class CuEnumeratorObject { }
public static class CuAudio {
  static ICuEnumerator E() { return (ICuEnumerator)(new CuEnumeratorObject()); }
  static string Name(ICuDevice device) {
    ICuPropertyStore store;
    if (device.OpenPropertyStore(0, out store) != 0) return null;
    var key = new CuPropKey { fmtid = new Guid("a45c254e-df1c-4efd-8020-67d146a850e0"), pid = 14 };
    CuPropVariant value;
    if (store.GetValue(ref key, out value) != 0 || value.vt != 31) return null;
    return Marshal.PtrToStringUni(value.pointer);
  }
  public static string[] List(int flow) {
    ICuDeviceCollection all; var out_ = new List<string>();
    Marshal.ThrowExceptionForHR(E().EnumAudioEndpoints(flow, 1, out all));
    int count; all.GetCount(out count);
    for (int i = 0; i < count; i++) { ICuDevice d; all.Item(i, out d); string id; d.GetId(out id); out_.Add(id + "	" + (Name(d) ?? id)); }
    return out_.ToArray();
  }
  static ICuDevice Default(int flow) { ICuDevice d; return E().GetDefaultAudioEndpoint(flow, 0, out d) == 0 ? d : null; }
  public static string DefaultId(int flow) { var d = Default(flow); if (d == null) return null; string id; d.GetId(out id); return id; }
  static ICuEndpointVolume Input() {
    var d = Default(1); if (d == null) throw new Exception("No input device.");
    var id = typeof(ICuEndpointVolume).GUID; object endpoint;
    Marshal.ThrowExceptionForHR(d.Activate(ref id, 23, IntPtr.Zero, out endpoint));
    return (ICuEndpointVolume)endpoint;
  }
  public static float InputLevel { get { float v; Marshal.ThrowExceptionForHR(Input().GetMasterVolumeLevelScalar(out v)); return v; } set { Marshal.ThrowExceptionForHR(Input().SetMasterVolumeLevelScalar(value, Guid.Empty)); } }
  public static bool InputMute { get { bool m; Marshal.ThrowExceptionForHR(Input().GetMute(out m)); return m; } set { Marshal.ThrowExceptionForHR(Input().SetMute(value, Guid.Empty)); } }
}`

/** `id\tname` lines from CuAudio.List into options. */
export function parseWindowsDevices(lines: unknown): SettingOption[] {
  const list = Array.isArray(lines) ? lines : typeof lines === 'string' ? [lines] : []
  return list.filter((line): line is string => typeof line === 'string' && line.includes('\t')).map(line => {
    const [id, ...name] = line.split('\t')
    return { id: id, name: name.join('\t') || id }
  })
}

/** The radios (Wi-Fi, Bluetooth) through WinRT, from Windows PowerShell 5.1. */
const WINDOWS_RADIOS = String.raw`Add-Type -AssemblyName System.Runtime.WindowsRuntime
$asTask = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation` + '`' + String.raw`1' })[0]
function Await($op, [Type]$type) { $task = $asTask.MakeGenericMethod($type).Invoke($null, @($op)); $task.Wait(-1) | Out-Null; $task.Result }
[Windows.Devices.Radios.Radio,Windows.System.Devices,ContentType=WindowsRuntime] | Out-Null
[Windows.Devices.Radios.RadioAccessStatus,Windows.System.Devices,ContentType=WindowsRuntime] | Out-Null
[Windows.Devices.Radios.RadioState,Windows.System.Devices,ContentType=WindowsRuntime] | Out-Null
function Radios { Await ([Windows.Devices.Radios.Radio]::GetRadiosAsync()) ([System.Collections.Generic.IReadOnlyList[Windows.Devices.Radios.Radio]]) }`

export function windowsReadScript(): string {
  return `$types = @'\n${WINDOWS_TYPES}\n'@\n$out = [ordered]@{}\ntry {\n${WINDOWS_RADIOS}\nforeach ($r in (Radios)) { if ("$($r.Kind)" -eq 'WiFi') { $out.wifi = ("$($r.State)" -eq 'On') } elseif ("$($r.Kind)" -eq 'Bluetooth') { $out.bluetooth = ("$($r.State)" -eq 'On') } }\n} catch { $out.radios_error = $_.Exception.Message }
try { $line = @(netsh wlan show interfaces) | Where-Object { $_ -match '^\\s*SSID\\s*:' } | Select-Object -First 1; if ($line) { $out.wifi_network = ($line -split ':', 2)[1].Trim() } } catch {}
try { Add-Type -TypeDefinition $types; $out.volume = [int][math]::Round([CuSystem]::Volume * 100); $out.mute = [CuSystem]::Mute } catch { $out.audio_error = $_.Exception.Message }
try { $t = Get-ItemProperty 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize'; $out.dark_mode = ($t.AppsUseLightTheme -eq 0) } catch {}
try { $out.wallpaper = [string](Get-ItemProperty 'HKCU:\\Control Panel\\Desktop').WallPaper } catch {}
try { $b = @(Get-CimInstance -Namespace root/WMI -ClassName WmiMonitorBrightness -ErrorAction Stop); if ($b.Count) { $out.brightness = [int]$b[0].CurrentBrightness } else { $out.brightness_none = $true } } catch { $out.brightness_none = $true }
try { Add-Type -TypeDefinition @'\n${WINDOWS_AUDIO}\n'@
  $out.output_devices = @([CuAudio]::List(0)); $out.input_devices = @([CuAudio]::List(1))
  $out.default_output = [CuAudio]::DefaultId(0); $out.default_input = [CuAudio]::DefaultId(1)
  if ($out.default_input) { try { $out.input_volume = [int][math]::Round([CuAudio]::InputLevel * 100); $out.input_mute = [CuAudio]::InputMute } catch { $out.input_level_error = $_.Exception.Message } }
} catch { $out.devices_error = $_.Exception.Message }
$out | ConvertTo-Json -Compress -Depth 4`
}

export function windowsSetScript(name: SystemSettingName, value: boolean | number | string): string {
  const lit = (text: string) => `'${text.replace(/'/g, "''")}'`
  const types = `$types = @'\n${WINDOWS_TYPES}\n'@\nAdd-Type -TypeDefinition $types\n`
  switch (name) {
    case 'wifi':
    case 'bluetooth':
      return `${WINDOWS_RADIOS}\nAwait ([Windows.Devices.Radios.Radio]::RequestAccessAsync()) ([Windows.Devices.Radios.RadioAccessStatus]) | Out-Null\n$radio = @(Radios) | Where-Object { "$($_.Kind)" -eq '${name === 'wifi' ? 'WiFi' : 'Bluetooth'}' } | Select-Object -First 1\nif (-not $radio) { throw 'No ${name === 'wifi' ? 'Wi-Fi' : 'Bluetooth'} radio.' }\n$status = Await ($radio.SetStateAsync([Windows.Devices.Radios.RadioState]::${value ? 'On' : 'Off'})) ([Windows.Devices.Radios.RadioAccessStatus])\n"$status"`
    case 'wifi_network':
      return `$said = (& netsh wlan connect ("name=" + ${lit(String(value))})) -join ' '\nif ($LASTEXITCODE -ne 0) { throw $said }\n$said`
    case 'volume':
      return `${types}[CuSystem]::Volume = [float](${Math.round(Number(value))} / 100.0)\n'done'`
    case 'mute':
      return `${types}[CuSystem]::Mute = $${value ? 'true' : 'false'}\n'done'`
    case 'dark_mode':
      return `${types}$k = 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize'\nSet-ItemProperty -Path $k -Name AppsUseLightTheme -Value ${value ? 0 : 1} -Type DWord\nSet-ItemProperty -Path $k -Name SystemUsesLightTheme -Value ${value ? 0 : 1} -Type DWord\n[CuSystem]::Broadcast('ImmersiveColorSet')\n'done'`
    case 'wallpaper':
      return `${types}if (-not [CuSystem]::Wallpaper(${lit(String(value))})) { throw 'SystemParametersInfo refused the wallpaper.' }\n'done'`
    case 'input_volume':
      return `Add-Type -TypeDefinition @'\n${WINDOWS_AUDIO}\n'@\n[CuAudio]::InputLevel = [float](${Math.round(Number(value))} / 100.0)\n'done'`
    case 'input_mute':
      return `Add-Type -TypeDefinition @'\n${WINDOWS_AUDIO}\n'@\n[CuAudio]::InputMute = $${value ? 'true' : 'false'}\n'done'`
    case 'brightness':
      return `$m = @(Get-CimInstance -Namespace root/WMI -ClassName WmiMonitorBrightnessMethods -ErrorAction Stop)\nif (-not $m.Count) { throw 'No display reports brightness (an external monitor sets its own).' }\n$m | Invoke-CimMethod -MethodName WmiSetBrightness -Arguments @{ Timeout = 1; Brightness = [byte]${Math.round(Number(value))} } | Out-Null\n'done'`
    default:
      return `throw 'Windows has no public API for Do Not Disturb.'`
  }
}

function windowsSettings(context: SettingsContext): SettingsBackend {
  const { spawn, signal } = context
  // WinRT (the radios) needs Windows PowerShell 5.1; PowerShell 7 dropped it.
  const run = async (script: string, timeoutMs = 30_000) => {
    const result = await spawn('powershell.exe', windowsPowerShellArgs(script), timeoutMs, signal)
    if (result.code !== 0) throw new Error(plainPowerShellError(result.stderr) || `PowerShell exited ${result.code}`)
    return result.stdout.trim()
  }
  return {
    async read() {
      const raw = JSON.parse(await run(windowsReadScript()) || '{}') as Record<string, unknown>
      const values = blank()
      for (const name of SYSTEM_SETTINGS) if (raw[name] !== undefined && raw[name] !== null && raw[name] !== '') values[name] = raw[name] as SettingValue
      const unsupported: SettingsState['unsupported'] = [{ setting: 'do_not_disturb', reason: 'Windows has no public API for Do Not Disturb.' }]
      const options: NonNullable<SettingsState['options']> = {}
      nativeInputSource(context.native, values, options, unsupported)
      const choose = 'Windows has no public API to choose the default sound device: the person picks it in Settings › System › Sound (hand_off can ask them).'
      if (raw.devices_error) {
        for (const setting of ['output_device', 'input_device', 'input_volume', 'input_mute'] as const) unsupported.push({ setting, reason: `The sound devices could not be read: ${String(raw.devices_error)}` })
      } else {
        options.output_device = parseWindowsDevices(raw.output_devices)
        options.input_device = parseWindowsDevices(raw.input_devices)
        values.output_device = options.output_device.find(device => device.id === raw.default_output)?.name ?? null
        values.input_device = options.input_device.find(device => device.id === raw.default_input)?.name ?? null
        unsupported.push({ setting: 'output_device', reason: choose }, { setting: 'input_device', reason: choose })
        if (!raw.default_input) for (const setting of ['input_volume', 'input_mute'] as const) unsupported.push({ setting, reason: 'No input device (microphone) is connected.' })
      }
      if (raw.brightness_none) unsupported.push({ setting: 'brightness', reason: 'No display reports brightness through WMI (an external monitor sets its own).' })
      if (values.wifi === null) unsupported.push({ setting: 'wifi', reason: `No Wi-Fi radio${raw.radios_error ? `: ${raw.radios_error}` : '.'}` })
      if (values.bluetooth === null) unsupported.push({ setting: 'bluetooth', reason: `No Bluetooth radio${raw.radios_error ? `: ${raw.radios_error}` : '.'}` })
      const notes = raw.audio_error ? [`Volume could not be read: ${raw.audio_error}`] : []
      const off = new Set(unsupported.map(item => item.setting))
      return { source: 'windows', values, can: SYSTEM_SETTINGS.filter(name => !off.has(name)), unsupported, notes, options }
    },
    async set(name, value) {
      if (name === 'input_source') return nativeSelectSource(context.native, String(value), 'keyboard_layout', 'Settings › Time & language › Language & region')
      if (name === 'output_device' || name === 'input_device') return { ok: false, error: 'Windows has no public API to choose the default sound device.' }
      try {
        const said = await run(windowsSetScript(name, value))
        if ((name === 'wifi' || name === 'bluetooth') && !/Allowed/i.test(said)) return { ok: false, error: `Windows answered ${said || 'nothing'} (Settings > Privacy > Radios may deny it).` }
        return { ok: true, via: name === 'wifi' || name === 'bluetooth' ? 'radios' : name === 'wifi_network' ? 'netsh' : name === 'brightness' ? 'wmi' : name === 'input_volume' || name === 'input_mute' ? 'core_audio' : 'win32' }
      } catch (error) { return { ok: false, error: error instanceof Error ? error.message : String(error) } }
    },
    async wifiWatchdog(seconds) {
      const script = `Start-Sleep -Seconds ${seconds}\n${windowsSetScript('wifi', true)}`
      return { command: 'powershell.exe', args: ['-WindowStyle', 'Hidden', ...windowsPowerShellArgs(script)] }
    },
    widgetsUnsupported: 'Windows has no public API for the Widgets board.',
  }
}

// ── Linux ────────────────────────────────────────────────────────────────────────────────────────────────────────

/** AppleScript's `get volume settings`: "output volume:24, input volume:50, alert volume:100, output muted:false". */
export function parseMacVolumeSettings(text: string): { volume: number | null; mute: boolean | null } | undefined {
  const volume = /output volume:\s*(\d+|missing value)/.exec(text)?.[1]
  const muted = /output muted:\s*(true|false|missing value)/.exec(text)?.[1]
  if (volume === undefined && muted === undefined) return undefined
  return {
    volume: volume === undefined || volume === 'missing value' ? null : Number(volume),
    mute: muted === 'true' ? true : muted === 'false' ? false : null,
  }
}

/** `wpctl get-volume`: "Volume: 0.40 [MUTED]". */
export function parseWpctl(text: string): { volume: number; mute: boolean } | undefined {
  const match = /Volume:\s*([\d.]+)/.exec(text)
  return match ? { volume: Math.round(Number(match[1]) * 100), mute: /\[MUTED\]/.test(text) } : undefined
}

/** `nmcli -t -f ACTIVE,SSID dev wifi list`: the active network (colons in names come escaped). */
export function parseNmcliActive(text: string): string | undefined {
  for (const line of text.split('\n')) {
    if (!line.startsWith('yes:')) continue
    return line.slice(4).replace(/\\:/g, ':').trim() || undefined
  }
  return undefined
}

/** `brightnessctl -m`: "intel_backlight,backlight,500,50%,1000". */
export function parseBrightnessctl(text: string): number | undefined {
  const fields = text.trim().split('\n')[0]?.split(',')
  const percent = fields?.[3]?.replace('%', '')
  return percent && /^\d+$/.test(percent) ? Number(percent) : undefined
}

/** KDE's Do Not Disturb `Until` (KConfig's "yyyy,M,d,h,m,s"): on while it is in the future. */
export function kdeDndActive(until: string, now = new Date()): boolean {
  const parts = until.trim().split(',').map(Number)
  if (parts.length < 3 || parts.some(Number.isNaN)) return false
  const [year, month, day, hour = 0, minute = 0, second = 0] = parts
  return new Date(year, month - 1, day, hour, minute, second) > now
}

const gsettingsValue = (text: string) => text.trim().replace(/^'(.*)'$/, '$1')

/** GNOME's input sources: "[('xkb', 'us'), ('ibus', 'mozc-jp')]" into `xkb:us` ids. */
export function parseGnomeSources(text: string): SettingOption[] {
  const out: SettingOption[] = []
  for (const match of text.matchAll(/\('([^']*)',\s*'([^']*)'\)/g)) out.push({ id: `${match[1]}:${match[2]}`, name: match[2] })
  return out
}

/** KDE's `getLayoutsList`: "([('us', '', 'English (US)'), ('de', 'nodeadkeys', 'German')],)". */
export function parseKdeLayouts(text: string): SettingOption[] {
  const out: SettingOption[] = []
  for (const match of text.matchAll(/\('([^']*)',\s*'([^']*)',\s*'([^']*)'\)/g)) out.push({ id: match[2] ? `${match[1]}(${match[2]})` : match[1], name: match[3] || match[1] })
  return out
}

/** `pactl list sinks` (or sources): each device's Name and Description; monitors of outputs are left out. */
export function parsePactlDevices(text: string): SettingOption[] {
  const out: SettingOption[] = []
  for (const block of text.split(/\n(?=(?:Sink|Source) #)/)) {
    const id = /^\s*Name:\s*(.+)$/m.exec(block)?.[1]?.trim()
    if (!id || id.endsWith('.monitor')) continue
    const name = /^\s*Description:\s*(.+)$/m.exec(block)?.[1]?.trim()
    out.push({ id, name: name || id })
  }
  return out
}

/** The KDE widgets script: list every widget, then add or remove one. */
export function kdeWidgetsScript(request: { op: 'list' } | { op: 'add'; plugin: string } | { op: 'remove'; id: number }): string {
  const head = `var out = { widgets: [] }; var nd = desktops().length; var cs = desktops().concat(panels());`
  const op = request.op === 'add'
    ? `var ds = desktops(); var d = ds[0]; for (var k = 0; k < ds.length; k++) if (ds[k].screen === 0) d = ds[k]; var w = d ? d.addWidget(${JSON.stringify(request.plugin)}) : null; out.added = w ? w.id : null;`
    : request.op === 'remove'
      ? `out.removed = false; for (var k = 0; k < cs.length; k++) { var w = cs[k].widgetById(${Number(request.id)}); if (w) { w.remove(); out.removed = true; break } }`
      : ''
  const list = `for (var i = 0; i < cs.length; i++) { var ws = cs[i].widgets(); for (var j = 0; j < ws.length; j++) out.widgets.push({ id: ws[j].id, plugin: ws[j].type, where: i < nd ? 'desktop' : 'panel', screen: cs[i].screen }) }`
  return `${head} ${op} ${list} print(JSON.stringify(out));`
}

function linuxSettings(context: SettingsContext): SettingsBackend {
  const { spawn, signal } = context
  const env = context.env ?? process.env
  const kind = linuxDesktopKind(env)
  const has = (result: { code: number; stderr: string }) => !(result.code === -1 && /ENOENT/.test(result.stderr))
  const run = (command: string, args: string[], timeoutMs = 10_000) => spawn(command, args, timeoutMs, signal)
  const ok = (result: { code: number; stdout: string; stderr: string }, via: string): SetOutcome =>
    result.code === 0 ? { ok: true, via } : { ok: false, error: (result.stderr || result.stdout).trim().slice(0, 300) || `exit ${result.code}`, via }
  async function kread(file: string, group: string, key: string): Promise<string | undefined> {
    for (const command of ['kreadconfig6', 'kreadconfig5']) {
      const result = await run(command, ['--file', file, '--group', group, '--key', key])
      if (has(result)) return result.code === 0 ? result.stdout.trim() : undefined
    }
    return undefined
  }
  async function kwrite(args: string[]) {
    let last = await run('kwriteconfig6', args)
    if (!has(last)) last = await run('kwriteconfig5', args)
    return last
  }
  let audio: 'wpctl' | 'pactl' | null | undefined
  async function audioTool(): Promise<'wpctl' | 'pactl' | null> {
    if (audio !== undefined) return audio
    if (has(await run('wpctl', ['--version']))) audio = 'wpctl'
    else if (has(await run('pactl', ['--version']))) audio = 'pactl'
    else audio = null
    return audio
  }
  async function kdePlasma(script: string): Promise<string> {
    const result = await run('gdbus', ['call', '--session', '--dest', 'org.kde.plasmashell', '--object-path', '/PlasmaShell',
      '--method', 'org.kde.PlasmaShell.evaluateScript', gvariantString(script)], 15_000)
    if (result.code !== 0) throw new Error(`Plasma refused the script: ${result.stderr.trim().slice(0, 300) || `gdbus exited ${result.code}`}`)
    const text = parseGdbusString(result.stdout)
    if (!text) throw new Error('Plasma printed nothing for the script (this Plasma may not return script output).')
    return text
  }

  return {
    async read() {
      const values = blank()
      const unsupported: SettingsState['unsupported'] = []
      const notes: string[] = []
      const none = (setting: SystemSettingName, reason: string) => unsupported.push({ setting, reason })

      const radio = await run('nmcli', ['radio', 'wifi'])
      if (!has(radio)) { none('wifi', 'NetworkManager (nmcli) is not here.'); none('wifi_network', 'NetworkManager (nmcli) is not here.') } else {
        if (radio.code === 0) values.wifi = /enabled/i.test(radio.stdout)
        const active = await run('nmcli', ['-t', '-f', 'ACTIVE,SSID', 'dev', 'wifi', 'list', '--rescan', 'no'])
        if (active.code === 0) values.wifi_network = parseNmcliActive(active.stdout) ?? null
      }

      const sound = await audioTool()
      if (sound === 'wpctl') {
        const parsed = parseWpctl((await run('wpctl', ['get-volume', '@DEFAULT_AUDIO_SINK@'])).stdout)
        if (parsed) { values.volume = parsed.volume; values.mute = parsed.mute }
      } else if (sound === 'pactl') {
        const volume = /(\d+)%/.exec((await run('pactl', ['get-sink-volume', '@DEFAULT_SINK@'])).stdout)
        if (volume) values.volume = Number(volume[1])
        values.mute = /Mute:\s*yes/i.test((await run('pactl', ['get-sink-mute', '@DEFAULT_SINK@'])).stdout)
      } else { none('volume', 'Neither wpctl (PipeWire) nor pactl (PulseAudio) is here.'); none('mute', 'Neither wpctl nor pactl is here.') }

      if (kind === 'gnome') {
        values.dark_mode = gsettingsValue((await run('gsettings', ['get', 'org.gnome.desktop.interface', 'color-scheme'])).stdout) === 'prefer-dark'
        const uri = gsettingsValue((await run('gsettings', ['get', 'org.gnome.desktop.background', 'picture-uri'])).stdout)
        try { values.wallpaper = uri.startsWith('file:') ? fileURLToPath(uri) : uri || null } catch { values.wallpaper = uri || null }
        values.do_not_disturb = gsettingsValue((await run('gsettings', ['get', 'org.gnome.desktop.notifications', 'show-banners'])).stdout) === 'false'
      } else if (kind === 'kde') {
        const scheme = await kread('kdeglobals', 'General', 'ColorScheme')
        values.dark_mode = scheme ? /dark/i.test(scheme) : null
        const until = await kread('plasmanotifyrc', 'DoNotDisturb', 'Until')
        values.do_not_disturb = until ? kdeDndActive(until) : false
        notes.push('KDE Plasma does not report the wallpaper through a public command; wallpaper reads as null and a change is checked by Plasma\'s answer only.')
      } else if (kind === 'xfce') {
        none('dark_mode', 'XFCE has no dark-mode setting this server knows (GNOME and KDE Plasma do).')
        const listed = await run('xfconf-query', ['-c', 'xfce4-desktop', '-l'])
        const first = listed.stdout.split('\n').find(line => line.endsWith('/last-image'))
        if (first) values.wallpaper = (await run('xfconf-query', ['-c', 'xfce4-desktop', '-p', first])).stdout.trim() || null
        const dnd = await run('xfconf-query', ['-c', 'xfce4-notifyd', '-p', '/do-not-disturb'])
        values.do_not_disturb = dnd.code === 0 ? dnd.stdout.trim() === 'true' : false
      } else {
        for (const setting of ['dark_mode', 'wallpaper', 'do_not_disturb'] as const) none(setting, `This desktop (${env.XDG_CURRENT_DESKTOP || 'unknown'}) has no route here; GNOME, KDE Plasma and XFCE do.`)
      }

      // 8.0 (X5): the keyboard input source.
      const options: NonNullable<SettingsState['options']> = {}
      if (kind === 'gnome') {
        options.input_source = parseGnomeSources((await run('gsettings', ['get', 'org.gnome.desktop.input-sources', 'sources'])).stdout)
        const recent = parseGnomeSources((await run('gsettings', ['get', 'org.gnome.desktop.input-sources', 'mru-sources'])).stdout)
        values.input_source = recent[0]?.id ?? options.input_source[0]?.id ?? null
      } else if (kind === 'kde') {
        const listed = await run('gdbus', ['call', '--session', '--dest', 'org.kde.keyboard', '--object-path', '/Layouts', '--method', 'org.kde.KeyboardLayouts.getLayoutsList'])
        const index = /uint32\s+(\d+)/.exec((await run('gdbus', ['call', '--session', '--dest', 'org.kde.keyboard', '--object-path', '/Layouts', '--method', 'org.kde.KeyboardLayouts.getLayout'])).stdout)?.[1]
        if (listed.code === 0) { options.input_source = parseKdeLayouts(listed.stdout); values.input_source = index !== undefined ? options.input_source[Number(index)]?.id ?? null : null }
        else none('input_source', 'KDE\'s keyboard service (org.kde.keyboard) did not answer.')
      } else if (env.WAYLAND_DISPLAY && !env.DISPLAY) {
        none('input_source', 'This Wayland desktop has no input-source route here; GNOME and KDE Plasma do.')
      } else {
        const query = await run('setxkbmap', ['-query'])
        if (!has(query)) none('input_source', 'setxkbmap is not here.')
        else {
          const layouts = (/^layout:\s*(.+)$/m.exec(query.stdout)?.[1] ?? '').split(',').map(layout => layout.trim()).filter(Boolean)
          options.input_source = layouts.map(layout => ({ id: layout, name: layout }))
          values.input_source = layouts[0] ?? null
        }
      }

      // 8.0 (X6): the sound devices, through pactl (PulseAudio, and PipeWire's pipewire-pulse).
      const pactl = await run('pactl', ['list', 'sinks'])
      if (!has(pactl)) {
        for (const setting of ['output_device', 'input_device', 'input_volume', 'input_mute'] as const) none(setting, 'pactl is not here (it comes with PulseAudio, and with PipeWire as pipewire-pulse).')
      } else {
        options.output_device = parsePactlDevices(pactl.stdout)
        options.input_device = parsePactlDevices((await run('pactl', ['list', 'sources'])).stdout)
        const info = (await run('pactl', ['info'])).stdout
        const sink = /^Default Sink:\s*(.+)$/m.exec(info)?.[1]?.trim()
        const source = /^Default Source:\s*(.+)$/m.exec(info)?.[1]?.trim()
        values.output_device = options.output_device.find(device => device.id === sink)?.name ?? null
        values.input_device = options.input_device.find(device => device.id === source)?.name ?? null
        if (!options.input_device.length) {
          for (const setting of ['input_device', 'input_volume', 'input_mute'] as const) none(setting, 'No input device (microphone) is connected.')
        } else {
          const level = /(\d+)%/.exec((await run('pactl', ['get-source-volume', '@DEFAULT_SOURCE@'])).stdout)
          if (level) values.input_volume = Number(level[1])
          values.input_mute = /Mute:\s*yes/i.test((await run('pactl', ['get-source-mute', '@DEFAULT_SOURCE@'])).stdout)
        }
      }

      const bt = await run('bluetoothctl', ['show'])
      if (!has(bt)) none('bluetooth', 'BlueZ (bluetoothctl) is not here.')
      else if (/No default controller/i.test(bt.stdout + bt.stderr)) none('bluetooth', 'No Bluetooth controller.')
      else values.bluetooth = /Powered:\s*yes/i.test(bt.stdout)

      const light = await run('brightnessctl', ['-m'])
      if (!has(light)) none('brightness', 'brightnessctl is not here (install it; it sets the backlight through logind).')
      else { const level = parseBrightnessctl(light.stdout); if (level === undefined) none('brightness', 'No backlight (an external monitor sets its own).'); else values.brightness = level }

      const off = new Set(unsupported.map(item => item.setting))
      return { source: kind === 'other' ? 'linux' : kind, values, can: SYSTEM_SETTINGS.filter(name => !off.has(name)), unsupported, notes, options }
    },

    async set(name, value) {
      switch (name) {
        case 'wifi': return ok(await run('nmcli', ['radio', 'wifi', value ? 'on' : 'off'], 20_000), 'nmcli')
        case 'wifi_network': return ok(await run('nmcli', ['connection', 'up', 'id', String(value)], 60_000), 'nmcli')
        case 'volume': {
          const sound = await audioTool()
          if (sound === 'wpctl') return ok(await run('wpctl', ['set-volume', '@DEFAULT_AUDIO_SINK@', (Number(value) / 100).toFixed(2)]), 'wpctl')
          if (sound === 'pactl') return ok(await run('pactl', ['set-sink-volume', '@DEFAULT_SINK@', `${Math.round(Number(value))}%`]), 'pactl')
          return { ok: false, error: 'Neither wpctl nor pactl is here.' }
        }
        case 'mute': {
          const sound = await audioTool()
          if (sound === 'wpctl') return ok(await run('wpctl', ['set-mute', '@DEFAULT_AUDIO_SINK@', value ? '1' : '0']), 'wpctl')
          if (sound === 'pactl') return ok(await run('pactl', ['set-sink-mute', '@DEFAULT_SINK@', value ? '1' : '0']), 'pactl')
          return { ok: false, error: 'Neither wpctl nor pactl is here.' }
        }
        case 'dark_mode':
          if (kind === 'gnome') return ok(await run('gsettings', ['set', 'org.gnome.desktop.interface', 'color-scheme', value ? 'prefer-dark' : 'default']), 'gsettings')
          if (kind === 'kde') return ok(await run('plasma-apply-colorscheme', [value ? 'BreezeDark' : 'BreezeLight'], 20_000), 'plasma-apply-colorscheme')
          return { ok: false, error: 'No dark-mode route on this desktop.' }
        case 'wallpaper': {
          const file = String(value)
          if (kind === 'gnome') {
            const uri = pathToFileURL(file).href
            const first = await run('gsettings', ['set', 'org.gnome.desktop.background', 'picture-uri', uri])
            if (first.code !== 0) return ok(first, 'gsettings')
            await run('gsettings', ['set', 'org.gnome.desktop.background', 'picture-uri-dark', uri])
            return { ok: true, via: 'gsettings' }
          }
          if (kind === 'kde') return ok(await run('plasma-apply-wallpaperimage', [file], 20_000), 'plasma-apply-wallpaperimage')
          if (kind === 'xfce') {
            const props = (await run('xfconf-query', ['-c', 'xfce4-desktop', '-l'])).stdout.split('\n').filter(line => line.endsWith('/last-image'))
            if (!props.length) return { ok: false, error: 'XFCE lists no backdrop to set.' }
            for (const prop of props) { const result = await run('xfconf-query', ['-c', 'xfce4-desktop', '-p', prop, '-s', file]); if (result.code !== 0) return ok(result, 'xfconf-query') }
            return { ok: true, via: 'xfconf-query' }
          }
          return { ok: false, error: 'No wallpaper route on this desktop.' }
        }
        case 'do_not_disturb':
          if (kind === 'gnome') return ok(await run('gsettings', ['set', 'org.gnome.desktop.notifications', 'show-banners', value ? 'false' : 'true']), 'gsettings')
          if (kind === 'kde') return ok(await kwrite(value ? ['--file', 'plasmanotifyrc', '--group', 'DoNotDisturb', '--key', 'Until', '2100,1,1,0,0,0'] : ['--file', 'plasmanotifyrc', '--group', 'DoNotDisturb', '--key', 'Until', '--delete']), 'kwriteconfig')
          if (kind === 'xfce') return ok(await run('xfconf-query', ['-c', 'xfce4-notifyd', '-p', '/do-not-disturb', '-n', '-t', 'bool', '-s', value ? 'true' : 'false']), 'xfconf-query')
          return { ok: false, error: 'No Do Not Disturb route on this desktop.' }
        case 'bluetooth': return ok(await run('bluetoothctl', ['power', value ? 'on' : 'off'], 20_000), 'bluetoothctl')
        case 'brightness': return ok(await run('brightnessctl', ['set', `${Math.round(Number(value))}%`]), 'brightnessctl')
        case 'input_source': {
          const wanted = String(value)
          if (kind === 'gnome') {
            const sources = parseGnomeSources((await run('gsettings', ['get', 'org.gnome.desktop.input-sources', 'sources'])).stdout)
            const index = sources.findIndex(source => source.id === wanted || source.name === wanted)
            if (index < 0) return { ok: false, error: `${wanted} is not one of GNOME's input sources (Settings › Keyboard); options lists them.` }
            // GNOME has no command for this; its shell does it where Eval is allowed (unsafe mode, or older GNOME).
            const evaluated = await run('gdbus', ['call', '--session', '--dest', 'org.gnome.Shell', '--object-path', '/org/gnome/Shell', '--method', 'org.gnome.Shell.Eval',
              `imports.ui.status.keyboard.getInputSourceManager().inputSources[${index}].activate(true)`])
            if (evaluated.code === 0 && /^\(true/.test(evaluated.stdout.trim())) return { ok: true, via: 'gnome_shell' }
            return { ok: false, error: 'GNOME lets only its own shortcut switch the input source here (key super+space cycles them).' }
          }
          if (kind === 'kde') {
            const layouts = parseKdeLayouts((await run('gdbus', ['call', '--session', '--dest', 'org.kde.keyboard', '--object-path', '/Layouts', '--method', 'org.kde.KeyboardLayouts.getLayoutsList'])).stdout)
            const index = layouts.findIndex(layout => layout.id === wanted || layout.name.toLowerCase() === wanted.toLowerCase())
            if (index < 0) return { ok: false, error: `${wanted} is not one of KDE's layouts (System Settings › Keyboard › Layouts); options lists them.` }
            return ok(await run('gdbus', ['call', '--session', '--dest', 'org.kde.keyboard', '--object-path', '/Layouts', '--method', 'org.kde.KeyboardLayouts.setLayout', `uint32 ${index}`]), 'kde_keyboard')
          }
          if (!/^[A-Za-z0-9_+-]+(?:\([A-Za-z0-9_-]+\))?$/.test(wanted)) return { ok: false, error: 'An X keyboard layout is a name like us or de.' }
          // setxkbmap puts the layout first and keeps the others after it.
          const query = (await run('setxkbmap', ['-query'])).stdout
          const others = (/^layout:\s*(.+)$/m.exec(query)?.[1] ?? '').split(',').map(layout => layout.trim()).filter(layout => layout && layout !== wanted)
          return ok(await run('setxkbmap', ['-layout', [wanted, ...others].join(',')]), 'setxkbmap')
        }
        case 'output_device':
        case 'input_device': {
          const list = parsePactlDevices((await run('pactl', ['list', name === 'output_device' ? 'sinks' : 'sources'])).stdout)
          const found = findOption(list, String(value))
          if (!found) return { ok: false, error: `No ${name === 'output_device' ? 'output' : 'input'} device named ${String(value)}; options lists them.` }
          return ok(await run('pactl', [name === 'output_device' ? 'set-default-sink' : 'set-default-source', found.id]), 'pactl')
        }
        case 'input_volume': return ok(await run('pactl', ['set-source-volume', '@DEFAULT_SOURCE@', `${Math.round(Number(value))}%`]), 'pactl')
        case 'input_mute': return ok(await run('pactl', ['set-source-mute', '@DEFAULT_SOURCE@', value ? '1' : '0']), 'pactl')
      }
    },

    async wifiWatchdog(seconds) {
      return { command: '/bin/sh', args: [...WATCHDOG, String(seconds), 'nmcli', 'radio', 'wifi', 'on'] }
    },

    ...(kind === 'kde' ? {
      widgets: {
        list: async () => (JSON.parse(await kdePlasma(kdeWidgetsScript({ op: 'list' }))) as { widgets: Widget[] }).widgets,
        add: async (plugin: string) => {
          const out = JSON.parse(await kdePlasma(kdeWidgetsScript({ op: 'add', plugin }))) as { added: number | null; widgets: Widget[] }
          return { added: out.added ?? null, widgets: out.widgets }
        },
        remove: async (id: number) => {
          const out = JSON.parse(await kdePlasma(kdeWidgetsScript({ op: 'remove', id }))) as { removed: boolean; widgets: Widget[] }
          return { removed: out.removed, widgets: out.widgets }
        },
      },
    } : { widgetsUnsupported: kind === 'gnome' ? 'GNOME has no desktop widgets.' : 'Widgets are placed through KDE Plasma\'s scripting only; this desktop is not Plasma.' }),
  }
}
