/**
 * 8.0 (docs/specs/v8/desktop-extras.md, X1): the machine's state, for the status card and for the agent. The battery,
 * the startup disk, the network, the temperature and memory are read every 30 s while the server runs. The card shows
 * an icon for each that needs attention (a low battery, a nearly full disk, no network, a hot machine, low memory);
 * `control_status` and `doctor` report the readings, since the card is outside every capture and the agent cannot see
 * it; and the first action after a reading turns critical says so in its reply.
 */

import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'

export interface BatteryReading { percent: number | null; charging: boolean; on_battery: boolean; minutes_left: number | null }
export interface DiskReading { path: string; free_bytes: number; total_bytes: number; used_percent: number }

export interface MachineReading {
  /** ISO time of the reading. */
  at: string
  /** Null: no battery (a desktop), or none the system reports. */
  battery: BatteryReading | null
  disk: DiskReading | null
  network: { online: boolean }
  /** macOS: nominal, fair, serious or critical; null elsewhere. */
  thermal: string | null
  /** normal, warn or critical; null when unknown. */
  memory: 'normal' | 'warn' | 'critical' | null
}

export type AlertKind = 'battery' | 'disk' | 'network' | 'thermal' | 'memory'
/** `short` is what fits beside the card's icon ("14%", "6 GB"); `text` is the whole line, for a tooltip and the agent. */
/** `meter` (0 to 1): how full, for the card to draw (the battery's charge, the disk's use). */
export interface MachineAlert { kind: AlertKind; level: 'warn' | 'critical'; text: string; short: string; meter?: number }

export interface MachineDeps {
  platform?: NodeJS.Platform
  /** The native module's `machineStatus` (macOS and Windows). */
  native?: { machineStatus?: () => unknown }
  /** The disk to watch: the home folder's volume. */
  home?: string
  statfs?: (target: string) => { bavail: number | bigint; blocks: number | bigint; bsize: number | bigint }
  interfaces?: () => NodeJS.Dict<os.NetworkInterfaceInfo[]>
  /** Linux: read a file (sysfs, /proc); undefined when it cannot be read. */
  readText?: (file: string) => string | undefined
  listDir?: (dir: string) => string[]
  now?: () => number
}

const GB = 1024 ** 3

const readText = (file: string): string | undefined => { try { return fs.readFileSync(file, 'utf8') } catch { return undefined } }
const listDir = (dir: string): string[] => { try { return fs.readdirSync(dir) } catch { return [] } }

/** Whether any interface has an address beyond the machine itself (not loopback, not link-local). */
export function hasNetwork(interfaces: NodeJS.Dict<os.NetworkInterfaceInfo[]>): boolean {
  for (const list of Object.values(interfaces)) {
    for (const entry of list ?? []) {
      if (entry.internal) continue
      if (entry.family === 'IPv4' && !entry.address.startsWith('169.254.')) return true
      if (entry.family === 'IPv6' && !/^fe80:/i.test(entry.address)) return true
    }
  }
  return false
}

/** Linux: the first battery in /sys/class/power_supply (type Battery, present), with whether the mains are on. */
export function linuxBattery(read: (file: string) => string | undefined, list: (dir: string) => string[]): BatteryReading | null {
  const root = '/sys/class/power_supply'
  const supplies = list(root)
  let battery: BatteryReading | null = null
  let mains: boolean | undefined
  for (const name of supplies) {
    const type = read(path.posix.join(root, name, 'type'))?.trim()
    if (type === 'Mains') { const online = read(path.posix.join(root, name, 'online'))?.trim(); if (online !== undefined) mains = online === '1' || (mains ?? false) }
    if (type !== 'Battery' || battery) continue
    if (read(path.posix.join(root, name, 'present'))?.trim() === '0') continue
    const capacity = Number(read(path.posix.join(root, name, 'capacity'))?.trim())
    const status = read(path.posix.join(root, name, 'status'))?.trim() ?? ''
    // energy_now / power_now (µWh, µW) give the time left when discharging.
    const energy = Number(read(path.posix.join(root, name, 'energy_now'))?.trim())
    const power = Number(read(path.posix.join(root, name, 'power_now'))?.trim())
    const discharging = status === 'Discharging'
    battery = {
      percent: Number.isFinite(capacity) ? capacity : null,
      charging: status === 'Charging',
      on_battery: discharging,
      minutes_left: discharging && energy > 0 && power > 0 ? Math.round(energy / power * 60) : null,
    }
  }
  if (battery && mains !== undefined) battery.on_battery = !mains
  return battery
}

/** Linux: memory from /proc/meminfo (MemAvailable against MemTotal): under 5% critical, under 10% warn. */
export function linuxMemory(meminfo: string | undefined): MachineReading['memory'] {
  if (!meminfo) return null
  const field = (name: string) => Number(new RegExp(`^${name}:\\s*(\\d+)`, 'm').exec(meminfo)?.[1])
  const total = field('MemTotal')
  const available = field('MemAvailable')
  if (!(total > 0) || !Number.isFinite(available)) return null
  const share = available / total
  return share < 0.05 ? 'critical' : share < 0.10 ? 'warn' : 'normal'
}

function nativeReading(value: unknown): { battery: BatteryReading | null; thermal: string | null; memory: MachineReading['memory'] } | undefined {
  if (!value || typeof value !== 'object') return undefined
  const raw = value as Record<string, unknown>
  const battery = raw.battery && typeof raw.battery === 'object' ? raw.battery as Record<string, unknown> : null
  const memory = raw.memory === 'normal' || raw.memory === 'warn' || raw.memory === 'critical' ? raw.memory : null
  return {
    battery: battery ? {
      percent: typeof battery.percent === 'number' ? Math.round(battery.percent) : null,
      charging: battery.charging === true,
      on_battery: battery.on_battery === true,
      minutes_left: typeof battery.minutes_left === 'number' ? Math.round(battery.minutes_left) : null,
    } : null,
    thermal: typeof raw.thermal === 'string' ? raw.thermal : null,
    memory,
  }
}

export function readMachine(deps: MachineDeps = {}): MachineReading {
  const platform = deps.platform ?? process.platform
  const now = deps.now ?? Date.now
  const read = deps.readText ?? readText
  let disk: DiskReading | null = null
  const home = deps.home ?? os.homedir()
  try {
    const stats = (deps.statfs ?? fs.statfsSync)(home)
    const size = Number(stats.bsize)
    const free = Number(stats.bavail) * size
    const total = Number(stats.blocks) * size
    if (total > 0) disk = { path: home, free_bytes: free, total_bytes: total, used_percent: Math.round((1 - free / total) * 100) }
  } catch { disk = null }
  let native: ReturnType<typeof nativeReading>
  try { native = nativeReading(deps.native?.machineStatus?.()) } catch { native = undefined }
  const battery = platform === 'linux' ? linuxBattery(read, deps.listDir ?? listDir) : native?.battery ?? null
  const memory = platform === 'linux' ? linuxMemory(read('/proc/meminfo')) : native?.memory ?? null
  let online = true
  try { online = hasNetwork((deps.interfaces ?? os.networkInterfaces)()) } catch { online = true }
  return { at: new Date(now()).toISOString(), battery, disk, network: { online }, thermal: native?.thermal ?? null, memory }
}

const minutes = (value: number) => value >= 90 ? `about ${Math.round(value / 60)} h` : `about ${value} min`

/** What needs attention, most urgent first. `wifiBackOnAt` (epoch ms): a Wi-Fi off the agent made, and when it ends. */
export function machineAlerts(reading: MachineReading, extra: { wifiBackOnAt?: number; now?: number } = {}): MachineAlert[] {
  const alerts: MachineAlert[] = []
  const now = extra.now ?? Date.now()
  const battery = reading.battery
  if (battery && battery.on_battery && !battery.charging && battery.percent !== null && battery.percent <= 20) {
    alerts.push({
      kind: 'battery', level: battery.percent <= 10 ? 'critical' : 'warn', short: `Battery ${battery.percent}%`, meter: battery.percent / 100,
      text: `Battery ${battery.percent}%${battery.minutes_left ? ` · ${minutes(battery.minutes_left)} left` : ''}`,
    })
  }
  const disk = reading.disk
  if (disk) {
    const freeGb = disk.free_bytes / GB
    const level = freeGb < 5 || disk.used_percent >= 97 ? 'critical' : freeGb < 10 || disk.used_percent >= 90 ? 'warn' : undefined
    const free = `${freeGb < 10 ? freeGb.toFixed(1) : Math.round(freeGb)} GB`
    // The card shows how full it is (a meter and the share); the free space is in the text (its tooltip).
    if (level) alerts.push({ kind: 'disk', level, short: `Disk ${disk.used_percent}% full`, meter: disk.used_percent / 100, text: `Disk ${disk.used_percent}% full · ${free} free` })
  }
  if (extra.wifiBackOnAt && extra.wifiBackOnAt > now) {
    const seconds = Math.ceil((extra.wifiBackOnAt - now) / 1000)
    alerts.push({ kind: 'network', level: 'warn', short: `Wi-Fi back in ${seconds} s`, text: `Wi-Fi off · back on in ${seconds} s` })
  } else if (!reading.network.online) {
    alerts.push({ kind: 'network', level: 'warn', short: 'Offline', text: 'Offline' })
  }
  if (reading.thermal === 'serious' || reading.thermal === 'critical') {
    alerts.push({ kind: 'thermal', level: reading.thermal === 'critical' ? 'critical' : 'warn', short: reading.thermal === 'critical' ? 'Very hot' : 'Running hot', text: reading.thermal === 'critical' ? 'Very hot · much slower' : 'Running hot · slower' })
  }
  if (reading.memory === 'warn' || reading.memory === 'critical') {
    alerts.push({ kind: 'memory', level: reading.memory, short: reading.memory === 'critical' ? 'Memory very low' : 'Memory low', text: reading.memory === 'critical' ? 'Memory very low' : 'Memory low' })
  }
  return alerts.sort((a, b) => (a.level === b.level ? 0 : a.level === 'critical' ? -1 : 1))
}

/** What the agent should do about a critical alert, for the hint on the first action after it. */
export function alertAdvice(alert: MachineAlert): string {
  switch (alert.kind) {
    case 'battery': return `${alert.text}: save the work in progress and tell the person; the machine may sleep or shut down soon.`
    case 'disk': return `${alert.text}: saving files and recordings may fail; tell the person before writing anything large.`
    case 'thermal': return `${alert.text}: the machine is slowing itself down; expect slow responses and avoid heavy work.`
    case 'memory': return `${alert.text}: apps may slow down or be closed by the system; save work and avoid opening more.`
    case 'network': return `${alert.text}: anything online will fail until it is back.`
  }
}

/** The free space `record_screen` needs before it starts (2 GB). */
export const RECORDING_MIN_FREE_BYTES = 2 * GB
