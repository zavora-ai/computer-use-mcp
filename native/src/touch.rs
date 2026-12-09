//! Multi-touch: up to ten fingers on Windows and Linux.
//!
//! The caller sends frames, about sixty a second: each names the contacts that go down, move or come up in it, by an
//! id of the caller's choosing. A contact keeps its id from its down to its up; contacts the frame does not name stay
//! where they are. Coordinates are the same screen coordinates the mouse functions take.
//!
//! - **Windows** (8 and later): `InitializeTouchInjection(10, TOUCH_FEEDBACK_DEFAULT)` once, then one
//!   `InjectTouchInput` per frame. Windows wants every contact that is down in every frame, so a contact the caller
//!   does not name is repeated where it is; while contacts are down and the caller is between frames, the last frame
//!   is repeated, because a press and hold needs frames to keep going. A contact comes up where the frame before put
//!   it (Windows cancels every contact otherwise), so an up that moves is sent as a move and then the up. Coordinates
//!   are physical pixels of the virtual desktop: the process is per-monitor DPI aware (`dpi.rs`).
//! - **Linux**: a touch screen made through `/dev/uinput` on first use and kept for the process: multi-touch protocol
//!   B (`ABS_MT_SLOT`, `ABS_MT_TRACKING_ID`, `ABS_MT_POSITION_X`/`Y`, `ABS_MT_PRESSURE`), `BTN_TOUCH`, and
//!   `ABS_X`/`ABS_Y` following the oldest contact, as a kernel driver emulates a pointer, with `INPUT_PROP_DIRECT`.
//!   Its axes span the desktop as the mouse functions see it (`display::desktop_size`), scaled at the start of each
//!   gesture, as the pen does. A user who may not open `/dev/uinput` gets a refusal that names the fix.
//! - **macOS** has no public API that injects touch: `touchSupported` says so and `touchFrame` refuses.
//!
//! A frame Windows refuses, or one the touch screen does not take, ends the gesture: every contact is lifted. A stop
//! (the emergency latch) lifts every contact within one keep-alive period and refuses later frames; a gesture with no
//! frame for ten seconds was abandoned and is lifted too. `touchReleaseAll` is never refused.
//!
//! Written from the Win32 and kernel documentation on a Mac. It compiles for Windows and Linux; it has not been run on
//! either yet. The bookkeeping (slots, ids, the events of a frame) is plain code compiled everywhere, so its tests run
//! on every platform.

#![cfg_attr(not(any(target_os = "windows", target_os = "linux")), allow(dead_code))]

use napi_derive::napi;

/// Contacts down at once, on every platform that has touch.
pub(crate) const MAX_CONTACTS: usize = 10;

/// The name of the Linux touch screen. It carries `pen::DEVICE_NAME_MARK`, so the X11 physical-input monitor leaves it
/// out and the agent's own touches are never read as the person taking over.
#[cfg_attr(not(any(target_os = "linux", test)), allow(dead_code))]
pub(crate) const DEVICE_NAME: &str = "computer-use-mcp touch";

/// Pressure for a Linux contact that gives none: a finger pressing as fingers do.
#[cfg_attr(not(any(target_os = "linux", test)), allow(dead_code))]
const DEFAULT_PRESSURE: f64 = 0.5;

#[cfg(not(any(target_os = "windows", target_os = "linux")))]
const UNSUPPORTED: &str = "macOS has no public touch injection: a Mac has no touch screen, and trackpad gestures \
                           cannot be posted through a public API. Use scroll (with modifiers for zoom), a drag, or the \
                           app's own zoom and rotate keys.";

/// One contact of a frame, as the caller sends it.
#[napi(object)]
pub struct TouchContact {
    /// The caller's id for the finger, the same from its down to its up.
    pub id: u32,
    pub x: f64,
    pub y: f64,
    /// `down`, `move` or `up`.
    pub phase: String,
    /// 0 to 1. A move without one keeps the pressure it had.
    pub pressure: Option<f64>,
}

#[napi(object)]
pub struct TouchSupport {
    pub supported: bool,
    /// `InjectTouchInput` (Windows), `uinput` (Linux) or `none`.
    pub route: String,
    pub max_contacts: u32,
    pub reason: Option<String>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Phase {
    Down,
    Move,
    Up,
}

/// One contact of a frame, checked.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) struct Input {
    pub id: u32,
    pub at: (f64, f64),
    pub phase: Phase,
    pub pressure: Option<f64>,
}

/// Check a frame as the caller sent it: at most ten contacts, each id once, a known phase, a position.
pub(crate) fn parse(contacts: &[TouchContact]) -> Result<Vec<Input>, String> {
    if contacts.len() > MAX_CONTACTS {
        return Err(format!("invalid_touch: a frame carries at most {MAX_CONTACTS} contacts (got {})", contacts.len()));
    }
    let mut inputs: Vec<Input> = Vec::with_capacity(contacts.len());
    for contact in contacts {
        let phase = match contact.phase.as_str() {
            "down" => Phase::Down,
            "move" => Phase::Move,
            "up" => Phase::Up,
            other => {
                return Err(format!(
                    "invalid_touch: contact {} has phase \"{other}\", expected down, move or up",
                    contact.id
                ))
            }
        };
        if !contact.x.is_finite() || !contact.y.is_finite() {
            return Err(format!("invalid_touch: contact {} has no position", contact.id));
        }
        if inputs.iter().any(|input| input.id == contact.id) {
            return Err(format!("invalid_touch: contact {} appears twice in one frame", contact.id));
        }
        inputs.push(Input { id: contact.id, at: (contact.x, contact.y), phase, pressure: contact.pressure });
    }
    Ok(inputs)
}

/// A contact that is down.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) struct Contact {
    pub id: u32,
    /// Counts contacts as they go down: the oldest contact has the lowest.
    pub seq: u64,
    pub at: (f64, f64),
    pub pressure: Option<f64>,
}

impl Contact {
    /// The kernel's tracking id: new for every contact, within `0..=65535` (the axis range the device declares).
    #[cfg_attr(not(any(target_os = "linux", test)), allow(dead_code))]
    pub fn tracking_id(&self) -> i32 {
        (self.seq % 65_536) as i32
    }
}

/// What a slot does in a frame. `Hold` is a contact down that the frame does not name.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Change {
    Down,
    Move,
    Up,
    Hold,
}

/// One slot's part in a frame: the contact as it is after the frame (for an up, where it comes up), and where it was.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) struct Step {
    pub slot: usize,
    pub change: Change,
    pub contact: Contact,
    #[cfg_attr(not(any(target_os = "windows", test)), allow(dead_code))]
    pub previous: Option<(f64, f64)>,
}

/// The contacts down, by slot. The slot is the Windows pointer id and the kernel's MT slot.
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct Contacts {
    slots: [Option<Contact>; MAX_CONTACTS],
    next_seq: u64,
}

impl Contacts {
    pub const fn new() -> Contacts {
        Contacts { slots: [None; MAX_CONTACTS], next_seq: 0 }
    }

    pub fn is_empty(&self) -> bool {
        self.slots.iter().all(Option::is_none)
    }

    #[cfg_attr(not(test), allow(dead_code))]
    pub fn count(&self) -> usize {
        self.slots.iter().flatten().count()
    }

    fn find(&self, id: u32) -> Option<(usize, Contact)> {
        self.slots.iter().enumerate().find_map(|(slot, contact)| contact.filter(|c| c.id == id).map(|c| (slot, c)))
    }

    /// The contact down longest, which a single-touch reader follows.
    #[cfg_attr(not(any(target_os = "linux", test)), allow(dead_code))]
    pub fn oldest(&self) -> Option<Contact> {
        self.slots.iter().flatten().min_by_key(|contact| contact.seq).copied()
    }

    /// What a frame does, slot by slot, and the contacts after it; nothing changes here. A new contact takes the
    /// lowest slot that was free before the frame, so a slot whose contact comes up is not reused in the same frame
    /// (Windows would see one pointer id go up and down at once). Every contact down that the frame does not name is a
    /// `Hold`.
    pub fn plan(&self, frame: &[Input]) -> Result<(Contacts, Vec<Step>), String> {
        if frame.len() > MAX_CONTACTS {
            return Err(format!("invalid_touch: a frame carries at most {MAX_CONTACTS} contacts (got {})", frame.len()));
        }
        let mut next = self.clone();
        let mut steps: Vec<Step> = Vec::with_capacity(MAX_CONTACTS);
        for (index, input) in frame.iter().enumerate() {
            if frame[..index].iter().any(|earlier| earlier.id == input.id) {
                return Err(format!("invalid_touch: contact {} appears twice in one frame", input.id));
            }
            match input.phase {
                Phase::Down => {
                    if self.find(input.id).is_some() {
                        return Err(format!("invalid_touch: contact {} is already down; send move or up", input.id));
                    }
                    let slot = (0..MAX_CONTACTS)
                        .find(|&slot| self.slots[slot].is_none() && next.slots[slot].is_none())
                        .ok_or_else(|| {
                            format!("invalid_touch: at most {MAX_CONTACTS} contacts can be down at once")
                        })?;
                    let contact = Contact { id: input.id, seq: next.next_seq, at: input.at, pressure: input.pressure };
                    next.next_seq += 1;
                    next.slots[slot] = Some(contact);
                    steps.push(Step { slot, change: Change::Down, contact, previous: None });
                }
                Phase::Move | Phase::Up => {
                    let (slot, old) = self.find(input.id).ok_or_else(|| {
                        format!(
                            "invalid_touch: contact {} is not down (it was never put down, or a stop, touchReleaseAll \
                             or a refused frame lifted it); send down first",
                            input.id
                        )
                    })?;
                    let contact = Contact { at: input.at, pressure: input.pressure.or(old.pressure), ..old };
                    let change = if input.phase == Phase::Move { Change::Move } else { Change::Up };
                    next.slots[slot] = if change == Change::Move { Some(contact) } else { None };
                    steps.push(Step { slot, change, contact, previous: Some(old.at) });
                }
            }
        }
        for (slot, contact) in self.slots.iter().enumerate() {
            if let Some(contact) = contact {
                if !frame.iter().any(|input| input.id == contact.id) {
                    steps.push(Step { slot, change: Change::Hold, contact: *contact, previous: Some(contact.at) });
                }
            }
        }
        steps.sort_by_key(|step| step.slot);
        Ok((next, steps))
    }

    /// Every contact down comes up where it is.
    pub fn release(&self) -> Vec<Step> {
        self.slots
            .iter()
            .enumerate()
            .filter_map(|(slot, contact)| {
                contact.map(|contact| Step { slot, change: Change::Up, contact, previous: Some(contact.at) })
            })
            .collect()
    }
}

/// A screen coordinate as the integer pixel the mouse functions would use.
#[cfg_attr(not(any(target_os = "windows", test)), allow(dead_code))]
pub(crate) fn pixel(at: (f64, f64)) -> (i32, i32) {
    (at.0.round() as i32, at.1.round() as i32)
}

/// Whether a pixel lies on the virtual desktop `(left, top, right, bottom)`, right and bottom exclusive.
#[cfg_attr(not(any(target_os = "windows", test)), allow(dead_code))]
pub(crate) fn on_desktop(at: (i32, i32), bounds: (i32, i32, i32, i32)) -> bool {
    at.0 >= bounds.0 && at.1 >= bounds.1 && at.0 < bounds.2 && at.1 < bounds.3
}

/// The contact's area: `half` pixels around it each way, kept on the desktop (Windows refuses a contact off it).
#[cfg_attr(not(any(target_os = "windows", test)), allow(dead_code))]
pub(crate) fn contact_rect(at: (i32, i32), half: i32, bounds: (i32, i32, i32, i32)) -> (i32, i32, i32, i32) {
    let clamp = |value: i32, low: i32, high: i32| value.max(low).min(high.max(low));
    (
        clamp(at.0 - half, bounds.0, bounds.2 - 1),
        clamp(at.1 - half, bounds.1, bounds.3 - 1),
        clamp(at.0 + half, bounds.0, bounds.2 - 1),
        clamp(at.1 + half, bounds.1, bounds.3 - 1),
    )
}

/// The Win32 error inside an HRESULT that `HRESULT_FROM_WIN32` made (`0x8007xxxx`); any other HRESULT as it is.
#[cfg_attr(not(any(target_os = "windows", test)), allow(dead_code))]
pub(crate) fn win32_code(hresult: i32) -> u32 {
    let value = hresult as u32;
    if value & 0xFFFF_0000 == 0x8007_0000 {
        value & 0xFFFF
    } else {
        value
    }
}

/// Why `/dev/uinput` could not be opened, with what a person changes (the same fix the pen gives).
#[cfg_attr(not(any(target_os = "linux", test)), allow(dead_code))]
pub(crate) fn uinput_refusal(not_found: bool, denied: bool, detail: &str) -> String {
    let cause = if not_found {
        "/dev/uinput does not exist: load the kernel module (sudo modprobe uinput); a container needs the device \
         passed in."
            .to_string()
    } else if denied {
        "this user may not open /dev/uinput. A person with sudo decides whether to allow it: a udev rule such as \
         KERNEL==\"uinput\", SUBSYSTEM==\"misc\", TAG+=\"uaccess\", OPTIONS+=\"static_node=uinput\" in \
         /etc/udev/rules.d/70-uinput.rules, then `sudo udevadm control --reload-rules && sudo udevadm trigger` (or \
         membership of the group that owns the device, then a new login). It lets this user's programs create input \
         devices."
            .to_string()
    } else {
        format!("/dev/uinput could not be used ({detail}).")
    };
    format!("touch_unavailable: touch is a virtual touch screen made through /dev/uinput, and {cause}")
}

// linux/input-event-codes.h, for the events a frame writes.
#[cfg_attr(not(any(target_os = "linux", test)), allow(dead_code))]
mod codes {
    pub const EV_SYN: u16 = 0x00;
    pub const EV_KEY: u16 = 0x01;
    pub const EV_ABS: u16 = 0x03;
    pub const SYN_REPORT: u16 = 0x00;
    pub const ABS_X: u16 = 0x00;
    pub const ABS_Y: u16 = 0x01;
    pub const ABS_MT_SLOT: u16 = 0x2f;
    pub const ABS_MT_POSITION_X: u16 = 0x35;
    pub const ABS_MT_POSITION_Y: u16 = 0x36;
    pub const ABS_MT_TRACKING_ID: u16 = 0x39;
    pub const ABS_MT_PRESSURE: u16 = 0x3a;
    pub const BTN_TOUCH: u16 = 0x14a;
    pub const INPUT_PROP_DIRECT: u16 = 0x01;
    /// Both position axes run 0..=65535 over the whole desktop, whatever its size, as the pen's do.
    pub const AXIS_MAX: i32 = 65_535;
    pub const PRESSURE_MAX: i32 = 4_095;
    pub const TRACKING_MAX: i32 = 65_535;
}

/// The events of one frame on the touch screen, before its SYN_REPORT (protocol B): per slot that changes, the slot,
/// then a new contact's tracking id, the position and pressure, or an ended contact's tracking id -1; `BTN_TOUCH` when
/// the first contact goes down or the last comes up; and `ABS_X`/`ABS_Y` at the oldest contact still down. `size` is
/// the desktop's size in the mouse functions' pixels.
#[cfg_attr(not(any(target_os = "linux", test)), allow(dead_code))]
pub(crate) fn frame_events(steps: &[Step], was_down: bool, after: &Contacts, size: (i64, i64)) -> Vec<(u16, u16, i32)> {
    use codes::*;
    let units = |at: (f64, f64)| {
        (crate::pen::axis_units(at.0, size.0, AXIS_MAX), crate::pen::axis_units(at.1, size.1, AXIS_MAX))
    };
    let pressure = |contact: &Contact| {
        crate::pen::pressure_units(contact.pressure.unwrap_or(DEFAULT_PRESSURE), PRESSURE_MAX as u32) as i32
    };
    let mut events = Vec::with_capacity(steps.len() * 5 + 3);
    for step in steps {
        let (x, y) = units(step.contact.at);
        let slot = step.slot as i32;
        match step.change {
            Change::Hold => {}
            Change::Down => events.extend([
                (EV_ABS, ABS_MT_SLOT, slot),
                (EV_ABS, ABS_MT_TRACKING_ID, step.contact.tracking_id()),
                (EV_ABS, ABS_MT_POSITION_X, x),
                (EV_ABS, ABS_MT_POSITION_Y, y),
                (EV_ABS, ABS_MT_PRESSURE, pressure(&step.contact)),
            ]),
            Change::Move => events.extend([
                (EV_ABS, ABS_MT_SLOT, slot),
                (EV_ABS, ABS_MT_POSITION_X, x),
                (EV_ABS, ABS_MT_POSITION_Y, y),
                (EV_ABS, ABS_MT_PRESSURE, pressure(&step.contact)),
            ]),
            // Where it comes up, then the end of the contact. The kernel drops a position that did not change.
            Change::Up => events.extend([
                (EV_ABS, ABS_MT_SLOT, slot),
                (EV_ABS, ABS_MT_POSITION_X, x),
                (EV_ABS, ABS_MT_POSITION_Y, y),
                (EV_ABS, ABS_MT_TRACKING_ID, -1),
            ]),
        }
    }
    let down = !after.is_empty();
    if down != was_down {
        events.push((EV_KEY, BTN_TOUCH, down as i32));
    }
    if let Some(oldest) = after.oldest() {
        let (x, y) = units(oldest.at);
        events.extend([(EV_ABS, ABS_X, x), (EV_ABS, ABS_Y, y)]);
    }
    events
}

// ── Windows: InjectTouchInput ────────────────────────────────────────────────
#[cfg(target_os = "windows")]
mod platform {
    use super::{Change, Contacts, Input, Step, TouchSupport, MAX_CONTACTS};
    use std::sync::atomic::{AtomicU64, Ordering};
    use std::sync::{Mutex, MutexGuard, OnceLock};
    use std::time::Duration;
    use windows::Win32::Foundation::{POINT, RECT};
    use windows::Win32::System::SystemInformation::GetTickCount64;
    use windows::Win32::UI::Input::Pointer::{
        InitializeTouchInjection, InjectTouchInput, POINTER_FLAGS, POINTER_FLAG_DOWN, POINTER_FLAG_INCONTACT,
        POINTER_FLAG_INRANGE, POINTER_FLAG_UP, POINTER_FLAG_UPDATE, POINTER_INFO, POINTER_TOUCH_INFO,
        TOUCH_FEEDBACK_DEFAULT,
    };
    use windows::Win32::UI::WindowsAndMessaging::{
        GetSystemMetrics, PT_TOUCH, SM_CXVIRTUALSCREEN, SM_CYVIRTUALSCREEN, SM_XVIRTUALSCREEN, SM_YVIRTUALSCREEN,
        TOUCH_FLAG_NONE, TOUCH_MASK_CONTACTAREA, TOUCH_MASK_ORIENTATION, TOUCH_MASK_PRESSURE,
    };

    /// `POINTER_TOUCH_INFO.pressure` runs from 0 to 1024.
    const PRESSURE_MAX: u32 = 1024;
    /// The contact's area reaches this many pixels each way from its point.
    const CONTACT_HALF: i32 = 2;
    /// The contact's orientation in degrees, as Microsoft's injection sample sends it.
    const ORIENTATION: u32 = 90;
    /// ERROR_ACCESS_DENIED: the window under the contact belongs to an elevated process, or the secure desktop is up.
    const ERROR_ACCESS_DENIED: u32 = 5;
    /// ERROR_NOT_READY: two frames less than 0.1 ms apart. The frame is sent again.
    const ERROR_NOT_READY: u32 = 21;
    /// How long after an injected frame a touch-promoted mouse event is taken to be the agent's own.
    const OWN_EVENT_MS: u64 = 500;
    /// While contacts are down and no frame has gone out for this long, the contacts are sent again where they are.
    const KEEP_ALIVE_MS: u64 = 40;
    /// A gesture with no frame from the caller for this long was abandoned: its contacts are lifted.
    const ABANDONED_MS: u64 = 10_000;

    struct State {
        contacts: Contacts,
        /// Counts gestures (from the first contact down to the last up), so a keep-alive thread ends with its own.
        gesture: u64,
        /// When the caller last sent a frame (GetTickCount64).
        touched: u64,
    }

    static STATE: Mutex<State> = Mutex::new(State { contacts: Contacts::new(), gesture: 0, touched: 0 });
    static INIT: OnceLock<Result<(), String>> = OnceLock::new();
    static LAST_FRAME_TICK: AtomicU64 = AtomicU64::new(0);

    fn now() -> u64 {
        unsafe { GetTickCount64() }
    }

    fn state() -> MutexGuard<'static, State> {
        STATE.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    fn init() -> Result<(), String> {
        INIT.get_or_init(|| {
            crate::dpi::ensure();
            unsafe { InitializeTouchInjection(MAX_CONTACTS as u32, TOUCH_FEEDBACK_DEFAULT) }.map_err(|error| {
                format!(
                    "touch_unavailable: Windows did not start touch injection (InitializeTouchInjection, error {}).",
                    super::win32_code(error.code().0)
                )
            })
        })
        .clone()
    }

    /// The virtual desktop `(left, top, right, bottom)` in the process's (physical) pixels.
    fn desktop() -> (i32, i32, i32, i32) {
        crate::dpi::ensure();
        unsafe {
            let (left, top) = (GetSystemMetrics(SM_XVIRTUALSCREEN), GetSystemMetrics(SM_YVIRTUALSCREEN));
            (left, top, left + GetSystemMetrics(SM_CXVIRTUALSCREEN), top + GetSystemMetrics(SM_CYVIRTUALSCREEN))
        }
    }

    fn flags(change: Change) -> POINTER_FLAGS {
        match change {
            Change::Down => POINTER_FLAG_DOWN | POINTER_FLAG_INRANGE | POINTER_FLAG_INCONTACT,
            Change::Move | Change::Hold => POINTER_FLAG_UPDATE | POINTER_FLAG_INRANGE | POINTER_FLAG_INCONTACT,
            // UP without INRANGE: the finger comes off and leaves in one frame.
            Change::Up => POINTER_FLAG_UP,
        }
    }

    fn info(step: &Step, change: Change, bounds: (i32, i32, i32, i32)) -> POINTER_TOUCH_INFO {
        let at = super::pixel(step.contact.at);
        let flags = flags(change);
        let (left, top, right, bottom) = super::contact_rect(at, CONTACT_HALF, bounds);
        // Zeroed first, so no field goes to the system unset.
        let mut info = POINTER_TOUCH_INFO::default();
        info.pointerInfo = POINTER_INFO {
            pointerType: PT_TOUCH,
            pointerId: step.slot as u32,
            pointerFlags: flags,
            ptPixelLocation: POINT { x: at.0, y: at.1 },
            ..Default::default()
        };
        info.touchFlags = TOUCH_FLAG_NONE;
        info.touchMask = TOUCH_MASK_CONTACTAREA | TOUCH_MASK_ORIENTATION;
        info.rcContact = RECT { left, top, right, bottom };
        info.orientation = ORIENTATION;
        // Pressure belongs to a finger that touches; without one Windows uses its own.
        if let Some(pressure) = step.contact.pressure.filter(|_| flags.0 & POINTER_FLAG_INCONTACT.0 != 0) {
            info.touchMask |= TOUCH_MASK_PRESSURE;
            info.pressure = crate::pen::pressure_units(pressure, PRESSURE_MAX);
        }
        info
    }

    /// Inject one frame. The error is the Win32 error.
    fn inject(frame: &[POINTER_TOUCH_INFO]) -> Result<(), u32> {
        if frame.is_empty() {
            return Ok(());
        }
        crate::dpi::ensure();
        for attempt in 0..3 {
            LAST_FRAME_TICK.store(now(), Ordering::Release);
            match unsafe { InjectTouchInput(frame) } {
                Ok(()) => return Ok(()),
                Err(error) => {
                    let code = super::win32_code(error.code().0);
                    if code == ERROR_NOT_READY && attempt < 2 {
                        std::thread::sleep(Duration::from_millis(1));
                        continue;
                    }
                    return Err(code);
                }
            }
        }
        Err(ERROR_NOT_READY)
    }

    /// Send what a frame does. An up comes up where the frame before put it, so when one moves, every contact goes to
    /// its new place first.
    fn send(steps: &[Step], bounds: (i32, i32, i32, i32)) -> Result<(), u32> {
        let moved_up = steps.iter().any(|step| {
            step.change == Change::Up && step.previous.map(super::pixel) != Some(super::pixel(step.contact.at))
        });
        if moved_up {
            let settle: Vec<POINTER_TOUCH_INFO> = steps
                .iter()
                .filter(|step| step.change != Change::Down)
                .map(|step| info(step, Change::Move, bounds))
                .collect();
            inject(&settle)?;
        }
        let frame: Vec<POINTER_TOUCH_INFO> = steps.iter().map(|step| info(step, step.change, bounds)).collect();
        inject(&frame)
    }

    /// Lift every contact where it is and forget them, whatever Windows answers.
    fn lift_all(state: &mut State) {
        let steps = state.contacts.release();
        state.contacts = Contacts::new();
        if !steps.is_empty() {
            let bounds = desktop();
            let frame: Vec<POINTER_TOUCH_INFO> = steps.iter().map(|step| info(step, Change::Up, bounds)).collect();
            let _ = inject(&frame);
        }
    }

    /// Send the contacts again where they are while the gesture lasts and the caller is between frames. A stop lifts
    /// them, and so does a gesture the caller abandoned.
    fn keep_alive(gesture: u64) {
        let _ = std::thread::Builder::new().name("computer-use-touch-keep-alive".into()).spawn(move || loop {
            std::thread::sleep(Duration::from_millis(KEEP_ALIVE_MS));
            let mut state = state();
            if state.gesture != gesture || state.contacts.is_empty() {
                return;
            }
            let tick = now();
            if crate::activity::emergency_stop_active() || tick.saturating_sub(state.touched) >= ABANDONED_MS {
                lift_all(&mut state);
                return;
            }
            if tick.saturating_sub(LAST_FRAME_TICK.load(Ordering::Acquire)) >= KEEP_ALIVE_MS {
                let Ok((_, holds)) = state.contacts.plan(&[]) else { return };
                let bounds = desktop();
                let frame: Vec<POINTER_TOUCH_INFO> =
                    holds.iter().map(|step| info(step, Change::Hold, bounds)).collect();
                if inject(&frame).is_err() {
                    // Windows ended the contacts (a display change cancels them all): the gesture is over.
                    lift_all(&mut state);
                    return;
                }
            }
        });
    }

    fn refused(code: u32) -> napi::Error {
        if code == ERROR_ACCESS_DENIED {
            napi::Error::from_reason(
                "input_blocked: Windows refused the touch input (access denied). The window under a contact may belong \
                 to an elevated (administrator) process, or the lock screen or a UAC prompt is up. Every contact was \
                 lifted.",
            )
        } else {
            napi::Error::from_reason(format!(
                "touch_unavailable: Windows did not accept the touch frame (InjectTouchInput, error {code}). Every \
                 contact was lifted."
            ))
        }
    }

    pub(super) fn supported() -> TouchSupport {
        let reason = INIT.get().and_then(|init| init.clone().err());
        TouchSupport {
            supported: reason.is_none(),
            route: "InjectTouchInput".into(),
            max_contacts: if reason.is_none() { MAX_CONTACTS as u32 } else { 0 },
            reason,
        }
    }

    pub(super) fn frame(inputs: &[Input]) -> napi::Result<()> {
        if let Err(error) = crate::activity::ensure_not_emergency_stopped() {
            release_all();
            return Err(error);
        }
        init().map_err(napi::Error::from_reason)?;
        let mut state = state();
        let (next, steps) = state.contacts.plan(inputs).map_err(napi::Error::from_reason)?;
        let bounds = desktop();
        if let Some(off) = steps
            .iter()
            .find(|step| step.change != Change::Hold && !super::on_desktop(super::pixel(step.contact.at), bounds))
        {
            let (x, y) = super::pixel(off.contact.at);
            return Err(napi::Error::from_reason(format!(
                "invalid_touch: contact {} at ({x}, {y}) is off the desktop ({}, {}) to ({}, {}); nothing was sent",
                off.contact.id, bounds.0, bounds.1, bounds.2, bounds.3
            )));
        }
        match send(&steps, bounds) {
            Ok(()) => {
                let started = state.contacts.is_empty() && !next.is_empty();
                state.contacts = next;
                state.touched = now();
                if started {
                    state.gesture += 1;
                    keep_alive(state.gesture);
                }
                Ok(())
            }
            Err(code) => {
                lift_all(&mut state);
                Err(refused(code))
            }
        }
    }

    pub(super) fn release_all() {
        lift_all(&mut state());
    }

    /// Whether this process injected a touch frame within the last half second: a touch-promoted mouse event in that
    /// time is the agent's own, not the person's hand. For the takeover hook (`activity.rs`), beside the pen's.
    #[allow(dead_code)]
    pub(crate) fn recently_injected() -> bool {
        let last = LAST_FRAME_TICK.load(Ordering::Acquire);
        last != 0 && now().saturating_sub(last) < OWN_EVENT_MS
    }
}

// ── Linux: a touch screen through /dev/uinput ────────────────────────────────
#[cfg(target_os = "linux")]
mod platform {
    use super::codes::*;
    use super::{Contacts, Input, TouchSupport, MAX_CONTACTS};
    use std::fs::{File, OpenOptions};
    use std::io::{Error, ErrorKind};
    use std::os::fd::AsRawFd;
    use std::sync::{Mutex, MutexGuard};
    use std::time::{Duration, Instant};

    const BUS_VIRTUAL: u16 = 0x06;
    // linux/uinput.h. `libc::_IO` and `_IOW` encode the request for the target architecture.
    const UINPUT_IOCTL_BASE: u32 = b'U' as u32;
    const UI_DEV_CREATE: libc::Ioctl = libc::_IO(UINPUT_IOCTL_BASE, 1);
    const UI_DEV_SETUP: libc::Ioctl = libc::_IOW::<libc::uinput_setup>(UINPUT_IOCTL_BASE, 3);
    const UI_ABS_SETUP: libc::Ioctl = libc::_IOW::<libc::uinput_abs_setup>(UINPUT_IOCTL_BASE, 4);
    const UI_SET_EVBIT: libc::Ioctl = libc::_IOW::<libc::c_int>(UINPUT_IOCTL_BASE, 100);
    const UI_SET_KEYBIT: libc::Ioctl = libc::_IOW::<libc::c_int>(UINPUT_IOCTL_BASE, 101);
    const UI_SET_ABSBIT: libc::Ioctl = libc::_IOW::<libc::c_int>(UINPUT_IOCTL_BASE, 103);
    const UI_SET_PROPBIT: libc::Ioctl = libc::_IOW::<libc::c_int>(UINPUT_IOCTL_BASE, 110);

    /// The pen's vendor id with a product of its own, so no device database takes the screen for a real model.
    const VENDOR: u16 = 0x7a11;
    const PRODUCT: u16 = 0x0002;
    /// After the device is made, udev announces it and the X server or compositor opens it; events written before
    /// that are lost.
    const SETTLE_AFTER_CREATE: Duration = Duration::from_millis(800);
    /// How often a gesture is checked for a stop or for being abandoned.
    const WATCH_MS: u64 = 40;
    /// A gesture with no frame from the caller for this long was abandoned: its contacts are lifted.
    const ABANDONED: Duration = Duration::from_secs(10);

    struct State {
        device: Option<File>,
        contacts: Contacts,
        /// The desktop's size when the current gesture began.
        size: (i64, i64),
        /// Counts gestures, so a watch thread ends with its own.
        gesture: u64,
        /// When the caller last sent a frame.
        touched: Option<Instant>,
    }

    static STATE: Mutex<State> =
        Mutex::new(State { device: None, contacts: Contacts::new(), size: (0, 0), gesture: 0, touched: None });

    // The name must leave room for its terminating NUL in `uinput_setup.name`.
    const _: () = assert!(super::DEVICE_NAME.len() < libc::UINPUT_MAX_NAME_SIZE);

    fn state() -> MutexGuard<'static, State> {
        STATE.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    fn open() -> Result<File, String> {
        let mut last: Option<Error> = None;
        for path in ["/dev/uinput", "/dev/input/uinput"] {
            match OpenOptions::new().write(true).open(path) {
                Ok(file) => return Ok(file),
                Err(error) => {
                    // The first path's answer is the one to report unless it simply is not there.
                    if last.as_ref().map(|seen| seen.kind() == ErrorKind::NotFound).unwrap_or(true) {
                        last = Some(error);
                    }
                }
            }
        }
        let error = last.unwrap_or_else(|| Error::from(ErrorKind::NotFound));
        Err(super::uinput_refusal(
            error.kind() == ErrorKind::NotFound,
            error.kind() == ErrorKind::PermissionDenied,
            &error.to_string(),
        ))
    }

    fn setup_failed(step: &str) -> String {
        super::uinput_refusal(false, false, &format!("{step}: {}", Error::last_os_error()))
    }

    /// Make the touch screen: declare what it reports, describe it, give each axis its range, create it.
    fn create(size: (i64, i64)) -> Result<File, String> {
        let file = open()?;
        let fd = file.as_raw_fd();
        let set = |request: libc::Ioctl, bit: u16, step: &str| -> Result<(), String> {
            // The UI_SET_*BIT requests take the bit by value, read as a whole argument word.
            if unsafe { libc::ioctl(fd, request, bit as libc::c_ulong) } < 0 {
                Err(setup_failed(step))
            } else {
                Ok(())
            }
        };
        set(UI_SET_EVBIT, EV_KEY, "UI_SET_EVBIT EV_KEY")?;
        set(UI_SET_KEYBIT, BTN_TOUCH, "UI_SET_KEYBIT")?;
        set(UI_SET_EVBIT, EV_ABS, "UI_SET_EVBIT EV_ABS")?;
        // ABS_X and ABS_Y as well as the MT axes: libinput reads no touch screen without them.
        let axes =
            [ABS_X, ABS_Y, ABS_MT_SLOT, ABS_MT_POSITION_X, ABS_MT_POSITION_Y, ABS_MT_TRACKING_ID, ABS_MT_PRESSURE];
        for axis in axes {
            set(UI_SET_ABSBIT, axis, "UI_SET_ABSBIT")?;
        }
        // A screen, not a touchpad: contacts land where they are, not relative to the pointer.
        set(UI_SET_PROPBIT, INPUT_PROP_DIRECT, "UI_SET_PROPBIT")?;

        let mut setup: libc::uinput_setup = unsafe { std::mem::zeroed() };
        setup.id.bustype = BUS_VIRTUAL;
        setup.id.vendor = VENDOR;
        setup.id.product = PRODUCT;
        setup.id.version = 1;
        for (slot, byte) in setup.name.iter_mut().zip(super::DEVICE_NAME.bytes()) {
            *slot = byte as libc::c_char;
        }
        if unsafe { libc::ioctl(fd, UI_DEV_SETUP, &setup as *const libc::uinput_setup) } < 0 {
            return Err(setup_failed("UI_DEV_SETUP"));
        }
        let (x_resolution, y_resolution) =
            (crate::pen::axis_resolution(size.0, AXIS_MAX), crate::pen::axis_resolution(size.1, AXIS_MAX));
        for (code, maximum, resolution) in [
            (ABS_X, AXIS_MAX, x_resolution),
            (ABS_Y, AXIS_MAX, y_resolution),
            // The kernel makes one slot per value of ABS_MT_SLOT.
            (ABS_MT_SLOT, MAX_CONTACTS as i32 - 1, 0),
            (ABS_MT_POSITION_X, AXIS_MAX, x_resolution),
            (ABS_MT_POSITION_Y, AXIS_MAX, y_resolution),
            (ABS_MT_TRACKING_ID, TRACKING_MAX, 0),
            (ABS_MT_PRESSURE, PRESSURE_MAX, 0),
        ] {
            let mut axis: libc::uinput_abs_setup = unsafe { std::mem::zeroed() };
            axis.code = code;
            axis.absinfo.minimum = 0;
            axis.absinfo.maximum = maximum;
            axis.absinfo.resolution = resolution;
            if unsafe { libc::ioctl(fd, UI_ABS_SETUP, &axis as *const libc::uinput_abs_setup) } < 0 {
                return Err(setup_failed("UI_ABS_SETUP"));
            }
        }
        if unsafe { libc::ioctl(fd, UI_DEV_CREATE) } < 0 {
            return Err(setup_failed("UI_DEV_CREATE"));
        }
        // Closing the file (when the process ends) destroys the device and every contact on it.
        Ok(file)
    }

    /// Write one frame: the events, then SYN_REPORT, in a single write so no reader sees half of it.
    fn emit(file: &File, events: &[(u16, u16, i32)]) -> napi::Result<()> {
        let mut frame: Vec<libc::input_event> = Vec::with_capacity(events.len() + 1);
        for &(kind, code, value) in events.iter().chain(std::iter::once(&(EV_SYN, SYN_REPORT, 0))) {
            // The kernel stamps the time; the fields that differ between ABIs stay zero.
            let mut event: libc::input_event = unsafe { std::mem::zeroed() };
            event.type_ = kind;
            event.code = code;
            event.value = value;
            frame.push(event);
        }
        let bytes = std::mem::size_of_val(frame.as_slice());
        // The compositor's idle clock counts these events too; the takeover monitor sets them aside (activity.rs).
        crate::activity::note_agent_input(true);
        let written = unsafe { libc::write(file.as_raw_fd(), frame.as_ptr().cast(), bytes) };
        let error = Error::last_os_error();
        crate::activity::note_agent_input(false);
        if written < 0 {
            Err(napi::Error::from_reason(format!("touch_unavailable: writing to the touch screen failed ({error})")))
        } else if written as usize != bytes {
            Err(napi::Error::from_reason("touch_unavailable: the touch screen took only part of a frame"))
        } else {
            Ok(())
        }
    }

    /// Lift every contact where it is and forget them, whatever the device answers.
    fn lift_all(state: &mut State) {
        let steps = state.contacts.release();
        state.contacts = Contacts::new();
        if let (Some(file), false) = (state.device.as_ref(), steps.is_empty()) {
            let _ = emit(file, &super::frame_events(&steps, true, &state.contacts, state.size));
        }
    }

    /// While the gesture lasts, lift its contacts on a stop or when the caller abandons it.
    fn watch(gesture: u64) {
        let _ = std::thread::Builder::new().name("computer-use-touch-watch".into()).spawn(move || loop {
            std::thread::sleep(Duration::from_millis(WATCH_MS));
            let mut state = state();
            if state.gesture != gesture || state.contacts.is_empty() {
                return;
            }
            let abandoned = state.touched.map(|at| at.elapsed() >= ABANDONED).unwrap_or(true);
            if crate::activity::emergency_stop_active() || abandoned {
                lift_all(&mut state);
                return;
            }
        });
    }

    fn desktop_size() -> napi::Result<(i64, i64)> {
        crate::display::desktop_size().ok_or_else(|| {
            napi::Error::from_reason(
                "touch_unavailable: the desktop's size could not be read, so a touch cannot be placed on it",
            )
        })
    }

    pub(super) fn supported() -> TouchSupport {
        let unsupported = |reason: String| TouchSupport {
            supported: false,
            route: "uinput".into(),
            max_contacts: 0,
            reason: Some(reason),
        };
        if state().device.is_none() {
            if let Err(error) = desktop_size() {
                return unsupported(error.reason);
            }
            // Opened and closed again: a check that /dev/uinput would take a device, without making one.
            if let Err(reason) = open() {
                return unsupported(reason);
            }
        }
        TouchSupport { supported: true, route: "uinput".into(), max_contacts: MAX_CONTACTS as u32, reason: None }
    }

    pub(super) fn frame(inputs: &[Input]) -> napi::Result<()> {
        if let Err(error) = crate::activity::ensure_not_emergency_stopped() {
            release_all();
            return Err(error);
        }
        let mut state = state();
        let (next, steps) = state.contacts.plan(inputs).map_err(napi::Error::from_reason)?;
        state.touched = Some(Instant::now());
        if steps.iter().all(|step| step.change == super::Change::Hold) {
            // Nothing moves: the contacts stay down as they are.
            return Ok(());
        }
        if state.device.is_none() {
            let size = desktop_size()?;
            state.device = Some(create(size).map_err(napi::Error::from_reason)?);
            std::thread::sleep(SETTLE_AFTER_CREATE);
        }
        let was_down = !state.contacts.is_empty();
        if !was_down {
            state.size = desktop_size()?;
        }
        let events = super::frame_events(&steps, was_down, &next, state.size);
        let Some(file) = state.device.as_ref() else { return Ok(()) };
        match emit(file, &events) {
            Ok(()) => {
                state.contacts = next;
                if !was_down && !state.contacts.is_empty() {
                    state.gesture += 1;
                    watch(state.gesture);
                }
                Ok(())
            }
            Err(error) => {
                lift_all(&mut state);
                Err(error)
            }
        }
    }

    pub(super) fn release_all() {
        lift_all(&mut state());
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        #[test]
        fn uinput_requests_match_the_kernel_header() {
            #[cfg(any(target_arch = "x86_64", target_arch = "aarch64"))]
            {
                assert_eq!(UI_DEV_CREATE as u64, 0x5501);
                assert_eq!(UI_DEV_SETUP as u64, 0x405c_5503);
                assert_eq!(UI_ABS_SETUP as u64, 0x401c_5504);
                assert_eq!(UI_SET_EVBIT as u64, 0x4004_5564);
                assert_eq!(UI_SET_KEYBIT as u64, 0x4004_5565);
                assert_eq!(UI_SET_ABSBIT as u64, 0x4004_5567);
                assert_eq!(UI_SET_PROPBIT as u64, 0x4004_556e);
            }
        }
    }
}

// ── Everywhere else (macOS): no touch ────────────────────────────────────────
#[cfg(not(any(target_os = "windows", target_os = "linux")))]
mod platform {
    use super::TouchSupport;

    pub(super) fn supported() -> TouchSupport {
        let reason = Some(super::UNSUPPORTED.to_string());
        TouchSupport { supported: false, route: "none".into(), max_contacts: 0, reason }
    }

    pub(super) fn release_all() {}
}

/// For the Windows takeover hook (`activity.rs`), beside `pen::recently_injected`; not wired in yet.
#[cfg(target_os = "windows")]
#[allow(unused_imports)]
pub(crate) use platform::recently_injected;

/// Whether this machine can take touch, by which route, and how many contacts at once.
#[napi]
pub fn touch_supported() -> TouchSupport {
    platform::supported()
}

/// One frame of up to ten contacts: each goes `down`, `move`s in later frames, and comes `up`. Contacts the frame
/// does not name stay down where they are.
#[napi]
pub fn touch_frame(contacts: Vec<TouchContact>) -> napi::Result<()> {
    #[cfg(any(target_os = "windows", target_os = "linux"))]
    {
        let inputs = parse(&contacts).map_err(napi::Error::from_reason)?;
        platform::frame(&inputs)
    }
    #[cfg(not(any(target_os = "windows", target_os = "linux")))]
    {
        let _ = contacts;
        Err(napi::Error::from_reason(format!("touch_unsupported: {UNSUPPORTED}")))
    }
}

/// Lift every contact still down. Never refused: Stop, Pause and a cancel call it.
#[napi]
pub fn touch_release_all() {
    platform::release_all();
}

#[cfg(test)]
mod tests {
    use super::codes::*;
    use super::*;

    fn contact(id: u32, x: f64, y: f64, phase: &str, pressure: Option<f64>) -> TouchContact {
        TouchContact { id, x, y, phase: phase.into(), pressure }
    }

    fn input(id: u32, at: (f64, f64), phase: Phase) -> Input {
        Input { id, at, phase, pressure: None }
    }

    /// Apply a frame and return the steps as (slot, change, id).
    fn apply(contacts: &mut Contacts, frame: &[Input]) -> Vec<(usize, Change, u32)> {
        let (next, steps) = contacts.plan(frame).expect("frame is valid");
        *contacts = next;
        steps.iter().map(|step| (step.slot, step.change, step.contact.id)).collect()
    }

    #[test]
    fn a_frame_is_checked_before_anything_is_sent() {
        let parsed = parse(&[contact(7, 10.0, 20.0, "down", Some(0.3)), contact(8, 1.0, 2.0, "move", None)]).unwrap();
        assert_eq!(parsed[0], Input { id: 7, at: (10.0, 20.0), phase: Phase::Down, pressure: Some(0.3) });
        assert_eq!(parsed[1].phase, Phase::Move);
        assert!(parse(&[contact(1, 0.0, 0.0, "press", None)]).unwrap_err().starts_with("invalid_touch: "));
        assert!(parse(&[contact(1, f64::NAN, 0.0, "down", None)]).unwrap_err().contains("no position"));
        assert!(parse(&[contact(1, 0.0, 0.0, "down", None), contact(1, 5.0, 5.0, "down", None)])
            .unwrap_err()
            .contains("twice"));
        let eleven: Vec<TouchContact> = (0..11).map(|id| contact(id, 0.0, 0.0, "down", None)).collect();
        assert!(parse(&eleven).unwrap_err().contains("at most 10"));
        assert!(parse(&[]).unwrap().is_empty());
    }

    #[test]
    fn contacts_take_the_lowest_free_slot_and_keep_it() {
        let mut contacts = Contacts::new();
        let steps = apply(&mut contacts, &[input(40, (1.0, 1.0), Phase::Down), input(41, (2.0, 2.0), Phase::Down)]);
        assert_eq!(steps, vec![(0, Change::Down, 40), (1, Change::Down, 41)]);
        // The first finger lifts; a new one in the same frame does not take its slot.
        let steps = apply(&mut contacts, &[input(40, (1.0, 1.0), Phase::Up), input(42, (3.0, 3.0), Phase::Down)]);
        assert_eq!(steps, vec![(0, Change::Up, 40), (1, Change::Hold, 41), (2, Change::Down, 42)]);
        // In a later frame it does.
        let steps = apply(&mut contacts, &[input(43, (4.0, 4.0), Phase::Down)]);
        assert_eq!(steps, vec![(0, Change::Down, 43), (1, Change::Hold, 41), (2, Change::Hold, 42)]);
        assert_eq!(contacts.count(), 3);
        // A move keeps the slot.
        let steps = apply(&mut contacts, &[input(42, (9.0, 9.0), Phase::Move)]);
        assert_eq!(steps[2], (2, Change::Move, 42));
    }

    #[test]
    fn an_empty_frame_holds_every_contact_where_it_is() {
        let mut contacts = Contacts::new();
        apply(&mut contacts, &[input(1, (5.0, 6.0), Phase::Down)]);
        let (next, steps) = contacts.plan(&[]).unwrap();
        assert_eq!(next, contacts);
        assert_eq!(steps.len(), 1);
        let held = (steps[0].change, steps[0].contact.at, steps[0].previous);
        assert_eq!(held, (Change::Hold, (5.0, 6.0), Some((5.0, 6.0))));
        assert!(Contacts::new().plan(&[]).unwrap().1.is_empty());
    }

    #[test]
    fn a_frame_that_breaks_the_rules_changes_nothing() {
        let mut contacts = Contacts::new();
        apply(&mut contacts, &[input(1, (0.0, 0.0), Phase::Down)]);
        let before = contacts.clone();
        assert!(contacts.plan(&[input(1, (0.0, 0.0), Phase::Down)]).unwrap_err().contains("already down"));
        assert!(contacts.plan(&[input(2, (0.0, 0.0), Phase::Move)]).unwrap_err().contains("is not down"));
        assert!(contacts.plan(&[input(2, (0.0, 0.0), Phase::Up)]).unwrap_err().contains("is not down"));
        assert_eq!(contacts, before);
        // Ten at once, and not eleven.
        let nine: Vec<Input> = (2..11).map(|id| input(id, (0.0, 0.0), Phase::Down)).collect();
        apply(&mut contacts, &nine);
        assert_eq!(contacts.count(), MAX_CONTACTS);
        assert!(contacts.plan(&[input(99, (0.0, 0.0), Phase::Down)]).unwrap_err().contains("at most 10"));
    }

    #[test]
    fn a_move_without_pressure_keeps_the_pressure_it_had_and_an_up_says_where_it_was() {
        let mut contacts = Contacts::new();
        let down = Input { id: 3, at: (10.0, 10.0), phase: Phase::Down, pressure: Some(0.8) };
        apply(&mut contacts, &[down]);
        let (next, steps) = contacts.plan(&[input(3, (12.0, 10.0), Phase::Move)]).unwrap();
        assert_eq!(steps[0].contact.pressure, Some(0.8));
        assert_eq!(steps[0].previous, Some((10.0, 10.0)));
        contacts = next;
        let (next, steps) = contacts.plan(&[input(3, (15.0, 10.0), Phase::Up)]).unwrap();
        let lifted = (steps[0].change, steps[0].contact.at, steps[0].previous);
        assert_eq!(lifted, (Change::Up, (15.0, 10.0), Some((12.0, 10.0))));
        assert!(next.is_empty());
    }

    #[test]
    fn release_lifts_every_contact_where_it_is() {
        let mut contacts = Contacts::new();
        apply(&mut contacts, &[input(1, (1.0, 2.0), Phase::Down), input(2, (3.0, 4.0), Phase::Down)]);
        let steps = contacts.release();
        assert_eq!(steps.len(), 2);
        assert!(steps.iter().all(|step| step.change == Change::Up && step.previous == Some(step.contact.at)));
        assert!(Contacts::new().release().is_empty());
    }

    #[test]
    fn every_contact_gets_a_new_tracking_id_and_the_oldest_is_followed() {
        let mut contacts = Contacts::new();
        apply(&mut contacts, &[input(1, (1.0, 1.0), Phase::Down)]);
        apply(&mut contacts, &[input(2, (2.0, 2.0), Phase::Down)]);
        apply(&mut contacts, &[input(1, (1.0, 1.0), Phase::Up), input(3, (3.0, 3.0), Phase::Down)]);
        let (slot0, slot2) = (contacts.slots[0], contacts.slots[2]);
        assert!(slot0.is_none());
        assert_eq!(contacts.oldest().map(|c| c.id), Some(2));
        assert_eq!(slot2.map(|c| c.tracking_id()), Some(2));
        // The tracking id stays inside the axis range the device declares.
        let late = Contact { id: 0, seq: 65_536 + 5, at: (0.0, 0.0), pressure: None };
        assert_eq!(late.tracking_id(), 5);
        assert_eq!(Contact { seq: 65_535, ..late }.tracking_id(), 65_535);
    }

    #[test]
    fn pressure_maps_onto_each_devices_range() {
        // The pen's mapping, shared: Windows 0..=1024, the Linux screen 0..=4095.
        assert_eq!(crate::pen::pressure_units(0.25, 1024), 256);
        assert_eq!(crate::pen::pressure_units(1.5, 1024), 1024);
        assert_eq!(crate::pen::pressure_units(DEFAULT_PRESSURE, PRESSURE_MAX as u32), 2048);
    }

    #[test]
    fn a_frame_on_the_touch_screen_is_protocol_b() {
        let size = (1920, 1080);
        let mut contacts = Contacts::new();
        // First finger down: slot, tracking id, position, pressure, then BTN_TOUCH and the pointer at it.
        let first = Input { pressure: Some(1.0), ..input(1, (0.0, 0.0), Phase::Down) };
        let (next, steps) = contacts.plan(&[first]).unwrap();
        let events = frame_events(&steps, false, &next, size);
        let origin = crate::pen::axis_units(0.0, 1920, AXIS_MAX);
        assert_eq!(events, vec![
            (EV_ABS, ABS_MT_SLOT, 0),
            (EV_ABS, ABS_MT_TRACKING_ID, 0),
            (EV_ABS, ABS_MT_POSITION_X, origin),
            (EV_ABS, ABS_MT_POSITION_Y, crate::pen::axis_units(0.0, 1080, AXIS_MAX)),
            (EV_ABS, ABS_MT_PRESSURE, PRESSURE_MAX),
            (EV_KEY, BTN_TOUCH, 1),
            (EV_ABS, ABS_X, origin),
            (EV_ABS, ABS_Y, crate::pen::axis_units(0.0, 1080, AXIS_MAX)),
        ]);
        contacts = next;
        // A second finger: no BTN_TOUCH, and the pointer stays with the first.
        let (next, steps) = contacts.plan(&[input(2, (959.0, 539.0), Phase::Down)]).unwrap();
        let events = frame_events(&steps, true, &next, size);
        assert_eq!(&events[..2], &[(EV_ABS, ABS_MT_SLOT, 1), (EV_ABS, ABS_MT_TRACKING_ID, 1)]);
        assert_eq!(events[4], (EV_ABS, ABS_MT_PRESSURE, 2048));
        assert!(!events.iter().any(|event| event.1 == BTN_TOUCH));
        assert_eq!(events[events.len() - 2], (EV_ABS, ABS_X, origin));
        contacts = next;
        // The first lifts: its slot ends, and the pointer moves to the second.
        let (next, steps) = contacts.plan(&[input(1, (0.0, 0.0), Phase::Up)]).unwrap();
        let events = frame_events(&steps, true, &next, size);
        assert_eq!(events[0], (EV_ABS, ABS_MT_SLOT, 0));
        assert_eq!(events[3], (EV_ABS, ABS_MT_TRACKING_ID, -1));
        assert_eq!(events[4], (EV_ABS, ABS_X, crate::pen::axis_units(959.0, 1920, AXIS_MAX)));
        assert_eq!(events.len(), 6);
        contacts = next;
        // The last lifts: BTN_TOUCH comes up and no pointer position follows.
        let (next, steps) = contacts.plan(&[input(2, (959.0, 539.0), Phase::Up)]).unwrap();
        let events = frame_events(&steps, true, &next, size);
        assert_eq!(events.last(), Some(&(EV_KEY, BTN_TOUCH, 0)));
        assert!(next.is_empty());
    }

    #[test]
    fn contacts_stay_on_the_desktop() {
        let bounds = (-1920, 0, 1920, 1080);
        assert!(on_desktop((-1920, 0), bounds));
        assert!(on_desktop((1919, 1079), bounds));
        assert!(!on_desktop((1920, 500), bounds));
        assert!(!on_desktop((0, -1), bounds));
        assert_eq!(contact_rect((100, 100), 2, bounds), (98, 98, 102, 102));
        assert_eq!(contact_rect((-1920, 0), 2, bounds), (-1920, 0, -1918, 2));
        assert_eq!(contact_rect((1919, 1079), 2, bounds), (1917, 1077, 1919, 1079));
        assert_eq!(pixel((10.4, 10.6)), (10, 11));
        assert_eq!(pixel((-0.6, 2.5)), (-1, 3));
    }

    #[test]
    fn win32_errors_are_read_out_of_their_hresult() {
        assert_eq!(win32_code(0x8007_0005u32 as i32), 5);
        assert_eq!(win32_code(0x8007_0015u32 as i32), 21);
        assert_eq!(win32_code(0x8000_4005u32 as i32), 0x8000_4005);
        assert_eq!(win32_code(0), 0);
    }

    #[test]
    fn a_closed_uinput_is_refused_with_the_fix() {
        let denied = uinput_refusal(false, true, "Permission denied (os error 13)");
        assert!(denied.starts_with("touch_unavailable: "), "{denied}");
        assert!(denied.contains("udev rule") && denied.contains("TAG+=\"uaccess\""), "{denied}");
        assert!(uinput_refusal(true, false, "").contains("modprobe uinput"));
        assert!(uinput_refusal(false, false, "UI_DEV_CREATE: Invalid argument").contains("UI_DEV_CREATE"));
    }

    #[test]
    fn the_touch_screen_is_marked_as_the_agents_own() {
        assert!(DEVICE_NAME.contains(crate::pen::DEVICE_NAME_MARK));
    }

    #[cfg(not(any(target_os = "windows", target_os = "linux")))]
    #[test]
    fn macos_says_there_is_no_touch_and_refuses_a_frame() {
        let support = touch_supported();
        assert!(!support.supported);
        assert_eq!((support.route.as_str(), support.max_contacts), ("none", 0));
        assert!(support.reason.unwrap().starts_with("macOS has no public touch injection"));
        let error = touch_frame(vec![contact(1, 0.0, 0.0, "down", None)]).unwrap_err();
        assert!(error.reason.starts_with("touch_unsupported: "), "{}", error.reason);
        touch_release_all();
    }
}
