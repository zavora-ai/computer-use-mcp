// 8.0 (v8 plan 18a): replays that hold up. The export leaves out a model's detours (an action an undo took back, a key
// that changed nothing, a pointer move followed at once by another) and stamps each step's at_ms; run_steps with pace
// "recorded" keeps those gaps (at most 10 s each), so an app that needed time between two actions gets it again.
import assert from 'node:assert/strict'
import test from 'node:test'
import { pruneDetours, exportSteps } from '../dist/session/step-journal.js'
import { createComputerUseServer } from '../dist/server.js'
import { connectInProcess } from '../dist/client.js'

const payload = result => result.structuredContent ?? JSON.parse(result.content.find(c => c.type === 'text').text)
const entry = (seq, tool, args, extra = {}) => ({ seq, at: 1000 + seq * 100, tool, args, checked: false, ...extra })

test('detours: an undone action and its undo, a key that changed nothing, a move followed by another', () => {
  const entries = [
    entry(1, 'click', { coordinate: [10, 10] }),
    entry(2, 'key', { text: 'x' }),
    entry(3, 'wait', { duration: 0.2 }),
    entry(4, 'key', { text: 'cmd+z' }),
    entry(5, 'key', { text: 'escape' }, { checked: true, effect: 'no_visible_change' }),
    entry(6, 'mouse_move', { coordinate: [1, 1] }),
    entry(7, 'mouse_move', { coordinate: [2, 2] }),
    entry(8, 'key', { text: 'cmd+s' }, { effect: 'changed' }),
  ]
  const { kept, pruned } = pruneDetours(entries)
  assert.deepEqual(kept.map(e => e.seq), [1, 3, 7, 8])
  assert.deepEqual(pruned.map(p => [p.seq, p.why]), [[2, 'undone by cmd+z'], [4, 'an undo'], [5, 'changed nothing'], [6, 'another move followed']])
  const { batches } = exportSteps(kept)
  assert.deepEqual(batches[0].steps.map(s => s.at_ms), [0, 200, 600, 700], 'at_ms from the first kept step')
})

test('run_steps pace "recorded" keeps the gaps (capped), fast does not', async () => {
  const times = []
  const native = {
    getDisplaySize: () => ({ width: 100, height: 100, scaleFactor: 1 }), listDisplays: () => [{ x: 0, y: 0, width: 100, height: 100, scaleFactor: 1 }],
    listWindows: () => [], getFrontmostApp: () => ({ bundleId: 'app', pid: 1 }), listRunningApps: () => [{ bundleId: 'app', pid: 1 }],
    activateApp: () => ({ activated: true }), keyPress: () => times.push(Date.now()), getUserIdleTimeMs: () => 60_000, cursorPosition: () => ({ x: 1, y: 1 }),
    getFocusedElement: () => null, findElement: () => [], isNativeEmergencyStopActive: () => false,
  }
  const client = await connectInProcess(createComputerUseServer({ native, profile: 'desktop', disableSessionLock: true, skills: false }))
  try {
    const steps = [{ tool: 'key', args: { text: 'a' }, at_ms: 0 }, { tool: 'key', args: { text: 'b' }, at_ms: 400 }, { tool: 'key', args: { text: 'c' }, at_ms: 500 }]
    const paced = await client.callTool('run_steps', { target_app: 'app', steps, pace: 'recorded' })
    assert.equal(paced.isError, undefined, JSON.stringify(payload(paced)))
    assert.ok(times[1] - times[0] >= 350, `the recorded 400 ms gap (${times[1] - times[0]})`)
    assert.ok(times[2] - times[1] >= 60 && times[2] - times[1] < 400, `then 100 ms (${times[2] - times[1]})`)
    times.length = 0
    await client.callTool('run_steps', { target_app: 'app', steps })
    assert.ok(times[2] - times[0] < 300, `fast by default (${times[2] - times[0]})`)
  } finally { await client.close() }
})
