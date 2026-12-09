/**
 * 8.0: ask the person on the status card, so the work goes on without switching to the chat app. A question takes the
 * shape of adk-surface `genui` drawings (ADK-Rust 3; it replaced adk-ui): a title, label and value rows as in
 * `render_card`, fields as in `render_form` (text, longText, number, choice, checkbox) and buttons. As in genui, a card
 * may not ask for a secret (that is `hand_off`'s) or carry a button that reads like the card's own controls or a
 * decision. `finish` turns it into the end-of-work card: End session or Keep going.
 */

export type FieldType = 'text' | 'longText' | 'number' | 'choice' | 'checkbox'
export interface CardField { name: string; label: string; type: FieldType; options?: string[]; value?: string | number | boolean; required?: boolean }
export interface CardQuestion {
  id: string
  title: string
  detail?: string
  rows?: Array<{ label: string; value: string }>
  fields?: CardField[]
  actions: Array<{ id: string; label: string }>
  finish?: boolean
}
export interface CardAnswer { id: string; action: string; values?: Record<string, unknown> }

export const ASK_LIMITS = { title: 200, detail: 600, rows: 8, label: 40, value: 120, fields: 6, options: 8, actions: 4, actionLabel: 24 } as const
export const FIELD_TYPES: readonly FieldType[] = ['text', 'longText', 'number', 'choice', 'checkbox']
/** The end-of-work card's buttons; no other card may use these words. */
export const FINISH_ACTIONS = [{ id: 'end', label: 'End session' }, { id: 'continue', label: 'Keep going' }]

const SECRET = /\b(pass(word|code|phrase)|pin|otp|2fa|mfa|one[- ]time|verification code|security code|token|secret|api[ _-]?key|cvv|cvc|card number|pwd|passwort|kennwort|contrasena|senha|mot de passe)\b/i
/** Distinctive secret words, matched with spaces and punctuation removed ("pass-word", "p a s s w o r d"). */
const SECRET_COMPACT = /passw(o|or)?d|passwort|kennwort|contrasena|motdepasse|passcode|passphrase|onetimecode|verificationcode|securitycode|apikey|secretkey|accesstoken/

/**
 * 8.0: whether text asks for a secret. Accents are dropped and digits and symbols that stand in for letters are read
 * as those letters (passw0rd, p@ssword), so a spelling trick does not get a password field onto the trusted card.
 */
export function looksSecret(value: string): boolean {
  const folded = fold(value)
  return SECRET.test(value) || SECRET.test(folded) || SECRET_COMPACT.test(folded.replace(/[^a-z]+/g, ''))
}

/** Words that, in a question's own title or detail, ask for a secret ("pin" and "token" alone are too common there). */
const PROSE_SECRET = /\b(pass(word|code|phrase)|one[- ]time (pass)?code|verification code|security code|2fa|mfa|otp|api[ _-]?key|secret key|access token|cvv|cvc|card number|pwd|passwort|kennwort|contrasena|senha|mot de passe)\b/i

/** 8.0: whether a question's own words ask for a secret. */
export function proseAsksSecret(value: string): boolean {
  const folded = fold(value)
  return PROSE_SECRET.test(value) || PROSE_SECRET.test(folded) || SECRET_COMPACT.test(folded.replace(/[^a-z]+/g, ''))
}

function fold(value: string): string {
  return value.toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[0134578@$]/g, c => ({ 0: 'o', 1: 'l', 3: 'e', 4: 'a', 5: 's', 7: 't', 8: 'b', '@': 'a', $: 's' } as Record<string, string>)[c])
}

/** The card's own controls and decision words (genui rule 5): a drawn button must not start with or read like them. */
const RESERVED = /^(pause|resume|stop|close|take over|allow|always allow|deny|approve|approved|decline|end session|keep going|confirm it'?s you)(\s|$)/i

/** 8.0: whether a button label reads like the card's controls, after punctuation and symbols are removed ("Stop.", "Allow!"). */
export function looksLikeControl(label: string): boolean {
  const plain = label.normalize('NFKD').replace(/[^\p{L}\p{N}' ]+/gu, ' ').replace(/\s+/g, ' ').trim()
  return RESERVED.test(plain)
}

export type BuildResult = { ok: true; question: CardQuestion } | { ok: false; error: string; message: string; hint: string }

const text = (value: unknown, max: number): string | undefined =>
  typeof value === 'string' && value.trim() ? value.trim().slice(0, max) : undefined

/** Check and complete a question from the tool's arguments; `id` names it so a stale answer is never taken. */
export function buildQuestion(args: Record<string, unknown>, id: string): BuildResult {
  const refuse = (error: string, message: string, hint: string): BuildResult => ({ ok: false, error, message, hint })
  const title = text(args.question, ASK_LIMITS.title)
  if (!title) return refuse('invalid_arguments', 'question is required.', 'Pass the question as one sentence.')
  const detail = text(args.detail, ASK_LIMITS.detail)
  const rows = Array.isArray(args.rows) ? args.rows.slice(0, ASK_LIMITS.rows).flatMap(row => {
    const r = row as Record<string, unknown>
    const label = text(r?.label, ASK_LIMITS.label), value = text(r?.value, ASK_LIMITS.value)
    return label && value ? [{ label, value }] : []
  }) : []
  const fields: CardField[] = []
  for (const raw of Array.isArray(args.fields) ? args.fields.slice(0, ASK_LIMITS.fields) : []) {
    const f = raw as Record<string, unknown>
    const name = text(f?.name, 40), label = text(f?.label, ASK_LIMITS.label) ?? name
    const type = (FIELD_TYPES as readonly string[]).includes(String(f?.type)) ? f.type as FieldType : 'text'
    if (!name || !label) return refuse('invalid_arguments', 'Every field needs a name.', 'Give each field a name and a label.')
    if (looksSecret(name) || looksSecret(label)) {
      return refuse('asks_for_secret', `The card may not ask for "${label}".`, 'Passwords, codes and keys are the person\'s to type: use hand_off so they enter it themselves.')
    }
    const field: CardField = { name, label, type }
    if (type === 'choice') {
      const options = Array.isArray(f.options) ? f.options.map(o => text(o, ASK_LIMITS.value)).filter((o): o is string => Boolean(o)).slice(0, ASK_LIMITS.options) : []
      if (options.length < 2) return refuse('invalid_arguments', `The choice "${label}" needs at least two options.`, 'Give options, or use type text.')
      field.options = options
    }
    if (f.value !== undefined && ['string', 'number', 'boolean'].includes(typeof f.value)) field.value = f.value as string | number | boolean
    if (f.required === true) field.required = true
    fields.push(field)
  }
  const finish = args.finish === true
  let actions: Array<{ id: string; label: string }>
  if (finish) actions = FINISH_ACTIONS.map(a => ({ ...a }))
  else {
    const given = Array.isArray(args.actions) ? args.actions.map(a => text(a, ASK_LIMITS.actionLabel)).filter((a): a is string => Boolean(a)).slice(0, ASK_LIMITS.actions) : []
    const labels = given.length ? given : fields.length ? ['Send'] : ['Yes', 'No']
    const reserved = labels.find(looksLikeControl)
    if (reserved) return refuse('looks_like_control', `A button may not read "${reserved}".`, 'That word belongs to the card\'s own controls or a decision; name the answer itself ("Use the blue one", "Skip").')
    const used = new Set<string>()
    actions = labels.map((label, index) => {
      // 8.0: ids stay unique ("Yes!" and "Yes?" both read as yes), so the answer names the button pressed.
      const base = label.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '') || `action_${index + 1}`
      let id = base
      for (let n = 2; used.has(id); n++) id = `${base}_${n}`
      used.add(id)
      return { id, label }
    })
  }
  // 8.0: a question that asks for a secret in its own words is refused when there is a field to type it into, however
  // the field is named ("Enter your Apple ID password" with a field called "answer").
  if (fields.some(field => field.type === 'text' || field.type === 'longText' || field.type === 'number')
    && (proseAsksSecret(title) || (detail !== undefined && proseAsksSecret(detail)))) {
    return refuse('asks_for_secret', 'The card may not ask for a password, a code or a key.', 'Passwords, codes and keys are the person\'s to type: use hand_off so they enter it themselves.')
  }
  return { ok: true, question: { id, title, ...(detail ? { detail } : {}), ...(rows.length ? { rows } : {}), ...(fields.length ? { fields } : {}), actions, ...(finish ? { finish: true } : {}) } }
}

/** The person's answer, each field read as its type (the card sends text). */
export function normaliseAnswer(question: CardQuestion, answer: CardAnswer): { action: string; label: string; values: Record<string, string | number | boolean> } {
  const values: Record<string, string | number | boolean> = {}
  for (const field of question.fields ?? []) {
    const raw = answer.values?.[field.name]
    if (raw === undefined || raw === null) continue
    if (field.type === 'checkbox') values[field.name] = raw === true || raw === 'true' || raw === 1 || raw === '1'
    else if (field.type === 'number') { const n = Number(String(raw).replace(',', '.')); if (Number.isFinite(n)) values[field.name] = n }
    else if (field.type === 'choice') { const s = String(raw); if (field.options?.includes(s)) values[field.name] = s }
    else values[field.name] = String(raw).slice(0, 2000)
  }
  const action = question.actions.find(a => a.id === answer.action) ?? question.actions[0]
  return { action: action.id, label: action.label, values }
}

/**
 * 8.0: whether the card takes the keyboard for this question. A text, long text or number field is typed into, so the
 * macOS card makes itself key while it shows one (a checkbox or a choice is clicked and does not).
 */
export function takesKeyboard(question: CardQuestion): boolean {
  return (question.fields ?? []).some(field => field.type === 'text' || field.type === 'longText' || field.type === 'number')
}
