/**
 * 8.0 (roadmap H2, H3): hand the desktop to another agent on this machine, and take it back.
 *
 * Two MCP clients can drive one desktop (each through its own server process): a coding agent and a desktop agent, or
 * two sessions of one host. Each mutating call takes the cross-process session lock, so their calls never interleave,
 * but nothing said whose turn it was. A hand-off record beside the lock does (`<lock>.handoff.json`, owner-only):
 *
 * - `hand_off {to: "agent", agent?, message}` offers the desktop: from then on this session's actions are refused as
 *   `desktop_handed_off` (and so are everyone else's until one claims it), and the message says what to do next.
 * - `hand_off {action: "claim"}` takes an offered desktop (one offered to this session's name, or to any agent) and
 *   returns the message. A desktop another live session owns cannot be claimed; one whose owner has exited can.
 * - `hand_off {action: "release"}` ends the arrangement: with no record, every session acts as before.
 *
 * Only local MCP clients take part (the decision for 8.0): a call that arrives with a verified HTTP principal is
 * refused. control_status reports the record and the lock's current holder.
 */
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'

export interface HandOffParty { pid: number; session: string; client?: string }
export interface HandOffRecord {
  version: 1
  owner: HandOffParty | null
  offered: { by: HandOffParty; to: string; message: string; at: string } | null
  updated: string
}

const pidAlive = (pid: number): boolean => {
  try { process.kill(pid, 0); return true } catch (error) { return (error as { code?: string }).code === 'EPERM' }
}

const sameParty = (a: HandOffParty | null | undefined, b: HandOffParty) => Boolean(a && a.pid === b.pid && a.session === b.session)

export class AgentHandOff {
  readonly path: string
  readonly #self: () => HandOffParty
  readonly #alive: (pid: number) => boolean
  readonly #now: () => number

  constructor(options: { path: string; self: () => HandOffParty; alive?: (pid: number) => boolean; now?: () => number }) {
    this.path = options.path
    this.#self = options.self
    this.#alive = options.alive ?? pidAlive
    this.#now = options.now ?? Date.now
  }

  /** The record, with an owner that has exited cleared (its desktop can be claimed). */
  read(): HandOffRecord | undefined {
    let record: HandOffRecord
    try { record = JSON.parse(readFileSync(this.path, 'utf8')) as HandOffRecord } catch { return undefined }
    if (!record || record.version !== 1) return undefined
    if (record.owner && !this.#alive(record.owner.pid)) record.owner = null
    if (!record.owner && !record.offered) return undefined
    return record
  }

  #write(record: Omit<HandOffRecord, 'version' | 'updated'>): void {
    const full: HandOffRecord = { version: 1, ...record, updated: new Date(this.#now()).toISOString() }
    try { if (!existsSync(dirname(this.path))) mkdirSync(dirname(this.path), { recursive: true, mode: 0o700 }) } catch { /* reported by the write */ }
    const temporary = `${this.path}.${process.pid}.tmp`
    writeFileSync(temporary, JSON.stringify(full), { mode: 0o600 })
    renameSync(temporary, this.path)
    try { chmodSync(this.path, 0o600) } catch { /* best effort */ }
  }

  /** Why this session may not act now, or undefined. */
  refusal(tool: string): Record<string, unknown> | undefined {
    const record = this.read()
    if (!record) return undefined
    const self = this.#self()
    if (sameParty(record.owner, self)) return undefined
    if (record.owner) {
      return { error: 'desktop_handed_off', tool, owner: describe(record.owner),
        message: `Another agent (${describe(record.owner)}) has the desktop. Wait until it hands it back (control_status shows the hand-off), or ask the person.` }
    }
    const offered = record.offered!
    const mine = sameParty(offered.by, self)
    return { error: 'desktop_handed_off', tool, offered_to: offered.to, message: mine
      ? `This session handed the desktop to ${offered.to === 'any' ? 'another agent' : offered.to}. hand_off {action: "claim"} takes it back.`
      : `The desktop was handed to ${offered.to === 'any' ? 'another agent' : offered.to}: hand_off {action: "claim"} to take it and read what to do.` }
  }

  /** Offer the desktop to another agent (`to`: a session or client name, or "any"). */
  offer(to: string, message: string): { ok: true; record: HandOffRecord } | { ok: false; error: string; message: string } {
    const record = this.read()
    const self = this.#self()
    if (record?.owner && !sameParty(record.owner, self)) {
      return { ok: false, error: 'desktop_handed_off', message: `Another agent (${describe(record.owner)}) has the desktop; only it can hand it on.` }
    }
    this.#write({ owner: null, offered: { by: self, to, message, at: new Date(this.#now()).toISOString() } })
    return { ok: true, record: this.read()! }
  }

  /** Take an offered desktop. `names` are this session's names (its session id and its MCP client's name). */
  claim(names: readonly string[]): { ok: true; from?: HandOffParty; message?: string; at?: string } | { ok: false; error: string; message: string } {
    const record = this.read()
    const self = this.#self()
    if (!record) {
      this.#write({ owner: self, offered: null })
      return { ok: true }
    }
    if (sameParty(record.owner, self)) return { ok: true }
    if (record.owner) return { ok: false, error: 'desktop_handed_off', message: `Another agent (${describe(record.owner)}) has the desktop; it must hand it on first.` }
    const offered = record.offered!
    const wanted = offered.to.toLowerCase()
    const own = sameParty(offered.by, self)
    if (!own && wanted !== 'any' && !names.some(name => name.toLowerCase() === wanted)) {
      return { ok: false, error: 'handoff_not_for_you', message: `The desktop was handed to ${offered.to}, not to this session (${names.join(', ') || 'unnamed'}).` }
    }
    this.#write({ owner: self, offered: null })
    return { ok: true, from: offered.by, message: offered.message, at: offered.at }
  }

  /** End the arrangement: this session owns it, offered it, or its owner is gone. */
  release(): { ok: true } | { ok: false; error: string; message: string } {
    const record = this.read()
    const self = this.#self()
    if (!record) return { ok: true }
    if (record.owner && !sameParty(record.owner, self)) {
      return { ok: false, error: 'desktop_handed_off', message: `Another agent (${describe(record.owner)}) has the desktop; only it can release it.` }
    }
    try { rmSync(this.path, { force: true }) } catch { /* gone */ }
    return { ok: true }
  }

  /** The session is closing: a desktop it owns is released (an offer it made stays for the agent it named). */
  close(): void {
    const record = this.read()
    if (record && sameParty(record.owner, this.#self())) { try { rmSync(this.path, { force: true }) } catch { /* gone */ } }
  }

  status(): Record<string, unknown> | null {
    const record = this.read()
    if (!record) return null
    const self = this.#self()
    return {
      ...(record.owner ? { owner: describe(record.owner), yours: sameParty(record.owner, self) } : {}),
      ...(record.offered ? { offered: { to: record.offered.to, by: describe(record.offered.by), at: record.offered.at, by_you: sameParty(record.offered.by, self) } } : {}),
    }
  }
}

function describe(party: HandOffParty): string {
  return `${party.client ?? party.session} (pid ${party.pid})`
}
