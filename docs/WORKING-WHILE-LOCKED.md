# Working while the screen is locked

People ask an agent to keep working after they lock the screen and walk away. This page says what this server can
do then, what it never does, and how to get full desktop work while you are away. The design is in
[`docs/specs/v8/locked-mode.md`](specs/v8/locked-mode.md).

## What the lock does to an agent

A locked screen leaves your apps running and your files readable. It changes where input goes:

- **macOS:** clicks and keys posted to the session type into the lock screen's password field. Captures of the
  display show the lock screen; the accessibility tree reads empty.
- **Windows:** input goes to the Winlogon desktop (the lock screen) or is dropped, and desktop duplication stops.
- **Linux:** GNOME closes every screen-sharing and remote-input session at the lock; KDE and X11 lockers take every
  injected event into their password prompt.

So this server never clicks or types while the screen is locked. Since 7.7 every such call returns `screen_locked`.
Since 8.0.2 the lock is read from more than one signal, so a lock the old check missed is caught:

| | Signals (any one says locked) |
|---|---|
| macOS | the session's lock flag; a lock screen window of `loginwindow` on screen (a public window list) |
| Windows | the session's lock state (an unknown state counts as locked); the secure desktop having the input |
| Linux | logind's `LockedHint`; a screen saver on the session bus answering `GetActive` (freedesktop, GNOME, Xfce, MATE, Cinnamon); a locker of yours running (`i3lock`, `swaylock`, `slock`, `xsecurelock`, `xlock`, `hyprlock`, `gtklock`, `waylock`) |

`screen_locked` names the signals that saw it (`signals`), and `control_status` shows `screen: {locked, since,
signals}`. An action in progress when the screen locks stops there, as it does for Pause: a drag lets go, held keys
come up, and the rest of a `run_steps` batch does not run. The display is no longer kept awake once the screen locks,
and on Linux it is not held at all, because the holds the desktop offers also stop the lock from coming.

## Locked mode: background work behind the lock (opt-in)

Some work needs no screen: a script that asks Mail for its unread count, a file written, the clipboard. Locked mode
lets that work go on while the screen is locked, and nothing else.

1. **The operator turns it on:** `COMPUTER_USE_ALLOW_LOCKED=true` (`allowLocked: true` for an embedding host). No tool
   argument does. That lists one more tool, `locked_mode`.
2. **An administrator can block it,** and the block wins:
   - macOS: a configuration profile with `AllowLocked` = false in the domain `ai.zavora.computer-use-mcp`;
   - Windows: `HKLM\SOFTWARE\Policies\Zavora\ComputerUseMcp`, `AllowLocked` (DWORD) = 0;
   - Linux: `/etc/computer-use-mcp/policy.json` with `{"allow_locked": false}`, owned by root and writable by no one
     else (a file that is not is ignored, and `doctor` says so).
3. **You agree before you lock.** The agent calls `locked_mode {action: "arm", task, apps, until_minutes}`, and the
   status card asks you: the task, the apps, the end time. You press Confirm or Cancel. Without a card the host asks;
   with neither, it is refused. It cannot be armed while the screen is locked.
4. **Behind the lock** these run: scripts addressed to the apps you allowed (no UI scripting, nothing that activates,
   nothing that sends, deletes, buys, posts or shares), file work except deleting, and the clipboard. Everything else
   returns `locked_route_unavailable`. `ask_person` and `confirm_action` wait, and you see them when you unlock: that
   is how the agent holds a send or a deletion for you.
5. **It ends** when you unlock, when its time is up (60 minutes by default, `COMPUTER_USE_LOCKED_MAX_MINUTES` up to
   480), when someone uses the keyboard or mouse while the screen is locked, when the session that armed it closes,
   on Stop, or on `locked_mode {action: "disarm"}`. Only the client that armed it works behind the lock.
6. **When you unlock** the card shows what ran ("While locked: 3 actions in Mail"), the agent's next result carries
   `unlocked_summary`, and every audit record of a call behind the lock has `behind_lock: true`.

Screen routes (reading one window, keys to one app, accessibility actions) are not admitted yet. Each will be, on an
OS build where `scripts/measure-locked.mjs` has measured that it works behind the lock and never reaches the lock
screen (`src/session/locked-routes.ts` lists them; it is empty).

## What this server never does

It never unlocks the screen, holds or stores your password, installs anything into the sign-in flow, changes your
lock, sleep or notification settings, covers an unlocked screen with a fake lock, or keeps the screen from locking.
Some products unlock the Mac for the agent; their issue trackers show what that costs (the unlock failing, a sign-in
rule replaced so a password no longer unlocks), and it needs a privileged system component an `npx` server cannot be.

## Full desktop work while you are away: a separate session

Work that needs the screen needs a screen your lock does not cover.

- **Linux:** `set_mode {mode: "agent_display"}` starts a private display (Xvfb) for the agent. No locker runs there, so
  since 8.0.2 the agent keeps working on it while your own screen is locked.
- **macOS:** run the server inside a macOS virtual machine (Tart or Lume on Apple silicon), signed in to its own
  account. The guest stays unlocked while your Mac locks; it cannot see your Mac's apps. macOS allows two macOS guests
  per Mac.
- **Windows:** run the server inside a virtual machine (Hyper-V) or on another account in its own session. Windows 11's
  agent workspace (an agent account in its own session) needs a packaged server and was in preview when this was
  written.
