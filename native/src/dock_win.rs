//! 8.0 (`dock`, docs/specs/v8/dock-taskbar.md K2): the Windows taskbar through public calls only.
//!
//! - Autohide and the edge: `SHAppBarMessage` (`ABM_GETSTATE`, `ABM_SETSTATE`, `ABM_GETTASKBARPOS`), applied live.
//! - Alignment (Windows 11): `TaskbarAl` under Explorer\Advanced (0 left, 1 centre; absent means centre), then a
//!   `WM_SETTINGCHANGE` "TraySettings" broadcast, which the Settings app sends for the same change.
//!
//! Position and size are not set here: Windows 11 keeps the taskbar at the bottom and has no size setting.

use serde_json::{json, Value};
use windows::core::{w, PCWSTR};
use windows::Win32::Foundation::{LPARAM, WPARAM};
use windows::Win32::System::Registry::{
    RegCloseKey, RegCreateKeyExW, RegOpenKeyExW, RegQueryValueExW, RegSetValueExW, HKEY, HKEY_CURRENT_USER, KEY_READ,
    KEY_SET_VALUE, REG_DWORD, REG_OPEN_CREATE_OPTIONS, REG_VALUE_TYPE,
};
use windows::Win32::UI::Shell::{SHAppBarMessage, APPBARDATA};
use windows::Win32::UI::WindowsAndMessaging::{
    FindWindowW, SendMessageTimeoutW, HWND_BROADCAST, SMTO_ABORTIFHUNG, WM_SETTINGCHANGE,
};

const ABM_GETSTATE: u32 = 0x4;
const ABM_GETTASKBARPOS: u32 = 0x5;
const ABM_SETSTATE: u32 = 0xA;
const ABS_AUTOHIDE: u32 = 0x1;
const ABS_ALWAYSONTOP: u32 = 0x2;
const ADVANCED: PCWSTR = w!("Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\Advanced");

fn appbar() -> APPBARDATA {
    APPBARDATA { cbSize: std::mem::size_of::<APPBARDATA>() as u32, ..Default::default() }
}

fn build_number() -> u32 {
    #[link(name = "ntdll")]
    extern "system" {
        fn RtlGetVersion(info: *mut windows::Win32::System::SystemInformation::OSVERSIONINFOW) -> i32;
    }
    let mut info = windows::Win32::System::SystemInformation::OSVERSIONINFOW::default();
    info.dwOSVersionInfoSize = std::mem::size_of_val(&info) as u32;
    unsafe { RtlGetVersion(&mut info) };
    info.dwBuildNumber
}

fn read_alignment_value() -> Option<u32> {
    unsafe {
        let mut key = HKEY::default();
        if RegOpenKeyExW(HKEY_CURRENT_USER, ADVANCED, 0, KEY_READ, &mut key).is_err() {
            return None;
        }
        let mut data = 0u32;
        let mut size = std::mem::size_of::<u32>() as u32;
        let mut kind = REG_VALUE_TYPE::default();
        let status = RegQueryValueExW(
            key,
            w!("TaskbarAl"),
            None,
            Some(&mut kind),
            Some(&mut data as *mut u32 as *mut u8),
            Some(&mut size),
        );
        let _ = RegCloseKey(key);
        (status.is_ok() && kind == REG_DWORD).then_some(data)
    }
}

fn write_alignment_value(value: u32) -> Result<(), String> {
    unsafe {
        let mut key = HKEY::default();
        let created = RegCreateKeyExW(
            HKEY_CURRENT_USER,
            ADVANCED,
            0,
            PCWSTR::null(),
            REG_OPEN_CREATE_OPTIONS(0),
            KEY_SET_VALUE,
            None,
            &mut key,
            None,
        );
        if created.is_err() {
            return Err(format!("could not open Explorer\\Advanced ({})", created.0));
        }
        let bytes = value.to_le_bytes();
        let status = RegSetValueExW(key, w!("TaskbarAl"), 0, REG_DWORD, Some(&bytes));
        let _ = RegCloseKey(key);
        if status.is_err() {
            return Err(format!("could not write TaskbarAl ({})", status.0));
        }
    }
    // Explorer applies the alignment on this broadcast, as it does when the Settings app changes it.
    let area: Vec<u16> = "TraySettings".encode_utf16().chain(std::iter::once(0)).collect();
    unsafe {
        SendMessageTimeoutW(
            HWND_BROADCAST,
            WM_SETTINGCHANGE,
            WPARAM(0),
            LPARAM(area.as_ptr() as isize),
            SMTO_ABORTIFHUNG,
            2000,
            None,
        );
    }
    Ok(())
}

/// `{edge, rect, autohide, alignment, build}`: `alignment` is `left` or `center` on Windows 11 (build 22000 and
/// later) and null before it.
pub fn taskbar_state() -> napi::Result<Value> {
    let build = build_number();
    let mut state_data = appbar();
    let state = unsafe { SHAppBarMessage(ABM_GETSTATE, &mut state_data) } as u32;
    let mut position = appbar();
    let found = unsafe { SHAppBarMessage(ABM_GETTASKBARPOS, &mut position) } != 0;
    let edge = if found {
        match position.uEdge {
            0 => Value::from("left"),
            1 => Value::from("top"),
            2 => Value::from("right"),
            3 => Value::from("bottom"),
            _ => Value::Null,
        }
    } else {
        Value::Null
    };
    let rect = if found {
        let rc = position.rc;
        json!({ "x": rc.left, "y": rc.top, "width": rc.right - rc.left, "height": rc.bottom - rc.top })
    } else {
        Value::Null
    };
    let alignment = if build >= 22000 {
        Value::from(if read_alignment_value() == Some(0) { "left" } else { "center" })
    } else {
        Value::Null
    };
    Ok(json!({
        "found": found,
        "edge": edge,
        "rect": rect,
        "autohide": state & ABS_AUTOHIDE != 0,
        "alignment": alignment,
        "build": build,
    }))
}

/// Applies `autohide` and `alignment` (each only when given), then replies with `taskbar_state` and `failures`.
pub fn taskbar_set(request: &crate::dock::TaskbarRequest) -> napi::Result<Value> {
    let mut failures: Vec<String> = Vec::new();
    if let Some(autohide) = request.autohide {
        let mut data = appbar();
        if let Ok(tray) = unsafe { FindWindowW(w!("Shell_TrayWnd"), PCWSTR::null()) } {
            data.hWnd = tray;
        }
        data.lParam = LPARAM(if autohide { ABS_AUTOHIDE } else { ABS_ALWAYSONTOP } as isize);
        unsafe { SHAppBarMessage(ABM_SETSTATE, &mut data) };
    }
    if let Some(alignment) = request.alignment.as_deref() {
        if build_number() < 22000 {
            failures.push("alignment: Windows 10 has no taskbar alignment setting".into());
        } else {
            let value = match alignment {
                "left" => Some(0),
                "center" | "centre" => Some(1),
                _ => None,
            };
            match value {
                Some(value) => {
                    if let Err(error) = write_alignment_value(value) {
                        failures.push(format!("alignment: {error}"));
                    }
                }
                None => failures.push(format!("alignment: {alignment} is not left or center")),
            }
        }
    }
    // Explorer takes a moment to lay the taskbar out again.
    std::thread::sleep(std::time::Duration::from_millis(300));
    let mut state = taskbar_state()?;
    state["failures"] = json!(failures);
    Ok(state)
}
