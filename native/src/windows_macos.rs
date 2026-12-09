use core_foundation::array::CFArrayRef;
use core_foundation::base::{CFRelease, TCFType, ToVoid};
use core_foundation::boolean::CFBoolean;
use core_foundation::dictionary::CFDictionaryRef;
use core_foundation::number::CFNumber;
use core_foundation::string::{CFString, CFStringRef};
use core_graphics::event::CGEvent;
use core_graphics::event_source::{CGEventSource, CGEventSourceStateID};
use core_graphics::geometry::CGRect;
use napi_derive::napi;
use objc::runtime::{Class, Object};
use objc::{msg_send, sel, sel_impl};
use std::ffi::CStr;

// ---------------------------------------------------------------------------
// CoreGraphics FFI
// ---------------------------------------------------------------------------

type CGWindowID = u32;

const K_CG_WINDOW_LIST_OPTION_ON_SCREEN_ONLY: u32 = 1 << 0;
const K_CG_NULL_WINDOW_ID: CGWindowID = 0;

extern "C" {
    fn CGWindowListCopyWindowInfo(option: u32, relativeToWindow: CGWindowID) -> CFArrayRef;

    // Display mapping
    fn CGMainDisplayID() -> u32;
    fn CGGetActiveDisplayList(max: u32, displays: *mut u32, count: *mut u32) -> i32;
    fn CGDisplayBounds(display: u32) -> CGRect;
}

// ---------------------------------------------------------------------------
// AXUIElement FFI (ApplicationServices framework, already linked in build.rs)
// ---------------------------------------------------------------------------

type AXUIElementRef = *mut std::ffi::c_void;
type AXError = i32;
type RawCFTypeRef = *const std::ffi::c_void;

const K_AX_ERROR_SUCCESS: AXError = 0;

extern "C" {
    fn AXUIElementCreateApplication(pid: i32) -> AXUIElementRef;
    fn AXUIElementCopyAttributeValue(
        element: AXUIElementRef,
        attribute: CFStringRef,
        value: *mut RawCFTypeRef,
    ) -> AXError;
    fn AXUIElementPerformAction(element: AXUIElementRef, action: CFStringRef) -> AXError;
    fn AXUIElementSetAttributeValue(
        element: AXUIElementRef,
        attribute: CFStringRef,
        value: RawCFTypeRef,
    ) -> AXError;
    fn AXValueGetValue(
        value: RawCFTypeRef,
        value_type: u32,
        value_ptr: *mut std::ffi::c_void,
    ) -> bool;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

fn nsstring_to_string(nsstr: *mut Object) -> Option<String> {
    if nsstr.is_null() {
        return None;
    }
    unsafe {
        let cstr: *const i8 = msg_send![nsstr, UTF8String];
        if cstr.is_null() {
            return None;
        }
        Some(CStr::from_ptr(cstr).to_string_lossy().into_owned())
    }
}

fn shared_workspace() -> *mut Object {
    unsafe {
        let cls = Class::get("NSWorkspace").unwrap();
        msg_send![cls, sharedWorkspace]
    }
}

/// Resolve bundle identifier for a given PID via NSRunningApplication.
fn bundle_id_for_pid(pid: i32) -> Option<String> {
    unsafe {
        let cls = Class::get("NSRunningApplication").unwrap();
        let app: *mut Object = msg_send![cls, runningApplicationWithProcessIdentifier: pid];
        if app.is_null() {
            return None;
        }
        let bid: *mut Object = msg_send![app, bundleIdentifier];
        nsstring_to_string(bid)
    }
}

/// Resolve localized display name for a given PID via NSRunningApplication.
fn display_name_for_pid(pid: i32) -> Option<String> {
    unsafe {
        let cls = Class::get("NSRunningApplication").unwrap();
        let app: *mut Object = msg_send![cls, runningApplicationWithProcessIdentifier: pid];
        if app.is_null() {
            return None;
        }
        let name: *mut Object = msg_send![app, localizedName];
        nsstring_to_string(name)
    }
}

/// Get the PID of the frontmost application.
fn frontmost_pid() -> Option<i32> {
    unsafe {
        let ws = shared_workspace();
        let app: *mut Object = msg_send![ws, frontmostApplication];
        if app.is_null() {
            return None;
        }
        let pid: i32 = msg_send![app, processIdentifier];
        Some(pid)
    }
}

/// Determine which display contains the center of the given bounds.
fn display_id_for_bounds(x: f64, y: f64, w: f64, h: f64) -> u32 {
    let cx = x + w / 2.0;
    let cy = y + h / 2.0;

    let mut displays = [0u32; 16];
    let mut count = 0u32;
    let err = unsafe { CGGetActiveDisplayList(16, displays.as_mut_ptr(), &mut count) };
    if err != 0 || count == 0 {
        return unsafe { CGMainDisplayID() };
    }

    for i in 0..count as usize {
        let did = displays[i];
        let bounds = unsafe { CGDisplayBounds(did) };
        if cx >= bounds.origin.x
            && cx < bounds.origin.x + bounds.size.width
            && cy >= bounds.origin.y
            && cy < bounds.origin.y + bounds.size.height
        {
            return did;
        }
    }

    unsafe { CGMainDisplayID() }
}

// ---------------------------------------------------------------------------
// Low-level CFDictionary helpers that work with raw pointers
// ---------------------------------------------------------------------------

/// Get a raw CFTypeRef from a CFDictionary by string key.
unsafe fn dict_raw_get(dict: CFDictionaryRef, key: &str) -> Option<RawCFTypeRef> {
    extern "C" {
        fn CFDictionaryGetValue(dict: CFDictionaryRef, key: RawCFTypeRef) -> RawCFTypeRef;
    }
    let cf_key = CFString::new(key);
    let val = CFDictionaryGetValue(dict, cf_key.as_concrete_TypeRef() as RawCFTypeRef);
    if val.is_null() {
        None
    } else {
        Some(val)
    }
}

/// Get a string value from a CFDictionary.
fn dict_get_string(dict: CFDictionaryRef, key: &str) -> Option<String> {
    unsafe {
        let val = dict_raw_get(dict, key)?;
        let cf_str: CFString = TCFType::wrap_under_get_rule(val as CFStringRef);
        Some(cf_str.to_string())
    }
}

/// Get an i64 value from a CFDictionary.
fn dict_get_i64(dict: CFDictionaryRef, key: &str) -> Option<i64> {
    unsafe {
        let val = dict_raw_get(dict, key)?;
        let cf_num: CFNumber = TCFType::wrap_under_get_rule(val as *const _);
        cf_num.to_i64()
    }
}

/// Get an f64 value from a CFDictionary.
fn dict_get_f64(dict: CFDictionaryRef, key: &str) -> Option<f64> {
    unsafe {
        let val = dict_raw_get(dict, key)?;
        let cf_num: CFNumber = TCFType::wrap_under_get_rule(val as *const _);
        cf_num
            .to_f64()
            .or_else(|| cf_num.to_i64().map(|n| n as f64))
    }
}

/// Get a sub-dictionary ref from a CFDictionary.
fn dict_get_dict(dict: CFDictionaryRef, key: &str) -> Option<CFDictionaryRef> {
    unsafe {
        let val = dict_raw_get(dict, key)?;
        Some(val as CFDictionaryRef)
    }
}

/// Build a JSON window record from a CoreGraphics window info dictionary.
fn window_record_from_dict(
    dict: CFDictionaryRef,
    front_pid: Option<i32>,
) -> Option<serde_json::Value> {
    let layer = dict_get_i64(dict, "kCGWindowLayer")?;
    if layer != 0 {
        return None;
    }

    let window_id = dict_get_i64(dict, "kCGWindowNumber")? as u32;
    let pid = dict_get_i64(dict, "kCGWindowOwnerPID")? as i32;
    let owner_name = dict_get_string(dict, "kCGWindowOwnerName").unwrap_or_default();
    let title = dict_get_string(dict, "kCGWindowName");
    let alpha = dict_get_f64(dict, "kCGWindowAlpha").unwrap_or(1.0);

    let bundle_id = bundle_id_for_pid(pid);
    let display_name = display_name_for_pid(pid).unwrap_or(owner_name);

    // Bounds
    let (bx, by, bw, bh) = if let Some(bounds_ref) = dict_get_dict(dict, "kCGWindowBounds") {
        let x = dict_get_f64(bounds_ref, "X").unwrap_or(0.0);
        let y = dict_get_f64(bounds_ref, "Y").unwrap_or(0.0);
        let w = dict_get_f64(bounds_ref, "Width").unwrap_or(0.0);
        let h = dict_get_f64(bounds_ref, "Height").unwrap_or(0.0);
        (x, y, w, h)
    } else {
        (0.0, 0.0, 0.0, 0.0)
    };

    let display_id = display_id_for_bounds(bx, by, bw, bh);
    let is_focused = front_pid.map_or(false, |fp| fp == pid);

    Some(serde_json::json!({
        "windowId": window_id,
        "bundleId": bundle_id,
        "displayName": display_name,
        "pid": pid,
        "title": title,
        "bounds": {
            "x": bx,
            "y": by,
            "width": bw,
            "height": bh,
        },
        "isOnScreen": alpha > 0.0,
        "isFocused": is_focused,
        "displayId": display_id,
    }))
}

/// Get the count and raw dict pointers from the CG window list.
fn cg_window_list_raw() -> Option<(CFArrayRef, usize)> {
    unsafe {
        let array_ref =
            CGWindowListCopyWindowInfo(K_CG_WINDOW_LIST_OPTION_ON_SCREEN_ONLY, K_CG_NULL_WINDOW_ID);
        if array_ref.is_null() {
            return None;
        }
        extern "C" {
            fn CFArrayGetCount(array: CFArrayRef) -> isize;
        }
        let count = CFArrayGetCount(array_ref) as usize;
        Some((array_ref, count))
    }
}

/// 8.0 (arrange_windows): every app window, the on-screen ones first and then the off-screen ones that have a title
/// (minimised, or hidden with their app), so a layout can find again a window it minimised. Off-screen windows
/// without a title are mostly an app's invisible helpers and are left out.
#[napi]
pub fn list_windows_all(bundle_id: Option<String>) -> napi::Result<serde_json::Value> {
    extern "C" {
        fn CFArrayGetCount(array: CFArrayRef) -> isize;
        fn CFBooleanGetValue(boolean: RawCFTypeRef) -> u8;
    }
    let front_pid = frontmost_pid();
    let array_ref = unsafe { CGWindowListCopyWindowInfo(K_CG_WINDOW_LIST_OPTION_ALL, K_CG_NULL_WINDOW_ID) };
    if array_ref.is_null() {
        return Err(napi::Error::from_reason("CGWindowListCopyWindowInfo returned null"));
    }
    let count = unsafe { CFArrayGetCount(array_ref) }.max(0) as usize;
    let (mut shown, mut hidden) = (Vec::new(), Vec::new());
    for i in 0..count {
        let dict = unsafe { cg_array_get_dict(array_ref, i) };
        let Some(record) = window_record_from_dict(dict, front_pid) else { continue };
        if let Some(filter) = &bundle_id {
            if record.get("bundleId").and_then(|v| v.as_str()) != Some(filter.as_str()) {
                continue;
            }
        }
        // kCGWindowIsOnscreen is a CFBoolean, and absent for a window that is not on screen. (The record's
        // isOnScreen is the window's alpha, which a minimised window keeps.)
        let on_screen = unsafe { dict_raw_get(dict, "kCGWindowIsOnscreen") }
            .is_some_and(|value| unsafe { CFBooleanGetValue(value) } != 0);
        if on_screen {
            shown.push(record);
        } else if record.get("title").and_then(|v| v.as_str()).is_some_and(|t| !t.is_empty()) {
            hidden.push(record);
        }
    }
    unsafe { CFRelease(array_ref as *const _) };
    shown.extend(hidden);
    Ok(serde_json::json!(shown))
}

/// Get a dictionary ref at index from a CFArray.
unsafe fn cg_array_get_dict(array: CFArrayRef, index: usize) -> CFDictionaryRef {
    extern "C" {
        fn CFArrayGetValueAtIndex(array: CFArrayRef, idx: isize) -> RawCFTypeRef;
    }
    CFArrayGetValueAtIndex(array, index as isize) as CFDictionaryRef
}

// ---------------------------------------------------------------------------
// Public NAPI functions
// ---------------------------------------------------------------------------

/// List on-screen windows using CGWindowListCopyWindowInfo directly.
/// Replaces the Swift subprocess in apps.rs.
/// Includes displayId via display mapping.
#[napi]
pub fn list_windows(bundle_id: Option<String>) -> napi::Result<serde_json::Value> {
    let front_pid = frontmost_pid();
    let (array_ref, count) = cg_window_list_raw()
        .ok_or_else(|| napi::Error::from_reason("CGWindowListCopyWindowInfo returned null"))?;

    let mut result = Vec::new();
    for i in 0..count {
        let dict = unsafe { cg_array_get_dict(array_ref, i) };

        if let Some(record) = window_record_from_dict(dict, front_pid) {
            if let Some(filter) = &bundle_id {
                if record.get("bundleId").and_then(|v| v.as_str()) != Some(filter.as_str()) {
                    continue;
                }
            }
            result.push(record);
        }
    }

    unsafe { CFRelease(array_ref as *const _) };
    Ok(serde_json::json!(result))
}

/// Look up a single window by its CGWindowID.
/// Returns the same shape as a list_windows entry, or null if not found.
#[napi]
pub fn get_window(window_id: u32) -> napi::Result<serde_json::Value> {
    let front_pid = frontmost_pid();
    let (array_ref, count) = cg_window_list_raw()
        .ok_or_else(|| napi::Error::from_reason("CGWindowListCopyWindowInfo returned null"))?;

    for i in 0..count {
        let dict = unsafe { cg_array_get_dict(array_ref, i) };
        let wid = dict_get_i64(dict, "kCGWindowNumber");
        if wid == Some(window_id as i64) {
            // Don't filter by layer here ΓÇö window_record_from_dict does that,
            // but for get_window we still want layer-0 only per design
            if let Some(record) = window_record_from_dict(dict, front_pid) {
                unsafe { CFRelease(array_ref as *const _) };
                return Ok(record);
            }
        }
    }

    unsafe { CFRelease(array_ref as *const _) };
    Ok(serde_json::json!(null))
}

/// Find the window under the current cursor position.
/// Combines cursorPosition() with CGWindowListCopyWindowInfo + point-in-bounds.
#[napi]
pub fn get_cursor_window() -> napi::Result<serde_json::Value> {
    // Get cursor position via CGEvent
    let source = CGEventSource::new(CGEventSourceStateID::HIDSystemState)
        .map_err(|_| napi::Error::from_reason("Failed to create CGEventSource"))?;
    let event = CGEvent::new(source)
        .map_err(|_| napi::Error::from_reason("Failed to create CGEvent for cursor position"))?;
    let loc = event.location();
    let cx = loc.x;
    let cy = loc.y;

    let front_pid = frontmost_pid();
    let (array_ref, count) = cg_window_list_raw()
        .ok_or_else(|| napi::Error::from_reason("CGWindowListCopyWindowInfo returned null"))?;

    // Windows are returned front-to-back, so the first match is the topmost.
    for i in 0..count {
        let dict = unsafe { cg_array_get_dict(array_ref, i) };

        // Only consider layer-0 windows
        let layer = dict_get_i64(dict, "kCGWindowLayer");
        if layer != Some(0) {
            continue;
        }

        if let Some(bounds_ref) = dict_get_dict(dict, "kCGWindowBounds") {
            let x = dict_get_f64(bounds_ref, "X").unwrap_or(0.0);
            let y = dict_get_f64(bounds_ref, "Y").unwrap_or(0.0);
            let w = dict_get_f64(bounds_ref, "Width").unwrap_or(0.0);
            let h = dict_get_f64(bounds_ref, "Height").unwrap_or(0.0);

            if cx >= x && cx < x + w && cy >= y && cy < y + h {
                if let Some(record) = window_record_from_dict(dict, front_pid) {
                    unsafe { CFRelease(array_ref as *const _) };
                    return Ok(record);
                }
            }
        }
    }

    unsafe { CFRelease(array_ref as *const _) };
    // Cursor is over the desktop ΓÇö no window found
    Ok(serde_json::json!(null))
}

/// Activate (raise) a specific window using AXUIElement API.
/// 1. Find the owning PID from CGWindowListCopyWindowInfo
/// 2. Create AXUIElementCreateApplication(pid)
/// 3. Enumerate AXUIElement children to find matching window
/// 4. AXUIElementPerformAction(kAXRaiseAction)
#[napi]
pub fn activate_window(window_id: u32, timeout_ms: Option<i32>) -> napi::Result<serde_json::Value> {
    let timeout = timeout_ms.unwrap_or(3000).max(0) as u64;

    // Step 1: Find the window info from CG to get PID, title, and bounds
    let (array_ref, count) = cg_window_list_raw()
        .ok_or_else(|| napi::Error::from_reason("CGWindowListCopyWindowInfo returned null"))?;

    let mut target_pid: Option<i32> = None;
    let mut target_title: Option<String> = None;
    let mut target_bounds: Option<(f64, f64, f64, f64)> = None;

    for i in 0..count {
        let dict = unsafe { cg_array_get_dict(array_ref, i) };
        let wid = dict_get_i64(dict, "kCGWindowNumber");
        if wid == Some(window_id as i64) {
            target_pid = dict_get_i64(dict, "kCGWindowOwnerPID").map(|p| p as i32);
            target_title = dict_get_string(dict, "kCGWindowName");
            if let Some(bounds_ref) = dict_get_dict(dict, "kCGWindowBounds") {
                let x = dict_get_f64(bounds_ref, "X").unwrap_or(0.0);
                let y = dict_get_f64(bounds_ref, "Y").unwrap_or(0.0);
                let w = dict_get_f64(bounds_ref, "Width").unwrap_or(0.0);
                let h = dict_get_f64(bounds_ref, "Height").unwrap_or(0.0);
                target_bounds = Some((x, y, w, h));
            }
            break;
        }
    }

    unsafe { CFRelease(array_ref as *const _) };

    let pid = match target_pid {
        Some(p) => p,
        None => {
            return Ok(serde_json::json!({
                "windowId": window_id,
                "activated": false,
                "frontmostAfter": serde_json::Value::Null,
                "reason": "window_not_found",
            }));
        }
    };

    // Step 2: Create AXUIElement for the application
    let ax_app = unsafe { AXUIElementCreateApplication(pid) };
    if ax_app.is_null() {
        return Ok(serde_json::json!({
            "windowId": window_id,
            "activated": false,
            "frontmostAfter": serde_json::Value::Null,
            "reason": "ax_app_creation_failed",
        }));
    }

    // Step 3: Get the windows attribute
    let ax_windows_key = CFString::new("AXWindows");
    let mut ax_windows_value: RawCFTypeRef = std::ptr::null();
    let err = unsafe {
        AXUIElementCopyAttributeValue(
            ax_app,
            ax_windows_key.as_concrete_TypeRef(),
            &mut ax_windows_value,
        )
    };

    if err != K_AX_ERROR_SUCCESS || ax_windows_value.is_null() {
        unsafe { CFRelease(ax_app as *const _) };
        return Ok(serde_json::json!({
            "windowId": window_id,
            "activated": false,
            "frontmostAfter": serde_json::Value::Null,
            "reason": "raise_failed",
        }));
    }

    // ax_windows_value is a CFArray of AXUIElements ΓÇö use raw CFArray access
    extern "C" {
        fn CFArrayGetCount(array: CFArrayRef) -> isize;
        fn CFArrayGetValueAtIndex(array: CFArrayRef, idx: isize) -> RawCFTypeRef;
    }

    let ax_array = ax_windows_value as CFArrayRef;
    let ax_count = unsafe { CFArrayGetCount(ax_array) } as usize;

    let mut raised = false;

    for i in 0..ax_count {
        let ax_win = unsafe { CFArrayGetValueAtIndex(ax_array, i as isize) } as AXUIElementRef;

        // Try to match by title
        let mut matched = false;

        if let Some(ref expected_title) = target_title {
            let title_key = CFString::new("AXTitle");
            let mut title_val: RawCFTypeRef = std::ptr::null();
            let title_err = unsafe {
                AXUIElementCopyAttributeValue(
                    ax_win,
                    title_key.as_concrete_TypeRef(),
                    &mut title_val,
                )
            };
            if title_err == K_AX_ERROR_SUCCESS && !title_val.is_null() {
                let ax_title: CFString =
                    unsafe { TCFType::wrap_under_get_rule(title_val as CFStringRef) };
                if ax_title.to_string() == *expected_title {
                    matched = true;
                }
            }
        }

        // Also try to match by position/size if title didn't match
        if !matched {
            if let Some((ex, ey, ew, eh)) = target_bounds {
                let pos_key = CFString::new("AXPosition");
                let size_key = CFString::new("AXSize");
                let mut pos_val: RawCFTypeRef = std::ptr::null();
                let mut size_val: RawCFTypeRef = std::ptr::null();

                let pos_err = unsafe {
                    AXUIElementCopyAttributeValue(
                        ax_win,
                        pos_key.as_concrete_TypeRef(),
                        &mut pos_val,
                    )
                };
                let size_err = unsafe {
                    AXUIElementCopyAttributeValue(
                        ax_win,
                        size_key.as_concrete_TypeRef(),
                        &mut size_val,
                    )
                };

                if pos_err == K_AX_ERROR_SUCCESS
                    && size_err == K_AX_ERROR_SUCCESS
                    && !pos_val.is_null()
                    && !size_val.is_null()
                {
                    let mut point = core_graphics::geometry::CGPoint::new(0.0, 0.0);
                    let mut size = core_graphics::geometry::CGSize::new(0.0, 0.0);

                    // kAXValueCGPointType = 1, kAXValueCGSizeType = 2
                    let got_point = unsafe {
                        AXValueGetValue(pos_val, 1, &mut point as *mut _ as *mut std::ffi::c_void)
                    };
                    let got_size = unsafe {
                        AXValueGetValue(size_val, 2, &mut size as *mut _ as *mut std::ffi::c_void)
                    };

                    if got_point && got_size {
                        let dx = (point.x - ex).abs();
                        let dy = (point.y - ey).abs();
                        let dw = (size.width - ew).abs();
                        let dh = (size.height - eh).abs();
                        if dx < 2.0 && dy < 2.0 && dw < 2.0 && dh < 2.0 {
                            matched = true;
                        }
                    }
                }
            }
        }

        // If we only have one window, just use it
        if !matched && ax_count == 1 {
            matched = true;
        }

        if matched {
            // Perform kAXRaiseAction
            let raise_action = CFString::new("AXRaise");
            let raise_err =
                unsafe { AXUIElementPerformAction(ax_win, raise_action.as_concrete_TypeRef()) };

            if raise_err == K_AX_ERROR_SUCCESS {
                raised = true;
            } else {
                // Fallback: set AXMain attribute. 7.6.1: its result counts; it used to be discarded and
                // `raised` set regardless, so a window that could not be raised was reported as raised.
                let main_key = CFString::new("AXMain");
                let main_err = unsafe {
                    AXUIElementSetAttributeValue(
                        ax_win,
                        main_key.as_concrete_TypeRef(),
                        CFBoolean::true_value().to_void() as RawCFTypeRef,
                    )
                };
                raised = main_err == K_AX_ERROR_SUCCESS;
            }
            break;
        }
    }

    unsafe {
        CFRelease(ax_windows_value);
        CFRelease(ax_app as *const _);
    }

    // Also activate the owning app to bring it frontmost
    if raised {
        unsafe {
            let ws = shared_workspace();
            let apps: *mut Object = msg_send![ws, runningApplications];
            let count: usize = msg_send![apps, count];
            for i in 0..count {
                let app: *mut Object = msg_send![apps, objectAtIndex: i];
                let app_pid: i32 = msg_send![app, processIdentifier];
                if app_pid == pid {
                    let _: objc::runtime::BOOL = msg_send![app, activateWithOptions: 1u64]; // NSApplicationActivateIgnoringOtherApps
                    break;
                }
            }
        }
    }

    // 7.6.1: observe rather than assert. `activateWithOptions:` is asynchronous and AXRaise can succeed on a window
    // of an app that never comes to the front (minimised, another Space, cooperative activation refused), so poll
    // the frontmost process until the timeout, as activate_app does, and report what was seen.
    let mut activated = false;
    if raised {
        let deadline = std::time::Instant::now() + std::time::Duration::from_millis(timeout);
        loop {
            if frontmost_pid() == Some(pid) {
                activated = true;
                break;
            }
            if std::time::Instant::now() >= deadline {
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(30));
        }
    }
    let front_after = frontmost_pid().and_then(|p| bundle_id_for_pid(p));

    Ok(serde_json::json!({
        "windowId": window_id,
        "activated": activated,
        "frontmostAfter": front_after,
        "reason": if activated {
            serde_json::Value::Null
        } else if raised {
            serde_json::json!("not_frontmost")
        } else {
            serde_json::json!("raise_failed")
        },
    }))
}

/// Read a CFString attribute from an AX element.
fn ax_string_attr(element: AXUIElementRef, name: &str) -> Option<String> {
    let key = CFString::new(name);
    let mut value: RawCFTypeRef = std::ptr::null();
    let err =
        unsafe { AXUIElementCopyAttributeValue(element, key.as_concrete_TypeRef(), &mut value) };
    if err != K_AX_ERROR_SUCCESS || value.is_null() {
        return None;
    }
    extern "C" {
        fn CFGetTypeID(cf: RawCFTypeRef) -> usize;
        fn CFStringGetTypeID() -> usize;
    }
    let is_string = unsafe { CFGetTypeID(value) == CFStringGetTypeID() };
    if !is_string {
        unsafe { CFRelease(value) };
        return None;
    }
    let s: CFString = unsafe { TCFType::wrap_under_create_rule(value as CFStringRef) };
    Some(s.to_string())
}

/// Read a CFBoolean attribute from an AX element.
fn ax_bool_attr(element: AXUIElementRef, name: &str) -> Option<bool> {
    let key = CFString::new(name);
    let mut value: RawCFTypeRef = std::ptr::null();
    let err =
        unsafe { AXUIElementCopyAttributeValue(element, key.as_concrete_TypeRef(), &mut value) };
    if err != K_AX_ERROR_SUCCESS || value.is_null() {
        return None;
    }
    extern "C" {
        fn CFGetTypeID(cf: RawCFTypeRef) -> usize;
        fn CFBooleanGetTypeID() -> usize;
    }
    let result = unsafe {
        if CFGetTypeID(value) == CFBooleanGetTypeID() {
            let b: CFBoolean = TCFType::wrap_under_get_rule(value as _);
            Some(bool::from(b))
        } else {
            None
        }
    };
    unsafe { CFRelease(value) };
    result
}

/// Read a CGPoint (type 1) or CGSize (type 2) AXValue attribute as (a, b).
fn ax_pair_attr(element: AXUIElementRef, name: &str, value_type: u32) -> Option<(f64, f64)> {
    let key = CFString::new(name);
    let mut value: RawCFTypeRef = std::ptr::null();
    let err =
        unsafe { AXUIElementCopyAttributeValue(element, key.as_concrete_TypeRef(), &mut value) };
    if err != K_AX_ERROR_SUCCESS || value.is_null() {
        return None;
    }
    let mut pair = [0f64; 2];
    let ok = unsafe {
        AXValueGetValue(
            value,
            value_type,
            pair.as_mut_ptr() as *mut std::ffi::c_void,
        )
    };
    unsafe { CFRelease(value) };
    if ok {
        Some((pair[0], pair[1]))
    } else {
        None
    }
}

/// Accessibility facts about an app's windows, used to label window kinds.
///
/// Returns `[{title, role, subrole, modal, bounds}]` for each AXWindow of `pid`.
/// Apps that draw their own UI (Unreal, Blender) often expose few or none; callers
/// fall back to geometric heuristics. A short messaging timeout keeps a hung app
/// from stalling the caller.
#[napi]
pub fn get_window_ax_info(pid: i32) -> napi::Result<serde_json::Value> {
    extern "C" {
        fn AXUIElementSetMessagingTimeout(element: AXUIElementRef, timeout: f32) -> AXError;
        fn CFArrayGetCount(array: CFArrayRef) -> isize;
        fn CFArrayGetValueAtIndex(array: CFArrayRef, idx: isize) -> RawCFTypeRef;
    }
    let ax_app = unsafe { AXUIElementCreateApplication(pid) };
    if ax_app.is_null() {
        return Ok(serde_json::json!([]));
    }
    unsafe { AXUIElementSetMessagingTimeout(ax_app, 0.4) };
    let key = CFString::new("AXWindows");
    let mut windows: RawCFTypeRef = std::ptr::null();
    let err =
        unsafe { AXUIElementCopyAttributeValue(ax_app, key.as_concrete_TypeRef(), &mut windows) };
    if err != K_AX_ERROR_SUCCESS || windows.is_null() {
        unsafe { CFRelease(ax_app as *const _) };
        return Ok(serde_json::json!([]));
    }
    let array = windows as CFArrayRef;
    let count = unsafe { CFArrayGetCount(array) }.max(0) as usize;
    let mut out = Vec::with_capacity(count);
    for i in 0..count.min(64) {
        let win = unsafe { CFArrayGetValueAtIndex(array, i as isize) } as AXUIElementRef;
        if win.is_null() {
            continue;
        }
        let position = ax_pair_attr(win, "AXPosition", 1);
        let size = ax_pair_attr(win, "AXSize", 2);
        out.push(serde_json::json!({
            "title": ax_string_attr(win, "AXTitle"),
            "role": ax_string_attr(win, "AXRole"),
            "subrole": ax_string_attr(win, "AXSubrole"),
            "modal": ax_bool_attr(win, "AXModal"),
            "bounds": match (position, size) {
                (Some((x, y)), Some((w, h))) => serde_json::json!({ "x": x, "y": y, "width": w, "height": h }),
                _ => serde_json::Value::Null,
            },
        }));
    }
    unsafe {
        CFRelease(windows);
        CFRelease(ax_app as *const _);
    }
    Ok(serde_json::json!(out))
}

// ---------------------------------------------------------------------------
// 8.0 (arrange_windows, docs/specs/v8/arrange-windows.md W3): a window's frame and state through accessibility
// (AXPosition, AXSize, AXMinimized, AXFullScreen), and each display's work area (NSScreen.visibleFrame).
// ---------------------------------------------------------------------------

const K_CG_WINDOW_LIST_OPTION_ALL: u32 = 0;

extern "C" {
    fn AXValueCreate(value_type: u32, value_ptr: *const std::ffi::c_void) -> RawCFTypeRef;
    fn AXUIElementIsAttributeSettable(element: AXUIElementRef, attribute: CFStringRef, settable: *mut bool) -> AXError;
    fn CGDisplayIsBuiltin(display: u32) -> u32;
}

struct CgWindowInfo {
    pid: i32,
    title: Option<String>,
    bounds: Option<(f64, f64, f64, f64)>,
}

/// The owner, title and bounds of a window, minimised windows included (they are off screen).
fn cg_window_info(window_id: u32) -> Option<CgWindowInfo> {
    extern "C" {
        fn CFArrayGetCount(array: CFArrayRef) -> isize;
    }
    let array_ref = unsafe { CGWindowListCopyWindowInfo(K_CG_WINDOW_LIST_OPTION_ALL, K_CG_NULL_WINDOW_ID) };
    if array_ref.is_null() {
        return None;
    }
    let count = unsafe { CFArrayGetCount(array_ref) }.max(0) as usize;
    let mut found = None;
    for i in 0..count {
        let dict = unsafe { cg_array_get_dict(array_ref, i) };
        if dict_get_i64(dict, "kCGWindowNumber") != Some(window_id as i64) {
            continue;
        }
        let bounds = dict_get_dict(dict, "kCGWindowBounds").map(|b| {
            (
                dict_get_f64(b, "X").unwrap_or(0.0),
                dict_get_f64(b, "Y").unwrap_or(0.0),
                dict_get_f64(b, "Width").unwrap_or(0.0),
                dict_get_f64(b, "Height").unwrap_or(0.0),
            )
        });
        found = dict_get_i64(dict, "kCGWindowOwnerPID").map(|pid| CgWindowInfo {
            pid: pid as i32,
            title: dict_get_string(dict, "kCGWindowName"),
            bounds,
        });
        break;
    }
    unsafe { CFRelease(array_ref as *const _) };
    found
}

fn ax_copy(element: AXUIElementRef, attribute: &str) -> Option<RawCFTypeRef> {
    let key = CFString::new(attribute);
    let mut value: RawCFTypeRef = std::ptr::null();
    let err = unsafe { AXUIElementCopyAttributeValue(element, key.as_concrete_TypeRef(), &mut value) };
    if err == K_AX_ERROR_SUCCESS && !value.is_null() { Some(value) } else { None }
}

fn ax_frame(element: AXUIElementRef) -> Option<(f64, f64, f64, f64)> {
    let position = ax_copy(element, "AXPosition")?;
    let Some(size) = ax_copy(element, "AXSize") else {
        unsafe { CFRelease(position) };
        return None;
    };
    let mut point = core_graphics::geometry::CGPoint::new(0.0, 0.0);
    let mut extent = core_graphics::geometry::CGSize::new(0.0, 0.0);
    // kAXValueCGPointType = 1, kAXValueCGSizeType = 2
    let ok = unsafe {
        AXValueGetValue(position, 1, &mut point as *mut _ as *mut std::ffi::c_void)
            && AXValueGetValue(size, 2, &mut extent as *mut _ as *mut std::ffi::c_void)
    };
    unsafe {
        CFRelease(position);
        CFRelease(size);
    }
    ok.then_some((point.x, point.y, extent.width, extent.height))
}

fn ax_bool(element: AXUIElementRef, attribute: &str) -> Option<bool> {
    let value = ax_copy(element, attribute)?;
    let wrapped: core_foundation::base::CFType = unsafe { TCFType::wrap_under_create_rule(value) };
    wrapped.downcast::<CFBoolean>().map(bool::from)
}

fn ax_set(element: AXUIElementRef, attribute: &str, value: RawCFTypeRef) -> AXError {
    let key = CFString::new(attribute);
    unsafe { AXUIElementSetAttributeValue(element, key.as_concrete_TypeRef(), value) }
}

fn ax_set_bool(element: AXUIElementRef, attribute: &str, on: bool) -> AXError {
    let value = if on { CFBoolean::true_value() } else { CFBoolean::false_value() };
    ax_set(element, attribute, value.to_void() as RawCFTypeRef)
}

fn ax_settable(element: AXUIElementRef, attribute: &str) -> bool {
    let key = CFString::new(attribute);
    let mut settable = false;
    let err = unsafe { AXUIElementIsAttributeSettable(element, key.as_concrete_TypeRef(), &mut settable) };
    err == K_AX_ERROR_SUCCESS && settable
}

fn ax_set_point(element: AXUIElementRef, x: f64, y: f64) -> AXError {
    let point = core_graphics::geometry::CGPoint::new(x, y);
    let value = unsafe { AXValueCreate(1, &point as *const _ as *const std::ffi::c_void) };
    if value.is_null() {
        return -25200;
    }
    let err = ax_set(element, "AXPosition", value);
    unsafe { CFRelease(value) };
    err
}

fn ax_set_size(element: AXUIElementRef, width: f64, height: f64) -> AXError {
    let size = core_graphics::geometry::CGSize::new(width, height);
    let value = unsafe { AXValueCreate(2, &size as *const _ as *const std::ffi::c_void) };
    if value.is_null() {
        return -25200;
    }
    let err = ax_set(element, "AXSize", value);
    unsafe { CFRelease(value) };
    err
}

/// The accessibility element of a window (retained; release it), matched as `activate_window` matches: its frame
/// first (two windows of an app can share a title), then its title, then the app's only window.
fn ax_window_for(app: AXUIElementRef, info: &CgWindowInfo) -> Option<AXUIElementRef> {
    extern "C" {
        fn CFArrayGetCount(array: CFArrayRef) -> isize;
        fn CFArrayGetValueAtIndex(array: CFArrayRef, idx: isize) -> RawCFTypeRef;
        fn CFRetain(cf: RawCFTypeRef) -> RawCFTypeRef;
    }
    let windows = ax_copy(app, "AXWindows")?;
    let count = unsafe { CFArrayGetCount(windows as CFArrayRef) };
    let mut by_frame = None;
    let mut by_title = None;
    for i in 0..count {
        let window = unsafe { CFArrayGetValueAtIndex(windows as CFArrayRef, i) } as AXUIElementRef;
        if window.is_null() {
            continue;
        }
        if by_frame.is_none() {
            if let (Some((ex, ey, ew, eh)), Some((x, y, w, h))) = (info.bounds, ax_frame(window)) {
                if (x - ex).abs() < 2.0 && (y - ey).abs() < 2.0 && (w - ew).abs() < 2.0 && (h - eh).abs() < 2.0 {
                    by_frame = Some(window);
                }
            }
        }
        if by_title.is_none() {
            if let Some(expected) = info.title.as_ref().filter(|t| !t.is_empty()) {
                if let Some(value) = ax_copy(window, "AXTitle") {
                    let title: CFString = unsafe { TCFType::wrap_under_create_rule(value as CFStringRef) };
                    if title.to_string() == *expected {
                        by_title = Some(window);
                    }
                }
            }
        }
    }
    let only = if count == 1 { Some(unsafe { CFArrayGetValueAtIndex(windows as CFArrayRef, 0) } as AXUIElementRef) } else { None };
    let chosen = by_frame.or(by_title).or(only).filter(|w| !w.is_null());
    if let Some(window) = chosen {
        unsafe { CFRetain(window as RawCFTypeRef) };
    }
    unsafe { CFRelease(windows) };
    chosen
}

/// 8.0 (arrange_windows): set a window's state and frame through accessibility and read them back.
pub fn set_window_frame(window_id: u32, request: &crate::arrange::WindowFrameRequest) -> napi::Result<serde_json::Value> {
    extern "C" {
        fn AXUIElementSetMessagingTimeout(element: AXUIElementRef, timeout: f32) -> AXError;
    }
    let reply = |ok: bool, frame: Option<(f64, f64, f64, f64)>, state: Option<&str>, reason: Option<&str>, detail: Option<String>| {
        serde_json::json!({
            "windowId": window_id, "ok": ok,
            "frame": frame.map(|(x, y, w, h)| serde_json::json!({ "x": x, "y": y, "width": w, "height": h })),
            "state": state, "reason": reason, "detail": detail,
        })
    };
    let Some(info) = cg_window_info(window_id) else {
        return Ok(reply(false, None, None, Some("window_not_found"), None));
    };
    let app = unsafe { AXUIElementCreateApplication(info.pid) };
    if app.is_null() {
        return Ok(reply(false, None, None, Some("window_not_found"), None));
    }
    // An app that does not answer holds each call at most a second.
    unsafe { AXUIElementSetMessagingTimeout(app, 1.0) };
    let Some(window) = ax_window_for(app, &info) else {
        unsafe { CFRelease(app as *const _) };
        return Ok(reply(false, info.bounds, None, Some("refused"), Some("The app does not expose this window to accessibility.".into())));
    };
    let pause = |ms: u64| std::thread::sleep(std::time::Duration::from_millis(ms));
    let mut failures: Vec<String> = Vec::new();
    fn note(failures: &mut Vec<String>, what: &str, err: AXError) {
        if err != K_AX_ERROR_SUCCESS {
            failures.push(format!("{what}: accessibility error {err}"));
        }
    }
    // Put the window's frame where the request says (fields left out are kept): position, size, position, since a move
    // onto a smaller display can clamp the size and a resize can nudge the origin.
    let place = |failures: &mut Vec<String>| {
        if request.x.is_none() && request.y.is_none() && request.width.is_none() && request.height.is_none() {
            return;
        }
        let (cx, cy, cw, ch) = ax_frame(window).or(info.bounds).unwrap_or((0.0, 0.0, 0.0, 0.0));
        let (x, y) = (request.x.unwrap_or(cx), request.y.unwrap_or(cy));
        let (w, h) = (request.width.unwrap_or(cw), request.height.unwrap_or(ch));
        let moves = (x - cx).abs() >= 0.5 || (y - cy).abs() >= 0.5;
        let resizes = (w - cw).abs() >= 0.5 || (h - ch).abs() >= 0.5;
        let can_move = ax_settable(window, "AXPosition");
        let can_resize = ax_settable(window, "AXSize");
        if moves && !can_move {
            failures.push("The window cannot be moved (AXPosition is not settable).".into());
        }
        if resizes && !can_resize {
            failures.push("The window cannot be resized (AXSize is not settable).".into());
        }
        if can_move && (moves || resizes) {
            note(failures, "AXPosition", ax_set_point(window, x, y));
        }
        if can_resize && resizes {
            note(failures, "AXSize", ax_set_size(window, w, h));
        }
        if can_move && (moves || resizes) {
            note(failures, "AXPosition", ax_set_point(window, x, y));
        }
        pause(60);
    };
    let unminimise = |failures: &mut Vec<String>| {
        if ax_bool(window, "AXMinimized") == Some(true) {
            note(failures, "AXMinimized", ax_set_bool(window, "AXMinimized", false));
            pause(500);
        }
    };
    let leave_full_screen = |failures: &mut Vec<String>| {
        if ax_bool(window, "AXFullScreen") == Some(true) {
            note(failures, "AXFullScreen", ax_set_bool(window, "AXFullScreen", false));
            pause(900); // leaving full screen animates; a move before it ends is lost
        }
    };
    match request.state.as_deref() {
        Some("minimized") => {
            note(&mut failures, "AXMinimized", ax_set_bool(window, "AXMinimized", true));
            // Minimising animates into the Dock, and AXMinimized reads false until the window is there (found live on
            // macOS 26.2: Safari minimised, the read straight after said normal). Wait for it, 1.5 s at most.
            for _ in 0..15 {
                if ax_bool(window, "AXMinimized") == Some(true) {
                    break;
                }
                pause(100);
            }
        }
        Some("fullscreen") => {
            unminimise(&mut failures);
            if ax_bool(window, "AXFullScreen") != Some(true) {
                // Full screen takes the display the window is on: with a frame, move it there first.
                place(&mut failures);
                note(&mut failures, "AXFullScreen", ax_set_bool(window, "AXFullScreen", true));
                pause(900); // the full-screen animation, so the read-back sees it
            }
        }
        Some(_) => {
            // normal (and maximized, which the caller sends as the work area's frame on macOS)
            unminimise(&mut failures);
            leave_full_screen(&mut failures);
            place(&mut failures);
        }
        // No state: the state is left as it is, and a frame is set if one is given. Nothing at all reads the window back.
        None => place(&mut failures),
    }
    let frame = ax_frame(window);
    let state = if ax_bool(window, "AXMinimized") == Some(true) {
        "minimized"
    } else if ax_bool(window, "AXFullScreen") == Some(true) {
        "fullscreen"
    } else {
        "normal"
    };
    unsafe {
        CFRelease(window as *const _);
        CFRelease(app as *const _);
    }
    let ok = failures.is_empty();
    Ok(reply(ok, frame, Some(state), if ok { None } else { Some("refused") }, if ok { None } else { Some(failures.join(" ")) }))
}

/// 8.0 (arrange_windows): each display's bounds and work area (without the menu bar and the Dock), top-left origin
/// like every other coordinate here.
pub fn display_work_areas() -> napi::Result<serde_json::Value> {
    unsafe {
        let class = Class::get("NSScreen").ok_or_else(|| napi::Error::from_reason("NSScreen is unavailable"))?;
        let screens: *mut Object = msg_send![class, screens];
        if screens.is_null() {
            return Ok(serde_json::json!([]));
        }
        let count: usize = msg_send![screens, count];
        // Cocoa puts the origin at the bottom left of the first screen (the one with the menu bar); flip to top left.
        let mut primary_height = 0.0;
        let mut result = Vec::new();
        for i in 0..count {
            let screen: *mut Object = msg_send![screens, objectAtIndex: i];
            let frame: CGRect = msg_send![screen, frame];
            let visible: CGRect = msg_send![screen, visibleFrame];
            if i == 0 {
                primary_height = frame.size.height;
            }
            let description: *mut Object = msg_send![screen, deviceDescription];
            let key = CFString::new("NSScreenNumber");
            let number: *mut Object = msg_send![description, objectForKey: key.as_concrete_TypeRef() as *mut Object];
            let display_id: u32 = if number.is_null() { 0 } else { msg_send![number, unsignedIntValue] };
            let name: *mut Object = msg_send![screen, localizedName];
            let bounds = CGDisplayBounds(display_id);
            result.push(serde_json::json!({
                "displayId": display_id,
                "x": bounds.origin.x, "y": bounds.origin.y, "width": bounds.size.width, "height": bounds.size.height,
                "work": {
                    "x": visible.origin.x,
                    "y": primary_height - (visible.origin.y + visible.size.height),
                    "width": visible.size.width,
                    "height": visible.size.height,
                },
                "main": display_id == CGMainDisplayID(),
                "builtIn": CGDisplayIsBuiltin(display_id) != 0,
                "name": nsstring_to_string(name),
            }));
        }
        Ok(serde_json::json!(result))
    }
}

/// 8.0 (`dock`, docs/specs/v8/dock-taskbar.md K2): the Dock as its accessibility tree shows it. Read-only: the list's
/// frame on screen and each item's title, kind (`app`, `folder`, `file`, `url`, `minimized_window`, `trash`), whether
/// its app is running, its badge (an unread count) and its URL. Separators are left out.
pub fn dock_items() -> napi::Result<serde_json::Value> {
    extern "C" {
        fn AXUIElementSetMessagingTimeout(element: AXUIElementRef, timeout: f32) -> AXError;
        fn CFArrayGetCount(array: CFArrayRef) -> isize;
        fn CFArrayGetValueAtIndex(array: CFArrayRef, index: isize) -> RawCFTypeRef;
        fn CFGetTypeID(cf: RawCFTypeRef) -> usize;
        fn CFURLGetTypeID() -> usize;
        fn CFURLGetString(url: RawCFTypeRef) -> CFStringRef;
    }
    let pid = unsafe {
        let Some(class) = Class::get("NSRunningApplication") else {
            return Ok(serde_json::json!({ "running": false, "rect": null, "items": [] }));
        };
        let id = CFString::new("com.apple.dock");
        let apps: *mut Object = msg_send![class, runningApplicationsWithBundleIdentifier: id.as_concrete_TypeRef() as *mut Object];
        let count: usize = if apps.is_null() { 0 } else { msg_send![apps, count] };
        if count == 0 {
            None
        } else {
            let app: *mut Object = msg_send![apps, objectAtIndex: 0usize];
            let pid: i32 = msg_send![app, processIdentifier];
            (pid > 0).then_some(pid)
        }
    };
    let Some(pid) = pid else {
        return Ok(serde_json::json!({ "running": false, "rect": null, "items": [] }));
    };
    let app = unsafe { AXUIElementCreateApplication(pid) };
    if app.is_null() {
        return Ok(serde_json::json!({ "running": true, "rect": null, "items": [] }));
    }
    unsafe { AXUIElementSetMessagingTimeout(app, 1.0) };
    let url_of = |element: AXUIElementRef| -> Option<String> {
        let value = ax_copy(element, "AXURL")?;
        let text = unsafe {
            if CFGetTypeID(value) == CFURLGetTypeID() {
                let string = CFURLGetString(value);
                if string.is_null() {
                    None
                } else {
                    let wrapped: CFString = TCFType::wrap_under_get_rule(string);
                    Some(wrapped.to_string())
                }
            } else {
                None
            }
        };
        unsafe { CFRelease(value) };
        text
    };
    let mut rect = serde_json::Value::Null;
    let mut items: Vec<serde_json::Value> = Vec::new();
    if let Some(children) = ax_copy(app, "AXChildren") {
        let count = unsafe { CFArrayGetCount(children as CFArrayRef) };
        for index in 0..count {
            let list = unsafe { CFArrayGetValueAtIndex(children as CFArrayRef, index) } as AXUIElementRef;
            if ax_string_attr(list, "AXRole").as_deref() != Some("AXList") {
                continue;
            }
            if let Some((x, y, width, height)) = ax_frame(list) {
                rect = serde_json::json!({ "x": x, "y": y, "width": width, "height": height });
            }
            if let Some(entries) = ax_copy(list, "AXChildren") {
                let total = unsafe { CFArrayGetCount(entries as CFArrayRef) };
                for at in 0..total {
                    let item = unsafe { CFArrayGetValueAtIndex(entries as CFArrayRef, at) } as AXUIElementRef;
                    let kind = match ax_string_attr(item, "AXSubrole").as_deref() {
                        Some("AXApplicationDockItem") => "app",
                        Some("AXFolderDockItem") => "folder",
                        Some("AXDocumentDockItem") => "file",
                        Some("AXURLDockItem") => "url",
                        Some("AXMinimizedWindowDockItem") => "minimized_window",
                        Some("AXTrashDockItem") => "trash",
                        Some("AXSeparatorDockItem") => continue,
                        _ => "other",
                    };
                    items.push(serde_json::json!({
                        "title": ax_string_attr(item, "AXTitle"),
                        "kind": kind,
                        "running": ax_bool_attr(item, "AXIsApplicationRunning").unwrap_or(false),
                        "badge": ax_string_attr(item, "AXStatusLabel"),
                        "url": url_of(item),
                    }));
                }
                unsafe { CFRelease(entries) };
            }
            break;
        }
        unsafe { CFRelease(children) };
    }
    unsafe { CFRelease(app as RawCFTypeRef) };
    Ok(serde_json::json!({ "running": true, "rect": rect, "items": items }))
}
