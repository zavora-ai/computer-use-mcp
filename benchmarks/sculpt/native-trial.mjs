// Run one controlled native edit on a disposable copy of a prepared Blender fixture.
// The caller supplies an empty run directory. The agent has no path to the judge mesh.
import { checkedSnapshotStroke } from '../../skills/blender-sculpt/scripts/checked-snapshot.mjs'
import { spawn } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { setTimeout as wait } from 'node:timers/promises'
import { createComputerUseServer } from '../../dist/server.js'
import { connectInProcess } from '../../dist/client.js'

const [input, destination, subject, arm = 'bridge', markedPoint] = process.argv.slice(2)
if (!destination || !['eyelid', 'flank'].includes(subject) || !['bridge', 'desktop', 'rollback', 'collateral', 'loop', 'stale', 'calibrate', 'snapshot', 'snapshot-rollback'].includes(arm)) {
  throw new Error('Usage: node native-trial.mjs INPUT.blend NEW_RUN_DIR eyelid|flank bridge|desktop|rollback|loop|stale')
}
const run = path.resolve(destination)
mkdirSync(run, { recursive: false })
const file = path.join(run, 'candidate.blend')
copyFileSync(input, file)
const discovery = path.join(run, 'bridge')
process.env.COMPUTER_USE_BLENDER_BRIDGE_DIR = discovery
const addon = fileURLToPath(new URL('../../libexec/blender-bridge/computer_use_bridge.py', import.meta.url))
const env = { ...process.env, BLENDER_USER_RESOURCES: path.join(run, 'blender-user') }
const native = fileURLToPath(new URL('../../computer-use-napi.' + process.platform + '-' + process.arch + '.node', import.meta.url))
if (existsSync(native)) process.env.COMPUTER_USE_NATIVE_PATH ??= native
const exe = process.env.BLENDER_BIN || 'blender'
const blender = spawn(exe, ['-Y', '--factory-startup', '-p', '120', '100', '1000', '780', file,
  ...(arm === 'desktop' ? [] : ['--python', addon])], { env, stdio: ['ignore', 'pipe', 'pipe'] })
let blenderLog = ''
blender.stdout.on('data', data => { blenderLog += data })
blender.stderr.on('data', data => { blenderLog += data })
const client = await connectInProcess(createComputerUseServer({ profile: 'full', strokes: true, blender: arm !== 'desktop' }))
const record = []
const started = Date.now()
async function call(tool, args) {
  for (let attempt = 0; attempt < 12; attempt++) {
    const r = await client.callTool(tool, args, { timeoutMs: 60000 })
    const data = r.structuredContent ?? JSON.parse(r.content.find(c => c.type === 'text').text)
    if (tool === 'list_windows' && data.windows) data.windows = data.windows.filter(w => w.pid === blender.pid)
    record.push({ tool, args, elapsed_ms: Date.now() - started, data })
    if (!r.isError) return data
    if (data.error === 'user_active') { await wait(Math.max(500, data.thresholdMs - data.msSinceInput + 250)); continue }
    throw Object.assign(new Error(tool + ': ' + JSON.stringify(data)), { data })
  }
  throw new Error('User remained active; run stopped.')
}
async function screenshot(windowId, name) {
  const r = await client.callTool('screenshot', { target_window_id: windowId, resend: true, quality: 0 })
  const image = r.content.find(c => c.type === 'image')
  if (!image) throw new Error('No Blender window capture')
  writeFileSync(path.join(run, name + '.png'), Buffer.from(image.data, 'base64'))
  record.push({ tool: 'screenshot', name, elapsed_ms: Date.now() - started })
}
try {
  let win
  for (let i = 0; i < 60 && !win; i++) {
    if (blender.exitCode !== null || blender.signalCode) throw new Error('Blender exited: ' + blenderLog)
    await wait(500)
    const list = await call('list_windows', {})
    win = list.windows?.find(w => w.pid === blender.pid && w.bounds.width > 500 && w.title?.includes('candidate'))
    if (arm !== 'desktop' && !existsSync(path.join(discovery, blender.pid + '.json'))) win = undefined
  }
  if (!win) throw new Error('Isolated Blender fixture window unavailable')
  const where = { target_window_id: win.windowId }
  const save = async () => {
    const before = statSync(file).mtimeMs
    await call('key', { ...where, text: process.platform === 'darwin' ? 'cmd+s' : 'ctrl+s' })
    for (let i = 0; i < 35; i++) {
      await wait(200)
      if (existsSync(file) && statSync(file).mtimeMs !== before) return
    }
    throw new Error('Save did not change the disposable candidate file')
  }
  await screenshot(win.windowId, 'before')
  // Both arms use the same short horizontal Draw stroke near the registered defect.
  // The image-only arm receives normalized (x,y) from a reviewer marking the before image.
  let at, check
  if (arm === 'desktop') {
    const point = (markedPoint ?? process.env.SCULPT_IMAGE_POINT)?.split(',').map(Number)
    if (!point || point.length !== 2 || !point.every(v => Number.isFinite(v) && v > 0 && v < 1)) {
      throw new Error('Set SCULPT_IMAGE_POINT to the marked normalized x,y in before.png for the fixed test window')
    }
    at = [win.bounds.x + point[0]*win.bounds.width, win.bounds.y + point[1]*win.bounds.height]
  } else {
    let state = await call('blender_state', { pid: blender.pid })
    for (let i = 0; i < 12; i++) {
      await wait(400)
      const next = await call('blender_state', { pid: blender.pid, parts: ['brush'] })
      const stable = next.context_id === state.context_id
      state = next
      if (stable) break
    }
    if (state.window.window_id !== win.windowId || state.mode !== 'SCULPT' || (arm === 'calibrate' ? state.brush?.name !== markedPoint : state.brush?.type !== (subject === 'eyelid' ? 'GRAB' : 'DRAW'))) {
      throw new Error('Unexpected window, mode or brush in loaded fixture')
    }
    const point = subject === 'eyelid' ? [0, -.012, .00375] : [0, -.022, 0]
    const view = await call('blender_view', { pid: blender.pid, project: [point] })
    at = view.projected[0].screen
    await call('blender_locate', { pid: blender.pid, surface: 'evaluated', at: [at] })
    check = { pid: blender.pid, context_id: state.context_id, groups: ['Intended'],
      min_movement: arm.endsWith('rollback') ? 1 : 1e-9, protected_tolerance: arm.startsWith('snapshot') ? 3e-7 : 1e-8, ...(subject === 'flank' && arm !== 'calibrate' ? { direction: 'out' } : {}), rollback: true }
  }
  const start = [Math.round(at[0]) - (subject === 'flank' ? 16 : 0), Math.round(at[1])]
  const end = subject === 'flank' ? [start[0]+32, start[1]] : [start[0], start[1]-14]
  try {
    if (arm === 'collateral') {
      const read = await call('blender_locate', { pid: blender.pid, at: [start], surface: 'evaluated' })
      if (!read.hits[0]?.hit) throw new Error('No surface for injected collateral-movement trial')
      delete check.groups
      check.spheres = [[...read.hits[0].location, .006]]
    }
    if (arm === 'loop') {
      const region = [Math.round(at[0])-12, Math.round(at[1])-12, 24, 24]
      const measured = await call('blender_measure', { pid: blender.pid, surface: 'evaluated', depth: { rows: 3, columns: 3, region }, folds: false, changed: false })
      const target = measured.depth.values.map((row, j) => row.map((value, i) => i === 1 && j === 1 ? value + .001 : null))
      const result = await call('stroke_loop', { ...where, blender_depth: { region, rows: 3, columns: 3, check },
        target_values: target, error: 'depth', add: { kind: 'dab', length: 32, gain: .0012, pressure: .4 }, tolerance: .0003, max_rounds: 2 })
      if (!result.strokes || !result.converged) throw new Error('Depth target missed: ' + JSON.stringify(result))
    } else {
      if (arm === 'stale') {
        await call('mouse_move', { ...where, coordinate: start })
        await call('key', { ...where, text: 'numpad3' })
        await wait(400)
      }
      const input = { ...where, hover_ms: 180, point_ms: 15, strokes: [{ path: [start,end],
        ...(process.env.SCULPT_DEVICE === 'mouse' ? {} : { pressure: .4 }) }] }
      if (arm.startsWith('snapshot')) {
        const view = await call('blender_view', { pid: blender.pid, unproject: [start] })
        const request = { ray: view.rays[0], object: view.active_object, groups: check.groups, orthographic: !view.viewport.is_perspective }
        const report = await checkedSnapshotStroke({ restoreTolerance: 3e-7, directory: run, file, executable: exe, request, check, save,
          stroke: () => call('mouse_strokes', { ...input, sculpt_context: { pid: check.pid, context_id: check.context_id } }),
          undo: () => call('key', { ...where, text: process.platform === 'darwin' ? 'cmd+z' : 'ctrl+z' }) })
        record.push({ tool: 'saved_surface_comparison', data: report })
        if (arm === 'snapshot' ? !report.accepted : report.restored !== true) throw new Error(JSON.stringify(report))
      } else await call('mouse_strokes', { ...input, ...(check ? { sculpt_check: check } : {}) })
      if (arm === 'rollback' || arm === 'collateral' || arm === 'stale') throw new Error('Injected failure incorrectly accepted')
    }
  } catch (error) {
    const expected = arm === 'stale' && error.data?.error === 'sculpt_context_changed' && error.data.ran === 0 ||
      (arm === 'rollback' || arm === 'collateral' && error.data?.movement?.protected_max > check.protected_tolerance) && error.data?.error === 'sculpt_check_failed' && error.data.restored === true
    if (!expected) {
      if (error.data?.ran) {
        await screenshot(win.windowId, 'rejected')
        await save()
      }
      throw error
    }
  }
  await screenshot(win.windowId, 'after')
  await save()
  console.log('Saved trial evidence to ' + run)
} finally {
  writeFileSync(path.join(run, 'actions.json'), JSON.stringify(record, null, 2))
  writeFileSync(path.join(run, 'blender.log'), blenderLog)
  await client.close()
  blender.kill('SIGTERM')
}
