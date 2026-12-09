//! 8.0 (`arrange_windows`, docs/specs/v8/arrange-windows.md W3): set a window's frame and state, and read each
//! display's work area (the part windows may use: without the menu bar and the Dock, or the taskbar).
//!
//! `set_window_frame` replies `{windowId, ok, frame: {x, y, width, height} | null, state, reason?, detail?}`:
//! - `ok`: every change asked for was accepted (the caller reads `frame` back to see what held);
//! - `frame`: the window's frame read back after the change, in screen points (macOS, Linux) or physical pixels
//!   (Windows, where the process is per-monitor DPI aware, as for every other coordinate there);
//! - `state`: `normal`, `minimized`, `maximized` or `fullscreen`, read back where the platform says;
//! - `reason` when not ok: `window_not_found`, `refused` (the app or the window manager would not take it: a
//!   fixed-size dialog, an attribute that is not settable), `unsupported` (no route on this desktop), `failed`.
//!
//! `display_work_areas` replies `[{displayId, x, y, width, height, work: {x, y, width, height}, main, builtIn, name?}]`
//! with `displayId` as `list_displays` gives it on the same platform.

use napi_derive::napi;

/// What to change. A missing field is left as it is. `state`: `normal` (out of minimised, maximised and full screen,
/// then the frame), `minimized`, `maximized` or `fullscreen` (the frame is ignored for the last three).
#[napi(object)]
#[derive(Clone, Debug, Default)]
pub struct WindowFrameRequest {
    pub x: Option<f64>,
    pub y: Option<f64>,
    pub width: Option<f64>,
    pub height: Option<f64>,
    pub state: Option<String>,
}

#[cfg(target_os = "macos")]
use crate::windows::{display_work_areas as platform_work_areas, set_window_frame as platform_set_frame};

#[cfg(target_os = "windows")]
#[path = "arrange_win.rs"]
mod imp;
#[cfg(target_os = "windows")]
use imp::{display_work_areas as platform_work_areas, set_window_frame as platform_set_frame};

#[cfg(target_os = "linux")]
#[path = "arrange_linux.rs"]
mod imp;
#[cfg(target_os = "linux")]
use imp::{display_work_areas as platform_work_areas, set_window_frame as platform_set_frame};

#[napi]
pub fn set_window_frame(window_id: u32, request: WindowFrameRequest) -> napi::Result<serde_json::Value> {
    platform_set_frame(window_id, &request)
}

/// The same on a worker thread: an app that does not answer accessibility (or a slow window manager) does not hold
/// the JavaScript thread.
#[napi]
pub fn set_window_frame_async(
    window_id: u32,
    request: WindowFrameRequest,
) -> napi::bindgen_prelude::AsyncTask<crate::async_task::JsonTask> {
    crate::async_task::spawn(move || platform_set_frame(window_id, &request))
}

#[napi]
pub fn display_work_areas() -> napi::Result<serde_json::Value> {
    platform_work_areas()
}
