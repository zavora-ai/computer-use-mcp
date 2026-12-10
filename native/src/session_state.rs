//! Is the desktop usable right now? (7.7.0, K5)
//!
//! A locked screen accepts no input and shows nothing worth capturing, yet every call used to proceed: clicks went to
//! the lock screen, captures came back black or failed with a raw API error. The session reports its state so the
//! server can refuse with `screen_locked` (or, on Windows, `session_disconnected` for a disconnected Remote Desktop
//! session and `secure_desktop` while a UAC prompt or the sign-in screen is up), and it can keep the display awake
//! while an agent works, so the screen does not lock under it in the first place.

use napi_derive::napi;

#[napi(object)]
pub struct SessionStateReport {
    /// `Some(true)` when the screen is locked; `None` when this platform or session cannot tell.
    pub locked: Option<bool>,
    /// Windows: the session's Remote Desktop connection is disconnected (input and capture go nowhere).
    pub disconnected: bool,
    /// Windows: the secure desktop (UAC prompt, sign-in, Ctrl+Alt+Del) has the input.
    pub secure_desktop: bool,
    /// macOS: this user's session is not the one on the console (fast user switching).
    pub off_console: bool,
    pub backend: String,
    pub detail: Option<String>,
    /// 8.0.2 (L1): every signal that said the screen is locked, by name (`cgsession`, `loginwindow_shield`,
    /// `wts_locked`, `wts_unknown`, `logind`, `screensaver:<service>`, `locker:<process>`). Empty when none did.
    pub signals: Vec<String>,
}

#[napi]
pub fn get_session_state() -> SessionStateReport {
    platform::state()
}

/// Prefix a capture or input failure with what the session says, when that explains it.
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
pub fn explain_capture_failure(detail: &str) -> String {
    let state = platform::state();
    if state.disconnected {
        format!("session_disconnected: the Remote Desktop session is disconnected, so nothing can be captured or driven until someone reconnects ({detail})")
    } else if state.locked == Some(true) {
        format!("screen_locked: the screen is locked, so nothing can be captured or driven until the person unlocks it ({detail})")
    } else if state.secure_desktop {
        format!("secure_desktop: a UAC prompt or the sign-in screen has the input, and Windows keeps other processes out of it ({detail})")
    } else {
        detail.to_string()
    }
}

/// Keep the display awake while an agent works (macOS: an IOKit `PreventUserIdleDisplaySleep` assertion; Windows:
/// `SetThreadExecutionState`). Idempotent; the server releases it after a quiet period. Returns whether it is held.
#[napi]
pub fn hold_display_awake(reason: String) -> bool {
    platform::hold_display_awake(&reason)
}

#[napi]
pub fn release_display_awake() {
    platform::release_display_awake();
}

#[cfg(target_os = "macos")]
mod platform {
    use super::SessionStateReport;
    use core_foundation::array::{CFArray, CFArrayRef};
    use core_foundation::base::{CFType, TCFType};
    use core_foundation::boolean::CFBoolean;
    use core_foundation::dictionary::{CFDictionary, CFDictionaryRef};
    use core_foundation::number::CFNumber;
    use core_foundation::string::{CFString, CFStringRef};
    use std::sync::Mutex;

    #[link(name = "CoreGraphics", kind = "framework")]
    extern "C" {
        fn CGSessionCopyCurrentDictionary() -> CFDictionaryRef;
        fn CGWindowListCopyWindowInfo(option: u32, relative_to_window: u32) -> CFArrayRef;
    }
    const K_CG_WINDOW_LIST_OPTION_ON_SCREEN_ONLY: u32 = 1;
    /// The screen saver window level (`CGWindowLevelForKey(kCGScreenSaverWindowLevelKey)`); the lock screen's shield
    /// sits at or above it.
    const SCREEN_SAVER_LEVEL: i64 = 1000;

    #[link(name = "IOKit", kind = "framework")]
    extern "C" {
        fn IOPMAssertionCreateWithName(
            assertion_type: CFStringRef,
            level: u32,
            name: CFStringRef,
            id: *mut u32,
        ) -> i32;
        fn IOPMAssertionRelease(id: u32) -> i32;
    }

    const K_IOPM_ASSERTION_LEVEL_ON: u32 = 255;
    static ASSERTION: Mutex<Option<u32>> = Mutex::new(None);

    fn flag(dict: &CFDictionary<CFString, CFType>, key: &'static str) -> Option<bool> {
        let value = dict.find(CFString::from_static_string(key))?;
        value.downcast::<CFBoolean>().map(bool::from)
    }

    /// 8.0.2 (L1): a window of loginwindow's on screen at the screen saver level or above: the lock screen's shield.
    /// Read through the public window list, so it holds if Apple renames the session key below. While the screen is
    /// unlocked loginwindow has no window on screen (checked on macOS 26.2).
    fn loginwindow_shield() -> bool {
        let raw = unsafe { CGWindowListCopyWindowInfo(K_CG_WINDOW_LIST_OPTION_ON_SCREEN_ONLY, 0) };
        if raw.is_null() {
            return false;
        }
        let windows: CFArray<CFDictionary<CFString, CFType>> = unsafe { CFArray::wrap_under_create_rule(raw) };
        let owner_key = CFString::from_static_string("kCGWindowOwnerName");
        let layer_key = CFString::from_static_string("kCGWindowLayer");
        let found = windows.iter().any(|window| {
            let owner = window.find(&owner_key).and_then(|value| value.downcast::<CFString>()).map(|name| name.to_string());
            let layer = window.find(&layer_key).and_then(|value| value.downcast::<CFNumber>()).and_then(|number| number.to_i64());
            owner.as_deref() == Some("loginwindow") && layer.unwrap_or(0) >= SCREEN_SAVER_LEVEL
        });
        found
    }

    pub fn state() -> SessionStateReport {
        let raw = unsafe { CGSessionCopyCurrentDictionary() };
        if raw.is_null() {
            // No window-server session at all (a daemon, SSH without the console).
            return SessionStateReport {
                locked: None,
                disconnected: false,
                secure_desktop: false,
                off_console: true,
                backend: "cg_session".into(),
                detail: Some("no window-server session".into()),
                signals: Vec::new(),
            };
        }
        let dict: CFDictionary<CFString, CFType> = unsafe { CFDictionary::wrap_under_create_rule(raw) };
        // The key is present (and true) only while the screen is locked. It is undocumented, so a second, public signal
        // is read beside it: either one says locked (8.0.2, L1).
        let mut signals = Vec::new();
        if flag(&dict, "CGSSessionScreenIsLocked").unwrap_or(false) {
            signals.push("cgsession".to_string());
        }
        if loginwindow_shield() {
            signals.push("loginwindow_shield".to_string());
        }
        let on_console = flag(&dict, "kCGSSessionOnConsoleKey").unwrap_or(true);
        SessionStateReport {
            locked: Some(!signals.is_empty()),
            disconnected: false,
            secure_desktop: false,
            off_console: !on_console,
            backend: "cg_session".into(),
            detail: None,
            signals,
        }
    }

    pub fn hold_display_awake(reason: &str) -> bool {
        let mut held = ASSERTION.lock().unwrap_or_else(|p| p.into_inner());
        if held.is_some() {
            return true;
        }
        let kind = CFString::from_static_string("PreventUserIdleDisplaySleep");
        let name = CFString::new(reason);
        let mut id: u32 = 0;
        let status = unsafe {
            IOPMAssertionCreateWithName(kind.as_concrete_TypeRef(), K_IOPM_ASSERTION_LEVEL_ON, name.as_concrete_TypeRef(), &mut id)
        };
        if status == 0 {
            *held = Some(id);
            true
        } else {
            false
        }
    }

    pub fn release_display_awake() {
        if let Some(id) = ASSERTION.lock().unwrap_or_else(|p| p.into_inner()).take() {
            unsafe {
                IOPMAssertionRelease(id);
            }
        }
    }
}

#[cfg(target_os = "windows")]
mod platform {
    use super::SessionStateReport;
    use std::sync::atomic::{AtomicBool, Ordering};
    use windows::Win32::System::Power::{SetThreadExecutionState, ES_CONTINUOUS, ES_DISPLAY_REQUIRED, ES_SYSTEM_REQUIRED};
    use windows::Win32::System::RemoteDesktop::*;
    use windows::Win32::System::StationsAndDesktops::{
        CloseDesktop, GetUserObjectInformationW, OpenInputDesktop, DESKTOP_ACCESS_FLAGS, DESKTOP_CONTROL_FLAGS, UOI_NAME,
    };

    static AWAKE: AtomicBool = AtomicBool::new(false);
    const WTS_SESSIONSTATE_LOCK: u32 = 0;
    const WTS_SESSIONSTATE_UNLOCK: u32 = 1;
    /// 8.0.2 (L1): Windows cannot tell; counted as locked.
    const WTS_SESSIONSTATE_UNKNOWN: u32 = 0xFFFF_FFFF;

    fn session_flags() -> Option<(Option<bool>, bool)> {
        unsafe {
            let mut buffer = windows::core::PWSTR::null();
            let mut bytes: u32 = 0;
            WTSQuerySessionInformationW(
                WTS_CURRENT_SERVER_HANDLE,
                WTS_CURRENT_SESSION,
                WTSSessionInfoEx,
                &mut buffer,
                &mut bytes,
            )
            .ok()?;
            let info = &*(buffer.0 as *const WTSINFOEXW);
            let level1 = &info.Data.WTSInfoExLevel1;
            let locked = match level1.SessionFlags as u32 {
                WTS_SESSIONSTATE_LOCK | WTS_SESSIONSTATE_UNKNOWN => Some(true),
                WTS_SESSIONSTATE_UNLOCK => Some(false),
                _ => None,
            };
            let disconnected = level1.SessionState == WTSDisconnected;
            WTSFreeMemory(buffer.0 as *mut _);
            Some((locked, disconnected))
        }
    }

    /// The input desktop's name: "Default" normally, "Winlogon" for the sign-in, lock and UAC secure desktop. Opening
    /// it fails outright while the secure desktop is up for a normal process.
    fn input_desktop_is_secure() -> bool {
        unsafe {
            match OpenInputDesktop(DESKTOP_CONTROL_FLAGS(0), false, DESKTOP_ACCESS_FLAGS(0x0001)) {
                Err(_) => true,
                Ok(desktop) => {
                    let mut name = [0u16; 64];
                    let mut needed: u32 = 0;
                    let ok = GetUserObjectInformationW(
                        windows::Win32::Foundation::HANDLE(desktop.0),
                        UOI_NAME,
                        Some(name.as_mut_ptr() as *mut _),
                        (name.len() * 2) as u32,
                        Some(&mut needed),
                    )
                    .is_ok();
                    let _ = CloseDesktop(desktop);
                    let text = String::from_utf16_lossy(&name).trim_end_matches('\0').to_string();
                    ok && !text.eq_ignore_ascii_case("Default")
                }
            }
        }
    }

    pub fn state() -> SessionStateReport {
        let (locked, disconnected) = session_flags().unwrap_or((None, false));
        let secure_desktop = input_desktop_is_secure();
        let mut signals = Vec::new();
        if locked == Some(true) {
            signals.push("wts_locked".to_string());
        }
        if secure_desktop {
            signals.push("secure_desktop".to_string());
        }
        SessionStateReport {
            locked,
            disconnected,
            secure_desktop,
            off_console: false,
            backend: "wts".into(),
            detail: None,
            signals,
        }
    }

    pub fn hold_display_awake(_reason: &str) -> bool {
        // Thread-bound: every N-API call runs on the same thread, which is the one that releases it.
        let previous = unsafe { SetThreadExecutionState(ES_CONTINUOUS | ES_DISPLAY_REQUIRED | ES_SYSTEM_REQUIRED) };
        let held = previous.0 != 0;
        AWAKE.store(held, Ordering::Release);
        held
    }

    pub fn release_display_awake() {
        if AWAKE.swap(false, Ordering::AcqRel) {
            unsafe {
                SetThreadExecutionState(ES_CONTINUOUS);
            }
        }
    }
}

#[cfg(target_os = "linux")]
mod platform {
    use super::SessionStateReport;

    /// logind's `LockedHint` for this session: set by gnome-shell and kscreenlocker, not by xss-lock (and, from their
    /// sources, not by light-locker or xfce4-screensaver either).
    fn logind_hint() -> (Option<bool>, String, Option<String>) {
        let session = std::env::var("XDG_SESSION_ID").unwrap_or_else(|_| "self".into());
        match crate::linux_tools::output("loginctl", &["show-session", &session, "-p", "LockedHint", "--value"]) {
            Ok(out) if out.status.success() => {
                let value = String::from_utf8_lossy(&out.stdout).trim().to_ascii_lowercase();
                let hint = match value.as_str() {
                    "yes" => Some(true),
                    "no" => Some(false),
                    _ => None,
                };
                (hint, "logind".into(), None)
            }
            Ok(out) => (None, "logind".into(), Some(String::from_utf8_lossy(&out.stderr).trim().chars().take(200).collect())),
            Err(error) => (None, "none".into(), Some(error.reason)),
        }
    }

    /// 8.0.2 (L1): the screen savers that answer `GetActive` on the session bus. A service is asked only when it has an
    /// owner (`NameHasOwner`), so asking never starts one.
    const SCREEN_SAVERS: [(&str, &str); 5] = [
        ("org.freedesktop.ScreenSaver", "/org/freedesktop/ScreenSaver"),
        ("org.gnome.ScreenSaver", "/org/gnome/ScreenSaver"),
        ("org.xfce.ScreenSaver", "/org/xfce/ScreenSaver"),
        ("org.mate.ScreenSaver", "/org/mate/ScreenSaver"),
        ("org.cinnamon.ScreenSaver", "/org/cinnamon/ScreenSaver"),
    ];
    static BUS: std::sync::Mutex<Option<zbus::blocking::Connection>> = std::sync::Mutex::new(None);

    /// Each screen saver's answer: `Some(true)` active (locked), `Some(false)` not, absent when it is not running.
    fn screen_savers() -> Vec<(&'static str, bool)> {
        let mut bus = match BUS.lock() {
            Ok(guard) => guard,
            Err(poisoned) => poisoned.into_inner(),
        };
        if bus.is_none() {
            *bus = zbus::blocking::Connection::session().ok();
        }
        let Some(connection) = bus.as_ref() else {
            return Vec::new();
        };
        let Ok(dbus) = zbus::blocking::Proxy::new(connection, "org.freedesktop.DBus", "/org/freedesktop/DBus", "org.freedesktop.DBus") else {
            return Vec::new();
        };
        let mut answers = Vec::new();
        for (name, path) in SCREEN_SAVERS {
            let owned: bool = dbus.call("NameHasOwner", &(name,)).unwrap_or(false);
            if !owned {
                continue;
            }
            let active = zbus::blocking::Proxy::new(connection, name, path, name).and_then(|proxy| proxy.call::<_, _, bool>("GetActive", &()));
            if let Ok(active) = active {
                answers.push((name, active));
            }
        }
        answers
    }

    /// 8.0.2 (L1): screen lockers that are running only while the screen is locked, by process name, for this user.
    const LOCKERS: [&str; 8] = ["i3lock", "swaylock", "slock", "xsecurelock", "xlock", "hyprlock", "gtklock", "waylock"];

    fn running_lockers() -> Vec<String> {
        use std::os::unix::fs::MetadataExt;
        let uid = unsafe { libc::getuid() };
        let Ok(entries) = std::fs::read_dir("/proc") else {
            return Vec::new();
        };
        let mut found = Vec::new();
        for entry in entries.flatten() {
            let name = entry.file_name();
            let Some(pid) = name.to_str().filter(|text| text.bytes().all(|b| b.is_ascii_digit())) else {
                continue;
            };
            if entry.metadata().map(|meta| meta.uid() != uid).unwrap_or(true) {
                continue;
            }
            let Ok(comm) = std::fs::read_to_string(format!("/proc/{pid}/comm")) else {
                continue;
            };
            let comm = comm.trim();
            if LOCKERS.contains(&comm) && !found.iter().any(|seen: &String| seen == comm) {
                found.push(comm.to_string());
            }
        }
        found
    }

    pub fn state() -> SessionStateReport {
        // logind knows whether this session is locked (LockedHint), on X11 and Wayland alike, when the locker tells it.
        // 8.0.2 (L1): the screen savers on the session bus and the lockers that run only while locked are read beside
        // it, and any one of them saying locked is enough.
        let (hint, backend, detail) = logind_hint();
        let savers = screen_savers();
        let lockers = running_lockers();
        let mut signals = Vec::new();
        if hint == Some(true) {
            signals.push("logind".to_string());
        }
        for (name, active) in &savers {
            if *active {
                signals.push(format!("screensaver:{name}"));
            }
        }
        for locker in &lockers {
            signals.push(format!("locker:{locker}"));
        }
        let locked = if !signals.is_empty() {
            Some(true)
        } else if hint == Some(false) || !savers.is_empty() {
            Some(false)
        } else {
            None
        };
        SessionStateReport {
            locked,
            disconnected: false,
            secure_desktop: false,
            off_console: false,
            backend,
            detail,
            signals,
        }
    }

    /// 8.0: keep the display awake through the desktop's own inhibitor on the session bus: the freedesktop
    /// ScreenSaver interface (KDE, Xfce, and most others), else GNOME's session manager with the idle flag (8). Both
    /// end when the caller's connection closes, so the connection is kept with the cookie.
    struct Held {
        connection: zbus::blocking::Connection,
        cookie: u32,
        gnome: bool,
    }
    static HELD: std::sync::Mutex<Option<Held>> = std::sync::Mutex::new(None);

    const SCREENSAVER: (&str, &str, &str) =
        ("org.freedesktop.ScreenSaver", "/org/freedesktop/ScreenSaver", "org.freedesktop.ScreenSaver");
    const GNOME_SESSION: (&str, &str, &str) =
        ("org.gnome.SessionManager", "/org/gnome/SessionManager", "org.gnome.SessionManager");

    fn proxy<'a>(
        connection: &'a zbus::blocking::Connection,
        (name, path, interface): (&'static str, &'static str, &'static str),
    ) -> zbus::Result<zbus::blocking::Proxy<'a>> {
        zbus::blocking::Proxy::new(connection, name, path, interface)
    }

    pub fn hold_display_awake(reason: &str) -> bool {
        let mut held = match HELD.lock() {
            Ok(guard) => guard,
            Err(poisoned) => poisoned.into_inner(),
        };
        if held.is_some() {
            return true;
        }
        let Ok(connection) = zbus::blocking::Connection::session() else {
            return false;
        };
        let screensaver = proxy(&connection, SCREENSAVER)
            .and_then(|p| p.call::<_, _, u32>("Inhibit", &("computer-use-mcp", reason)));
        if let Ok(cookie) = screensaver {
            *held = Some(Held { connection, cookie, gnome: false });
            return true;
        }
        let gnome = proxy(&connection, GNOME_SESSION)
            .and_then(|p| p.call::<_, _, u32>("Inhibit", &("computer-use-mcp", 0u32, reason, 8u32)));
        if let Ok(cookie) = gnome {
            *held = Some(Held { connection, cookie, gnome: true });
            return true;
        }
        false
    }

    pub fn release_display_awake() {
        let mut held = match HELD.lock() {
            Ok(guard) => guard,
            Err(poisoned) => poisoned.into_inner(),
        };
        if let Some(h) = held.take() {
            let _ = if h.gnome {
                proxy(&h.connection, GNOME_SESSION).and_then(|p| p.call::<_, _, ()>("Uninhibit", &(h.cookie,)))
            } else {
                proxy(&h.connection, SCREENSAVER).and_then(|p| p.call::<_, _, ()>("UnInhibit", &(h.cookie,)))
            };
        }
    }
}
