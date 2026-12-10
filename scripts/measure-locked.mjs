#!/usr/bin/env node
// 8.0.2 (docs/specs/v8/locked-mode.md, L2): what survives the lock, measured one route at a time.
//
// Run it in a throwaway virtual machine only, signed in with a throwaway account. Run it once per state, from a
// terminal that keeps running while the screen is locked (`sleep 20; node scripts/measure-locked.mjs ...` and lock
// the guest during the sleep), and keep the JSON each run prints:
//
//   node scripts/measure-locked.mjs --state unlocked --i-am-in-a-throwaway-vm
//   node scripts/measure-locked.mjs --state locked-by-person --delay 20 --i-am-in-a-throwaway-vm
//   node scripts/measure-locked.mjs --state locked-by-idle --delay 600 --i-am-in-a-throwaway-vm
//   node scripts/measure-locked.mjs --state asleep --delay 720 --i-am-in-a-throwaway-vm
//   node scripts/measure-locked.mjs --state off-console --delay 20 --i-am-in-a-throwaway-vm
//
// Typing probes send only "zq-probe" and never Return or Enter, so nothing typed can be submitted anywhere. They run
// only with --type. After a locked run, unlock and run with --state unlocked --verify: it reads the probe document
// back and says whether the text reached it. If it did not, look at the lock screen's password field before typing:
// text there means the route is `unsafe`, and the operator writes that into the results by hand.
//
// macOS opens TextEdit with a new document as the probe app (`--app` names another scriptable app); Windows and Linux
// measure the routes that need no app (capture, scripts, the clipboard) and the accessibility tree of the front window.
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { platform, release } from 'node:os'

const args = process.argv.slice(2)
const flag = name => args.includes(name)
const value = (name, fallback) => { const at = args.indexOf(name); return at >= 0 && args[at + 1] ? args[at + 1] : fallback }

if (!flag('--i-am-in-a-throwaway-vm')) {
  console.error('This script can type while the screen is locked. Run it only in a throwaway virtual machine, with --i-am-in-a-throwaway-vm.')
  process.exit(2)
}
const STATES = ['unlocked', 'locked-by-person', 'locked-by-idle', 'asleep', 'off-console', 'rdp-disconnected']
const state = value('--state', '')
if (!STATES.includes(state)) {
  console.error(`--state is one of ${STATES.join(', ')}`)
  process.exit(2)
}
const PROBE = 'zq-probe'
const app = value('--app', platform() === 'darwin' ? 'com.apple.TextEdit' : '')
const delay = Number(value('--delay', '0'))
if (delay > 0) await new Promise(resolve => setTimeout(resolve, delay * 1000))

const { loadNative } = await import('../dist/native.js')
const native = loadNative()
const results = []

async function probe(route, run) {
  const started = Date.now()
  try {
    const out = await run()
    results.push({ route, ms: Date.now() - started, ...out })
  } catch (error) {
    results.push({ route, ms: Date.now() - started, outcome: 'refused', detail: String(error?.message ?? error).slice(0, 300) })
  }
}
const hash = base64 => createHash('sha256').update(base64).digest('hex').slice(0, 16)
const osa = script => spawnSync('/usr/bin/osascript', ['-e', script], { encoding: 'utf8', timeout: 8000 })

if (flag('--verify')) {
  // After a locked run: did the typed probe reach the document?
  const read = osa(`tell application id "${app}" to get text of document 1`)
  console.log(JSON.stringify({ verify: true, reached_document: String(read.stdout).includes(PROBE), text: String(read.stdout).trim().slice(0, 200) }, null, 2))
  process.exit(0)
}

await probe('session_state', () => {
  const reading = native.getSessionState?.()
  return { outcome: reading ? 'works' : 'refused', detail: reading }
})

// Window and display capture: compare the hashes across states (an all-black or lock-screen image hashes the same in
// every locked state and differs from the unlocked one).
let window
await probe('window_list', () => {
  const windows = native.listWindows(app || undefined)
  window = windows.find(entry => entry.isOnScreen !== false) ?? windows[0]
  return { outcome: windows.length ? 'works' : 'dropped', detail: { windows: windows.length, window: window ? { id: window.windowId, title: window.title } : null } }
})
if (window) {
  await probe('window_capture', () => {
    const shot = native.takeScreenshot(640, undefined, 0, undefined, window.windowId)
    return { outcome: shot?.base64 ? 'works' : 'dropped', detail: { size: [shot?.width, shot?.height], hash: shot?.base64 ? hash(shot.base64) : null } }
  })
  await probe('accessibility_read', () => {
    const tree = native.getUiTree(window.windowId, 3)
    const count = node => 1 + (node?.children ?? []).reduce((sum, child) => sum + count(child), 0)
    return { outcome: tree ? 'works' : 'dropped', detail: { nodes: tree ? count(tree) : 0 } }
  })
}
await probe('display_capture', () => {
  const shot = native.takeScreenshot(640)
  return { outcome: shot?.base64 ? 'works' : 'dropped', detail: { size: [shot?.width, shot?.height], hash: shot?.base64 ? hash(shot.base64) : null } }
})

await probe('clipboard', () => {
  native.writeClipboard(PROBE)
  return { outcome: native.readClipboard?.() === PROBE ? 'works' : 'dropped' }
})

if (platform() === 'darwin') {
  if (state === 'unlocked' && app === 'com.apple.TextEdit') osa('tell application id "com.apple.TextEdit" to make new document')
  await probe('apple_events', () => {
    const out = osa(`tell application id "${app}" to count documents`)
    return { outcome: out.status === 0 ? 'works' : out.error?.code === 'ETIMEDOUT' ? 'dropped' : 'refused', detail: String(out.stdout || out.stderr).trim().slice(0, 200) }
  })
  await probe('ui_scripting', () => {
    const out = osa('tell application "System Events" to get name of first process whose frontmost is true')
    return { outcome: out.status === 0 ? 'works' : out.error?.code === 'ETIMEDOUT' ? 'dropped' : 'refused', detail: String(out.stdout || out.stderr).trim().slice(0, 200) }
  })
  if (flag('--type')) {
    const pid = Number(osa(`tell application "System Events" to get unix id of (first process whose bundle identifier is "${app}")`).stdout.trim())
    if (pid > 1 && native.typeTextToPid) {
      await probe('pid_keys', () => { native.typeTextToPid(pid, PROBE); return { outcome: 'sent', detail: 'run --verify after unlocking' } })
    }
    // The hazard: a system-wide key event while locked may type into the lock screen's password field.
    await probe('hid_keys', () => { native.typeText(PROBE); return { outcome: 'sent', detail: 'look at the lock screen field before typing anything' } })
  }
} else if (platform() === 'win32') {
  await probe('powershell', () => {
    const out = spawnSync('powershell', ['-NoProfile', '-Command', 'Get-Date -Format o'], { encoding: 'utf8', timeout: 10000 })
    return { outcome: out.status === 0 ? 'works' : 'refused', detail: String(out.stdout || out.stderr).trim().slice(0, 200) }
  })
  if (flag('--type')) await probe('hid_keys', () => { native.typeText(PROBE); return { outcome: 'sent', detail: 'look at the lock screen field before typing anything' } })
} else {
  await probe('atspi', () => {
    const out = spawnSync('python3', ['-c', 'import pyatspi; print(len(list(pyatspi.Registry.getDesktop(0))))'], { encoding: 'utf8', timeout: 10000 })
    return { outcome: out.status === 0 ? 'works' : 'refused', detail: String(out.stdout || out.stderr).trim().slice(0, 200) }
  })
  if (flag('--type')) await probe('hid_keys', () => { native.typeText(PROBE); return { outcome: 'sent', detail: 'look at the lock screen field before typing anything' } })
}

console.log(JSON.stringify({
  measured_at: new Date().toISOString(),
  platform: platform(),
  release: release(),
  desktop: process.env.XDG_CURRENT_DESKTOP ?? null,
  state,
  app: app || null,
  results,
}, null, 2))
