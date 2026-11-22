// 8.0: ask the person on the status card. A question in the shape of adk-surface genui drawings (title, rows, fields,
// buttons) goes into state.json; the card writes the person's reply to answer.json; ask_person returns it. finish: true
// is the end-of-work card, and End session stops the session without tripping the emergency latch.
import assert from 'node:assert/strict'
import test from 'node:test'
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createComputerUseServer } from '../dist/server.js'
import { connectInProcess } from '../dist/client.js'
import { OperatorControl } from '../dist/session/operator-control.js'
import { buildQuestion, normaliseAnswer, ASK_LIMITS } from '../dist/session/ask-card.js'

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
const payload = result => result.structuredContent ?? JSON.parse(result.content[0].text)
const fakePresenter = () => {
  const calls = []
  return { kind: 'fake', calls, start: directory => { calls.push(['start', directory]) }, stop: () => { calls.push(['stop']) } }
}
const frame = directory => JSON.parse(readFileSync(join(directory, 'state.json'), 'utf8'))

/** Plays the person: waits for a question on the card and answers it as `pick` says. */
function person(directory, pick) {
  let stopped = false
  const seen = []
  const done = (async () => {
    while (!stopped) {
      let question
      try { question = frame(directory).question } catch { question = null }
      if (question && !seen.some(q => q.id === question.id)) {
        seen.push(question)
        const reply = pick(question, seen.length)
        if (reply) writeFileSync(join(directory, 'answer.json'), JSON.stringify({ id: question.id, ...reply }))
      }
      await sleep(15)
    }
  })()
  return { seen, stop: async () => { stopped = true; await done } }
}

function withCard(native = {}) {
  const directory = mkdtempSync(join(tmpdir(), 'ask-card-test-'))
  const presenter = fakePresenter()
  const control = new OperatorControl({ native, card: { presenter, directory, pollMs: 10 } })
  return { directory, presenter, control }
}

test('a question is checked and completed: default buttons, Send with fields, the end-of-work card', () => {
  const yesNo = buildQuestion({ question: 'Use the blue material?' }, 'q1')
  assert.equal(yesNo.ok, true)
  assert.deepEqual(yesNo.question.actions, [{ id: 'yes', label: 'Yes' }, { id: 'no', label: 'No' }])
  const form = buildQuestion({ question: 'Name the file', fields: [{ name: 'file', label: 'File name', value: 'face.blend' }] }, 'q2')
  assert.deepEqual(form.question.actions, [{ id: 'send', label: 'Send' }])
  assert.deepEqual(form.question.fields, [{ name: 'file', label: 'File name', type: 'text', value: 'face.blend' }])
  const named = buildQuestion({ question: 'Which one?', actions: ['Use the blue one', 'Skip it'] }, 'q3')
  assert.deepEqual(named.question.actions.map(a => a.id), ['use_the_blue_one', 'skip_it'])
  const finish = buildQuestion({ question: 'The face is done. Anything else?', finish: true, actions: ['Ignored'] }, 'q4')
  assert.deepEqual(finish.question.actions.map(a => a.label), ['End session', 'Keep going'])
  assert.equal(finish.question.finish, true)
  const long = buildQuestion({ question: 'x'.repeat(500), rows: Array.from({ length: 20 }, (_, i) => ({ label: `r${i}`, value: 'v' })) }, 'q5')
  assert.equal(long.question.title.length, ASK_LIMITS.title)
  assert.equal(long.question.rows.length, ASK_LIMITS.rows)
})

test('a question may not ask for a secret, draw a control-looking button, or offer a one-option choice', () => {
  assert.equal(buildQuestion({}, 'q').error, 'invalid_arguments')
  for (const field of [{ name: 'password' }, { name: 'code', label: 'One-time code' }, { name: 'key', label: 'API key' }, { name: 'pin' }]) {
    const refused = buildQuestion({ question: 'Sign in', fields: [field] }, 'q')
    assert.equal(refused.error, 'asks_for_secret', JSON.stringify(field))
    assert.match(refused.hint, /hand_off/)
  }
  for (const label of ['Stop', 'Approve', 'Allow once', 'End session', 'Resume']) {
    assert.equal(buildQuestion({ question: 'Go on?', actions: [label] }, 'q').error, 'looks_like_control', label)
  }
  assert.equal(buildQuestion({ question: 'Pick', fields: [{ name: 'c', type: 'choice', options: ['only'] }] }, 'q').error, 'invalid_arguments')
})

test('the answer is read as each field\'s type', () => {
  const question = buildQuestion({ question: 'Settings', fields: [
    { name: 'smooth', type: 'checkbox' }, { name: 'radius', type: 'number' },
    { name: 'brush', type: 'choice', options: ['Draw', 'Clay'] }, { name: 'note', type: 'longText' },
  ] }, 'q').question
  const answer = normaliseAnswer(question, { id: 'q', action: 'send', values: { smooth: 'true', radius: '3,5', brush: 'Crease', note: 'ok' } })
  assert.deepEqual(answer, { action: 'send', label: 'Send', values: { smooth: true, radius: 3.5, note: 'ok' } }, 'a choice not offered is dropped')
  assert.equal(normaliseAnswer(question, { id: 'q', action: 'nonsense' }).action, 'send', 'an unknown button reads as the first')
})

test('ask waits for the person\'s answer on the card, then clears the question', async () => {
  const { directory, presenter, control } = withCard()
  writeFileSync(join(directory, 'answer.json'), JSON.stringify({ id: 'old', action: 'yes' }))
  const you = person(directory, () => ({ action: 'no' }))
  try {
    const question = buildQuestion({ question: 'Keep the mirror on?' }, 'qa').question
    const result = await control.ask(question, { timeoutMs: 5000, pollMs: 10 })
    assert.equal(result.answered, true)
    assert.deepEqual(result.answer, { id: 'qa', action: 'no' }, 'a stale answer from an earlier question is never taken')
    assert.deepEqual(presenter.calls[0], ['start', directory], 'asking opens the card')
    assert.equal(you.seen[0].title, 'Keep the mirror on?')
    assert.equal(frame(directory).question, null, 'the card goes back to its lines')
    assert.equal(existsSync(join(directory, 'answer.json')), false)
    assert.equal(control.status().question, null)
  } finally { await you.stop(); control.close() }
})

test('ask gives up on a timeout, a second question, a stop, or no card', async () => {
  const { directory, control } = withCard()
  try {
    const q = id => buildQuestion({ question: `Question ${id}?` }, id).question
    const timedOut = await control.ask(q('t'), { timeoutMs: 60, pollMs: 10 })
    assert.deepEqual([timedOut.answered, timedOut.reason], [false, 'timeout'])
    const first = control.ask(q('a'), { timeoutMs: 2000, pollMs: 10 })
    await sleep(30)
    assert.equal(control.status().question.id, 'a')
    const second = await control.ask(q('b'), { timeoutMs: 2000, pollMs: 10 })
    assert.deepEqual([second.answered, second.reason], [false, 'busy'])
    writeFileSync(join(directory, 'control.txt'), 'stopped')   // the person pressed Stop instead of answering
    const stopped = await first
    assert.deepEqual([stopped.answered, stopped.reason], [false, 'stopped'])
    const plain = new OperatorControl({})
    assert.equal((await plain.ask(q('n'), { timeoutMs: 1000 })).reason, 'no_card')
    assert.equal(plain.hasCard(), false)
  } finally { control.close() }
})

test('ending the session stops it by name, without the emergency latch', async () => {
  const native = { triggered: 0, triggerNativeEmergencyStop() { this.triggered++ }, isNativeEmergencyStopActive() { return this.triggered > 0 } }
  const { directory, control } = withCard(native)
  try {
    control.endSession()
    assert.equal(control.state(), 'stopped')
    assert.equal(control.status().reason, 'finished')
    assert.equal(native.triggered, 0, 'a finished session is not an emergency')
    assert.equal(frame(directory).reason, 'finished', 'the card shows the finished state')
    const refused = control.gate('click')
    assert.equal(refused.error, 'session_finished')
    assert.match(refused.hint, /ended the computer-use session/)
  } finally { control.close() }
})

const APP = 'com.example.app'
function fakeNative() {
  const calls = []
  const win = { windowId: 1, pid: 100, bundleId: APP, title: 'Doc', bounds: { x: 100, y: 100, width: 800, height: 600 }, isOnScreen: true, isFocused: true, layer: 0 }
  return {
    calls, released: 0,
    getDisplaySize: () => ({ width: 2560, height: 1440, pixelWidth: 5120, pixelHeight: 2880, scaleFactor: 2 }),
    listDisplays: () => [{ x: 0, y: 0, width: 2560, height: 1440, scaleFactor: 2 }],
    getWindow: id => (id === 1 ? win : null),
    listWindows: () => [win],
    getFrontmostApp: () => ({ bundleId: APP, displayName: 'App', pid: 100 }),
    listRunningApps: () => [{ bundleId: APP, displayName: 'App', pid: 100, isHidden: false }],
    takeScreenshot: () => ({ base64: 'AAAA', width: 400, height: 300, mimeType: 'image/jpeg', hash: 'h', unchanged: false }),
    activateApp: () => ({ activated: true }), activateWindow: () => ({ activated: true }),
    mouseMove: () => {}, mouseClick: (...a) => calls.push(['mouseClick', a]),
    keyPress: (...a) => calls.push(['keyPress', a]), typeText: (...a) => calls.push(['typeText', a]),
    cursorPosition: () => ({ x: 1, y: 1 }), getUserIdleTimeMs: () => 60_000,
    getFocusedElement: () => null, findElement: () => [], isNativeEmergencyStopActive: () => false,
  }
}

test('ask_person: a form answered on the card, then the end-of-work card ends the session', async () => {
  const native = fakeNative()
  const { directory, control } = withCard()
  const client = await connectInProcess(createComputerUseServer({ native, profile: 'desktop', disableSessionLock: true, operatorControl: control }))
  const you = person(directory, (_question, n) => n === 1
    ? { action: 'send', values: { name: 'Ada', radius: '12', smooth: true } }
    : { action: 'end' })
  try {
    const asked = await client.callTool('ask_person', {
      question: 'What should the character be called?', detail: 'It goes in the title card.',
      rows: [{ label: 'Scene', value: 'face.blend' }],
      fields: [{ name: 'name', label: 'Name' }, { name: 'radius', type: 'number' }, { name: 'smooth', type: 'checkbox' }],
    })
    const body = payload(asked)
    assert.equal(asked.isError, undefined)
    assert.equal(body.answered, true)
    assert.equal(body.action, 'send')
    assert.deepEqual(body.values, { name: 'Ada', radius: 12, smooth: true })
    assert.deepEqual(you.seen[0].rows, [{ label: 'Scene', value: 'face.blend' }])

    const finished = payload(await client.callTool('ask_person', { question: 'The face is sculpted. End the session?', finish: true }))
    assert.equal(finished.action, 'end')
    assert.equal(finished.finished, true)
    assert.deepEqual(you.seen[1].actions.map(a => a.label), ['End session', 'Keep going'])
    assert.equal(control.status().reason, 'finished')
    const click = await client.callTool('click', { coordinate: [300, 200], target_window_id: 1 })
    assert.equal(payload(click).error, 'session_finished')
    assert.deepEqual(payload(click).next_call, { tool: 'control_status', arguments: {} }, 'a finished session suggests no more looking at the screen')
    assert.equal(native.calls.filter(([name]) => name === 'mouseClick').length, 0)
  } finally { await you.stop(); await client.close() }
})

test('ask_person: Keep going leaves the session running; no card says to ask in the conversation; secrets refused', async () => {
  const native = fakeNative()
  const { directory, control } = withCard()
  const client = await connectInProcess(createComputerUseServer({ native, profile: 'desktop', disableSessionLock: true, operatorControl: control }))
  const you = person(directory, () => ({ action: 'continue' }))
  try {
    const kept = payload(await client.callTool('ask_person', { question: 'Done. End the session?', finish: true }))
    assert.equal(kept.action, 'continue')
    assert.equal(kept.finished, undefined)
    assert.equal(control.state(), 'running')
    const secret = await client.callTool('ask_person', { question: 'Sign in', fields: [{ name: 'password' }] })
    assert.equal(secret.isError, true)
    assert.equal(payload(secret).error, 'asks_for_secret')
  } finally { await you.stop(); await client.close() }

  const bare = await connectInProcess(createComputerUseServer({ native: fakeNative(), profile: 'desktop', disableSessionLock: true, operatorControl: new OperatorControl({}) }))
  try {
    const none = payload(await bare.callTool('ask_person', { question: 'Blue or red?' }))
    assert.deepEqual([none.answered, none.reason], [false, 'no_card'])
    assert.match(none.hint, /ask in the conversation/)
  } finally { await bare.close() }
})

test('ask_person is listed in every profile, guide included, and named in the instructions', async () => {
  for (const profile of ['core', 'desktop', 'guide', 'full']) {
    const client = await connectInProcess(createComputerUseServer({ native: fakeNative(), profile, disableSessionLock: true }))
    try {
      const tool = (await client.listTools()).find(t => t.name === 'ask_person')
      assert.ok(tool, profile)
      assert.equal(tool.annotations?.readOnlyHint, true)
    } finally { await client.close() }
  }
  const { buildInstructions } = await import('../dist/instructions.js')
  assert.match(buildInstructions('darwin', 'desktop'), /ask_person/)
})

test('the three cards draw the question, write answer.json and show the finished state', () => {
  const read = name => readFileSync(new URL(`../libexec/${name}`, import.meta.url), 'utf8')
  for (const name of ['macos-status-card.swift', 'windows-status-card.ps1', 'linux-status-card.py']) {
    const source = read(name)
    assert.match(source, /answer\.json/, name)
    assert.match(source, /question/, name)
    assert.match(source, /Agent finished/, name)
    assert.match(source, /The agent asks/, name)
  }
})
