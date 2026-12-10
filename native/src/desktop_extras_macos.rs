//! 8.0 (docs/specs/v8/desktop-extras.md): the macOS side of the desktop extras, all through public APIs.
//!
//! - The menu bar's status icons (every app's `AXExtrasMenuBar`): list them, press one, read the menu or panel it
//!   opened, and press an item in it by its label.
//! - Notification banners and alerts (the NotificationCenter process's accessibility tree): read them, press one, or
//!   run one of its own actions (Show, Close, a reply button).
//! - The machine's state for the status card: the battery (IOKit power sources), the thermal state (NSProcessInfo) and
//!   memory pressure (the `kern.memorystatus_vm_pressure_level` sysctl).
//! - Keyboard input sources (Text Input Sources in Carbon): the current one, the enabled ones, and choosing one.
//! - Sound devices (Core Audio): outputs and inputs, the default of each, and the input's volume and mute.

use core_foundation::array::CFArrayRef;
use core_foundation::base::{CFRelease, CFType, TCFType};
use core_foundation::boolean::CFBoolean;
use core_foundation::dictionary::{CFDictionary, CFDictionaryRef};
use core_foundation::number::CFNumber;
use core_foundation::string::{CFString, CFStringRef};
use objc::runtime::{Class, Object};
use objc::{msg_send, sel, sel_impl};
use serde_json::{json, Value};
use std::ffi::c_void;
use std::time::{Duration, Instant};

type AXUIElementRef = *mut c_void;
type AXError = i32;
type Raw = *const c_void;

#[link(name = "ApplicationServices", kind = "framework")]
extern "C" {
    fn AXUIElementCreateApplication(pid: i32) -> AXUIElementRef;
    fn AXUIElementCopyAttributeValue(element: AXUIElementRef, attribute: CFStringRef, value: *mut Raw) -> AXError;
    fn AXUIElementCopyActionNames(element: AXUIElementRef, names: *mut CFArrayRef) -> AXError;
    fn AXUIElementPerformAction(element: AXUIElementRef, action: CFStringRef) -> AXError;
    fn AXUIElementSetMessagingTimeout(element: AXUIElementRef, timeout: f32) -> AXError;
    fn AXValueGetValue(value: Raw, kind: u32, out: *mut c_void) -> bool;
}

extern "C" {
    fn CFArrayGetCount(array: CFArrayRef) -> isize;
    fn CFArrayGetValueAtIndex(array: CFArrayRef, index: isize) -> Raw;
    fn CFGetTypeID(cf: Raw) -> usize;
    fn CFStringGetTypeID() -> usize;
    fn CFBooleanGetTypeID() -> usize;
    fn CFNumberGetTypeID() -> usize;
    fn CFBooleanGetValue(value: Raw) -> u8;
    fn CFRetain(cf: Raw) -> Raw;
    fn CFDictionaryGetValue(dict: CFDictionaryRef, key: Raw) -> Raw;
}

const AX_SUCCESS: AXError = 0;
// AXError.h: -25211 is kAXErrorAPIDisabled; -25212 (kAXErrorNoValue) is not a refusal.
const AX_API_DISABLED: AXError = -25211;

/// An accessibility element this code owns (released when dropped).
struct Ax(AXUIElementRef);

impl Drop for Ax {
    fn drop(&mut self) {
        if !self.0.is_null() {
            unsafe { CFRelease(self.0 as Raw) };
        }
    }
}

impl Ax {
    fn app(pid: i32, timeout: f32) -> Option<Ax> {
        let element = unsafe { AXUIElementCreateApplication(pid) };
        if element.is_null() {
            return None;
        }
        unsafe { AXUIElementSetMessagingTimeout(element, timeout) };
        Some(Ax(element))
    }

    fn copy(&self, attribute: &str) -> Result<Raw, AXError> {
        let key = CFString::new(attribute);
        let mut value: Raw = std::ptr::null();
        let error = unsafe { AXUIElementCopyAttributeValue(self.0, key.as_concrete_TypeRef(), &mut value) };
        if error != AX_SUCCESS || value.is_null() {
            return Err(error);
        }
        Ok(value)
    }

    fn element(&self, attribute: &str) -> Option<Ax> {
        let value = self.copy(attribute).ok()?;
        unsafe { AXUIElementSetMessagingTimeout(value as AXUIElementRef, 0.5) };
        Some(Ax(value as AXUIElementRef))
    }

    fn string(&self, attribute: &str) -> Option<String> {
        let value = self.copy(attribute).ok()?;
        unsafe {
            if CFGetTypeID(value) == CFStringGetTypeID() {
                let text: CFString = TCFType::wrap_under_create_rule(value as CFStringRef);
                let text = text.to_string();
                return (!text.is_empty()).then_some(text);
            }
            if CFGetTypeID(value) == CFNumberGetTypeID() {
                let number: CFNumber = TCFType::wrap_under_create_rule(value as _);
                return number.to_f64().map(|n| if n.fract() == 0.0 { format!("{}", n as i64) } else { format!("{n}") });
            }
            CFRelease(value);
        }
        None
    }

    fn boolean(&self, attribute: &str) -> Option<bool> {
        let value = self.copy(attribute).ok()?;
        let result = unsafe {
            if CFGetTypeID(value) == CFBooleanGetTypeID() {
                Some(CFBooleanGetValue(value) != 0)
            } else if CFGetTypeID(value) == CFNumberGetTypeID() {
                let number: CFNumber = TCFType::wrap_under_get_rule(value as _);
                number.to_i64().map(|n| n != 0)
            } else {
                None
            }
        };
        unsafe { CFRelease(value) };
        result
    }

    fn children_of(&self, attribute: &str) -> Vec<Ax> {
        let Ok(value) = self.copy(attribute) else { return Vec::new() };
        let array = value as CFArrayRef;
        let count = unsafe { CFArrayGetCount(array) };
        let mut out = Vec::with_capacity(count.max(0) as usize);
        for index in 0..count {
            let child = unsafe { CFArrayGetValueAtIndex(array, index) };
            if !child.is_null() {
                unsafe {
                    CFRetain(child);
                    AXUIElementSetMessagingTimeout(child as AXUIElementRef, 0.5);
                }
                out.push(Ax(child as AXUIElementRef));
            }
        }
        unsafe { CFRelease(value) };
        out
    }

    fn children(&self) -> Vec<Ax> {
        self.children_of("AXChildren")
    }

    fn actions(&self) -> Vec<String> {
        let mut array: CFArrayRef = std::ptr::null();
        let error = unsafe { AXUIElementCopyActionNames(self.0, &mut array) };
        if error != AX_SUCCESS || array.is_null() {
            return Vec::new();
        }
        let count = unsafe { CFArrayGetCount(array) };
        let mut out = Vec::new();
        for index in 0..count {
            let name = unsafe { CFArrayGetValueAtIndex(array, index) } as CFStringRef;
            if !name.is_null() {
                let name: CFString = unsafe { TCFType::wrap_under_get_rule(name) };
                out.push(name.to_string());
            }
        }
        unsafe { CFRelease(array as Raw) };
        out
    }

    fn perform(&self, action: &str) -> AXError {
        let name = CFString::new(action);
        unsafe { AXUIElementPerformAction(self.0, name.as_concrete_TypeRef()) }
    }

    fn frame(&self) -> Option<[f64; 4]> {
        let mut point = [0f64; 2];
        let mut size = [0f64; 2];
        let position = self.copy("AXPosition").ok()?;
        let got_point = unsafe { AXValueGetValue(position, 1, point.as_mut_ptr() as *mut c_void) };
        unsafe { CFRelease(position) };
        let extent = self.copy("AXSize").ok()?;
        let got_size = unsafe { AXValueGetValue(extent, 2, size.as_mut_ptr() as *mut c_void) };
        unsafe { CFRelease(extent) };
        (got_point && got_size).then_some([point[0], point[1], size[0], size[1]])
    }

    /// What a person would read on it: the title, else the description, else the value.
    fn label(&self) -> Option<String> {
        self.string("AXTitle").or_else(|| self.string("AXDescription"))
    }
}

fn permission_error(error: AXError) -> bool {
    error == AX_API_DISABLED
}

const PERMISSION: &str = "accessibility_permission_denied: macOS refused this process the app's accessibility interface (kAXErrorAPIDisabled): the process macOS checks is not trusted for control, or on macOS 27.3 and later this app is not among the apps it may control.";

fn nsstring(object: *mut Object) -> Option<String> {
    if object.is_null() {
        return None;
    }
    unsafe {
        let utf8: *const std::os::raw::c_char = msg_send![object, UTF8String];
        (!utf8.is_null()).then(|| std::ffi::CStr::from_ptr(utf8).to_string_lossy().into_owned())
    }
}

/// Running apps that can show anything (activation policy regular or accessory): `(pid, bundle id, name)`.
fn ui_apps() -> Vec<(i32, String, String)> {
    objc::rc::autoreleasepool(|| unsafe {
        let Some(class) = Class::get("NSWorkspace") else { return Vec::new() };
        let workspace: *mut Object = msg_send![class, sharedWorkspace];
        let apps: *mut Object = msg_send![workspace, runningApplications];
        let count: usize = if apps.is_null() { 0 } else { msg_send![apps, count] };
        let mut out = Vec::new();
        for index in 0..count {
            let app: *mut Object = msg_send![apps, objectAtIndex: index];
            let policy: isize = msg_send![app, activationPolicy];
            if policy == 2 {
                continue;
            }
            let pid: i32 = msg_send![app, processIdentifier];
            let id: *mut Object = msg_send![app, bundleIdentifier];
            let name: *mut Object = msg_send![app, localizedName];
            out.push((pid, nsstring(id).unwrap_or_default(), nsstring(name).unwrap_or_default()));
        }
        out
    })
}

fn pid_of(bundle_id: &str) -> Option<i32> {
    objc::rc::autoreleasepool(|| unsafe {
        let class = Class::get("NSRunningApplication")?;
        let id = CFString::new(bundle_id);
        let apps: *mut Object = msg_send![class, runningApplicationsWithBundleIdentifier: id.as_concrete_TypeRef() as *mut Object];
        let count: usize = if apps.is_null() { 0 } else { msg_send![apps, count] };
        if count == 0 {
            return None;
        }
        let app: *mut Object = msg_send![apps, objectAtIndex: 0usize];
        let pid: i32 = msg_send![app, processIdentifier];
        (pid > 0).then_some(pid)
    })
}

fn frame_json(frame: Option<[f64; 4]>) -> Value {
    frame.map_or(Value::Null, |[x, y, width, height]| json!({ "x": x, "y": y, "width": width, "height": height }))
}

// ── The menu bar's status icons ─────────────────────────────────────────────────────────────────────────────────

/// Every status icon in the menu bar: `{items: [{pid, app, app_name, index, name, value, id, frame}]}`.
pub fn menu_extras() -> napi::Result<Value> {
    let started = Instant::now();
    let mut items = Vec::new();
    let mut denied = false;
    for (pid, bundle_id, app_name) in ui_apps() {
        if started.elapsed() > Duration::from_secs(5) {
            break;
        }
        let Some(app) = Ax::app(pid, 0.25) else { continue };
        let bar = match app.copy("AXExtrasMenuBar") {
            Ok(value) => Ax(value as AXUIElementRef),
            Err(error) => {
                denied |= permission_error(error);
                continue;
            }
        };
        for (index, item) in bar.children().iter().enumerate() {
            let name = item.label();
            let id = item.string("AXIdentifier");
            items.push(json!({
                "pid": pid, "app": bundle_id, "app_name": app_name, "index": index,
                "name": name, "value": item.string("AXValue"), "id": id, "frame": frame_json(item.frame()),
            }));
        }
    }
    if denied && items.is_empty() {
        return Err(napi::Error::from_reason(PERMISSION));
    }
    Ok(json!({ "items": items }))
}

fn extra_at(pid: i32, index: u32) -> Option<Ax> {
    let app = Ax::app(pid, 0.5)?;
    let bar = app.element("AXExtrasMenuBar")?;
    bar.children().into_iter().nth(index as usize)
}

fn norm(text: &str) -> String {
    text.trim().trim_end_matches('…').trim_end_matches("...").trim().to_lowercase()
}

fn menu_item_json(item: &Ax) -> Option<Value> {
    let role = item.string("AXRole").unwrap_or_default();
    if role != "AXMenuItem" {
        return None;
    }
    let title = item.string("AXTitle");
    if title.is_none() {
        return None; // a separator
    }
    let mark = item.string("AXMenuItemMarkChar");
    let submenu = item.children().iter().any(|child| child.string("AXRole").as_deref() == Some("AXMenu"));
    Some(json!({
        "title": title, "enabled": item.boolean("AXEnabled").unwrap_or(true),
        "checked": mark.is_some_and(|m| !m.trim().is_empty()), "submenu": submenu,
    }))
}

fn open_menu(item: &Ax) -> Option<Ax> {
    item.children().into_iter().find(|child| child.string("AXRole").as_deref() == Some("AXMenu"))
}

/// The labelled and pressable parts of a panel (a Control Center module), in reading order, at most `limit`.
fn panel_parts(root: &Ax, out: &mut Vec<Value>, depth: u32, limit: usize, deadline: Instant) {
    if depth > 12 || out.len() >= limit || Instant::now() > deadline {
        return;
    }
    let role = root.string("AXRole").unwrap_or_default();
    let label = root.label();
    let value = root.string("AXValue");
    let pressable = root.actions().iter().any(|action| action == "AXPress");
    if (pressable && label.is_some()) || (role == "AXStaticText" && value.is_some()) {
        out.push(json!({
            "role": role, "label": label.clone().or_else(|| value.clone()), "value": if label.is_some() { value } else { None },
            "enabled": root.boolean("AXEnabled").unwrap_or(true), "pressable": pressable,
        }));
    }
    for child in root.children() {
        panel_parts(&child, out, depth + 1, limit, deadline);
    }
}

fn find_pressable(root: &Ax, wanted: &str, depth: u32, deadline: Instant) -> Option<Ax> {
    if depth > 12 || Instant::now() > deadline {
        return None;
    }
    let pressable = root.actions().iter().any(|action| action == "AXPress");
    if pressable {
        let labels = [root.string("AXTitle"), root.string("AXDescription"), root.string("AXValue"), root.string("AXIdentifier")];
        if labels.iter().flatten().any(|label| norm(label) == wanted) {
            unsafe { CFRetain(root.0 as Raw) };
            return Some(Ax(root.0));
        }
    }
    for child in root.children() {
        if let Some(found) = find_pressable(&child, wanted, depth + 1, deadline) {
            return Some(found);
        }
    }
    None
}

fn windows_of(pid: i32) -> Vec<Ax> {
    Ax::app(pid, 0.5).map(|app| app.children_of("AXWindows")).unwrap_or_default()
}

/// Press status icon `index` of `pid` (after checking it is still the one named `expect`), read the menu or panel it
/// opened, and, with a `path`, press the item named by each label in turn. `close` closes what opened when nothing
/// was chosen.
pub fn menu_extra_press(pid: i32, index: u32, expect: Option<String>, path: Vec<String>, close: bool) -> napi::Result<Value> {
    let Some(item) = extra_at(pid, index) else {
        return Ok(json!({ "pressed": false, "reason": "not_found" }));
    };
    let name = item.label();
    if let Some(expected) = expect.as_deref() {
        let matches = name.as_deref().is_some_and(|n| norm(n) == norm(expected)) || item.string("AXIdentifier").as_deref() == Some(expected);
        if !matches {
            return Ok(json!({ "pressed": false, "reason": "moved", "name": name }));
        }
    }
    // A menu left open from an earlier call closes first, so the press opens it rather than closing it.
    if open_menu(&item).is_some() {
        item.perform("AXCancel");
        std::thread::sleep(Duration::from_millis(150));
    }
    let before: Vec<Option<[f64; 4]>> = windows_of(pid).iter().map(Ax::frame).collect();
    let error = item.perform("AXPress");
    if permission_error(error) {
        return Err(napi::Error::from_reason(PERMISSION));
    }
    if error != AX_SUCCESS {
        return Ok(json!({ "pressed": false, "reason": "press_failed", "ax_error": error, "name": name }));
    }
    std::thread::sleep(Duration::from_millis(350));
    let deadline = Instant::now() + Duration::from_secs(4);

    // An app's status menu shows as the icon's AXMenu child; a Control Center module as a new window of its process.
    if let Some(menu) = open_menu(&item) {
        let items: Vec<Value> = menu.children().iter().filter_map(menu_item_json).collect();
        if path.is_empty() {
            if close {
                item.perform("AXCancel");
            }
            return Ok(json!({ "pressed": true, "name": name, "opened": "menu", "items": items, "closed": close }));
        }
        let mut level = menu;
        let mut chosen = Vec::new();
        for (step, label) in path.iter().enumerate() {
            let wanted = norm(label);
            let Some(entry) = level.children().into_iter().find(|entry| entry.string("AXTitle").is_some_and(|t| norm(&t) == wanted)) else {
                let available: Vec<Value> = level.children().iter().filter_map(menu_item_json).collect();
                item.perform("AXCancel");
                return Ok(json!({ "pressed": true, "name": name, "opened": "menu", "chosen": chosen, "reason": "item_not_found", "missing": label, "available": available }));
            };
            if !entry.boolean("AXEnabled").unwrap_or(true) {
                item.perform("AXCancel");
                return Ok(json!({ "pressed": true, "name": name, "opened": "menu", "chosen": chosen, "reason": "item_disabled", "missing": label }));
            }
            if step + 1 < path.len() {
                match open_menu(&entry) {
                    Some(sub) => { chosen.push(label.clone()); level = sub; continue }
                    None => {
                        item.perform("AXCancel");
                        return Ok(json!({ "pressed": true, "name": name, "opened": "menu", "chosen": chosen, "reason": "no_submenu", "missing": label }));
                    }
                }
            }
            let error = entry.perform("AXPress");
            if error != AX_SUCCESS {
                item.perform("AXCancel");
                return Ok(json!({ "pressed": true, "name": name, "opened": "menu", "chosen": chosen, "reason": "press_failed", "missing": label, "ax_error": error }));
            }
            chosen.push(label.clone());
        }
        return Ok(json!({ "pressed": true, "name": name, "opened": "menu", "chosen": chosen }));
    }

    let after = windows_of(pid);
    let fresh: Vec<&Ax> = after.iter().filter(|window| !before.contains(&window.frame())).collect();
    let panels: Vec<&Ax> = if fresh.is_empty() { after.iter().collect() } else { fresh };
    if panels.is_empty() {
        return Ok(json!({ "pressed": true, "name": name, "opened": "nothing" }));
    }
    let mut chosen = Vec::new();
    for label in &path {
        let wanted = norm(label);
        let found = panels.iter().find_map(|panel| find_pressable(panel, &wanted, 0, deadline));
        let Some(found) = found else {
            let mut parts = Vec::new();
            for panel in &panels { panel_parts(panel, &mut parts, 0, 80, deadline) }
            item.perform("AXCancel");
            return Ok(json!({ "pressed": true, "name": name, "opened": "panel", "chosen": chosen, "reason": "item_not_found", "missing": label, "available": parts }));
        };
        let error = found.perform("AXPress");
        if error != AX_SUCCESS {
            item.perform("AXCancel");
            return Ok(json!({ "pressed": true, "name": name, "opened": "panel", "chosen": chosen, "reason": "press_failed", "missing": label, "ax_error": error }));
        }
        chosen.push(label.clone());
        std::thread::sleep(Duration::from_millis(300));
    }
    let mut parts = Vec::new();
    for panel in &panels { panel_parts(panel, &mut parts, 0, 80, deadline) }
    let frame = panels.first().and_then(|panel| panel.frame());
    if close {
        item.perform("AXCancel");
    }
    Ok(json!({ "pressed": true, "name": name, "opened": "panel", "frame": frame_json(frame), "items": parts, "chosen": chosen, "closed": close }))
}

/// Close whatever status icon `index` of `pid` has open.
pub fn menu_extra_close(pid: i32, index: u32) -> napi::Result<Value> {
    let Some(item) = extra_at(pid, index) else { return Ok(json!({ "closed": false, "reason": "not_found" })) };
    let error = item.perform("AXCancel");
    Ok(json!({ "closed": error == AX_SUCCESS }))
}

// ── Notifications ───────────────────────────────────────────────────────────────────────────────────────────────

/// A custom action's name: "Name:Close\nTarget:0x0\nSelector:(null)" is Close.
fn action_label(action: &str) -> Option<String> {
    action.strip_prefix("Name:").map(|rest| rest.split('\n').next().unwrap_or(rest).to_string())
}

fn collect_banners(root: &Ax, out: &mut Vec<(Ax, Value)>, depth: u32, deadline: Instant) {
    if depth > 10 || Instant::now() > deadline {
        return;
    }
    let subrole = root.string("AXSubrole").unwrap_or_default();
    if subrole.starts_with("AXNotificationCenter") && root.string("AXRole").as_deref() == Some("AXGroup") {
        let mut title = None;
        let mut subtitle = None;
        let mut body = None;
        for child in root.children() {
            match child.string("AXIdentifier").as_deref() {
                Some("title") => title = child.string("AXValue"),
                Some("subtitle") => subtitle = child.string("AXValue"),
                Some("body") => body = child.string("AXValue"),
                _ => {}
            }
        }
        let description = root.string("AXDescription");
        // The description reads "App, title, subtitle, body": the app is what comes before the title.
        let app = description.as_deref().and_then(|d| match title.as_deref() {
            Some(t) => d.find(&format!(", {t}")).map(|at| d[..at].to_string()),
            None => d.split(", ").next().map(str::to_string),
        });
        let actions: Vec<String> = root.actions().iter().filter_map(|a| if a == "AXPress" { None } else { action_label(a) }).collect();
        let id = root.string("AXIdentifier");
        unsafe { CFRetain(root.0 as Raw) };
        out.push((Ax(root.0), json!({
            "id": id, "kind": subrole.trim_start_matches("AXNotificationCenter").to_lowercase(), "app": app,
            "title": title, "subtitle": subtitle, "body": body, "description": if title.is_none() { description } else { None },
            "actions": actions, "frame": frame_json(root.frame()),
        })));
        return;
    }
    for child in root.children() {
        collect_banners(&child, out, depth + 1, deadline);
    }
}

fn banners() -> Result<Vec<(Ax, Value)>, String> {
    let Some(pid) = pid_of("com.apple.notificationcenterui") else { return Ok(Vec::new()) };
    let Some(app) = Ax::app(pid, 0.5) else { return Ok(Vec::new()) };
    let windows = match app.copy("AXWindows") {
        Ok(value) => {
            unsafe { CFRelease(value) };
            app.children_of("AXWindows")
        }
        Err(error) if permission_error(error) => return Err(PERMISSION.to_string()),
        Err(_) => Vec::new(),
    };
    let deadline = Instant::now() + Duration::from_secs(4);
    let mut out = Vec::new();
    for window in &windows {
        collect_banners(window, &mut out, 0, deadline);
    }
    Ok(out)
}

/// The notifications on screen (banners and alerts; Notification Center's list when it is open).
pub fn notifications() -> napi::Result<Value> {
    let found = banners().map_err(napi::Error::from_reason)?;
    Ok(json!({ "notifications": found.into_iter().map(|(_, value)| value).collect::<Vec<_>>() }))
}

/// Press notification `id` (`action` "press") or run one of its own actions by label (Close, Show, Reply...).
pub fn notification_act(id: String, index: Option<u32>, action: String) -> napi::Result<Value> {
    let found = banners().map_err(napi::Error::from_reason)?;
    let target = found.iter().enumerate().find(|(at, (_, value))| {
        if !id.is_empty() { value["id"].as_str() == Some(id.as_str()) } else { index.is_some_and(|i| i as usize == *at) }
    });
    let Some((_, (element, value))) = target else {
        return Ok(json!({ "done": false, "reason": "not_found", "showing": found.len() }));
    };
    let name = if action.eq_ignore_ascii_case("press") {
        "AXPress".to_string()
    } else {
        let wanted = norm(&action);
        match element.actions().into_iter().find(|a| action_label(a).is_some_and(|label| norm(&label) == wanted)) {
            Some(full) => full,
            None => return Ok(json!({ "done": false, "reason": "no_such_action", "actions": value["actions"].clone() })),
        }
    };
    let error = element.perform(&name);
    Ok(json!({ "done": error == AX_SUCCESS, "notification": value.clone(), "ax_error": if error == AX_SUCCESS { Value::Null } else { json!(error) } }))
}

// ── The machine's state ─────────────────────────────────────────────────────────────────────────────────────────

#[link(name = "IOKit", kind = "framework")]
extern "C" {
    fn IOPSCopyPowerSourcesInfo() -> Raw;
    fn IOPSCopyPowerSourcesList(blob: Raw) -> CFArrayRef;
    fn IOPSGetPowerSourceDescription(blob: Raw, source: Raw) -> CFDictionaryRef;
}

extern "C" {
    fn sysctlbyname(name: *const std::os::raw::c_char, old: *mut c_void, old_len: *mut usize, new: *mut c_void, new_len: usize) -> i32;
}

unsafe fn dict_value(dict: CFDictionaryRef, key: &str) -> Raw {
    let key = CFString::new(key);
    CFDictionaryGetValue(dict, key.as_concrete_TypeRef() as Raw)
}

unsafe fn dict_number(dict: CFDictionaryRef, key: &str) -> Option<f64> {
    let value = dict_value(dict, key);
    if value.is_null() || CFGetTypeID(value) != CFNumberGetTypeID() {
        return None;
    }
    let number: CFNumber = TCFType::wrap_under_get_rule(value as _);
    number.to_f64()
}

unsafe fn dict_string(dict: CFDictionaryRef, key: &str) -> Option<String> {
    let value = dict_value(dict, key);
    if value.is_null() || CFGetTypeID(value) != CFStringGetTypeID() {
        return None;
    }
    let text: CFString = TCFType::wrap_under_get_rule(value as CFStringRef);
    Some(text.to_string())
}

unsafe fn dict_bool(dict: CFDictionaryRef, key: &str) -> Option<bool> {
    let value = dict_value(dict, key);
    if value.is_null() || CFGetTypeID(value) != CFBooleanGetTypeID() {
        return None;
    }
    Some(CFBooleanGetValue(value) != 0)
}

fn battery() -> Value {
    unsafe {
        let blob = IOPSCopyPowerSourcesInfo();
        if blob.is_null() {
            return Value::Null;
        }
        let list = IOPSCopyPowerSourcesList(blob);
        let mut out = Value::Null;
        if !list.is_null() {
            for index in 0..CFArrayGetCount(list) {
                let source = CFArrayGetValueAtIndex(list, index);
                let description = IOPSGetPowerSourceDescription(blob, source);
                if description.is_null() || dict_string(description, "Type").as_deref() != Some("InternalBattery") {
                    continue;
                }
                if dict_bool(description, "Is Present") == Some(false) {
                    continue;
                }
                let current = dict_number(description, "Current Capacity");
                let max = dict_number(description, "Max Capacity").filter(|m| *m > 0.0);
                let percent = match (current, max) { (Some(c), Some(m)) => Some((c / m * 100.0).round()), (Some(c), None) => Some(c), _ => None };
                let on_battery = dict_string(description, "Power Source State").as_deref() == Some("Battery Power");
                let minutes = dict_number(description, "Time to Empty").filter(|m| *m > 0.0 && on_battery);
                out = json!({
                    "percent": percent, "charging": dict_bool(description, "Is Charging").unwrap_or(false),
                    "on_battery": on_battery, "minutes_left": minutes,
                });
                break;
            }
            CFRelease(list as Raw);
        }
        CFRelease(blob);
        out
    }
}

fn thermal() -> Option<&'static str> {
    objc::rc::autoreleasepool(|| unsafe {
        let class = Class::get("NSProcessInfo")?;
        let info: *mut Object = msg_send![class, processInfo];
        let state: isize = msg_send![info, thermalState];
        Some(match state { 0 => "nominal", 1 => "fair", 2 => "serious", _ => "critical" })
    })
}

fn memory_pressure() -> Option<&'static str> {
    let name = std::ffi::CString::new("kern.memorystatus_vm_pressure_level").ok()?;
    let mut level: i32 = 0;
    let mut size = std::mem::size_of::<i32>();
    let error = unsafe { sysctlbyname(name.as_ptr(), &mut level as *mut i32 as *mut c_void, &mut size, std::ptr::null_mut(), 0) };
    if error != 0 {
        return None;
    }
    Some(match level { 1 => "normal", 2 => "warn", 4 => "critical", _ => "normal" })
}

pub fn machine_status() -> Value {
    json!({ "battery": battery(), "thermal": thermal(), "memory": memory_pressure() })
}

// ── Keyboard input sources ──────────────────────────────────────────────────────────────────────────────────────

#[link(name = "Carbon", kind = "framework")]
extern "C" {
    fn TISCopyCurrentKeyboardInputSource() -> Raw;
    fn TISCreateInputSourceList(properties: CFDictionaryRef, include_all_installed: u8) -> CFArrayRef;
    fn TISGetInputSourceProperty(source: *mut c_void, key: *const c_void) -> Raw;
    fn pthread_main_np() -> i32;
    fn TISSelectInputSource(source: Raw) -> i32;
    static kTISPropertyInputSourceID: CFStringRef;
    static kTISPropertyLocalizedName: CFStringRef;
    static kTISPropertyInputSourceCategory: CFStringRef;
    static kTISCategoryKeyboardInputSource: CFStringRef;
    static kTISPropertyInputSourceIsSelectCapable: CFStringRef;
}

unsafe fn tis_string(source: Raw, key: CFStringRef) -> Option<String> {
    let value = TISGetInputSourceProperty(source as *mut c_void, key as *const c_void);
    if value.is_null() || CFGetTypeID(value) != CFStringGetTypeID() {
        return None;
    }
    let text: CFString = TCFType::wrap_under_get_rule(value as CFStringRef);
    Some(text.to_string())
}

unsafe fn keyboard_sources() -> (CFArrayRef, Vec<(Raw, String, String)>) {
    let pairs: [(CFType, CFType); 2] = [
        (CFString::wrap_under_get_rule(kTISPropertyInputSourceCategory).as_CFType(), CFString::wrap_under_get_rule(kTISCategoryKeyboardInputSource).as_CFType()),
        (CFString::wrap_under_get_rule(kTISPropertyInputSourceIsSelectCapable).as_CFType(), CFBoolean::true_value().as_CFType()),
    ];
    let filter = CFDictionary::from_CFType_pairs(&pairs);
    let list = TISCreateInputSourceList(filter.as_concrete_TypeRef(), 0);
    let mut out = Vec::new();
    if !list.is_null() {
        for index in 0..CFArrayGetCount(list) {
            let source = CFArrayGetValueAtIndex(list, index);
            if let Some(id) = tis_string(source, kTISPropertyInputSourceID) {
                let name = tis_string(source, kTISPropertyLocalizedName).unwrap_or_else(|| id.clone());
                out.push((source, id, name));
            }
        }
    }
    (list, out)
}

/// `{current: {id, name}, sources: [{id, name}]}`: the keyboard layouts and input methods the person has enabled.
pub fn input_sources() -> Value {
    if unsafe { pthread_main_np() } == 0 {
        return json!({ "error": "Text Input Sources answer only on the main thread." });
    }
    unsafe {
        let current = TISCopyCurrentKeyboardInputSource();
        let current_json = if current.is_null() { Value::Null } else {
            let value = json!({ "id": tis_string(current, kTISPropertyInputSourceID), "name": tis_string(current, kTISPropertyLocalizedName) });
            CFRelease(current);
            value
        };
        let (list, sources) = keyboard_sources();
        let listed: Vec<Value> = sources.iter().map(|(_, id, name)| json!({ "id": id, "name": name })).collect();
        if !list.is_null() {
            CFRelease(list as Raw);
        }
        json!({ "current": current_json, "sources": listed })
    }
}

/// Choose an enabled input source by its id or its name.
pub fn select_input_source(wanted: String) -> Value {
    if unsafe { pthread_main_np() } == 0 {
        return json!({ "ok": false, "error": "Text Input Sources answer only on the main thread." });
    }
    unsafe {
        let (list, sources) = keyboard_sources();
        let lower = wanted.to_lowercase();
        let found = sources.iter().find(|(_, id, _)| *id == wanted).or_else(|| sources.iter().find(|(_, _, name)| name.to_lowercase() == lower));
        let result = match found {
            Some((source, id, name)) => {
                let status = TISSelectInputSource(*source);
                if status == 0 { json!({ "ok": true, "id": id, "name": name }) } else { json!({ "ok": false, "error": format!("TISSelectInputSource returned {status}") }) }
            }
            None => json!({ "ok": false, "error": "not_enabled", "sources": sources.iter().map(|(_, id, name)| json!({ "id": id, "name": name })).collect::<Vec<_>>() }),
        };
        if !list.is_null() {
            CFRelease(list as Raw);
        }
        result
    }
}

// ── Sound devices ───────────────────────────────────────────────────────────────────────────────────────────────

#[repr(C)]
struct Address {
    selector: u32,
    scope: u32,
    element: u32,
}

#[link(name = "CoreAudio", kind = "framework")]
extern "C" {
    fn AudioObjectGetPropertyDataSize(id: u32, address: *const Address, qualifier_size: u32, qualifier: *const c_void, size: *mut u32) -> i32;
    fn AudioObjectGetPropertyData(id: u32, address: *const Address, qualifier_size: u32, qualifier: *const c_void, size: *mut u32, data: *mut c_void) -> i32;
    fn AudioObjectSetPropertyData(id: u32, address: *const Address, qualifier_size: u32, qualifier: *const c_void, size: u32, data: *const c_void) -> i32;
    fn AudioObjectHasProperty(id: u32, address: *const Address) -> u8;
}

const fn fourcc(code: &[u8; 4]) -> u32 {
    ((code[0] as u32) << 24) | ((code[1] as u32) << 16) | ((code[2] as u32) << 8) | (code[3] as u32)
}

const SYSTEM_OBJECT: u32 = 1;
const GLOBAL: u32 = fourcc(b"glob");
const INPUT: u32 = fourcc(b"inpt");
const OUTPUT: u32 = fourcc(b"outp");

fn address(selector: &[u8; 4], scope: u32, element: u32) -> Address {
    Address { selector: fourcc(selector), scope, element }
}

fn audio_u32(id: u32, address: &Address) -> Option<u32> {
    let mut value: u32 = 0;
    let mut size = std::mem::size_of::<u32>() as u32;
    let status = unsafe { AudioObjectGetPropertyData(id, address, 0, std::ptr::null(), &mut size, &mut value as *mut u32 as *mut c_void) };
    (status == 0).then_some(value)
}

fn audio_string(id: u32, address: &Address) -> Option<String> {
    let mut value: CFStringRef = std::ptr::null();
    let mut size = std::mem::size_of::<CFStringRef>() as u32;
    let status = unsafe { AudioObjectGetPropertyData(id, address, 0, std::ptr::null(), &mut size, &mut value as *mut CFStringRef as *mut c_void) };
    if status != 0 || value.is_null() {
        return None;
    }
    let text: CFString = unsafe { TCFType::wrap_under_create_rule(value) };
    Some(text.to_string())
}

fn device_ids() -> Vec<u32> {
    let address = address(b"dev#", GLOBAL, 0);
    let mut size: u32 = 0;
    if unsafe { AudioObjectGetPropertyDataSize(SYSTEM_OBJECT, &address, 0, std::ptr::null(), &mut size) } != 0 {
        return Vec::new();
    }
    let mut ids = vec![0u32; size as usize / std::mem::size_of::<u32>()];
    let status = unsafe { AudioObjectGetPropertyData(SYSTEM_OBJECT, &address, 0, std::ptr::null(), &mut size, ids.as_mut_ptr() as *mut c_void) };
    if status != 0 {
        return Vec::new();
    }
    ids.truncate(size as usize / std::mem::size_of::<u32>());
    ids
}

fn has_streams(id: u32, scope: u32) -> bool {
    let address = address(b"stm#", scope, 0);
    let mut size: u32 = 0;
    unsafe { AudioObjectGetPropertyDataSize(id, &address, 0, std::ptr::null(), &mut size) == 0 && size > 0 }
}

fn device_by_uid(uid: &str) -> Option<u32> {
    device_ids().into_iter().find(|id| audio_string(*id, &address(b"uid ", GLOBAL, 0)).as_deref() == Some(uid))
}

/// The input device's volume (0 to 1) on its main element, else the mean of its first two channels.
fn input_volume(id: u32) -> Option<f64> {
    let mut values = Vec::new();
    for element in [0u32, 1, 2] {
        let address = address(b"volm", INPUT, element);
        if unsafe { AudioObjectHasProperty(id, &address) } == 0 {
            continue;
        }
        let mut value: f32 = 0.0;
        let mut size = std::mem::size_of::<f32>() as u32;
        if unsafe { AudioObjectGetPropertyData(id, &address, 0, std::ptr::null(), &mut size, &mut value as *mut f32 as *mut c_void) } == 0 {
            if element == 0 {
                return Some(value as f64);
            }
            values.push(value as f64);
        }
    }
    (!values.is_empty()).then(|| values.iter().sum::<f64>() / values.len() as f64)
}

/// `{output: [{id, name}], input: [...], default_output, default_input, input_volume (0 to 100), input_mute}`.
pub fn audio_devices() -> Value {
    let mut outputs = Vec::new();
    let mut inputs = Vec::new();
    for id in device_ids() {
        let uid = audio_string(id, &address(b"uid ", GLOBAL, 0));
        let name = audio_string(id, &address(b"lnam", GLOBAL, 0));
        let (Some(uid), Some(name)) = (uid, name) else { continue };
        if has_streams(id, OUTPUT) {
            outputs.push(json!({ "id": uid, "name": name }));
        }
        if has_streams(id, INPUT) {
            inputs.push(json!({ "id": uid, "name": name }));
        }
    }
    let default_output = audio_u32(SYSTEM_OBJECT, &address(b"dOut", GLOBAL, 0));
    let default_input = audio_u32(SYSTEM_OBJECT, &address(b"dIn ", GLOBAL, 0));
    let uid_of = |id: Option<u32>| id.and_then(|id| audio_string(id, &address(b"uid ", GLOBAL, 0)));
    let volume = default_input.and_then(input_volume).map(|v| (v * 100.0).round());
    let mute = default_input.and_then(|id| audio_u32(id, &address(b"mute", INPUT, 0))).map(|m| m != 0);
    json!({
        "output": outputs, "input": inputs,
        "default_output": uid_of(default_output), "default_input": uid_of(default_input),
        "input_volume": volume, "input_mute": mute,
    })
}

/// Make the device with this UID the default output (`kind` "output") or input ("input").
pub fn set_default_audio_device(kind: String, uid: String) -> Value {
    let Some(id) = device_by_uid(&uid) else { return json!({ "ok": false, "error": "no device with that id" }) };
    let selector = if kind == "input" { b"dIn " } else { b"dOut" };
    let target = address(selector, GLOBAL, 0);
    let status = unsafe { AudioObjectSetPropertyData(SYSTEM_OBJECT, &target, 0, std::ptr::null(), std::mem::size_of::<u32>() as u32, &id as *const u32 as *const c_void) };
    if status != 0 {
        return json!({ "ok": false, "error": format!("Core Audio refused it ({status})") });
    }
    if kind != "input" {
        // Alerts follow the output, as when the person picks it in System Settings with the default sound-effects choice.
        let alerts = address(b"sOut", GLOBAL, 0);
        unsafe { AudioObjectSetPropertyData(SYSTEM_OBJECT, &alerts, 0, std::ptr::null(), std::mem::size_of::<u32>() as u32, &id as *const u32 as *const c_void) };
    }
    json!({ "ok": true })
}

/// The default input's volume (0 to 100) and mute.
pub fn set_input_level(volume: Option<f64>, mute: Option<bool>) -> Value {
    let Some(id) = audio_u32(SYSTEM_OBJECT, &address(b"dIn ", GLOBAL, 0)) else { return json!({ "ok": false, "error": "no input device" }) };
    if let Some(volume) = volume {
        let level = (volume.clamp(0.0, 100.0) / 100.0) as f32;
        let mut set = false;
        for element in [0u32, 1, 2] {
            let target = address(b"volm", INPUT, element);
            if unsafe { AudioObjectHasProperty(id, &target) } == 0 {
                continue;
            }
            let status = unsafe { AudioObjectSetPropertyData(id, &target, 0, std::ptr::null(), std::mem::size_of::<f32>() as u32, &level as *const f32 as *const c_void) };
            set |= status == 0;
            if element == 0 && status == 0 {
                break;
            }
        }
        if !set {
            return json!({ "ok": false, "error": "The input device has no volume control." });
        }
    }
    if let Some(mute) = mute {
        let target = address(b"mute", INPUT, 0);
        let value: u32 = mute as u32;
        let status = unsafe { AudioObjectSetPropertyData(id, &target, 0, std::ptr::null(), std::mem::size_of::<u32>() as u32, &value as *const u32 as *const c_void) };
        if status != 0 {
            return json!({ "ok": false, "error": "The input device has no mute control." });
        }
    }
    json!({ "ok": true })
}

// ── Default apps (NSWorkspace, macOS 12+) ───────────────────────────────────────────────────────────────────────────

#[link(name = "UniformTypeIdentifiers", kind = "framework")]
extern "C" {}

extern "C" {
    /// The class of a block with no captures (libclosure, in libSystem).
    static _NSConcreteGlobalBlock: u8;
}

/// A block that captures nothing, laid out by the Blocks ABI: NSWorkspace's setters take one as their completion
/// handler, and the `objc` crate makes none. Global, so it is never copied or freed.
#[repr(C)]
struct BlockDescriptor {
    reserved: usize,
    size: usize,
    signature: *const std::os::raw::c_char,
}

#[repr(C)]
struct CompletionBlock {
    isa: *const c_void,
    flags: i32,
    reserved: i32,
    invoke: unsafe extern "C" fn(*const CompletionBlock, *mut Object),
    descriptor: *const BlockDescriptor,
}

unsafe impl Send for CompletionBlock {}
unsafe impl Sync for CompletionBlock {}

static SET_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());
static SET_RESULT: std::sync::Mutex<Option<Result<(), String>>> = std::sync::Mutex::new(None);

unsafe extern "C" fn set_done(_block: *const CompletionBlock, error: *mut Object) {
    let outcome = if error.is_null() {
        Ok(())
    } else {
        let text: *mut Object = msg_send![error, localizedDescription];
        Err(nsstring(text).unwrap_or_else(|| "The system refused.".into()))
    };
    if let Ok(mut slot) = SET_RESULT.lock() {
        *slot = Some(outcome);
    }
}

fn completion_block() -> *const CompletionBlock {
    static BLOCK: std::sync::OnceLock<usize> = std::sync::OnceLock::new();
    *BLOCK.get_or_init(|| {
        let descriptor = Box::leak(Box::new(BlockDescriptor {
            reserved: 0,
            size: std::mem::size_of::<CompletionBlock>(),
            signature: c"v16@?0@8".as_ptr(),
        }));
        let block = Box::leak(Box::new(CompletionBlock {
            isa: unsafe { &_NSConcreteGlobalBlock as *const u8 as *const c_void },
            flags: (1 << 28) | (1 << 30), // BLOCK_IS_GLOBAL | BLOCK_HAS_SIGNATURE
            reserved: 0,
            invoke: set_done,
            descriptor,
        }));
        block as *const CompletionBlock as usize
    }) as *const CompletionBlock
}

/// What a type names: a UTType (`ext` a file extension, `uti` an identifier, `mime` a MIME type) or, for `scheme`, a
/// URL that probes the scheme's handler.
enum Opened {
    Type(*mut Object),
    Url(*mut Object, String),
}

unsafe fn opened(kind: &str, value: &str) -> Option<Opened> {
    let text = CFString::new(value);
    let text = text.as_concrete_TypeRef() as *mut Object;
    if kind == "scheme" {
        let class = Class::get("NSURL")?;
        let probe = if value == "http" || value == "https" { format!("{value}://example.com") } else { format!("{value}:x") };
        let probe = CFString::new(&probe);
        let url: *mut Object = msg_send![class, URLWithString: probe.as_concrete_TypeRef() as *mut Object];
        return (!url.is_null()).then(|| Opened::Url(url, value.to_string()));
    }
    let class = Class::get("UTType")?;
    let found: *mut Object = match kind {
        "uti" => msg_send![class, typeWithIdentifier: text],
        "mime" => msg_send![class, typeWithMIMEType: text],
        _ => msg_send![class, typeWithFilenameExtension: text],
    };
    (!found.is_null()).then_some(Opened::Type(found))
}

unsafe fn app_json(url: *mut Object) -> Value {
    if url.is_null() {
        return Value::Null;
    }
    let Some(bundle_class) = Class::get("NSBundle") else { return Value::Null };
    let bundle: *mut Object = msg_send![bundle_class, bundleWithURL: url];
    let id: *mut Object = if bundle.is_null() { std::ptr::null_mut() } else { msg_send![bundle, bundleIdentifier] };
    let path: *mut Object = msg_send![url, path];
    let name = Class::get("NSFileManager").and_then(|class| {
        let manager: *mut Object = msg_send![class, defaultManager];
        let shown: *mut Object = msg_send![manager, displayNameAtPath: path];
        nsstring(shown)
    });
    let name = name.map(|name| name.trim_end_matches(".app").to_string());
    json!({ "id": nsstring(id), "name": name, "path": nsstring(path) })
}

/// The app that opens a type or a URL scheme, and the apps that can: `{type, app: {id, name, path}|null, candidates}`.
pub fn default_app(kind: String, value: String) -> Value {
    objc::rc::autoreleasepool(|| unsafe {
        let Some(class) = Class::get("NSWorkspace") else { return json!({ "error": "NSWorkspace is not here." }) };
        let workspace: *mut Object = msg_send![class, sharedWorkspace];
        let Some(what) = opened(&kind, &value) else { return json!({ "error": "unknown_type" }) };
        let (identifier, current, all): (Option<String>, *mut Object, *mut Object) = match &what {
            Opened::Type(found) => {
                let id: *mut Object = msg_send![*found, identifier];
                (nsstring(id), msg_send![workspace, URLForApplicationToOpenContentType: *found], msg_send![workspace, URLsForApplicationsToOpenContentType: *found])
            }
            Opened::Url(url, scheme) => (Some(scheme.clone()), msg_send![workspace, URLForApplicationToOpenURL: *url], msg_send![workspace, URLsForApplicationsToOpenURL: *url]),
        };
        let count: usize = if all.is_null() { 0 } else { msg_send![all, count] };
        let mut candidates: Vec<Value> = Vec::new();
        let mut seen = std::collections::HashSet::new();
        for index in 0..count.min(60) {
            let url: *mut Object = msg_send![all, objectAtIndex: index];
            let app = app_json(url);
            let key = app.get("id").and_then(Value::as_str).map(str::to_string).unwrap_or_default();
            if key.is_empty() || !seen.insert(key) {
                continue;
            }
            candidates.push(json!({ "id": app["id"], "name": app["name"] }));
            if candidates.len() >= 30 {
                break;
            }
        }
        json!({ "type": identifier, "app": app_json(current), "candidates": candidates })
    })
}

/// Make an app the default for a type or a scheme. The system asks the person before it changes the web browser
/// (http, https), so this waits up to `wait_ms` for the answer: `{ok, error?}`.
pub fn set_default_app(kind: String, value: String, bundle_id: String, wait_ms: u32) -> Value {
    let _serial = SET_LOCK.lock();
    if let Ok(mut slot) = SET_RESULT.lock() {
        *slot = None;
    }
    let started = objc::rc::autoreleasepool(|| unsafe {
        let Some(class) = Class::get("NSWorkspace") else { return Err("NSWorkspace is not here.".to_string()) };
        let workspace: *mut Object = msg_send![class, sharedWorkspace];
        let id = CFString::new(&bundle_id);
        let app: *mut Object = msg_send![workspace, URLForApplicationWithBundleIdentifier: id.as_concrete_TypeRef() as *mut Object];
        if app.is_null() {
            return Err("app_not_found".to_string());
        }
        let Some(what) = opened(&kind, &value) else { return Err("unknown_type".to_string()) };
        let block = completion_block() as *mut Object;
        match what {
            Opened::Type(found) => {
                let _: () = msg_send![workspace, setDefaultApplicationAtURL: app toOpenContentType: found completionHandler: block];
            }
            Opened::Url(_, scheme) => {
                let scheme = CFString::new(&scheme);
                let _: () = msg_send![workspace, setDefaultApplicationAtURL: app toOpenURLsWithScheme: scheme.as_concrete_TypeRef() as *mut Object completionHandler: block];
            }
        }
        Ok(())
    });
    if let Err(error) = started {
        return json!({ "ok": false, "error": error });
    }
    let deadline = Instant::now() + Duration::from_millis(wait_ms.max(1_000) as u64);
    while Instant::now() < deadline {
        if let Some(outcome) = SET_RESULT.lock().ok().and_then(|mut slot| slot.take()) {
            return match outcome {
                Ok(()) => json!({ "ok": true }),
                Err(error) => json!({ "ok": false, "error": error }),
            };
        }
        std::thread::sleep(Duration::from_millis(50));
    }
    json!({ "ok": false, "error": "timeout" })
}
