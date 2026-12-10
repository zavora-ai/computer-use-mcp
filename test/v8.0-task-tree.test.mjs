// 8.0 (roadmap P): verified task trees. The first run that meets every check verifies each node; a replay runs with
// no model turn and stops at the first node that no longer matches (tree_mismatch); a run resumes from its checkpoint;
// for_each repeats a node per value; approve asks the person first.
import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createComputerUseServer } from '../dist/server.js'
import { connectInProcess } from '../dist/client.js'
import { OperatorControl } from '../dist/session/operator-control.js'
import { nodeHash, substitute, treeProblem } from '../dist/session/task-tree.js'

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
const payload = result => result.structuredContent ?? JSON.parse(result.content.find(c => c.type === 'text').text)
const APP = 'com.example.ledger'

function fakeNative() {
  const calls = []
  const windows = [{ windowId: 1, pid: 100, bundleId: APP, title: 'Ledger', bounds: { x: 100, y: 100, width: 800, height: 600 }, isOnScreen: true, isFocused: true, layer: 0 }]
  return {
    calls, windows,
    getDisplaySize: () => ({ width: 2560, height: 1440, pixelWidth: 5120, pixelHeight: 2880, scaleFactor: 2 }),
    listDisplays: () => [{ x: 0, y: 0, width: 2560, height: 1440, scaleFactor: 2 }],
    getWindow: id => windows.find(w => w.windowId === id) ?? null, listWindows: () => windows,
    getFrontmostApp: () => ({ bundleId: APP, displayName: 'Ledger', pid: 100 }),
    listRunningApps: () => [{ bundleId: APP, displayName: 'Ledger', pid: 100, isHidden: false }],
    activateApp: () => ({ activated: true }), activateWindow: () => ({ activated: true }),
    mouseMove: () => {}, mouseClick: (...a) => calls.push(['click', a]),
    keyPress: (...a) => calls.push(['key', a]), typeText: (...a) => calls.push(['type', a]),
    takeScreenshot: () => ({ base64: 'AAAA', width: 400, height: 300, mimeType: 'image/jpeg', hash: 'h', unchanged: false }),
    cursorPosition: () => ({ x: 1, y: 1 }), getUserIdleTimeMs: () => 60_000,
    getFocusedElement: () => null, findElement: () => [], isNativeEmergencyStopActive: () => false,
  }
}
const treeOf = name => ({
  name, target_app: APP,
  nodes: [
    { id: 'open', title: 'Open a new entry', steps: [{ tool: 'key', args: { text: 'cmd+n' } }] },
    { id: 'fill', title: 'Fill it in', steps: [{ tool: 'type', args: { text: 'Rent' } }, { tool: 'key', args: { text: 'tab' } }] },
    { id: 'save', steps: [{ tool: 'key', args: { text: 'cmd+s' } }] },
  ],
})

test('shape, hashes and substitution', () => {
  assert.equal(treeProblem(treeOf('ledger')), undefined)
  assert.match(treeProblem({ name: 'x', nodes: [] }), /at least one/)
  assert.match(treeProblem({ name: 'bad name!', nodes: [{ id: 'a', steps: [{ tool: 'key' }] }] }), /name/)
  assert.match(treeProblem({ name: 'x', nodes: [{ id: 'a', steps: [{ tool: 'key' }] }, { id: 'a', steps: [{ tool: 'key' }] }] }), /used twice/)
  const node = treeOf('t').nodes[1]
  assert.equal(nodeHash(node), nodeHash({ ...node, title: 'renamed' }), 'a title change keeps the hash')
  assert.notEqual(nodeHash(node), nodeHash({ ...node, steps: [{ tool: 'type', args: { text: 'Food' } }] }), 'a step change does not')
  assert.deepEqual(substitute([{ tool: 'type', args: { text: 'Pay {{ who }} now', n: 3 } }], 'who', 'Ada'), [{ tool: 'type', args: { text: 'Pay Ada now', n: 3 } }])
})

test('a first run verifies every node and saves the tree; a replay runs it again from the saved copy', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'trees-'))
  const native = fakeNative()
  const client = await connectInProcess(createComputerUseServer({ native, profile: 'full', disableSessionLock: true, treeDir: dir }))
  try {
    const first = payload(await client.callTool('tree_run', { tree: treeOf('ledger') }))
    assert.equal(first.finished, true)
    assert.deepEqual([first.verified, first.of], [3, 3])
    assert.ok(first.ran.every(node => node.replayed === false), 'the first run verifies')
    if (process.platform !== 'win32') assert.equal(statSync(join(dir, 'ledger.tree.json')).mode & 0o777, 0o600, 'kept owner-only')
    const status = payload(await client.callTool('tree_status', { name: 'ledger' }))
    assert.deepEqual(status.nodes.map(node => node.verified), [true, true, true])
    assert.equal(status.last_run.finished, true)
    const keys = native.calls.length
    const replay = payload(await client.callTool('tree_run', { name: 'ledger' }))
    assert.ok(replay.ran.every(node => node.replayed === true))
    assert.equal(native.calls.length, keys * 2, 'the same actions again')
    assert.deepEqual(payload(await client.callTool('tree_status', {})).trees, ['ledger'])
  } finally { await client.close() }
})

test('a node that no longer matches stops the run with tree_mismatch; fixed, the run resumes from it', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'trees-'))
  const native = fakeNative()
  const client = await connectInProcess(createComputerUseServer({ native, profile: 'full', disableSessionLock: true, treeDir: dir }))
  try {
    const tree = treeOf('ledger')
    tree.nodes[1].steps[1].expect = { window: { title: 'Saved' }, timeout_ms: 300 }
    const failed = await client.callTool('tree_run', { tree })
    assert.equal(failed.isError, true)
    const body = payload(failed)
    assert.equal(body.error, 'tree_mismatch')
    assert.equal(body.node, 'fill')
    assert.equal(body.verified_before, false)
    assert.deepEqual(body.done, ['open'])
    const checkpoint = JSON.parse(readFileSync(join(dir, 'ledger.state.json'), 'utf8'))
    assert.equal(checkpoint.next, 1)
    // the window the check waited for now appears: resume from the node that stopped
    native.windows.push({ windowId: 2, pid: 100, bundleId: APP, title: 'Saved', bounds: { x: 120, y: 120, width: 300, height: 200 }, isOnScreen: true, layer: 0 })
    const resumed = payload(await client.callTool('tree_run', { tree, resume: true }))
    assert.equal(resumed.finished, true)
    assert.deepEqual(resumed.ran.map(node => node.node), ['fill', 'save'])
  } finally { await client.close() }
})

test('for_each repeats a node per value; approve asks the person on the card first', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'trees-'))
  const directory = mkdtempSync(join(tmpdir(), 'card-'))
  const control = new OperatorControl({ card: { presenter: { kind: 'fake', start() {}, stop() {} }, directory, pollMs: 10 } })
  const native = fakeNative()
  const client = await connectInProcess(createComputerUseServer({ native, profile: 'full', disableSessionLock: true, treeDir: dir, operatorControl: control }))
  let answering = true
  const answers = (async () => {
    const seen = new Set()
    while (answering) {
      try {
        const question = JSON.parse(readFileSync(join(directory, 'state.json'), 'utf8')).question
        if (question && !seen.has(question.id)) { seen.add(question.id); writeFileSync(join(directory, 'answer.json'), JSON.stringify({ id: question.id, action: 'confirm' })) }
      } catch { /* not yet */ }
      await sleep(10)
    }
  })()
  try {
    const tree = { name: 'payees', target_app: APP, nodes: [
      { id: 'add', for_each: { as: 'who', values: ['Ada', 'Grace', 'Edsger'] }, steps: [{ tool: 'type', args: { text: 'Pay {{who}}' } }] },
      { id: 'submit', approve: true, steps: [{ tool: 'key', args: { text: 'cmd+return' } }] },
    ] }
    const result = payload(await client.callTool('tree_run', { tree }))
    assert.equal(result.finished, true, JSON.stringify(result))
    const typed = native.calls.filter(c => c[0] === 'type').map(c => c[1][0])
    assert.deepEqual(typed, ['Pay Ada', 'Pay Grace', 'Pay Edsger'])
    assert.equal(result.ran.find(node => node.node === 'add').runs, 3)
  } finally { answering = false; await answers; await client.close() }
})
