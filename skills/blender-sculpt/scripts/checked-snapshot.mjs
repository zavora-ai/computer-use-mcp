// One native stroke measured from two synchronized saves of the same disposable working file.
// save, undo and stroke are supplied by the host and must use its ordinary policy-checked input route.
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { copyFile, mkdtemp, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const run = promisify(execFile)
const reader = fileURLToPath(new URL('./surface-snapshot.py', import.meta.url))
export async function checkedSnapshotStroke({ directory, file, restoreTolerance = 0, executable = 'blender', request, check, save, stroke, undo }) {
  if (!Number.isFinite(restoreTolerance) || restoreTolerance < 0) throw new Error('Invalid restoration tolerance')
  const checkpoint = await mkdtemp(join(directory, 'checkpoint-'))
  const baseline = join(checkpoint, 'surface.npz')
  const specification = join(checkpoint, 'request.json')
  await writeFile(specification, JSON.stringify(request))
  async function read(phase) {
    const { stdout } = await run(executable, ['-b', '-Y', file, '--python-exit-code', '1', '--python', reader,
      '--', phase, baseline, specification], { timeout: 120000, maxBuffer: 2 ** 20 })
    const line = stdout.split('\n').find(s => s.startsWith('SCULPT_SNAPSHOT '))
    if (!line) throw new Error('No saved surface measurement from Blender')
    return JSON.parse(line.slice('SCULPT_SNAPSHOT '.length))
  }
  await save()
  const savedMesh = join(checkpoint, 'before.blend')
  await copyFile(file, savedMesh)
  const initial = await read('begin')
  await stroke()
  await save()
  const movement = await read('compare')
  const gain = check.direction === 'out' ? movement.signed_max : check.direction === 'in' ? -movement.signed_min : movement.intended_max
  const accepted = gain >= check.min_movement && movement.protected_max <= check.protected_tolerance
  const report = { accepted, initial, movement, savedMesh }
  if (!accepted && check.rollback && Math.max(movement.intended_max, movement.protected_max) > 0) {
    await undo()
    await save()
    const restored = await read('compare')
    report.restoration = { tolerance: restoreTolerance, movement: restored }
    report.restored = Math.max(restored.intended_max, restored.protected_max) <= restoreTolerance
  }
  await writeFile(join(checkpoint, 'result.json'), JSON.stringify(report, null, 2))
  return report
}
