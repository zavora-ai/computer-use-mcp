// 8.0: the MCP SDK 2.4 upgrade. The server replaces the SDK's tools/call handler, so it bounds tool input itself
// (GHSA-46jr-4wx8-v453); its HTTP wrapper reads bodies before the SDK does, so it bounds that read too
// (GHSA-f897-62hf-6gxq); and the server's version comes from package.json in one place.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import {
  CLIENT_CAPABILITIES_META_KEY,
  CLIENT_INFO_META_KEY,
  PROTOCOL_VERSION_META_KEY,
} from '@modelcontextprotocol/server'
import { createComputerUseHttpHandler, MAX_HTTP_BODY_BYTES } from '../dist/server.js'
import { MAX_TOOL_INPUT_ELEMENTS, toolInputElementCount } from '../dist/registry/registry.js'
import { SERVER_VERSION } from '../dist/version.js'

const envelope = () => ({
  [PROTOCOL_VERSION_META_KEY]: '2026-07-28',
  [CLIENT_INFO_META_KEY]: { name: 'v8-upgrade-test', version: '1.0.0' },
  [CLIENT_CAPABILITIES_META_KEY]: {},
})

function countingSession() {
  const calls = []
  return { calls, async dispatch(name, args) { calls.push([name, args]); return { content: [{ type: 'text', text: '{"ok":true}' }] } } }
}

function post(handler, method, params, name, body) {
  return handler.fetch(new Request('http://localhost/mcp', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'mcp-protocol-version': '2026-07-28', 'mcp-method': method, ...(name ? { 'mcp-name': name } : {}) },
    body: body ?? JSON.stringify({ jsonrpc: '2.0', id: 1, method, params: { ...params, _meta: envelope() } }),
  }))
}

test('the element counter counts array elements and object members, and stops past the bound', () => {
  assert.equal(toolInputElementCount({ a: 1, b: [1, 2, { c: 3 }] }, 100), 6)
  assert.equal(toolInputElementCount('text', 100), 0)
  assert.equal(toolInputElementCount(new Array(50).fill(0), 10), 11, 'stops one past the bound')
  assert.ok(MAX_TOOL_INPUT_ELEMENTS >= 260_000, 'room for the largest legitimate call, mouse_strokes at 200 x 400 points')
})

test('a tool call with too many elements is refused as invalid_arguments before the handler runs', async () => {
  const session = countingSession()
  const handler = createComputerUseHttpHandler({ session })
  try {
    const flood = new Array(MAX_TOOL_INPUT_ELEMENTS + 1).fill(0)
    const response = await post(handler, 'tools/call', { name: 'wait', arguments: { duration: 0.01, flood } }, 'wait')
    const body = await response.json()
    assert.equal(body.result.isError, true)
    const refusal = JSON.parse(body.result.content[0].text)
    assert.equal(refusal.error, 'invalid_arguments')
    assert.match(refusal.issues[0].message, /more than 300000/)
    assert.equal(session.calls.length, 0, 'nothing reached the session')

    const fine = await post(handler, 'tools/call', { name: 'wait', arguments: { duration: 0.01 } }, 'wait')
    assert.equal((await fine.json()).result.isError, undefined)
    assert.equal(session.calls.length, 1)
  } finally { await handler.close() }
})

test('an HTTP body over the limit is answered 413 without being read whole', async () => {
  const handler = createComputerUseHttpHandler({ session: countingSession() })
  try {
    const padding = 'a'.repeat(MAX_HTTP_BODY_BYTES + 1)
    const big = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'wait', arguments: { duration: 0.01, padding }, _meta: envelope() } })
    const response = await post(handler, 'tools/call', undefined, 'wait', big)
    assert.equal(response.status, 413)
    const body = await response.json()
    assert.equal(body.error.code, -32600)
    assert.match(body.error.message, /exceeds 4194304 bytes/)

    // A streamed body with no length is cut off by the bounded read as well.
    const stream = new ReadableStream({ start(controller) { controller.enqueue(new TextEncoder().encode(big)); controller.close() } })
    const streamed = await handler.fetch(new Request('http://localhost/mcp', {
      method: 'POST', duplex: 'half', body: stream,
      headers: { 'content-type': 'application/json', 'mcp-protocol-version': '2026-07-28', 'mcp-method': 'tools/call', 'mcp-name': 'wait' },
    }))
    assert.equal(streamed.status, 413)
  } finally { await handler.close() }
})

test('the server version is the package version, from one place', async () => {
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
  assert.equal(SERVER_VERSION, pkg.version)
  const handler = createComputerUseHttpHandler({ session: countingSession() })
  try {
    const discover = await (await post(handler, 'server/discover', {})).json()
    const info = discover.result.serverInfo ?? discover.result._meta?.['io.modelcontextprotocol/serverInfo']
    assert.equal(info?.version, pkg.version)
  } finally { await handler.close() }
  for (const file of ['src/server.ts', 'src/mcp-tasks.ts']) {
    assert.doesNotMatch(readFileSync(new URL(`../${file}`, import.meta.url), 'utf8'), /version: '\d+\.\d+\.\d+'/, `${file} hard-codes a version`)
  }
})

test('8.0: every audit record says who acted: principal, session and the MCP client', async () => {
  const { mkdtempSync, existsSync } = await import('node:fs')
  const { join } = await import('node:path')
  const { tmpdir } = await import('node:os')
  const { createComputerUseServer } = await import('../dist/server.js')
  const { connectInProcess } = await import('../dist/client.js')
  const log = join(mkdtempSync(join(tmpdir(), 'audit-id-')), 'audit.jsonl')
  const saved = { log: process.env.COMPUTER_USE_AUDIT_LOG, principal: process.env.COMPUTER_USE_PRINCIPAL_ID, session: process.env.COMPUTER_USE_SESSION_ID }
  process.env.COMPUTER_USE_AUDIT_LOG = log
  process.env.COMPUTER_USE_PRINCIPAL_ID = 'ops-team'
  process.env.COMPUTER_USE_SESSION_ID = 'run-42'
  const native = {
    getDisplaySize: () => ({ width: 1440, height: 900, pixelWidth: 2880, pixelHeight: 1800, scaleFactor: 2 }),
    listDisplays: () => [{ x: 0, y: 0, width: 1440, height: 900, scaleFactor: 2 }],
    getWindow: () => null, listWindows: () => [], getFrontmostApp: () => null, listRunningApps: () => [],
    getUserIdleTimeMs: () => 60_000, isNativeEmergencyStopActive: () => false, cursorPosition: () => ({ x: 1, y: 1 }),
  }
  const client = await connectInProcess(createComputerUseServer({ native, profile: 'desktop', disableSessionLock: true }))
  try {
    await client.callTool('wait', { duration: 0.01 })
  } finally {
    await client.close()
    for (const [key, value] of [['COMPUTER_USE_AUDIT_LOG', saved.log], ['COMPUTER_USE_PRINCIPAL_ID', saved.principal], ['COMPUTER_USE_SESSION_ID', saved.session]]) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value
    }
  }
  assert.ok(existsSync(log), 'the audit log was written')
  const records = readFileSync(log, 'utf8').trim().split('\n').map(line => JSON.parse(line))
  const waited = records.find(record => record.tool === 'wait')
  assert.ok(waited, JSON.stringify(records))
  assert.equal(waited.principal, 'ops-team')
  assert.equal(waited.session, 'run-42')
  assert.equal(waited.client?.name, 'computer-use-client')
})

test('8.0: the bundled skills are served over MCP, with no tool-list bytes; skills: false turns them off', async () => {
  const { createComputerUseServer, loadBundledSkills } = await import('../dist/server.js')
  const { connectInProcess } = await import('../dist/client.js')
  const catalog = await loadBundledSkills()
  assert.ok(catalog, 'the skills folder loads')
  const session = countingSession()
  const served = await connectInProcess(createComputerUseServer({ session, profile: 'desktop' }))
  const plain = await connectInProcess(createComputerUseServer({ session, profile: 'desktop', skills: false }))
  try {
    const skills = (await served.listResources()).filter(r => r.uri.startsWith('skill://'))
    assert.equal(skills.length, 9)
    assert.ok(skills.some(r => r.uri === 'skill://computer-use/SKILL.md'))
    const read = await served.readResource('skill://computer-use/SKILL.md')
    assert.match(read.contents[0].text, /^---\r?\nname: computer-use/)
    const a = JSON.stringify(await served.listTools()), b = JSON.stringify(await plain.listTools())
    assert.equal(a.length, b.length, 'serving skills adds nothing to tools/list')
    assert.equal((await plain.listResources()).filter(r => r.uri.startsWith('skill://')).length, 0)
  } finally { await served.close(); await plain.close() }
})

test('request state lives two minutes; during a key rotation the previous key still verifies and never mints', async () => {
  const { execFileSync } = await import('node:child_process')
  const script = `
    import { createHash } from 'node:crypto'
    import { createRequestStateCodec } from '@modelcontextprotocol/server'
    const { requestStateCodecForTests: codec } = await import('./dist/server.js')
    const key = s => createHash('sha256').update(s).digest()
    const ctx = { mcpReq: { method: 'tools/call', envelope: {} } }
    const bind = c => c.mcpReq.method + '\\0' + 'local'
    const old = createRequestStateCodec({ key: key('old-secret-old-secret-old-secret-0'), ttlSeconds: 120, bind })
    const fromOld = await old.mint({ kind: 'computer-use-v7.1', tool: 't', argsHash: 'h' }, ctx)
    const out = {}
    out.oldVerifies = (await codec.verify(fromOld, ctx)).tool === 't'
    const minted = await codec.mint({ kind: 'computer-use-v7.1', tool: 'n', argsHash: 'h' }, ctx)
    try { await old.verify(minted, ctx); out.mintedWithOld = true } catch { out.mintedWithOld = false }
    const stranger = createRequestStateCodec({ key: key('someone-else-someone-else-someone'), bind })
    try { await codec.verify(await stranger.mint({ kind: 'computer-use-v7.1', tool: 'x', argsHash: 'h' }, ctx), ctx); out.strangerVerifies = true } catch { out.strangerVerifies = false }
    console.log(JSON.stringify(out))`
  const env = { ...process.env, COMPUTER_USE_REQUEST_STATE_SECRET: 'new-secret-new-secret-new-secret-1', COMPUTER_USE_REQUEST_STATE_SECRET_PREVIOUS: 'old-secret-old-secret-old-secret-0' }
  const out = JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e', script], { cwd: new URL('..', import.meta.url), env, encoding: 'utf8' }).trim().split('\n').at(-1))
  assert.deepEqual(out, { oldVerifies: true, mintedWithOld: false, strangerVerifies: false })
})

test('a missing file read as a resource is the protocol\'s resource-not-found error', async () => {
  const { createComputerUseServer } = await import('../dist/server.js')
  const { connectInProcess } = await import('../dist/client.js')
  const native = { getDisplaySize: () => ({ width: 100, height: 100, scaleFactor: 1 }), listWindows: () => [], getFrontmostApp: () => null, listRunningApps: () => [] }
  const client = await connectInProcess(createComputerUseServer({ native, profile: 'full', disableSessionLock: true, skills: false }))
  try {
    await assert.rejects(client.readResource('computer://filesystem/' + encodeURIComponent('/tmp/cu-not-here-' + process.pid + '.txt')), /Resource not found/)
  } finally { await client.close() }
})
