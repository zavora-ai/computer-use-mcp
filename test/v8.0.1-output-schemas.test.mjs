// 8.0.1: a host lists the tools before it calls one, and the TypeScript SDK's client then checks every result against
// the tool's output schema. 8.0.0's doctor added fields its schema did not allow, so every doctor call failed in such a
// host; the doctor test called it without listing the tools first, so the client had no schema to check against.
// These tests list first, as a host does.
import assert from 'node:assert/strict'
import test from 'node:test'
import { fromJsonSchema } from '@modelcontextprotocol/client'
import { createComputerUseServer } from '../dist/server.js'
import { connectInProcess } from '../dist/client.js'

const native = {
  getDisplaySize: () => ({ width: 100, height: 100, scaleFactor: 1 }),
  listDisplays: () => [{ width: 100, height: 100, scaleFactor: 1 }],
  listWindows: () => [],
  getFrontmostApp: () => null,
  listRunningApps: () => [],
  takeScreenshot: () => ({ base64: 'AAAA', width: 10, height: 10, mimeType: 'image/png', hash: 'h' }),
  readClipboard: () => '',
  writeClipboard: () => {},
}

// Arguments for the tools with an output schema that need some; the rest take none.
const ARGS = {
  get_tool_guide: { task_description: 'rename a file in Finder' },
  get_tool_metadata: { tool_name: 'click' },
  get_app_capabilities: { bundle_id: 'com.example.app' },
  get_window: { window_id: 1 },
}

test('every read-only tool with an output schema answers a client that checks results, after listing the tools', async () => {
  const client = await connectInProcess(createComputerUseServer({ native, profile: 'full', disableSessionLock: true, skills: false }))
  try {
    const tools = await client.listTools()
    const checked = tools.filter(tool => tool.outputSchema && tool.annotations?.readOnlyHint)
    assert.ok(checked.some(tool => tool.name === 'doctor'), 'doctor has an output schema')
    for (const tool of checked) {
      // A result that does not match its schema throws here: the client refuses it.
      await assert.doesNotReject(client.callTool(tool.name, ARGS[tool.name] ?? {}), `${tool.name} matches its output schema`)
    }
    const doctor = await client.callTool('doctor', {})
    assert.ok(!doctor.isError, 'doctor answers')
    assert.ok(doctor.structuredContent.checks.every(check => typeof check.group === 'string'), 'the checks keep their groups')
  } finally { await client.close() }
})

test('doctor\'s schema takes what fix and bundle add, and a field added later', async () => {
  const client = await connectInProcess(createComputerUseServer({ native, profile: 'desktop', disableSessionLock: true, skills: false }))
  try {
    const schema = (await client.listTools()).find(tool => tool.name === 'doctor').outputSchema
    const validate = body => fromJsonSchema(schema)['~standard'].validate(body)
    const report = {
      ok: false,
      summary: { passed: 1, warned: 0, failed: 1, skipped: 0 },
      platform: { os: 'darwin', arch: 'arm64', node: 'v24.0.0' },
      checks: [
        { id: 'accessibility', status: 'fail', summary: 'Not trusted.', group: 'permissions', link: 'x-apple.systempreferences:com.apple.preference.security', auto_fix: true },
        { id: 'session', status: 'pass', summary: 'Profile desktop.', group: 'host', added_later: 1 },
      ],
      fixed: [{ id: 'accessibility', action: 'opened x-apple.systempreferences:com.apple.preference.security', ok: true }],
      bundle: '/Users/ada/.computer-use-mcp/support/doctor-2026-12-10.json',
      added_later: { any: 'thing' },
    }
    assert.equal((await validate(report)).issues, undefined)
    // group, link, auto_fix, fixed and bundle pass as loose fields (listed, they put the default list over its byte
    // budget); the listed fields still have to be right.
    const wrong = { ...report, checks: [{ ...report.checks[0], status: 'nowhere' }] }
    assert.ok((await validate(wrong)).issues?.length, 'a listed field still has to be right')
  } finally { await client.close() }
})
