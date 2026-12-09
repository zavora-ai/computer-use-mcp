// 8.0 (roadmap C): confirm before acting. A click on a control whose label the operator listed waits for the person on
// the status card (Confirm, Cancel, Always for this app); confirm_action asks the same for any irreversible step.
import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createComputerUseServer } from '../dist/server.js'
import { connectInProcess } from '../dist/client.js'
import { OperatorControl } from '../dist/session/operator-control.js'
import { confirmLabels, matchingLabel, namedControl } from '../dist/session/confirm.js'

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
const payload = result => result.structuredContent ?? JSON.parse(result.content[0].text)
const APP = 'com.apple.mail'

function fakeNative(hit = { role: 'AXButton', label: 'Send', pid: 100 }) {
  const calls = []
  const win = { windowId: 1, pid: 100, bundleId: APP, title: 'New Message', bounds: { x: 100, y: 100, width: 800, height: 600 }, isOnScreen: true, isFocused: true, layer: 0 }
  return {
    calls, hit,
    getDisplaySize: () => ({ width: 2560, height: 1440, pixelWidth: 5120, pixelHeight: 2880, scaleFactor: 2 }),
    listDisplays: () => [{ x: 0, y: 0, width: 2560, height: 1440, scaleFactor: 2 }],
    getWindow: id => (id === 1 ? win : null), listWindows: () => [win],
    getFrontmostApp: () => ({ bundleId: APP, displayName: 'Mail', pid: 100 }),
    listRunningApps: () => [{ bundleId: APP, displayName: 'Mail', pid: 100, isHidden: false }],
    elementAtPoint: () => hit,
    activateApp: () => ({ activated: true }), activateWindow: () => ({ activated: true }),
    mouseMove: () => {}, mouseClick: (...a) => calls.push(['mouseClick', a]),
    keyPress: (...a) => calls.push(['keyPress', a]), typeText: (...a) => calls.push(['typeText', a]),
    cursorPosition: () => ({ x: 1, y: 1 }), getUserIdleTimeMs: () => 60_000,
    getFocusedElement: () => null, findElement: () => [], isNativeEmergencyStopActive: () => false,
  }
}
function withCard() {
  const directory = mkdtempSync(join(tmpdir(), 'confirm-test-'))
  const control = new OperatorControl({ card: { presenter: { kind: 'fake', start() {}, stop() {} }, directory, pollMs: 10 } })
  return { directory, control }
}
/** Plays the person: answers each new question on the card with the next of `answers`. */
function person(directory, answers) {
  let stopped = false
  const seen = []
  const done = (async () => {
    while (!stopped) {
      let question
      try { question = JSON.parse(readFileSync(join(directory, 'state.json'), 'utf8')).question } catch { question = null }
      if (question && !seen.some(q => q.id === question.id)) {
        seen.push(question)
        const action = answers[seen.length - 1]
        if (action) writeFileSync(join(directory, 'answer.json'), JSON.stringify({ id: question.id, action }))
      }
      await sleep(10)
    }
  })()
  return { seen, stop: async () => { stopped = true; await done } }
}
const clicks = native => native.calls.filter(([name]) => name === 'mouseClick').length

test('labels: off until set; a whole word matches ("Send now"), a longer word does not ("Sender")', () => {
  assert.deepEqual(confirmLabels({}), [])
  assert.deepEqual(confirmLabels({ COMPUTER_USE_CONFIRM_LABELS: 'Send, Buy ,Delete' }), ['Send', 'Buy', 'Delete'])
  assert.equal(matchingLabel('Send now', ['Send']), 'Send')
  assert.equal(matchingLabel('send', ['Send']), 'Send')
  assert.equal(matchingLabel('Sender', ['Send']), undefined)
  assert.equal(matchingLabel('Move to Trash / Delete', ['Delete']), 'Delete')
  assert.equal(namedControl('press_button', { label: 'Buy now' }), 'Buy now')
  assert.equal(namedControl('select_menu_item', { menu: 'Message', item: 'Delete' }), 'Delete')
  assert.equal(namedControl('click_menu', { path: ['File', 'Delete'] }), 'Delete')
})

test('a click on a listed control waits for the person: Cancel stops it, Confirm lets it through, Always remembers the app', async () => {
  const native = fakeNative()
  const { directory, control } = withCard()
  const client = await connectInProcess(createComputerUseServer({ native, profile: 'desktop', disableSessionLock: true, operatorControl: control, confirmLabels: ['Send'] }))
  const you = person(directory, ['cancel', 'confirm', 'always'])
  try {
    const cancelled = await client.callTool('click', { coordinate: [500, 400], target_window_id: 1 })
    assert.equal(cancelled.isError, true)
    assert.equal(payload(cancelled).error, 'confirmation_declined')
    assert.equal(clicks(native), 0, 'nothing was clicked')
    assert.equal(you.seen[0].title, 'Confirm: click "Send"')
    assert.deepEqual(you.seen[0].actions.map(a => a.label), ['Confirm', 'Cancel', 'Always for mail'])
    assert.deepEqual(you.seen[0].rows.find(row => row.label === 'App'), { label: 'App', value: APP })

    const confirmed = await client.callTool('click', { coordinate: [500, 400], target_window_id: 1 })
    assert.equal(confirmed.isError, undefined, JSON.stringify(payload(confirmed)))
    assert.equal(clicks(native), 1)

    await client.callTool('click', { coordinate: [500, 400], target_window_id: 1 })
    assert.equal(clicks(native), 2)
    await client.callTool('click', { coordinate: [500, 400], target_window_id: 1 })
    assert.equal(clicks(native), 3)
    assert.equal(you.seen.length, 3, '"Always" was remembered: the fourth click asked nothing')

    native.hit.label = 'Save Draft'
    await client.callTool('click', { coordinate: [500, 400], target_window_id: 1 })
    assert.equal(clicks(native), 4, 'a control not listed is never asked about')
  } finally { await you.stop(); await client.close() }
})

test('with no card and no elicitation, a listed control is refused as confirmation_unavailable', async () => {
  const native = fakeNative()
  const client = await connectInProcess(createComputerUseServer({ native, profile: 'desktop', disableSessionLock: true, operatorControl: new OperatorControl({}), confirmLabels: ['Send'] }))
  try {
    const refused = await client.callTool('click', { coordinate: [500, 400], target_window_id: 1 })
    assert.equal(payload(refused).error, 'confirmation_unavailable')
    assert.equal(clicks(native), 0)
    assert.deepEqual(payload(refused).next_call, { tool: 'control_status', arguments: {} })
  } finally { await client.close() }
})

test('confirm_action asks on the card and returns what the person chose', async () => {
  const native = fakeNative()
  const { directory, control } = withCard()
  const client = await connectInProcess(createComputerUseServer({ native, profile: 'full', disableSessionLock: true, operatorControl: control }))
  const you = person(directory, ['confirm', 'cancel'])
  try {
    const yes = payload(await client.callTool('confirm_action', { action: 'Send the invoice to 3 customers', target_window_id: 1, rows: [{ label: 'Total', value: '$1,240.00' }] }))
    assert.deepEqual([yes.confirmed, yes.outcome], [true, 'confirmed'])
    assert.ok(you.seen[0].rows.some(row => row.label === 'Total'))
    const no = payload(await client.callTool('confirm_action', { action: 'Delete 1,000 emails', target_window_id: 1 }))
    assert.deepEqual([no.confirmed, no.outcome], [false, 'declined'])
    assert.match(no.hint, /do not do it/)
  } finally { await you.stop(); await client.close() }
})

// Seen live on 2026-12-08: the person's move to the card's Confirm button counted as taking over, which cancelled the
// click being confirmed, and the cancellation came back as "the person did not confirm".
test('answering the card is not a take-over; the watch starts again, from a fresh baseline, once it is answered', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'confirm-takeover-'))
  let counters = { supported: true, movement: 0, keys: 0, buttons: 0 }
  const control = new OperatorControl({
    card: { presenter: { kind: 'fake', start() {}, stop() {} }, directory, pollMs: 10 },
    takeover: { counters: () => counters, idleMs: () => 0, pollMs: 5, resumeIdleMs: 60_000 },
  })
  try {
    control.begin({ tool: 'click', label: 'click "Send"' }, { mutates: true })
    const asking = control.ask({ id: 'q1', title: 'Confirm: click "Send"', actions: [{ id: 'confirm', label: 'Confirm' }] }, { timeoutMs: 5000, pollMs: 5 })
    await sleep(20)
    counters = { ...counters, movement: 1200, buttons: 1 }   // across the screen to the card, and a press
    await sleep(40)
    assert.equal(control.status().state, 'running', 'moving to the card and pressing it is answering, not taking over')
    writeFileSync(join(directory, 'answer.json'), JSON.stringify({ id: 'q1', action: 'confirm' }))
    const answer = await asking
    assert.equal(answer.answered, true)
    assert.ok(control.answeredAt() > 0, 'the answer time is kept for the user-active guard')
    await sleep(20)
    assert.equal(control.status().state, 'running', 'the input before the answer does not count after it')
    counters = { ...counters, movement: 2400 }   // the person takes the mouse after answering
    await sleep(40)
    assert.equal(control.status().reason, 'takeover', 'the watch was armed again for the rest of the action')
  } finally { control.close() }
})

test('a confirmation cut short by the person\'s Pause is refused as paused_by_user, never as declined; nothing is clicked', async () => {
  const native = fakeNative()
  const { directory, control } = withCard()
  const client = await connectInProcess(createComputerUseServer({ native, profile: 'desktop', disableSessionLock: true, operatorControl: control, confirmLabels: ['Send'] }))
  try {
    const pending = client.callTool('click', { coordinate: [500, 400], target_window_id: 1 })
    const asked = () => { try { return Boolean(JSON.parse(readFileSync(join(directory, 'state.json'), 'utf8')).question) } catch { return false } }
    for (let i = 0; i < 200 && !asked(); i++) await sleep(10)
    assert.ok(asked(), 'the card asked')
    control.pause('person')
    const result = await pending
    assert.equal(result.isError, true)
    assert.equal(payload(result).error, 'paused_by_user', JSON.stringify(payload(result)))
    assert.equal(payload(result).control, 'Send')
    assert.equal(clicks(native), 0, 'nothing was clicked')
  } finally { await client.close() }
})

test('the click the person just confirmed is not refused as user_active for the press on Confirm; later input still counts', async () => {
  const saved = process.env.COMPUTER_USE_USER_IDLE_MS
  process.env.COMPUTER_USE_USER_IDLE_MS = '4000'   // the macOS default, on every platform for this test
  let lastInput = Date.now() - 60_000
  const native = { ...fakeNative(), getUserIdleTimeMs: () => Date.now() - lastInput }
  native.calls = []
  native.mouseClick = (...a) => native.calls.push(['mouseClick', a])
  native.keyPress = (...a) => native.calls.push(['keyPress', a])
  const { directory, control } = withCard()
  const client = await connectInProcess(createComputerUseServer({ native, profile: 'desktop', disableSessionLock: true, operatorControl: control, confirmLabels: ['Send'] }))
  let answering = true
  const you = (async () => {
    let seen
    while (answering) {
      let question
      try { question = JSON.parse(readFileSync(join(directory, 'state.json'), 'utf8')).question } catch { question = null }
      if (question && question.id !== seen) {
        seen = question.id
        lastInput = Date.now()   // the press on Confirm is the person's last input
        writeFileSync(join(directory, 'answer.json'), JSON.stringify({ id: question.id, action: 'confirm' }))
      }
      await sleep(10)
    }
  })()
  try {
    const confirmed = await client.callTool('click', { coordinate: [500, 400], target_window_id: 1 })
    assert.equal(confirmed.isError, undefined, JSON.stringify(payload(confirmed)))
    assert.equal(clicks(native), 1, 'the confirmed click went through')
    await sleep(300)
    lastInput = Date.now()   // then the person goes back to their own work
    const typed = await client.callTool('key', { text: 'cmd+s', target_window_id: 1 })
    assert.equal(payload(typed).error, 'user_active', `input after the answer still holds the agent back: ${JSON.stringify(payload(typed)).slice(0, 300)}`)
  } finally {
    answering = false; await you; await client.close()
    if (saved === undefined) delete process.env.COMPUTER_USE_USER_IDLE_MS
    else process.env.COMPUTER_USE_USER_IDLE_MS = saved
  }
})
