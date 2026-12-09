// 8.0: Windows OCR through Windows.Media.Ocr. The module runs libexec/windows-ocr.ps1 through the bounded spawn; here a
// fake spawn stands in for powershell.exe, so these run on any platform. The script itself needs Windows to run.
import assert from 'node:assert/strict'
import test from 'node:test'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { windowsOcr, windowsOcrScriptPath, WINDOWS_OCR_TIMEOUT_MS } from '../dist/session/windows-ocr.js'
import { HelperFailure } from '../dist/session/macos-helper.js'
import { mapOcrLines } from '../dist/session/agent-desktop-handlers.js'

const script = join(fileURLToPath(import.meta.url), '..', '..', 'libexec', 'windows-ocr.ps1')

/** A spawn that records each call and answers with `reply` (an object, or a function of the call). */
function fakeSpawn(reply) {
  const calls = []
  const spawn = async (cmd, args, timeoutMs, signal, input) => {
    const call = { cmd, args, timeoutMs, signal, input }
    calls.push(call)
    const result = typeof reply === 'function' ? await reply(call) : reply
    return { stdout: '', stderr: '', code: 0, timedOut: false, ...result }
  }
  return { spawn, calls }
}

const ok = body => ({ stdout: JSON.stringify(body), code: 0 })

const SAMPLE = {
  width: 1600,
  height: 1000,
  ocrMs: 212,
  language: 'en-US',
  lines: [
    { text: 'File Edit View', confidence: 1, box: { x: 20, y: 10, w: 180, h: 24 } },
    { text: 'Résumé – 日本語', confidence: 1, box: { x: 400, y: 300, w: 320.5, h: 30 } },
  ],
}

const failure = code => error => error instanceof HelperFailure && error.code === code

test('the script is in libexec, takes -ImagePath and -Language, and stays ASCII for Windows PowerShell 5.1', () => {
  assert.equal(windowsOcrScriptPath(), script)
  assert.ok(existsSync(script))
  const source = readFileSync(script, 'utf8')
  assert.match(source, /\[Parameter\(Mandatory = \$true\)\]\[string\]\$ImagePath/)
  assert.match(source, /\[string\]\$Language/)
  assert.match(source, /AsTask/)
  assert.match(source, /TryCreateFromUserProfileLanguages/)
  assert.match(source, /exit 2/)
  assert.doesNotMatch(source, /[^\x00-\x7F]/, 'a BOM-less script is read in the ANSI code page by PowerShell 5.1')
})

test('runs powershell.exe with the script, the image and the bounded timeout', async () => {
  const { spawn, calls } = fakeSpawn(ok(SAMPLE))
  const signal = new AbortController().signal
  await windowsOcr('C:\\Temp\\cu.png', { spawn, signal })
  assert.equal(calls.length, 1)
  const [{ cmd, args, timeoutMs, signal: passed }] = calls
  assert.equal(cmd, 'powershell.exe')
  assert.deepEqual(args, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script,
    '-ImagePath', 'C:\\Temp\\cu.png'])
  assert.equal(timeoutMs, WINDOWS_OCR_TIMEOUT_MS)
  assert.equal(passed, signal)
})

test('parses the script output into the macOS helper shape', async () => {
  const { spawn } = fakeSpawn(ok(SAMPLE))
  const ocr = await windowsOcr('C:\\Temp\\cu.png', { spawn, scale: 2 })
  assert.deepEqual(ocr, { ...SAMPLE, scale: 2 })
})

test('scale comes from the window width when the caller does not pass it, and is left out with neither', async () => {
  const { spawn } = fakeSpawn(ok(SAMPLE))
  assert.equal((await windowsOcr('C:\\a.png', { spawn, bounds: { width: 800 } })).scale, 2)
  assert.equal((await windowsOcr('C:\\a.png', { spawn, bounds: { width: 1600 } })).scale, 1)
  assert.equal('scale' in (await windowsOcr('C:\\a.png', { spawn })), false)
  assert.equal((await windowsOcr('C:\\a.png', { spawn, scale: 1.5, bounds: { width: 800 } })).scale, 1.5)
})

test('mapOcrLines turns the lines into window points as it does on macOS', async () => {
  const { spawn } = fakeSpawn(ok(SAMPLE))
  const ocr = await windowsOcr('C:\\a.png', { spawn, bounds: { width: 800 } })
  assert.deepEqual(mapOcrLines(ocr, { width: 800 }).map(line => line.box), [
    { x: 10, y: 5, w: 90, h: 12 },
    { x: 200, y: 150, w: 160, h: 15 },
  ])
})

test('confidence defaults to 1, malformed lines are dropped, a BOM is ignored', async () => {
  const body = { width: 100, height: 50, lines: [
    { text: 'kept', box: { x: 1, y: 2, w: 3, h: 4 } },
    { text: 'no box' },
    { box: { x: 1, y: 2, w: 3, h: 4 } },
    { text: 'bad box', box: { x: 1, y: 'two', w: 3, h: 4 } },
    null,
  ] }
  const { spawn } = fakeSpawn({ stdout: `\uFEFF${JSON.stringify(body)}\r\n` })
  const ocr = await windowsOcr('C:\\a.png', { spawn })
  assert.deepEqual(ocr.lines, [{ text: 'kept', confidence: 1, box: { x: 1, y: 2, w: 3, h: 4 } }])
  assert.equal('ocrMs' in ocr, false)
  assert.equal('language' in ocr, false)
})

test('an image with no text is an empty list, not an error', async () => {
  const { spawn } = fakeSpawn(ok({ width: 10, height: 10, lines: [] }))
  assert.deepEqual((await windowsOcr('C:\\a.png', { spawn })).lines, [])
})

test('a path with spaces is one argument, passed as it is', async () => {
  const { spawn, calls } = fakeSpawn(ok(SAMPLE))
  const path = 'C:\\Users\\Ada Lovelace\\AppData\\Local\\Temp\\cu ocr (1).png'
  await windowsOcr(path, { spawn, scriptPath: 'C:\\Program Files\\nodejs\\cu mcp\\libexec\\windows-ocr.ps1' })
  const { args } = calls[0]
  assert.equal(args[args.indexOf('-ImagePath') + 1], path)
  assert.equal(args[args.indexOf('-File') + 1], 'C:\\Program Files\\nodejs\\cu mcp\\libexec\\windows-ocr.ps1')
  assert.ok(!args.some(arg => arg.startsWith('"')), 'no hand-made quotes: spawn quotes the command line')
  await windowsOcr('\\\\server\\share name\\shot.png', { spawn })
  assert.equal(calls[1].args.at(-1), '\\\\server\\share name\\shot.png')
})

test('a relative path gets a leading .\\ so a leading dash is not read as a parameter', async () => {
  const { spawn, calls } = fakeSpawn(ok(SAMPLE))
  await windowsOcr('-shot.png', { spawn })
  assert.equal(calls[0].args.at(-1), '.\\-shot.png')
})

test('languages go to -Language as one comma-separated argument; a tag that is not BCP-47 is refused', async () => {
  const { spawn, calls } = fakeSpawn(ok(SAMPLE))
  await windowsOcr('C:\\a.png', { spawn, languages: ['en-US', ' fr-FR ', '', 'zh-Hans-CN'] })
  assert.deepEqual(calls[0].args.slice(-2), ['-Language', 'en-US,fr-FR,zh-Hans-CN'])
  await windowsOcr('C:\\a.png', { spawn, languages: [] })
  assert.equal(calls[1].args.includes('-Language'), false)
  await assert.rejects(windowsOcr('C:\\a.png', { spawn, languages: ['en-US', '-ImagePath'] }), failure('usage'))
  await assert.rejects(windowsOcr('C:\\a.png', { spawn, languages: ['en US'] }), failure('usage'))
  assert.equal(calls.length, 2, 'a refused language spawns nothing')
})

test('the script errors become HelperFailure with their code and message', async () => {
  for (const code of ['ocr_unavailable', 'image_unreadable']) {
    const message = `${code}: what went wrong`
    const { spawn } = fakeSpawn({ stdout: JSON.stringify({ error: code, message }), code: 2 })
    await assert.rejects(windowsOcr('C:\\a.png', { spawn }), error => {
      assert.ok(error instanceof HelperFailure)
      assert.equal(error.code, code)
      assert.equal(error.message, message)
      return true
    })
  }
})

test('failures without the script JSON are named', async () => {
  const cases = [
    [{ stdout: '', stderr: 'Error: spawn powershell.exe ENOENT', code: -1 }, 'ocr_unavailable', /could not be started/],
    [{ stdout: '', stderr: 'The term \'powershell.exe\' is not recognized', code: -1 }, 'ocr_unavailable', /Windows PowerShell/],
    [{ stdout: '', stderr: 'Missing an argument for parameter \'ImagePath\'.', code: 1 }, 'ocr_failed', /code 1: Missing an argument/],
    [{ stdout: 'not json', stderr: '', code: 0 }, 'ocr_failed', /no JSON/],
    [{ stdout: '{"width":10,"lines":[]}', code: 0 }, 'ocr_failed', /image size/],
    [{ stdout: '[1,2]', code: 0 }, 'ocr_failed', /no JSON/],
    [{ stdout: '', code: -1, timedOut: true }, 'ocr_timeout', /timed out after 1500 ms/],
  ]
  for (const [reply, code, message] of cases) {
    const { spawn } = fakeSpawn(reply)
    await assert.rejects(windowsOcr('C:\\a.png', { spawn, timeoutMs: 1500 }), error => {
      assert.ok(error instanceof HelperFailure, `${code}: ${error}`)
      assert.equal(error.code, code)
      assert.match(error.message, message)
      return true
    })
  }
})

test('the timeout and the command can be set', async () => {
  const { spawn, calls } = fakeSpawn(ok(SAMPLE))
  await windowsOcr('C:\\a.png', { spawn, timeoutMs: 5000, command: 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe' })
  assert.equal(calls[0].timeoutMs, 5000)
  assert.equal(calls[0].cmd, 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe')
})

test('an abort during the call stops the process and is reported as aborted', async () => {
  const controller = new AbortController()
  let sawAbort = false
  // Like the real bounded spawn: an abort ends the process and the call resolves with what it had.
  const { spawn } = fakeSpawn(({ signal }) => new Promise(resolve => {
    signal.addEventListener('abort', () => {
      sawAbort = true
      resolve({ stdout: '', stderr: 'aborted', code: -1, timedOut: false })
    }, { once: true })
  }))
  const pending = windowsOcr('C:\\a.png', { spawn, signal: controller.signal })
  controller.abort()
  await assert.rejects(pending, failure('aborted'))
  assert.equal(sawAbort, true)
})

test('an aborted signal spawns nothing', async () => {
  const controller = new AbortController()
  controller.abort()
  const { spawn, calls } = fakeSpawn(ok(SAMPLE))
  await assert.rejects(windowsOcr('C:\\a.png', { spawn, signal: controller.signal }), failure('aborted'))
  assert.equal(calls.length, 0)
})

test('an empty image path is refused before anything runs', async () => {
  const { spawn, calls } = fakeSpawn(ok(SAMPLE))
  await assert.rejects(windowsOcr('', { spawn }), failure('usage'))
  assert.equal(calls.length, 0)
})

// 8.0 (roadmap A4): read_window_text, click_text and wait_for_text on Windows, through the native capture (a PNG at
// full size in an owner-only temporary file, removed after) and Windows.Media.Ocr.
test('on Windows the OCR tools are listed and read through the native capture and Windows OCR', async () => {
  const { createComputerUseServer } = await import('../dist/server.js')
  const { connectInProcess } = await import('../dist/client.js')
  const { existsSync: exists } = await import('node:fs')
  const images = []
  const { spawn, calls } = fakeSpawn(call => {
    const image = call.args[call.args.indexOf('-ImagePath') + 1]
    images.push({ image, existed: exists(image) })
    return ok({ width: 1600, height: 1000, lines: [
      { text: 'File Edit View', confidence: 1, box: { x: 20, y: 10, w: 180, h: 24 } },
      { text: 'Render', confidence: 1, box: { x: 800, y: 600, w: 120, h: 30 } },
    ] })
  })
  const clicks = []
  const win = { windowId: 7, pid: 70, bundleId: 'blender.exe', title: 'Blender', bounds: { x: 100, y: 50, width: 800, height: 500 }, isOnScreen: true, isFocused: true, layer: 0 }
  const native = {
    getDisplaySize: () => ({ width: 1920, height: 1080, pixelWidth: 1920, pixelHeight: 1080, scaleFactor: 1 }),
    listDisplays: () => [{ x: 0, y: 0, width: 1920, height: 1080, scaleFactor: 1 }],
    getWindow: id => (id === 7 ? win : null), listWindows: () => [win],
    getFrontmostApp: () => ({ bundleId: 'blender.exe', displayName: 'Blender', pid: 70 }),
    listRunningApps: () => [{ bundleId: 'blender.exe', displayName: 'Blender', pid: 70, isHidden: false }],
    activateApp: () => ({ activated: true }), activateWindow: () => ({ activated: true }),
    takeScreenshot: (width, app, quality, prev, windowId) => ({ base64: Buffer.from(`png ${width} ${quality} ${windowId}`).toString('base64'), width: 1600, height: 1000, mimeType: 'image/png', hash: 'h', unchanged: false }),
    mouseMove: () => {}, mouseClick: (...a) => clicks.push(a), keyPress: () => {}, typeText: () => {},
    cursorPosition: () => ({ x: 1, y: 1 }), getUserIdleTimeMs: () => 60_000,
    getFocusedElement: () => null, findElement: () => [], getUiTree: () => null, isNativeEmergencyStopActive: () => false,
  }
  const client = await connectInProcess(createComputerUseServer({ native, platform: 'win32', profile: 'desktop', disableSessionLock: true, skills: false, spawnBounded: spawn, macosHelper: null }))
  try {
    const names = (await client.listTools()).map(t => t.name)
    for (const name of ['read_window_text', 'click_text', 'wait_for_text']) assert.ok(names.includes(name), `${name} is listed on Windows`)
    assert.equal(names.includes('wait_for_stable'), false, 'wait_for_stable stays macOS-only')

    const read = await client.callTool('read_window_text', { target_window_id: 7 })
    assert.equal(read.isError, undefined, read.content[0].text)
    const body = JSON.parse(read.content[0].text)
    assert.deepEqual(body.lines.map(l => [l.text, l.box.x, l.box.y]), [['File Edit View', 10, 5], ['Render', 400, 300]], 'window points: image px / 2')
    assert.equal(calls[0].cmd, 'powershell.exe')
    assert.equal(images[0].existed, true, 'the capture was on disk while OCR ran')
    assert.equal(exists(images[0].image), false, 'and removed after')

    const region = JSON.parse((await client.callTool('read_window_text', { target_window_id: 7, region: [300, 250, 300, 200] })).content[0].text)
    assert.deepEqual(region.lines.map(l => l.text), ['Render'], 'a region keeps the lines inside it')

    const clicked = await client.callTool('click_text', { target_window_id: 7, text: 'Render' })
    assert.equal(clicked.isError, undefined, clicked.content[0].text)
    assert.deepEqual(clicks.at(-1).slice(0, 2), [100 + 400 + 30, 50 + 300 + 8])
  } finally { await client.close() }
})
