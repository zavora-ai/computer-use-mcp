import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { existsSync } from 'node:fs'
import { loadSkills } from '@modelcontextprotocol/server/ext/skills/node'

/** What `loadSkills` resolves to: a catalog that can be attached to any number of servers. */
type SkillCatalog = Awaited<ReturnType<typeof loadSkills>>

/** The package's own skills folder (dist/ and src/ both sit one level below the package root). */
export const BUNDLED_SKILLS_DIR = join(fileURLToPath(import.meta.url), '..', '..', 'skills')

let loaded: SkillCatalog | undefined
let loading: Promise<SkillCatalog | undefined> | undefined

/**
 * 8.0: serve the bundled skills over MCP (the Skills extension, SEP-2640), so a host that supports it gets them without
 * copying folders, at no cost to the tool list. Loaded once per process; `COMPUTER_USE_SKILLS=false` turns it off.
 * A skill that fails to load is reported on stderr and left out; the server runs either way.
 */
export function loadBundledSkills(env: NodeJS.ProcessEnv = process.env): Promise<SkillCatalog | undefined> {
  if (env.COMPUTER_USE_SKILLS === 'false' || !existsSync(BUNDLED_SKILLS_DIR)) return Promise.resolve(undefined)
  loading ??= loadSkills(BUNDLED_SKILLS_DIR, {
    onWarning: warning => console.error(`[computer-use-mcp] skill ${warning.path}: ${warning.message}`),
  }).then(catalog => (loaded = catalog), error => {
    console.error('[computer-use-mcp] skills not served:', error instanceof Error ? error.message : String(error))
    return undefined
  })
  return loading
}

/** The catalog if it has finished loading (a server created before then is served without skills). */
export function bundledSkills(): SkillCatalog | undefined {
  return loaded
}
