# Following "HOW TO SCULPT STYLIZED FACE" — findings for computer-use-mcp

1. **Status card swallowed the agent's clicks (fixed).** macOS card: 340x150 at the top right (924,46), level
   statusBar, excluded from capture. In a full-screen Blender it covers the viewport header's X-ray/shading buttons,
   the navigation gizmo and the first outliner rows. X-ray toggle at (930,100): 0/12 clicks landed with the card up,
   12/12 with COMPUTER_USE_STATUS_CARD=false. Fix: pointer input asks the card to move off its points
   (`dodge.json`, card moves to a clear corner, server waits for `card.json`), refusal only if it does not move.
   Live after the fix: 6/6, 78-100 ms per click. Tests: test/v7.8.1-card-dodge.test.mjs. Windows card: not done
   (its windows-card.json has no frame).
2. "Hover first" theory for header clicks was wrong; the card was the cause.
3. Blender on macOS: object Delete is forward-delete (`forwarddelete`); `delete` (backspace) does nothing in the
   viewport.
4. Once, right after a cold Blender launch, `a` and `x` did nothing; four later trials of "Finder in front, move
   over Blender, key" all worked. Not reproduced.
5. `user_active` refusals mid-run were real input (HIDIdleTime sampled idle 20 s+ otherwise); the harness now waits.
6. The tutorial's input: keys from the Screencast Keys overlay (OCR at 2 fps); pen strokes are not shown by the
   overlay (the mouse icon never lights for the pen), so strokes come from the brush cursor in the viewport.
7. Navigation in the video is Emulate 3 Button Mouse (Alt / Ctrl+Alt / Shift+Alt with the pen).
8. **Her pen strokes, recovered.** Blender hides the brush ellipse while a stroke drags and shows only the crosshair;
   while hovering it draws the ellipse on the mesh and a dimmer 2D circle off it. Pen down = crosshair found and no
   yellow drawn (tools/pen3.py). The mesh starts moving a few frames before the ellipse hides; extending more than
   ~3 frames back picked up hover motion and pulled the wrong way. The F radial control draws round rings.
9. **Calibration decides whether a replayed stroke grabs anything.** With 143.6 px/m (from the reference rect, which
   included the selection outline) her top strokes pressed 0-3 px outside my sphere and moved nothing; with 139.1
   (from the sphere: 1.28 m tall and wide) the crown went 0.879 -> 1.08. Chin stroke: bottom -0.402 -> -0.678
   (hers about -0.68).
10. **Blender's undo history is 32 steps**: undoing a 45-stroke replay stopped short; a saved checkpoint restores it.
11. **Run A (her strokes) vs run B (her words, outline matching), end of the blockout (5:11):** A matches her front,
   side and top closely. B matches the outline numerically (front 0.95, side 0.89, top ~0.8) but folds the mesh: a
   big Grab brush pulling only the silhouette of a 482-vertex sphere makes flaps and creases her strokes never make.
12. The 5.3 brush "Size" is a diameter; her 4.0 "Radius" is a radius. F (radial control) centres so the current
   size sits at the pointer, so setting a size needs the current one (read from the drawn circle).

## Status after the 7.8.1 improvements (2026-11-22)

| # | Finding | Status |
|---|---|---|
| 1 | Status card took clicks under it | Fixed (macOS, live 6/6); Windows written to the same protocol, source-tested, not run on Windows |
| — | Screenshots did not include the pointer | Fixed: every screenshot/zoom reports it; `include_pointer` draws the real cursor (live in Blender) |
| — | A key could not stay held across calls | Fixed: `hold_key` down/up/release with auto-release; live: Shift held across calls smoothed (0.053 vs 0.165 m) |
| — | Brush size readable only from the drawn circle | Not a server gap: F + typed value + Return (live: 150 -> 153.7, 260 -> 263.6); in the skill |
| 3 | Delete is forward-delete on a Mac | Skill gotcha |
| 4 | Keys lost once after a cold launch | Not reproduced; left open |
| 7 | Tutorial navigation is Emulate 3 Button Mouse | Skill gotcha |
| 9 | Calibration decides whether a stroke grabs | Skill gotcha (measure scale from a known object) |
| 10 | 32 undo steps | Skill gotcha |
| 11 | Run B folds the mesh | Recorded in the review; judgement of the surface, not only the outline |
| 12 | Size is a diameter; F needs the current size | Skill: type the value into F |
| — | Modifiers held via hold_keys did not mark pointer events (review open item 4) | Fixed: held modifiers mark every macOS pointer event |
