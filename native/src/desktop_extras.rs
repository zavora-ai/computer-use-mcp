//! 8.0 (docs/specs/v8/desktop-extras.md): the native parts of the desktop extras. Each function returns null where its
//! platform runs the job from TypeScript instead (or has no route).
//!
//! - `machine_status` (macOS, Windows): `{battery: {percent, charging, on_battery, minutes_left} | null, thermal, memory}`.
//! - `input_sources` / `select_input_source` (macOS, Windows): the keyboard layouts and choosing one.
//! - `audio_devices` / `set_default_audio_device` / `set_input_level` (macOS): sound devices through Core Audio.
//! - `menu_extras` / `menu_extra_press` / `menu_extra_close` (macOS): the menu bar's status icons.
//! - `notifications` / `notification_act` (macOS): banners and alerts on screen.

use napi_derive::napi;
use serde_json::Value;

#[cfg(target_os = "macos")]
#[path = "desktop_extras_macos.rs"]
mod imp;

#[cfg(target_os = "windows")]
#[path = "desktop_extras_win.rs"]
mod imp;

#[napi]
pub fn machine_status() -> Value {
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    {
        imp::machine_status()
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        Value::Null
    }
}

#[napi]
pub fn input_sources() -> Value {
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    {
        imp::input_sources()
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        Value::Null
    }
}

#[napi]
pub fn select_input_source(wanted: String) -> Value {
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    {
        imp::select_input_source(wanted)
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        let _ = wanted;
        Value::Null
    }
}

#[napi]
pub fn audio_devices() -> Value {
    #[cfg(target_os = "macos")]
    {
        imp::audio_devices()
    }
    #[cfg(not(target_os = "macos"))]
    {
        Value::Null
    }
}

#[napi]
pub fn set_default_audio_device(kind: String, id: String) -> Value {
    #[cfg(target_os = "macos")]
    {
        imp::set_default_audio_device(kind, id)
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (kind, id);
        Value::Null
    }
}

#[napi]
pub fn set_input_level(volume: Option<f64>, mute: Option<bool>) -> Value {
    #[cfg(target_os = "macos")]
    {
        imp::set_input_level(volume, mute)
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (volume, mute);
        Value::Null
    }
}

#[napi]
pub fn menu_extras() -> napi::Result<Value> {
    #[cfg(target_os = "macos")]
    {
        imp::menu_extras()
    }
    #[cfg(not(target_os = "macos"))]
    {
        Ok(Value::Null)
    }
}

#[napi]
pub fn menu_extra_press(pid: i32, index: u32, expect: Option<String>, path: Option<Vec<String>>, close: Option<bool>) -> napi::Result<Value> {
    #[cfg(target_os = "macos")]
    {
        imp::menu_extra_press(pid, index, expect, path.unwrap_or_default(), close.unwrap_or(false))
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (pid, index, expect, path, close);
        Ok(Value::Null)
    }
}

#[napi]
pub fn menu_extra_close(pid: i32, index: u32) -> napi::Result<Value> {
    #[cfg(target_os = "macos")]
    {
        imp::menu_extra_close(pid, index)
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (pid, index);
        Ok(Value::Null)
    }
}

#[napi]
pub fn notifications() -> napi::Result<Value> {
    #[cfg(target_os = "macos")]
    {
        imp::notifications()
    }
    #[cfg(not(target_os = "macos"))]
    {
        Ok(Value::Null)
    }
}

#[napi]
pub fn notification_act(id: String, index: Option<u32>, action: String) -> napi::Result<Value> {
    #[cfg(target_os = "macos")]
    {
        imp::notification_act(id, index, action)
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (id, index, action);
        Ok(Value::Null)
    }
}

// Off the JavaScript thread (as `get_menu_bar_async`): reading every app's status icons, pressing one and reading what
// it opened, and walking the notification windows can each take a second or more.

#[napi]
pub fn menu_extras_async() -> napi::bindgen_prelude::AsyncTask<crate::async_task::JsonTask> {
    crate::async_task::spawn(menu_extras)
}

#[napi]
pub fn menu_extra_press_async(pid: i32, index: u32, expect: Option<String>, path: Option<Vec<String>>, close: Option<bool>) -> napi::bindgen_prelude::AsyncTask<crate::async_task::JsonTask> {
    crate::async_task::spawn(move || menu_extra_press(pid, index, expect, path, close))
}

#[napi]
pub fn notifications_async() -> napi::bindgen_prelude::AsyncTask<crate::async_task::JsonTask> {
    crate::async_task::spawn(notifications)
}

#[napi]
pub fn notification_act_async(id: String, index: Option<u32>, action: String) -> napi::bindgen_prelude::AsyncTask<crate::async_task::JsonTask> {
    crate::async_task::spawn(move || notification_act(id, index, action))
}

// Default apps (macOS; Windows and Linux go through PowerShell and xdg-mime in TypeScript).

#[napi]
pub fn default_app(kind: String, value: String) -> Value {
    #[cfg(target_os = "macos")]
    {
        imp::default_app(kind, value)
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (kind, value);
        Value::Null
    }
}

/// Waits for the system's answer (the person confirms a new web browser), so only off the JavaScript thread.
#[napi]
pub fn set_default_app_async(kind: String, value: String, bundle_id: String, wait_ms: Option<u32>) -> napi::bindgen_prelude::AsyncTask<crate::async_task::JsonTask> {
    crate::async_task::spawn(move || {
        #[cfg(target_os = "macos")]
        {
            Ok(imp::set_default_app(kind, value, bundle_id, wait_ms.unwrap_or(60_000)))
        }
        #[cfg(not(target_os = "macos"))]
        {
            let _ = (kind, value, bundle_id, wait_ms);
            Ok(Value::Null)
        }
    })
}
