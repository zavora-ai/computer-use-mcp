/**
 * 8.0 (roadmap P): verified task trees for long runs. "Explore once, then script it": a tree is a named list of nodes,
 * each a batch of run_steps steps with their checks (`expect`). The first run that meets every check marks each node
 * verified and keeps a hash of its steps; a replay runs with no model turn and stops at the first node whose check
 * fails (`tree_mismatch`, with what was seen). Editing a node's steps changes its hash, so it must be verified again.
 * A run keeps a checkpoint on disk (owner-only), so it can resume after a restart from the node it stopped at. A node
 * can ask the person first (`approve`), and `for_each` runs a node once per value, `{{name}}` in its strings replaced.
 */
import { createHash } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

export interface TreeStep { tool: string; args?: Record<string, unknown>; expect?: Record<string, unknown> }
export interface TreeNode {
  id: string
  title?: string
  steps: TreeStep[]
  /** Ask the person on the status card before this node runs. */
  approve?: boolean
  /** Run the node once per value; `{{as}}` in its step strings becomes the value. */
  for_each?: { as: string; values: Array<string | number> }
  /** Set by a run that met every check: the hash of the node's steps when it was verified. */
  verified?: string
}
export interface TaskTree { name: string; target_app?: string; target_title?: string; frame?: [number, number, number, number]; nodes: TreeNode[] }
export interface TreeCheckpoint { name: string; run: string; started: string; next: number; done: string[]; skipped: string[]; failed?: { node: string; step?: number; error: string }; finished?: boolean }

const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/
export const TREE_LIMITS = { nodes: 200, steps: 30, values: 100 } as const

/** Check a tree's shape; the reason it is not usable, or undefined. */
export function treeProblem(tree: unknown): string | undefined {
  if (!tree || typeof tree !== 'object') return 'tree must be an object {name, nodes}'
  const t = tree as Partial<TaskTree>
  if (typeof t.name !== 'string' || !NAME.test(t.name)) return 'name: letters, digits, dot, dash or underscore (up to 64)'
  if (!Array.isArray(t.nodes) || t.nodes.length === 0) return 'nodes: at least one'
  if (t.nodes.length > TREE_LIMITS.nodes) return `nodes: at most ${TREE_LIMITS.nodes}`
  const ids = new Set<string>()
  for (const [index, node] of t.nodes.entries()) {
    if (!node || typeof node.id !== 'string' || !node.id) return `nodes[${index}].id is required`
    if (ids.has(node.id)) return `nodes[${index}].id "${node.id}" is used twice`
    ids.add(node.id)
    if (!Array.isArray(node.steps) || node.steps.length === 0 || node.steps.length > TREE_LIMITS.steps) return `nodes[${index}].steps: 1 to ${TREE_LIMITS.steps}`
    if (node.steps.some(step => !step || typeof step.tool !== 'string')) return `nodes[${index}].steps: each needs a tool`
    if (node.for_each && (typeof node.for_each.as !== 'string' || !Array.isArray(node.for_each.values) || node.for_each.values.length > TREE_LIMITS.values)) {
      return `nodes[${index}].for_each: {as, values} with at most ${TREE_LIMITS.values} values`
    }
  }
  return undefined
}

const canonical = (value: unknown): string => {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonical((value as Record<string, unknown>)[key])}`).join(',')}}`
  }
  return JSON.stringify(value)
}

/** The hash a verified node keeps: its steps and for_each, nothing else (a title can change freely). */
export function nodeHash(node: Pick<TreeNode, 'steps' | 'for_each'>): string {
  return createHash('sha256').update(canonical({ steps: node.steps, for_each: node.for_each ?? null })).digest('hex').slice(0, 16)
}

/** Whether a node is verified as it stands (its steps unchanged since). */
export const isVerified = (node: TreeNode) => node.verified !== undefined && node.verified === nodeHash(node)

/** Replace `{{as}}` in every string of the steps with the value. */
export function substitute(steps: TreeStep[], as: string, value: string | number): TreeStep[] {
  const pattern = new RegExp(`\\{\\{\\s*${as.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*\\}\\}`, 'g')
  const walk = (input: unknown): unknown => {
    if (typeof input === 'string') return input.replace(pattern, String(value))
    if (Array.isArray(input)) return input.map(walk)
    if (input && typeof input === 'object') return Object.fromEntries(Object.entries(input).map(([key, inner]) => [key, walk(inner)]))
    return input
  }
  return walk(steps) as TreeStep[]
}

/** Trees and checkpoints, kept under ~/.computer-use-mcp/trees (owner-only), or the folder given. */
export class TreeStore {
  readonly dir: string
  constructor(dir = process.env.COMPUTER_USE_TREE_DIR ?? join(homedir(), '.computer-use-mcp', 'trees')) { this.dir = dir }
  #ensure(): void {
    if (!existsSync(this.dir)) mkdirSync(this.dir, { recursive: true, mode: 0o700 })
  }
  #write(file: string, value: unknown): void {
    this.#ensure()
    const path = join(this.dir, file)
    const temp = `${path}.${process.pid}.tmp`
    writeFileSync(temp, JSON.stringify(value, null, 2), { mode: 0o600 })
    renameSync(temp, path)
    try { chmodSync(path, 0o600) } catch { /* best effort */ }
  }
  #read<T>(file: string): T | undefined {
    try { return JSON.parse(readFileSync(join(this.dir, file), 'utf8')) as T } catch { return undefined }
  }
  save(tree: TaskTree): void { this.#write(`${tree.name}.tree.json`, tree) }
  load(name: string): TaskTree | undefined { return NAME.test(name) ? this.#read<TaskTree>(`${name}.tree.json`) : undefined }
  list(): string[] {
    try { return readdirSync(this.dir).filter(file => file.endsWith('.tree.json')).map(file => file.slice(0, -'.tree.json'.length)).sort() } catch { return [] }
  }
  checkpoint(name: string): TreeCheckpoint | undefined { return NAME.test(name) ? this.#read<TreeCheckpoint>(`${name}.state.json`) : undefined }
  saveCheckpoint(state: TreeCheckpoint): void { this.#write(`${state.name}.state.json`, state) }
}
