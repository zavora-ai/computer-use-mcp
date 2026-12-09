# Desktop extras: the machine on the card, opening files, default apps, the clipboard, notifications, status icons, keyboard and sound (8.0)

Asked on 2026-12-09, after "what have we missed out in terms of desktop control?": six gaps (opening a file in a
chosen app, the clipboard beyond text, notifications, menu bar and tray icons, the keyboard input source, the sound
devices), and then: "can the agent ui have icons that can display some of these things... when battery is low, show
the battery meter, when disk is low, show utilisation". As in `desktop-controls.md`, every change goes through the
system's own public route and is read back; what a system does not allow is listed with the reason.

## X1. The machine on the status card

The server reads the machine every 30 s (every 5 s while a Wi-Fi off counts down) and turns the reading into alerts:

| Alert | Warn | Critical | macOS | Windows | Linux |
|---|---|---|---|---|---|
| battery | 20% or less, on battery | 10% or less | IOKit power sources | `GetSystemPowerStatus` | `/sys/class/power_supply` |
| disk (the home folder's volume) | under 10 GB free or 90% used | under 5 GB or 97% | `statfs` | the same | the same |
| network | offline, or the Wi-Fi the agent turned off and the seconds until it comes back | | the network interfaces | the same | the same |
| thermal | serious | critical | `NSProcessInfo thermalState` | none | none |
| memory | warn | critical | `kern.memorystatus_vm_pressure_level` | memory load 90% / 95% | `MemAvailable` under 10% / 5% |

- **The card** grows a strip above Pause and Stop while an alert stands, one calm grey chip per alert: the icon is the
  only colour (orange to warn, red when critical; macOS SF Symbols, Windows Segoe MDL2, GTK icon names), the battery
  is drawn to its charge, the disk has a grey meter of how full it is, and the label is plain words in the card's
  secondary text (`Battery 18%`, `Disk 98% full`, `Offline`, `Wi-Fi back in 30 s`, `Running hot`, `Memory low`); the
  detail (minutes left, the free space) is the tooltip. What does not fit becomes `+n`. While a question shows, the
  strip does not come or go, so its fields never move under the person's pointer. Alerts carry `meter` (0 to 1) for
  the drawing. The first design (coloured text beside the buttons, then tinted chips with coloured meters) was too
  loud; James chose the calm one on 2026-12-09.
- **The agent** reads the same: `control_status` returns `machine` (the reading and the alerts), `doctor` has a
  `machine` line (warn while any alert stands), and the first action after a reading turns critical carries
  `machine_alert` with what to do (save the work, tell the person), once for each kind until it clears.
- `record_screen` refuses to start with under 2 GB free (`disk_full`).

## X2. Opening files and links, and default apps

`open_application {path, bundle_id?}` opens a file, a folder or a link, in `bundle_id` (macOS bundle id or name, a
Windows program, a Linux desktop id) or in the default app.

- Links: `http`, `https`, `mailto`, `tel`, `sms`, `facetime`, `maps`, `ms-settings`, `x-apple.systempreferences`;
  `COMPUTER_USE_OPEN_SCHEMES` adds more. Any other scheme is `scheme_refused`: an app's own scheme can make it act.
  `file://` URLs and Windows drive paths are paths.
- A file that would run code is `would_run_code`: `.app`, `.command`, `.sh`, `.exe`, `.ps1`, `.lnk`, `.desktop`,
  `.webloc`, `.reg`, `.jar` and the rest, and on Linux and macOS an executable file with no extension. An executable bit
  on a document is common and harmless, so it alone does not refuse.
- Paths pass the filesystem roots. The app that will open the file passes the policy (macOS finds the default app
  first, so a blocked or credential app is caught there too). The user-active guard holds.
- macOS `/usr/bin/open [-b|-a]`; Windows `Start-Process`; Linux `xdg-open`, or `gtk-launch` for a chosen app. The reply
  waits 600 ms and says which app is in front.

`system_settings {action: "default_app", type, app?}` reads the app that opens `type` and the apps that can, and with
`app` makes it the default and reads it back (`undo` puts it back). `type` is an extension (`pdf`), a UTI
(`com.adobe.pdf`), a MIME type, a scheme (`mailto:`), `browser` or `email`.

| | macOS | Windows | Linux |
|---|---|---|---|
| read | `UTType` and `NSWorkspace URLForApplicationToOpenContentType` / `...URL` | `AssocQueryString` | `xdg-mime query default`, `xdg-settings` (browser), `mimeinfo.cache` for the candidates |
| set | `NSWorkspace setDefaultApplicationAtURL:toOpenContentType:` / `toOpenURLsWithScheme:` | no public API: `ms-settings:defaultapps` is the person's | `xdg-mime default`, `xdg-settings set default-web-browser` |

- A new default browser on macOS asks the person (the system's own dialog); the call waits up to 120 s for it, sets
  `http` then `https`, and reports what held.
- Without `app` it is a read (no desktop lock, never paused). Background mode lets a default app change through, except
  the browser (the system's dialog takes the screen).
- An unknown type is `unknown_type`; macOS reports a type it does not know as `dyn.` with no app.

## X3. The clipboard beyond text

- `read_clipboard` returns `text`, `files` (paths copied in Finder, Explorer or a file manager) or `image` (saved as a
  PNG under `~/.computer-use-mcp/clipboard`, owner-only, pruned after 24 h; attached to the reply when 4 MB or less,
  with its size). Clipboard contents are untrusted data.
- `write_clipboard` takes exactly one of `text`, `image` (a PNG, JPEG, GIF, TIFF, BMP, HEIC or WebP path) or `files` (up to
  100 paths), checks the paths against the roots, and reads the clipboard back (`verified`).
- macOS: JavaScript for Automation (`NSPasteboard`). Windows: PowerShell `-STA` (`System.Windows.Forms.Clipboard`).
  Linux: `wl-copy`/`wl-paste` on Wayland, `xclip` on X11 (`text/uri-list` for files).

## X4. Notifications

`notification {action: send|list|open|dismiss|press, ...}`, on every OS since 8.0 (Windows-only before).

- `send` (the default; `title`, `message`): Windows a toast (as before), macOS `display notification`, Linux
  `notify-send` or the freedesktop service through `gdbus`. macOS reads the banner back (`shown`).
- `list`, `open`, `dismiss`, `press {id, button}` (macOS): the banners and alerts on screen, and Notification Center's
  list when it is open, through accessibility. Ids are the system's, or `#n` for the nth listed. Each is checked
  against the policy by its app (a credential manager's notification needs approval). Windows and Linux return
  `notifications_unsupported` for these: neither lets another app read the notifications shown.
- A code in a notification that talks about a code (verification, sign-in, OTP, passcode and the like) is shown as
  `••••` and the entry is marked `redacted`; text is untrusted.
- `list` is a read. Background mode refuses `open` (it brings an app forward).

## X5. Menu bar icons and the system tray (`status_items`, in `ax` and `full`)

`status_items {action: list|open|choose|close, item, path}`:

- `list` (the default, a read): every status icon with an `id`, its app and name.
- `open`: presses it and reads the menu or panel it opened (`items`); `choose` with `path` (up to four labels) presses
  each in turn; `close` closes what is open.
- macOS: each app's accessibility extras menu bar (the icon is checked again before the press: `status_item_moved`).
  Windows: UI Automation on the taskbar's notification area and its overflow. Linux: StatusNotifierItem and its
  dbusmenu (`gdbus`); a desktop with no watcher (GNOME without the AppIndicator extension) is
  `status_items_unsupported` with that fix.
- Refusals: `status_item_not_found`, `ambiguous_item` (with the candidates), `menu_item_not_found` (with the labels
  there are), `menu_item_disabled`, `no_submenu`. The owning app passes the policy; the guard holds; background mode
  allows only `list`.

## X6. Keyboard input source and sound devices (`system_settings`)

| Setting | macOS | Windows | Linux |
|---|---|---|---|
| `input_source` | Text Input Sources (`TISSelectInputSource`) | asks the window in front to switch (`WM_INPUTLANGCHANGEREQUEST`) | GNOME through the shell where allowed; KDE `org.kde.keyboard`; X11 `setxkbmap` |
| `output_device`, `input_device` | Core Audio default devices (alerts follow the output) | read only: no public API to choose the default | `pactl set-default-sink` / `-source` |
| `input_volume` 0-100, `input_mute` | Core Audio, the input's volume and mute | Core Audio (`IAudioEndpointVolume`) | `pactl set-source-volume` / `-mute` |

- `get` returns `options` for the three chosen settings; a value is set by id or name and reported canonically (the
  source's id, the device's name). A choice that is not an option is `option_not_found` with the options, before
  anything changes.
- No microphone: the input settings are `unsupported` with that reason. A device without volume or mute control says
  so. `input_volume` reads back within 3.
- Background mode refuses `input_source` (it is the person's keyboard too) and lets the sound devices through.

## Checks

- Unit, against fakes (`test/v8.0-desktop-extras.test.mjs`, 23 tests): the alerts and their advice, the Linux machine
  reading, the options and the Linux and Windows parsers, the macOS settings read with a fake native module, a device
  that is not an option refused before anything changes, the default-app types and the Linux and Windows backends,
  what `open_application` refuses and what it runs, the clipboard helpers and argument checks, notification
  redaction, list and dismiss through a session, the status-icon parsers and a list and choose through a session,
  catalog placement, the read-only modes, background mode, the refusal advice and the tool guide.
- Live, macOS 26.2, 2026-12-09, reads only (`desktop_extras_reads`): the input source (ABC) and its options, two output
  devices, PDF in Preview with its candidates, Chrome as the browser, 15 status icons, the notifications list, the
  doctor's `machine` line (this Mac: disk 98% full with 8.3 GB free, memory low) and `control_status`.
- Live, macOS 26.2, 2026-12-09, changes put back (`scripts/live-v8-mac.mjs`): a notification sent, shown as Script
  Editor's banner, listed with its buttons and dismissed (`notification_roundtrip`); files and an image put on the
  clipboard and read back, the person's clipboard restored (`clipboard_files_image`); a `.command` file and a
  `vscode://` link refused, a scratch file opened in TextEdit (`open_path`); the Sound icon opened and its panel read,
  five items (`status_items_open`); the output moved from the Mac mini speakers to the LG display and undone
  (`output_device_switch`); `.json` moved from Xcode to VS Code and undone (`default_app_switch`); James confirmed the
  card's chips on the card (`card_machine_icons`). The clipboard run found that writing an `NSImage` puts nothing on
  the pasteboard when ImageIO cannot encode it as TIFF (a 2 x 1 PNG), while `writeObjects` reports success: the image
  now goes on as its own PNG bytes (or a PNG made from it) plus TIFF, and the write fails when neither is there.
- Native: the default-app, input-source, sound and machine functions compile and load on macOS; the Windows
  functions compile for `x86_64-pc-windows-msvc`. Windows and Linux routes are written and type-checked, not run
  (release run R1).
