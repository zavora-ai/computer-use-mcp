//! 8.0 (`dock`, docs/specs/v8/dock-taskbar.md K2): the native parts of the Dock and taskbar tool. The rest (the Dock's
//! preferences and pins on macOS, the pinned list and unpin on Windows, every Linux desktop) runs from TypeScript
//! through the desktop's own commands.
//!
//! - `dock_items` (macOS): `{running, rect, items: [{title, kind, running, badge, url}]}` from the Dock's
//!   accessibility tree; null elsewhere.
//! - `taskbar_state` / `taskbar_set` (Windows): see `dock_win.rs`; null elsewhere.

use napi_derive::napi;

/// What to change on the Windows taskbar. A missing field is left as it is.
#[napi(object)]
#[derive(Clone, Debug, Default)]
pub struct TaskbarRequest {
    pub autohide: Option<bool>,
    /// `left` or `center` (Windows 11).
    pub alignment: Option<String>,
}

#[cfg(target_os = "windows")]
#[path = "dock_win.rs"]
mod imp;

#[napi]
pub fn dock_items() -> napi::Result<serde_json::Value> {
    #[cfg(target_os = "macos")]
    {
        crate::windows::dock_items()
    }
    #[cfg(not(target_os = "macos"))]
    {
        Ok(serde_json::Value::Null)
    }
}

#[napi]
pub fn taskbar_state() -> napi::Result<serde_json::Value> {
    #[cfg(target_os = "windows")]
    {
        imp::taskbar_state()
    }
    #[cfg(not(target_os = "windows"))]
    {
        Ok(serde_json::Value::Null)
    }
}

#[napi]
pub fn taskbar_set(request: TaskbarRequest) -> napi::Result<serde_json::Value> {
    #[cfg(target_os = "windows")]
    {
        imp::taskbar_set(&request)
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = request;
        Ok(serde_json::Value::Null)
    }
}
