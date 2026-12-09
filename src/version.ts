import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'

/**
 * 8.0: the server's version, read once from the package's own package.json (dist/ and src/ both sit one level below
 * it), so the server info and the tasks bridge never disagree with the published version.
 */
function readPackageVersion(): string {
  try {
    const path = join(fileURLToPath(import.meta.url), '..', '..', 'package.json')
    const version = JSON.parse(readFileSync(path, 'utf8')).version
    return typeof version === 'string' && version ? version : '0.0.0'
  } catch {
    return '0.0.0'
  }
}

export const SERVER_VERSION = readPackageVersion()
