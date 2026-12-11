import type { HelperOcrLine } from './macos-helper.js'

/**
 * 8.0.1: join the words Vision returns one by one back into lines.
 *
 * The helper reads a window at 2x even on a 1x display, because Vision reads small UI text better that way. On macOS
 * 27.2, accurate recognition of such a capture comes back word by word ("line", "002", "of", ...): measured on a
 * TextEdit window, 349 items for 51 lines at every Vision revision, where macOS 26.2 gave one item per line and fast
 * recognition still does. Every OCR tool matches phrases against lines (`click_text "Save As…"`, `wait_for_text`,
 * `agent_pointer {text}`), so words on one row with no more than a word space between them are joined again; a wider
 * gap (a column, a separate control) keeps them apart.
 */
const JOIN_GAP = 0.8        // the widest gap joined, in line heights (a word space is about 0.3 to 0.6)
const OVERLAP_GAP = -0.3    // boxes may overlap a little
const SAME_ROW = 0.5        // vertical overlap, as a share of the shorter box

type Box = HelperOcrLine['box']

const overlapY = (a: Box, b: Box): number => Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y)
const union = (a: Box, b: Box): Box => {
  const x = Math.min(a.x, b.x)
  const y = Math.min(a.y, b.y)
  return { x, y, w: Math.max(a.x + a.w, b.x + b.w) - x, h: Math.max(a.y + a.h, b.y + b.h) - y }
}

/** Lines, with words that sit on one row a word space apart joined. Returns the input itself when nothing joins. */
export function joinWordsIntoLines(lines: readonly HelperOcrLine[]): HelperOcrLine[] {
  if (lines.length < 2) return lines as HelperOcrLine[]
  // Rows: each item joins the first row whose first box it overlaps vertically by half the shorter height.
  const rows: Array<{ anchor: Box; items: Array<{ line: HelperOcrLine; index: number }> }> = []
  const order = lines.map((line, index) => ({ line, index }))
    .sort((a, b) => (a.line.box.y + a.line.box.h / 2) - (b.line.box.y + b.line.box.h / 2))
  for (const item of order) {
    const box = item.line.box
    const row = rows.find(candidate => overlapY(candidate.anchor, box) >= SAME_ROW * Math.min(candidate.anchor.h, box.h))
    if (row) row.items.push(item)
    else rows.push({ anchor: box, items: [item] })
  }
  const joined: Array<{ line: HelperOcrLine; first: number }> = []
  let changed = false
  for (const row of rows) {
    const items = row.items.sort((a, b) => a.line.box.x - b.line.box.x)
    let current = { line: { ...items[0].line, box: { ...items[0].line.box } }, first: items[0].index }
    for (const item of items.slice(1)) {
      // The taller box: Vision gives a short word a short box ("the" 16 points high on a 23-point line, measured on
      // 27.2), and a word space goes with the font, not with the word.
      const height = Math.max(current.line.box.h, item.line.box.h)
      const gap = item.line.box.x - (current.line.box.x + current.line.box.w)
      if (gap <= JOIN_GAP * height && gap >= OVERLAP_GAP * height) {
        current.line = {
          ...current.line,
          text: `${current.line.text} ${item.line.text}`,
          confidence: Math.min(current.line.confidence, item.line.confidence),
          box: union(current.line.box, item.line.box),
        }
        current.first = Math.min(current.first, item.index)
        changed = true
      } else {
        joined.push(current)
        current = { line: { ...item.line, box: { ...item.line.box } }, first: item.index }
      }
    }
    joined.push(current)
  }
  if (!changed) return lines as HelperOcrLine[]
  // Keep Vision's reading order: each line where its first word was.
  return joined.sort((a, b) => a.first - b.first).map(entry => entry.line)
}
