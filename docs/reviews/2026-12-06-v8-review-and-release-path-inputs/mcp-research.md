# MCP generation research for computer-use-mcp v8.0

Date: 2026-12-06. Scope: what the current MCP generation offers a TypeScript server, and what it means for
`@zavora-ai/computer-use-mcp` (7.8.0 on npm, 8.0.0 in preparation). No repository file was edited. All trials ran in
copies under this scratchpad.

Legend: **[read]** confirmed by reading code or a primary source; **[ran]** confirmed by running something;
**[inferred]** my reasoning, not checked; **[unconfirmed]** could not verify.

---

## 1. Bottom line

1. There is no MCP spec "3.0". The current revision is **2026-07-28**. The next is targeted for **2027-03-30**
   (moved from December 2026), and no SEPs are targeted for it yet. "3.x" is the major version of the Rust SDK crate
   (rmcp 3.x), which implements 2026-07-28. The TypeScript counterpart is SDK **2.x** (2.0.0 shipped 2026-07-27). [read]
2. Since 2026-07-28 the protocol grew through **extensions**, not a new revision: Skills (SEP-2640), Events
   (SEP-3415), Tasks (SEP-2663, Beta, headed for core), MCP Apps (Stable), Server Cards (SEP-2127), plus process SEPs
   for extension lifecycle (SEP-3392) and the six-month release cycle (SEP-3398). [read]
3. **Upgrade the SDK to 2.4.0 (node 2.1.2) for v8.0.** Three high-severity advisories affect `@modelcontextprotocol/server`
   2.0.0 over HTTP. A trial upgrade in a scratch copy type-checks and passes the full suite with the same result as the
   baseline (887 tests: 885 pass, 2 skipped, 0 fail, in both). [ran]
4. **Upgrading alone does not close GHSA-46jr-4wx8-v453** for this server: its own `tools/call` handler bypasses the
   SDK check that the fix adds. [read]
5. **Claude Code now runs MCP Tasks, and changes what a task means for this server.** When a server returns a task,
   Claude Code returns at once and "Claude keeps working". The server currently returns tasks for `wait` of 2 s or
   more, `snapshot {use_vision}`, `get_ui_tree`, `scrape` and `get_app_dictionary`, so on Claude Code a `wait` no longer
   waits. Also, any MCP call still running after two minutes is moved to the background, which matters for
   `ask_person` (up to 30 min) and `hand_off {wait_ms}` (up to 10 min). [read: Claude Code docs + server code; not observed live]
6. **Skills over MCP is a cheap, high-value win.** A prototype served all nine bundled skills from `skills/` with the
   SDK's `loadSkills` + `attach`, over legacy and over stateless 2026-07-28 HTTP, with no change to the tool list. [ran]

---

## 2. Method

- Read primary sources: modelcontextprotocol.io (versioning, deprecated registry, draft changelog, roadmap updated
  2026-11-16, release cycle, SEP index, extensions overview, Tasks/Events/Apps pages, client matrix raw MDX from the
  spec repo, last commit 2026-12-03); GitHub releases and security advisories of `modelcontextprotocol/typescript-sdk`,
  `ext-apps`, `rust-sdk` (via `gh`); the MCP Apps spec files `specification/2026-01-26/apps.mdx` and `draft/apps.mdx`;
  Claude Code's MCP docs (code.claude.com/docs/en/mcp); the Claude changelog and blog of 2026-11-24.
- `npm pack`ed server/client/core 2.4.0, node 2.1.2, ext-apps 2.0.4 and 2.1.0 into `scratchpad/v8plan/pkgs/` and
  diffed exports and code against the installed 2.0.0.
- Trial upgrade: copied the repo twice (`scratchpad/v8plan/upgrade/base` on 2.0.0, `.../repo` with the four packages
  swapped to 2.4.0/2.1.2 and `eventsource-parser` 3.1.1), built both with `scripts/build-ts.mjs`, ran
  `node --test test/*.test.mjs` in both with `COMPUTER_USE_STATUS_CARD=false COMPUTER_USE_AUDIT_LOG=false
  COMPUTER_USE_KEEP_AWAKE=false`. Logs: `upgrade/full-base.txt`, `upgrade/full-up.txt`.
- Probes in the upgraded copy (`upgrade/repo/probe/`): stdin-EOF exit time, Skills extension in-process and over
  stateless HTTP, default-profile tool list bytes.

---

## 3. Question 1: spec versions, drafts and SEPs since 2026-07-28

### Versions [read]
- Versioning page: "The current protocol version is 2026-07-28." Revisions are Draft / Current / Final.
  https://modelcontextprotocol.io/specification/versioning
- Draft changelog has only two items: Client ID Metadata Document reference moves to draft-03, and `_meta` is restored
  on `CreateMessageRequestParams`, `ElicitRequestFormParams`, `ElicitRequestURLParams`, `ElicitResult` and
  `ListRootsResult` (issue #3468). https://modelcontextprotocol.io/specification/draft/changelog
- Roadmap (2026-11-16): "The next specification release is targeted for March 30, 2027. This replaces the earlier
  December 2026 target." https://modelcontextprotocol.io/development/roadmap
- Release page for 2027-03-30: soft freeze 2027-01-15, SDK beta 2027-02-13, hard freeze 2027-02-28, release
  2027-03-30, "0 proposals are targeted for this release." https://voting.modelcontextprotocol.io/p/releases/2027-03-30
- Release cycle: every six months, last Tuesday of March and September (SEP-3398, Accepted).
  https://modelcontextprotocol.io/community/release-cycle

### SEPs and extensions to prepare for [read]
| Item | Status | What it means here |
|---|---|---|
| SEP-2640 Skills extension `io.modelcontextprotocol/skills` | SEP Final; extension Beta | Serve `skills/` over MCP. TS SDK 2.4.0 implements it. |
| SEP-3415 Events extension `io.modelcontextprotocol/events` (created 2026-10-05) | SEP Final; extension Beta | `events/list`, `events/poll`, `events/stream`, `events/subscribe` (webhook), cursors. Maps onto live share. No Claude support yet. |
| SEP-2663 Tasks extension `io.modelcontextprotocol/tasks` | SEP Final; extension "Beta, to Core" | Already implemented by the server (custom bridge). Claude and Claude Code now support it. |
| SEP-1865 MCP Apps `io.modelcontextprotocol/ui` | Stable (spec 2026-01-26) | Run console and session console use it. |
| SEP-2127 Server Cards | SEP Final; extension Beta | HTTP discovery of server metadata. Not relevant to a loopback server. |
| SEP-3392 Extension Lifecycle | Final (process) | Experimental / Beta / Stable stages; breaking changes add a `revision` in the settings object. |
| SEP-3398 Release Cycle Updates | Accepted (process) | Six-month cadence. |
| SEP-2577 Deprecate Roots, Sampling, Logging | Final, deprecated in 2026-07-28 | Earliest removal: first revision on or after 2027-07-28. The server uses roots and logging. |
| PR #2858 Dynamic Client Registration deprecated | 2026-07-28 | Not used by this server. |

Experimental extension repos to watch: `experimental-ext-file-uploads` (Claude says File Uploads is "rolling out soon"),
`experimental-ext-tool-annotations`, `experimental-ext-filesystems`, `experimental-ext-interceptors`,
`experimental-ext-variants`. https://modelcontextprotocol.io/extensions/overview

Roadmap themes that will touch this server later [read]: redesign of the `tools/call` result shape (content vs
structuredContent), progressive discovery of large tool sets, HTTP over stdio, ETags for caching, server-pushed events,
DPoP and agent identity.

### Host support (client matrix, raw MDX, last commit 2026-12-03) [read]
| Host | Apps | Skills | Tasks | Events |
|---|---|---|---|---|
| Claude (web) | yes | yes | yes | no |
| Claude Desktop | yes | no | no | no |
| Claude Code | no | yes | yes | no |
| VS Code Copilot | yes | yes | no | no |
| Cursor, Goose, M365 Copilot, Kiro | Apps only | | | |
| ChatGPT | yes | partial | no | webhook |

The matrix is community-maintained. The Claude blog of 2026-11-24 says "Tasks and Elicitation are now generally
available in Claude and Claude Code" and Skills over MCP is in public beta there.
https://claude.com/blog/skills-over-mcp-tasks-and-more

### Claude Code facts that bear on this server [read: code.claude.com/docs/en/mcp]
- Server-returned task: "Claude's tool call returns once the server accepts the job, so Claude keeps working unless you
  make Claude wait." Requires Claude Code v2.1.304+. Claude Code polls `tasks/get`; `pollIntervalMs` clamped 250 to
  30000; the poll response must carry `"resultType": "complete"`; keep a finished result at least an hour.
- Automatic backgrounding: "An MCP tool call in the main conversation that is still running after two minutes moves to
  a background task instead of blocking the session." A call waiting on an open elicitation dialog is not backgrounded
  while the dialog is open. `CLAUDE_CODE_MCP_AUTO_BACKGROUND_MS=0` makes Claude wait for every MCP call;
  `CLAUDE_CODE_DISABLE_MCP_TASK_BACKGROUND=1` makes it wait for tasks.
- Timeouts: `MCP_TOOL_TIMEOUT` default about 28 hours; idle timeout (no response and no progress) 30 min for stdio,
  5 min for HTTP. Progress resets only the idle timer.
- Elicitation: Claude Code declares `elicitation: {form: {}, url: {}}` on 2026-07-28 connections and on 2025-11-25
  stdio/http servers from v2.1.287.
- Images in tool results are shown inline and the original bytes saved to a file Claude can use.
- MCP skills: public beta, Claude Code v2.1.331+, named `<server>:<skill>`, with permission rules and approvals.
- MCP Apps: Claude Code does not render them; `ui://` resources are hidden from the resource list.

---

## 4. Question 2: TypeScript SDK 2.0.0 to 2.4.0 (server/client/core) and node 2.0.0 to 2.1.2

Release dates [read]: 2.1.0 2026-09-23, 2.2.0 09-28, 2.3.0 10-02, 2.3.1 10-05, 2.4.0 10-23; node 2.1.0 09-23,
2.1.1 10-02, 2.1.2 10-23. Notes saved under `scratchpad/v8plan/releases/`.

### Security advisories (typescript-sdk repo) [read]
| Advisory | Severity | Affects | Fixed in | Applies to this server? |
|---|---|---|---|---|
| GHSA-f897-62hf-6gxq: no limit on POST body size or JSON-RPC batch length | high | server 2.0.0, node 2.0.0 | server 2.1.0, node 2.1.0 | **Yes**: `src/http.ts:22-27` (`toNodeHandler`, no limit) and every embedder of `createComputerUseHttpHandler`; also the console host's `/mcp` route (`src/run-console-host.ts:240`). Loopback-only by default, so a local process or a browser page that passes Origin checks is the attacker. |
| GHSA-46jr-4wx8-v453: one request within 4 MiB exhausts memory during validation | high | server 2.0.0 to 2.2.0 | server 2.3.0 **plus** setting `maxToolInputElements` | **Yes, and upgrading alone does not fix it** (see 8.2). |
| GHSA-jm63-cq47-j5jp: shared server or transport delivered one client's messages to another | high | server 2.0.0 to 2.2.0 | 2.3.0 | No in practice: `createComputerUseHttpHandler` passes a factory that builds a server per request (`src/server.ts:405-414`); the advisory lists that pattern as not affected. |
| GHSA-rvq5-wwqv-78pq: bearer auth accepted tokens for another service | medium | server < 2.3.0 | 2.3.0 | No: the server never calls `requireBearerAuth`/`verifyBearerToken`; the host passes verified `authInfo`. |
| GHSA-6qxp-vccf-f47h: OAuth client sent credentials to a server-chosen AS | high | client < 2.2.0 | 2.2.0 | No in practice: the package's client is used in-process and over stdio only (`src/client.ts:171-183`). |
| GHSA-6prh-2h8m-c8cw: HTTP client followed cross-origin redirects with headers | medium | client < 2.3.0 | 2.3.0 | No in practice (same reason). |

### Changes by area [read]
- **Breaking or behaviour-changing**
  - 2.3.0 (#2918): a `Server`/`McpServer` serves one connection at a time; a stateless transport serves one request.
    The server already builds per request. Trial: no failure. [ran]
  - 2.1.0 (#2698): SDK-owned HTTP body reads stop at 4 MiB (`413`), batches over 100 messages get `400`; option
    `maxRequestBodySize`. New export `DEFAULT_MAX_REQUEST_BODY_SIZE`, `readRequestBody`.
  - 2.1.0 (#2590): a modern POST without `MCP-Protocol-Version` is refused (`400`/`-32020`).
  - 2.1.0 (#2613): `Mcp-Name` header required and checked on modern `tasks/get|update|cancel`. The server's own HTTP
    task bridge already checks it (`src/server.ts:495-497`).
  - 2.4.0 (#2762, #2960): `x-mcp-header` on a `number` parameter is rejected. Not used by this server. [read: grep]
  - 2.4.0 (#3081): an `outputSchema` rooted in a `$ref` (zod `.meta({id})`) is no longer wrapped in `{result}` on
    2025-era connections. Not used (no `.meta(`/`$id`/`$ref` in `src`). [read: grep]
  - 2.4.0 (#3083): bundled Ajv uses fast-uri 3.1.8 and rejects `$id`/`$ref` with invalid schemes. Not used.
  - 2.2.0 (#2886): `listTools()` etc. without a cursor now follow `nextCursor`. Client-side only.
  - 2.3.0 (#2901): client follows only same-origin redirects. Client-side only.
- **Tasks**: 2.3.0 (#2599) lets a server serve, and a client call, `tasks/get` and `tasks/cancel` on a 2026-07-28
  connection when the handler is registered with an explicit schema. In 2.4.0 code, `isExtensionReusedRequestMethod`
  allows exactly those two; `tasks/update` is not a spec method of either era, so it is a consumer-owned method
  (era-blind, schema-explicit). There is still no built-in task store and no `notifications/tasks` push for
  `subscriptions/listen` (the `ServerEvent` union has only list-changed and resource-updated). [read]
- **MRTR / input_required**: 2.2.0 (#2862) keeps `_meta` on `input_required` results (client decode). No server change.
  `createRequestStateCodec` still has one key and no rotation (rmcp 3.2.0 added rotation). [read]
- **Elicitation**: no new server API in 2.1 to 2.4; `inputRequired.elicit`, `inputRequired.elicitUrl`,
  `ctx.mcpReq.elicitInput`, `UrlElicitationRequiredError` and `createElicitationCompletionNotifier` already exist.
  2.1.0 (#2654) fixes request id `0`: a `notifications/cancelled` for id 0 was ignored, so the first server-to-client
  request (often the first elicitation) or a client request with id 0 could not be cancelled. [read]
- **Sampling, logging, roots**: no feature changes; the SDK marks them as deprecated per SEP-2577 in docs. [read]
- **Tool metadata, annotations, icons, output schemas, resource links**: no new fields. 2.3.0 (#2889) stops converting
  tool schemas at `registerTool` time (cheaper per-request servers). 2.4.0 (#3005) reflects resource `update({title})`
  in lists. [read]
- **Streamable HTTP / stateless**: 2.4.0 (#3057) binds a modern revision for `PerRequestHTTPServerTransport` instead of
  `-32022`; 2.2.0 (#2651) ends a `subscriptions/listen` stream that honoured no types; 2.4.0 (#3002) `Allow: POST` on
  every 405; 2.3.0 (#2907) `allowedOrigins` accepts `chrome-extension://*` style entries. [read]
- **Auth helpers**: 2.1.0 request-time scope challenges (`scopeChallenge`, `requireScopes`, 403 `insufficient_scope`);
  2.3.0 `expectedResource` on `requireBearerAuth`/`verifyBearerToken`; client DPoP (2.1.0), `expectedIssuer`
  deprecation warning (2.2.0), `scopeForRefresh` (2.4.0). Useful only to an embedder that serves remotely. [read]
- **stdio**: 2.1.0 (#2494) `StdioServerTransport` closes and fires `onclose` on stdin EOF; in-flight requests are
  aborted. Trial: the server already exited within 13 ms (2.0.0) and 17 ms (2.4.0) of stdin EOF, so no visible
  change. Stdio buffer limit unchanged at 10 MiB. [ran][read]
- **Client on Windows**: 2.1.0 (#2043) stdio servers spawned by `StdioClientTransport` inherit `COMSPEC`, `PATHEXT`,
  `PROGRAMDATA`, `PROGRAMFILES(X86)`, `PROGRAMW6432`, `WINDIR`. "PowerShell finds no native executables without
  `PATHEXT`." This matters to anyone spawning this server on Windows with the package's `connectStdio`
  (`src/client.ts:171-175`), since `run_script` uses PowerShell. [read; impact inferred]
- **Client performance**: 2.3.0 (#2846) a large single SSE event (a 50 MB tool result) arrives in under a second
  instead of about 13 s. Relevant to screenshots fetched over HTTP by SDK clients. Requires `eventsource-parser`
  >= 3.0.8 (installed: 3.0.6). [read]
- **New**: 2.4.0 Skills extension (`@modelcontextprotocol/server/ext/skills`, `.../ext/skills/node` with
  `loadSkills(folder)`; `SkillsExtension.attach` is `@experimental`). `SKILL_LIMITS` 512 files, 16 MiB. [read]
- **Packaging**: server 2.4.0 depends on core 2.4.0 exactly; node 2.1.2 has peer `@modelcontextprotocol/server ^2.4.0`
  and widens `@hono/node-server` to `^1.19.9 || ^2.1.3` (a fresh install resolves 2.x). License field is now
  Apache-2.0 (LICENSE carries MIT text for earlier contributions). [read]

### Upgrade trial [ran]
- Swapped server/client/core to 2.4.0, node to 2.1.2, `eventsource-parser` to 3.1.1 in a scratch copy.
- `tsc --noEmit`: clean. Exported names: nothing removed; server adds `DEFAULT_MAX_REQUEST_BODY_SIZE`,
  `McpServerOptions`, `ScopeChallenge*`, `VerifyBearerTokenOptions`, `readRequestBody`, `requireScopes`, legacy
  fallback option types.
- The private accessors the registry relies on (`_getRequestHandler`, `removeRequestHandler`,
  `src/registry/registry.ts:633-655`) still exist in 2.4.0.
- Full suite: 887 tests, 885 pass, 2 skipped, 0 fail, identical to the 2.0.0 baseline.
- Default-profile tool list: 40 tools, 49,497 bytes (in-process, `platform: 'darwin'`), the same on both versions.
  That is 503 bytes under the 50,000 budget (`test/v7.6-tool-surface.test.mjs:35-42`).
- Not tested: `@hono/node-server` 2.x (the copy kept 1.19.17), Windows and Linux, a fresh `npm install` lockfile.

---

## 5. Question 3: ext-apps 2.x and the run console

- ext-apps 2.0.0 (2026-09-08) moved to the SDK 2.0 split packages. "The MCP Apps wire protocol is unchanged: 2.x Views
  run in 1.x hosts and 2.x hosts render 1.x Views." 2.0.1 to 2.0.4: examples and dependency refreshes only. 2.1.0
  (2026-11-10): WebMCP bridge (`document.modelContext`), and the draft spec no longer requires double sandboxed iframes.
  npm `latest` tag still points at 2.0.4; 2.1.0 is published without the tag. No advisories in the repo. [read]
- Stable spec 2026-01-26 offers [read]:
  - Tool `_meta.ui.resourceUri` and `_meta.ui.visibility: ["model","app"]` (default both). "Host MUST NOT include
    tools in the agent's tool list when their visibility does not include `model`." The flat `_meta["ui/resourceUri"]`
    is deprecated.
  - Resource `_meta.ui.csp`, `permissions`, `domain`, `prefersBorder`.
  - View to host: `ui/initialize`, `ui/message` (adds a user message to the chat), `ui/open-link`,
    `ui/update-model-context`, `ui/request-display-mode` (`inline`, `fullscreen`, `pip`),
    `ui/notifications/size-changed`, `tools/call`, `resources/read`.
  - Host to View: `ui/notifications/tool-input`, `tool-input-partial`, `tool-result`, `tool-cancelled`,
    `host-context-changed` (theme, display mode), `ui/resource-teardown`.
  - Draft adds `ui/download-file`, `ui/notifications/request-teardown`, App-provided tools (WebMCP).
- What the server uses [read]:
  - `src/agent-run.ts:20` `RUN_CONSOLE_URI = 'ui://computer-use/run-console/v1'`; `run_console` carries
    `_meta.ui.resourceUri` (`:847-851`); the resource is `text/html;profile=mcp-app` with an empty CSP and
    `prefersBorder` (`:853-860`). Same pattern for the session console (`src/strategy.ts:8-9,73-76`).
  - The View is hand-written, no ext-apps dependency (`src/run-console.ts`): raw `postMessage` JSON-RPC (`:319-320`),
    `ui/initialize` with `protocolVersion:'2026-01-26'` (`:612`), handles `ui/notifications/tool-result` and
    `ui/resource-teardown` only (`:596-609`), calls `run_console`, `run_cancel`, `live_watch`, `run_say` through
    `tools/call`.
  - Not used: `visibility`, `ui/message`, `ui/update-model-context`, display modes, `host-context-changed`,
    `size-changed`, `tool-input`.
- **Bug found [read; not run in a host]:** the View sends the person's message as
  `run_say {runId, text, role:'user', image?}` (`src/run-console.ts:583`). The server's `run_say` takes no `role` and
  records every call as an agent turn (`src/agent-run.ts:774-786`, deliberately since 7.6.1). Only the bundled
  `computer-use-mcp-console` host intercepts the page's `run_say` and stores it as `user`
  (`src/run-console-host.ts:419-445`). In a generic Apps host such as Claude Desktop the person's words would be
  stored as the agent's, and the attached image dropped. An app-only tool (`visibility: ["app"]`) or `ui/message`
  fixes this without reopening the 7.6.1 hole.
- Conclusion: no need to adopt the ext-apps package; the wire did not change. Use the spec features above where they
  help.

---

## 6. Question 4: rmcp 3.1.2 to 3.12.1 features with a TypeScript counterpart [read]

| rmcp | Change | TS counterpart / relevance |
|---|---|---|
| 3.9.0, 3.10.0, 3.11.0 | Skills extension (SEP-2640), load from a directory tree, hardened URI keys | TS 2.4.0 `loadSkills` + `attach`. Adopt (R6). |
| 3.2.0 | Request-state key rotation | Not in TS `createRequestStateCodec`. The server could verify with a current and a previous codec. |
| 3.6.0 (GHSA-4432-vg92-fqh6) | Per-request tool schema lookup; unbounded schema cache was a DoS | TS 2.3.0 #2889 stops converting schemas at registration. |
| 3.6.0, 3.12.1 | Bounded stdio line buffer; reply to oversized stdio requests | TS stdio already caps at 10 MiB. |
| 3.9.0 (GHSA-c9f9) | Bounded client response bodies | TS advisories f897/46jr are the server-side analogues. |
| 3.5.1, 3.11.0, 3.12.0 | Default cache hints for 2026-07-28 peers; omit them and non-object outputs for legacy peers | The server sets explicit `cacheHints` (`src/server.ts:199-206`); TS 2.4.0 #3081 is the output-schema analogue. |
| 3.11.0 | Reject unadvertised capability methods by default | No TS equivalent seen. |
| 3.6.0 | Client cancels an abandoned `tools/call` | TS client already cancels on abort. |
| 3.3.0, 3.7.0 | Enterprise refresh-token and ID-JAG exchange | TS client `CrossAppAccessProvider` (2.2.0 `expectedIssuer`). Not relevant. |
| 3.4.0 | Origin validation semantics enforced | TS `localhostOriginValidation` already used (`src/http.ts`). |
| 3.12.1 | `rmcp-apps` listed as an extension crate | TS: ext-apps. |

---

## 7. How the server wires MCP today [read]

- Dependencies pinned at exactly 2.0.0: `package.json:159-165`. `core` is not imported by `src` directly.
- `createComputerUseServer` (`src/server.ts:177-386`): `McpServer` with `logging`, `resources.subscribe`, extension
  `io.modelcontextprotocol/tasks` and, with a broker or the run console, `io.modelcontextprotocol/ui`
  (`:187-198`); `cacheHints` 30 s private for lists, 0 for reads (`:199-206`); `inputRequired` 4 rounds, 600 s round
  timeout, `legacyShim: true` (`:207-211`); MRTR request state verified by an HMAC codec (`:63-82`, TTL 600 s, bound to
  method plus principal or the client-supplied `clientInfo.name`).
- Legacy approval elicitation: `server.server.elicitInput` with a 60 s timeout (`:227-263`), gated on
  `getClientCapabilities().elicitation`.
- 2026-07-28 approval and roots use MRTR inside the registry wrapper: roots via `inputRequired.listRoots()`
  (`src/registry/registry.ts:478-505`), approval via `inputRequired.elicit` form (`:507-549`).
- Progress: forwarded when the request has a progress token (`registry.ts:556-580`); `ask_person` and
  `hand_off {wait_ms}` send a keep-alive every 20 s (`src/session.ts:1069-1077`, `:1082`, `:1135`).
  `ask_person` timeout 5 s to 30 min (`:1081`); `hand_off` wait up to 10 min (`:1133`).
- Tasks: own `McpTaskManager` (`src/mcp-tasks.ts`). It replaces the SDK's `tools/call` handler (`:157-168`), creates a
  task only for `wait` >= 2 s, `scrape`, `get_ui_tree`, `get_app_dictionary`, `snapshot {use_vision}` (`:95-100`),
  drops progress and logs inside a task (`:240-252`), resumes only read-only tools after input (`registry.ts:295-300`).
  The lifecycle methods are intercepted before the SDK: over HTTP by `handleHttpTaskExtension`
  (`src/server.ts:447-514`), over stdio by `TasksExtensionTransport` (`src/mcp-tasks.ts:393-446`). The comment at
  `:171-174` says SDK 2.0 has no Tasks runtime; 2.3.0 changed that for get and cancel.
- HTTP: `createComputerUseHttpHandler` builds a server per request, `legacy: 'stateless'`, refuses
  `subscriptions/listen` for restricted hosts (`src/server.ts:398-436`). Loopback runner: `src/http.ts`.
- stdio: `serveStdio(() => createComputerUseServer(), {legacy: 'serve', transport: new TasksExtensionTransport(...)})`
  (`src/server.ts:516-532`).
- Tool registration: `title`, `description`, optional `outputSchema` (priority tools only, `src/output-schemas.ts:143`),
  `annotations` from the catalog (`src/tool-catalog.ts:56-63`), two `_meta` fields (`registry.ts:386-412`). No icons
  anywhere (`grep icons src` is empty). `tools/list` filtered through the private handler accessors
  (`registry.ts:633-655`).
- Resources: fixed `computer://` resources and a filesystem template (`src/resources.ts`); the screenshot resource is
  cache-only and returns a base64 blob (`:141-173`); successful `filesystem` calls add a `resource_link`
  (`src/resource-links.ts:16-35`). A missing file throws a plain `Error` from `fs.statSync` (`src/resources.ts:199`).
- Prompts with `completable` app argument (`src/prompts.ts`), and a request-level `completion/complete` handler
  (`src/resources.ts:220`).
- Version strings: `SERVER_INFO.version '7.8.0'` (`src/server.ts:439-445`) and a second hard-coded `'7.8.0'` in
  `TasksExtensionTransport` (`src/mcp-tasks.ts:421-425`); the client helper says `'2.0.0'` (`src/client.ts:173,180`).
- Deprecated features in use: `logging` capability and log messages (`src/server.ts:192`, `src/mcp-v7.1.ts:107-119`,
  `src/server.ts:310-316`); roots as a filesystem jail for roots-capable clients (`src/mcp-v7.1.ts:62-90`,
  `registry.ts:478-505`). No MCP sampling (the live driver calls the Anthropic SDK directly).
- The v8 plan already lists an elicitation fallback for hand-offs: `docs/specs/v8/roadmap.md` H1 ("Hosts without the
  card get an MRTR elicitation instead") and `docs/specs/v8/tasks.md` H1 (8.0, todo); MCP tasks for checkpoints are
  P4 (8.2).

---

## 8. Recommendations

Sizes: XS under an hour, S a day, M a few days, L a week or more.

### 8.1 R1. Upgrade to server/client/core 2.4.0 and node 2.1.2 — v8.0
- What: bump all four together (`core` can also be dropped as a direct dependency). This pulls
  `eventsource-parser` >= 3.0.8.
- Why: closes GHSA-f897 (no body or batch limit) for the loopback runner, the console host's `/mcp` and embedders;
  prerequisite for GHSA-46jr; cancellation of id 0 works; Windows `connectStdio` users get `PATHEXT`; Skills API.
- Files: `package.json:159-165`, `package-lock.json`; update the stale comment at `src/mcp-tasks.ts:171-174`.
- Size XS to S. Risk low: the trial passed everything [ran]. Check `@hono/node-server` 2.x and run the Windows and
  Linux CI before release.

### 8.2 R2. Close GHSA-46jr for real — v8.0
- What: the SDK's fix is `McpServer({maxToolInputElements})`, checked in `McpServer.validateToolInput`, which only the
  SDK's own `tools/call` handler calls [read: 2.4.0 `mcp-*.mjs`]. This server replaces that handler
  (`src/mcp-tasks.ts:158`) and calls `registered.executor` directly (`src/registry/registry.ts:285-291`), so the option
  would do nothing. Add the same element count before dispatch in `McpTaskManager.install`, with a limit above the
  largest legitimate input (`mouse_strokes` up to 200 strokes with paths, `run_steps` 30 steps, `fill_form`). Set
  `maxRequestBodySize` explicitly on `toNodeHandler` (`src/http.ts:24`, `src/run-console-host.ts:240`) and on
  `createMcpHandler` (`src/server.ts:415-419`).
- Why: one HTTP request can crash the server, which holds the desktop and the status card.
- Size S. Risk low. stdio is not affected.

### 8.3 R3. Return tasks only for work that should run in the background — v8.0
- What: change `shouldCreateTask` (`src/mcp-tasks.ts:95-100`). Remove `wait` (a sleep the agent asked for), and
  reconsider `snapshot`, `get_ui_tree`, `scrape`, `get_app_dictionary`, which usually finish in seconds and whose
  result the model needs at once.
- Why: Claude Code (v2.1.304+, declares the tasks extension) returns as soon as a task is created and "Claude keeps
  working"; the result comes later as a task notification. So today a `wait {duration: 3}` before a screenshot does not
  wait, and a UI tree arrives after the next action. [read: docs + code; not observed live]
- Files: `src/mcp-tasks.ts`, `test/mcp-2026.test.mjs` (uses `wait` as the task example, `:257-300`), the "v7.1 MCP
  behavior" paragraph in `AGENTS.md`.
- Size S. Risk low to medium: tasks-aware hosts change behaviour, which is the intent.

### 8.4 R4. Long waits for the person on hosts that background calls — v8.0 (decision needed for ask_person)
- Facts: Claude Code backgrounds any call still running after two minutes; Claude then keeps working. Progress resets
  only the idle timer (30 min stdio, 5 min HTTP). Claude Desktop has no Tasks support per the matrix. [read]
- `hand_off {wait_ms}`: return a task when the client declares the extension. Safe, because every mutating call
  already returns `handed_off` until Resume. Report "waiting for Resume" through the task's `statusMessage` (today a
  task drops `notify`, `src/mcp-tasks.ts:249`). Size S.
- `ask_person`: after two minutes Claude Code moves on while the question is still on the card, and may act on the
  desktop before the answer. Options: (a) while a question is open, refuse mutating desktop calls with a
  `waiting_for_answer` error and a `next_call`, as `hand_off` does; (b) prefer elicitation where the host supports it,
  since Claude Code does not background a call with an open elicitation dialog (R5); (c) document
  `CLAUDE_CODE_MCP_AUTO_BACKGROUND_MS=0` for desktop sessions. (a) plus (c) are small; (b) is R5.
- Keep the 20 s keep-alive for hosts without tasks.
- Files: `src/mcp-tasks.ts`, `src/session.ts:1078-1148`, `src/session/operator-control.ts`, `AGENTS.md`.
- Size M overall. Risk medium (behaviour change during a run).

### 8.5 R5. Elicitation fallback for ask_person and hand_off when there is no card — v8.0 (already planned as H1)
- What: when `ask_person` would return `no_card` (Linux by default, or `COMPUTER_USE_STATUS_CARD=false`), and the
  client supports form elicitation, ask through elicitation instead: on 2026-07-28 with `inputRequired.elicit` plus
  request state, as the approval path does (`src/registry/registry.ts:507-549`); on legacy with the request-associated
  `ctx.mcpReq.elicitInput`. Map fields: `text`/`longText` to string, `number` to number, `choice` to a titled enum,
  `checkbox` to boolean; the buttons to an enum or to accept/decline. `hand_off` gets a one-field "Done" form.
- Why: Linux users get questions answered in the host's own UI. Claude Code declares form and URL modes on 2026-07-28
  and on 2025-11-25 stdio [read]. The spec forbids secrets in form mode, which matches `ask_person`'s
  `asks_for_secret` rule.
- Related fix: the legacy approval callback uses `server.server.elicitInput` (`src/server.ts:234`), not tied to the
  request. On stateless legacy HTTP there may be no stream to carry it [inferred]; use `ctx.mcpReq.elicitInput`.
- Files: `src/session.ts` (ask/hand-off), `src/registry/registry.ts` (an `elicitPerson` on the request context),
  `src/server.ts:227-263`.
- Size M. Risk low to medium.

### 8.6 R6. Serve the bundled skills over MCP — v8.0
- What: load `skills/` once with `loadSkills` from `@modelcontextprotocol/server/ext/skills/node` and call
  `catalog.attach(server)` in `createComputerUseServer`. Add an opt-out such as `COMPUTER_USE_SKILLS=false`.
- Proof [ran]: all nine skills listed and valid, no warnings, 40 tools still listed; over stateless 2026-07-28 HTTP,
  `server/discover` advertises `io.modelcontextprotocol/skills: {directoryRead: true}`, `skills/list` returns them with
  digests, and `resources/read skill://computer-use/SKILL.md` returns the text. Probes:
  `upgrade/repo/probe/skills-probe.mjs`, `skills-modern.mjs`.
- Why: users stop copying folders by hand (AGENTS.md tells them to); skills update with the server; zero bytes in
  `tools/list`, so the 50,000-byte budget is untouched, and guidance could move out of tool descriptions later.
  Supported in Claude (web), Claude Code v2.1.331+ (public beta), VS Code Copilot.
- Caveats: `attach` is experimental and may change in a minor SDK release; `blender-sculpt` ships scripts, and Claude
  Code warns that "Skills can direct Claude to run code"; HTTP builds a server per request, so load once and attach
  per server.
- Files: `src/server.ts`, `package.json` (`skills` is already in `files`), `AGENTS.md`, README.
- Size S. Risk low.

### 8.7 R7. Run console: fix the person's messages in generic Apps hosts — v8.0; polish later
- What: give the View an app-only tool for the person's turn (`_meta.ui.visibility: ["app"]`, accepting `text` and
  `image`), or send `ui/message` so the text enters the chat as a user turn. Keep `run_say` model-facing and
  agent-only.
- Why: see the bug in section 5. In Claude Desktop the person's words are stored as the agent's.
- Later: `host-context-changed` (theme), `size-changed`, `ui/update-model-context` with the plan state.
- Files: `src/run-console.ts:575-588`, `src/agent-run.ts:774-860`, `src/run-console-host.ts:419-445`.
- Size S (fix), M (polish). Risk low.

### 8.8 R8. One source for the version — v8.0
- What: export `SERVER_INFO` and use it in `TasksExtensionTransport` (`src/mcp-tasks.ts:421-425`); set the client
  helper's version from `package.json` (`src/client.ts:173,180`).
- Why: the 8.0.0 bump must otherwise change two literals in two files.
- Size XS. Risk none.

### 8.9 R9. Server icon — v8.0, optional
- What: add `icons` to `SERVER_INFO` (SEP-973, already in 2025-11-25).
- Why: host UIs show it; it costs nothing in `tools/list`. Do not add per-tool icons: 503 bytes of headroom.
- Size XS. Risk none.

### 8.10 Later (8.1 or after)
- **R10** Throw `ResourceNotFoundError` (SEP-2164) for a missing filesystem resource (`src/resources.ts:199`). XS.
- **R11** Replace the custom Tasks bridge: SDK 2.3.0+ can serve `tasks/get` and `tasks/cancel` on 2026-07-28, and
  `tasks/update` can be registered as a custom method. That would delete `handleHttpTaskExtension`
  (`src/server.ts:447-514`) and `TasksExtensionTransport` (`src/mcp-tasks.ts:393-446`). Not prototyped. M, medium risk.
- **R12** Request state: shorten the TTL from 600 s toward the 120 s the Rust rollout uses; when unauthenticated the
  bind uses the client-supplied `clientInfo.name`; add verification with a previous key for rotation. XS to S.
- **R13** Events extension for live share: `live_events {since, wait_ms}` already behaves like `events/poll` with a
  cursor, and `events/stream` fits stdio. No Claude host supports Events yet (ChatGPT webhook, OpenCode push,
  fast-agent poll/push). Keep the live event shape close to Events (stable id, timestamp, cursor, a `truncated` flag).
  M to L. 8.2 or later.
- **R14** Deprecations (SEP-2577): stop adding uses of `logging` and roots; make `COMPUTER_USE_FS_ROOTS` the primary
  jail in docs. Removal is not possible before a revision released on or after 2027-07-28.
- **R15** Watch: `tools/call` result-shape redesign, progressive discovery, File Uploads (for console attachments),
  HTTP over stdio.

### 8.11 Not recommended
- **Resource links instead of inline images.** Claude Code shows tool images inline and saves the original file; a
  `resource_link` would cost the model its view of the screen in hosts that do not fetch links. The cache-only
  `computer://screenshot/latest` resource already exists for hosts that want it.
- **URL-mode elicitation.** No flow here leaves the desktop for a browser page; sign-in hand-offs happen in the app on
  screen.
- **The status card as an MCP App.** An App lives inside the chat window, which is behind the app being driven (and
  hidden by `prepare_display`); the native card is on top and excluded from capture. Claude Code does not render Apps.
- **Per-tool icons or more `_meta` per tool.** The default list is 503 bytes under budget.
- **MCP sampling.** Deprecated by SEP-2577.

---

## 9. Not confirmed
- That Claude Code declares the tasks extension on every 2026-07-28 `tools/call` to a stdio server, and that `wait`
  is backgrounded with this server in practice. The docs imply both; not observed live.
- Elicitation and Tasks support in Claude Desktop (the matrix lists Apps only).
- The run console `run_say` mislabel inside Claude Desktop (read from code; not run in that host).
- Legacy stateless HTTP delivery of `server.server.elicitInput` (inferred).
- `@hono/node-server` 2.x with this server; Windows and Linux on SDK 2.4.0.
- The SDK's maximum safe value for `maxToolInputElements` for `mouse_strokes`; needs a measurement of the largest real
  call.

## 10. Sources
- Versioning: https://modelcontextprotocol.io/specification/versioning
- Deprecated features: https://modelcontextprotocol.io/specification/2026-07-28/deprecated
- Draft changelog: https://modelcontextprotocol.io/specification/draft/changelog
- Roadmap: https://modelcontextprotocol.io/development/roadmap
- Release cycle: https://modelcontextprotocol.io/community/release-cycle
- 2027-03-30 release page: https://voting.modelcontextprotocol.io/p/releases/2027-03-30
- SEP index: https://modelcontextprotocol.io/seps/index
- Extensions overview: https://modelcontextprotocol.io/extensions/overview
- Tasks: https://modelcontextprotocol.io/extensions/tasks/overview
- Events: https://modelcontextprotocol.io/extensions/events/overview
- MCP Apps: https://modelcontextprotocol.io/extensions/apps/overview and
  https://github.com/modelcontextprotocol/ext-apps/blob/main/specification/2026-01-26/apps.mdx
- Client matrix (raw): https://github.com/modelcontextprotocol/modelcontextprotocol/blob/main/docs/extensions/client-matrix.mdx
- TS SDK releases: https://github.com/modelcontextprotocol/typescript-sdk/releases (v2.2.0, v2.3.0, v2.3.1, v2.4.0 and
  per-package tags)
- TS SDK advisories: https://github.com/modelcontextprotocol/typescript-sdk/security/advisories (GHSA-f897-62hf-6gxq,
  GHSA-46jr-4wx8-v453, GHSA-jm63-cq47-j5jp, GHSA-rvq5-wwqv-78pq, GHSA-6qxp-vccf-f47h, GHSA-6prh-2h8m-c8cw)
- ext-apps releases: https://github.com/modelcontextprotocol/ext-apps/releases
- rmcp releases and advisories: https://github.com/modelcontextprotocol/rust-sdk/releases,
  https://github.com/modelcontextprotocol/rust-sdk/security/advisories
- Claude Code MCP docs: https://code.claude.com/docs/en/mcp
- Claude changelog, elicitation GA: https://claude.com/changelog/mcp-elicitation
- Claude blog, 2026-11-24: https://claude.com/blog/skills-over-mcp-tasks-and-more
