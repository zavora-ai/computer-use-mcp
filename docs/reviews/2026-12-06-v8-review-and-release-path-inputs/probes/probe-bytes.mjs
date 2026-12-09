const repo = '/Users/jameskaranja/Developer/projects/mcp-servers/computer-use-mcp'
const { createComputerUseServer } = await import(`${repo}/dist/server.js`)
const { connectInProcess } = await import(`${repo}/dist/client.js`)
const native = { listWindows: () => [], getFrontmostApp: () => null, listRunningApps: () => [], isNativeEmergencyStopActive: () => false, getUserIdleTimeMs: () => 60000 }
async function size(opts) {
  const c = await connectInProcess(createComputerUseServer({ native, disableSessionLock: true, ...opts }))
  const tools = await c.listTools(); await c.close()
  return { n: tools.length, bytes: Buffer.byteLength(JSON.stringify(tools)) }
}
for (const profile of ['desktop', 'full']) {
  const off = await size({ profile }), on = await size({ profile, strokes: true }), bl = await size({ profile, blender: true })
  console.log(profile, 'off', off, 'strokes', on, 'delta', on.bytes - off.bytes, 'blender delta', bl.bytes - off.bytes)
}
