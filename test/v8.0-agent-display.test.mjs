// 8.0 (roadmap B3): the agent display. On Linux a private Xvfb display: the process's DISPLAY names it while it is on
// (so apps, captures, window listing and XTest input go there), the native input route is XTest, the person's input is
// not activity the agent waits for, and leaving it gives the person's environment back. macOS and Windows refuse it by
// name with the reason and point at background mode. Fake processes here; not yet run on Linux.
import assert from 'node:assert/strict'
import test from 'node:test'
import { EventEmitter } from 'node:events'
import { createComputerUseServer } from '../dist/server.js'
import { connectInProcess } from '../dist/client.js'
import { AgentDisplay, agentDisplayUnsupported } from '../dist/session/agent-display.js'

const payload = result => result.structuredContent ?? JSON.parse(result.content.find(c => c.type === 'text').text)

function fakes({ installed = ['Xvfb', 'openbox'], taken = [99] } = {}) {
  const sockets = new Set(taken)
  const spawned = []
  const inputs = []
  const env = { DISPLAY: ':0', WAYLAND_DISPLAY: 'wayland-0', XDG_SESSION_TYPE: 'wayland', HOME: '/home/p' }
  const spawn = (command, args, options) => {
    const child = new EventEmitter()
    child.pid = 1000 + spawned.length
    child.exitCode = null
    child.kill = signal => { child.killed = signal }
    spawned.push({ command, args, env: options.env, child })
    if (command === 'Xvfb') sockets.add(Number(args[0].slice(1)))
    return child
  }
  const display = new AgentDisplay({ spawn, which: c => installed.includes(c), socketExists: d => sockets.has(d), setNativeInput: on => inputs.push(on), env, sleep: async () => {} })
  return { display, spawned, inputs, env }
}

test('macOS and Windows say why there is no agent display; Linux has one', () => {
  assert.match(agentDisplayUnsupported('darwin').message, /public APIs only/)
  assert.match(agentDisplayUnsupported('win32').message, /input reaches only the desktop on screen/)
  assert.equal(agentDisplayUnsupported('linux'), undefined)
})

test('Linux: a free display, a window manager, the environment switched and given back', async () => {
  const f = fakes()
  const started = await f.display.start({ width: 1280, height: 800 })
  assert.deepEqual([started.active, started.display, started.window_manager], [true, ':100', 'openbox'], ':99 was taken')
  assert.deepEqual(f.spawned[0].args, [':100', '-screen', '0', '1280x800x24', '-nolisten', 'tcp', '-noreset'])
  assert.equal(f.spawned[1].command, 'openbox')
  assert.equal(f.spawned[1].env.DISPLAY, ':100')
  assert.deepEqual([f.env.DISPLAY, f.env.WAYLAND_DISPLAY, f.env.XDG_SESSION_TYPE, f.env.GDK_BACKEND], [':100', undefined, 'x11', 'x11'])
  assert.deepEqual(f.inputs, [true], 'input routed to XTest')
  f.display.stop()
  assert.deepEqual([f.env.DISPLAY, f.env.WAYLAND_DISPLAY, f.env.XDG_SESSION_TYPE, 'GDK_BACKEND' in f.env], [':0', 'wayland-0', 'wayland', false])
  assert.deepEqual(f.inputs, [true, false])
  assert.ok(f.spawned.every(s => s.child.killed === 'SIGTERM'), 'Xvfb and the window manager stopped')
})

test('Linux: no Xvfb is refused with what to install', async () => {
  const f = fakes({ installed: [] })
  await assert.rejects(f.display.start(), error => error.code === 'agent_display_unavailable' && /apt install xvfb/.test(error.remediation))
})

test('set_mode agent_display: started on Linux, the person\'s input is not activity, foreground closes it; refused on macOS', async () => {
  const f = fakes()
  const native = {
    getDisplaySize: () => ({ width: 1920, height: 1080, scaleFactor: 1 }), listDisplays: () => [{ x: 0, y: 0, width: 1920, height: 1080, scaleFactor: 1 }],
    listWindows: () => [], getFrontmostApp: () => ({ bundleId: 'app', pid: 1 }), listRunningApps: () => [{ bundleId: 'app', pid: 1 }],
    activateApp: () => ({ activated: true }), keyPress: () => {}, getUserIdleTimeMs: () => 0, cursorPosition: () => ({ x: 1, y: 1 }),
    getFocusedElement: () => null, findElement: () => [], isNativeEmergencyStopActive: () => false,
  }
  const client = await connectInProcess(createComputerUseServer({ native, profile: 'desktop', platform: 'linux', disableSessionLock: true, skills: false, agentDisplay: f.display }))
  try {
    const started = payload(await client.callTool('set_mode', { mode: 'agent_display', size: [1280, 800] }))
    assert.equal(started.mode, 'agent_display', JSON.stringify(started))
    assert.equal(payload(await client.callTool('set_mode', {})).agent_display.display, ':100')
    const back = payload(await client.callTool('set_mode', { mode: 'foreground' }))
    assert.equal(back.agent_display.stopped, ':100')
    assert.equal(f.env.DISPLAY, ':0')
  } finally { await client.close() }

  const mac = await connectInProcess(createComputerUseServer({ native, profile: 'desktop', platform: 'darwin', disableSessionLock: true, skills: false }))
  try {
    const refused = payload(await mac.callTool('set_mode', { mode: 'agent_display' }))
    assert.equal(refused.error, 'agent_display_unsupported')
    assert.deepEqual(refused.next_call, { tool: 'set_mode', arguments: { mode: 'background' } })
  } finally { await mac.close() }
})
