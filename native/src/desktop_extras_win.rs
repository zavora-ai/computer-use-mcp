//! 8.0 (docs/specs/v8/desktop-extras.md): the Windows side of the desktop extras that need Win32 calls: the battery
//! and memory load for the status card, and the keyboard layouts. Sound devices, notifications and the tray run from
//! TypeScript through PowerShell.

use serde_json::{json, Value};
use windows::Win32::Foundation::{LPARAM, WPARAM};
use windows::Win32::Globalization::{GetLocaleInfoEx, LCIDToLocaleName, LOCALE_SLOCALIZEDDISPLAYNAME};
use windows::Win32::System::Power::{GetSystemPowerStatus, SYSTEM_POWER_STATUS};
use windows::Win32::System::SystemInformation::{GlobalMemoryStatusEx, MEMORYSTATUSEX};
use windows::Win32::UI::Input::KeyboardAndMouse::{GetKeyboardLayout, GetKeyboardLayoutList, HKL};
use windows::Win32::UI::WindowsAndMessaging::{GetForegroundWindow, GetWindowThreadProcessId, PostMessageW, WM_INPUTLANGCHANGEREQUEST};
use windows::core::PCWSTR;

pub fn machine_status() -> Value {
    let mut power = SYSTEM_POWER_STATUS::default();
    let battery = if unsafe { GetSystemPowerStatus(&mut power) }.is_ok() && power.BatteryFlag != 128 && power.BatteryFlag != 255 {
        let on_battery = power.ACLineStatus == 0;
        json!({
            "percent": if power.BatteryLifePercent == 255 { Value::Null } else { json!(power.BatteryLifePercent) },
            "charging": power.BatteryFlag & 8 != 0,
            "on_battery": on_battery,
            "minutes_left": if on_battery && power.BatteryLifeTime != u32::MAX { json!(power.BatteryLifeTime / 60) } else { Value::Null },
        })
    } else {
        Value::Null
    };
    let mut memory = MEMORYSTATUSEX { dwLength: std::mem::size_of::<MEMORYSTATUSEX>() as u32, ..Default::default() };
    let load = if unsafe { GlobalMemoryStatusEx(&mut memory) }.is_ok() { Some(memory.dwMemoryLoad) } else { None };
    let level = load.map(|l| if l >= 95 { "critical" } else if l >= 90 { "warn" } else { "normal" });
    json!({ "battery": battery, "thermal": Value::Null, "memory": level, "memory_load": load })
}

fn layout_id(layout: HKL) -> String {
    format!("{:08x}", layout.0 as usize as u64 & 0xffff_ffff)
}

fn layout_name(layout: HKL) -> String {
    let language = (layout.0 as usize & 0xffff) as u32;
    let mut locale = [0u16; 85];
    let written = unsafe { LCIDToLocaleName(language, Some(&mut locale), 0) };
    if written <= 0 {
        return layout_id(layout);
    }
    let mut display = [0u16; 256];
    let got = unsafe { GetLocaleInfoEx(PCWSTR(locale.as_ptr()), LOCALE_SLOCALIZEDDISPLAYNAME, Some(&mut display)) };
    if got <= 0 {
        return String::from_utf16_lossy(&locale[..(written as usize).saturating_sub(1)]);
    }
    String::from_utf16_lossy(&display[..(got as usize).saturating_sub(1)])
}

fn layouts() -> Vec<HKL> {
    let count = unsafe { GetKeyboardLayoutList(None) };
    if count <= 0 {
        return Vec::new();
    }
    let mut list = vec![HKL::default(); count as usize];
    let got = unsafe { GetKeyboardLayoutList(Some(&mut list)) };
    list.truncate(got.max(0) as usize);
    list
}

fn foreground_layout() -> HKL {
    unsafe {
        let window = GetForegroundWindow();
        let thread = GetWindowThreadProcessId(window, None);
        GetKeyboardLayout(thread)
    }
}

pub fn input_sources() -> Value {
    let current = foreground_layout();
    let sources: Vec<Value> = layouts().into_iter().map(|layout| json!({ "id": layout_id(layout), "name": layout_name(layout) })).collect();
    json!({ "current": { "id": layout_id(current), "name": layout_name(current) }, "sources": sources })
}

/// Ask the window in front to switch to an installed layout (by id or name): Windows keeps a layout per thread, so the
/// request goes to the foreground window, as the language bar does.
pub fn select_input_source(wanted: String) -> Value {
    let lower = wanted.to_lowercase();
    let all = layouts();
    let found = all.iter().copied().find(|layout| layout_id(*layout) == lower).or_else(|| all.iter().copied().find(|layout| layout_name(*layout).to_lowercase() == lower));
    let Some(layout) = found else {
        return json!({ "ok": false, "error": "not_enabled", "sources": all.iter().map(|l| json!({ "id": layout_id(*l), "name": layout_name(*l) })).collect::<Vec<_>>() });
    };
    let posted = unsafe { PostMessageW(GetForegroundWindow(), WM_INPUTLANGCHANGEREQUEST, WPARAM(0), LPARAM(layout.0 as isize)) };
    if posted.is_err() {
        return json!({ "ok": false, "error": "The window in front did not take the request." });
    }
    std::thread::sleep(std::time::Duration::from_millis(200));
    json!({ "ok": true, "id": layout_id(layout), "name": layout_name(layout) })
}
