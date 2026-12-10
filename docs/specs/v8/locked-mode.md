# Locked mode: background work behind the lock (8.0.2, built; L2 runs open)

Asked on 2026-12-10: "research on how computer use can run on a local computer using a flag allow locked computer
use", then, after the research and a look at OpenAI's locked use, "how can we align and improve" and "create a spec".
The research found that no system lets an agent keep clicking and typing in the person's own locked session, and that
the lock leaves processes running and files readable, but changes where input goes. Input posted system-wide types into
the macOS lock screen's password field ([cmux #48965](https://github.com/manaflow-ai/cmux/pull/48965), measured);
on Windows the input desktop switches to Winlogon, keys go "to the lockscreen"
([Microsoft Q&A 451992](https://learn.microsoft.com/en-us/answers/questions/451992/windows-locked-sending-virtual-mouse-and-keyboard))
and desktop duplication stops
([DuplicateOutput](https://learn.microsoft.com/en-us/windows/win32/api/dxgi1_2/nf-dxgi1_2-idxgioutput1-duplicateoutput));
KDE and X11 lockers take every injected event into their prompt (read from source and the
[XTEST spec](https://xorg.freedesktop.org/archive/X11R7.7/doc/xextproto/xtest.html)); GNOME closes every portal
capture and input session at the lock ([mutter](https://github.com/GNOME/mutter/blob/main/src/backends/meta-dbus-session-manager.c)).

OpenAI's locked use ([docs](https://learn.chatgpt.com/docs/computer-use), macOS only) gets around that by unlocking the
Mac through an authorization plug-in for each task. Its own issue tracker shows what that costs: the unlock fails after
a display-sleep lock ([#37231](https://github.com/openai/codex/issues/37231)) or pauses on input nobody made
([#63086](https://github.com/openai/codex/issues/63086)); an old plug-in stays installed and reports OK
([#53549](https://github.com/openai/codex/issues/53549)); turning it on replaces the `system.login.screensaver` rule,
so a Mac that signs in through Entra Platform SSO no longer takes its password
([#47470](https://github.com/openai/codex/issues/47470)); and its service lights the locked display every ten minutes
([#45101](https://github.com/openai/codex/issues/45101)).

This spec matches what people want from that (start a task, walk away, find the machine still locked and the work
done) without unlocking anything. It is narrower: work behind the lock runs only through routes that do not need the
screen, and a route is admitted only after it has been measured on that system.

## Rules that hold in every part

- **The lock is never opened, delayed or weakened.** No unlock, no authorization plug-in, no stored password, no change
  to authorization rules, lock settings, sleep settings or notification previews, no curtain over an unlocked screen,
  no `tscon` or loopback Remote Desktop, and no keep-awake that stops the lock from coming.
- **Nothing is ever typed or clicked into a lock screen, a greeter or a sign-in prompt.** While locked, no input goes
  to the session as a whole; input goes to a named app's process or through its own API, or not at all.
- **Unknown is locked.** When the server cannot tell whether the screen is locked, it acts as if it is. As built: any
  one signal saying locked wins over the others, and Windows' unknown session state counts as locked. On Linux with no
  signal at all (no logind, no screen saver on the bus, no locker running) the state stays unknown, as before, because
  a desktop with no locker would otherwise refuse every call.
- **The person agrees at the machine, before locking.** No tool argument turns locked mode on, and an administrator can
  block it.
- **Nothing that cannot be undone happens behind the lock.** Sending, buying, deleting, posting and sharing wait for the
  person.

## L1. Lock detection that fails closed (no flag; protects everyone today)

Today the server reads the lock once per call, cached for a second (`sessionRefusal`, `src/session.ts`), from
`getSessionState` (`native/src/session_state.rs`). Two readings can say "unlocked" while a locker holds the screen.

| | Today | Change |
|---|---|---|
| macOS | `CGSSessionScreenIsLocked` from `CGSessionCopyCurrentDictionary`, undocumented and absent from the SDK headers; a missing key reads as unlocked (`unwrap_or(false)`), so a key Apple renames or drops reads as unlocked | Locked when any of: that key is true (`cgsession`); a `loginwindow` window at the screen-saver level or above is on screen (`loginwindow_shield`, `CGWindowListCopyWindowInfo`, public). Built with these two. The `com.apple.screenIsLocked` / `screenIsUnlocked` distributed notifications, which Apple calls "implementation details rather than API" ([850327](https://developer.apple.com/forums/thread/850327)), are left out: they need a run loop the addon does not keep. `signals` names the signals that said locked; measured on macOS 26.2 while unlocked: no `loginwindow` window, nothing above layer 25 |
| Windows | `WTSSessionInfoEx` session flags, the input desktop's name, Remote Desktop disconnected | Unknown session flags (`WTS_SESSIONSTATE_UNKNOWN`) count as locked. Unchanged otherwise |
| Linux | logind `LockedHint` only. gnome-shell and kscreenlocker set it ([screenShield.js](https://github.com/GNOME/gnome-shell/blob/main/js/ui/screenShield.js), [logind.cpp](https://github.com/KDE/kscreenlocker/blob/master/logind.cpp)); xss-lock does not ([xss-lock #15](https://bitbucket.org/raymonad/xss-lock/issues/15/manage-loginds-lockedhint)), and light-locker and xfce4-screensaver do not appear to | Locked when any of: `LockedHint` (`logind`); `GetActive` on the session bus from the freedesktop, GNOME, Xfce, MATE or Cinnamon screen saver (`screensaver:<name>`; each asked only when `NameHasOwner` says it runs, so nothing is started); a locker of this user running, read from `/proc` (`locker:<name>`: `i3lock`, `swaylock`, `slock`, `xsecurelock`, `xlock`, `hyprlock`, `gtklock`, `waylock`). Built. Left out: xscreensaver (it runs all the time and its lock state needs `xscreensaver-command`); light-locker answers the freedesktop `GetActive`. On i3 with xss-lock the server before 8.0.2 could read "unlocked" and send XTEST typing into i3lock |

- **Inside a batch.** `run_steps` (up to 30 steps), `tree_run`, `mouse_strokes` (up to 200 strokes) and `stroke_loop`
  read the state again before each step or stroke, with a 250 ms cache, and stop with `screen_locked` and the steps not
  run, as they do for a pause. A drag in flight is released. As built: every mutating call reads the lock every 250 ms
  while it runs and aborts its signal when the screen locks (the same signal Pause aborts), so batches, strokes, drags
  and waits stop wherever they are; the result says `stopped_by: "screen_locked"`.
- **Keep-awake.** It is held for ten minutes after the last mutating call (`keepAwake`, `src/session.ts`) and nothing
  releases it at a lock, so on macOS and Windows it may keep a locked display lit (not measured). Release it as soon as
  the machine poll sees the lock, and do not take it again until the screen is unlocked. On Linux the hold is an
  `org.freedesktop.ScreenSaver` / GNOME idle inhibit, which by its name stops the screensaver that locks: drop it. Whether
  the macOS and Windows holds delay an idle lock is measured in L2, and if they do the tail drops from ten minutes to
  60 s.
- **The agent display.** On Linux, `set_mode {mode: "agent_display"}` drives a private Xvfb display that no locker
  covers, yet today the person's lock refuses it too. While the mode is `agent_display`, the person's lock does not
  refuse capture and input aimed at that display.
- **One name, one meaning.** `set_mode` already returns `locked` for a mode the operator pinned (`modeFromEnv`,
  `src/session/background-mode.ts`). The screen lock is reported as `screen.locked`, never a bare `locked`.

Tests: the mock native's session state in each combination (key true, key missing with each other signal, dictionary
missing, each Linux signal alone), a batch that locks at step 3, keep-awake released at a lock, `agent_display` not
refused. Proposed for 8.0.2.

## L2. Measuring what survives the lock

`scripts/measure-locked.mjs` runs each route below in each state, in throwaway virtual machines only, and writes the
result to `docs/reviews/<date>-locked-routes.md` and to the table L4 reads (`src/session/locked-routes.ts`).

- **States:** unlocked; locked by the person (the shortcut); locked by idle (display sleep); two minutes after that with
  the display asleep; another user on the console (fast user switching, Windows Switch user); on Windows also a
  disconnected Remote Desktop session.
- **Routes:** system-wide key and click; key and click to a process (macOS `CGEventPostToPid`); window capture by id,
  display capture, OCR on the window capture; accessibility read, press and set value (AX, UI Automation patterns,
  AT-SPI actions); Apple Events to a scriptable app with no UI scripting; PowerShell and COM with no UI; app D-Bus;
  activation and launch; the clipboard; files.
- **Systems:** macOS 26 and 27.3 (Tart or Lume guests), Windows 11 24H2/25H2 and 10 22H2, GNOME 50/51, Plasma 6.8,
  XFCE with xfce4-screensaver and with light-locker, i3 with xss-lock and i3lock.
- **Safety:** the guest's account has a throwaway password. While locked the script types only `zq-probe` and never
  presses Return or Enter, so nothing it types can be submitted; each case records whether the text reached the lock
  screen (`unsafe`) rather than the app.
- **Result per case:** `works`, `dropped` (no error, no effect), `refused` (an error), `unsafe` (reached the lock
  screen), with the OS build.

What the research expects, to be confirmed or not: on macOS window capture by id until the display sleeps and keys to a
process with one visible window ([cmux #67565](https://github.com/manaflow-ai/cmux/pull/67565)), an empty
accessibility tree; on Windows nothing on the screen, UI Automation unknown; on GNOME and KDE AT-SPI untouched by the
lock (not run); on every system scripts and files.

## L3. The flag, the administrator and the person's consent

- **Operator:** `COMPUTER_USE_ALLOW_LOCKED=true`, or `allowLocked: true` for an embedding host. Off by default. No
  tool argument turns it on.
- **Administrator:** a block wins over the flag.
  - macOS: the managed preference `AllowLocked = false` in the domain `ai.zavora.computer-use-mcp`
    (read from `/Library/Managed Preferences`, owned by root, so only a profile sets it).
  - Windows: `HKLM\SOFTWARE\Policies\Zavora\ComputerUseMcp`, `AllowLocked` (DWORD 0).
  - Linux: `/etc/computer-use-mcp/policy.json` with `{"allow_locked": false}`, owned by root and not writable by others
    (ignored otherwise, with a `doctor` warning).
- **The person:** `locked_mode {action: "arm", task, apps, until_minutes}` shows the request on the status card: what
  the agent will do, the apps, the end time, and that it will not click or type on the screen. The person presses
  Confirm or Cancel (the card's confirmation, as `confirm_action` uses). Without a card the host's elicitation asks;
  with neither it is refused (`locked_mode_needs_consent`).
  Arming is refused while the screen is locked: the person cannot see the card.
- **Limits:** `until_minutes` up to `COMPUTER_USE_LOCKED_MAX_MINUTES` (default 60, at most 480). Only the apps named at
  consent can be targeted, and a script must address only them (the existing match on the script body; defence in
  depth, not a boundary). Only the MCP session that armed it may act behind the lock.
- **It ends** when the time is up, when the screen is unlocked, when physical input arrives while locked (someone is at
  the machine), when the session that armed it closes, on Stop, and on `locked_mode {action: "disarm"}`. It is never
  carried across a server restart.
- `doctor` reports `locked_mode` (pass, or warn when blocked or a policy file was ignored), and `locked_mode {}`
  reports `{available, blocked_by, max_minutes, armed, ...}`. `policy_status` is unchanged: its output schema is strict,
  and the desktop profile's tool list is within 300 bytes of its budget.

## L4. What runs behind the lock

While locked mode is armed and the screen is locked, every mutating and capture call goes through `lockedRoute(tool,
args, platform, measured)`, built like `backgroundRoute` and narrower than it. A call it does not take is refused with
`locked_route_unavailable`, saying what would work, with a `next_call` when one exists.

| | From the first release | Once L2 has measured it on that OS build | Always refused |
|---|---|---|---|
| macOS | `run_script` with Apple Events to a named, scriptable app (no `System Events` UI scripting, nothing that activates); `filesystem` within the roots; the clipboard; app MCP servers and bridges | Window capture by id and OCR on it, until the display sleeps; keys to a named app's process when it has one visible window, never secret-shaped text | System-wide input; display capture; activation and launch; accessibility targeting (the tree reads empty) |
| Windows | PowerShell and COM with no UI; `filesystem`; `registry` reads | UI Automation Invoke, Value and Toggle on named apps; window-message keys; `PrintWindow` capture of a named window | `SendInput`; `SetForegroundWindow`; Desktop Duplication and BitBlt capture; OCR; anything on the secure desktop |
| Linux | Scripts and app D-Bus; `filesystem`; `agent_display` (L1) | AT-SPI actions, editable text and value on named apps | libei, ydotool and XTEST to the person's display; portal capture; KDE window streams |

On every system it also refuses: any call aimed at a lock screen, greeter or sign-in process (`loginwindow`,
`Winlogon`, `LogonUI`, gnome-shell's unlock dialog, `kscreenlocker_greet`, xscreensaver, i3lock, light-locker, display
manager greeters) and any password field; `system_settings` changes; `registry` writes; `dock`; `arrange_windows`;
`process_kill`; `empty_trash`; `open_application`; system keys and shortcuts; `hold_key`; drags, strokes and touch;
`drop_files`; `record_screen`; a click on a label in `COMPUTER_USE_CONFIRM_LABELS`.

- **What waits for the person.** `ask_person`, `confirm_action` and `hand_off` called while locked put their card up
  at unlock; the call waits, with progress every 20 s, until its timeout. That is how the agent holds a send, a purchase
  or a deletion until the person is back.
- **A new OS build** that L2 has not measured gets only the first column.

## L5. Reporting, audit, and the summary at unlock

- `control_status` gains `screen: {locked, since, signals}` and `locked_mode: {armed, task, apps, until, ended,
  reason}`.
- Every result produced while locked carries `behind_lock: true`, and so does its audit record.
- **At unlock** the card shows what happened while the screen was locked: how many actions, in which apps, how many
  refused, and why locked mode ended, with the list on request. The agent's next result carries `unlocked_summary` once.
- The generated server instructions (`src/instructions.ts`) describe locked mode only when the flag is on and it is not
  blocked.
- README, AGENTS.md and the `computer-use` skill say what it does and does not do, per OS, from the L2 table.

## L6. Full desktop work while away: a separate session (documented, not built)

Work that needs the screen runs in a session the person's lock does not cover. That is where Microsoft (agent
workspace), the RPA products and Anthropic's own reference setup put it.

- Linux: `agent_display`, once L1 lets it run while the person's screen is locked.
- macOS and Windows: the server inside a virtual machine (Tart or Lume on a Mac, Hyper-V on Windows); the host can lock
  while the guest works. A page in `docs/` with the setup and its limits (two macOS guests per Mac).
- Windows agent workspace: watched; it needs a packaged server and was still in preview when this was written.

## Tasks

| # | Task | Status | Where |
|---|---|---|---|
| L1a | macOS: two lock signals (the notifications left out) | done | `native/src/session_state.rs` |
| L1b | Linux: ScreenSaver `GetActive` and known lockers beside `LockedHint` | done, compiled in CI, not run on Linux | `native/src/session_state.rs` |
| L1c | Windows: unknown session flags count as locked | done, compiled in CI, not run on Windows | `native/src/session_state.rs` |
| L1d | Lock read before each step and stroke in batches | done (read every 250 ms during a call) | `src/session.ts`, `src/session/stroke-loop.ts` |
| L1e | Keep-awake released at a lock; Linux idle inhibit dropped | done | `src/session.ts`, `native/src/session_state.rs` |
| L1f | `agent_display` not refused by the person's lock | done | `src/session.ts` |
| L2 | Measurement script and the first runs | script written; runs need virtual machines | `scripts/measure-locked.mjs` |
| L3 | Flag, administrator block, consent card, limits, ending | done (consent through the existing confirmation card) | `src/session/locked-mode.ts`, `libexec/*-status-card.*` |
| L4 | `lockedRoute` and the route table | done (first column only until L2) | `src/session/locked-mode.ts`, `src/session/locked-routes.ts` |
| L5 | `control_status`, audit marks, the summary at unlock, instructions, docs | done (the `computer-use` skill not yet) | `src/session.ts`, `src/instructions.ts` |
| L6 | Separate sessions page | done, in `docs/WORKING-WHILE-LOCKED.md` | `docs/` |

## Open questions

1. Versions: built together for 8.0.2; L2's runs and the screen routes they admit can follow in 8.0.x.
2. The keep-awake tail: 60 s if L2 shows the hold delays an idle lock, or no hold at all?
3. The administrator identifiers (`ai.zavora.computer-use-mcp`, `HKLM\SOFTWARE\Policies\Zavora\ComputerUseMcp`,
   `/etc/computer-use-mcp/policy.json`).
4. The default and largest time limits (60 and 480 minutes).
5. A notification on the lock screen while locked mode runs would tell the person at a glance, and tell a passer-by the
   machine is being worked. Proposed: none.
