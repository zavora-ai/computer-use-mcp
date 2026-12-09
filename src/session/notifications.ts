/**
 * 8.0 (docs/specs/v8/desktop-extras.md, X3): notifications on every system. `send` works everywhere (a toast on
 * Windows, `display notification` on macOS, the freedesktop notification service on Linux); `list`, `open`, `dismiss`
 * and `press` read and act on the banners and alerts on screen on macOS, through the NotificationCenter process's
 * accessibility tree. Windows lets only packaged apps read notifications (UserNotificationListener) and Linux keeps
 * them inside the desktop shell, so those refuse with the reason.
 *
 * A notification can carry a sign-in or verification code. Those belong to the person (as on a sign-in screen), so a
 * notification that talks about a code has its code-like tokens hidden, and says so.
 */
import type { NotificationEntry } from '../native.js'

const CODE_WORDS = /\b(code|codes|verification|verify|passcode|one[- ]?time|otp|2fa|two[- ]factor|security|login|sign[- ]?in|pin|token|password|Bestätigungscode|Sicherheitscode|código|verificación|vérification)\b/i
/** 4 to 10 characters with at least one digit (Bank: 482913, G-123456, AB12CD), or digits split in two (482 913). */
const CODE_TOKEN = /\b(?:[A-Z]-)?(?=[A-Z0-9]*\d)[A-Z0-9]{4,10}\b|\b\d{3}[- ]\d{3,4}\b/g

/** The fields with code-like tokens hidden when the notification talks about a code; `redacted` says whether any were. */
export function redactNotification<T extends Partial<Record<'title' | 'subtitle' | 'body' | 'description', string | null>>>(entry: T): T & { redacted?: true } {
  const fields = ['title', 'subtitle', 'body', 'description'] as const
  const all = fields.map(field => entry[field] ?? '').join('\n')
  if (!CODE_WORDS.test(all)) return entry
  let changed = false
  const out: Record<string, unknown> = { ...entry }
  for (const field of fields) {
    const value = entry[field]
    if (typeof value !== 'string') continue
    const hidden = value.replace(CODE_TOKEN, '••••')
    if (hidden !== value) { out[field] = hidden; changed = true }
  }
  return (changed ? { ...out, redacted: true } : entry) as T & { redacted?: true }
}

export interface ListedNotification extends Omit<NotificationEntry, 'id'> { id: string; redacted?: true }

/** Native entries into what the tool returns: every one has an id (`#n` by position when the system gave none). */
export function listNotifications(entries: NotificationEntry[]): ListedNotification[] {
  return entries.map((entry, index) => redactNotification({ ...entry, id: entry.id ?? `#${index}` }))
}

/** The id the agent passed, as the native call takes it: a system id, or a position. */
export function notificationTarget(id: string): { id: string; index: number | null } {
  const position = /^#(\d+)$/.exec(id)
  return position ? { id: '', index: Number(position[1]) } : { id, index: null }
}

/** macOS: `display notification` through JavaScript for Automation, the text passed as arguments (nothing to escape). */
export const MAC_SEND = String.raw`function run(argv) {
  const app = Application.currentApplication(); app.includeStandardAdditions = true
  app.displayNotification(argv[1] || '', { withTitle: argv[0] || '' })
  return 'sent'
}`

/** A GVariant string literal, for gdbus. */
export function gvariantText(value: string): string {
  return `'${value.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`
}

/** Linux: the freedesktop notification service through gdbus, when notify-send is not here. */
export function linuxNotifyArgs(title: string, message: string): string[] {
  return ['call', '--session', '--dest', 'org.freedesktop.Notifications', '--object-path', '/org/freedesktop/Notifications',
    '--method', 'org.freedesktop.Notifications.Notify', gvariantText('computer-use'), '0', gvariantText(''), gvariantText(title), gvariantText(message), '[]', '{}', '-1']
}
