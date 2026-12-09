# v8 unmerged work: review (2026-12-06)

Scope: 4610e1f, a55f27d and the uncommitted tree. Nothing in the repo was changed. Probes are in this folder.

## Release checks

- `npm run build:ts`, `npx eslint src`, `npx tsc --noEmit -p .`: all exit 0.
- `node --test test/v8.0-*.test.mjs test/session-focus.test.mjs`: 133/133 pass. Full suite: 885 pass, 2 skipped, 0 fail.
- `swiftc -typecheck libexec/macos-status-card.swift`: clean.
- `test/blender-sculpt-geometry.py` passes in Blender 5.3 background, but no runner or CI calls it.
- `npm pack --dry-run`: 240 files, 1.8 MB. It now ships `benchmarks/sculpt` (7 files, 56 KB) and `skills/blender-sculpt/scripts/fixture.py` (see 4). No large new files.
- No blockers found.

## Findings

**1. Important: a rolled-back checked stroke leaves a lone `cmd+z` in the step journal.** `src/session.ts:715` sends the rollback undo through `dispatch`, which records it. The failed `mouse_strokes` is not recorded. Scenario: a stroke fails `sculpt_check`, rollback runs, then `export_steps` returns `[[["key","cmd+z"]]]`. Replaying that undoes some unrelated earlier action. Confirmed with `probe-sculpt-rollback.mjs`. Fix: send the undo through `dispatchChecked`, or keep it out of the journal.

**2. Important: an interrupted checked stroke reports `ran: 0` after it has changed the mesh.** `src/session/input-handlers.ts:1018` and `:1054`. If a pause or cancel lands mid-gesture, the button has already gone down and dragged. The reply is `sculpt_check_interrupted, ran: 0`. It takes no compare reading (allowed while paused), so nothing reports the movement. Confirmed with `probe-abort.mjs`: press, 3 drags, release, then `ran: 0`. A model will read `ran: 0` as "nothing happened", whatever the SKILL warns. Fix: report `pressed: true` and take a `probe.compare()` reading before release.

**3. Important: the `ask_person` secret and control-label rules are easy to get around.** `src/session/ask-card.ts:53` checks only a field's name and label. `:72` matches reserved labels exactly. These were accepted (probe run inline):
- question "Enter your Apple ID password to continue" with field `answer`;
- label "Passwort", name `pwd`, name `passw0rd`;
- buttons "Stop.", "Stop agent", "Allow!".

Scenario: text on screen gets the agent to ask for a password on the trusted card, or to show a "Stop." button that does not stop anything. AGENTS.md presents both rules as protections. Fix: run SECRET over the title, detail and labels. Normalise punctuation and match RESERVED words anywhere in a label. Nit: "Yes!" and "Yes?" both get id `yes` (`:74`).

**4. Important: the npm package ships a fixture that runs any Python dropped into a folder.** `skills/blender-sculpt/scripts/fixture.py` passes `$PROBE_DIR/cmd.py` to `exec`. The edited `launch.sh:9` still loads it next to the "read-only" bridge, and `sculpt.mjs` still uses `q()`. The server never loads it. Even so, it contradicts AGENTS.md ("this replaces it"), and any process that can write to the work folder gets code execution inside Blender. Fix: leave it out of `files`, or drop it from `launch.sh`.

**5. Important: the safety paths have no tests.** No test drives the accept, reject, rollback and `restored` logic of `mouse_strokes {sculpt_check}`, the `sculpt_context` guard, or `stroke_loop {blender_depth}` with its validation, `verifyUndo` and the new throwing `undo`. The two new bridge tests only cover `beginStroke` mapping and `loopDepth` cells. Against a fake bridge my probes (`probe-loop*.mjs`) show these paths work: convergence, undo with restore, `sculpt_restore_failed` on a bad undo. Turn them into tests.

**6. Nit: a stale baseline can block checked strokes for 120 s.** `computer_use_bridge.py:660`. Suppose `stroke_probe begin` takes longer than the 8 s ANSWER_TIMEOUT. The client gets `busy`, but the main thread finishes the job and stores the baseline. Nothing releases it, so every begin is refused for 120 s. Found by reading. It needs a very large mesh: a 1M-vertex group pass took 0.39 s. Fix: give `begin` a request id and drop baselines from dropped jobs.

**7. Nit: stroke_loop now throws "Blender undo failed" for every app.** `src/session.ts:1258`. Any failed undo now throws out of `runStrokeLoop`. That includes non-Blender `measure_capture` loops and a pause (which should read `paused_by_user`). The payload loses `rounds`.

**8. Nit: Multires and modifier lag notes.** `computer_use_bridge.py:309` marks base reads `current: false, lag: ["modifiers"]` whenever any visible modifier is present, Mirror included. `positionsNote` (`blender-handlers.ts:~615`) has no `modifiers` entry, so the note just says "...: modifiers." The same rule makes checked strokes refuse any sculpt with a Mirror modifier. That is undocumented.

**9. Nit: an existence check runs before the root check.** `measure-handlers.ts:289` (a55f27d) checks that `target.image` exists before `enforceFsRoots` (`:292`). The different errors therefore reveal whether a file exists outside `COMPUTER_USE_FS_ROOTS`.

## Docs that disagree with the code

- AGENTS.md:1432 still says "four commands (`status`, `view`, `locate`, `measure`)"; the add-on now has six. `blender-handlers.ts:12` says the same.
- CHANGELOG has no entries for `blender_state`, `mouse_strokes {sculpt_check, sculpt_context}`, `stroke_loop {blender_depth}`, `surface`/`collision_region`, or `benchmarks/sculpt` joining the package. CHANGELOG:96 still says "three tools".
- AGENTS.md:312 says strokes add "about 28,000 bytes". I measured 31,371 (difference in listTools JSON).
- SKILL.md says to use "the source checkout's `benchmarks/sculpt`", yet package.json now ships it.
- The new README link points at the untracked `docs/reviews/2026-11-28-verified-sculpting.md`, which links a 21 MB `scored-meshes.zip`. Commit it (or host it elsewhere) before the link goes live.
- `stroke-loop.ts:549`: `requireAllCells` and `verifyUndo` sit under `guard`'s doc comment.

## Areas reviewed with nothing serious found

- **Bridge.** Loopback bind on port 0, 256-bit token compared with `hmac.compare_digest`, discovery file 0600 created with O_EXCL. The server refuses files with the wrong owner or mode and drops dead pids. The new `state` and `stroke_probe` only read; the source scan passes. I ran `state` and `stroke_probe` begin, compare, busy and release in Blender 5.3 background (`probe_stroke_probe.py`), and the new helpers on the default cube (`probe_bridge_bg.py`): no errors.
- **measure_capture.** `save_as`/`against` stay in memory (24 at most); no file writes.
- **Status-card keyboard fix.** `giveKeyBack` and `refocusNext` are correct for answer, timeout, cancel and stop, and the test covers them. One nit: while a refocus is pending (`focus.ts:123`), `strict` skips its off-screen FocusError for one call. The card directory is created with mkdtemp (0700). Answers are audited only as an HMAC.
- **Benchmarks.** No install hooks; nothing runs unless invoked. `checked-snapshot` opens files with `-Y` (autoexec off).
- `export_steps` redaction is already on main and was not re-reviewed.
