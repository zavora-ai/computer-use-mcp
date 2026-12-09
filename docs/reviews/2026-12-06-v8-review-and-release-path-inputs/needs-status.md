# v8.0 needs: status on 2026-12-06

Cross-check of the reviews and research against the code in `computer-use-mcp`, working tree of `fix/blender-direct-input`
(HEAD `a55f27d` plus uncommitted changes). Read only; nothing in the repository was edited.

Method: read the documents named in the brief, then searched `src/`, `native/src/`, `libexec/`, `skills/`, `test/`
and `git diff`. Compared with `origin/main` through `git show origin/main:<path>`. Ran six test files against the
current `dist/` (built 2026-11-28 18:49 from the current sources; no rebuild): `v8.0-ask-card`, `session-focus`,
`v8.0-blender-bridge`, `v7.7-doc-counts`, `v7.6-tool-surface`, `v8.0-strokes-and-measures`: 76 pass, 0 fail.

## Where the code is

| Layer | What it holds |
|---|---|
| **On `origin/main`** (`9f52f29`, PR #63 squash) | 7.8.1 input fixes; record and replay (`export_steps`, `expect`, `frame`); guide mode; sign-in hand-off with `done_when`; `mouse_move {path}` and glide; step times; untrusted labels; `doctor` native-addon check and 27.3 advice; soft checks (18a); T4, T5, T6, T8; `scripts/bench-replay.mjs`. Budgets on main: desktop 48,000 / full 88,000 bytes |
| **Local commits, not pushed** (`origin/fix/blender-direct-input` is at `103ba32`) | `4610e1f` ask_person and the end-of-work card; `a55f27d` stroke tools (`mouse_strokes`, `measure_capture`, `stroke_loop`), the row cover planner, bridge v0.1 (`blender_view`, `blender_locate`, `blender_measure`), pens on Windows and Linux, progress keep-alive for long waits. Budgets raised to 50,000 / 90,000 (`test/v7.6-tool-surface.test.mjs:42,56`) |
| **Uncommitted** | `blender_state` and bridge v0.2 (`state`, `stroke_probe` commands, `surface: evaluated`, `collision_region`, topology revision); `mouse_strokes {sculpt_context, sculpt_check}`; `stroke_loop {blender_depth}`; the card keyboard fix; skill scripts partly moved to the bridge; README/AGENTS/CHANGELOG edits; `benchmarks/sculpt/`, the two 11-28 reviews, `reports/`, `research_notes/`, `test/blender-sculpt-geometry.py` |

None of the local or uncommitted work has run in CI. The pen code for Windows and Linux (`native/src/pen.rs:133+`) has
never been compiled by CI on those systems; the commit says "compiling" (the cross targets are installed locally).

## (a) The v8.0 musts (plan rows 1-19, 25)

Status words: **done** (code and a test), **partial**, **open**. "Main" means on `origin/main`.

| # | Must | Status | Where | Test | Main? | Live / platforms |
|---|---|---|---|---|---|---|
| 1 | Record and replay | done | `src/session/step-journal.ts:15-17`, `exportSteps`; `src/session.ts:909` (`offsets_ms`) | `test/v8.0-record-replay.test.mjs:54-225` (20) | yes | Live in Blender 5.3, macOS (CHANGELOG v8.0.0). `text` expects macOS only. Never run on Windows or Linux |
| 2 | Guide mode | done | `src/tool-catalog.ts:91`; `src/prompts.ts:95,142` | `test/v8.0-record-replay.test.mjs:243,259,421` | yes | `agent_pointer {text}` live on macOS. A full learner loop never run live. `text` pointing macOS only |
| 3 | Sign-in hand-off by default | done | `src/session/auth-wall.ts`; `src/session.ts:970` (`authWall`), `:1106` (`handOffTool`) | `test/v8.0-hand-off.test.mjs` (8) | yes | `hand_off` live on macOS; detection on a real sign-in page only unit-tested. Page-text check macOS only |
| 4 | Hand-off ends by itself (`done_when`) | done | `src/session.ts:224,1012,1033` | `test/v8.0-pointer-and-checks.test.mjs:167-227` | yes | Mock natives only |
| 5 | 7.8.1 input fixes | done | `native/src/keyboard.rs`, `native/src/mouse.rs`, `src/session/input-handlers.ts:66` | `test/v7.8.1-*.test.mjs` (30) | yes | Live in Blender, macOS. Windows card dodge never run on Windows (Blender review item 10) |
| 7 | `mouse_move {path, duration_ms}` | done | `src/session/input-handlers.ts:247` (`#movePath`) | `test/v8.0-pointer-and-checks.test.mjs:88-118` | yes | Used live in the fish run (08:22, a 600 ms glide closed the colour picker). Not run on Windows/Linux |
| 8 | Glide (`COMPUTER_USE_POINTER_MOTION`) | done | `src/session/input-handlers.ts:49,242` (`#approach`) | `test/v8.0-pointer-and-checks.test.mjs:56-80` | yes | Never watched live (plan step 3 still open). James's question "glide by default?" unanswered |
| 15 | Untrusted labels | done | `src/session/untrusted.ts:12-24` | `test/v8.0-pointer-and-checks.test.mjs:270,288` | yes | Unit only |
| 16 | Run the v8 surface on Windows 11 and GNOME 46 | **open** | `docs/TESTING-IN-UTM.md`; no record of a run in any review after 11-22 | none | n/a | Nothing in v8 has run on Windows or Linux. CI ran PR #63's unit suite only; local commits never ran in CI |
| 17 | `doctor` stale-grant text and addon check | done | `src/session/doctor.ts:47`; `src/native.ts:128` | `test/v8.0-pointer-and-checks.test.mjs:345-392` | yes | Unit only |
| 17a | macOS 27.3 split permission | partial | Advice: `src/session/doctor.ts:40-51`, `src/session/contract.ts:277` | `test/v8.0-pointer-and-checks.test.mjs:305` | yes | **Not run on 27.3.** No per-app refusal ("input to an app not chosen is refused by name") exists |
| 18 | Measured replay number | done | `scripts/bench-replay.mjs`; `docs/EFFICIENCY.md:26-39` | n/a | yes | macOS, three tasks. The donut take as a fourth task not run |
| 19 | The release | **open** | `package.json:3` and `mcp-server.toml:3` say 7.8.0; CHANGELOG still has `v7.8.1 (unreleased)` (`:271`) and `v7.8.0 (unreleased)` (`:324`) although tag `v7.8.0` exists | n/a | n/a | No v8.0.0 tag; staged publish of seven packages and `npx` on three systems not done. Two local commits are unpushed |
| 25 | Step times | done | `src/session.ts:1402` (`at_ms`, `ms`), `:909` (`started_at`, `offsets_ms`) | `test/v8.0-pointer-and-checks.test.mjs:249` | yes | Unit only |

**Musts still open: 16, 17a (the 27.3 run and the per-app refusal), 19.** Plus the work that became de facto 8.0
scope after the plan (ask_person, stroke tools, the bridge, pens) is not pushed, so it has had no CI run on any OS.

## (b) The shoulds, and which to pull into v8.0

| # | Should | Status | Where / evidence | Pull into 8.0? |
|---|---|---|---|---|
| 14 | Decide what `scroll {direction: "up"}` means | open | `src/session/input-handlers.ts:767,779` send `up` as a negative delta. Pinned only as a side effect (`test/v7.8.1-direct-input.test.mjs:81`). Seen twice now: zoomed out on "up" (11-22), zoomed in on "down" (fish 07:05) | **Yes**: XS; decide, pin with a test, maybe have `doctor` report natural scrolling (fish 9) |
| 18a | Pacing by `offsets_ms` and detour pruning | partial | Soft checks done on main (`soft_unmet`); pacing and pruning not started | No (S-M) |
| 20 | Windows OCR | open | `src/tool-catalog.ts:288` (`read_window_text: ['darwin']`) | No (M-L); say macOS-only clearly in the release notes |
| 21 | `confirm_action`, label confirmations | open | no match for `confirm_action` / `CONFIRM_LABELS` in `src/` | No (M) |
| 21a | Secret fields blurred in captures | open | no blur code in `screenshot-handlers.ts` / `agent-desktop-handlers.ts` | No (M) |
| 22 | `observe` and refs | open | no `observe` tool, no `stale_ref` | No (M) |
| 23 | `mouse_drag` in `desktop` | open | `src/tool-catalog.ts:194` (`ax`). Desktop is 49,489 of 50,000 bytes; mouse_drag adds about 1.9 KB | No, unless schemas are trimmed |
| 24 | `record_screen` on macOS | open | no match in `src/` or `libexec/` | No (M); James's question 2 unanswered |
| 26 | Audit identity (principal, session, client) | open | `src/session.ts:767-785` writes none; `COMPUTER_USE_PRINCIPAL_ID` only stripped (`src/session/spawn.ts:50`); AGENTS.md still says it labels records | **Yes**: XS, and AGENTS.md is wrong until it lands |
| 27 | Linux keep-awake | open | `native/src/session_state.rs:280-282` returns `false` | Maybe (S); AGENTS.md already says Linux does not hold it |
| 29 | Overlay pointer capturable by opt-in | open (stills only) | no `POINTER_CAPTURABLE` anywhere | No (S); James's question 4 unanswered |
| 29a | `agent_pointer` `nth`, `region`, window targeting | done | `src/session.ts:921`; `test/v8.0-record-replay.test.mjs:313` | main |
| 29b | `expect.match` and digit tolerance | done | `src/session/agent-desktop-handlers.ts` (`digitTolerant`); tests `:344,374` | main |
| 29c | Retry in tiles when a whole-window read misses | partial | `click_text {appeared}` and a band around recorded clicks; no tile retry | Maybe (S): the fish run's wrong "General" and "V Mesh" were OCR misses too |
| 29d | Step's own `expect` kept by export | done | `test/v8.0-record-replay.test.mjs:358` | main |
| 33 | Route to app MCP servers (skills, `get_tool_guide`) | partial | Route order in `src/instructions.ts:44`; `skills/blender-agent`; `src/session/tool-guide.ts:155-159` (Blender pattern) does not mention Blender's own MCP | Yes if trivial: one sentence in the tool guide |

Coulds that moved: **row 11 (pens on Windows and Linux)** is written (`native/src/pen.rs`,
`test/v8.0-pen-windows-linux.test.mjs`, 3 mock tests), local commit only, never run or CI-compiled on those systems.
Rows 9, 12, 13 not started (`native/src/keyboard.rs:214-226` still keeps one main key).

## (c) Raised from 2026-11-24 onward, unknown to the 11-22 plan

### The fish run's nine needs (`docs/reviews/2026-11-28-fish-sculpt-run.md`)

| # | Need | Status | Where | Test | Gaps |
|---|---|---|---|---|---|
| 1 | Card gives the keyboard back after a question | partial (uncommitted) | `libexec/macos-status-card.swift:418` (`giveKeyBack`: orderOut, orderFrontRegardless, activate frontmost); `src/session/focus.ts:33,158` (`refocusNext`); `src/session.ts:1088`; `src/session/ask-card.ts` (`takesKeyboard`) | `test/v8.0-ask-card.test.mjs:216` (server refocus), `:257` (Swift source regex), `test/session-focus.test.mjs:70` | **No live check.** The review's test (a field question, then a key that must reach Blender) has not been run. Windows and Linux cards not examined |
| 2 | `blender_state`, and scripts off the fixture | partial (uncommitted) | `src/blender-tools.ts:79`; `src/session/blender-handlers.ts:388`; add-on `state` `computer_use_bridge.py:506`, parts at `:332-436` | `test/v8.0-blender-bridge.test.mjs:532,550` (fake bridge); `test/blender-sculpt-geometry.py` (needs Blender; not in `npm test` or CI) | Covers brush name/type/size/strength/source/stroke method/texture/mapping/front faces, dyntopo on, symmetry, masks, modifiers, transforms, material slot face counts, UV bounds, paint target, areas and Properties tab. **Missing**: Dyntopo detail size, smooth shading, hidden state, zeroed-UV count. The fish-query coverage replay (realistic report, priority 1) not done. `launch.sh:9` still loads `fixture.py` beside the bridge; `sculpt.mjs:65-119` and `anatomy-run.mjs` still use `q()` (arbitrary Python), some for writes |
| 3 | Strokes know their view | partial (uncommitted) | `mouse_strokes {sculpt_context, sculpt_check}` (`src/registry/definitions.ts:280-282`; `src/session/input-handlers.ts:982-1056`); context hash covers window, region, object, view matrix, brush, geometry (`computer_use_bridge.py:506-546`) | bridge-level only (`v8.0-blender-bridge.test.mjs:546`); **no test drives the InputHandler path** | Live: rotated view refused with 0 strokes sent (`2026-11-28-verified-sculpting-inputs/control-results.json`). Only one stroke per call, left button, no held keys; not on `mouse_drag`; `stroke_loop` only through `blender_depth`. Needs `strokes` and `blender` opt-ins |
| 4 | Strokes say what they did (front/back), surface check | partial, redesigned (uncommitted) | `stroke_probe` (`computer_use_bridge.py:616`): intended vs protected displacement, signed along normals, start sample must hit the intended surface and be unobscured (`sculpt_target_missed`), `rollback` with restoration read | none for the input path | Live: 1.177 mm protected movement rejected and undone. Front/back split of `blender_measure {changed}` dropped in favour of regions. Ordinary multi-stroke batches still return `unverified`. No allowance for mirrored (symmetry) edits. Fixed topology only: Dyntopo refused (`sculpt_surface_stale`) |
| 5 | `click_menu` | open | no match in `src/` | none | — |
| 6 | `type {check}` | open | `type` schema has no `check` | none | Skill should tell scripts to use `expect: {text}` meanwhile |
| 7 | Glide per target or for Blender | open | glide is global only (`input-handlers.ts:49`) | none | — |
| 8 | `read_tooltips` | open | no match | none | `blender_state {parts: ['ui']}` now gives the Properties area, which helps |
| 9 | Smaller items | mostly open | Step cap kept at 30 (`definitions.ts:186`): intended, no change. Dev CLI (`computer-use-mcp call`): open, `package.json` bin has none. End card survives server exit: open (card closes with the pid). Scroll direction / natural-scroll report: open (row 14). `user_active` naming the input kind: open | none | Helper scripts now stop on `ok: false` / `stopped_at` (`skills/blender-sculpt/scripts/lib.mjs:39`, uncommitted) |
| skill | Nine Blender notes for `blender-direct` | open | Return-in-file-browser, Detail Flood Fill, magenta slots, paint colour source, centre line, Tiled mapping, Front Faces Only for thin bodies are absent from `skills/blender-direct/SKILL.md` (only "press inside the outline", `:276`) | — | — |

### Other newer items

| Source | Item | Status |
|---|---|---|
| 11-28 verified sculpting | Exact protected-surface restoration on Multires | **open**: controller passed at 0.0003 mm, independent judge failed at 0.0001 mm (protected 0.000134 mm). Live Multires refused before input; checkpoint route is a skill script (`skills/blender-sculpt/scripts/checked-snapshot.mjs`, untracked) |
| 11-28 verified sculpting | `stroke_loop {blender_depth}` with undo verification | done (uncommitted), `src/session.ts:1219-1275`, `stroke-loop.ts` `verifyUndo`; live: one press, 1.000 to 0.235 mm. No session-level unit test of the `blender_depth` branch |
| 11-28 verified sculpting | Trials are three single runs on macOS | The review itself says too small to show a quality advantage; artist baseline, full head, Retina, Windows, Linux not run |
| Realistic report, priority 2 | Change view between plan and dispatch; miss a rim; wrong object; reach-through | first three refuse before input (context hash, `sculpt_target_missed`); reach-through caught as protected movement in the same batch. Mirrored edits not allowed for. Undo exhaustion against Blender's real undo budget not tested |
| Realistic report, Multires | Reindexing with equal counts; local intersections; evaluated surface | done (uncommitted): topology CRC (`_topology`), `collision_region` (50k-face cap), `surface: evaluated`; pinned by `test/blender-sculpt-geometry.py` (four PASS lines, needs Blender, not in CI) |
| 11-26 brush tests | `stroke_loop` rows half a footprint apart | done in `a55f27d` (local), `stroke-loop.ts:250` (`coverField`); sim test in `v8.0-strokes-and-measures`; live 27-28 Nov on macOS |
| 11-25 limits research | M2 (stop a Grab drag on a measurement), M4 (model judges a sheet of views), M5 (scan targets, needs James's yes to download) | open; research, not v8.0 blockers |
| 11-24 anatomical head | Inner-edge detection; facing guard against atlas normals | open (research); `guard` exists generically |
| Competitive gaps report | Saved-file verification; a Krita retouch pilot; skip generic recording, selector repair and more click aliases | not v8.0 server work; a direction for 8.x |
| 11-22 Blender review, item 5 | A fresh server's user-active clock seeded from `HIDIdleTime` refuses within 4 s of another server's input | open (`native/src/activity.rs:473,527`) |
| 11-22 Blender review, item 8 | First click into a background Blender only activates it; `click` could say so | open |
| 10-25 gaps, P0-2 | `hand_off` parts not built: no capture block while a secure field is in front; no MRTR elicitation when there is no card | open (card-less hosts use `hand_off {action: "done"}`) |
| 10-25 gaps, P0-4 | Card and `control_status` say "Take-over off" when Input Monitoring is missing | open; only `doctor` reports the clock |
| 10-25 gaps, P1-9 | Ten tasks per platform, image-first against tree-first | partial: three macOS replay tasks |

## (d) Stale docs to fix

| Doc | Says | Should say |
|---|---|---|
| `docs/specs/v8/tasks.md` | every row `todo` | A5 done; H1 done (built as `hand_off {message, wait_ms, done_when, text, target_app, action}` with `sign_in_required` / `handed_off`, not `waiting_for_person`; no elicitation fallback); H3 partial (`ControlReason` has `handoff`, no lease holder); P2 partial (`export_steps`, `expect`, `frame`, `since`; no frozen or hashed nodes); P3 partial (replay without model turns; no `tree_mismatch`); A6 partial; X2 partial (stale-grant text, addon check, 27.3 grant); G1 in progress. Add rows for work it never listed: guide mode, ask_person and the end card, path moves and glide, step times, stroke tools, the bridge and `blender_state` / `sculpt_check`, pens on Windows and Linux |
| `docs/specs/v8/roadmap.md:3-4` | "proposed 2026-10-25 … Nothing is built yet" | Built for 8.0 as listed; X, A, C moved to shoulds or 8.1 (the plan's re-order) |
| `docs/specs/v8/roadmap.md:142` | `hand_off {to: "person", reason, done_when?, timeout_ms?}`, `waiting_for_person` | the built signature and refusal names |
| `docs/specs/v8/roadmap.md:418-434` | 8.0 = X, A, C, H1; `export_steps` grouped with task trees in 8.2 | the 8.0 that exists; add ask_person, stroke tools, bridge tools |
| `docs/specs/v8/roadmap.md:857-858` | "The Unreal and Blender bridges" are out of scope | a read-only Blender bridge ships (experimental, opt-in); say how it differs from the removed action bridges |
| `CHANGELOG.md:271`, `:324` | `v7.8.1 (unreleased)`, `v7.8.0 (unreleased)` | fold 7.8.1 into 8.0.0; 7.8.0 released 2026-10-26 (tag `v7.8.0`) |
| `CHANGELOG.md:94-108` | bridge "lists three tools", "takes four typed commands" | four tools, six commands; add entries for `blender_state`, `sculpt_check` / `sculpt_context`, `stroke_loop {blender_depth}`, `surface: evaluated`, `collision_region` (0 matches today) |
| `CHANGELOG.md:3-7` headline | record/replay, guide, hand-off only | add ask_person, brush tools, the bridge, pens |
| `AGENTS.md:18` | "Current surface (7.7.0)" | 8.0.0 |
| `AGENTS.md:1432` | "The add-on has four commands … (`status`, `view`, `locate`, `measure`)" | six, with `state` and `stroke_probe` |
| `AGENTS.md:73`, `:312` | strokes add "about 28,000 bytes" | about 31,000 now (measured from the current build: full 86,728 → 118,098 with `strokes: true`, same method); the bridge adds about 7,900 |
| `AGENTS.md` (`COMPUTER_USE_PRINCIPAL_ID`) | labels audit records | not true until row 26 lands |
| `mcp-server.toml:3` | `version = "7.8.0"` | 8.0.0 at release (bridge and live tools are not listed; consistent with opt-in tools) |
| `package.json:3` | 7.8.0 | 8.0.0 at release |
| `docs/reviews/2026-11-22-v8-release-plan.md` | rows 4, 7, 8, 25 "uncommitted"; 16 open | 1-5, 7, 8, 15, 17, 18, 25 are merged; add the newer scope |
| Counts | desktop 40 / 49,489, full 81 / 88,614 | consistent across AGENTS, README, CHANGELOG and the skill (`test/v7.7-doc-counts` passes). 511 bytes of desktop budget left |

## Open questions still unanswered (plan and roadmap)

Glide by default; the recorder in 8.0; the overlay pointer in recordings; the roadmap's four questions; and 11-25's
download permission for GNM and NIOSH targets. `tasks.md` G2 ("open questions answered and recorded") is `todo`.
