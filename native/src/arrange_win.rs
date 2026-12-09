//! 8.0 (`arrange_windows`, docs/specs/v8/arrange-windows.md W3): a window's frame and state, and each display's work
//! area, on Windows. Written against the Win32 documentation and compile-checked; not yet run on Windows.
//!
//! Coordinates are physical pixels of the virtual desktop (the process is per-monitor DPI aware, `crate::dpi`), and a
//! window's frame is its visible frame: DWM's extended frame bounds (`crate::win_util::visible_bounds`), the rectangle
//! `list_windows` and `get_window` report and a capture shows. `GetWindowRect` and `SetWindowPos` include the invisible
//! resize borders (about 7 px left, right and bottom on Windows 10 and 11), so a requested frame is widened by them
//! before `SetWindowPos`: otherwise a window put at the left edge of the work area would stand 7 px in from it, a frame
//! read back would never match the one asked for, and `undo` (frames taken from `list_windows`) would shrink a window
//! by its borders each time.

use serde_json::{json, Value};
use windows::Win32::Foundation::{BOOL, HWND, LPARAM, RECT, TRUE};
use windows::Win32::Graphics::Gdi::{EnumDisplayMonitors, GetMonitorInfoW, HDC, HMONITOR, MONITORINFO, MONITORINFOEXW};
use windows::Win32::UI::WindowsAndMessaging::*;

use crate::arrange::WindowFrameRequest;

/// A requested frame lands when the visible frame read back is within this many pixels of it.
const TOLERANCE: i32 = 1;

fn hwnd_of(window_id: u32) -> HWND {
    HWND(window_id as usize as *mut core::ffi::c_void)
}

fn rect_json(rect: &RECT) -> Value {
    json!({ "x": rect.left, "y": rect.top, "width": rect.right - rect.left, "height": rect.bottom - rect.top })
}

/// The frame asked for, with the fields the request leaves out taken from the window's current visible frame.
fn target_rect(current: &RECT, request: &WindowFrameRequest) -> RECT {
    let left = request.x.map(|x| x.round() as i32).unwrap_or(current.left);
    let top = request.y.map(|y| y.round() as i32).unwrap_or(current.top);
    let width = request.width.map(|w| (w.round() as i32).max(1)).unwrap_or(current.right - current.left);
    let height = request.height.map(|h| (h.round() as i32).max(1)).unwrap_or(current.bottom - current.top);
    RECT { left, top, right: left + width, bottom: top + height }
}

/// The `SetWindowPos` rectangle (x, y, cx, cy) whose visible part is `target`, given the window's outer rectangle
/// (`GetWindowRect`) and its visible one now: the invisible borders are the difference between the two.
fn outer_for(target: &RECT, outer: &RECT, visible: &RECT) -> (i32, i32, i32, i32) {
    let left = (visible.left - outer.left).max(0);
    let top = (visible.top - outer.top).max(0);
    let right = (outer.right - visible.right).max(0);
    let bottom = (outer.bottom - visible.bottom).max(0);
    (
        target.left - left,
        target.top - top,
        (target.right - target.left) + left + right,
        (target.bottom - target.top) + top + bottom,
    )
}

fn close_to(a: &RECT, b: &RECT) -> bool {
    (a.left - b.left).abs() <= TOLERANCE
        && (a.top - b.top).abs() <= TOLERANCE
        && (a.right - b.right).abs() <= TOLERANCE
        && (a.bottom - b.bottom).abs() <= TOLERANCE
}

fn has_frame(request: &WindowFrameRequest) -> bool {
    request.x.is_some() || request.y.is_some() || request.width.is_some() || request.height.is_some()
}

fn state_of(hwnd: HWND) -> &'static str {
    unsafe {
        if IsIconic(hwnd).as_bool() {
            "minimized"
        } else if IsZoomed(hwnd).as_bool() {
            "maximized"
        } else {
            "normal"
        }
    }
}

/// The reply, with the frame and state read back now. A minimised window has no frame on screen (Windows parks it
/// at -32000), so its frame is null.
fn reply(window_id: u32, hwnd: HWND, ok: bool, reason: Option<&str>, detail: Option<String>) -> Value {
    let state = state_of(hwnd);
    let frame = if state == "minimized" { Value::Null } else { rect_json(&crate::win_util::visible_bounds(hwnd)) };
    let mut body = json!({ "windowId": window_id, "ok": ok, "frame": frame, "state": state });
    if let Some(reason) = reason {
        body["reason"] = reason.into();
    }
    if let Some(detail) = detail {
        body["detail"] = detail.into();
    }
    body
}

fn not_found(window_id: u32, detail: Option<&str>) -> Value {
    let mut body = json!({
        "windowId": window_id, "ok": false, "frame": null, "state": null, "reason": "window_not_found",
    });
    if let Some(detail) = detail {
        body["detail"] = detail.into();
    }
    body
}

/// Out of minimised and maximised, so a move is not ignored (a maximised window ignores `SetWindowPos`). A window
/// minimised from maximised comes back maximised from the first `SW_RESTORE`, so a second one may be needed.
unsafe fn restore(hwnd: HWND) {
    for _ in 0..2 {
        if !IsIconic(hwnd).as_bool() && !IsZoomed(hwnd).as_bool() {
            break;
        }
        let _ = ShowWindow(hwnd, SW_RESTORE);
    }
}

/// Put the visible frame where the request says, the fields it leaves out kept. A second `SetWindowPos` when the
/// first did not land: a move onto a monitor of another scale makes a per-monitor aware app resize itself for it
/// (WM_DPICHANGED), and its invisible borders change size with the scale. An app that keeps its own minimum or maximum
/// size keeps it both times; the caller sees that in the frame read back.
unsafe fn place(hwnd: HWND, request: &WindowFrameRequest) -> Result<(), String> {
    let target = target_rect(&crate::win_util::visible_bounds(hwnd), request);
    for _ in 0..2 {
        let visible = crate::win_util::visible_bounds(hwnd);
        if close_to(&visible, &target) {
            break;
        }
        let mut outer = RECT::default();
        GetWindowRect(hwnd, &mut outer).map_err(|error| format!("GetWindowRect failed: {error}"))?;
        let (x, y, cx, cy) = outer_for(&target, &outer, &visible);
        SetWindowPos(hwnd, HWND_TOP, x, y, cx, cy, SWP_NOZORDER | SWP_NOOWNERZORDER | SWP_NOACTIVATE)
            .map_err(|error| format!("SetWindowPos failed: {error}"))?;
    }
    Ok(())
}

pub fn set_window_frame(window_id: u32, request: &WindowFrameRequest) -> napi::Result<Value> {
    crate::dpi::ensure();
    let hwnd = hwnd_of(window_id);
    let state = request.state.as_deref().map(str::trim).filter(|state| !state.is_empty());
    if let Some(other) = state.filter(|state| !matches!(*state, "normal" | "minimized" | "maximized" | "fullscreen")) {
        return Err(napi::Error::from_reason(format!(
            "Unknown window state \"{other}\": normal, minimized, maximized or fullscreen"
        )));
    }
    unsafe {
        if window_id == 0 || !IsWindow(hwnd).as_bool() {
            return Ok(not_found(window_id, None));
        }
        if GetAncestor(hwnd, GA_ROOT) != hwnd {
            return Ok(not_found(window_id, Some("This is a child window, not a top-level window")));
        }
        // ShowWindow and SetWindowPos wait for the window's thread; a hung one would hold this call.
        if IsHungAppWindow(hwnd).as_bool() {
            return Ok(reply(window_id, hwnd, false, Some("refused"), Some("The window is not responding".into())));
        }

        match state {
            Some("minimized") => {
                if !IsIconic(hwnd).as_bool() {
                    let _ = ShowWindow(hwnd, SW_MINIMIZE);
                }
                if !IsIconic(hwnd).as_bool() {
                    return Ok(reply(
                        window_id,
                        hwnd,
                        false,
                        Some("refused"),
                        Some("ShowWindow(SW_MINIMIZE) left the window on screen".into()),
                    ));
                }
                Ok(reply(window_id, hwnd, true, None, None))
            }
            Some(wanted @ ("maximized" | "fullscreen")) => {
                // Windows maximises a window on the monitor it is on: with a frame, put the restored window there first,
                // so it maximises on that display (and restores to that frame later).
                if has_frame(request) {
                    restore(hwnd);
                    if let Err(detail) = place(hwnd, request) {
                        return Ok(reply(window_id, hwnd, false, Some("refused"), Some(detail)));
                    }
                }
                if !IsZoomed(hwnd).as_bool() || IsIconic(hwnd).as_bool() {
                    let _ = ShowWindow(hwnd, SW_MAXIMIZE);
                }
                let fullscreen_note = (wanted == "fullscreen").then(|| {
                    "Windows has no full screen another program can ask an app for: the window is maximised to the work \
                     area instead"
                        .to_string()
                });
                if !IsZoomed(hwnd).as_bool() || IsIconic(hwnd).as_bool() {
                    let said = "ShowWindow(SW_MAXIMIZE) did not maximise the window: it may not be resizable".to_string();
                    let detail = match fullscreen_note {
                        Some(note) => format!("{said}. {note}"),
                        None => said,
                    };
                    return Ok(reply(window_id, hwnd, false, Some("refused"), Some(detail)));
                }
                Ok(reply(window_id, hwnd, true, None, fullscreen_note))
            }
            // "normal", or no state with a frame: out of minimised and maximised first. No state and no frame changes
            // nothing and reads the window back.
            _ => {
                if state.is_some() || has_frame(request) {
                    restore(hwnd);
                }
                if state.is_some() && (IsIconic(hwnd).as_bool() || IsZoomed(hwnd).as_bool()) {
                    return Ok(reply(
                        window_id,
                        hwnd,
                        false,
                        Some("refused"),
                        Some(format!("ShowWindow(SW_RESTORE) left the window {}", state_of(hwnd))),
                    ));
                }
                if has_frame(request) {
                    if let Err(detail) = place(hwnd, request) {
                        return Ok(reply(window_id, hwnd, false, Some("refused"), Some(detail)));
                    }
                }
                Ok(reply(window_id, hwnd, true, None, None))
            }
        }
    }
}

unsafe extern "system" fn collect_monitor(hmon: HMONITOR, _hdc: HDC, _rect: *mut RECT, data: LPARAM) -> BOOL {
    let monitors = &mut *(data.0 as *mut Vec<HMONITOR>);
    monitors.push(hmon);
    TRUE
}

/// Every monitor with its work area (`rcWork`: without the taskbar and docked app bars). `displayId` is the HMONITOR,
/// as `list_displays` gives it, and the primary comes first, as there.
pub fn display_work_areas() -> napi::Result<Value> {
    crate::dpi::ensure();
    let mut monitors: Vec<HMONITOR> = Vec::new();
    unsafe {
        let _ = EnumDisplayMonitors(None, None, Some(collect_monitor), LPARAM(&mut monitors as *mut Vec<HMONITOR> as isize));
    }
    let mut entries: Vec<(bool, Value)> = Vec::new();
    for hmon in monitors {
        let mut info = MONITORINFOEXW::default();
        info.monitorInfo.cbSize = std::mem::size_of::<MONITORINFOEXW>() as u32;
        let read = unsafe { GetMonitorInfoW(hmon, &mut info as *mut MONITORINFOEXW as *mut MONITORINFO) };
        if !read.as_bool() {
            continue;
        }
        let bounds = info.monitorInfo.rcMonitor;
        let primary = info.monitorInfo.dwFlags & MONITORINFOF_PRIMARY != 0;
        let length = info.szDevice.iter().position(|unit| *unit == 0).unwrap_or(info.szDevice.len());
        let name = String::from_utf16_lossy(&info.szDevice[..length]);
        entries.push((
            primary,
            json!({
                "displayId": hmon.0 as isize,
                "x": bounds.left,
                "y": bounds.top,
                "width": bounds.right - bounds.left,
                "height": bounds.bottom - bounds.top,
                "work": rect_json(&info.monitorInfo.rcWork),
                "main": primary,
                // Whether a monitor is the laptop's own panel takes the display configuration API; not read here.
                "builtIn": null,
                "name": if name.is_empty() { Value::Null } else { Value::from(name) },
            }),
        ));
    }
    if entries.is_empty() {
        return Err(napi::Error::from_reason("No display found"));
    }
    // Stable: the primary first, the rest in the order EnumDisplayMonitors gave, as list_displays orders them.
    entries.sort_by_key(|(primary, _)| !*primary);
    Ok(Value::from(entries.into_iter().map(|(_, entry)| entry).collect::<Vec<_>>()))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rect(left: i32, top: i32, right: i32, bottom: i32) -> RECT {
        RECT { left, top, right, bottom }
    }

    #[test]
    fn missing_fields_keep_the_current_frame() {
        let current = rect(100, 50, 900, 650);
        let request = WindowFrameRequest { x: Some(0.4), width: Some(1280.0), ..Default::default() };
        let target = target_rect(&current, &request);
        assert_eq!((target.left, target.top, target.right, target.bottom), (0, 50, 1280, 650));
    }

    #[test]
    fn the_invisible_borders_are_added_back_for_set_window_pos() {
        // Windows 11 at 100 %: 7 px invisible borders left, right and bottom, none on top.
        let outer = rect(93, 50, 907, 657);
        let visible = rect(100, 50, 900, 650);
        let target = rect(0, 0, 960, 1040);
        assert_eq!(outer_for(&target, &outer, &visible), (-7, 0, 974, 1047));
    }
}
