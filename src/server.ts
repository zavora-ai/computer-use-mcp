#!/usr/bin/env node
/**
 * Computer Use MCP Server — stable v7 tools with additive MCP v7.1 features.
 */

import { BrowserBackend } from './browser.js'
import { registerBrowserTools } from './browser-tools.js'
import { DesktopBroker } from './desktop-broker.js'
import { registerStrategy, UI_EXTENSION } from './strategy.js'
import { registerLiveTools } from './live-tools.js'
import { registerBlenderTools } from './blender-tools.js'
import { registerRunConsole, type RunStore } from './agent-run.js'
import { principalKey } from './authority.js'
import { createHash, randomBytes } from 'node:crypto'
import {
  CLIENT_INFO_META_KEY,
  CLIENT_CAPABILITIES_META_KEY,
  PROTOCOL_VERSION_META_KEY,
  McpServer,
  ProtocolError,
  ProtocolErrorCode,
  createMcpHandler,
  createRequestStateCodec,
  type CreateMcpHandlerOptions,
  type RequestStateCodec,
  type McpHttpHandler,
  type ServerContext,
} from '@modelcontextprotocol/server'
import { serveStdio, StdioServerTransport } from '@modelcontextprotocol/server/stdio'
import { createSession, type Session, type SessionOptions } from './session.js'
import { MUTATING_TOOLS, parseProfile, type FocusRequired, type ToolMeta, type ProfileName } from './tool-catalog.js'
import { buildInstructions } from './instructions.js'
import { registerPrompts } from './prompts.js'
import { registerResources, authorizeResourceAccess } from './resources.js'
import { isModuleEntrypoint, isStdioEntrypoint } from './entrypoint.js'
import { envPositiveInt } from './env.js'
import { SERVER_VERSION } from './version.js'
import { bundledSkills, loadBundledSkills } from './skills.js'
import { ToolRegistry } from './registry/registry.js'
import { approvalTokenParam, defineV7Tools } from './registry/definitions.js'
import { McpV71Controller } from './mcp-v7.1.js'
import { lockedModeConfig } from './session/locked-mode.js'
import { FILESYSTEM_RESOURCE_PREFIX, filesystemResourceUri, withFilesystemResourceLink } from './resource-links.js'
import {
  McpTaskManager,
  TASKS_EXTENSION_ID,
  TASKS_MISSING_CAPABILITY_CODE,
  TasksExtensionTransport,
} from './mcp-tasks.js'

export type { FocusRequired, ToolMeta }
export { loadBundledSkills, BUNDLED_SKILLS_DIR } from './skills.js'

const FIXED_RESOURCES = new Set([
  'computer://display/main',
  'computer://windows',
  'computer://frontmost',
  'computer://policy',
  'computer://profile/tools',
  'computer://screenshot/latest',
])

// 7.6.1: derived from the catalog so a new mutating tool (click_text was missing) refreshes the desktop resources.
// Mutations that change no window or focus state are excluded.
const NON_DESKTOP_MUTATIONS = new Set(['write_clipboard', 'agent_pointer', 'filesystem', 'registry', 'notification'])
const DESKTOP_STATE_MUTATIONS = new Set([...MUTATING_TOOLS].filter(name => !NON_DESKTOP_MUTATIONS.has(name)))

const requestStateKey = process.env.COMPUTER_USE_REQUEST_STATE_SECRET
  ? createHash('sha256').update(process.env.COMPUTER_USE_REQUEST_STATE_SECRET).digest()
  : randomBytes(32)

type ComputerUseRequestState = {
  kind: 'computer-use-v7.1'
  tool: string
  argsHash: string
  clientRoots?: string[]
  approval?: true
  approvalId?: string
}

/**
 * 8.0: request state is signed with COMPUTER_USE_REQUEST_STATE_SECRET; during a key rotation
 * COMPUTER_USE_REQUEST_STATE_SECRET_PREVIOUS still verifies (never mints) what the old key signed, for up to the TTL.
 */
const requestStateOptions = (key: Uint8Array) => ({
  key,
  // 8.0: two minutes, as in the Rust SDK rollout: a round trip (an approval, roots) is answered in seconds, and a
  // shorter life leaves less time to replay a captured state.
  ttlSeconds: 120,
  bind: (ctx: ServerContext) => {
    const envelope = ctx.mcpReq.envelope as Record<string, unknown> | undefined
    const clientInfo = envelope?.[CLIENT_INFO_META_KEY] as { name?: unknown } | undefined
    return `${ctx.mcpReq.method}\0${principalKey(ctx.http?.authInfo) ?? String(clientInfo?.name ?? 'local')}`
  },
})
const currentRequestStateCodec = createRequestStateCodec<ComputerUseRequestState>(requestStateOptions(requestStateKey))
const previousRequestStateCodec = process.env.COMPUTER_USE_REQUEST_STATE_SECRET_PREVIOUS
  ? createRequestStateCodec<ComputerUseRequestState>(requestStateOptions(createHash('sha256').update(process.env.COMPUTER_USE_REQUEST_STATE_SECRET_PREVIOUS).digest()))
  : undefined
const requestStateCodec: RequestStateCodec<ComputerUseRequestState> = {
  mint: (payload, ctx) => currentRequestStateCodec.mint(payload, ctx),
  verify: async (state, ctx) => {
    try { return await currentRequestStateCodec.verify(state, ctx) } catch (error) {
      if (!previousRequestStateCodec) throw error
      return previousRequestStateCodec.verify(state, ctx)
    }
  },
}
/** @internal Test seam: the codec the server signs request state with. */
export const requestStateCodecForTests = requestStateCodec

// An empty or non-numeric value falls back to the default (with a stderr note) instead of throwing at import,
// which used to kill the server before the transport opened.
const taskManager = new McpTaskManager({
  maxConcurrentPerOwner: envPositiveInt('COMPUTER_USE_MAX_TASKS', 16),
  ttlMs: envPositiveInt('COMPUTER_USE_TASK_TTL_MS', 3_600_000),
  pollIntervalMs: envPositiveInt('COMPUTER_USE_TASK_POLL_INTERVAL_MS', 1_000),
})

export interface ServerOptions extends SessionOptions {
  /** 8.0: false serves no skills over MCP (default: the bundled skills, once `loadBundledSkills()` has finished). */
  skills?: false
  taskManager?: McpTaskManager
  desktopBroker?: DesktopBroker
  browserBackend?: BrowserBackend

  /**
   * Expose the agent run console: a plan, narration and live screenshots that a
   * person can watch while the agent works. Opt-in, because it adds four tools
   * and a UI resource that only make sense when a human is looking.
   */
  runConsole?: boolean
  /**
   * Run store to record into. Supply one when serving over HTTP: that handler
   * builds a server per request, so without a shared store every request would
   * start from an empty transcript and no run would ever be findable again.
   */
  runStore?: RunStore
  /** Receives the run store so a host can read run state directly. */
  onRunStore?: (store: RunStore) => void
  /**
   * 7.8: expose live share, `live_watch` and `live_events` over the session's screen watcher (default:
   * `COMPUTER_USE_LIVE=true`). Opt-in, like the run console: watching is for a host that has a person in the loop.
   */
  live?: boolean
  // `blender` (8.0, experimental) comes from SessionOptions: it lists the read-only Blender bridge tools
  // (`blender_view`, `blender_locate`, `blender_measure`; default `COMPUTER_USE_BLENDER=true`).

  /**
   * 8.0: list the stroke tools, `mouse_strokes`, `measure_capture` and `stroke_loop` (default:
   * `COMPUTER_USE_STROKES=true`). Opt-in, for brush work in apps that draw their own canvas; off, they are neither
   * listed nor callable and cost nothing in the tool list.
   */
  strokes?: boolean

  /**
   * Desktop session to drive. Supply one to share a single session across the
   * per-request servers the HTTP handler builds, or to substitute a fake in
   * tests. Left unset, each server owns a session and closes it on disconnect.
   */
  session?: Session
  /** Init-time maximum tool profile. Default `desktop` since 7.6. */
  profile?: ProfileName | string
  /** Initially visible subset within `profile`; hosts may change it through `onRegistry`. */
  activeProfile?: ProfileName | string
  structuredContent?: boolean
  legacyFocusTag?: boolean
  /** v7.6 R7 test seam: register the tools of this platform instead of the process's. */
  platform?: NodeJS.Platform
  /** v7.6 R7: advertise approval_token on mutating tools' schemas as before 7.6. */
  advertiseApprovalToken?: boolean
  /** v7.6 R7: all seven computer-use/* _meta fields per tool as before 7.6. */
  fullWireMeta?: boolean
  /** Embedding hook for host-controlled dynamic v7 profile negotiation. */
  onRegistry?: (registry: ToolRegistry) => void
  /** Host/transport authorization invoked before every registered tool handler. */
  authorizeToolCall?: ConstructorParameters<typeof ToolRegistry>[0]['authorizeToolCall']
  /** Publish a state-derived update through an embedding transport's shared bus. */
  notifyResourceUpdated?: (uri: string) => Promise<void> | void
  /** Publish a tool-list change through an embedding transport's shared bus. */
  notifyToolsChanged?: () => Promise<void> | void
}

function approvalScope(tool: string, args: Readonly<Record<string, unknown>>): string[] {
  const scope: string[] = []
  const add = (label: string, value: unknown) => {
    if (value === undefined || value === null || value === '') return
    const raw = typeof value === 'string' ? value : JSON.stringify(value)
    scope.push(`${label}: ${raw.length > 1_000 ? `${raw.slice(0, 1_000)}…` : raw}`)
  }
  add('tool', tool)
  add('target application', args.target_app ?? args.bundle_id ?? args.app_id)
  add('target window', args.target_window_id ?? args.window_id)
  add('operation', args.mode ?? args.action)
  add('path', args.path)
  add('destination', args.destination)
  add('process', args.pid ?? args.name)
  add('registry value', args.name)
  add('script language', args.language)
  if (typeof args.script === 'string') {
    add('script', args.script)
    scope.push(`script sha256: ${createHash('sha256').update(args.script).digest('hex')}`)
  }
  return scope
}

export function createComputerUseServer(opts: ServerOptions = {}): McpServer {
  const profile = parseProfile(opts.profile ?? process.env.COMPUTER_USE_PROFILE)
  const activeProfile = parseProfile(opts.activeProfile ?? process.env.COMPUTER_USE_ACTIVE_PROFILE ?? profile)
  // 8.0: opt-in tool groups (brush work), off unless the host or the environment turns them on.
  const groups: string[] = (opts.strokes ?? process.env.COMPUTER_USE_STROKES === 'true') ? ['strokes'] : []
  // 8.0.2: locked mode, listed when the operator turned it on and no administrator blocked it.
  if (lockedModeConfig({
    ...(opts.allowLocked !== undefined ? { allowLocked: opts.allowLocked } : {}),
    platform: opts.platform ?? process.platform,
    ...(opts.lockedModeAdmin ? { readBlock: opts.lockedModeAdmin } : {}),
  }).available) groups.push('locked')
  const structuredContent = opts.structuredContent
    ?? (process.env.COMPUTER_USE_STRUCTURED_CONTENT !== 'false')
  const legacyFocusTag = opts.legacyFocusTag
    ?? (process.env.COMPUTER_USE_LEGACY_FOCUS_TAG === 'true')

  const server = new McpServer(
    SERVER_INFO,
    {
      instructions: buildInstructions(opts.platform ?? process.platform, activeProfile, groups),
      capabilities: {
        logging: {},
        resources: { subscribe: true },
        extensions: {
          [TASKS_EXTENSION_ID]: {},
          ...(opts.desktopBroker || opts.runConsole ? { [UI_EXTENSION]: {} } : {}),
        },
      },
      cacheHints: {
        'server/discover': { ttlMs: 30_000, cacheScope: 'private' },
        'tools/list': { ttlMs: 30_000, cacheScope: 'private' },
        'prompts/list': { ttlMs: 30_000, cacheScope: 'private' },
        'resources/list': { ttlMs: 30_000, cacheScope: 'private' },
        'resources/templates/list': { ttlMs: 30_000, cacheScope: 'private' },
        'resources/read': { ttlMs: 0, cacheScope: 'private' },
      },
      inputRequired: {
        maxRounds: 4,
        roundTimeoutMs: 600_000,
        legacyShim: true,
      },
      requestState: { verify: requestStateCodec.verify },
    },
  )

  const mcp: McpV71Controller = new McpV71Controller(server, {
    authorizeSubscription: (uri, context) => authorizeResourceAccess(registry, uri, context),
    isSubscribable: uri => FIXED_RESOURCES.has(uri) || uri.startsWith(FILESYSTEM_RESOURCE_PREFIX),
  })
  const resourceUpdated = async (uri: string) => {
    await Promise.allSettled([
      mcp.resourceUpdated(uri),
      Promise.resolve().then(() => opts.notifyResourceUpdated?.(uri)),
    ])
  }

  /**
   * 8.0 (roadmap H1): a form for the person through the host's own elicitation, for ask_person and hand_off when no
   * status card is showing (Linux by default). Undefined when the client cannot be asked.
   */
  const elicitForm: SessionOptions['elicitForm'] = opts.elicitForm ?? (async (request, signal) => {
    if (!server.server.getClientCapabilities()?.elicitation) return undefined
    const result = await server.server.elicitInput({ message: request.message, requestedSchema: request.schema as never },
      { timeout: request.timeoutMs, ...(signal ? { signal } : {}) })
    return { action: result.action, ...(result.content ? { content: result.content as Record<string, unknown> } : {}) }
  })

  const elicitApproval = opts.elicitApproval ?? (async ctx => {
    try {
      const caps = server.server.getClientCapabilities()
      // Older MCP clients advertised `elicitation: {}` before form/url modes
      // were split. Presence therefore remains the compatibility gate.
      if (!caps?.elicitation) return false
      const scope = approvalScope(ctx.tool, ctx.args)
      const result = await server.server.elicitInput({
        message: [
          `Approve computer-use action?`,
          ...scope,
          `risk: ${ctx.destructive ? 'destructive or difficult to reverse' : 'mutating'}`,
          `policy reasons: ${ctx.reasons.join(', ')}`,
        ].join('\n'),
        requestedSchema: {
          type: 'object',
          properties: {
            approve: {
              type: 'boolean',
              title: `Approve ${ctx.tool}`,
              description: 'Approve this exact, one-shot action only.',
            },
          },
          required: ['approve'],
        },
      }, { timeout: 60_000 })
      const approved = result.action === 'accept' && result.content?.approve === true
      await mcp.log(approved ? 'notice' : 'warning', 'Approval elicitation completed', {
        tool: ctx.tool,
        approved,
        destructive: ctx.destructive,
      })
      return approved
    } catch {
      return false
    }
  })

  const session: Session = opts.session ?? createSession({
    vision: opts.vision ?? (process.env.COMPUTER_USE_VISION !== 'false'),
    provider: opts.provider ?? process.env.COMPUTER_USE_PROVIDER,
    native: opts.native,
    spawnBounded: opts.spawnBounded,
    lockPath: opts.lockPath,
    disableSessionLock: opts.disableSessionLock,
    elicitApproval: opts.elicitApproval !== undefined ? opts.elicitApproval : elicitApproval,
    // 8.0: whether this client can be asked at all, so "nobody was asked" is not reported as "declined"
    canElicit: () => opts.elicitApproval !== undefined || Boolean(server.server.getClientCapabilities()?.elicitation),
    elicitForm,
    profile,
    getClientRoots: () => mcp.clientRoots(),
    // 7.7.0 (K2): run_steps validates each step exactly as a direct call; the registry is built just below.
    validateArguments: (tool, args) => registry.validateArguments(tool, args),
    ...(opts.authHandoff !== undefined ? { authHandoff: opts.authHandoff } : {}),
    ...(opts.pointerMotion !== undefined ? { pointerMotion: opts.pointerMotion } : {}),
    ...(opts.handOffPollMs !== undefined ? { handOffPollMs: opts.handOffPollMs } : {}),
    ...(opts.keepAliveMs !== undefined ? { keepAliveMs: opts.keepAliveMs } : {}),
    groups,
    ...(opts.blender !== undefined ? { blender: opts.blender } : {}),
    // 8.0.2: locked mode
    ...(opts.allowLocked !== undefined ? { allowLocked: opts.allowLocked } : {}),
    ...(opts.lockedModeAdmin ? { lockedModeAdmin: opts.lockedModeAdmin } : {}),
    // 8.0: confirmations and audit identity set by an embedding host
    ...(opts.confirmLabels !== undefined ? { confirmLabels: opts.confirmLabels } : {}),
    ...(opts.treeDir !== undefined ? { treeDir: opts.treeDir } : {}),
    ...(opts.screenRecorder !== undefined ? { screenRecorder: opts.screenRecorder } : {}),
    ...(opts.dragSource !== undefined ? { dragSource: opts.dragSource } : {}),
    ...(opts.layoutDir !== undefined ? { layoutDir: opts.layoutDir } : {}),
    ...(opts.mode !== undefined ? { mode: opts.mode } : {}),
    ...(opts.agentDisplay !== undefined ? { agentDisplay: opts.agentDisplay } : {}),
    ...(opts.platform ? { platform: opts.platform } : {}),
    ...(opts.principalId !== undefined ? { principalId: opts.principalId } : {}),
    ...(opts.sessionId !== undefined ? { sessionId: opts.sessionId } : {}),
    // A host that shows its own pause and stop (or a test) drives the session's control state.
    ...(opts.operatorControl ? { operatorControl: opts.operatorControl } : {}),
  })

  const registry: ToolRegistry = new ToolRegistry({
    profile,
    activeProfile,
    structuredContent,
    legacyFocusTag,
    ...(opts.platform ? { platform: opts.platform } : {}),
    groups,
    advertiseApprovalToken: opts.advertiseApprovalToken ?? (process.env.COMPUTER_USE_ADVERTISE_APPROVAL_TOKEN === 'true'),
    fullWireMeta: opts.fullWireMeta ?? (process.env.COMPUTER_USE_FULL_WIRE_META === 'true'),
    approvalTokenSchema: approvalTokenParam,
    session,
    requestStateCodec,
    ...(opts.authorizeToolCall ? { authorizeToolCall: opts.authorizeToolCall } : {}),
    onProfileChanged: async () => {
      await resourceUpdated('computer://profile/tools')
      try { await opts.notifyToolsChanged?.() } catch { /* advisory */ }
      await mcp.log('notice', 'Visible tool profile changed')
    },
    afterToolCall: async ({ definition, args, result, durationMs, mcpContext }) => {
      const finalResult = definition.name === 'filesystem'
        ? withFilesystemResourceLink(result, args)
        : result
      try {
        await mcpContext.mcpReq.log(result.isError ? 'warning' : 'debug', {
          message: 'Tool call completed',
          tool: definition.name,
          success: !result.isError,
          durationMs,
        }, 'computer-use')
      } catch { /* logging is optional and disclosure-safe */ }
      if (!result.isError) {
        if (definition.name === 'screenshot') {
          await resourceUpdated('computer://screenshot/latest')
        }
        if (DESKTOP_STATE_MUTATIONS.has(definition.name)) {
          await Promise.all([
            resourceUpdated('computer://frontmost'),
            resourceUpdated('computer://windows'),
          ])
        }
        if (definition.name === 'filesystem') {
          const selected = args.mode === 'copy' || args.mode === 'move' ? args.destination : args.path
          if (typeof selected === 'string' && args.mode !== 'delete') {
            await resourceUpdated(filesystemResourceUri(selected))
          }
        }
      }
      return finalResult
    },
  })

  defineV7Tools(registry, { groups })
  registry.registerAll(server)
  const extensions = opts.desktopBroker ? registerStrategy(server, registry, opts.desktopBroker) : new Map()
  if (opts.browserBackend) for (const [name, execute] of registerBrowserTools(server, opts.browserBackend, registry)) extensions.set(name, execute)
  if (opts.runConsole) {
    // Capture through the same session the agent drives, so the console shows a
    // real desktop frame rather than anything the model could fabricate.
    const runConsole = registerRunConsole(server, {
      ...(opts.runStore ? { store: opts.runStore } : {}),
      capture: async windowId => {
        // resend: an unchanged screen is still a current frame. Without it, three
        // captures in four came back as text and the console kept the old frame's time.
        const result = await session.dispatch('screenshot', {
          ...(windowId !== undefined ? { target_window_id: windowId } : {}),
          quality: 70,
          resend: true,
        })
        const image = result.content.find(block => block.type === 'image')
        return image && image.type === 'image' ? { data: image.data, mimeType: image.mimeType } : null
      },
    })
    for (const [name, execute] of runConsole.executors) extensions.set(name, execute)
    opts.onRunStore?.(runConsole.store)
  }
  if ((opts.live ?? process.env.COMPUTER_USE_LIVE === 'true') && session.live) {
    for (const [name, execute] of registerLiveTools(server, session.live)) extensions.set(name, execute)
  }
  // 8.0 (experimental): the read-only Blender bridge, opt-in like live share and outside the catalog.
  if ((opts.blender ?? process.env.COMPUTER_USE_BLENDER === 'true') && session.blender) {
    for (const [name, execute] of registerBlenderTools(server, session.blender)) extensions.set(name, execute)
  }
  ;(opts.taskManager ?? taskManager).install(server, registry, extensions)
  opts.onRegistry?.(registry)
  registerPrompts(server, session)
  registerResources(server, {
    session,
    registry,
    profile,
    getActiveProfile: () => registry.activeProfile(),
    getLastScreenshot: () => session.getLastScreenshot?.(),
    getClientRoots: () => mcp.clientRoots(),
  })

  // 8.0: the bundled skills over MCP, once loaded (the stdio entry and the HTTP handler wait for them; an embedding host
  // can `await loadBundledSkills()` first, or pass `skills: false`).
  const skills = opts.skills === false ? undefined : bundledSkills()
  if (skills) skills.attach(server)

  if (!opts.session) {
    const previousClose = server.server.onclose
    server.server.onclose = () => { previousClose?.(); session.close?.() }
  }
  return server
}

/**
 * Fetch-shaped, per-request MCP endpoint for protocol 2026-07-28.
 *
 * Modern requests are stateless and carry identity, capabilities, and the
 * negotiated protocol revision in every request envelope. Claim-less 2025
 * clients are served by the SDK's stateless compatibility path by default.
 * HTTP authentication is deliberately supplied by the embedding host through
 * `handler.fetch(request, { authInfo })`; this function never trusts an
 * Authorization header without a verifier.
 */
export function createComputerUseHttpHandler(
  opts: ServerOptions = {},
  handlerOptions: CreateMcpHandlerOptions = {},
): McpHttpHandler {
  const httpTasks = opts.taskManager ?? new McpTaskManager()
  // The handler is referenced from inside its own factory callback, which only
  // runs per request — after initialization — so a const self-reference is safe.
  const maxBody = handlerOptions.maxRequestBodySize ?? MAX_HTTP_BODY_BYTES
  const handler: McpHttpHandler = createMcpHandler(async context => {
    if (opts.skills !== false) await loadBundledSkills()
    const id = context.requestInfo?.headers.get('computer-use-session')
    const retained = id && opts.desktopBroker ? await opts.desktopBroker.session(principalKey(context.authInfo) ?? 'local', id) : undefined
    return createComputerUseServer({
    ...opts,
    taskManager: httpTasks,
    ...(retained ? { session: retained } : {}),
    notifyResourceUpdated: uri => handler.notify.resourceUpdated(uri),
    notifyToolsChanged: () => handler.notify.toolsChanged(),
  })
  }, {
    legacy: 'stateless',
    maxSubscriptions: 256,
    maxRequestBodySize: maxBody,
    ...handlerOptions,
  })
  return {
    ...handler,
    close: async () => { if (!opts.taskManager) httpTasks.close(); await handler.close() },
    fetch: async (request, requestOptions) => {
      // 8.0 (GHSA-f897-62hf-6gxq): this wrapper reads the body before the SDK does, so it bounds that read itself.
      let parsed: unknown = requestOptions?.parsedBody
      if (parsed === undefined && request.method === 'POST') {
        const peeked = await peekJsonBody(request, maxBody)
        if (peeked.tooLarge) return bodyTooLarge(maxBody)
        parsed = peeked.body
      }
      const body = parsed as { method?: unknown; id?: unknown } | undefined
      // The SDK shared event bus cannot reauthorize each recipient at delivery.
      // Restricted hosts use explicit status polling until they supply a scoped bus.
      if (opts.authorizeToolCall || opts.desktopBroker) {
        if (body?.method === 'subscriptions/listen') return new Response(JSON.stringify({ jsonrpc: '2.0', id: body.id,
          error: { code: -32600, message: 'Scoped resource subscriptions unavailable; poll authorized resources instead' } }),
          { status: 200, headers: { 'content-type': 'application/json' } })
      }
      const taskResponse = await handleHttpTaskExtension(request, parsed, requestOptions?.authInfo, httpTasks, opts.authorizeToolCall)
      return taskResponse ?? handler.fetch(request, parsed === undefined ? requestOptions : { ...requestOptions, parsedBody: parsed })
    },
  }
}

/** 8.0: the most bytes an HTTP request body may hold (the SDK 2.4 default, made explicit so it cannot loosen). */
export const MAX_HTTP_BODY_BYTES = 4 * 1024 * 1024

/** Read a request's JSON body from a clone, giving up past `max` bytes instead of buffering all of it. */
async function peekJsonBody(request: Request, max: number): Promise<{ body?: unknown; tooLarge?: boolean }> {
  const declared = Number(request.headers.get('content-length'))
  if (Number.isFinite(declared) && declared > max) return { tooLarge: true }
  const stream = request.clone().body
  if (!stream) return {}
  const reader = stream.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    total += value.byteLength
    if (total > max) {
      // Not awaited: a tee branch's cancel settles only when the other branch is cancelled too.
      reader.cancel().catch(() => {})
      return { tooLarge: true }
    }
    chunks.push(value)
  }
  try { return { body: JSON.parse(Buffer.concat(chunks).toString('utf8')) } } catch { return {} }
}

function bodyTooLarge(max: number): Response {
  return new Response(JSON.stringify({ jsonrpc: '2.0', id: null,
    error: { code: -32600, message: `Request body exceeds ${max} bytes` } }),
  { status: 413, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } })
}

const TASK_PROTOCOL_METHODS = new Set(['tasks/get', 'tasks/update', 'tasks/cancel'])
const SERVER_INFO = {
  name: 'computer-use',
  title: 'Computer Use MCP',
  version: SERVER_VERSION,
  description: 'Cross-platform desktop control with policy-aware automation.',
  websiteUrl: 'https://github.com/zavora-ai/computer-use-mcp',
}

async function handleHttpTaskExtension(request: Request, body: unknown, authInfo?: Parameters<typeof principalKey>[0], manager = taskManager, authorize?: ServerOptions['authorizeToolCall']): Promise<Response | undefined> {
  if (request.method !== 'POST') return undefined
  if (!body || typeof body !== 'object' || Array.isArray(body)) return undefined
  const rpc = body as Record<string, unknown>
  if (typeof rpc.method !== 'string' || !TASK_PROTOCOL_METHODS.has(rpc.method)) return undefined
  if (request.headers.get('mcp-protocol-version') !== '2026-07-28') return undefined

  const id = rpc.id
  const error = (code: number, message: string, data?: unknown, status = 400) => new Response(JSON.stringify({
    jsonrpc: '2.0', id: typeof id === 'string' || typeof id === 'number' ? id : null,
    error: { code, message, ...(data !== undefined ? { data } : {}) },
  }), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } })

  if (request.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase() !== 'application/json') {
    return error(ProtocolErrorCode.InvalidRequest, 'Content-Type must be application/json', undefined, 415)
  }
  if (rpc.jsonrpc !== '2.0' || (typeof id !== 'string' && typeof id !== 'number')) {
    return error(ProtocolErrorCode.InvalidRequest, 'Invalid JSON-RPC request')
  }
  if (request.headers.get('mcp-method') !== rpc.method) {
    return error(-32020, 'MCP-Method header does not match the request method')
  }
  if (!rpc.params || typeof rpc.params !== 'object' || Array.isArray(rpc.params)) {
    return error(ProtocolErrorCode.InvalidParams, 'Task params must be an object')
  }
  const params = { ...(rpc.params as Record<string, unknown>) }
  const meta = params._meta
  delete params._meta
  if (!meta || typeof meta !== 'object' || Array.isArray(meta)) {
    return error(ProtocolErrorCode.InvalidParams, 'The 2026-07-28 request envelope is required')
  }
  const envelope = meta as Record<string, unknown>
  if (envelope[PROTOCOL_VERSION_META_KEY] !== '2026-07-28') {
    return error(-32020, 'Protocol version header and request envelope do not match')
  }
  const info = envelope[CLIENT_INFO_META_KEY]
  const capabilities = envelope[CLIENT_CAPABILITIES_META_KEY]
  if (!info || typeof info !== 'object' || typeof (info as Record<string, unknown>).name !== 'string'
    || typeof (info as Record<string, unknown>).version !== 'string'
    || !capabilities || typeof capabilities !== 'object') {
    return error(ProtocolErrorCode.InvalidParams, 'The 2026-07-28 clientInfo and clientCapabilities envelope fields are required')
  }
  if (request.headers.get('mcp-name') !== params.taskId) {
    return error(-32020, 'MCP-Name header must match params.taskId for Tasks extension methods')
  }

  try {
    const result = await manager.handleProtocolRequest(rpc.method, params, {
      envelope,
      ...(authInfo ? { authInfo } : {}),
    }, authorize)
    return new Response(JSON.stringify({
      jsonrpc: '2.0', id,
      result: { ...result, _meta: { 'io.modelcontextprotocol/serverInfo': SERVER_INFO } },
    }), { status: 200, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } })
  } catch (caught) {
    if (caught instanceof ProtocolError) {
      return error(caught.code, caught.message, caught.data, caught.code === TASKS_MISSING_CAPABILITY_CODE ? 400 : 200)
    }
    return error(ProtocolErrorCode.InvalidParams, caught instanceof Error ? caught.message : String(caught), undefined, 200)
  }
}

if (isStdioEntrypoint(process.argv[1]) || isModuleEntrypoint(import.meta.url, process.argv[1])) {
  // A rejected promise nobody awaited used to end the process with no line in the log. Log it and keep serving;
  // the request that caused it already received its error through the registry.
  process.on('unhandledRejection', reason => {
    console.error('[computer-use-mcp] unhandled rejection:', reason instanceof Error ? reason.stack ?? reason.message : String(reason))
  })
  await loadBundledSkills()
  const handle = serveStdio(() => createComputerUseServer(), {
    legacy: 'serve',
    maxSubscriptions: 256,
    transport: new TasksExtensionTransport(new StdioServerTransport(), taskManager),
    onerror: error => console.error('[computer-use-mcp]', error.message),
  })
  console.error('[computer-use-mcp] Server running (MCP 2026-07-28 + legacy 2025)')
  const shutdown = async () => { await handle.close() }
  process.once('SIGINT', () => { void shutdown().finally(() => process.exit(0)) })
  process.once('SIGTERM', () => { void shutdown().finally(() => process.exit(0)) })
}
