//! 8.0 (`arrange_windows`, docs/specs/v8/arrange-windows.md W3): a window's frame and state, and each display's work
//! area, on Linux. Written against each tool's documentation and compile-checked; not yet run on Linux.
//!
//! The route follows the backend `linux_desktop::list` used to find the window, so the window id means the same thing:
//! - sway: `swaymsg` on the container (floating, then `move absolute position` and `resize set`; `fullscreen`).
//! - Hyprland: `hyprctl dispatch` on the window's address (`setfloating`, `movewindowpixel`, `resizewindowpixel`;
//!   `fullscreen` 0 and 1, which act on the focused window, so the window is focused first).
//! - GNOME where Shell.Eval answers (unsafe mode, or an extension): the `MetaWindow` itself (`move_resize_frame`,
//!   `minimize`, `maximize`, `make_fullscreen`).
//! - X11, and XWayland windows on any other Wayland session: `wmctrl` and `xdotool`, read back through Xlib.
//! - A Wayland session with no X display and none of the above: refused as `unsupported`.
//!
//! A frame here is the window's visible frame in the desktop's coordinates: the decorations a window manager draws are
//! counted in (`_NET_FRAME_EXTENTS`) and the shadow a client draws around itself is not (`_GTK_FRAME_EXTENTS`).

use serde_json::{json, Value};

use crate::arrange::WindowFrameRequest;
use crate::linux_desktop::{self, LinuxWindow};
use crate::linux_tools;
use std::time::{Duration, Instant};

/// How long a window manager gets to carry out a change before the frame and state are read back for good.
const SETTLE: Duration = Duration::from_millis(800);
const POLL: Duration = Duration::from_millis(40);
/// A requested frame lands when the frame read back is within this many pixels of it.
const TOLERANCE: i64 = 1;

// ── Pure pieces (unit-tested below) ─────────────────────────────────────────────────────────────────────────────────

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct Rect {
    pub x: i64,
    pub y: i64,
    pub width: i64,
    pub height: i64,
}

impl Rect {
    pub fn to_json(self) -> Value {
        json!({ "x": self.x, "y": self.y, "width": self.width, "height": self.height })
    }

    fn close_to(self, other: Rect) -> bool {
        (self.x - other.x).abs() <= TOLERANCE
            && (self.y - other.y).abs() <= TOLERANCE
            && (self.width - other.width).abs() <= TOLERANCE
            && (self.height - other.height).abs() <= TOLERANCE
    }
}

/// The part two rectangles share, or None when they do not overlap.
pub fn intersect(a: Rect, b: Rect) -> Option<Rect> {
    let left = a.x.max(b.x);
    let top = a.y.max(b.y);
    let right = (a.x + a.width).min(b.x + b.width);
    let bottom = (a.y + a.height).min(b.y + b.height);
    (right > left && bottom > top).then_some(Rect { x: left, y: top, width: right - left, height: bottom - top })
}

/// `_NET_WORKAREA` holds x, y, width, height for each desktop: the current desktop's, else the first.
pub fn workarea_for_desktop(values: &[i64], desktop: Option<usize>) -> Option<Rect> {
    let pick = |index: usize| {
        let four = values.get(index * 4..index * 4 + 4)?;
        (four[2] > 0 && four[3] > 0).then_some(Rect { x: four[0], y: four[1], width: four[2], height: four[3] })
    };
    desktop.and_then(pick).or_else(|| pick(0))
}

/// The work area of a display: the window manager's work area where it covers the display, else the whole display.
pub fn work_area(bounds: Rect, workarea: Option<Rect>) -> Rect {
    workarea.and_then(|area| intersect(area, bounds)).unwrap_or(bounds)
}

/// How far the visible frame reaches beyond the X client window on each side: the window manager's decorations
/// (`_NET_FRAME_EXTENTS`) less the shadow a client-side decorated window draws inside itself (`_GTK_FRAME_EXTENTS`).
/// Both properties are left, right, top, bottom.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct Extents {
    pub left: i64,
    pub right: i64,
    pub top: i64,
    pub bottom: i64,
}

impl Extents {
    pub fn from_properties(frame: Option<&[i64]>, client_shadow: Option<&[i64]>) -> Extents {
        let side = |values: Option<&[i64]>, index: usize| values.and_then(|v| v.get(index)).copied().unwrap_or(0);
        Extents {
            left: side(frame, 0) - side(client_shadow, 0),
            right: side(frame, 1) - side(client_shadow, 1),
            top: side(frame, 2) - side(client_shadow, 2),
            bottom: side(frame, 3) - side(client_shadow, 3),
        }
    }
}

/// The visible frame from the client window's rectangle in root coordinates.
pub fn visible_frame(client: Rect, extents: Extents) -> Rect {
    Rect {
        x: client.x - extents.left,
        y: client.y - extents.top,
        width: client.width + extents.left + extents.right,
        height: client.height + extents.top + extents.bottom,
    }
}

/// Which of x, y, width and height the request sets.
pub fn given(request: &WindowFrameRequest) -> [bool; 4] {
    [request.x.is_some(), request.y.is_some(), request.width.is_some(), request.height.is_some()]
}

/// The frame asked for, the fields the request leaves out taken from the current frame.
pub fn target_frame(current: Rect, request: &WindowFrameRequest) -> Rect {
    Rect {
        x: request.x.map(|x| x.round() as i64).unwrap_or(current.x),
        y: request.y.map(|y| y.round() as i64).unwrap_or(current.y),
        width: request.width.map(|w| (w.round() as i64).max(1)).unwrap_or(current.width),
        height: request.height.map(|h| (h.round() as i64).max(1)).unwrap_or(current.height),
    }
}

/// The `wmctrl -e` argument that puts a visible frame at `frame`: gravity 1 (NorthWest, so x and y place the frame's
/// top-left corner whatever gravity the client asked for), the client size (the frame less the extents), and -1 for
/// a field to keep.
pub fn wmctrl_geometry(frame: Rect, set: [bool; 4], extents: Extents) -> String {
    let keep = |on: bool, value: i64| if on { value } else { -1 };
    format!(
        "1,{},{},{},{}",
        keep(set[0], frame.x),
        keep(set[1], frame.y),
        keep(set[2], (frame.width - extents.left - extents.right).max(1)),
        keep(set[3], (frame.height - extents.top - extents.bottom).max(1)),
    )
}

/// The state `_NET_WM_STATE` describes.
pub fn state_from_net_wm_state(names: &[String]) -> &'static str {
    let has = |name: &str| names.iter().any(|n| n == name);
    if has("_NET_WM_STATE_HIDDEN") {
        "minimized"
    } else if has("_NET_WM_STATE_FULLSCREEN") {
        "fullscreen"
    } else if has("_NET_WM_STATE_MAXIMIZED_VERT") && has("_NET_WM_STATE_MAXIMIZED_HORZ") {
        "maximized"
    } else {
        "normal"
    }
}

/// The sway command for a container: `criteria command, command…`, all on the same container.
pub fn sway_command(con_id: u32, commands: &[String]) -> String {
    format!("[con_id={con_id}] {}", commands.join(", "))
}

/// `swaymsg -r` replies one `{success, error?}` per command; the first failure, or Ok.
pub fn parse_sway_reply(reply: &Value) -> Result<(), String> {
    let results = reply.as_array().ok_or_else(|| format!("swaymsg replied {reply}"))?;
    for result in results {
        if !result["success"].as_bool().unwrap_or(false) {
            return Err(result["error"].as_str().unwrap_or("sway refused the command").to_string());
        }
    }
    Ok(())
}

/// A sway container's rectangle and state from `swaymsg -t get_tree -r`.
pub fn sway_node(tree: &Value, con_id: u32) -> Option<(Rect, &'static str)> {
    if tree["id"].as_u64() == Some(u64::from(con_id)) && tree.get("pid").is_some() {
        let rect = &tree["rect"];
        let frame = Rect {
            x: rect["x"].as_i64().unwrap_or(0),
            y: rect["y"].as_i64().unwrap_or(0),
            width: rect["width"].as_i64().unwrap_or(0),
            height: rect["height"].as_i64().unwrap_or(0),
        };
        let state = if tree["fullscreen_mode"].as_i64().unwrap_or(0) > 0 { "fullscreen" } else { "normal" };
        return Some((frame, state));
    }
    ["nodes", "floating_nodes"]
        .iter()
        .filter_map(|key| tree.get(*key).and_then(Value::as_array))
        .flatten()
        .find_map(|child| sway_node(child, con_id))
}

/// Hyprland's fullscreen modes: what a client is in, and what `dispatch fullscreen <mode>` toggles.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum HyprFullscreen {
    None,
    /// `fullscreen 1`: the work area, bars and gaps kept.
    Maximized,
    /// `fullscreen 0`: the whole output.
    Fullscreen,
}

impl HyprFullscreen {
    fn mode(self) -> Option<&'static str> {
        match self {
            HyprFullscreen::None => None,
            HyprFullscreen::Maximized => Some("1"),
            HyprFullscreen::Fullscreen => Some("0"),
        }
    }

    fn state(self) -> &'static str {
        match self {
            HyprFullscreen::None => "normal",
            HyprFullscreen::Maximized => "maximized",
            HyprFullscreen::Fullscreen => "fullscreen",
        }
    }
}

/// One Hyprland client from `hyprctl clients -j`: its rectangle, whether it floats, and its fullscreen mode. Hyprland
/// 0.42 and later give `fullscreen` as a number (0 none, 1 maximised, 2 full screen, 3 both); before, a boolean with
/// `fullscreenMode` (0 full screen, 1 maximised).
pub fn hyprland_client(clients: &Value, address: &str) -> Option<(Rect, bool, HyprFullscreen)> {
    let client = clients.as_array()?.iter().find(|client| client["address"].as_str() == Some(address))?;
    let pair = |key: &str, index: usize| client[key].get(index).and_then(Value::as_i64).unwrap_or(0);
    let frame = Rect { x: pair("at", 0), y: pair("at", 1), width: pair("size", 0), height: pair("size", 1) };
    let fullscreen = match &client["fullscreen"] {
        Value::Bool(false) => HyprFullscreen::None,
        Value::Bool(true) if client["fullscreenMode"].as_i64() == Some(1) => HyprFullscreen::Maximized,
        Value::Bool(true) => HyprFullscreen::Fullscreen,
        Value::Number(mode) => match mode.as_i64().unwrap_or(0) {
            0 => HyprFullscreen::None,
            1 => HyprFullscreen::Maximized,
            _ => HyprFullscreen::Fullscreen,
        },
        _ => HyprFullscreen::None,
    };
    Some((frame, client["floating"].as_bool().unwrap_or(false), fullscreen))
}

/// The `fullscreen <mode>` dispatches from one mode to another: out of the current one (a toggle with its own mode),
/// then into the one wanted. Works whether `fullscreen` toggles (before 0.42) or toggles by default (after).
pub fn hyprland_fullscreen_steps(current: HyprFullscreen, wanted: HyprFullscreen) -> Vec<&'static str> {
    if current == wanted {
        return Vec::new();
    }
    current.mode().into_iter().chain(wanted.mode()).collect()
}

/// `hyprctl dispatch` prints `ok`, or what went wrong.
pub fn hyprctl_reply(stdout: &str) -> Result<(), String> {
    let said = stdout.trim();
    if said == "ok" {
        Ok(())
    } else {
        Err(if said.is_empty() { "hyprctl gave no answer".to_string() } else { said.to_string() })
    }
}

/// A laptop's own panel: embedded DisplayPort, LVDS or a DSI panel.
pub fn built_in_output(name: &str) -> bool {
    let name = name.to_ascii_lowercase();
    ["edp", "lvds", "dsi"].iter().any(|prefix| name.starts_with(prefix))
}

/// GNOME Shell's `Eval` sends back `JSON.stringify` of the value; a script that stringified it itself comes back as a
/// JSON string holding the JSON.
pub fn decode_eval(text: &str) -> Option<Value> {
    let value: Value = serde_json::from_str(text).ok()?;
    match value {
        Value::String(inner) => serde_json::from_str(&inner).ok(),
        other => Some(other),
    }
}

fn js_number(value: Option<f64>) -> String {
    value.map(|v| format!("{}", v.round() as i64)).unwrap_or_else(|| "null".to_string())
}

/// The GNOME Shell script that finds the `MetaWindow` with this id (its low 32 bits, as `list_windows` gives it).
fn gnome_find(window_id: u32) -> String {
    format!("global.get_window_actors().map(a=>a.meta_window).find(w=>w.get_id()%4294967296==={window_id})")
}

/// Helpers every GNOME script needs. `maximize` and `unmaximize` took the directions before GNOME 49 and take none
/// after; `get_maximized` became `is_maximized`.
const GNOME_HELPERS: &str = "const max=()=>{try{w.maximize(3)}catch(e){w.maximize()}};\
const unmax=()=>{try{w.unmaximize(3)}catch(e){w.unmaximize()}};\
const ismax=()=>typeof w.is_maximized==='function'?w.is_maximized():w.get_maximized()===3;\
const anymax=()=>typeof w.get_maximized==='function'?w.get_maximized()!==0:w.is_maximized();\
const read=()=>{let r=w.get_frame_rect();return{found:true,x:r.x,y:r.y,width:r.width,height:r.height,\
state:w.minimized?'minimized':w.is_fullscreen()?'fullscreen':ismax()?'maximized':'normal'}};";

/// The GNOME Shell script that applies a request and reads the window back.
pub fn gnome_set_script(window_id: u32, state: Option<&str>, request: &WindowFrameRequest) -> String {
    let frame = given(request).iter().any(|set| *set);
    let place = format!(
        "{{let r=w.get_frame_rect();let x={x},y={y},wd={wd},ht={ht};\
w.move_resize_frame(true,x===null?r.x:x,y===null?r.y:y,wd===null?r.width:wd,ht===null?r.height:ht)}}",
        x = js_number(request.x),
        y = js_number(request.y),
        wd = js_number(request.width),
        ht = js_number(request.height),
    );
    let leave = "if(w.minimized)w.unminimize();if(w.is_fullscreen())w.unmake_fullscreen();if(anymax())unmax();";
    let body = match state {
        Some("minimized") => "if(!w.minimized)w.minimize();".to_string(),
        Some("maximized") => format!(
            "if(w.minimized)w.unminimize();if(w.is_fullscreen())w.unmake_fullscreen();{}if(!ismax())max();",
            if frame { format!("if(anymax())unmax();{place}") } else { String::new() }
        ),
        Some("fullscreen") => format!(
            "if(w.minimized)w.unminimize();{}if(!w.is_fullscreen())w.make_fullscreen();",
            if frame { format!("if(w.is_fullscreen())w.unmake_fullscreen();if(anymax())unmax();{place}") } else { String::new() }
        ),
        _ => format!(
            "{}{}",
            if state.is_some() || frame { leave } else { "" },
            if frame { place.as_str() } else { "" }
        ),
    };
    format!(
        "(()=>{{let w={find};if(!w)return{{found:false}};{GNOME_HELPERS}try{{{body}}}catch(e){{return{{found:true,error:String(e)}}}}return read();}})()",
        find = gnome_find(window_id)
    )
}

pub fn gnome_read_script(window_id: u32) -> String {
    format!("(()=>{{let w={find};if(!w)return{{found:false}};{GNOME_HELPERS}return read();}})()", find = gnome_find(window_id))
}

/// GNOME's monitors and work areas, for a session with no X display (where `list_displays` has none to give).
const GNOME_MONITORS: &str = "(()=>{let d=global.display;let p=d.get_primary_monitor();let out=[];\
for(let i=0;i<d.get_n_monitors();i++){let g=d.get_monitor_geometry(i);let a=Main.layoutManager.getWorkAreaForMonitor(i);\
out.push({x:g.x,y:g.y,width:g.width,height:g.height,wx:a.x,wy:a.y,ww:a.width,wh:a.height,main:i===p});}return out;})()";

// ── The reply ────────────────────────────────────────────────────────────────────────────────────────────────────────

fn reply(window_id: u32, ok: bool, frame: Option<Rect>, state: Option<&str>, reason: Option<&str>, detail: Option<String>) -> Value {
    // A minimised window has no frame on screen.
    let frame = if state == Some("minimized") { None } else { frame };
    let mut body = json!({
        "windowId": window_id,
        "ok": ok,
        "frame": frame.map(Rect::to_json).unwrap_or(Value::Null),
        "state": state,
    });
    if let Some(reason) = reason {
        body["reason"] = reason.into();
    }
    if let Some(detail) = detail {
        body["detail"] = detail.into();
    }
    body
}

fn unsupported(window_id: u32, detail: impl Into<String>) -> Value {
    reply(window_id, false, None, None, Some("unsupported"), Some(detail.into()))
}

/// A tool that failed: `unsupported` when it is not installed (the error names the package), else `failed`.
fn tool_failure(window_id: u32, error: &napi::Error, frame: Option<Rect>, state: Option<&str>) -> Value {
    let reason = if error.reason.contains("is not installed") { "unsupported" } else { "failed" };
    reply(window_id, false, frame, state, Some(reason), Some(error.reason.clone()))
}

fn settle<T>(mut read: impl FnMut() -> T, done: impl Fn(&T) -> bool) -> T {
    let deadline = Instant::now() + SETTLE;
    loop {
        let reading = read();
        if done(&reading) || Instant::now() >= deadline {
            return reading;
        }
        std::thread::sleep(POLL);
    }
}

// ── Routes ──────────────────────────────────────────────────────────────────────────────────────────────────────────

const GNOME_WAYLAND: &str = "GNOME on Wayland lets no other program move its windows: Shell.Eval is off (GNOME 41 and \
later, unless the shell runs in unsafe mode or an extension provides it), and only XWayland windows can be moved, \
through wmctrl";
const OTHER_WAYLAND: &str = "Wayland lets no program move another program's windows, and this compositor offers no \
other route (sway, Hyprland and GNOME with Shell.Eval do): only XWayland windows can be moved, and this session has no \
X display";

/// A Wayland session with no route at all: no X display for XWayland windows, and none of sway, Hyprland or a GNOME
/// Shell that answers Eval.
fn no_route() -> Option<&'static str> {
    if !linux_desktop::is_wayland() || std::env::var_os("DISPLAY").is_some() {
        return None;
    }
    match linux_desktop::compositor() {
        "sway" | "hyprland" => None,
        "gnome" if linux_desktop::gnome_eval("'ok'").is_some() => None,
        "gnome" => Some(GNOME_WAYLAND),
        _ => Some(OTHER_WAYLAND),
    }
}

pub fn set_window_frame(window_id: u32, request: &WindowFrameRequest) -> napi::Result<Value> {
    let state = request.state.as_deref().map(str::trim).filter(|state| !state.is_empty());
    if let Some(other) = state.filter(|state| !matches!(*state, "normal" | "minimized" | "maximized" | "fullscreen")) {
        return Err(napi::Error::from_reason(format!(
            "Unknown window state \"{other}\": normal, minimized, maximized or fullscreen"
        )));
    }
    if let Some(detail) = no_route() {
        return Ok(unsupported(window_id, detail));
    }
    // The route is the backend that listed the window, so its id means what it meant in `list_windows`: a sway
    // container, a Hyprland address's low 32 bits, a MetaWindow id's low 32 bits, or an X window.
    let (windows, backend) = match linux_desktop::list(&None) {
        Ok(listed) => listed,
        Err(error) => return Ok(tool_failure(window_id, &error, None, None)),
    };
    let Some(window) = windows.into_iter().find(|window| window.id == window_id) else {
        let detail = match (backend, linux_desktop::compositor()) {
            ("wmctrl-xwayland", "gnome") => Some(format!("{GNOME_WAYLAND}; only XWayland windows are listed")),
            ("wmctrl-xwayland", _) => Some(
                "On this Wayland session only XWayland windows can be listed and moved: Wayland lets no program move \
                 another program's windows"
                    .to_string(),
            ),
            _ => None,
        };
        return Ok(reply(window_id, false, None, None, Some("window_not_found"), detail));
    };
    Ok(match backend {
        "swaymsg" => sway::set(&window, state, request),
        "hyprctl" => hyprland::set(&window, state, request),
        "gnome-shell-eval" => gnome::set(window_id, state, request),
        // "wmctrl", "wmctrl-xwayland"
        _ => xorg::set(&window, state, request),
    })
}

mod sway {
    use super::*;

    fn tree() -> Option<Value> {
        let output = linux_tools::run("swaymsg", &["-t", "get_tree", "-r"]).ok()?;
        serde_json::from_slice(&output.stdout).ok()
    }

    fn read(con_id: u32) -> Option<(Rect, &'static str)> {
        tree().and_then(|tree| sway_node(&tree, con_id))
    }

    fn command(con_id: u32, commands: &[String]) -> Result<(), napi::Error> {
        if commands.is_empty() {
            return Ok(());
        }
        let output = linux_tools::output("swaymsg", &["-r", &sway_command(con_id, commands)])?;
        match serde_json::from_slice::<Value>(&output.stdout) {
            Ok(reply) => parse_sway_reply(&reply).map_err(|said| napi::Error::from_reason(format!("sway refused it: {said}"))),
            Err(_) => Err(napi::Error::from_reason(format!(
                "swaymsg failed ({}): {}",
                output.status,
                String::from_utf8_lossy(&output.stderr).trim()
            ))),
        }
    }

    pub fn set(window: &LinuxWindow, state: Option<&str>, request: &WindowFrameRequest) -> Value {
        let id = window.id;
        match state {
            Some("minimized") => {
                return unsupported(id, "sway is a tiling compositor: a window cannot be minimised (the scratchpad is the nearest thing)")
            }
            Some("maximized") => {
                return unsupported(id, "sway has no maximise: use fullscreen, or a frame the size of the output")
            }
            _ => {}
        }
        let (current, current_state) =
            read(id).unwrap_or((Rect { x: window.x, y: window.y, width: window.width, height: window.height }, "normal"));
        let frame = given(request).iter().any(|set| *set);
        let target = target_frame(current, request);
        let mut commands: Vec<String> = Vec::new();
        if current_state == "fullscreen" && (state == Some("normal") || frame) {
            commands.push("fullscreen disable".into());
        }
        if frame {
            // Only a floating container has a frame of its own; `absolute` is the whole layout, as the outputs' x and y.
            commands.push("floating enable".into());
            commands.push(format!("move absolute position {} {}", target.x, target.y));
            commands.push(format!("resize set {} {}", target.width, target.height));
        }
        if state == Some("fullscreen") && (current_state != "fullscreen" || frame) {
            commands.push("fullscreen enable".into());
        }
        let outcome = command(id, &commands);
        // No state: out of full screen when a frame was set, else as it was.
        let wanted = state.unwrap_or(if frame { "normal" } else { current_state });
        let (frame_after, state_after) = settle(
            || read(id),
            |reading| match reading {
                Some((rect, now)) => *now == wanted && (!frame || state == Some("fullscreen") || rect.close_to(target)),
                None => true,
            },
        )
        .map(|(rect, now)| (Some(rect), Some(now)))
        .unwrap_or((None, None));
        if let Err(error) = outcome {
            return reply(id, false, frame_after, state_after, Some("refused"), Some(error.reason));
        }
        if state.is_some() && state_after.is_some() && state_after != Some(wanted) {
            return reply(id, false, frame_after, state_after, Some("refused"), Some(format!("sway left the window {}", state_after.unwrap_or("?"))));
        }
        reply(id, true, frame_after, state_after, None, None)
    }
}

mod hyprland {
    use super::*;

    fn read(address: &str) -> Option<(Rect, bool, HyprFullscreen)> {
        let output = linux_tools::run("hyprctl", &["clients", "-j"]).ok()?;
        let clients: Value = serde_json::from_slice(&output.stdout).ok()?;
        hyprland_client(&clients, address)
    }

    fn dispatch(args: &[&str]) -> Result<(), napi::Error> {
        let mut all = vec!["dispatch"];
        all.extend_from_slice(args);
        let output = linux_tools::run("hyprctl", &all)?;
        hyprctl_reply(&String::from_utf8_lossy(&output.stdout))
            .map_err(|said| napi::Error::from_reason(format!("Hyprland refused `{}`: {said}", args.join(" "))))
    }

    pub fn set(window: &LinuxWindow, state: Option<&str>, request: &WindowFrameRequest) -> Value {
        let id = window.id;
        let Some(address) = window.address.clone() else {
            return reply(id, false, None, None, Some("failed"), Some("Hyprland gave this window no address".into()));
        };
        if state == Some("minimized") {
            return unsupported(id, "Hyprland is a tiling compositor: a window cannot be minimised (a special workspace is the nearest thing)");
        }
        let Some((current, floating, fullscreen)) = read(&address) else {
            return reply(id, false, None, None, Some("window_not_found"), None);
        };
        let frame = given(request).iter().any(|set| *set);
        let target = target_frame(current, request);
        let wanted = match state {
            Some("maximized") => HyprFullscreen::Maximized,
            Some("fullscreen") => HyprFullscreen::Fullscreen,
            Some(_) => HyprFullscreen::None,
            // No state: out of full screen only when a frame is to be set.
            None if frame => HyprFullscreen::None,
            None => fullscreen,
        };
        let window_arg = format!("address:{address}");
        let outcome = (|| -> Result<(), napi::Error> {
            // A frame needs the window out of full screen and floating; full screen goes back on after.
            let (before_frame, after_frame) = if frame && wanted != HyprFullscreen::None {
                (hyprland_fullscreen_steps(fullscreen, HyprFullscreen::None), hyprland_fullscreen_steps(HyprFullscreen::None, wanted))
            } else {
                (hyprland_fullscreen_steps(fullscreen, wanted), Vec::new())
            };
            // `fullscreen` acts on the focused window.
            if !before_frame.is_empty() || !after_frame.is_empty() {
                dispatch(&["focuswindow", &window_arg])?;
            }
            for mode in before_frame {
                dispatch(&["fullscreen", mode])?;
            }
            if frame {
                if !floating {
                    dispatch(&["setfloating", &window_arg])?;
                }
                dispatch(&["movewindowpixel", &format!("exact {} {},{window_arg}", target.x, target.y)])?;
                dispatch(&["resizewindowpixel", &format!("exact {} {},{window_arg}", target.width, target.height)])?;
            }
            for mode in after_frame {
                dispatch(&["fullscreen", mode])?;
            }
            Ok(())
        })();
        let landed = |reading: &Option<(Rect, bool, HyprFullscreen)>| match reading {
            Some((rect, _, now)) => *now == wanted && (!frame || wanted != HyprFullscreen::None || rect.close_to(target)),
            None => true,
        };
        let mut after = settle(|| read(&address), landed);
        // `exact` is taken as layout coordinates; should a Hyprland read it per monitor, the window lands off by the
        // monitor's origin: once more with the difference taken off.
        if let (Ok(()), true, HyprFullscreen::None, Some((got, _, _))) = (&outcome, frame, wanted, after) {
            if (got.x - target.x).abs() > TOLERANCE || (got.y - target.y).abs() > TOLERANCE {
                let (x, y) = (2 * target.x - got.x, 2 * target.y - got.y);
                if dispatch(&["movewindowpixel", &format!("exact {x} {y},{window_arg}")]).is_ok() {
                    after = settle(|| read(&address), landed);
                }
            }
        }
        let (frame_after, state_after) = match after {
            Some((rect, _, now)) => (Some(rect), Some(now.state())),
            None => (None, None),
        };
        if let Err(error) = outcome {
            return reply(id, false, frame_after, state_after, Some("refused"), Some(error.reason));
        }
        if state.is_some() && state_after.is_some() && state_after != Some(wanted.state()) {
            return reply(id, false, frame_after, state_after, Some("refused"), Some(format!("Hyprland left the window {}", state_after.unwrap_or("?"))));
        }
        reply(id, true, frame_after, state_after, None, None)
    }
}

mod gnome {
    use super::*;

    struct Reading {
        found: bool,
        frame: Option<Rect>,
        state: Option<&'static str>,
        error: Option<String>,
    }

    fn reading(value: Option<Value>) -> Option<Reading> {
        let value = value?;
        let state = match value["state"].as_str() {
            Some("minimized") => Some("minimized"),
            Some("maximized") => Some("maximized"),
            Some("fullscreen") => Some("fullscreen"),
            Some("normal") => Some("normal"),
            _ => None,
        };
        let frame = (|| {
            Some(Rect {
                x: value["x"].as_i64()?,
                y: value["y"].as_i64()?,
                width: value["width"].as_i64()?,
                height: value["height"].as_i64()?,
            })
        })();
        Some(Reading {
            found: value["found"].as_bool().unwrap_or(false),
            frame,
            state,
            error: value["error"].as_str().map(str::to_string),
        })
    }

    fn eval(script: &str) -> Option<Reading> {
        reading(linux_desktop::gnome_eval(script).and_then(|text| decode_eval(&text)))
    }

    pub fn set(window_id: u32, state: Option<&str>, request: &WindowFrameRequest) -> Value {
        let Some(applied) = eval(&gnome_set_script(window_id, state, request)) else {
            return reply(window_id, false, None, None, Some("failed"), Some("GNOME Shell did not answer Shell.Eval".into()));
        };
        if !applied.found {
            return reply(window_id, false, None, None, Some("window_not_found"), None);
        }
        if let Some(error) = applied.error {
            return reply(window_id, false, applied.frame, applied.state, Some("refused"), Some(format!("GNOME Shell refused it: {error}")));
        }
        // A Wayland client takes the new size when it answers the configure, so read again until it has.
        let frame = given(request).iter().any(|set| *set);
        let wanted = state.unwrap_or(applied.state.unwrap_or("normal"));
        let target = applied.frame.map(|current| target_frame(current, request));
        let after = settle(
            || eval(&gnome_read_script(window_id)),
            |reading| match reading {
                Some(r) => {
                    r.state == Some(wanted)
                        && (!frame || wanted != "normal" || match (r.frame, target) {
                            (Some(now), Some(target)) => now.close_to(target),
                            _ => true,
                        })
                }
                None => true,
            },
        )
        .unwrap_or(applied);
        if state.is_some() && after.state.is_some() && after.state != Some(wanted) {
            return reply(window_id, false, after.frame, after.state, Some("refused"), Some(format!("GNOME Shell left the window {}", after.state.unwrap_or("?"))));
        }
        reply(window_id, true, after.frame, after.state, None, None)
    }

    pub fn work_areas() -> Option<Value> {
        let monitors = decode_eval(&linux_desktop::gnome_eval(GNOME_MONITORS)?)?;
        let entries: Vec<Value> = monitors
            .as_array()?
            .iter()
            .enumerate()
            .filter_map(|(index, monitor)| {
                let bounds = Rect {
                    x: monitor["x"].as_i64()?,
                    y: monitor["y"].as_i64()?,
                    width: monitor["width"].as_i64()?,
                    height: monitor["height"].as_i64()?,
                };
                let area = (|| {
                    Some(Rect {
                        x: monitor["wx"].as_i64()?,
                        y: monitor["wy"].as_i64()?,
                        width: monitor["ww"].as_i64()?,
                        height: monitor["wh"].as_i64()?,
                    })
                })();
                Some(json!({
                    "displayId": index,
                    "x": bounds.x, "y": bounds.y, "width": bounds.width, "height": bounds.height,
                    "work": work_area(bounds, area).to_json(),
                    "main": monitor["main"].as_bool().unwrap_or(index == 0),
                    "builtIn": null,
                    "name": null,
                }))
            })
            .collect();
        (!entries.is_empty()).then(|| Value::from(entries))
    }
}

/// X11 and XWayland: `wmctrl` and `xdotool` change the window; Xlib reads it back, with the decorations counted.
mod xorg {
    use super::*;
    use std::ffi::{CStr, CString};
    use std::os::raw::{c_int, c_long, c_uchar, c_uint, c_ulong};
    use std::ptr;
    use x11::xlib;

    /// Xlib's default error handler ends the process. A window that closes between being found and being read would
    /// raise BadWindow, so errors are ignored and each call's own status says it failed. Installed once, for the
    /// process (nothing else in this module set one).
    fn quiet_errors() {
        unsafe extern "C" fn ignore(_: *mut xlib::Display, _: *mut xlib::XErrorEvent) -> c_int {
            0
        }
        static ONCE: std::sync::Once = std::sync::Once::new();
        ONCE.call_once(|| unsafe {
            xlib::XSetErrorHandler(Some(ignore));
        });
    }

    pub struct Connection(*mut xlib::Display);

    impl Connection {
        pub fn open() -> Option<Connection> {
            quiet_errors();
            let display = unsafe { xlib::XOpenDisplay(ptr::null()) };
            (!display.is_null()).then_some(Connection(display))
        }

        fn atom(&self, name: &str) -> xlib::Atom {
            let Ok(name) = CString::new(name) else { return 0 };
            unsafe { xlib::XInternAtom(self.0, name.as_ptr(), xlib::True) }
        }

        /// A 32-bit property's values (`CARDINAL` or `ATOM`), or None when the window lacks it.
        fn property(&self, window: xlib::Window, name: &str, kind: xlib::Atom) -> Option<Vec<c_ulong>> {
            let atom = self.atom(name);
            if atom == 0 {
                return None;
            }
            let mut actual_type: xlib::Atom = 0;
            let mut actual_format: c_int = 0;
            let mut count: c_ulong = 0;
            let mut remaining: c_ulong = 0;
            let mut data: *mut c_uchar = ptr::null_mut();
            let status = unsafe {
                xlib::XGetWindowProperty(
                    self.0,
                    window,
                    atom,
                    0,
                    4096 as c_long,
                    xlib::False,
                    kind,
                    &mut actual_type,
                    &mut actual_format,
                    &mut count,
                    &mut remaining,
                    &mut data,
                )
            };
            if status != xlib::Success as c_int || data.is_null() {
                return None;
            }
            // Format 32 comes back as an array of C longs.
            let values = (actual_type == kind && actual_format == 32)
                .then(|| unsafe { std::slice::from_raw_parts(data as *const c_ulong, count as usize).to_vec() });
            unsafe {
                xlib::XFree(data as *mut _);
            }
            values
        }

        fn cardinals(&self, window: xlib::Window, name: &str) -> Option<Vec<i64>> {
            self.property(window, name, xlib::XA_CARDINAL)
                .map(|values| values.into_iter().map(|value| value as u32 as i32 as i64).collect())
        }

        fn atom_names(&self, window: xlib::Window, name: &str) -> Option<Vec<String>> {
            let atoms = self.property(window, name, xlib::XA_ATOM)?;
            Some(
                atoms
                    .into_iter()
                    .filter_map(|atom| unsafe {
                        let text = xlib::XGetAtomName(self.0, atom);
                        if text.is_null() {
                            return None;
                        }
                        let name = CStr::from_ptr(text).to_string_lossy().into_owned();
                        xlib::XFree(text as *mut _);
                        Some(name)
                    })
                    .collect(),
            )
        }

        /// The client window's rectangle in root coordinates.
        fn client_rect(&self, window: xlib::Window) -> Option<Rect> {
            let mut root: xlib::Window = 0;
            let (mut x, mut y): (c_int, c_int) = (0, 0);
            let (mut width, mut height, mut border, mut depth): (c_uint, c_uint, c_uint, c_uint) = (0, 0, 0, 0);
            let mut child: xlib::Window = 0;
            unsafe {
                if xlib::XGetGeometry(self.0, window, &mut root, &mut x, &mut y, &mut width, &mut height, &mut border, &mut depth) == 0 {
                    return None;
                }
                if xlib::XTranslateCoordinates(self.0, window, root, 0, 0, &mut x, &mut y, &mut child) == 0 {
                    return None;
                }
            }
            Some(Rect { x: x as i64, y: y as i64, width: width as i64, height: height as i64 })
        }

        pub fn read(&self, window: xlib::Window) -> Reading {
            let names = self.atom_names(window, "_NET_WM_STATE").unwrap_or_default();
            let extents = Extents::from_properties(
                self.cardinals(window, "_NET_FRAME_EXTENTS").as_deref(),
                self.cardinals(window, "_GTK_FRAME_EXTENTS").as_deref(),
            );
            Reading {
                frame: self.client_rect(window).map(|client| visible_frame(client, extents)),
                state: state_from_net_wm_state(&names),
                maximized: names.iter().any(|name| name.starts_with("_NET_WM_STATE_MAXIMIZED_")),
                fullscreen: names.iter().any(|name| name == "_NET_WM_STATE_FULLSCREEN"),
                extents,
            }
        }

        /// Each X screen's size, and the work area the window manager publishes on its root (`_NET_WORKAREA`).
        pub fn screens(&self) -> Vec<(Rect, Rect, bool)> {
            unsafe {
                let default = xlib::XDefaultScreen(self.0);
                (0..xlib::XScreenCount(self.0))
                    .map(|index| {
                        let bounds = Rect {
                            x: 0,
                            y: 0,
                            width: xlib::XDisplayWidth(self.0, index) as i64,
                            height: xlib::XDisplayHeight(self.0, index) as i64,
                        };
                        let root = xlib::XRootWindow(self.0, index);
                        let desktop = self
                            .cardinals(root, "_NET_CURRENT_DESKTOP")
                            .and_then(|values| values.first().copied())
                            .and_then(|desktop| usize::try_from(desktop).ok());
                        let area = self
                            .cardinals(root, "_NET_WORKAREA")
                            .and_then(|values| workarea_for_desktop(&values, desktop));
                        (bounds, work_area(bounds, area), index == default)
                    })
                    .collect()
            }
        }
    }

    impl Drop for Connection {
        fn drop(&mut self) {
            unsafe {
                xlib::XCloseDisplay(self.0);
            }
        }
    }

    #[derive(Clone, Copy)]
    pub struct Reading {
        frame: Option<Rect>,
        state: &'static str,
        maximized: bool,
        fullscreen: bool,
        extents: Extents,
    }

    fn wmctrl(hex: &str, args: &[&str]) -> Result<(), napi::Error> {
        let mut all = vec!["-i", "-r", hex];
        all.extend_from_slice(args);
        linux_tools::run("wmctrl", &all).map(|_| ())
    }

    /// Out of minimised (activation maps it again), full screen and maximised, so a move is not ignored; the window
    /// read back once the window manager has restored it.
    fn leave_states(connection: &Connection, window: xlib::Window, hex: &str, reading: &Reading) -> Result<Reading, napi::Error> {
        let mut changed = false;
        if reading.state == "minimized" {
            linux_tools::run("wmctrl", &["-i", "-a", hex])?;
            changed = true;
        }
        if reading.fullscreen {
            wmctrl(hex, &["-b", "remove,fullscreen"])?;
            changed = true;
        }
        if reading.maximized {
            wmctrl(hex, &["-b", "remove,maximized_vert,maximized_horz"])?;
            changed = true;
        }
        if !changed {
            return Ok(*reading);
        }
        Ok(settle(|| connection.read(window), |r| r.state == "normal" && !r.maximized && !r.fullscreen))
    }

    /// `wmctrl -e`, then once more with the difference taken off when the window manager placed the frame elsewhere
    /// (a gravity or decorations it counts its own way). A size the app keeps (its minimum, its character cells)
    /// stays kept; the caller sees it in the frame read back. The fields the request leaves out keep the frame the
    /// window has now (restored, when it was maximised), else `fallback` (the window list's).
    fn move_resize(connection: &Connection, window: xlib::Window, hex: &str, fallback: Rect, request: &WindowFrameRequest) -> Result<Reading, napi::Error> {
        let set = given(request);
        let mut reading = connection.read(window);
        let target = target_frame(reading.frame.unwrap_or(fallback), request);
        let mut ask = target;
        for attempt in 0..2 {
            wmctrl(hex, &["-e", &wmctrl_geometry(ask, set, reading.extents)])?;
            reading = settle(|| connection.read(window), |r| r.frame.map(|frame| frame.close_to(target)).unwrap_or(true));
            let Some(got) = reading.frame else { break };
            if got.close_to(target) || attempt == 1 {
                break;
            }
            ask = Rect {
                x: ask.x + (target.x - got.x),
                y: ask.y + (target.y - got.y),
                width: ask.width + (target.width - got.width),
                height: ask.height + (target.height - got.height),
            };
        }
        Ok(reading)
    }

    pub fn set(found: &LinuxWindow, state: Option<&str>, request: &WindowFrameRequest) -> Value {
        let id = found.id;
        let Some(connection) = Connection::open() else {
            return reply(id, false, None, None, Some("failed"), Some("Cannot open the X display".into()));
        };
        let window = id as xlib::Window;
        let hex = format!("0x{id:08x}");
        let before = connection.read(window);
        let listed = Rect { x: found.x, y: found.y, width: found.width, height: found.height };
        let frame = given(request).iter().any(|set| *set);
        let done = |reading: &Reading| reply(id, true, reading.frame, Some(reading.state), None, None);
        let fail = |error: napi::Error| {
            let now = connection.read(window);
            tool_failure(id, &error, now.frame, Some(now.state))
        };
        let refused = |reading: &Reading, detail: String| reply(id, false, reading.frame, Some(reading.state), Some("refused"), Some(detail));

        match state {
            Some("minimized") => {
                if before.state != "minimized" {
                    if let Err(error) = linux_tools::run("xdotool", &["windowminimize", &id.to_string()]) {
                        return fail(error);
                    }
                }
                let after = settle(|| connection.read(window), |r| r.state == "minimized");
                if after.state != "minimized" {
                    return refused(&after, "The window manager kept the window on screen".into());
                }
                done(&after)
            }
            Some(wanted @ ("maximized" | "fullscreen")) => {
                let steps = || -> Result<(), napi::Error> {
                    let mut reading = before;
                    if frame {
                        // The window manager maximises on the monitor the window is on: put it there first.
                        leave_states(&connection, window, &hex, &reading)?;
                        reading = move_resize(&connection, window, &hex, listed, request)?;
                    } else if reading.state == "minimized" {
                        linux_tools::run("wmctrl", &["-i", "-a", &hex])?;
                    }
                    if wanted == "maximized" {
                        if reading.fullscreen {
                            wmctrl(&hex, &["-b", "remove,fullscreen"])?;
                        }
                        wmctrl(&hex, &["-b", "add,maximized_vert,maximized_horz"])
                    } else {
                        wmctrl(&hex, &["-b", "add,fullscreen"])
                    }
                };
                if let Err(error) = steps() {
                    return fail(error);
                }
                let after = settle(|| connection.read(window), |r| r.state == wanted);
                if after.state != wanted {
                    return refused(&after, format!("The window manager left the window {}", after.state));
                }
                done(&after)
            }
            // "normal", or no state with a frame. No state and no frame changes nothing and reads the window back.
            _ => {
                let mut after = before;
                if state.is_some() || frame {
                    match leave_states(&connection, window, &hex, &before) {
                        Ok(reading) => after = reading,
                        Err(error) => return fail(error),
                    }
                }
                if frame {
                    match move_resize(&connection, window, &hex, listed, request) {
                        Ok(reading) => after = reading,
                        Err(error) => return fail(error),
                    }
                }
                if state.is_some() && after.state != "normal" {
                    return refused(&after, format!("The window manager left the window {}", after.state));
                }
                done(&after)
            }
        }
    }
}

/// Each display `list_displays` gives on this session, by the same index, with the part windows may use.
pub fn display_work_areas() -> napi::Result<Value> {
    // An X display (X11, or XWayland on a Wayland session) is what list_displays reads first: its screens.
    if let Some(connection) = xorg::Connection::open() {
        let screens = connection.screens();
        if !screens.is_empty() {
            return Ok(Value::from(
                screens
                    .into_iter()
                    .enumerate()
                    .map(|(index, (bounds, work, main))| {
                        json!({
                            "displayId": index,
                            "x": bounds.x, "y": bounds.y, "width": bounds.width, "height": bounds.height,
                            "work": work.to_json(),
                            "main": main,
                            // An X screen usually spans every monitor, so it is neither built in nor external.
                            "builtIn": null,
                            "name": null,
                        })
                    })
                    .collect::<Vec<_>>(),
            ));
        }
    }
    // No X display: the compositor's outputs (sway, Hyprland), whose usable area is the whole output.
    match linux_desktop::outputs() {
        Ok(outputs) => Ok(Value::from(
            outputs
                .iter()
                .enumerate()
                .map(|(index, output)| {
                    let bounds = Rect { x: output.x, y: output.y, width: output.width, height: output.height };
                    json!({
                        "displayId": index,
                        "x": bounds.x, "y": bounds.y, "width": bounds.width, "height": bounds.height,
                        "work": bounds.to_json(),
                        "main": index == 0,
                        "builtIn": built_in_output(&output.name),
                        "name": output.name,
                    })
                })
                .collect::<Vec<_>>(),
        )),
        // GNOME on Wayland without XWayland: its own monitors, where Shell.Eval answers.
        Err(error) => match linux_desktop::compositor() {
            "gnome" => gnome::work_areas().ok_or(error),
            _ => Err(error),
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rect(x: i64, y: i64, width: i64, height: i64) -> Rect {
        Rect { x, y, width, height }
    }

    #[test]
    fn the_work_area_is_the_current_desktops_inside_the_display() {
        // Two desktops; a top panel of 32 on the first, a dock of 48 at the bottom on the second.
        let values = [0, 32, 1920, 1048, 0, 0, 1920, 1032];
        assert_eq!(workarea_for_desktop(&values, Some(1)), Some(rect(0, 0, 1920, 1032)));
        assert_eq!(workarea_for_desktop(&values, None), Some(rect(0, 32, 1920, 1048)));
        // A desktop the property does not cover falls back to the first.
        assert_eq!(workarea_for_desktop(&values, Some(5)), Some(rect(0, 32, 1920, 1048)));
        assert_eq!(workarea_for_desktop(&[0, 0, 0, 0], None), None);
        assert_eq!(workarea_for_desktop(&[], Some(0)), None);
        let display = rect(0, 0, 1920, 1080);
        assert_eq!(work_area(display, Some(rect(0, 32, 1920, 1048))), rect(0, 32, 1920, 1048));
        assert_eq!(work_area(display, Some(rect(-100, 0, 3000, 1080))), display);
        assert_eq!(work_area(display, Some(rect(1920, 0, 1280, 1024))), display);
        assert_eq!(work_area(display, None), display);
    }

    #[test]
    fn rectangles_that_only_touch_do_not_intersect() {
        assert_eq!(intersect(rect(0, 0, 10, 10), rect(10, 0, 10, 10)), None);
        assert_eq!(intersect(rect(0, 0, 10, 10), rect(5, 5, 10, 10)), Some(rect(5, 5, 5, 5)));
    }

    #[test]
    fn the_visible_frame_counts_decorations_and_not_client_shadows() {
        // A window manager frame: 1 px sides, a 28 px title bar.
        let extents = Extents::from_properties(Some(&[1, 1, 28, 1]), None);
        assert_eq!(visible_frame(rect(101, 128, 800, 600), extents), rect(100, 100, 802, 629));
        // A GTK client-side decorated window: no WM frame, a 23 px shadow inside the client on each side.
        let shadow = Extents::from_properties(None, Some(&[23, 23, 23, 23]));
        assert_eq!(visible_frame(rect(77, 77, 846, 646), shadow), rect(100, 100, 800, 600));
    }

    #[test]
    fn wmctrl_gets_the_client_size_and_minus_one_for_what_it_keeps() {
        let extents = Extents { left: 1, right: 1, top: 28, bottom: 1 };
        assert_eq!(wmctrl_geometry(rect(0, 0, 960, 1048), [true; 4], extents), "1,0,0,958,1019");
        assert_eq!(wmctrl_geometry(rect(-1920, 40, 800, 600), [true, true, false, false], extents), "1,-1920,40,-1,-1");
        assert_eq!(wmctrl_geometry(rect(0, 0, 1, 1), [false, false, true, true], extents), "1,-1,-1,1,1");
    }

    #[test]
    fn missing_fields_keep_the_current_frame() {
        let request = WindowFrameRequest { y: Some(12.6), height: Some(500.0), ..Default::default() };
        assert_eq!(given(&request), [false, true, false, true]);
        assert_eq!(target_frame(rect(10, 20, 300, 400), &request), rect(10, 13, 300, 500));
    }

    #[test]
    fn net_wm_state_names_give_the_state() {
        let names = |list: &[&str]| list.iter().map(|name| name.to_string()).collect::<Vec<_>>();
        assert_eq!(state_from_net_wm_state(&names(&[])), "normal");
        assert_eq!(state_from_net_wm_state(&names(&["_NET_WM_STATE_MAXIMIZED_VERT"])), "normal");
        assert_eq!(
            state_from_net_wm_state(&names(&["_NET_WM_STATE_MAXIMIZED_HORZ", "_NET_WM_STATE_MAXIMIZED_VERT"])),
            "maximized"
        );
        assert_eq!(state_from_net_wm_state(&names(&["_NET_WM_STATE_FULLSCREEN", "_NET_WM_STATE_FOCUSED"])), "fullscreen");
        assert_eq!(state_from_net_wm_state(&names(&["_NET_WM_STATE_HIDDEN", "_NET_WM_STATE_FULLSCREEN"])), "minimized");
    }

    #[test]
    fn sway_commands_share_the_criteria_and_a_failure_is_named() {
        let command = sway_command(12, &["floating enable".into(), "move absolute position -1920 0".into()]);
        assert_eq!(command, "[con_id=12] floating enable, move absolute position -1920 0");
        assert_eq!(parse_sway_reply(&json!([{ "success": true }, { "success": true }])), Ok(()));
        assert_eq!(
            parse_sway_reply(&json!([{ "success": true }, { "success": false, "error": "Cannot resize a hidden scratchpad container" }])),
            Err("Cannot resize a hidden scratchpad container".to_string())
        );
        assert!(parse_sway_reply(&json!({ "error": "x" })).is_err());
    }

    #[test]
    fn a_sway_container_is_found_tiled_or_floating() {
        let tree = json!({ "id": 1, "nodes": [{ "id": 3, "nodes": [
            { "id": 10, "pid": 400, "fullscreen_mode": 1, "rect": { "x": 0, "y": 0, "width": 1920, "height": 1080 } }
        ], "floating_nodes": [
            { "id": 11, "pid": 401, "fullscreen_mode": 0, "rect": { "x": 100, "y": 50, "width": 800, "height": 600 } }
        ] }] });
        assert_eq!(sway_node(&tree, 10), Some((rect(0, 0, 1920, 1080), "fullscreen")));
        assert_eq!(sway_node(&tree, 11), Some((rect(100, 50, 800, 600), "normal")));
        assert_eq!(sway_node(&tree, 3), None);
    }

    #[test]
    fn hyprland_fullscreen_reads_old_and_new_replies() {
        let clients = json!([
            { "address": "0xa", "at": [10, 40], "size": [800, 600], "floating": true, "fullscreen": 1, "fullscreenClient": 1 },
            { "address": "0xb", "at": [0, 0], "size": [1920, 1080], "floating": false, "fullscreen": true, "fullscreenMode": 0 },
            { "address": "0xc", "at": [0, 0], "size": [1920, 1050], "floating": false, "fullscreen": true, "fullscreenMode": 1 },
            { "address": "0xd", "at": [5, 5], "size": [5, 5], "floating": false, "fullscreen": false },
        ]);
        assert_eq!(hyprland_client(&clients, "0xa"), Some((rect(10, 40, 800, 600), true, HyprFullscreen::Maximized)));
        assert_eq!(hyprland_client(&clients, "0xb").map(|c| c.2), Some(HyprFullscreen::Fullscreen));
        assert_eq!(hyprland_client(&clients, "0xc").map(|c| c.2), Some(HyprFullscreen::Maximized));
        assert_eq!(hyprland_client(&clients, "0xd").map(|c| c.2), Some(HyprFullscreen::None));
        assert_eq!(hyprland_client(&clients, "0xe"), None);
    }

    #[test]
    fn hyprland_leaves_one_fullscreen_mode_before_taking_another() {
        use HyprFullscreen::*;
        assert_eq!(hyprland_fullscreen_steps(None, Fullscreen), vec!["0"]);
        assert_eq!(hyprland_fullscreen_steps(Maximized, Fullscreen), vec!["1", "0"]);
        assert_eq!(hyprland_fullscreen_steps(Fullscreen, None), vec!["0"]);
        assert_eq!(hyprland_fullscreen_steps(Maximized, Maximized), Vec::<&str>::new());
        assert_eq!(hyprctl_reply("ok\n"), Ok(()));
        assert!(hyprctl_reply("Invalid dispatcher").is_err());
        assert!(hyprctl_reply("").is_err());
    }

    #[test]
    fn built_in_panels_are_known_by_their_connector() {
        assert!(built_in_output("eDP-1"));
        assert!(built_in_output("LVDS1"));
        assert!(built_in_output("DSI-1"));
        assert!(!built_in_output("HDMI-A-1"));
        assert!(!built_in_output("DP-2"));
    }

    #[test]
    fn eval_replies_decode_once_or_twice_stringified() {
        assert_eq!(decode_eval("{\"found\":true}"), Some(json!({ "found": true })));
        assert_eq!(decode_eval("\"{\\\"found\\\":false}\""), Some(json!({ "found": false })));
        assert_eq!(decode_eval("not json"), None);
    }

    #[test]
    fn gnome_scripts_find_the_window_by_its_low_32_bits_and_fill_missing_fields() {
        let request = WindowFrameRequest { x: Some(0.0), width: Some(960.0), ..Default::default() };
        let script = gnome_set_script(4_000_000_007, None, &request);
        assert!(script.contains("w.get_id()%4294967296===4000000007"));
        assert!(script.contains("let x=0,y=null,wd=960,ht=null;"));
        assert!(script.contains("w.move_resize_frame(true,"));
        assert!(script.contains("if(anymax())unmax();"));
        let minimise = gnome_set_script(7, Some("minimized"), &WindowFrameRequest::default());
        assert!(minimise.contains("if(!w.minimized)w.minimize();"));
        assert!(!minimise.contains("move_resize_frame"));
        // No state and no frame: nothing is changed, the window is read back.
        let read_only = gnome_set_script(7, None, &WindowFrameRequest::default());
        assert!(!read_only.contains("unmax();") || read_only.contains("const unmax"));
        assert!(!read_only.contains("move_resize_frame"));
        assert!(gnome_read_script(7).contains("return read();"));
    }
}
