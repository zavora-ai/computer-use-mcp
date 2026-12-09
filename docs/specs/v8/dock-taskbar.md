# The Dock, the taskbar and the panel (8.0)

James asked on 2026-12-09, after `arrange_windows`, for Dock and taskbar control on every operating system. It ships
in 8.0 with the rest of the v8 roadmap.

## What was there

- Nothing read or changed the Dock, the taskbar or a Linux panel. An agent could pin an app or hide the Dock only by
  writing its own `defaults`, registry or `gsettings` command through `run_script`, with nothing read back and nothing
  to undo.
- `arrange_windows` reads each display's work area: the screen without the menu bar and the Dock (or the taskbar). A
  Dock that hides gives windows that room back, so the two tools work together.

## What 8.0 adds

### K1. `dock`: read it, set it, pin and unpin, undo (built)

One tool, in the `ax` and `full` profiles (beside `arrange_windows`), named for the macOS Dock and covering the
Windows taskbar and the Linux dock or panel:

```json
{ "action": "get" }
{ "action": "set", "autohide": true, "position": "left", "size": 40 }
{ "action": "pin", "app": "org.blenderfoundation.blender", "index": 2 }
{ "action": "unpin", "app": "com.apple.Safari" }
{ "action": "undo" }
```

- `get` (the default, read-only) returns `source` (which desktop part was read), `position` (`bottom`, `left`, `right`, `top`),
  `autohide`, `size` (icon size in points on macOS and GNOME docks, panel thickness on KDE and XFCE), the platform's
  extras (`magnification` and `show_recents` on macOS, `alignment` on Windows 11), `rect` (where it is on screen,
  where the platform says), `items` (`{name, app, pinned, running?, badge?}`: pinned apps everywhere; on macOS also
  the running apps and their badges, read from the Dock's accessibility tree) and `can` (which settings this desktop
  can change, and whether it can pin).
- `set` changes only the settings given, reads the state back and says per setting whether it held
  (`verified`) or not; a setting this desktop cannot change is listed in `unsupported` with the reason, and the
  others still apply.
- `pin` adds an app (bundle id or name on macOS, an executable or shortcut name on Windows, a `.desktop` id or name on
  Linux) at `index` (0 is the first pinned item; at the end without it). An app already pinned moves to `index`, so
  `pin` with `index` reorders. `unpin` removes it. Both read the pinned list back.
- `undo` puts back what the last `set`, `pin` or `unpin` of this session changed (one level).

Every change passes the operator's policy (an app named in `pin` or `unpin` as a target, so a blocked app cannot be
pinned), the user-active guard holds it while the person is using the machine, and background mode refuses it as
`would_take_over` (it changes the person's screen). `get` is read-only everywhere.

### K2. The platform routes (built 2026-12-09: macOS written, read-only parts run; Windows and Linux written and compiled, not run)

| | Read | Settings | Pin and unpin |
|---|---|---|---|
| macOS | the Dock's preferences (`com.apple.dock`, read through `NSUserDefaults`, no permission) and its accessibility tree (running apps, badges, its frame) | System Events' `dock preferences` (autohide, screen edge, dock size, magnification, show recents): applied live, no Dock restart. Needs Automation for System Events; when the person has refused it, the preferences are written and the Dock restarted instead, and the reply says so | the Dock's `persistent-apps` (the Dock payload Apple documents for device management), then the Dock is restarted to load it (it flickers for about a second; windows are not touched) |
| Windows | `SHAppBarMessage` (autohide, edge, rectangle); `TaskbarAl` (alignment, Windows 11); the pinned shortcuts in `User Pinned\TaskBar` | autohide (`ABM_SETSTATE`, live) and alignment (`TaskbarAl`, then `WM_SETTINGCHANGE "TraySettings"`, live). Position and size are refused: Windows 11 keeps the taskbar at the bottom and has no size setting, and moving it on Windows 10 needs Explorer restarted | unpin through the shell's own "Unpin from taskbar" verb (English verb names; another language is refused by name). Pin is refused: Windows keeps pinning to the person and offers no program a way to pin another app; the reply says to `hand_off` |
| GNOME (Ubuntu Dock, Dash to Dock) | `org.gnome.shell favorite-apps`; the dock's own settings (`org.gnome.shell.extensions.dash-to-dock`, also from a user-installed extension's schema folder) | dock position, autohide (`dock-fixed` off and `autohide` on), icon size (`dash-max-icon-size`), live. Plain GNOME without a dock refuses the settings by name (the dash shows only in the overview) | `favorite-apps`, live |
| KDE Plasma 5 and 6 | the panel holding the task manager, through `org.kde.PlasmaShell.evaluateScript` | location, hiding (`autohide` or `none`), thickness, live | the task manager's `launchers`, then the widget reloads its configuration |
| XFCE | `xfconf-query -c xfce4-panel`, the first panel | autohide (`autohide-behavior`), size; position refused | refused (launchers are separate panel plugins) |
| Other Linux desktops | | `unsupported` with the desktop's name | `unsupported` |

### K3. Later

- Moving the Windows 10 taskbar (StuckRects3 and an Explorer restart), behind an explicit argument.
- Pinning on Windows through the app's own taskbar menu (right-click its button, Pin to taskbar), which would need the
  app running and the person's language.
- Folders and stacks in the macOS Dock (`persistent-others`), and the menu bar's autohide.

## Checks

- Unit (done, 15 tests): `test/v8.0-dock.test.mjs` drives the tool through a fake `spawnBounded` and a fake addon on
  each platform: the readings, each setting's command, verified and unsupported settings, pin with an index (a move),
  unpin, undo, the policy refusal, background mode, the user-active guard, the macOS fallback without Automation, the
  Windows pin refusal, GNOME with and without a dock, KDE, XFCE, another desktop, the parsers and the tool guide.
- macOS, read-only (run 2026-12-09): the preference script (63 ms) and the accessibility read (28 ms, 23 items, a
  badge, the Dock's frame) on this Mac.
- macOS, the preference script's pin, move, unpin and write against a scratch preferences domain (run 2026-12-09, and
  in the unit tests on macOS), so the person's Dock was not touched; a moved tile kept its bookmark data.
- Live on macOS (written in `scripts/live-v8-mac.mjs`, not yet run): autohide on, size, then undo; pin TextEdit at
  index 1, then undo; each read back. `get_tool_guide` routes Dock, taskbar and panel tasks to `dock`.
- Windows and Linux: in the release runs (R1).
