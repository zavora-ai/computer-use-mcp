# v8: what is built, what the MCP upgrade offers, and the path to publishing 8.0.0

v8 has more built than the 2026-11-22 plan asked for. Half of it is already on main: record and replay, guide mode,
the sign-in hand-off, pointer paths and glide, step times, untrusted screen text and the `doctor` fixes. They went in
through PR #63, squashed as `9f52f29` on 2026-12-02 with CI green on all three systems. The other half is only on this
machine. Two commits were never pushed (`4610e1f`, `ask_person`; `a55f27d`, brush work, the Blender bridge and pens on
Windows and Linux). On top of them, about 730 changed lines and 1,000 new ones are uncommitted: `blender_state`,
checked strokes and the status-card keyboard fix. None of that local half has run in CI.

What stands between the branch and a strong 8.0.0 is mostly not feature work:
1. Land the local half.
2. Clear seven npm advisories in production dependencies (1 critical, 4 high). The fix is the SDK upgrade to 2.4.0,
   a lockfile refresh, and one input limit the SDK cannot apply for this server.
3. Fix five problems the code review found.
4. Run the new surface on macOS 27.3, Windows 11 and GNOME. Apple's new per-app automation grant ships in macOS
   27.3, which is due this month, and nothing in v8 has run on Windows or Linux.
5. Correct the docs and labels.
6. Publish.

There is no MCP 3.0. The spec is still 2026-07-28, which this server adopted in 7.1, and the next one is set for
2027-03-30. "3.x" is the Rust SDK's version line. The same generation in TypeScript is SDK 2.x, now at 2.4.0 against
the 2.0.0 this server pins. What it offers is security fixes and three things worth adopting:
- skills served over MCP at no cost to the tool list;
- a task policy that suits Claude Code's new backgrounding;
- an elicitation fallback when there is no status card.

I recommend freezing features now and releasing in about eight working days. The headline is the four
general features: checked replay, guide mode, the person's turn at sign-in, and questions on the card. Brush work and
the Blender bridge ship as labelled experimental opt-ins.

*Method and labels.* Written 2026-12-06 from the working tree of `fix/blender-direct-input` (HEAD `a55f27d` plus
uncommitted changes) and `origin/main` at `9f52f29`. Three passes ran in parallel, and their full notes are in
[`2026-12-06-v8-review-and-release-path-inputs/`](2026-12-06-v8-review-and-release-path-inputs/):
- a code and security review of the unmerged work (`code-review.md`, with its probe scripts in `probes/`);
- a check of every recommendation in the reviews and research since 2026-10-25 against the code
  (`needs-status.md`);
- research into the MCP spec and SDKs, including a trial upgrade to SDK 2.4.0 in a scratch copy (`mcp-research.md`).

I re-read the code behind each finding used below, and ran `npm audit --omit=dev` myself
(`npm-audit-2026-12-06.txt`). **Confirmed** means read in code or a primary source, or run. **Probed** means a script
in `probes/` reproduced it against mock natives. Claims about hosts (Claude Code, Claude Desktop) come from their docs
and were not observed live; they are marked.

## Where the code is

| Work | State | CI | Run live |
|---|---|---|---|
| Record and replay (`export_steps`, `expect`, `frame`, soft checks), guide mode, sign-in hand-off with `done_when`, 7.8.1 input fixes, `mouse_move {path}`, glide, step times, untrusted labels, `doctor` addon and grant checks, replay benchmark | **on main** (`9f52f29`, PR #63) | green on macOS, Windows, Linux (run 46934675308) | macOS only. Glide never watched; `done_when` against mock natives only |
| `ask_person` and the end-of-work card | local commit `4610e1f`, not pushed | never | macOS (the fish run). WPF and GTK cards never run |
| Stroke tools (`mouse_strokes`, `measure_capture`, `stroke_loop`), bridge v0.1 (`blender_view`, `blender_locate`, `blender_measure`), pens on Windows and Linux | local commit `a55f27d`, not pushed | never. CI has never compiled `native/src/pen.rs` | macOS, Blender 5.3. Pens never run off macOS |
| `blender_state`, `mouse_strokes {sculpt_check, sculpt_context}`, `stroke_loop {blender_depth}`, bridge v0.2 (six commands), the card keyboard fix, `skills/blender-sculpt`, `benchmarks/sculpt` | uncommitted | never | checked strokes on macOS (a turned view refused with 0 strokes sent; 1.177 mm of protected movement rejected and undone). Card fix: no live check |

Tests: `npm run build:ts`, `eslint src`, `tsc --noEmit` and `swiftc -typecheck` on the status card all pass. The full
suite gives 887 tests: 885 pass, 2 skipped, 0 fail (`full-suite-2026-12-06.txt`). The default `desktop` profile lists 40
tools in 49,489 bytes against a 50,000-byte budget; `full` lists 81 in 88,614 of 90,000.

Two leftover branches, `worktree-agent-a14e3926a849f8116` (`f07f40e`) and `worktree-agent-af67affb8630a3dbf`
(`b3ab578`), are earlier pieces of `a55f27d`. HEAD has everything they have, so both can go.

## The review of the v8 work

**What is good.** Every new tool reports through the 7.7 contract (`effect`, `route`, `hint`, `next_call`), and new
refusals sit in the one table in `src/session/contract.ts`. Person control holds:
- the card is out of every capture;
- the card shows every new state;
- Pause and Stop reach strokes and held keys.

The Blender bridge is sound:
- it listens on loopback only;
- its 256-bit token is compared in constant time;
- the server refuses a discovery file with the wrong owner or permissions;
- the new `state` and `stroke_probe` commands only read.

`measure_capture` keeps saved fields in memory and writes nothing. The docs state per OS what each feature gets. Test
coverage grew from 802 to 887.

**What is weak.**
- Nothing in v8 has run on Windows or Linux.
- The roadmap's task table still shows every row `todo`.
- The last two weeks of work went almost entirely into sculpting, which is experimental and narrow next to the
  roadmap's user evidence. That evidence is background mode, confirmations and observe-first, and none of those is
  started.

That is fine for 8.0 if the release leads with the general features and labels the sculpting tools experimental. It is
a reason to start 8.1 with background mode, as the 11-22 plan said.

### Findings to fix before release

| # | Finding | Where | Confirmed | Fix | Size |
|---|---|---|---|---|---|
| R1 | **A rolled-back checked stroke leaves a stray undo in the recording.** The rollback sends `cmd+z` through `dispatch`, which journals it, while the failed stroke is not journaled. `export_steps` then returns a lone undo that, replayed, undoes something else | `src/session.ts:715-717` | read; probed (`probe-sculpt-rollback.mjs`) | Send the undo without journaling it (`dispatchChecked`, or a journal opt-out) | XS |
| R2 | **An interrupted checked stroke says `ran: 0` after it changed the mesh.** A pause mid-gesture returns `sculpt_check_interrupted, ran: 0` with no reading | `src/session/input-handlers.ts:1018`, `:1054` | probed (`probe-abort.mjs`: button down, 3 moves, release, reply `ran: 0`) | Say the button was pressed; take a `probe.compare()` reading before the baseline is released (reads are allowed while paused) | S |
| R3 | **`ask_person`'s secret and button rules are easy to get around.** The secret check reads only a field's name and label, so a question titled "Enter your Apple ID password" with a field named `answer` passes, as do `Passwort`, `pwd` and `passw0rd`. The reserved-label pattern is anchored (`^…$`), so "Stop.", "Stop agent" and "Allow!" pass. Text on screen can therefore get the agent to ask for a password on the trusted card, or draw a "Stop." that stops nothing | `src/session/ask-card.ts:27`, `:29`, `:53`, `:72` | read; probed | Check `question` and `detail` too; normalise punctuation and digits; match reserved words anywhere in a label; add the misses as test cases | S |
| R4 | **The package ships a fixture that runs any Python dropped in a folder.** `skills/blender-sculpt/scripts/fixture.py` executes `$PROBE_DIR/cmd.py`; `launch.sh:9` still loads it beside the read-only bridge; `sculpt.mjs` still calls it. The server never loads it, but AGENTS.md says the bridge "replaces it" | `skills/blender-sculpt/scripts/` | read; `npm pack --dry-run` | Leave it out of `files`, and out of `launch.sh`; move the scripts' reads onto `blender_state` in 8.1 | XS |
| R5 | **The safety paths have no tests.** Accept, reject and rollback for `sculpt_check`, the `sculpt_context` guard, and `stroke_loop {blender_depth}` with its undo checks. `test/blender-sculpt-geometry.py` passes in Blender 5.3 but nothing runs it | `test/` | the probes show the paths work against a fake bridge | Turn `probe-loop*.mjs` and the rollback probe into tests; document the Blender test or add a script for it | S |
| R6 | While a refocus is pending, `strict` focus skips its off-screen-window error for one call | `src/session/focus.ts:123` | read | Keep the off-screen check before the refocus branch | XS |
| R7 | `measure_capture` checks that the target image exists before checking `COMPUTER_USE_FS_ROOTS`, so the error tells whether a file exists outside the roots | `src/session/measure-handlers.ts:289` | read | Check the roots first | XS |
| R8 | Any failed undo in `stroke_loop` now throws "Blender undo failed", including in non-Blender loops and after a pause, and the reply loses `rounds` | `src/session.ts:1258` | read | Only for `blender_depth`; keep `rounds` | XS |
| R9 | Any visible modifier, Mirror included, marks base reads as not current with a bare "modifiers" note, and checked strokes then refuse a sculpt with Mirror on. Neither is documented | `libexec/blender-bridge/computer_use_bridge.py:309`; `positionsNote` in `src/session/blender-handlers.ts` | read | Word the note; document it, or exempt Mirror | XS |

Smaller items:
- If starting a checked stroke takes longer than Blender's 8 s answer timeout, the leftover baseline blocks checked
  strokes for 120 s (`computer_use_bridge.py:660`). This needs a very large mesh: 1M vertices took 0.39 s.
- "Yes!" and "Yes?" get the same action id.

### The run console records the person's words as the agent's in other hosts

The console view sends what the person types as `run_say {role: 'user'}` (`src/run-console.ts:583`). Since 7.6.1,
`run_say` deliberately ignores `role` and records an agent turn (`src/agent-run.ts:774-786`), so that a model cannot
plant a "user" instruction. Only the bundled console host intercepts the call (`src/run-console-host.ts:419-445`). In
any other MCP Apps host, the person's message is stored as the agent's. Confirmed by reading; not run in a host. The
fix keeps the 7.6.1 protection: give the person's turns a tool with `visibility: ["app"]`, which the model never sees,
or send them with `ui/message`. Size S.

## The MCP upgrade: what is new and what to take

**Spec and SDK status** (sources in `mcp-research.md`):
- The current spec is 2026-07-28. The next is targeted for 2027-03-30 (moved from December), with no SEPs on its
  release page yet.
- Since July the protocol has grown through extensions:
  - Tasks (SEP-2663): Beta, headed for the core spec.
  - MCP Apps: stable.
  - Skills (SEP-2640): extension Beta.
  - Events (SEP-3415): extension Beta.
  - Server Cards (SEP-2127): Beta.
- SEP-2577 deprecates roots, sampling and logging. Nothing can be removed before a spec dated 2027-07-28 or later. The
  server uses roots and logging, not sampling.
- The TypeScript SDK went from 2.0.0 (2026-07-27) to 2.4.0 (2026-10-23), and `@modelcontextprotocol/node` to 2.1.2.

**What this server already has from the 2026-07-28 generation** (7.1):
- stateless requests with per-request identity and capabilities;
- `server/discover`;
- cache hints;
- sealed MRTR request state;
- `subscriptions/listen`;
- an opt-in tasks bridge;
- elicitation for approvals;
- `structuredContent` with output schemas;
- progress keep-alives;
- an MCP App for the run console.

It is ahead of most TypeScript servers. What it lacks is upkeep.

### Security: seven advisories in production dependencies

`npm audit --omit=dev` on today's lockfile reports 7 vulnerable packages: 1 critical, 4 high, 2 moderate.

| Package (installed) | Advisory | Reaches this server? |
|---|---|---|
| `@modelcontextprotocol/server` 2.0.0 | GHSA-46jr: one request inside the size limit can exhaust memory during validation (<2.3.0) | **Yes, and the upgrade alone does not fix it.** The SDK's fix (`maxToolInputElements`) runs inside its own `tools/call` handler. This server replaces that handler (`src/mcp-tasks.ts:158`) and calls the registry directly (`src/registry/registry.ts:285-291`). Needs its own element-count check |
| `@modelcontextprotocol/node` 2.0.0, `server` 2.0.0 | GHSA-f897: no limit on request body size or batch length (<2.1.0) | Yes over HTTP: `src/http.ts:24`, the console host's `/mcp`, and any host embedding `createComputerUseHttpHandler`. Set `maxRequestBodySize` too |
| `@modelcontextprotocol/server` 2.0.0 | GHSA-jm63 (shared transport cross-talk), GHSA-rvq5 (bearer auth audience) | No: one server per request already; the bearer helper is unused |
| `@modelcontextprotocol/client` 2.0.0 | GHSA-6prh (cross-origin redirects re-send headers), GHSA-6qxp (OAuth credentials to a server-chosen authorization server) | Not in the server's own paths: the client is used in-process and over stdio |
| `cross-spawn` 7.0.6 (via the client) | Three Windows command and argument injection advisories (critical) | **For embedders**: the public `connectStdio` (`src/client.ts:171`, used by `src/isolated-worker.ts`) spawns through it, so a Windows host that passes a batch file or a crafted path is exposed |
| `zod` 4.3.6 | GHSA-mrhx: memory exhaustion on oversized constrained collections (<4.6.6) | Yes: every tool's arguments are validated with zod |
| `hono` 4.13.3, `@hono/node-server` 1.19.17 | Path decoding, mount and parser advisories | Mostly no (no `serveStatic`, no mounts), but they are in the HTTP path |

Every fixed version is inside the ranges the SDK already declares:
- `cross-spawn ^7.0.5` allows 7.1.2;
- `zod ^4.2.0` allows 4.6.7;
- `hono ^4.11.4` allows 4.13.23;
- `@hono/node-server ^1.19.9||^2.1.3` allows 2.1.11.

So the SDK bump and a lockfile refresh should clear them all; confirm with `npm audit` after.

The trial upgrade to server/client/core 2.4.0 and node 2.1.2 type-checked cleanly. The full suite matched the 2.0.0
baseline (885 pass, 2 skipped, 0 fail). The default list stays at 40 tools and 49,497 bytes. Not tried: Windows and
Linux on 2.4.0, and `@hono/node-server` 2.x.

### Adopt in 8.0

| # | Change | Why it matters here | Where | Size |
|---|---|---|---|---|
| M1 | Upgrade to server/client/core 2.4.0, node 2.1.2; refresh the lockfile; pin `zod` to ^4.6.6 | Clears the advisories above; brings cancellation of request id 0, `PATHEXT` for Windows stdio, SDK-served `tasks/get` | `package.json:159-165`, `package-lock.json` | XS |
| M2 | An element-count limit in `McpTaskManager.install`, and `maxRequestBodySize` on `toNodeHandler` and `createMcpHandler` | Closes GHSA-46jr and GHSA-f897 for real, since this server bypasses the SDK's own check | `src/mcp-tasks.ts:158`, `src/http.ts:24`, the console host | S |
| M3 | One source for the version | `'7.8.0'` is hard-coded in `src/server.ts:442` and `src/mcp-tasks.ts:422`, besides `package.json` and `mcp-server.toml` | read from `package.json` at build | XS |
| M4 | Create tasks only for real background work | Claude Code now keeps working when a server returns a task (docs, v2.1.304+; not observed live). `shouldCreateTask` returns one for `wait` of 2 s or more (`src/mcp-tasks.ts:96`), so on Claude Code `wait` no longer waits. Keep tasks for `scrape`, `get_ui_tree`, `get_app_dictionary` and `snapshot {use_vision}`; drop `wait` | `src/mcp-tasks.ts:95-100`, `test/mcp-2026.test.mjs` | XS |
| M5 | Decide what a backgrounded `ask_person` means | Claude Code moves any call still running after 2 minutes to the background (docs; not observed live). `ask_person` waits up to 30 min, and `hand_off {wait_ms}` up to 10, so the agent may carry on acting while the person has not answered. `hand_off` is already safe: mutations return `handed_off` until Resume. Recommended: refuse mutations while a question is showing, with a new `waiting_for_answer` refusal, and say so on the card | `src/session/operator-control.ts`, `src/session/contract.ts` | S |
| M6 | Serve `skills/` over MCP (the Skills extension, `loadSkills` and `attach` in SDK 2.4.0) | The nine skills reach a host without the person copying folders, at zero bytes added to the tool list. Prototyped in the trial copy: all nine listed and valid, in-process and over stateless HTTP. Supported in Claude, Claude Code v2.1.331+ and VS Code Copilot (docs). `attach` is marked experimental, so label it so | `src/server.ts`, a skills resource provider | S |
| M7 | Fix the run console's user turns (above) | Correct behaviour in every MCP Apps host, not only the bundled one | `src/run-console.ts`, `src/agent-run.ts` | S |

### Soon after (8.1), and what not to do

**For 8.1:**
- An **elicitation fallback** for `ask_person` and `hand_off` when there is no card. That is Linux by default, and
  roadmap H1 already plans it. It can reuse the approval path's `inputRequired.elicit` (`src/registry/registry.ts:507-549`).
  At the same time, move the legacy approval call (`src/server.ts:234`) to the request-tied `ctx.mcpReq.elicitInput`.
  Size M.
- Replace the hand-written tasks bridge with the SDK's handlers (M).
- Shorten the request-state TTL from 600 s to the Rust rollout's 120 s, and add key rotation.
- Return `ResourceNotFoundError` for missing files (`src/resources.ts:199`).
- Map live share onto the Events extension once a Claude host supports it.
- Add no new uses of roots or logging.

**Not worth doing:**
- Resource links in place of inline images: Claude Code shows tool images inline.
- URL-mode elicitation: no flow here needs a web page.
- The status card as an MCP App: the chat window is hidden while the agent drives other apps.
- Per-tool icons: there are about 500 bytes of headroom.
- Sampling: deprecated.

## The 8.0 feature table

Every feature 8.0 ships is built, so this table is mostly about verification, not building. Priorities:
- **P0**: in 8.0 and in the headline, or blocking the release.
- **P1 experimental**: in 8.0 behind an opt-in, labelled experimental.
- **P1 add**: small; goes in if the P0 rows are on track.
- **P2**: only if there is time.
- **8.1 / 8.2**: later.

Code status: **main** (merged, `9f52f29`), **local** (committed, not pushed), **uncommitted**, **not started**.

### Features

| # | Feature | Priority | Code | Verified | Left to do |
|---|---|---|---|---|---|
| F1 | Record and replay: `export_steps`, `expect` per step, `frame`, soft checks, step times | P0 headline | main | Live on macOS (Calculator, TextEdit, Blender; replays 8x and 27x faster with no model call). `text` checks are macOS only | Run on Windows and Linux (`changed` and `window` checks) |
| F2 | Guide mode: `guide` profile, `guide-me` prompt, `agent_pointer {text, label, nth, region}` | P0 headline | main | `agent_pointer {text}` live on macOS. A whole guided lesson never run. `text` pointing is macOS only | One guided lesson end to end; Windows and Linux with coordinates |
| F3 | The person's turn at sign-in and 2FA (on by default); `hand_off`; `done_when` | P0 headline | main | `hand_off` live on macOS. Detection on a real sign-in page is unit-tested only; `done_when` against mock natives only | Live check on a real sign-in page; Windows and Linux |
| F4 | `ask_person` and the end-of-work card | P0 headline | local (`4610e1f`); keyboard fix uncommitted | Live on macOS (fish run). Keyboard fix not checked live. WPF and GTK cards never run | R3 (secret and button rules); M5 (no actions while a question shows); live keyboard check; Windows and Linux cards |
| F5 | Pointer motion: `mouse_move {path, duration_ms}`, `COMPUTER_USE_POINTER_MOTION=glide` | P0 | main | Path used live once (fish run). Glide never watched | Watch a glide take; keep glide off by default |
| F6 | Screen content labelled untrusted (OCR, accessibility reads, captures) | P0 | main | Unit tests | None |
| F7 | `doctor`: addon version check, stale-grant fix, macOS 27.3 grant advice | P0 | main (advice only) | Unit tests. Not run on 27.3 | Run on the 27.3 beta; refuse input to an app the person did not choose, naming it (17a) |
| F8 | 7.8.1 input: modifiers as keys, `hold_keys`, `key_presses`, macOS pen, keypad, pointer in captures, `hold_key` down/up, card moves aside | P0 | main | Live on macOS in Blender. Windows card move-aside never run | Windows and Linux run |
| E1 | Brush work: `mouse_strokes`, `measure_capture`, `stroke_loop` (`COMPUTER_USE_STROKES=true`) | P1 experimental | local (`a55f27d`) | Live on macOS in Blender 5.3. `measure_capture` and `stroke_loop` are macOS only | First CI run; fix the byte figure in AGENTS.md |
| E2 | Blender bridge: `blender_view`, `blender_locate`, `blender_measure`, `blender_state` (`COMPUTER_USE_BLENDER=true`) | P1 experimental | v0.1 local; `blender_state` and v0.2 uncommitted | Live on macOS. Retina, Windows and Linux not run | R4 (fixture out of the package); R9 (Mirror note); CHANGELOG entries |
| E3 | Checked strokes: `mouse_strokes {sculpt_check, sculpt_context}`, `stroke_loop {blender_depth}` | P1 experimental | uncommitted | Live on macOS, three trials: a turned view refused with 0 strokes sent, and 1.177 mm of protected movement undone. Exact Multires restore fails the independent judge | R1, R2, R5 (tests for the safety paths) |
| E4 | Pen pressure on Windows and Linux | P1 experimental | local (`a55f27d`) | Never compiled by CI, never run | First CI compile; release notes say "written, not run" |
| A1 | Skills served over MCP (M6) | P1 add | not started (prototyped in a scratch copy) | Trial: all nine skills listed in-process and over HTTP, 0 tool-list bytes | S |
| A2 | Run console records the person's turns correctly in any MCP Apps host (M7) | P1 add | not started | n/a | S |
| A3 | Scroll direction decided and pinned with a test (row 14) | P1 add | not started | Seen inverted twice in Blender | XS |
| A4 | Audit records carry principal, session and client (row 26) | P1 add | not started | AGENTS.md already claims it | XS |
| A5 | `get_tool_guide` sends Blender work to Blender's own MCP (row 33) | P1 add | not started | n/a | XS |
| A6 | OCR retries in tiles when a whole-window read misses (29c) | P2 | partial | The fish run's wrong "General" and "V Mesh" were misses | S |
| A7 | Linux keeps the display awake (row 27) | P2 | not started | n/a | S |

### Release work

All seven rows are P0 and none is started.

| # | Work | Code | Size |
|---|---|---|---|
| W1 | Land the local half: commits, push, a second PR, CI on three systems | not started | XS |
| W2 | Security: SDK 2.4.0 and node 2.1.2, lockfile refresh, input-element and body-size limits (M1, M2); `npm audit --omit=dev` at 0 | not started (the trial upgrade passes 885 of 885) | S |
| W3 | Review fixes R1-R9, each with a test | not started | S |
| W4 | Run the new surface on Windows 11 and GNOME 46 (row 16) | not started; no VMs | M |
| W5 | macOS 27.3 run and the per-app refusal (17a) | advice done | S |
| W6 | No task for `wait` (M4); one version source (M3) | not started | XS |
| W7 | Docs, labels, release notes, version bump, the two CI fixes, staged publish (row 19) | not started | S |

### Later

- **8.1:**
  - background mode;
  - `observe` and element refs;
  - confirm before acting;
  - Windows OCR;
  - secret fields hidden in captures;
  - an elicitation fallback when there is no card;
  - `mouse_drag` in `desktop`;
  - drag and drop;
  - touch;
  - hand-off to another agent;
  - the full `doctor`;
  - a screen recorder and the pointer in recordings;
  - `click_menu`, `type {check}`, `read_tooltips` and glide per app;
  - replay pacing and detour pruning;
  - the Blender scripts moved off the fixture.
- **8.2:** task trees and prompted recording.

## The v8.0 musts, now

From the 2026-11-22 plan's fourteen musts, eleven are done and on main: rows 1-5, 7, 8, 15, 17, 18 and 25. Open:

| Row | What | State |
|---|---|---|
| 16 | Run the v8 surface on Windows 11 and GNOME 46 | Not started. Since the plan, the list grew: `ask_person` on the WPF and GTK cards, pens, `mouse_strokes`, the bridge's window-frame conversion. UTM is installed and has no VMs |
| 17a | macOS 27.3's System & App Protection Override | The advice text is done (`src/session/doctor.ts:40-51`, `src/session/contract.ts:277`). Not run on 27.3. Input to an app the person did not choose is not refused by name. 27.3 is at beta 3, with the final release expected in December ([9to5Mac](https://9to5mac.com/2026/11/16/macos-27-3-includes-new-privacy-controls-for-full-disk-access-and-more/), [Macworld](https://www.macworld.com/article/3280195/macos-27-3-increases-security-with-changes-to-full-disk-access.html)) |
| 19 | The release | `package.json:3` and `mcp-server.toml:3` say 7.8.0. `CHANGELOG.md:324` still calls 7.8.0 unreleased (it was published 2026-10-26, tag `v7.8.0`), and `:271` keeps 7.8.1 as its own release. Two commits are unpushed |

Shoulds worth taking because they are under a day each:
- **Row 14, scroll direction.** Two reviews saw it inverted in Blender. Decide what "up" means and pin it with a test.
- **Row 26, audit identity.** `src/session.ts:767-785` writes no principal, session or client, though AGENTS.md says
  `COMPUTER_USE_PRINCIPAL_ID` labels audit records.
- **Row 33, routing.** The Blender entry in `src/session/tool-guide.ts:155-159` does not point to Blender's own MCP
  server.

Leave for 8.1:
- rows 20 (Windows OCR), 21 and 21a (confirmations, hidden secret fields), 22 and 23 (observe, refs, `mouse_drag` in
  `desktop`, which the byte budget cannot take anyway), 24 and 29 (recorder, pointer in recordings);
- the fish run's needs 5-8: `click_menu`, `type {check}`, glide per target, `read_tooltips`.

## The path to 8.0.0

Eight working days if the VMs build without trouble, with step 4 overlapping steps 2 and 3. Every step ends in
something checkable.

### 1. Land what is built (half a day)

- Commit the uncommitted work in three commits:
  1. the card keyboard fix;
  2. `blender_state` with checked strokes and bridge v0.2;
  3. the `blender-sculpt` skill, benchmarks and the 11-28 reviews.
- Move `scored-meshes.zip` (20 MB, `docs/reviews/2026-11-28-verified-sculpting-inputs/`) to a release asset and link
  it, rather than committing it. The README line added today links to that review, so the review has to be committed
  for the link to work.
- Leave `reports/` and `research_notes/` out unless you want them; they are deep-research output, not reviews.
- Push, and open "v8.0, part 2" against main. CI then compiles the pens and runs `ask_person` and the stroke tools'
  unit tests on Windows and Linux for the first time.
- Delete the two leftover worktree branches.

**Done when** CI is green on the PR.

### 2. Harden (two days)

- M1 to M4: the SDK upgrade, the lockfile refresh, the input limits, one version source, and the task policy.
  **Done when** `npm audit --omit=dev` reports 0, and a test sends an oversized `tools/call` and gets an error rather
  than an allocation.
- R1 to R9, each with a test. R3's misses become test cases.
- R4: take `fixture.py` out of the package and out of `launch.sh`.
- M5 (refuse mutations while a question shows), M7 (console user turns), and rows 14, 26 and 33.
- M6 (skills over MCP), if you agree it belongs in 8.0. It costs no tool-list bytes.

### 3. Verify on the three systems (three to four days, partly waiting)

- **macOS 26.2, this Mac.** A short live list, written as a script under `scripts/` so it can be run again:
  - the card keyboard fix: a question with a text field, then a key that must reach TextEdit;
  - the end-of-work card;
  - a glide take a person can follow;
  - the replay benchmark again on a quiet desktop;
  - `ask_person` after the M5 change.
- **macOS 27.3.** Run beta 3 or the release candidate in a VM, or on a spare Mac. Grant the host System & App
  Protection Override for TextEdit and not Notes, then record what input to Notes does. Make `doctor` and the refusal
  name the grant and the app. If the final ships before release day, run it again on the final. Do not hold the
  release for the final if the beta behaves.
- **Windows 11 ARM and Ubuntu 24.04 (GNOME 46) in UTM**, as `docs/TESTING-IN-UTM.md` describes. This needs a
  Windows 11 ARM image download, about 5 GB, and an Ubuntu image; that download is yours to approve. Run the row-16
  list:
  - the input fixes;
  - the card's move-aside;
  - `ask_person` on the WPF and GTK cards;
  - the hand-off;
  - replay with `changed` and `window` checks;
  - guide with coordinates;
  - pens (`pen_unavailable` where the OS cannot make one).

  Fix what breaks, and write each system's result into the release notes.
- **If the VMs cannot be built in time**, ship anyway and say so per feature, as AGENTS.md already does for pens:
  "written, not yet run on Windows or Linux". Windows appears in 48% of Codex's computer-use issue titles (the gaps
  review), though, so Windows is the one to insist on.

### 4. Docs and labels (one day, alongside 3)

**CHANGELOG:**
- 7.8.0 is dated 2026-10-26.
- 7.8.1 folds into 8.0.0.
- Add `blender_state`, `sculpt_check`/`sculpt_context`, `blender_depth`, `benchmarks/sculpt` in the package, the SDK
  upgrade and the advisories.
- The bridge has four tools and six commands (not three and four, `CHANGELOG.md:96`).
- Rewrite the headline to lead with replay, guide, the hand-off and `ask_person`.

**Release notes:**
- `docs/releases/v8.0.0.md`, in your voice, with a plain title and no repeated H1.
- `docs/releases/v7.8.0.md`, from the GitHub release text, which was never committed.

**Specs:**
- `docs/specs/v8/tasks.md`: mark A5 and H1 done, and H3, P2, P3, A6 and X2 partial. Add rows for guide mode,
  `ask_person`, path and glide, step times, the stroke tools, the bridge, checked strokes and pens. Move the rest to
  8.1 and 8.2.
- `roadmap.md`: fix the status line ("Nothing is built yet", `:3-4`), the old `hand_off` signature (`:142`), the 8.0
  contents (`:418-434`), and the Blender bridge listed as out of scope (`:857`).

**AGENTS.md and the rest:**
- "Current surface (8.0.0)" (`:18`).
- Six bridge commands (`:1432`, `src/session/blender-handlers.ts:12`).
- The stroke tools add about 31,000 bytes, not 28,000 (`:73`, `:312`).
- The README's "What's new".
- `mcp-server.toml`: `version` and `sdk_version`.
- `skills/blender-sculpt/SKILL.md`: the benchmarks now ship in the package.

### 5. Publish (half a day, plus npm approval)

**Fix the CI first:**
- The native staging step still reads the deleted `NPM_NATIVE_STAGE_TOKEN` (`.github/workflows/ci.yml:569`) and works
  only because an empty token falls through to OIDC. Set `NODE_AUTH_TOKEN: ''`, as the main step does at `:609`.
- "Install packed tarball — Node current" resolved to a Node 27 alpha on the PR #63 run and failed
  (`v27.0.0-alpha.0.1.1`, run 45010092793). Point it at the latest stable release.

**Then publish:**
1. `npm version 8.0.0`, which syncs the six platform packages through `prepare:packages --sync-only`.
2. Merge, and tag `v8.0.0` on the merge commit.
3. Approve the staged main and six natives.
4. Start it with `npx --yes @zavora-ai/computer-use-mcp` on all three systems.
5. Write the GitHub release in your voice.

**Done when** npm `latest` is 8.0.0 with provenance on the tagged commit, and the three `npx` starts reach `tools/list`.

## What makes it a strong 8.0

Four features no other desktop server has together:
1. Replay that checks each step against the screen and stops where it differs, with no model turn for a step that
   passes. Measured: 8x and 27x faster than the model on two tasks (`docs/EFFICIENCY.md`).
2. A guide mode that points and explains and acts on nothing.
3. A server that refuses to type into a sign-in screen and hands the person their turn.
4. Questions answered on the card, without switching apps.

Add a clean security audit, the current MCP SDK and skills served over MCP, and it is an upgrade with a clear story.
The sculpting work is the showcase: experimental, opt-in, honestly measured. It is not the headline.

## Decisions for you

1. **Freeze features for 8.0** at what is built, plus the hardening above. Recommended.
2. **Build the Windows and Linux VMs** (the Windows image download is yours to approve), or ship with "not yet run"
   notes. Recommended: build them, Windows at least.
3. **macOS 27.3:** test the beta now, and do not wait for the final. Recommended.
4. **`ask_person` while backgrounded:** refuse mutations while a question shows (M5). Recommended.
5. **Skills over MCP in 8.0**, labelled experimental (M6). Recommended.
6. **Carried from 11-22, all to 8.1:** glide stays off by default; the recorder and the pointer in recordings wait.
7. **`scored-meshes.zip`** as a release asset rather than in git. Recommended.
8. **The sculpt scripts' fixture:** out of the package now; the scripts move to `blender_state` in 8.1. Recommended.

## Status after the build (2026-12-06, later)

James asked for everything in the 8.0 table to be built and tested on a Mac, with the release runs after, and for
7.8.1 to be folded into 8.0.0. Done in the working tree of `fix/blender-direct-input` (nothing committed):

| Row | What was done | Tested |
|---|---|---|
| M1, M2 | SDK 2.4.0 / node 2.1.2, zod 4.6, lockfile refreshed: `npm audit --omit=dev` 0 (was 7). An element limit of 300,000 in the registry's executor; HTTP bodies stop at 4 MiB in the wrapper (a bounded read), the SDK handler and both Node adapters | `test/v8.0-mcp-upgrade.test.mjs`; live: `dist/http.js` answers a 5 MB body 413 |
| M3, M4 | `src/version.ts` reads `package.json`; `wait` is never a task | `test/v8.0-mcp-upgrade.test.mjs`, `test/mcp-2026.test.mjs` |
| M5 | `waiting_for_answer` while a question shows | unit; live: a key during a question was refused, and after the answer the keys reached TextEdit |
| M6 | Skills over MCP (`src/skills.ts`), `COMPUTER_USE_SKILLS=false` | unit; live over stdio: nine skills, 40 tools |
| M7 | `run_message` with a view-only key | `test/agent-run-console.test.mjs` |
| R1-R9 | All nine, plus the bridge baseline (30 s untouched is abandoned) and unique button ids | `test/v8.0-checked-strokes.test.mjs` (six tests on a fake bridge), `test/v8.0-ask-card.test.mjs`, `test/session-focus.test.mjs`, `test/v7.7-contract.test.mjs`; `npm run test:blender` (real Blender, background) |
| A3 | Scroll: macOS flipped to CoreGraphics' signs; the sculpt harness's zoom-out updated | unit; live in TextEdit (1 → 9 → 1) and Safari horizontally (0 → 4 → 0) |
| A4 | Audit identity | unit |
| A5 | `get_tool_guide` routes to an app's own MCP server | — |
| A6 | OCR tile retry | unit |
| A7 | Linux keep-awake through the session bus | compiled against zbus 5; not run on Linux |
| 17a | `possible_cause` on macOS 27.3 | unit; not run on 27.3 |
| New | A replay is aimed at the recorded window (`run_steps {target_title}`, written by `export_steps`): found live, when the person's own TextEdit window was larger | unit; live replay passed |
| New | The sign-in check counts the focused field only when the target app is in front: another app in front with a plain field focused stopped the check before it looked at the sign-in window | unit (fails without the fix); live: a click into a Safari password field, then `type`, was refused on the protected field |
| Docs | CHANGELOG (7.8.1 folded into 8.0.0, 7.8.0 dated), AGENTS.md, README, `docs/specs/v8/tasks.md` and `roadmap.md`, `mcp-server.toml`, `docs/releases/v7.8.0.md` and a draft `v8.0.0.md`; "7.8.1" relabelled 8.0 in code, tests (three files renamed) and skills | `test/v7.7-doc-counts.test.mjs` |

Live checks (`scripts/live-v8-mac.mjs`, macOS 26.2, the addon built from this checkout) all passed:
- doctor;
- skills over stdio;
- the HTTP 413;
- scroll, both axes;
- glide and paths;
- replay;
- the overlay pointer;
- the sign-in refusal in Safari;
- the card's keyboard with a person answering;
- the Blender bridge live.

Left for the release runs: Windows 11 and GNOME 46 (R1 in `tasks.md`), macOS 27.3 (R2), and the version, CI fixes, tag
and publish (R3).

## The rest of the roadmap in 8.0 (2026-12-06, later still)

James then asked for no 8.1: every v8 roadmap item in 8.0. Built in the same working tree, nothing committed. What each
does and how it was checked is in the CHANGELOG ("From the v8 roadmap") and `docs/specs/v8/tasks.md`; in short:

| Item | Tested |
|---|---|
| `observe`, refs, `stale_ref` (A1-A3); `drag_and_drop` (D1); confirmations (C); task trees (P); `click_menu`, `read_tooltips`, `type {check}`, glide per target | unit; live on macOS 2026-12-06 and 12-08: `observe_refs`, `drag_and_drop_finder`, `tree_replay`, `blender_menu_and_tooltips`, `confirm_card`. Label confirmations found a bug live (answering the card counted as a take-over); fixed 12-08, live rerun to do |
| `drop_files` (D2) | unit; the Swift drag source compiles and its errors and timeout were run; the drop itself not run |
| `record_screen` (R) | the recorder run live by its own tests; one 3 s display recording through the tool, the 1 s pause cut out |
| Background mode (B1, B2); an agent display (B3: Linux Xvfb, refused by name on macOS and Windows) | unit; B3 written, not run on Linux |
| Hand-off between agents (H2, H3); elicitation fallback (H1) | unit (two servers on one lock path; a fake form) |
| `touch` (T1, T2); Windows OCR (A4) | unit; written, not run on Windows or Linux |
| The full doctor (X1-X4) | unit; run from a terminal on this Mac |
| Password fields painted out (21a); replay pruning and pacing (18a); pointer in recordings (29) | unit; 21a live in Safari (`password_mask`, 2026-12-06); live checks for 18a and 29 (`replay_pacing`, `pointer_capturable`) written 2026-12-08, not run |
| Request state two minutes, key rotation; `ResourceNotFoundError` | unit |

**Not checked live, and why.** At 12:32 another macOS account took the screen by fast user switching and still held it
when the build finished. A session that does not hold the console captures and types into nothing the person sees, so
the live checks for the new tools (`observe` in Blender, a drag into Finder, a file into Mail, the confirm card, a tree
replay, background mode while the person types) wait until James is back on the screen. The doctor's new
`console_owner` check came from this: run from a terminal, it named the switch. The full test suite's run_script and
filesystem tests that use the real addon also fail for the same reason (`screen_locked`: "Another user has the
console").

Before then, the drag-source agent's test runs pressed the mouse twice over a Finder window of James's (`videos`; its
contents and modification time were unchanged) and moved the pointer, which the other account may have seen. My one
recording through `record_screen` was of the main display at 15:16; only its metadata was read before it was deleted.

**Then, at 18:45, the screen came back.** The tests that needed the console pass, and `scripts/live-v8-mac.mjs
--no-person` ran 19 checks at 19:31: 17 passed first time, and the two failures were real bugs, both fixed and passing on
the rerun. A ref clicked the centre of its control, and TextEdit's text area in a long document reaches far above the
window, so the click went off screen: a ref now clicks the visible part, and controls out of the window are not listed.
And the password mask looked for `AXSecureTextField`, while Safari's web password field is an `AXTextField` with the
secure subrole: it now takes either when the field is marked sensitive, and the field reads 0 brightness in a capture
against 247 with masking off. The full suite: 975 tests, 973 pass, 2 skipped. Still to run with a person:
`confirm_card`; and not yet run live on macOS: `drag_and_drop` inside an app, `click_menu` and `read_tooltips` in
Blender, label confirmations.

A further run (19:43–19:45) found a third bug: a call cut short by the person's take-over came back as `ocr_failed:
aborted` rather than `taken_over`; fixed, with a unit test. The run also found its own faults (Finder windows it left
open, Blender's splash screen), fixed in the script. James stopped the live checks at 19:45; `drag_and_drop` in Finder,
`click_menu` and `read_tooltips` in Blender, and the two confirmation checks wait for a clean run.
