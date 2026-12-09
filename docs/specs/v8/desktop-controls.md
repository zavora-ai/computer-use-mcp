# Desktop controls: shortcuts, the trash, search, system settings, system keys (8.0)

Asked on 2026-12-09: "how about desktop manipulation - create shortcuts, empty trash spotlight, wifi, widgets and so
on", then "implement all". Like `arrange_windows` and `dock`, every change goes through the system's own public route
and is read back; what a system does not allow is listed with the reason, never faked.

## S1. `filesystem`: five more modes

| Mode | Does | macOS | Windows | Linux |
|---|---|---|---|---|
| `shortcut` | A shortcut to `path` (a file, a folder, an app or an `https://` URL) in `destination` (default: the Desktop) | A Finder alias (Foundation bookmark file, no permission); `.webloc` for a URL; an app by name or bundle id | `.lnk` (WScript.Shell); `.url`; an app by its Start menu name (`shell:AppsFolder`) | `.desktop` (`Type=Link`, or the app's own entry by id or name), made executable and marked trusted for GNOME |
| `trash` | Moves `path` to the trash; the reply says where it went | `NSFileManager trashItemAtURL` | the Recycle Bin (`Microsoft.VisualBasic.FileIO`) | `gio trash` |
| `restore` | Puts the item last trashed from `path` back | items trashed by this server (the system keeps no public record of where an item came from) | any item, by the Recycle Bin's "deleted from" | any item in the home trash, by its `.trashinfo` |
| `empty_trash` | Empties the trash, after the person confirms on the status card (or the host's form) | Finder (Automation for Finder) | `Clear-RecycleBin` | `gio trash --empty` |
| `find` | Searches the system's index for `pattern` under `path` (default: home); `limit` results (default 50) | Spotlight (`mdfind`) | Windows Search (`SYSTEMINDEX`) | `localsearch`/`tracker3`, `baloosearch`, `plocate`/`locate` |

- Paths pass the filesystem roots (`COMPUTER_USE_FS_ROOTS` and the client's roots) as every other mode does: the
  shortcut's target and its destination, the item trashed and the place it is restored to. `find` returns only results
  inside the roots. `empty_trash` is refused (`fs_root_denied`) while any root is in force: the trash holds files from
  everywhere.
- `find` says which index answered (`index`). When there is none, or it is off (this Mac's Spotlight index is off), it
  walks `path` instead, names only, 8 s at most, and says `index: "none"` with the reason.
- `shortcut`, `trash`, `restore` and `empty_trash` are destructive for `COMPUTER_USE_DESTRUCTIVE_REQUIRES_APPROVAL`;
  `find` is a read (no desktop lock, never paused).
- `empty_trash` cannot be undone. It asks the person every time, with the number of items; no card and no host form is
  `confirmation_unavailable`. A shortcut that exists is refused unless `overwrite: true`.

## S2. `system_settings` (new tool, `windows-admin` and `full`)

`action`: `get` (the default; changes nothing), `set`, `undo` (the last `set` put back), `run_shortcut`, and on KDE
Plasma `widgets`, `add_widget`, `remove_widget`.

| Setting | macOS | Windows | Linux |
|---|---|---|---|
| `wifi` (on/off) | `networksetup` (the Wi-Fi device looked up, not assumed `en0`) | `Windows.Devices.Radios` | `nmcli radio wifi` |
| `wifi_network` (join a saved one) | `networksetup -setairportnetwork` | `netsh wlan connect` | `nmcli connection up` |
| `volume` 0-100, `mute` | `set volume` (no permission) | Core Audio (`IAudioEndpointVolume`) | `wpctl`, else `pactl` |
| `dark_mode` | read from the global preferences; set through System Events (Automation) | `AppsUseLightTheme`/`SystemUsesLightTheme` and the `ImmersiveColorSet` broadcast | GNOME `color-scheme`; KDE `plasma-apply-colorscheme` |
| `wallpaper` | `NSWorkspace setDesktopImageURL` on every display (the current Space) | `SystemParametersInfo(SPI_SETDESKWALLPAPER)` | GNOME `picture-uri` (and `-dark`); KDE `plasma-apply-wallpaperimage`; XFCE `last-image` |
| `do_not_disturb` | no public API: a Shortcuts shortcut with Set Focus, through `run_shortcut` | no public API | GNOME `show-banners`; KDE `plasmanotifyrc`; XFCE `xfce4-notifyd /do-not-disturb` |
| `bluetooth` | no public API: Set Bluetooth in a shortcut | `Windows.Devices.Radios` | `bluetoothctl power` |
| `brightness` 0-100 | no public API for the built-in display: Set Brightness in a shortcut | WMI `WmiMonitorBrightnessMethods` (laptops) | `brightnessctl` |
| `run_shortcut` | `shortcuts run`, `input` as text, output returned | no | no |
| widgets | no public API | no public API (the Widgets board) | KDE Plasma (`evaluateScript`: list, add by plugin id, remove by id) |

- `get` returns every value it can read, `can` (what `set` can change here) and `unsupported` with reasons. A value
  the system hides is `null` with a note (macOS shows the Wi-Fi network's name only to an app with Location Services).
- `set` applies each setting given, reads them all back and reports each `verified` or `not_held`, as `dock` does;
  `wifi_network` is `unverified` when the name cannot be read. `undo` puts back the values it changed.
- **A system wallpaper is the person's.** macOS reports a wallpaper chosen in System Settings (dynamic or built in,
  such as Sequoia) as `/System/Library/CoreServices/DefaultDesktop.heic`, and no public API can choose it again. A
  `set` that would change it asks the person first (once, no "Always"), and undo leaves the wallpaper alone. Found live
  on 2026-12-09, where the set also did not hold.
- **Wi-Fi off asks first.** An agent whose model runs remotely loses it with the Wi-Fi. `wifi: false` asks the person
  on the card, then starts a detached process that turns Wi-Fi back on after `restore_after_s` (default 300, 30 to
  3600) even if the server never gets another call; only then is Wi-Fi turned off. `wifi: true` or `undo` stops that
  process. The reply says when it comes back (`wifi_back_on_at`).
- `wifi_network` joins only a network the system has saved: a new network's password is the person's to type.
- `run_shortcut` counts as a script for the policy: destructive, and needs approval whenever an allowlist is set or
  `run_script` needs approval. `shortcut_not_found` lists the shortcuts there are.
- Policy, guard, background mode: a change passes the user-active guard. Background mode lets through what changes
  nothing on screen (`get`, `widgets`, Wi-Fi, the network, volume, mute, Do Not Disturb, Bluetooth) and refuses the
  rest (`would_take_over`).

## S4. System keys

Asked the same day: "we also need to incorporate system keys for every os". `key` takes them by name; nothing is
focused first, since they go to the system.

| Key | macOS | Windows | Linux |
|---|---|---|---|
| `volume_up`, `volume_down`, `mute` | system event (NX_KEYTYPE 0, 1, 7) | VK_VOLUME_* | KEY_VOLUMEUP, KEY_VOLUMEDOWN, KEY_MUTE |
| `play_pause`, `next_track`, `previous_track` | system event (16, 17, 18) | VK_MEDIA_* | KEY_PLAYPAUSE, KEY_NEXTSONG, KEY_PREVIOUSSONG |
| `media_stop` | none (play_pause) | VK_MEDIA_STOP | KEY_STOPCD |
| `fast_forward`, `rewind` | system event (19, 20) | none (next/previous_track) | KEY_FASTFORWARD, KEY_REWIND |
| `brightness_up`, `brightness_down` | system event (2, 3) | none (`system_settings`) | KEY_BRIGHTNESSUP, KEY_BRIGHTNESSDOWN |
| `keyboard_light_up`, `_down`, `_toggle` | system event (21, 22, 23) | none | KEY_KBDILLUM* |
| `eject` | system event (14) | none | KEY_EJECTCD |
| `browser_*` (7), `launch_mail`, `launch_calculator` | none (the cmd keys, `open_application`) | VK_BROWSER_*, VK_LAUNCH_* | KEY_BACK and the rest |
| `insert`, `printscreen`, `scrolllock`, `pause`, `numlock`, `menu` | `insert` is kVK_Help; the rest none | VK_INSERT and the rest | KEY_INSERT and the rest |

macOS system events are `+[NSEvent otherEventWithType:NSEventTypeSystemDefined ... subtype:8 data1:]` posted at the HID
tap through `-[NSEvent CGEvent]` (public AppKit; the key types are IOKit's `ev_keymap.h`). Windows marks the media,
browser and launch keys, Print Screen, Insert, Num Lock and the menu key extended. Linux uses the X keycodes (evdev + 8)
the other keys use, so XTest, libei and ydotool all take them.

Shortcuts by name (aliases in parentheses), each the platform's default key:

| Shortcut | macOS | Windows | Linux (GNOME / KDE / XFCE) |
|---|---|---|---|
| `spotlight` (`search`) | cmd+space | win+s | super / alt+space / alt+f3 |
| `app_switcher` | cmd+tab | alt+tab | alt+tab |
| `show_desktop` | F11 | win+d | super+d / super+d / ctrl+alt+d |
| `overview` (`mission_control`, `task_view`) | ctrl+up | win+tab | super / super+w / none |
| `app_launcher` (`start_menu`, `launchpad`) | none (`open_application`) | win | super+a / super / alt+f1 |
| `notifications` | none | win+n | super+v / none / none |
| `screenshot` | cmd+shift+3 | win+printscreen | shift+printscreen / shift+printscreen / printscreen |
| `lock_screen` | ctrl+cmd+q | `rundll32 user32.dll,LockWorkStation` | `loginctl lock-session` |
| `task_manager` (`force_quit`) | cmd+option+escape | ctrl+shift+escape | none / ctrl+escape / none |
| `emoji_picker` | ctrl+cmd+space | win+. | none |
| `run_dialog` | none (spotlight) | win+r | alt+f2 |

Rules:

- A key or shortcut the platform lacks is `system_key_unavailable` with what does the job there.
- The sound keys read the volume and mute before and after: `verified` when either moved, `no_visible_change` with the
  reason (already at the limit, or an output that does not take key changes).
- A modifier alone is pressed as a key (`win`, `super`), which the Start and overview shortcuts need.
- Pid delivery, `hold_key` and background mode refuse system keys (the system takes them, not an app; macOS cannot
  hold a system event).
- Refused as `key_refused`, with a `hand_off`: ctrl+alt+delete (Windows: only the person can press it);
  ctrl+alt+backspace, ctrl+alt+delete and ctrl+alt+F1 to F12 (Linux: restart, end the session, change the virtual
  terminal); cmd+option+shift+q (macOS: logs out without asking); eject with control, or with command and option
  (macOS: sleep, restart, shut down). Power and sleep keys are not offered.

## S5. Later

- macOS Focus and Bluetooth without a shortcut (no public API today); brightness steps with the keys (S4).
- Windows Do Not Disturb and widgets (no public API today).
- `restore` on macOS for items the server did not trash (Finder's "Put Back" record is private).

## Checks

- Unit: the parsers and each platform's commands against fakes (`test/v8.0-desktop-controls.test.mjs`).
- macOS, without changing anything the person owns: the alias, `.webloc` and trash-and-restore of a scratch file; the
  settings read.
- Live, run 2026-12-09 on macOS 26.2 (`desktop_controls`, `system_keys`): the volume set and undone, a `.webloc` on the
  Desktop, trash and restore of a scratch file, `find` (the walk: Spotlight is off there); the volume keys read back,
  brightness down and up, Show Desktop twice. The wallpaper was skipped: it is a system one (see S2's guard). Also run
  (`empty_trash`, `wifi_off`, the person confirming each on the card): a scratch item emptied from an otherwise empty
  Trash; Wi-Fi off and read back. James turned Wi-Fi on after 4 s, before the 30 s restore, so the restore process was
  shown only with a harmless command in its place (it outlived its parent and ran on time). Still to run: the restore
  turning Wi-Fi on by itself, the wallpaper with a plain picture, `find` with the
  index on, `empty_trash` with the person confirming.
- System keys: unit (`test/v8.0-system-keys.test.mjs`: names and refusals per platform, shortcuts per desktop, the
  volume read back through a session on a fake Linux desktop, background mode, the tool guide); the native maps
  compile for macOS and Windows. Live (the `system_keys` check, when James says): `volume_up` then `volume_down` read
  back, `brightness_down` then `brightness_up`, `show_desktop` twice. Not `play_pause`: with nothing playing, macOS
  opens Music.
- Windows and Linux: written and type-checked, not run (release run R1).
