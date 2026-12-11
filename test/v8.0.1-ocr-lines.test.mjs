// 8.0.1: macOS 27.2 returns an upscaled capture's text word by word; the server joins the words back into lines.
import assert from 'node:assert/strict'
import test from 'node:test'

const { joinWordsIntoLines } = await import('../dist/session/ocr-lines.js')
const { findText } = await import('../dist/session/agent-desktop-handlers.js')

const word = (text, x, y, w, h = 20, confidence = 1) => ({ text, confidence, box: { x, y, w, h } })

// One TextEdit row as macOS 27.2 read it from a 2x capture (image pixels; word spaces about half a line height).
const row = y => [
  word('line', 18, y, 56), word('002', 84, y + 1, 42, 22), word('of', 134, y, 30),
  word('the', 176, y, 44), word('v8', 232, y, 30), word('live', 274, y, 56), word('check', 342, y, 70, 20, 0.5),
]

test('words on one row a word space apart become one line, with the union box and the lowest confidence', () => {
  const lines = joinWordsIntoLines(row(94))
  assert.equal(lines.length, 1)
  assert.equal(lines[0].text, 'line 002 of the v8 live check')
  assert.deepEqual(lines[0].box, { x: 18, y: 94, w: 394, h: 23 })
  assert.equal(lines[0].confidence, 0.5)
})

test('rows stay apart, and keep the reading order', () => {
  const words = [...row(94), ...row(120)]
  // Vision does not promise an order; shuffle within the rows.
  const shuffled = [words[3], words[0], words[9], words[1], words[2], words[7], words[4], words[5], words[6], words[8], words[10], words[11], words[12], words[13]]
  const lines = joinWordsIntoLines(shuffled)
  assert.deepEqual(lines.map(line => line.text), ['line 002 of the v8 live check', 'line 002 of the v8 live check'])
  assert.deepEqual(lines.map(line => line.box.y), [94, 120])
})

test('a gap wider than a word space keeps columns and separate controls apart', () => {
  const lines = joinWordsIntoLines([word('Name', 10, 50, 60), word('Size', 300, 50, 50), word('OK', 400, 90, 30), word('Cancel', 470, 90, 70)])
  assert.deepEqual(lines.map(line => line.text), ['Name', 'Size', 'OK', 'Cancel'])
})

test('a short word after a word space joins: the gap is measured against the taller box', () => {
  // Row 020 of a TextEdit window as macOS 27.2 read it: "the" is 16.3 points high on a 23-point line, and the 14-point
  // word space before it is wider than 0.8 of the short box but not of the line.
  const lines = joinWordsIntoLines([
    word('line', 18.6, 560.5, 55.8, 23.3), word('020', 83.7, 562.8, 44.2, 18.6), word('ot', 137.2, 562.8, 27.9, 20.9, 0.5),
    word('the', 179.1, 562.8, 39.5, 16.3), word('S aude', 230.2, 562.8, 81.4, 25.6, 0.5), word('check', 322.7, 561.1, 70.9, 23.4),
  ])
  assert.deepEqual(lines.map(line => line.text), ['line 020 ot the S aude check'])
  // A word Vision dropped leaves a gap of two line heights, and the row stays in two pieces.
  const dropped = joinWordsIntoLines([word('line 015', 20.9, 430.2, 107, 23.3), word('the claude check', 176.7, 430.2, 216.3, 27.9)])
  assert.equal(dropped.length, 2)
})

test('lines Vision already gave whole come back as they were', () => {
  const whole = [word('line 001 of the v8 live check', 18, 68, 390), word('line 002 of the v8 live check', 18, 94, 390)]
  assert.equal(joinWordsIntoLines(whole), whole)
  assert.deepEqual(joinWordsIntoLines([]), [])
})

test('click_text finds a phrase across words that were read apart', () => {
  const lines = joinWordsIntoLines([word('Save', 20, 40, 40), word('As…', 68, 40, 30), word('Export', 20, 80, 56)])
  const found = findText(lines, 'Save As…', 'exact', { x: 100, y: 200 })
  assert.equal(found.length, 1)
  assert.deepEqual(found[0].point, { x: 154, y: 250 })   // the centre of "Save As": exact compares the words without the ellipsis
})
