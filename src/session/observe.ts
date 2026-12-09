/**
 * 8.0 (roadmap A1, A2): observe a window the cheapest way that works, and name what can be acted on.
 *
 * `observe` reads the accessibility tree first and returns only the controls (buttons, fields, menu items, links,
 * tabs...), each with a ref (`e12`); an app that draws its own UI has almost no tree, so then it reads the window's
 * text by OCR (refs `t4`); only when neither works does it fall back to an image. `since` returns what changed since
 * an earlier observation of the same window. A ref is used instead of coordinates by click, type, set_value,
 * mouse_move, scroll and drag_and_drop; the element is found again at use, and a ref that no longer matches anything
 * is refused as `stale_ref`, never clicked where the element used to be.
 */
import type { AXBounds, AXElement } from '../native.js'

/** Control roles on macOS (AX), Windows (UI Automation control types) and Linux (AT-SPI role names). */
const CONTROL_ROLES = new Set([
  'AXButton', 'AXTextField', 'AXTextArea', 'AXSecureTextField', 'AXSearchField', 'AXCheckBox', 'AXRadioButton',
  'AXPopUpButton', 'AXComboBox', 'AXMenuItem', 'AXMenuButton', 'AXMenuBarItem', 'AXLink', 'AXTab', 'AXSlider',
  'AXIncrementor', 'AXDisclosureTriangle', 'AXSegmentedControl', 'AXColorWell', 'AXDateField', 'AXCell', 'AXRow',
  'Button', 'Edit', 'CheckBox', 'RadioButton', 'ComboBox', 'MenuItem', 'Hyperlink', 'TabItem', 'Slider', 'Spinner',
  'ListItem', 'TreeItem', 'SplitButton', 'Document', 'DataItem',
  'push button', 'toggle button', 'text', 'password text', 'entry', 'check box', 'radio button', 'combo box', 'menu item',
  'link', 'page tab', 'slider', 'spin button', 'list item', 'table cell', 'tree item',
])

export interface ObservedItem {
  ref: string
  kind: 'element' | 'text'
  role: string
  label: string | null
  value?: string | null
  /** Screen points. */
  bounds: AXBounds
}

/** The controls of a tree, depth first, at most `limit`; a protected field's value is never kept. */
export function controlsOf(tree: AXElement | null | undefined, limit = 300): Array<Omit<ObservedItem, 'ref' | 'kind'>> {
  const out: Array<Omit<ObservedItem, 'ref' | 'kind'>> = []
  const walk = (node: AXElement | undefined) => {
    if (!node || out.length >= limit) return
    const sized = node.bounds && node.bounds.width > 0 && node.bounds.height > 0
    if (sized && CONTROL_ROLES.has(node.role) && (node.label || node.value || node.role !== 'AXCell')) {
      out.push({ role: node.role, label: node.label ?? null, ...(node.sensitive ? { value: null } : node.value ? { value: String(node.value).slice(0, 200) } : {}), bounds: node.bounds })
    }
    for (const child of node.children ?? []) walk(child)
  }
  walk(tree ?? undefined)
  return out
}

const key = (item: Pick<ObservedItem, 'kind' | 'role' | 'label'>) => `${item.kind}|${item.role}|${item.label ?? ''}`
const centre = (bounds: AXBounds) => ({ x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 })

/** What changed between two observations: by role and label, then position. */
export function changesBetween(before: readonly ObservedItem[], after: readonly ObservedItem[]): {
  added: ObservedItem[]; removed: string[]; changed: ObservedItem[]
} {
  const remaining = [...before]
  const added: ObservedItem[] = []
  const changed: ObservedItem[] = []
  for (const item of after) {
    const index = remaining.findIndex(old => key(old) === key(item))
    if (index < 0) { added.push(item); continue }
    const [old] = remaining.splice(index, 1)
    const a = centre(old.bounds), b = centre(item.bounds)
    if (Math.hypot(a.x - b.x, a.y - b.y) > 4 || (old.value ?? null) !== (item.value ?? null)) changed.push(item)
  }
  return { added, removed: remaining.map(item => item.ref), changed }
}

/**
 * The part of an element inside its window, or undefined when none of it is. 8.0: seen live, TextEdit's text area in a
 * 400-line document reaches thousands of points above the window, so its centre is off screen; a click on its ref has
 * to go to the part the person can see.
 */
export function visiblePart(bounds: AXBounds, window: AXBounds): AXBounds | undefined {
  const x = Math.max(bounds.x, window.x), y = Math.max(bounds.y, window.y)
  const right = Math.min(bounds.x + bounds.width, window.x + window.width), bottom = Math.min(bounds.y + bounds.height, window.y + window.height)
  return right - x >= 1 && bottom - y >= 1 ? { x, y, width: right - x, height: bottom - y } : undefined
}

/** A rough token count of what a reply carries (about four characters a token). */
export const tokenEstimate = (text: string) => Math.ceil(text.length / 4)

export interface RefEntry extends ObservedItem { windowId: number; observation: string; windowBounds: AXBounds }

/** The refs of this session's observations, and the last observation of each window (for `since`). */
export class RefStore {
  readonly #refs = new Map<string, RefEntry>()
  readonly #last = new Map<number, { id: string; items: ObservedItem[] }>()
  #observation = 0
  #element = 0
  #text = 0

  /** Record an observation; items keep the ref an equal item had in the window's last observation. */
  record(windowId: number, windowBounds: AXBounds, items: Array<Omit<ObservedItem, 'ref'>>): { id: string; items: ObservedItem[]; previous?: { id: string; items: ObservedItem[] } } {
    const previous = this.#last.get(windowId)
    const unused = [...(previous?.items ?? [])]
    const id = `o${++this.#observation}`
    const named: ObservedItem[] = items.map(item => {
      const index = unused.findIndex(old => key(old) === key(item))
      const ref = index >= 0 ? unused.splice(index, 1)[0].ref : item.kind === 'text' ? `t${++this.#text}` : `e${++this.#element}`
      return { ref, ...item }
    })
    for (const item of named) this.#refs.set(item.ref, { ...item, windowId, observation: id, windowBounds })
    // a ref of the window's last observation that is gone now no longer resolves
    for (const old of unused) this.#refs.delete(old.ref)
    this.#last.set(windowId, { id, items: named })
    if (this.#refs.size > 5000) for (const ref of [...this.#refs.keys()].slice(0, this.#refs.size - 5000)) this.#refs.delete(ref)
    return { id, items: named, ...(previous ? { previous } : {}) }
  }

  get(ref: string): RefEntry | undefined { return this.#refs.get(ref) }
  last(windowId: number): { id: string; items: ObservedItem[] } | undefined { return this.#last.get(windowId) }
}

/** Of the elements found again, the one nearest where the ref was seen; none within `reach` points is stale. */
export function nearestAgain(entry: Pick<RefEntry, 'bounds'>, found: readonly AXElement[], reach = 160): AXElement | undefined {
  const at = centre(entry.bounds)
  let best: AXElement | undefined
  let distance = Infinity
  for (const element of found) {
    if (!element.bounds || element.bounds.width <= 0) continue
    const c = centre(element.bounds)
    const d = Math.hypot(c.x - at.x, c.y - at.y)
    if (d < distance) { distance = d; best = element }
  }
  return distance <= reach ? best : undefined
}
