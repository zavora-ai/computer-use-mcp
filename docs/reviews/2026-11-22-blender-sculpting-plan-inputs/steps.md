# "HOW TO SCULPT STYLIZED FACE | Blender Tutorial" (maoly_studio, 35:14) — steps and routes

Source: YouTube 5DaLb-d5Ies, transcript read from the page; video 1080p (format 614) in face/video.
Reference: the front and side drawing, cropped from the video (Gumroad file not used).

| # | t | Step in the video | Route through the server | Check (fixture / frame) |
|---|---|---|---|---|
| 1 | 1:36 | Shift+A > Image > Reference, choose the front drawing | `key shift+a` over viewport, OCR menu, click Image > Reference, file browser | an image empty with the file |
| 2 | 1:52 | G Y to push it back | `g`, `y`, type a value, return | location.y < 0 |
| 3 | 2:06 | Lower the opacity | Object Data tab, Opacity tick + value | use_empty_image_alpha, color alpha |
| 4 | 2:14 | Centre the head on X | `g x` + value | head centre on x = 0 |
| 5 | 2:23 | Numpad7, Shift+D, rotate 90° → side reference, centre it | `numpad7`, `shift+d`, `r z 90 return` | second empty rotated 90° on Z |
| 6 | 2:45 | Shift+A > UV Sphere (the head) | Shift+A > Mesh > UV Sphere | mesh object |
| 7 | 3:00 | X-ray on, S to scale, G Z up | `alt+z`, `s` + value, `g z` + value | xray, scale, z |
| 8 | 3:17 | Ctrl+Tab → Sculpt Mode | `ctrl+tab` pie | mode SCULPT |
| 9 | 3:33 | Grab (G), F to size the brush, symmetry X (butterfly) | `g`, `f` + move + click, header symmetry popover | brush, radius, use_mesh_mirror_x |
| 10 | 4:04 | Grab: stretch top/bottom to match front; side (numpad3); top (numpad7) round the back | `mouse_drag` strokes from mesh edge toward reference edge | silhouette vs reference |
| 11 | 5:24 | Object mode; sphere for the ears; rename; Mirror modifier, mirror object = head; scale Y, rotate, move back; grab to shape, push the inside | Shift+A, F2, Properties modifier tab, Add Modifier > Mirror, eyedropper/field; `s y`, `r`, `g y`; strokes | mirror modifier with object |
| 12 | 6:39 | Sphere for the neck: down, scale, back; sculpt with symmetry X; grab to the reference | as above | neck matches front/side |
| 13 | 7:33 | Alt+Q over the head to switch the sculpt object | `alt+q` with pointer over head | active = head, still SCULPT |
| 14 | 8:04 | Grab: push the eye area back, bring nose/mouth forward | strokes | |
| 15 | 8:35 | Remesh: R (voxel size), Ctrl+R | `r` + move + click, `ctrl+r` | voxel_size, vertex count |
| 16 | 8:44 | Shift-held smoothing all over, light pressure | `mouse_drag {hold_keys: ["shift"], pressure}` or `modifiers: ["shift"]` | |
| 17 | 9:22 | Chin pointier | grab | |
| 18 | 9:30 | Draw brush in subtract, X-ray on: eye line, dig eye sockets, nose bridge sides | brush shelf/hotkey, subtract via ctrl or header | |
| 19 | 10:38 | Grab nose forward (side), nostril sides, draw subtract the bridge sides | strokes | |
| 20 | 11:26 | Crease line between the lips (X-ray on), grab lips forward, crease again, lift brows | crease brush strokes | |
| 21 | 12:25 | Remesh 0.04; smooth; lift upper eyelids; crease lips; mouth sides forward; lip edges | `r`/voxel size typed, strokes | voxel 0.04 |
| 22 | 14:47 | Nose sides; nose holes (draw subtract); nostrils | strokes | |
| 23 | 16:24 | Object mode: eye sphere + Mirror, placed from the reference | Shift+A, modifier, transforms | |
| 24 | 16:50 | Grab brows up; draw add eyelid over the eye; grab eyelid edge; bottom lid; smooth; bridge thinner; cheekbones | strokes | |
| 25 | 19:37 | Remesh 0.02; smooth; draw around eyes; inner corners; nostril crease; nose longer | strokes | voxel 0.02 |
| 26 | 22:56 | Lips: crease line, crease add lips, side grab, cupid's bow, Inflate; chin notch; Ctrl+numpad7 bottom view, chin forward; smooth | strokes, `ctrl+numpad7` | |
| 27 | 25:18 | Remesh lower ("0.08" spoken, read the frame); crease/grab/inflate lips; nose; inflate cheeks | | |
| 28 | 27:44 | Remesh 0.015; lips again | | |
| 29 | 30:17 | Neck remesh + smooth; ears remesh, dig inside, anti-helix with draw add | | |
| 30 | 31:34 | Object mode: apply Mirror on the ears; select ears + head, Ctrl+J; remesh; smooth the seam; lips again | modifier dropdown Apply, outliner ctrl+click, `ctrl+j` | one mesh |
| 31 | 32:43 | Eyelashes: plane + Mirror + Solidify + Subdivision; place; extrude; bottom lashes | Shift+A > Plane, modifiers, Tab, `e` | |
| 32 | 33:30 | Eyebrows: plane + Mirror + Solidify + Subdivision + Shrinkwrap (target head); snapping Face Project; extrude | modifiers, snap popover | shrinkwrap target |
| 33 | 34:22 | Final result | compare front, side, three-quarter with the video's last frames | |
