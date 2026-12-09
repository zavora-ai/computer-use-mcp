/**
 * 8.0 (roadmap C): confirm before acting. Stopping at the irreversible step is what people most want from an agent
 * after control of their screen, and over-confirming is a complaint too, so confirmations are targeted and can be
 * remembered: the operator names the labels that need one (`COMPUTER_USE_CONFIRM_LABELS="Send,Buy,Pay,Delete"`, off
 * until set), and a click on a control with one of those labels waits for the person on the status card first:
 * Confirm, Cancel, or Always for this app for the rest of the session. `confirm_action` asks the same for anything
 * the agent judges irreversible.
 */
import type { CardQuestion } from './ask-card.js'

/** The labels that need a confirmation, from the environment (comma-separated, case-insensitive); empty when unset. */
export function confirmLabels(env: NodeJS.ProcessEnv = process.env): string[] {
  return (env.COMPUTER_USE_CONFIRM_LABELS ?? '').split(',').map(label => label.trim()).filter(Boolean).slice(0, 50)
}

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** The configured label a control's text matches as a whole word ("Send" matches "Send now", not "Sender"). */
export function matchingLabel(text: string | null | undefined, labels: readonly string[]): string | undefined {
  if (!text) return undefined
  return labels.find(label => new RegExp(`(^|[^\\p{L}\\p{N}])${escape(label)}($|[^\\p{L}\\p{N}])`, 'iu').test(text))
}

/** Tools whose arguments name the control they act on, and where. */
export function namedControl(tool: string, args: Record<string, unknown>): string | undefined {
  const text = (value: unknown) => (typeof value === 'string' && value.trim() ? value.trim() : undefined)
  if (tool === 'click_element' || tool === 'press_button') return text(args.label) ?? text(args.button_label) ?? text(args.title)
  if (tool === 'select_menu_item') return text(args.item)
  if (tool === 'click_text') return text(args.text)
  if (tool === 'click_menu' && Array.isArray(args.path)) return text(args.path[args.path.length - 1])
  return undefined
}

/** Coordinate clicks: the control is found by an accessibility hit test at the point. */
export const COORDINATE_CLICKS = new Set(['click', 'left_click', 'double_click', 'triple_click', 'right_click', 'middle_click'])

export type ConfirmOutcome = 'confirmed' | 'always' | 'declined' | 'timeout' | 'unavailable' | 'stopped' | 'cancelled' | 'busy'

/** The card's question for a confirmation: what will happen, where, and the three answers. */
/** `once` (8.0: emptying the trash, Wi-Fi off) leaves out "Always": the answer holds for this one action. */
export function confirmationQuestion(id: string, what: { action: string; app?: string; window?: string; control?: string; details?: string; rows?: Array<{ label: string; value: string }>; once?: boolean }): CardQuestion {
  const appName = what.app ? what.app.split('.').pop() ?? what.app : 'this app'
  const rows = [
    ...(what.app ? [{ label: 'App', value: what.app.slice(0, 120) }] : []),
    ...(what.window ? [{ label: 'Window', value: what.window.slice(0, 120) }] : []),
    ...(what.control ? [{ label: 'Control', value: what.control.slice(0, 120) }] : []),
    ...(what.rows ?? []).slice(0, 5).map(row => ({ label: row.label.slice(0, 40), value: row.value.slice(0, 120) })),
  ].slice(0, 8)
  return {
    id,
    title: `Confirm: ${what.action}`.slice(0, 200),
    ...(what.details ? { detail: what.details.slice(0, 600) } : { detail: 'The agent is about to do this. Nothing happens until you choose.' }),
    ...(rows.length ? { rows } : {}),
    actions: [
      { id: 'confirm', label: 'Confirm' },
      { id: 'cancel', label: 'Cancel' },
      ...(what.once ? [] : [{ id: 'always', label: `Always for ${appName}`.slice(0, 24) }]),
    ],
  }
}

/** Apps the person said "Always" for, this session. */
export class ConfirmMemory {
  readonly #always = new Set<string>()
  remember(app: string | undefined): void { if (app) this.#always.add(app) }
  allows(app: string | undefined): boolean { return Boolean(app && this.#always.has(app)) }
  list(): string[] { return [...this.#always] }
}
