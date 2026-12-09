/**
 * 8.0 (roadmap B3): an agent display. Apps the agent launches run where the person's screens are not, and are captured
 * and driven there, so the person keeps their own screen, pointer and keyboard.
 *
 * - **Linux**: a private Xvfb display (`:99` and up, no TCP), with a window manager when one is installed (window
 *   listing needs one that follows EWMH: openbox, xfwm4, fluxbox, matchbox). While it is on, the process's `DISPLAY`
 *   names it (apps launched from here open there; capture, window listing and XTest input follow `DISPLAY`), the
 *   native input route is XTest whatever the person's session uses, and the person's own input neither pauses the agent
 *   nor counts as user activity. The status card stays on the person's display. Written for 8.0; not yet run on Linux.
 * - **macOS**: refused by name. A display the person cannot see needs a private API (CGVirtualDisplay), and 8.0 uses
 *   public APIs only.
 * - **Windows**: refused by name. A second desktop (`CreateDesktop`) can run apps, but input (`SendInput`) reaches only
 *   the desktop on screen, so the agent could look and not act; the Windows agent workspace has no public API for this.
 */
import { spawn as nodeSpawn, spawnSync, type ChildProcess } from 'node:child_process'
import { existsSync } from 'node:fs'

export const AGENT_DISPLAY_ENV_KEYS = ['DISPLAY', 'WAYLAND_DISPLAY', 'XDG_SESSION_TYPE', 'GDK_BACKEND', 'QT_QPA_PLATFORM', 'SDL_VIDEODRIVER'] as const

export type Spawn = (command: string, args: string[], options: { env: NodeJS.ProcessEnv; stdio: 'ignore'; detached?: boolean }) => Pick<ChildProcess, 'pid' | 'kill' | 'on' | 'exitCode'>

export class AgentDisplayError extends Error {
  constructor(readonly code: string, message: string, readonly remediation?: string) { super(message) }
}

/** Why there is no agent display on this platform, or undefined where there can be one. */
export function agentDisplayUnsupported(platform: NodeJS.Platform): { code: string; message: string } | undefined {
  if (platform === 'linux') return undefined
  if (platform === 'darwin') {
    return { code: 'agent_display_unsupported', message: 'macOS has no public API for a display the person cannot see (a virtual display is private API, and this server uses public APIs only). Use background mode (set_mode {mode: "background"}): accessibility actions and input to the app\'s process, without taking the screen.' }
  }
  if (platform === 'win32') {
    return { code: 'agent_display_unsupported', message: 'Windows can run apps on a second desktop, but input reaches only the desktop on screen, so the agent could look and not act. Use background mode (set_mode {mode: "background"}): UI Automation actions without taking the screen.' }
  }
  return { code: 'agent_display_unsupported', message: `No agent display on ${platform}.` }
}

const WINDOW_MANAGERS = ['openbox', 'xfwm4', 'fluxbox', 'matchbox-window-manager', 'icewm']

export class AgentDisplay {
  readonly #spawn: Spawn
  readonly #which: (command: string) => boolean
  readonly #socketExists: (display: number) => boolean
  readonly #setNativeInput: (on: boolean) => void
  readonly #env: NodeJS.ProcessEnv
  readonly #sleep: (ms: number) => Promise<void>
  #server: Pick<ChildProcess, 'pid' | 'kill' | 'on' | 'exitCode'> | undefined
  #manager: Pick<ChildProcess, 'pid' | 'kill' | 'on' | 'exitCode'> | undefined
  #display: number | undefined
  #saved: Partial<Record<(typeof AGENT_DISPLAY_ENV_KEYS)[number], string | undefined>> | undefined
  #size: { width: number; height: number } | undefined
  #managerName: string | undefined

  constructor(options: {
    spawn?: Spawn
    which?: (command: string) => boolean
    socketExists?: (display: number) => boolean
    setNativeInput?: (on: boolean) => void
    env?: NodeJS.ProcessEnv
    sleep?: (ms: number) => Promise<void>
  } = {}) {
    this.#spawn = options.spawn ?? ((command, args, spawnOptions) => nodeSpawn(command, args, spawnOptions))
    this.#which = options.which ?? (command => spawnSync('sh', ['-c', `command -v ${command}`], { stdio: 'ignore' }).status === 0)
    this.#socketExists = options.socketExists ?? (display => existsSync(`/tmp/.X11-unix/X${display}`))
    this.#setNativeInput = options.setNativeInput ?? (() => {})
    this.#env = options.env ?? process.env
    this.#sleep = options.sleep ?? (ms => new Promise(resolve => setTimeout(resolve, ms)))
  }

  get active(): boolean { return this.#display !== undefined }

  status(): Record<string, unknown> {
    return this.#display === undefined ? { active: false }
      : { active: true, display: `:${this.#display}`, ...(this.#size ? { size: this.#size } : {}), window_manager: this.#managerName ?? null }
  }

  async start(size: { width: number; height: number } = { width: 1920, height: 1080 }): Promise<Record<string, unknown>> {
    if (this.#display !== undefined) return this.status()
    if (!this.#which('Xvfb')) {
      throw new AgentDisplayError('agent_display_unavailable', 'Xvfb is not installed.', 'Install it (Debian and Ubuntu: sudo apt install xvfb; Fedora: sudo dnf install xorg-x11-server-Xvfb), with a window manager such as openbox for window listing.')
    }
    let display = 99
    while (display < 200 && this.#socketExists(display)) display++
    if (display >= 200) throw new AgentDisplayError('agent_display_unavailable', 'No free X display number from :99 to :199.')
    const width = Math.min(7680, Math.max(640, Math.round(size.width)))
    const height = Math.min(4320, Math.max(480, Math.round(size.height)))
    const server = this.#spawn('Xvfb', [`:${display}`, '-screen', '0', `${width}x${height}x24`, '-nolisten', 'tcp', '-noreset'], { env: { ...this.#env }, stdio: 'ignore' })
    let exited = false
    server.on('exit', () => { exited = true })
    for (let waited = 0; waited < 5000 && !this.#socketExists(display); waited += 100) {
      if (exited) break
      await this.#sleep(100)
    }
    if (exited || !this.#socketExists(display)) {
      try { server.kill('SIGTERM') } catch { /* gone */ }
      throw new AgentDisplayError('agent_display_unavailable', `Xvfb did not start on :${display}.`)
    }
    this.#server = server
    this.#display = display
    this.#size = { width, height }
    // The person's environment, kept to put back.
    this.#saved = Object.fromEntries(AGENT_DISPLAY_ENV_KEYS.map(key => [key, this.#env[key]]))
    this.#env.DISPLAY = `:${display}`
    delete this.#env.WAYLAND_DISPLAY
    this.#env.XDG_SESSION_TYPE = 'x11'
    this.#env.GDK_BACKEND = 'x11'
    this.#env.QT_QPA_PLATFORM = 'xcb'
    this.#env.SDL_VIDEODRIVER = 'x11'
    const manager = WINDOW_MANAGERS.find(name => this.#which(name))
    if (manager) {
      this.#manager = this.#spawn(manager, [], { env: { ...this.#env }, stdio: 'ignore' })
      this.#managerName = manager
      await this.#sleep(300)
    }
    this.#setNativeInput(true)
    return { ...this.status(), ...(manager ? {} : { warning: 'No window manager found (openbox, xfwm4, fluxbox): list_windows needs one on the agent display.' }) }
  }

  /** Stop the display and give the process the person's environment back. */
  stop(): Record<string, unknown> {
    if (this.#display === undefined) return { active: false }
    const was = `:${this.#display}`
    this.#setNativeInput(false)
    for (const [key, value] of Object.entries(this.#saved ?? {})) {
      if (value === undefined) delete this.#env[key]
      else this.#env[key] = value
    }
    try { this.#manager?.kill('SIGTERM') } catch { /* gone */ }
    try { this.#server?.kill('SIGTERM') } catch { /* gone */ }
    this.#server = undefined
    this.#manager = undefined
    this.#display = undefined
    this.#saved = undefined
    this.#managerName = undefined
    return { active: false, stopped: was }
  }
}
