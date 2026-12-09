#!/usr/bin/env node
// 8.0: run the Blender-side tests (test/blender-*.py) in a background Blender, so the bridge's geometry reads are
// checked against real Blender data and not only against the fake bridge the unit tests use.
//   npm run test:blender                 BLENDER=/path/to/blender npm run test:blender
// Exits 0 when every file passes, 1 when one fails, and 0 with a note when no Blender is found (CI has none).
import { spawnSync } from 'node:child_process'
import { existsSync, readdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const candidates = [
  process.env.BLENDER,
  '/Applications/Blender.app/Contents/MacOS/Blender',
  'C:\\Program Files\\Blender Foundation\\Blender\\blender.exe',
  '/usr/bin/blender',
  '/snap/bin/blender',
].filter(Boolean)
const blender = candidates.find(path => existsSync(path))
  ?? (spawnSync(process.platform === 'win32' ? 'where' : 'which', ['blender'], { encoding: 'utf8' }).stdout.split('\n')[0].trim() || undefined)
if (!blender) {
  console.log('test:blender: no Blender found (set BLENDER to its path); skipped.')
  process.exit(0)
}
const files = readdirSync(join(root, 'test')).filter(name => /^blender-.*\.py$/.test(name)).sort()
let failed = 0
for (const file of files) {
  const run = spawnSync(blender, ['--background', '--factory-startup', '--python-exit-code', '1', '--python', join(root, 'test', file)], {
    encoding: 'utf8', timeout: 300_000,
  })
  const output = `${run.stdout ?? ''}${run.stderr ?? ''}`
  const passes = output.split('\n').filter(line => /\bPASS\b/.test(line))
  const ok = run.status === 0
  if (!ok) failed++
  console.log(`${ok ? 'ok' : 'FAIL'} ${file} (${passes.length} PASS lines${run.error ? `, ${run.error.message}` : ''})`)
  if (!ok) console.log(output.split('\n').slice(-30).join('\n'))
}
console.log(`test:blender: ${files.length - failed} of ${files.length} files passed with ${blender}`)
process.exit(failed ? 1 : 0)
