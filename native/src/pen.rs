//! A pen with pressure on Windows and Linux (8.0).
//!
//! macOS marks its mouse events as tablet points (`mouse.rs`). Windows and Linux have no pressure on a mouse event:
//! pressure belongs to a pen device, so `mouse_drag {pressure}` is drawn by a pen this process makes.
//!
//! - **Windows**: a synthetic pen (`CreateSyntheticPointerDevice(PT_PEN)` and `InjectSyntheticPointerInput`, Windows 10
//!   version 1809 and later), pressure 0 to 1024. Both functions are looked up in user32 at run time, so the addon
//!   still loads on a Windows without them and the call is refused by name instead. Points are taken from the top
//!   left of the virtual screen, as the function documents, and while the tip is down the last frame is repeated
//!   between the caller's events, because Windows ends an injected contact that is not refreshed.
//! - **Linux**: a virtual tablet made through `/dev/uinput` on first use and kept for the process (`ABS_X`, `ABS_Y`,
//!   `ABS_PRESSURE`, `BTN_TOOL_PEN`, `BTN_TOUCH`). It is a kernel device, so X11 and Wayland both read it through
//!   libinput. A user who may not open `/dev/uinput` gets a refusal that names the fix; nothing falls back to a mouse.
//!   On X11 the pointer is read once the pen hovers at the first point, and a pen that is not there is refused before
//!   its tip goes down.
//!
//! The same call as macOS: `mouse_pen_event(x, y, button, modifiers, phase, pressure)`, phase 0 press, 1 drag,
//! 2 release. Two things differ, because a real pen can do what macOS's marked mouse event cannot:
//!
//! - The release lifts the pen where it is and takes it out of range. macOS ends a stroke at full pressure because its
//!   synthetic pen cannot leave proximity and apps keep the last pressure they saw; here the pen leaves, so the
//!   pressure passed with a release is not used.
//! - The pen has a tip and nothing else: `button` must be `left`.
//!
//! Modifiers go down as keys at the press and come up at the release, recorded as held keys, so the emergency latch
//! releases them; the latch also lifts the pen.
//!
//! Written from the Win32 and kernel documentation on a Mac. It compiles for both targets; it has not been run on
//! Windows or Linux yet.
//!
//! The arithmetic is plain functions compiled on every platform so their tests run everywhere.

#![cfg_attr(not(any(target_os = "windows", target_os = "linux")), allow(dead_code))]

/// The name of the Linux virtual tablet. The X11 physical-input monitor leaves out devices carrying
/// [`DEVICE_NAME_MARK`], so the agent's own stroke is never read as the person taking over.
#[cfg_attr(not(any(target_os = "linux", test)), allow(dead_code))]
pub(crate) const DEVICE_NAME: &str = "computer-use-mcp pen";
pub(crate) const DEVICE_NAME_MARK: &str = "computer-use-mcp";

/// Pressure 0 to 1 in device units `0..=max`. Anything that is not a number is no pressure.
pub(crate) fn pressure_units(pressure: f64, max: u32) -> u32 {
    if !pressure.is_finite() {
        return 0;
    }
    (pressure.clamp(0.0, 1.0) * max as f64).round() as u32
}

/// A desktop coordinate on an absolute axis `0..=axis_max` that spans `size` pixels: the unit at the centre of that
/// pixel. libinput scales a unit back with `unit * size / (axis_max + 1)`, which lands inside the pixel asked for.
#[cfg_attr(not(any(target_os = "linux", test)), allow(dead_code))]
pub(crate) fn axis_units(value: f64, size: i64, axis_max: i32) -> i32 {
    if size <= 0 || !value.is_finite() {
        return 0;
    }
    let span = axis_max as f64 + 1.0;
    (((value.floor() + 0.5) * span) / size as f64).round().clamp(0.0, axis_max as f64) as i32
}

/// Units per millimetre for an axis `0..=axis_max` spanning `size` pixels, taking ten pixels to the millimetre.
/// libinput ignores a tablet whose axes have no resolution, and the same density on both axes gives the tablet the
/// desktop's own shape, so a compositor that keeps a tablet's aspect ratio maps it one to one as well.
#[cfg_attr(not(any(target_os = "linux", test)), allow(dead_code))]
pub(crate) fn axis_resolution(size: i64, axis_max: i32) -> i32 {
    if size <= 0 {
        return 1;
    }
    ((((axis_max as f64) + 1.0) * 10.0) / size as f64).round().max(1.0) as i32
}

/// Whether a low-level mouse event was promoted from a pen or touch contact: Windows marks those with
/// `MI_WP_SIGNATURE` (0xFF515700) in the upper 24 bits of the 32-bit extra info.
#[cfg_attr(not(any(target_os = "windows", test)), allow(dead_code))]
pub(crate) fn promoted_from_pointer(extra_info: usize) -> bool {
    (extra_info as u64 & 0xFFFF_FF00) == 0xFF51_5700
}

/// Whether two points are within `tolerance` pixels on both axes.
#[cfg_attr(not(any(target_os = "linux", test)), allow(dead_code))]
pub(crate) fn near(a: (i32, i32), b: (i32, i32), tolerance: i32) -> bool {
    (a.0 - b.0).abs() <= tolerance && (a.1 - b.1).abs() <= tolerance
}

/// Why `/dev/uinput` could not be opened, with what a person changes. `not_found` and `denied` come from the error
/// kind; anything else is reported as the system said it.
#[cfg_attr(not(any(target_os = "linux", test)), allow(dead_code))]
pub(crate) fn uinput_refusal(not_found: bool, denied: bool, wayland: bool, detail: &str) -> String {
    let route = if wayland {
        " The RemoteDesktop portal carries no pen, so on Wayland there is no other route."
    } else {
        " XTEST has no pressure, so on X11 there is no other route."
    };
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
    format!(
        "pen_unavailable: the pen is a virtual tablet made through /dev/uinput, and {cause}{route} Omit pressure for \
         a mouse drag."
    )
}

/// Arguments every platform checks the same way before anything is pressed.
fn check(button: &str, modifiers: &[String], phase: u32) -> Result<(), String> {
    if phase > 2 {
        return Err(format!("Invalid phase: {phase}, expected 0, 1 or 2"));
    }
    if button != "left" {
        return Err(format!(
            "pressure_unsupported: a pen stroke here is the pen's tip, so button must be left with pressure (got \
             {button}); omit pressure for a {button}-button drag"
        ));
    }
    for modifier in modifiers {
        if !matches!(modifier.as_str(), "shift" | "ctrl" | "control" | "alt" | "option" | "cmd" | "command" | "meta") {
            return Err(format!("Invalid modifier: {modifier}, expected shift, ctrl, alt or cmd"));
        }
    }
    Ok(())
}

// ── Windows: a synthetic pen ─────────────────────────────────────────────────
#[cfg(target_os = "windows")]
mod win {
    use napi_derive::napi;
    use std::ffi::c_void;
    use std::sync::atomic::{AtomicU64, Ordering};
    use std::sync::{Mutex, MutexGuard};
    use windows::core::{s, w};
    use windows::Win32::Foundation::{GetLastError, BOOL, POINT};
    use windows::Win32::System::LibraryLoader::{GetModuleHandleW, GetProcAddress};
    use windows::Win32::System::SystemInformation::GetTickCount64;
    use windows::Win32::UI::Controls::{POINTER_FEEDBACK_DEFAULT, POINTER_FEEDBACK_MODE, POINTER_TYPE_INFO};
    use windows::Win32::UI::Input::Pointer::{
        POINTER_FLAGS, POINTER_FLAG_DOWN, POINTER_FLAG_INCONTACT, POINTER_FLAG_INRANGE, POINTER_FLAG_UP,
        POINTER_FLAG_UPDATE, POINTER_INFO, POINTER_PEN_INFO,
    };
    use windows::Win32::UI::WindowsAndMessaging::{
        GetSystemMetrics, PEN_MASK_NONE, PEN_MASK_PRESSURE, POINTER_INPUT_TYPE, PT_PEN, SM_XVIRTUALSCREEN,
        SM_YVIRTUALSCREEN,
    };

    /// `POINTER_PEN_INFO.pressure` runs from 0 to 1024.
    const PRESSURE_MAX: u32 = 1024;
    /// ERROR_ACCESS_DENIED: the window under the pen belongs to an elevated process, or the secure desktop is up.
    const ERROR_ACCESS_DENIED: u32 = 5;
    /// How long after an injected pen frame a pen-promoted mouse event is taken to be the agent's own.
    const OWN_EVENT_MS: u64 = 500;
    /// Windows ends an injected contact that is not refreshed. While the tip is down and no frame has gone out for
    /// this long (a key pressed mid-stroke, a pause between waypoints), the last frame is sent again.
    const KEEP_ALIVE_MS: u64 = 40;
    /// A stroke with no press or drag from the caller for this long was abandoned (the caller died mid-stroke): the
    /// pen is lifted instead of being kept alive for ever.
    const ABANDONED_MS: u64 = 10_000;

    /// `HSYNTHETICPOINTERDEVICE CreateSyntheticPointerDevice(POINTER_INPUT_TYPE, ULONG maxCount, POINTER_FEEDBACK_MODE)`
    type CreateDevice = unsafe extern "system" fn(POINTER_INPUT_TYPE, u32, POINTER_FEEDBACK_MODE) -> *mut c_void;
    /// `BOOL InjectSyntheticPointerInput(HSYNTHETICPOINTERDEVICE, const POINTER_TYPE_INFO*, UINT32 count)`
    type InjectInput = unsafe extern "system" fn(*mut c_void, *const POINTER_TYPE_INFO, u32) -> BOOL;

    /// The pen device, made on the first stroke and kept for the process (Windows frees it when the process ends).
    struct Pen {
        inject: InjectInput,
        /// The `HSYNTHETICPOINTERDEVICE`, kept as an integer so the state can sit in a static.
        device: usize,
        down: bool,
        /// Where the tip is, in screen coordinates, and how hard it presses: what a keep-alive frame repeats.
        at: (i32, i32),
        pressure: u32,
        /// Counts strokes, so a keep-alive thread ends with the stroke it was started for.
        stroke: u64,
        /// When the caller last pressed or dragged (GetTickCount64).
        touched: u64,
    }

    static PEN: Mutex<Option<Pen>> = Mutex::new(None);
    static LAST_FRAME_TICK: AtomicU64 = AtomicU64::new(0);

    fn now() -> u64 {
        unsafe { GetTickCount64() }
    }

    fn pen() -> MutexGuard<'static, Option<Pen>> {
        PEN.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    fn create() -> napi::Result<Pen> {
        crate::dpi::ensure();
        unsafe {
            // user32 is already loaded (this addon imports from it); the two functions are asked for by name because
            // a static import would stop the whole addon loading on a Windows older than 1809.
            let user32 = GetModuleHandleW(w!("user32.dll"))
                .map_err(|error| napi::Error::from_reason(format!("pen_unavailable: user32.dll is not loaded ({error})")))?;
            let (Some(create), Some(inject)) = (
                GetProcAddress(user32, s!("CreateSyntheticPointerDevice")),
                GetProcAddress(user32, s!("InjectSyntheticPointerInput")),
            ) else {
                return Err(napi::Error::from_reason(
                    "pen_unavailable: this Windows has no synthetic pen (CreateSyntheticPointerDevice needs Windows 10 \
                     version 1809 or later). Omit pressure for a mouse drag.",
                ));
            };
            let create: CreateDevice = std::mem::transmute(create);
            let inject: InjectInput = std::mem::transmute(inject);
            let device = create(PT_PEN, 1, POINTER_FEEDBACK_DEFAULT);
            if device.is_null() {
                let code = GetLastError().0;
                return Err(napi::Error::from_reason(format!(
                    "pen_unavailable: Windows did not create a synthetic pen (error {code}). Omit pressure for a mouse \
                     drag."
                )));
            }
            Ok(Pen { inject, device: device as usize, down: false, at: (0, 0), pressure: 0, stroke: 0, touched: 0 })
        }
    }

    /// One pen frame at a screen point (physical pixels when the process is per-monitor DPI aware, as `dpi::ensure`
    /// makes it). The error is `GetLastError`.
    ///
    /// `InjectSyntheticPointerInput` documents `ptPixelLocation` as "relative to top left of the virtual screen", not
    /// as a screen coordinate: the two differ when a monitor sits left of or above the primary one, where screen
    /// coordinates go negative. So the virtual screen's origin is taken off here.
    fn frame(pen: &Pen, at: (i32, i32), flags: POINTER_FLAGS, pressure: u32) -> Result<(), u32> {
        crate::dpi::ensure();
        let in_contact = flags.0 & POINTER_FLAG_INCONTACT.0 != 0;
        let (left, top) = unsafe { (GetSystemMetrics(SM_XVIRTUALSCREEN), GetSystemMetrics(SM_YVIRTUALSCREEN)) };
        // Zeroed first: the union is as large as its touch member, and no byte of it should go to the system unset.
        let mut info = POINTER_TYPE_INFO::default();
        info.r#type = PT_PEN;
        info.Anonymous.penInfo = POINTER_PEN_INFO {
            pointerInfo: POINTER_INFO {
                pointerType: PT_PEN,
                pointerId: 0,
                pointerFlags: flags,
                ptPixelLocation: POINT { x: at.0 - left, y: at.1 - top },
                ..Default::default()
            },
            // Pressure is a property of a tip that touches; a hovering or lifting pen reports none.
            penMask: if in_contact { PEN_MASK_PRESSURE } else { PEN_MASK_NONE },
            pressure: if in_contact { pressure } else { 0 },
            ..Default::default()
        };
        LAST_FRAME_TICK.store(now(), Ordering::Release);
        unsafe {
            if (pen.inject)(pen.device as *mut c_void, &info, 1).as_bool() {
                Ok(())
            } else {
                Err(GetLastError().0)
            }
        }
    }

    /// Repeat the last frame while the tip stays down and the caller is between events, until the stroke ends.
    fn keep_alive(stroke: u64) {
        let _ = std::thread::Builder::new().name("computer-use-pen-keep-alive".into()).spawn(move || loop {
            std::thread::sleep(std::time::Duration::from_millis(KEEP_ALIVE_MS));
            let mut guard = pen();
            let Some(pen) = guard.as_mut().filter(|pen| pen.down && pen.stroke == stroke) else { return };
            let tick = now();
            if tick.saturating_sub(pen.touched) >= ABANDONED_MS {
                let _ = lift_pen(pen);
                return;
            }
            if tick.saturating_sub(LAST_FRAME_TICK.load(Ordering::Acquire)) >= KEEP_ALIVE_MS {
                let _ = frame(
                    pen,
                    pen.at,
                    POINTER_FLAG_INRANGE | POINTER_FLAG_INCONTACT | POINTER_FLAG_UPDATE,
                    pen.pressure,
                );
            }
        });
    }

    fn refused(code: u32) -> napi::Error {
        if code == ERROR_ACCESS_DENIED {
            napi::Error::from_reason(
                "input_blocked: Windows refused the pen input (access denied). The window under the pen may belong to \
                 an elevated (administrator) process, or the lock screen or a UAC prompt is up.",
            )
        } else {
            napi::Error::from_reason(format!(
                "pen_unavailable: Windows did not accept the pen input (InjectSyntheticPointerInput, error {code})."
            ))
        }
    }

    fn lift_pen(pen: &mut Pen) -> Result<(), u32> {
        if !pen.down {
            return Ok(());
        }
        pen.down = false;
        // POINTER_FLAG_UP without INRANGE: the tip comes up and the pen leaves range in one frame.
        frame(pen, pen.at, POINTER_FLAG_UP, 0)
    }

    fn press(at: (i32, i32), modifiers: &[String], pressure: u32) -> napi::Result<()> {
        crate::activity::ensure_not_emergency_stopped()?;
        let mut guard = pen();
        if guard.is_none() {
            *guard = Some(create()?);
        }
        let Some(pen) = guard.as_mut() else { return Ok(()) };
        // A stroke an earlier failure left down ends before a new one starts.
        let _ = lift_pen(pen);
        if !modifiers.is_empty() {
            crate::keyboard::key_down(modifiers.to_vec())?;
        }
        // Into range first, as a pen arrives, then the tip goes down. If the hover frame is refused the contact frame
        // still decides the outcome.
        let _ = frame(pen, at, POINTER_FLAG_INRANGE | POINTER_FLAG_UPDATE, 0);
        match frame(pen, at, POINTER_FLAG_INRANGE | POINTER_FLAG_INCONTACT | POINTER_FLAG_DOWN, pressure) {
            Ok(()) => {
                pen.down = true;
                pen.at = at;
                pen.pressure = pressure;
                pen.stroke += 1;
                pen.touched = now();
                keep_alive(pen.stroke);
                Ok(())
            }
            Err(code) => {
                // Out of range again, and the modifiers come up: a failed press leaves nothing held.
                let _ = frame(pen, at, POINTER_FLAG_UPDATE, 0);
                if !modifiers.is_empty() {
                    let _ = crate::keyboard::key_up(modifiers.to_vec());
                }
                Err(refused(code))
            }
        }
    }

    fn drag(at: (i32, i32), pressure: u32) -> napi::Result<()> {
        crate::activity::ensure_not_emergency_stopped()?;
        let mut guard = pen();
        let Some(pen) = guard.as_mut().filter(|pen| pen.down) else {
            return Err(napi::Error::from_reason("pen_unavailable: the pen is not down (the stroke was stopped or never began)"));
        };
        frame(pen, at, POINTER_FLAG_INRANGE | POINTER_FLAG_INCONTACT | POINTER_FLAG_UPDATE, pressure).map_err(refused)?;
        pen.at = at;
        pen.pressure = pressure;
        pen.touched = now();
        Ok(())
    }

    /// Never refused by the latch: a release always goes out.
    fn release(modifiers: &[String]) -> napi::Result<()> {
        let lifted = pen().as_mut().map(lift_pen).unwrap_or(Ok(()));
        if !modifiers.is_empty() {
            let _ = crate::keyboard::key_up(modifiers.to_vec());
        }
        lifted.map_err(refused)
    }

    /// Lift the pen if it is down. Runs on the emergency latch's own thread.
    pub(crate) fn lift() {
        if let Some(pen) = pen().as_mut() {
            let _ = lift_pen(pen);
        }
    }

    /// Whether this process injected a pen frame within the last half second: a pen-promoted mouse event in that time
    /// is the agent's own stroke, not the person's hand.
    pub(crate) fn recently_injected() -> bool {
        let last = LAST_FRAME_TICK.load(Ordering::Acquire);
        last != 0 && now().saturating_sub(last) < OWN_EVENT_MS
    }

    /// 8.0: one event of a pen stroke: `phase` 0 press, 1 drag, 2 release, with the pen's pressure (0 to 1). The
    /// release lifts the pen where it is and takes it out of range; its coordinates and pressure are not used.
    #[napi]
    pub fn mouse_pen_event(
        x: f64,
        y: f64,
        button: String,
        modifiers: Vec<String>,
        phase: u32,
        pressure: f64,
    ) -> napi::Result<()> {
        super::check(&button, &modifiers, phase).map_err(napi::Error::from_reason)?;
        let at = (x.round() as i32, y.round() as i32);
        let units = super::pressure_units(pressure, PRESSURE_MAX);
        match phase {
            0 => press(at, &modifiers, units),
            1 => drag(at, units),
            _ => release(&modifiers),
        }
    }
}

// ── Linux: a virtual tablet through /dev/uinput ──────────────────────────────
#[cfg(target_os = "linux")]
mod linux {
    use napi_derive::napi;
    use std::fs::{File, OpenOptions};
    use std::io::{Error, ErrorKind};
    use std::os::fd::AsRawFd;
    use std::sync::{Mutex, MutexGuard};
    use std::time::Duration;

    // linux/input-event-codes.h
    const EV_SYN: u16 = 0x00;
    const EV_KEY: u16 = 0x01;
    const EV_ABS: u16 = 0x03;
    const SYN_REPORT: u16 = 0x00;
    const ABS_X: u16 = 0x00;
    const ABS_Y: u16 = 0x01;
    const ABS_PRESSURE: u16 = 0x18;
    const BTN_TOOL_PEN: u16 = 0x140;
    const BTN_TOUCH: u16 = 0x14a;
    const BTN_STYLUS: u16 = 0x14b;
    /// An external tablet, not a screen one: compositors map it to the whole desktop unless the person chose a monitor.
    const INPUT_PROP_POINTER: u16 = 0x00;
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

    /// Both position axes run 0..=65535 over the whole desktop, whatever its size, so a resolution change needs no
    /// new device: each stroke scales its points by the desktop's size at that moment.
    const AXIS_MAX: i32 = 65_535;
    const PRESSURE_MAX: i32 = 4_095;
    /// A vendor id of our own (the macOS pen's device id), so no tablet database takes the pen for a real model.
    const VENDOR: u16 = 0x7a11;
    const PRODUCT: u16 = 0x0001;
    /// After the device is made, udev announces it and the X server or compositor opens it; events written before
    /// that are lost.
    const SETTLE_AFTER_CREATE: Duration = Duration::from_millis(800);
    /// How close the X pointer must be to the point asked for once the pen hovers there.
    const ARRIVAL_TOLERANCE: i32 = 3;

    struct Tablet {
        file: File,
        down: bool,
        /// The desktop's size when the current stroke began.
        size: (i64, i64),
        /// Where the tip is, in axis units.
        at: (i32, i32),
    }

    static TABLET: Mutex<Option<Tablet>> = Mutex::new(None);

    // The name must leave room for its terminating NUL in `uinput_setup.name`.
    const _: () = assert!(crate::pen::DEVICE_NAME.len() < libc::UINPUT_MAX_NAME_SIZE);

    fn tablet() -> MutexGuard<'static, Option<Tablet>> {
        TABLET.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    fn open() -> Result<File, String> {
        let wayland = crate::linux_desktop::is_wayland();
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
            wayland,
            &error.to_string(),
        ))
    }

    fn setup_failed(step: &str) -> String {
        super::uinput_refusal(false, false, crate::linux_desktop::is_wayland(), &format!("{step}: {}", Error::last_os_error()))
    }

    /// Make the tablet: declare what it reports, describe it, give each axis its range, create it.
    fn create(size: (i64, i64)) -> Result<File, String> {
        let file = open()?;
        let fd = file.as_raw_fd();
        let set = |request: libc::Ioctl, bit: u16, step: &str| -> Result<(), String> {
            // The UI_SET_*BIT requests take the bit by value. The kernel reads the whole argument word, so it is passed
            // at that width.
            if unsafe { libc::ioctl(fd, request, bit as libc::c_ulong) } < 0 {
                Err(setup_failed(step))
            } else {
                Ok(())
            }
        };
        set(UI_SET_EVBIT, EV_KEY, "UI_SET_EVBIT EV_KEY")?;
        for key in [BTN_TOOL_PEN, BTN_TOUCH, BTN_STYLUS] {
            set(UI_SET_KEYBIT, key, "UI_SET_KEYBIT")?;
        }
        set(UI_SET_EVBIT, EV_ABS, "UI_SET_EVBIT EV_ABS")?;
        for axis in [ABS_X, ABS_Y, ABS_PRESSURE] {
            set(UI_SET_ABSBIT, axis, "UI_SET_ABSBIT")?;
        }
        set(UI_SET_PROPBIT, INPUT_PROP_POINTER, "UI_SET_PROPBIT")?;

        // UI_DEV_SETUP and UI_ABS_SETUP (Linux 4.5) rather than the older write of uinput_user_dev, which cannot carry
        // an axis resolution: libinput ignores a tablet without one.
        let mut setup: libc::uinput_setup = unsafe { std::mem::zeroed() };
        setup.id.bustype = BUS_VIRTUAL;
        setup.id.vendor = VENDOR;
        setup.id.product = PRODUCT;
        setup.id.version = 1;
        // The name is shorter than the field, which stays NUL-terminated.
        for (slot, byte) in setup.name.iter_mut().zip(super::DEVICE_NAME.bytes()) {
            *slot = byte as libc::c_char;
        }
        if unsafe { libc::ioctl(fd, UI_DEV_SETUP, &setup as *const libc::uinput_setup) } < 0 {
            return Err(setup_failed("UI_DEV_SETUP"));
        }
        for (code, maximum, resolution) in [
            (ABS_X, AXIS_MAX, super::axis_resolution(size.0, AXIS_MAX)),
            (ABS_Y, AXIS_MAX, super::axis_resolution(size.1, AXIS_MAX)),
            (ABS_PRESSURE, PRESSURE_MAX, 0),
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
        // Closing the file (when the process ends) destroys the device.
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
            Err(napi::Error::from_reason(format!("pen_unavailable: writing to the virtual tablet failed ({error})")))
        } else if written as usize != bytes {
            Err(napi::Error::from_reason("pen_unavailable: the virtual tablet took only part of a frame"))
        } else {
            Ok(())
        }
    }

    fn units(tablet: &Tablet, x: f64, y: f64) -> (i32, i32) {
        (super::axis_units(x, tablet.size.0, AXIS_MAX), super::axis_units(y, tablet.size.1, AXIS_MAX))
    }

    /// Bring the pen into range over a point, tip up. Pressure is zero in this frame: libinput takes pressure seen as
    /// a pen arrives for a worn tip's offset. The second frame moves one unit (a thirtieth of a pixel), so a position
    /// event follows the arrival even when the kernel dropped the first as unchanged from the last stroke.
    fn hover(tablet: &Tablet, at: (i32, i32)) -> napi::Result<()> {
        let beside = if at.0 < AXIS_MAX { at.0 + 1 } else { at.0 - 1 };
        emit(&tablet.file, &[
            (EV_ABS, ABS_X, beside),
            (EV_ABS, ABS_Y, at.1),
            (EV_ABS, ABS_PRESSURE, 0),
            (EV_KEY, BTN_TOOL_PEN, 1),
        ])?;
        emit(&tablet.file, &[(EV_ABS, ABS_X, at.0)])
    }

    fn leave(tablet: &Tablet) -> napi::Result<()> {
        emit(&tablet.file, &[(EV_KEY, BTN_TOOL_PEN, 0)])
    }

    /// Tip up, then out of range. libinput reads the tip from the pressure when a tablet has one, so the pressure goes
    /// to zero in the same frame as BTN_TOUCH.
    ///
    /// Before the tip comes up the pen rests on its last point for four frames, one unit apart (a thirtieth of a
    /// pixel; the kernel drops a frame that repeats the last values). libinput reports a tablet's position as the
    /// mean of its last four samples, so a stroke lifted straight after its last move would end a step and a half
    /// short of where it was asked to end.
    fn lift_tablet(tablet: &mut Tablet) -> napi::Result<()> {
        if !tablet.down {
            return Ok(());
        }
        tablet.down = false;
        let beside = if tablet.at.0 < AXIS_MAX { tablet.at.0 + 1 } else { tablet.at.0 - 1 };
        for x in [beside, tablet.at.0, beside, tablet.at.0] {
            let _ = emit(&tablet.file, &[(EV_ABS, ABS_X, x)]);
        }
        let up = emit(&tablet.file, &[(EV_ABS, ABS_PRESSURE, 0), (EV_KEY, BTN_TOUCH, 0)]);
        let out = leave(tablet);
        up.and(out)
    }

    /// On X11 the pen moves the pointer, so before the tip goes down the pointer says whether the pen is where it was
    /// asked to be. It is not when the server reads no kernel devices (Xvfb, XRDP, VNC), when the tablet is mapped to
    /// one monitor of several, or when a transformation is set: then nothing is drawn and the refusal says where the
    /// pen went. Wayland gives no program the pointer position, so there the stroke goes ahead unchecked.
    fn arrive(tablet: &Tablet, x: f64, y: f64, at: (i32, i32)) -> napi::Result<()> {
        if crate::linux_desktop::is_wayland() {
            std::thread::sleep(Duration::from_millis(20));
            return Ok(());
        }
        let wanted = (x.round() as i32, y.round() as i32);
        let mut seen = None;
        for attempt in 0..2 {
            if attempt > 0 {
                // Out and in again, in case the server was still opening the device when the first frames went by.
                leave(tablet)?;
                std::thread::sleep(Duration::from_millis(300));
                hover(tablet, at)?;
            }
            for _ in 0..20 {
                std::thread::sleep(Duration::from_millis(20));
                match crate::mouse::x_pointer_position() {
                    // No X display to ask: nothing to compare with.
                    None => return Ok(()),
                    Some(pointer) if super::near(pointer, wanted, ARRIVAL_TOLERANCE) => return Ok(()),
                    Some(pointer) => seen = Some(pointer),
                }
            }
        }
        let _ = leave(tablet);
        let (px, py) = seen.unwrap_or((-1, -1));
        Err(napi::Error::from_reason(format!(
            "pen_misplaced: the pen was sent to ({}, {}) and the pointer is at ({px}, {py}), so nothing was drawn. The X \
             server may not read kernel input devices (Xvfb, XRDP and VNC servers do not), or the tablet \"{}\" is \
             mapped to one monitor or carries a transformation (xinput list-props).",
            wanted.0,
            wanted.1,
            super::DEVICE_NAME
        )))
    }

    fn press(x: f64, y: f64, modifiers: &[String], pressure: i32) -> napi::Result<()> {
        crate::activity::ensure_not_emergency_stopped()?;
        let size = crate::display::desktop_size().ok_or_else(|| {
            napi::Error::from_reason(
                "pen_unavailable: the desktop's size could not be read, so a pen position cannot be placed on it",
            )
        })?;
        let mut guard = tablet();
        if guard.is_none() {
            let file = create(size).map_err(napi::Error::from_reason)?;
            *guard = Some(Tablet { file, down: false, size, at: (0, 0) });
            std::thread::sleep(SETTLE_AFTER_CREATE);
        }
        let Some(tablet) = guard.as_mut() else { return Ok(()) };
        // A stroke an earlier failure left down ends before a new one starts.
        let _ = lift_tablet(tablet);
        tablet.size = size;
        if !modifiers.is_empty() {
            crate::keyboard::key_down(modifiers.to_vec())?;
        }
        let at = units(tablet, x, y);
        let result = hover(tablet, at)
            .and_then(|()| arrive(tablet, x, y, at))
            .and_then(|()| emit(&tablet.file, &[(EV_ABS, ABS_PRESSURE, pressure), (EV_KEY, BTN_TOUCH, 1)]));
        match result {
            Ok(()) => {
                tablet.down = true;
                tablet.at = at;
                Ok(())
            }
            Err(error) => {
                // Out of range again, and the modifiers come up: a failed press leaves nothing held.
                let _ = leave(tablet);
                if !modifiers.is_empty() {
                    let _ = crate::keyboard::key_up(modifiers.to_vec());
                }
                Err(error)
            }
        }
    }

    fn drag(x: f64, y: f64, pressure: i32) -> napi::Result<()> {
        crate::activity::ensure_not_emergency_stopped()?;
        let mut guard = tablet();
        let Some(tablet) = guard.as_mut().filter(|tablet| tablet.down) else {
            return Err(napi::Error::from_reason("pen_unavailable: the pen is not down (the stroke was stopped or never began)"));
        };
        let at = units(tablet, x, y);
        emit(&tablet.file, &[(EV_ABS, ABS_X, at.0), (EV_ABS, ABS_Y, at.1), (EV_ABS, ABS_PRESSURE, pressure)])?;
        tablet.at = at;
        Ok(())
    }

    /// Never refused by the latch: a release always goes out.
    fn release(modifiers: &[String]) -> napi::Result<()> {
        let lifted = tablet().as_mut().map(lift_tablet).unwrap_or(Ok(()));
        if !modifiers.is_empty() {
            let _ = crate::keyboard::key_up(modifiers.to_vec());
        }
        lifted
    }

    /// Lift the pen if it is down. Runs on the emergency latch's own thread.
    pub(crate) fn lift() {
        if let Some(tablet) = tablet().as_mut() {
            let _ = lift_tablet(tablet);
        }
    }

    /// 8.0: one event of a pen stroke: `phase` 0 press, 1 drag, 2 release, with the pen's pressure (0 to 1). The
    /// release lifts the pen where it is and takes it out of range; its coordinates and pressure are not used.
    #[napi]
    pub fn mouse_pen_event(
        x: f64,
        y: f64,
        button: String,
        modifiers: Vec<String>,
        phase: u32,
        pressure: f64,
    ) -> napi::Result<()> {
        super::check(&button, &modifiers, phase).map_err(napi::Error::from_reason)?;
        let units = super::pressure_units(pressure, PRESSURE_MAX as u32) as i32;
        match phase {
            0 => press(x, y, &modifiers, units),
            1 => drag(x, y, units),
            _ => release(&modifiers),
        }
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        #[test]
        fn uinput_requests_match_the_kernel_header() {
            // linux/uinput.h on the generic ioctl encoding (x86, arm, riscv); libc encodes the other architectures.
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
            assert_eq!(std::mem::size_of::<libc::uinput_setup>(), 92);
            assert_eq!(std::mem::size_of::<libc::uinput_abs_setup>(), 28);
        }
    }
}

#[cfg(target_os = "windows")]
pub(crate) use win::{lift, recently_injected};

#[cfg(target_os = "linux")]
pub(crate) use linux::lift;

#[cfg(test)]
mod tests {
    use super::{axis_resolution, axis_units, check, near, pressure_units, promoted_from_pointer, uinput_refusal};

    #[test]
    fn pressure_maps_onto_the_device_range() {
        assert_eq!(pressure_units(0.0, 1024), 0);
        assert_eq!(pressure_units(0.5, 1024), 512);
        assert_eq!(pressure_units(1.0, 1024), 1024);
        assert_eq!(pressure_units(1.0, 4095), 4095);
        // Out of range clamps, and a value that is not a number is no pressure.
        assert_eq!(pressure_units(7.0, 1024), 1024);
        assert_eq!(pressure_units(-1.0, 1024), 0);
        assert_eq!(pressure_units(f64::NAN, 1024), 0);
    }

    #[test]
    fn an_axis_unit_scales_back_into_the_pixel_asked_for() {
        // libinput: unit * size / (max + 1); the X server and Mutter take the pixel that falls in.
        for size in [800i64, 1280, 1366, 1920, 2560, 3840, 5760, 7680] {
            for pixel in [0, 1, 2, size / 3, size / 2, size - 2, size - 1] {
                let unit = axis_units(pixel as f64, size, 65_535);
                assert!((0..=65_535).contains(&unit), "size {size} pixel {pixel} unit {unit}");
                let back = (unit as f64 * size as f64 / 65_536.0).floor() as i64;
                assert_eq!(back, pixel, "size {size} pixel {pixel}");
            }
        }
        // Off the desktop clamps to its edge; no desktop and no number are the origin.
        assert_eq!(axis_units(-50.0, 1920, 65_535), 0);
        assert_eq!(axis_units(99_999.0, 1920, 65_535), 65_535);
        assert_eq!(axis_units(10.0, 0, 65_535), 0);
        assert_eq!(axis_units(f64::NAN, 1920, 65_535), 0);
    }

    #[test]
    fn both_axes_get_the_same_density_so_the_tablet_has_the_desktops_shape() {
        // 65536 units over 1920 px at 10 px/mm is 192 mm: 341 units per mm.
        assert_eq!(axis_resolution(1920, 65_535), 341);
        assert_eq!(axis_resolution(1080, 65_535), 607);
        let (w, h) = (65_536.0 / axis_resolution(1920, 65_535) as f64, 65_536.0 / axis_resolution(1080, 65_535) as f64);
        assert!((w / h - 1920.0 / 1080.0).abs() < 0.01, "{w} x {h} mm");
        // Never zero: libinput ignores a tablet whose axes have no resolution.
        assert_eq!(axis_resolution(0, 65_535), 1);
        assert!(axis_resolution(10_000_000, 65_535) >= 1);
    }

    #[test]
    fn pen_promoted_mouse_events_are_recognised_by_their_signature() {
        assert!(promoted_from_pointer(0xFF51_5700));
        assert!(promoted_from_pointer(0xFF51_5780)); // touch sets bit 7; the low byte is not part of the signature
        assert!(promoted_from_pointer(0xFF51_57FF));
        assert!(!promoted_from_pointer(0));
        assert!(!promoted_from_pointer(0xFF51_5600));
        assert!(!promoted_from_pointer(0x1234_5678));
    }

    #[test]
    fn near_is_within_the_tolerance_on_both_axes() {
        assert!(near((100, 100), (102, 97), 3));
        assert!(!near((100, 100), (104, 100), 3));
        assert!(!near((100, 100), (100, 96), 3));
    }

    #[test]
    fn a_closed_uinput_is_refused_with_the_fix() {
        let denied = uinput_refusal(false, true, true, "Permission denied (os error 13)");
        assert!(denied.starts_with("pen_unavailable: "), "{denied}");
        assert!(denied.contains("udev rule") && denied.contains("TAG+=\"uaccess\""), "{denied}");
        assert!(denied.contains("Wayland") && denied.contains("Omit pressure"), "{denied}");
        let missing = uinput_refusal(true, false, false, "No such file or directory (os error 2)");
        assert!(missing.contains("modprobe uinput") && missing.contains("X11"), "{missing}");
        let other = uinput_refusal(false, false, false, "UI_DEV_CREATE: Invalid argument (os error 22)");
        assert!(other.contains("UI_DEV_CREATE: Invalid argument"), "{other}");
    }

    #[test]
    fn only_the_tip_and_the_four_modifiers_are_accepted() {
        let none: Vec<String> = Vec::new();
        assert!(check("left", &none, 0).is_ok());
        assert!(check("left", &["shift".to_string(), "ctrl".to_string()], 2).is_ok());
        assert!(check("right", &none, 0).unwrap_err().starts_with("pressure_unsupported: "));
        assert!(check("left", &["hyper".to_string()], 0).unwrap_err().starts_with("Invalid modifier"));
        assert!(check("left", &none, 3).unwrap_err().starts_with("Invalid phase"));
    }
}
