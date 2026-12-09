# Arranging windows, displays and desktops (8.0)

James asked on 2026-12-09 for desktop automation that arranges screens, apps and desktops the way the person wants
them, and decided it ships in 8.0 with the rest of the v8 roadmap.

## What was there

- `resize_window` sets one window's size and position, found by title or process. On macOS it is AppleScript
  (`front window` of the app, so the wrong window in an app with several), on Windows a PowerShell `MoveWindow`, and
  on Linux it is refused. It knows no displays and reads nothing back.
- `list_displays` gives each display's bounds, not the part windows may use (without the menu bar and the Dock, or
  the taskbar).
- The Spaces tools: `list_spaces` and `get_active_space` read; on macOS `create_agent_space`, `move_window_to_space`
  and `destroy_space` use yabai or fall back to private CoreGraphics calls; on Windows they press the desktop
  shortcuts.
- `focus_strategy: "prepare_display"` hides every other app: a fix for focus races, not a layout.

So an agent asked to "put Blender on the big screen and the reference on the laptop" works out display rectangles
itself and moves windows one at a time with nothing checked.

## What 8.0 adds

### W1. `arrange_windows`: the layout in one call (built)

```json
{ "layout": [
    { "app": "org.blenderfoundation.blender", "display": "largest", "place": "fill" },
    { "app": "com.apple.Safari", "title": "Reference", "display": "main", "place": "right-half" },
    { "app": "com.tinyspeck.slackmacgap", "state": "minimized" } ] }
```

Each entry names a window (`window_id`, or `app` with an optional `title` and `nth`), where it goes and in what
state:

- `display`: an index from `list_displays`, a display id, or `main`, `largest`, `smallest`, `built-in`, `external`,
  `pointer` (the display under the pointer), `current` (where the window is now, the default).
- `place`: a preset of the display's work area (`fill`, `left-half`, `right-half`, `top-half`, `bottom-half`,
  `left-third`, `center-third`, `right-third`, `left-two-thirds`, `right-two-thirds`, `top-left`, `top-right`,
  `bottom-left`, `bottom-right`, `center`), or `[x, y, w, h]` as fractions of the work area. `frame` is an absolute
  `[x, y, w, h]` in screen points instead. `gap` (points, default 0) leaves a margin between neighbours.
- `state`: `normal`, `minimized`, `maximized` (the work area; on macOS the same as `fill`) or `fullscreen` (the app's
  own full screen; on macOS it moves the window to a Space of its own).
- `focus: true` on one entry brings that window to the front last.

The work area is the display without the menu bar and the Dock (macOS) or the taskbar (Windows). Every frame is set
and read back. Each entry is reported `verified` (within 2 points), `clamped` (the app kept its own minimum or
maximum size, and says which), `not_found`, or `refused` (the app does not let its window be moved or resized, as
many fixed-size dialogs do), so the agent knows what held. The frames before the call are kept; `undo: true` puts
them back.

The person stays in charge: arranging changes what they see, so it obeys the user-active guard (`user_active` while
they are typing or moving the mouse, unless `force`), background mode refuses it (`would_take_over`), the policy's
blocked and allowed apps apply to every window in the layout, and `confirm: true` shows the plan on the status card
first (one row per window: "Blender → largest display, fill") with Apply and Cancel.

### W2. Named layouts (built)

`arrange_windows {save: "desk"}` keeps the frames and states of the windows on screen (or of `apps` only) under a name,
as fractions of their display's work area plus the display's size and position, so a layout survives a display moved
or swapped. `arrange_windows {apply: "desk"}` puts them back: windows are matched by app and title (a document's
"Edited" mark and the like ignored), a display that is gone falls back to the main one, and a window that is not
open is reported `not_found` (or opened first with `launch_missing: true`). `list: true` lists layouts and the
displays with their work areas; `delete: "desk"` removes one. Layouts live in `~/.computer-use-mcp/layouts`
(`COMPUTER_USE_LAYOUT_DIR`), owner-only.

### W3. The platform routes (built 2026-12-09: macOS run live; Windows and Linux written and compiled, not run)

| | Move and resize | Minimise, maximise, full screen | Work area |
|---|---|---|---|
| macOS | accessibility `AXPosition` and `AXSize` on the window itself (set position, size, position again: a move to another display can clamp the size first) | `AXMinimized`, `AXFullScreen`; maximise is the work area | `NSScreen.visibleFrame` |
| Windows | `SetWindowPos` (restored first: a maximised window ignores a move) on the visible frame (DWM's extended frame bounds, as `list_windows` reports it; the invisible borders are added back), a second time after a move onto a monitor of another scale | `ShowWindow` (`SW_MINIMIZE`, `SW_MAXIMIZE`, `SW_RESTORE`); full screen is maximise, reported as `substituted` with the reason | `GetMonitorInfo` `rcWork` |
| Linux X11, XWayland | `wmctrl -e` after removing the maximised state | `xdotool windowminimize`, `wmctrl -b add,maximized_vert,maximized_horz` / `fullscreen` | `_NET_WORKAREA` on the display it covers |
| GNOME Wayland | `move_resize_frame` through Shell.Eval where the shell still allows it (unsafe mode, an extension) | `minimize()`, `maximize()`, `make_fullscreen()` | `getWorkAreaForMonitor` |
| sway, Hyprland | floating, then `move position` / `resize set` (`movewindowpixel` / `resizewindowpixel`) | `fullscreen` (Hyprland's mode 1 for maximise; sway has no maximise and refuses it); minimise has no meaning in a tiler and is refused | the output |
| Other Wayland | `unsupported` with the reason: Wayland lets no program move another's windows | | |

As built: an empty request reads a window back and changes nothing on every platform, and `undo` records the frames
before from that reading rather than from `list_windows` (whose `wmctrl -lG` bounds can count the decorations twice).
Maximise and full screen on a named display move the window there first. `builtIn` is null on Windows and for X
screens, and a two-monitor X11 desktop is one display, because `list_displays` reports X screens.

### W4. Using the system's own tiling (later)

macOS 15 has Window › Move & Resize in every app, and Windows 11 has Snap. A layout placed through them looks the way
the system's own does (its gaps, its grouping), but each takes a menu or a key per window and cannot be read back
better than a frame. Not in this build: W1 gives the same rectangles.

### W5. Desktops (later, by name)

macOS has no public API to create a Space or move another app's window to one; 8.0 uses public APIs only. The routes
there are the Dock's own Options › Assign To menu for an app (accessibility, to be measured), Mission Control
shortcuts, or yabai where the person installed it. Windows documents moving only the caller's own windows between
virtual desktops (`IVirtualDesktopManager`); others need the desktop shortcuts. X11 window managers take
`_NET_WM_DESKTOP` (`wmctrl -t`). Until they are measured, `arrange_windows` takes no `desktop` and says so.

### W6. Arranging the displays themselves (later)

Where the displays sit, their resolution and mirroring have public APIs on every platform (Quartz Display Services on
macOS, `SetDisplayConfig` on Windows, Mutter's `DisplayConfig` or `xrandr` on Linux). A wrong setting can leave the
person with a black screen, so it needs the system's own safeguard: the change applies, the card asks Keep or
Revert, and it reverts by itself after 15 seconds. This Mac has one display, so it cannot be checked here; it waits
for a machine with two.

### W7. Layouts that follow the hardware (later)

Applying "desk" when the external display is plugged in needs a watcher (as live share has), not a tool call.

## Checks

- Unit (done 2026-12-09, `test/v8.0-arrange.test.mjs`, 17 tests; 13 for the Linux helpers): presets and fractions against a work area, gaps, display selection by every name, window matching for saved
  layouts (title marks ignored, `nth`), a missing display falling back, undo restoring the frames before the call,
  the policy on every window, background mode and the guard refusing, `confirm: true` asking on the card, each
  platform's reply mapped to `verified`, `clamped`, `refused`, `not_found`.
- Live on macOS (`scripts/live-v8-mac.mjs`, `arrange_windows`; passed 2026-12-09 on macOS 26.2): TextEdit left half
  and Safari right half, read back within 2 points; saved, moved, applied again; undone to the frames before; Safari
  minimised (after a fix: the minimised state is read once the animation ends).
- Windows and Linux: in the release run R1.
