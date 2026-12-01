//! macOS: the Accessibility (AX) API reads the screen as text, CGEvent clicks and types.
//! No screenshots, so no Screen Recording permission. Nothing read here is stored or logged.

use crate::policy::{Action, AppInfo, Dir, Front, KeyName, KeyPress, Mods, RawNode};
use accessibility_sys::*;
use core_foundation::array::{CFArray, CFArrayGetCount, CFArrayGetValueAtIndex, CFArrayRef};
use core_foundation::base::{CFGetTypeID, CFRelease, CFRetain, CFType, CFTypeRef, TCFType};
use core_foundation::boolean::CFBoolean;
use core_foundation::number::CFNumber;
use core_foundation::string::CFString;
use core_graphics::event::{CGEvent, CGEventFlags, CGEventTapLocation, CGEventType, CGMouseButton, ScrollEventUnit};
use core_graphics::event_source::{CGEventSource, CGEventSourceStateID};
use core_graphics::geometry::{CGPoint, CGSize};
use objc2::rc::autoreleasepool;
use objc2_app_kit::{NSRunningApplication, NSWorkspace};
use std::ffi::c_void;
use std::process::Command;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::thread::sleep;
use std::time::{Duration, Instant};

type Res<T> = Result<T, &'static str>;

// ---------------------------------------------------------------- small AX helpers

/// An owned accessibility element.
struct Ax(AXUIElementRef);
unsafe impl Send for Ax {}
impl Drop for Ax {
    fn drop(&mut self) {
        unsafe { CFRelease(self.0 as CFTypeRef) }
    }
}
impl Clone for Ax {
    fn clone(&self) -> Self {
        unsafe { CFRetain(self.0 as CFTypeRef) };
        Ax(self.0)
    }
}

fn attr(el: AXUIElementRef, name: &'static str) -> Option<CFType> {
    let key = CFString::from_static_string(name);
    let mut value: CFTypeRef = std::ptr::null();
    let err = unsafe { AXUIElementCopyAttributeValue(el, key.as_concrete_TypeRef(), &mut value) };
    if err != kAXErrorSuccess || value.is_null() {
        return None;
    }
    Some(unsafe { CFType::wrap_under_create_rule(value) })
}

fn is_element(v: &CFType) -> bool {
    unsafe { CFGetTypeID(v.as_CFTypeRef()) == AXUIElementGetTypeID() }
}

fn attr_el(el: AXUIElementRef, name: &'static str) -> Option<Ax> {
    let v = attr(el, name)?;
    if !is_element(&v) {
        return None;
    }
    let raw = v.as_CFTypeRef() as AXUIElementRef;
    unsafe { CFRetain(raw as CFTypeRef) };
    Some(Ax(raw))
}

fn string(v: &Option<CFType>) -> String {
    v.as_ref().and_then(|v| v.downcast::<CFString>()).map(|s| s.to_string()).unwrap_or_default()
}

fn string_or_number(v: &Option<CFType>) -> String {
    let Some(v) = v else { return String::new() };
    if let Some(s) = v.downcast::<CFString>() {
        return s.to_string();
    }
    if let Some(n) = v.downcast::<CFNumber>() {
        if let Some(i) = n.to_i64() {
            return i.to_string();
        }
        if let Some(f) = n.to_f64() {
            return format!("{f:.2}");
        }
    }
    String::new()
}

fn boolean(v: &Option<CFType>, default: bool) -> bool {
    v.as_ref().and_then(|v| v.downcast::<CFBoolean>()).map(bool::from).unwrap_or(default)
}

fn number(v: &Option<CFType>) -> Option<i64> {
    v.as_ref().and_then(|v| v.downcast::<CFNumber>()).and_then(|n| n.to_i64())
}

fn ax_value<T: Default>(v: &Option<CFType>, kind: AXValueType) -> Option<T> {
    let v = v.as_ref()?;
    if unsafe { CFGetTypeID(v.as_CFTypeRef()) != AXValueGetTypeID() } {
        return None;
    }
    let mut out = T::default();
    let ok = unsafe { AXValueGetValue(v.as_CFTypeRef() as AXValueRef, kind, &mut out as *mut T as *mut c_void) };
    ok.then_some(out)
}

fn children(v: &Option<CFType>) -> Vec<Ax> {
    let Some(arr) = v.as_ref().and_then(|v| v.downcast::<CFArray>()) else { return Vec::new() };
    let raw: CFArrayRef = arr.as_concrete_TypeRef();
    let count = unsafe { CFArrayGetCount(raw) };
    let mut out = Vec::with_capacity(count as usize);
    for i in 0..count {
        let item = unsafe { CFArrayGetValueAtIndex(raw, i) };
        if item.is_null() || unsafe { CFGetTypeID(item as CFTypeRef) != AXUIElementGetTypeID() } {
            continue;
        }
        unsafe { CFRetain(item as CFTypeRef) };
        out.push(Ax(item as AXUIElementRef));
    }
    out
}

// The attributes read for every element, in one round trip.
const ATTRS: [&str; 11] = [
    "AXRole", "AXSubrole", "AXTitle", "AXValue", "AXDescription", "AXPlaceholderValue", "AXFocused", "AXEnabled", "AXPosition", "AXSize",
    "AXChildren",
];
const ROLE: usize = 0;
const SUBROLE: usize = 1;
const TITLE: usize = 2;
const VALUE: usize = 3;
const DESC: usize = 4;
const PLACEHOLDER: usize = 5;
const FOCUSED: usize = 6;
const ENABLED: usize = 7;
const POSITION: usize = 8;
const SIZE: usize = 9;
const CHILDREN: usize = 10;

fn attrs(el: AXUIElementRef, names: &CFArray<CFString>) -> Option<Vec<Option<CFType>>> {
    let mut out: CFArrayRef = std::ptr::null();
    let err = unsafe { AXUIElementCopyMultipleAttributeValues(el, names.as_concrete_TypeRef(), 0, &mut out) };
    if err != kAXErrorSuccess || out.is_null() {
        return None;
    }
    let arr: CFArray<CFType> = unsafe { CFArray::wrap_under_create_rule(out) };
    let vals: Vec<Option<CFType>> = arr
        .iter()
        .map(|v| {
            // A missing attribute comes back as an AXValue holding an error code.
            let missing = unsafe {
                CFGetTypeID(v.as_CFTypeRef()) == AXValueGetTypeID() && AXValueGetType(v.as_CFTypeRef() as AXValueRef) == kAXValueTypeAXError
            };
            if missing {
                None
            } else {
                Some(v.clone())
            }
        })
        .collect();
    (vals.len() == ATTRS.len()).then_some(vals)
}

fn role_word(role: &str, subrole: &str) -> String {
    match (role, subrole) {
        (_, "AXSecureTextField") => "field",
        (_, "AXSearchField") => "field",
        (_, "AXTabButton") => "tab",
        (_, "AXSwitch") | (_, "AXToggle") => "switch",
        ("AXStaticText", _) => "text",
        ("AXTextField", _) | ("AXTextArea", _) | ("AXComboBox", _) => "field",
        ("AXButton", _) | ("AXMenuButton", _) | ("AXPopUpButton", _) | ("AXDisclosureTriangle", _) => "button",
        ("AXCheckBox", _) => "checkbox",
        ("AXRadioButton", _) => "radio",
        ("AXLink", _) => "link",
        ("AXImage", _) => "image",
        ("AXWindow", _) | ("AXSheet", _) => "window",
        ("AXMenuItem", _) | ("AXMenuBarItem", _) => "menuitem",
        ("AXHeading", _) => "heading",
        ("AXSlider", _) => "slider",
        ("AXRow", _) => "row",
        ("AXCell", _) => "cell",
        (other, _) => return other.trim_start_matches("AX").to_lowercase(),
    }
    .to_string()
}

fn raw_node(vals: &[Option<CFType>]) -> RawNode {
    let role = string(&vals[ROLE]);
    let subrole = string(&vals[SUBROLE]);
    let enabled = boolean(&vals[ENABLED], true);
    let secure = subrole == "AXSecureTextField";
    let field = secure || subrole == "AXSearchField" || matches!(role.as_str(), "AXTextField" | "AXTextArea" | "AXComboBox");
    let toggle = matches!(role.as_str(), "AXCheckBox" | "AXRadioButton");
    let clickable = enabled
        && matches!(
            role.as_str(),
            "AXButton" | "AXMenuButton" | "AXPopUpButton" | "AXCheckBox" | "AXRadioButton" | "AXLink" | "AXMenuItem" | "AXMenuBarItem"
                | "AXDisclosureTriangle" | "AXIncrementor" | "AXColorWell" | "AXDockItem"
        );
    let title = string(&vals[TITLE]);
    let desc = string(&vals[DESC]);
    let placeholder = string(&vals[PLACEHOLDER]);
    // The text of a secure field is never even looked at.
    let value = if secure || toggle { String::new() } else { string_or_number(&vals[VALUE]) };

    let (text, hint) = if field {
        (value, [placeholder, title, desc].into_iter().find(|s| !s.is_empty()).unwrap_or_default())
    } else if toggle {
        let state = match number(&vals[VALUE]) {
            Some(0) => "off",
            Some(_) => "on",
            None => "",
        };
        (if title.is_empty() { desc } else { title }, state.to_string())
    } else {
        // A plain button's "value" is only its pressed state (0 / 1), not something to read out.
        let value = if clickable && role != "AXPopUpButton" { String::new() } else { value };
        let text = [title, value, desc.clone()].into_iter().find(|s| !s.is_empty()).unwrap_or_default();
        (text, desc)
    };

    let bounds = match (ax_value::<CGPoint>(&vals[POSITION], kAXValueTypeCGPoint), ax_value::<CGSize>(&vals[SIZE], kAXValueTypeCGSize)) {
        (Some(p), Some(s)) => [p.x.round() as i32, p.y.round() as i32, s.width.round() as i32, s.height.round() as i32],
        _ => [0; 4],
    };

    RawNode {
        role: role_word(&role, &subrole),
        text,
        hint,
        editable: field && enabled,
        clickable,
        focused: boolean(&vals[FOCUSED], false),
        secure,
        bounds,
    }
}

fn overlaps(a: [i32; 4], b: [i32; 4]) -> bool {
    a[0] < b[0] + b[2] && a[0] + a[2] > b[0] && a[1] < b[1] + b[3] && a[1] + a[3] > b[1]
}

// ---------------------------------------------------------------- the app in front

fn app_identity(pid: i32) -> (String, String) {
    autoreleasepool(|_| {
        #[allow(unused_unsafe)]
        let app = unsafe { NSRunningApplication::runningApplicationWithProcessIdentifier(pid) };
        let Some(app) = app else { return (String::new(), String::new()) };
        #[allow(unused_unsafe)]
        let id = unsafe { app.bundleIdentifier() }.map(|s| s.to_string()).unwrap_or_default();
        #[allow(unused_unsafe)]
        let name = unsafe { app.localizedName() }.map(|s| s.to_string()).unwrap_or_default();
        (id, name)
    })
}

fn focused_pid() -> Option<i32> {
    let system = Ax(unsafe { AXUIElementCreateSystemWide() });
    let app = attr_el(system.0, "AXFocusedApplication")?;
    let mut pid = 0;
    (unsafe { AXUIElementGetPid(app.0, &mut pid) } == kAXErrorSuccess).then_some(pid)
}

fn workspace_front_pid() -> Option<i32> {
    autoreleasepool(|_| {
        #[allow(unused_unsafe)]
        let app = unsafe { NSWorkspace::sharedWorkspace().frontmostApplication() }?;
        #[allow(unused_unsafe)]
        Some(unsafe { app.processIdentifier() })
    })
}

pub fn front_app() -> Option<Front> {
    let pid = focused_pid().or_else(workspace_front_pid)?;
    let (id, name) = app_identity(pid);
    Some(Front { app: AppInfo { id: id.to_lowercase(), name }, pid: pid as u32, own: pid as u32 == std::process::id() })
}

// ---------------------------------------------------------------- screen_read

/// What the last `screen_read` saw: `n` in `screen_act` is an index into this. Replaced by the next read.
/// Kept in memory only, never written anywhere.
struct Screen {
    pid: u32,
    els: Vec<Ax>,
    raw: Vec<RawNode>,
}
static SCREEN: Mutex<Option<Screen>> = Mutex::new(None);

const MAX_WALK: usize = 1500;
const MAX_DEPTH: usize = 40;

pub fn forget_screen() {
    *SCREEN.lock().unwrap() = None;
}

/// Reads the front window of the app in front as a flat list of elements, top to bottom.
/// Returns the elements and the window's frame (what counts as "visible").
pub fn read_screen(front: &Front, cancel: &AtomicBool) -> Res<(Vec<RawNode>, [i32; 4])> {
    forget_screen();
    let app = Ax(unsafe { AXUIElementCreateApplication(front.pid as i32) });
    unsafe { AXUIElementSetMessagingTimeout(app.0, 1.5) };
    let window = attr_el(app.0, "AXFocusedWindow")
        .or_else(|| attr_el(app.0, "AXMainWindow"))
        .or_else(|| children(&attr(app.0, "AXWindows")).into_iter().next());
    let Some(window) = window else { return Ok((Vec::new(), [0; 4])) };

    let names = CFArray::from_CFTypes(&ATTRS.map(CFString::from_static_string));
    let mut els = Vec::new();
    let mut raw = Vec::new();
    let mut view = [0; 4];
    let mut stack = vec![(window, 0usize)];
    while let Some((el, depth)) = stack.pop() {
        if cancel.load(Ordering::Relaxed) {
            return Err("stopped");
        }
        if raw.len() >= MAX_WALK {
            break;
        }
        let Some(vals) = attrs(el.0, &names) else { continue };
        let node = raw_node(&vals);
        if raw.is_empty() {
            view = node.bounds;
        }
        let sized = node.bounds[2] > 0 && node.bounds[3] > 0;
        // Skip whole branches that are scrolled out of the window.
        if depth < MAX_DEPTH && (!sized || overlaps(node.bounds, view)) {
            for child in children(&vals[CHILDREN]).into_iter().rev() {
                stack.push((child, depth + 1));
            }
        }
        raw.push(node);
        els.push(el);
    }
    *SCREEN.lock().unwrap() = Some(Screen { pid: front.pid, els, raw: raw.clone() });
    Ok((raw, view))
}

fn target(front: &Front, n: usize) -> Res<(Ax, RawNode)> {
    let screen = SCREEN.lock().unwrap();
    let screen = screen.as_ref().ok_or("stale")?;
    if screen.pid != front.pid {
        return Err("stale"); // another app came to the front since the last read
    }
    match (screen.els.get(n), screen.raw.get(n)) {
        (Some(el), Some(node)) => Ok((el.clone(), node.clone())),
        _ => Err("stale"),
    }
}

/// Is element `n` of the last read a password / secure field?
pub fn node_is_secure(front: &Front, n: usize) -> bool {
    target(front, n).map(|(_, node)| node.secure).unwrap_or(false)
}

fn focused_element() -> Option<Ax> {
    let system = Ax(unsafe { AXUIElementCreateSystemWide() });
    attr_el(system.0, "AXFocusedUIElement")
}

/// Is the field that has the keyboard right now a password / secure field?
pub fn focused_is_secure() -> bool {
    focused_element().is_some_and(|el| string(&attr(el.0, "AXSubrole")) == "AXSecureTextField")
}

/// Does a text box have the keyboard right now? Typed letters outside a text box would act as
/// shortcuts in whatever app is in front, so `type` refuses to run without one.
fn focused_is_text_box() -> bool {
    focused_element().is_some_and(|el| {
        matches!(string(&attr(el.0, "AXRole")).as_str(), "AXTextField" | "AXTextArea" | "AXComboBox")
            || string(&attr(el.0, "AXSubrole")) == "AXSearchField"
    })
}

// ---------------------------------------------------------------- screen_act

// Every event J.A.S.S.I makes is posted at the session level, never the HID level: see `InputWatch`.
fn source() -> Res<CGEventSource> {
    CGEventSource::new(CGEventSourceStateID::CombinedSessionState).map_err(|_| "failed")
}

fn center(b: [i32; 4]) -> Res<CGPoint> {
    if b[2] <= 0 || b[3] <= 0 {
        return Err("stale");
    }
    Ok(CGPoint::new(b[0] as f64 + b[2] as f64 / 2.0, b[1] as f64 + b[3] as f64 / 2.0))
}

fn click(at: CGPoint) -> Res<()> {
    for kind in [CGEventType::MouseMoved, CGEventType::LeftMouseDown, CGEventType::LeftMouseUp] {
        let ev = CGEvent::new_mouse_event(source()?, kind, at, CGMouseButton::Left).map_err(|_| "failed")?;
        ev.set_flags(CGEventFlags::CGEventFlagNull);
        ev.post(CGEventTapLocation::Session);
        sleep(Duration::from_millis(30));
    }
    Ok(())
}

fn perform(el: &Ax, action: &'static str) -> bool {
    let name = CFString::from_static_string(action);
    unsafe { AXUIElementPerformAction(el.0, name.as_concrete_TypeRef()) == kAXErrorSuccess }
}

fn focus(el: &Ax) -> bool {
    let key = CFString::from_static_string("AXFocused");
    unsafe { AXUIElementSetAttributeValue(el.0, key.as_concrete_TypeRef(), CFBoolean::true_value().as_CFTypeRef()) == kAXErrorSuccess }
}

fn tap(el: &Ax, node: &RawNode) -> Res<()> {
    if node.editable {
        if focus(el) {
            return Ok(());
        }
    } else if perform(el, "AXPress") {
        return Ok(());
    }
    click(center(node.bounds)?)
}

fn key_event(code: u16, down: bool, flags: CGEventFlags, text: Option<&[u16]>) -> Res<()> {
    let ev = CGEvent::new_keyboard_event(source()?, code, down).map_err(|_| "failed")?;
    ev.set_flags(flags);
    if let Some(text) = text {
        ev.set_string_from_utf16_unchecked(text);
    }
    ev.post(CGEventTapLocation::Session);
    Ok(())
}

const KEY_RETURN: u16 = 36;

fn type_text(text: &str, cancel: &AtomicBool) -> Res<()> {
    let none = CGEventFlags::CGEventFlagNull;
    for (i, line) in text.split('\n').enumerate() {
        if i > 0 {
            key_event(KEY_RETURN, true, none, None)?;
            key_event(KEY_RETURN, false, none, None)?;
            sleep(Duration::from_millis(10));
        }
        let chars: Vec<char> = line.chars().filter(|c| *c != '\r').collect();
        for chunk in chars.chunks(10) {
            if cancel.load(Ordering::Relaxed) {
                return Err("stopped");
            }
            let units: Vec<u16> = chunk.iter().collect::<String>().encode_utf16().collect();
            key_event(0, true, none, Some(&units))?;
            key_event(0, false, none, Some(&units))?;
            sleep(Duration::from_millis(12));
        }
    }
    Ok(())
}

fn key_code(key: KeyName) -> Option<u16> {
    Some(match key {
        KeyName::Enter => KEY_RETURN,
        KeyName::Tab => 48,
        KeyName::Space => 49,
        KeyName::Backspace => 51,
        KeyName::Escape => 53,
        KeyName::Delete => 117,
        KeyName::Home => 115,
        KeyName::End => 119,
        KeyName::PageUp => 116,
        KeyName::PageDown => 121,
        KeyName::Left => 123,
        KeyName::Right => 124,
        KeyName::Down => 125,
        KeyName::Up => 126,
        KeyName::Char(c) => match c.to_ascii_lowercase() {
            'a' => 0, 's' => 1, 'd' => 2, 'f' => 3, 'h' => 4, 'g' => 5, 'z' => 6, 'x' => 7, 'c' => 8, 'v' => 9, 'b' => 11, 'q' => 12,
            'w' => 13, 'e' => 14, 'r' => 15, 'y' => 16, 't' => 17, '1' => 18, '2' => 19, '3' => 20, '4' => 21, '6' => 22, '5' => 23,
            '9' => 25, '7' => 26, '8' => 28, '0' => 29, 'o' => 31, 'u' => 32, 'i' => 34, 'p' => 35, 'l' => 37, 'j' => 38, 'k' => 40,
            'n' => 45, 'm' => 46,
            _ => return None,
        },
    })
}

fn press_code(code: u16, mods: Mods) -> Res<()> {
    let mut flags = CGEventFlags::CGEventFlagNull;
    if mods.cmd {
        flags |= CGEventFlags::CGEventFlagCommand;
    }
    if mods.ctrl {
        flags |= CGEventFlags::CGEventFlagControl;
    }
    if mods.alt {
        flags |= CGEventFlags::CGEventFlagAlternate;
    }
    if mods.shift {
        flags |= CGEventFlags::CGEventFlagShift;
    }
    key_event(code, true, flags, None)?;
    sleep(Duration::from_millis(20));
    key_event(code, false, flags, None)
}

fn press(key: KeyPress) -> Res<()> {
    press_code(key_code(key.key).ok_or("bad_args")?, key.mods)
}

fn scroll(at: CGPoint, dir: Dir) -> Res<()> {
    let mv = CGEvent::new_mouse_event(source()?, CGEventType::MouseMoved, at, CGMouseButton::Left).map_err(|_| "failed")?;
    mv.post(CGEventTapLocation::Session);
    sleep(Duration::from_millis(30));
    let (dy, dx) = match dir {
        Dir::Up => (6, 0),
        Dir::Down => (-6, 0),
        Dir::Left => (0, 6),
        Dir::Right => (0, -6),
    };
    let ev = CGEvent::new_scroll_event(source()?, ScrollEventUnit::LINE, 2, dy, dx, 0).map_err(|_| "failed")?;
    ev.post(CGEventTapLocation::Session);
    Ok(())
}

/// Carries out one action. The caller has already checked the locked-app, protected-screen and
/// secure-field rules; the keyboard paths check the live focus once more right before typing.
pub fn act(front: &Front, action: &Action, cancel: &AtomicBool) -> Res<()> {
    match action {
        Action::Tap { n } => {
            let (el, node) = target(front, *n)?;
            tap(&el, &node)
        }
        Action::Type { n, text } => {
            if let Some(n) = n {
                let (el, node) = target(front, *n)?;
                if node.secure {
                    return Err("secure_field");
                }
                if !node.editable {
                    // A search bar that only opens its box when clicked: click it, then type in the box that opens.
                    if !crate::policy::looks_typeable(&node) {
                        return Err("not_editable");
                    }
                    tap(&el, &node)?;
                    sleep(Duration::from_millis(400));
                } else if !focus(&el) {
                    click(center(node.bounds)?)?;
                }
                sleep(Duration::from_millis(120));
            }
            if focused_is_secure() {
                return Err("secure_field");
            }
            if !focused_is_text_box() {
                return Err("not_editable");
            }
            type_text(text, cancel)
        }
        Action::Scroll { n, dir } => {
            let bounds = match n {
                Some(n) => target(front, *n)?.1.bounds,
                None => SCREEN.lock().unwrap().as_ref().and_then(|s| s.raw.first().map(|w| w.bounds)).ok_or("stale")?,
            };
            scroll(center(bounds)?, *dir)
        }
        Action::Key { key } => {
            if focused_is_secure() {
                return Err("secure_field");
            }
            press(*key)
        }
        // "Back" on a Mac: Command-[ (browsers, Finder, Settings-style apps).
        Action::Back => {
            if focused_is_secure() {
                return Err("secure_field");
            }
            press_code(33, Mods { cmd: true, ..Mods::default() })
        }
        // A computer has no Home button.
        Action::Home => Err("unsupported"),
        // Clicks on a screen picture are placed by ops.rs, which knows where the picture was taken.
        Action::TapAt { .. } => Err("unsupported"),
    }
}

// ---------------------------------------------------------------- the user takes over

#[link(name = "CoreGraphics", kind = "framework")]
extern "C" {
    fn CGEventSourceSecondsSinceLastEventType(state: i32, event_type: u32) -> f64;
}

/// Watches for the real mouse, trackpad or keyboard being used. It reads the hardware (HID) event
/// clock. J.A.S.S.I's own clicks and typing are posted one level above it (`CGEventTapLocation::Session`),
/// so they never count as the user; anything arriving at the hardware level does.
pub struct InputWatch {
    start: Instant,
}

impl InputWatch {
    pub fn start() -> Self {
        InputWatch { start: Instant::now() }
    }

    pub fn user_acted(&self) -> bool {
        const HID_SYSTEM_STATE: i32 = 1;
        // left / right / other mouse down, dragged, key down, modifier keys, scroll wheel. Only moving the pointer
        // doesn't count: a hand resting on the trackpad must not stop a message the user just said yes to.
        const EVENTS: [u32; 7] = [1, 3, 25, 6, 10, 12, 22];
        let since = self.start.elapsed().as_secs_f64();
        EVENTS.iter().any(|t| unsafe { CGEventSourceSecondsSinceLastEventType(HID_SYSTEM_STATE, *t) } < since)
    }
}

// ---------------------------------------------------------------- open_app

pub fn open_app(id: &str, cancel: &AtomicBool) -> Res<()> {
    let opened = Command::new("/usr/bin/open").args(["-b", id]).status().map(|s| s.success()).unwrap_or(false);
    if !opened {
        return Err("not_found");
    }
    // Wait until it is really in front, so the next screen_read sees it.
    let until = Instant::now() + Duration::from_secs(6);
    while Instant::now() < until {
        if cancel.load(Ordering::Relaxed) {
            return Err("stopped");
        }
        if front_app().is_some_and(|f| f.app.id == id.to_lowercase()) {
            break;
        }
        sleep(Duration::from_millis(100));
    }
    Ok(())
}

/// A click at a point on the screen (screen points), for tapping a spot in a screen picture.
pub fn click_at(x: i32, y: i32) -> Res<()> {
    click(CGPoint::new(x as f64, y as f64))
}

// ---------------------------------------------------------------- chat_send: a message to a chat by its name
//
// One step on the device, so it is fast (about half a second, most of it WhatsApp drawing): bring WhatsApp
// Desktop forward, search the name, open the chat only when exactly one chat has that name (or, failing that,
// exactly one starts with it), check the chat's own header says that name, put the approved words in the box,
// press Return, and check the box emptied. Uses WhatsApp's own element ids, never positions on the screen.

/// What `chat_send` found: the chat it used, whether it sent, or the names to choose from.
pub struct ChatOut {
    pub chat: String,
    pub sent: bool,
    pub options: Vec<String>,
}
/// What `chat_call` found: the chat it rang, or the names to choose from.
pub struct CallOut {
    pub chat: String,
    pub calling: bool,
    pub options: Vec<String>,
}

const WHATSAPP_BUNDLES: [&str; 2] = ["net.whatsapp.WhatsApp", "desktop.WhatsApp"];

/// Lower case, single spaces, without the invisible direction marks WhatsApp puts in its labels.
fn plain(s: &str) -> String {
    let kept: String = s.chars().filter(|c| !matches!(*c, '\u{200b}'..='\u{200f}' | '\u{202a}'..='\u{202e}' | '\u{2060}'..='\u{2069}' | '\u{feff}')).collect();
    kept.split_whitespace().collect::<Vec<_>>().join(" ").to_lowercase()
}

fn text_of(el: &Ax, name: &'static str) -> String {
    string(&attr(el.0, name))
}

/// Depth-first search for elements with this AXIdentifier (a bounded walk: WhatsApp's window has a few hundred).
fn by_id(el: &Ax, id: &str, all: bool, out: &mut Vec<Ax>, budget: &mut usize, depth: usize) {
    by_id_in(el, id, all, out, budget, depth, false)
}
/// `last_first`: look in the last children first (the chat side of WhatsApp's window, right of the chat list).
fn by_id_in(el: &Ax, id: &str, all: bool, out: &mut Vec<Ax>, budget: &mut usize, depth: usize, last_first: bool) {
    if *budget == 0 || depth > 30 || (!all && !out.is_empty()) {
        return;
    }
    *budget -= 1;
    if plain(&text_of(el, "AXIdentifier")) == plain(id) {
        out.push(el.clone());
        if !all {
            return;
        }
    }
    let mut kids = children(&attr(el.0, "AXChildren"));
    if last_first {
        kids.reverse();
    }
    for c in kids {
        by_id_in(&c, id, all, out, budget, depth + 1, last_first);
    }
}
fn first(el: &Ax, id: &str) -> Option<Ax> {
    let mut out = Vec::new();
    by_id(el, id, false, &mut out, &mut 3000, 0);
    out.pop()
}
/// The chat side: its header and its message box.
fn chat_part(el: &Ax, id: &str) -> Option<Ax> {
    let mut out = Vec::new();
    by_id_in(el, id, false, &mut out, &mut 3000, 0, true);
    out.pop()
}
fn every(el: &Ax, id: &str) -> Vec<Ax> {
    let mut out = Vec::new();
    by_id(el, id, true, &mut out, &mut 3000, 0);
    out
}

fn set_text(el: &Ax, text: &str) -> bool {
    let key = CFString::from_static_string("AXValue");
    let val = CFString::new(text);
    unsafe { AXUIElementSetAttributeValue(el.0, key.as_concrete_TypeRef(), val.as_CFTypeRef()) == kAXErrorSuccess }
}

/// Poll every few milliseconds until `f` gives an answer, `ms` runs out, or the user stops it.
fn until<T>(ms: u64, cancel: &AtomicBool, mut f: impl FnMut() -> Option<T>) -> Res<Option<T>> {
    let end = Instant::now() + Duration::from_millis(ms);
    loop {
        if cancel.load(Ordering::Relaxed) {
            return Err("stopped");
        }
        if let Some(v) = f() {
            return Ok(Some(v));
        }
        if Instant::now() >= end {
            return Ok(None);
        }
        sleep(Duration::from_millis(8));
    }
}

fn header(win: &Ax) -> String {
    chat_part(win, "NavigationBar_HeaderViewButton").map(|h| plain(&text_of(&h, "AXDescription"))).unwrap_or_default()
}

/// The element `up` levels above this one (a smaller place to look again than the whole window).
fn above(el: &Ax, up: usize) -> Option<Ax> {
    let mut at = el.clone();
    for _ in 0..up {
        at = attr_el(at.0, "AXParent")?;
    }
    Some(at)
}

/// The chat with a name, opened: its window and the name its header shows. Or, with more than one such chat, their names.
enum Opened {
    Chat { app: Ax, win: Ax, chat: String },
    Several(Vec<String>),
}

fn open_chat(to: &str, cancel: &AtomicBool) -> Res<Opened> {
    let t0 = Instant::now();
    let lap = |what: &str| if cfg!(test) { eprintln!("  {what}: {} ms", t0.elapsed().as_millis()) };
    let want = plain(to);
    if want.is_empty() {
        return Err("bad_args");
    }
    // WhatsApp forward (launched if it isn't running). macOS's own "front app" (NSWorkspace) decides: the
    // accessibility "focused app" can point at J.A.S.S.I's own banner while it is up.
    // Asked of WhatsApp itself (AXFrontmost), live: macOS's cached "front app" doesn't update inside a step, and the
    // accessibility "focused app" can point at J.A.S.S.I's own banner while it is up.
    let frontmost = |pid: i32| boolean(&attr(Ax(unsafe { AXUIElementCreateApplication(pid) }).0, "AXFrontmost"), false);
    let wa_front = || WHATSAPP_BUNDLES.iter().find_map(|b| running_pid(b)).filter(|p| frontmost(*p));
    let pid = match wa_front() {
        Some(p) => p,
        None => {
            // macOS only lets the app in front hand the front to another one ("open" from J.A.S.S.I in the background
            // is ignored when you said "Jassi" from another app). Asking WhatsApp itself to come forward always works.
            let asked = WHATSAPP_BUNDLES.iter().any(|b| {
                Command::new("/usr/bin/osascript").args(["-e", &format!("tell application id \"{b}\" to activate")]).stderr(std::process::Stdio::null()).status().map(|s| s.success()).unwrap_or(false)
            });
            if !asked && !WHATSAPP_BUNDLES.iter().any(|b| Command::new("/usr/bin/open").args(["-b", b]).status().map(|s| s.success()).unwrap_or(false)) {
                return Err("not_found");
            }
            until(5000, cancel, wa_front)?.ok_or("not_opened")?
        }
    };
    let app_el = Ax(unsafe { AXUIElementCreateApplication(pid) });
    let win = until(3000, cancel, || {
        attr_el(app_el.0, "AXFocusedWindow").or_else(|| attr_el(app_el.0, "AXMainWindow")).or_else(|| children(&attr(app_el.0, "AXWindows")).into_iter().next())
    })?
    .ok_or("not_opened")?;

    lap("window");
    // Already in that chat: no search at all.
    let mut chat = header(&win);
    if chat != want {
        // Edit ▸ Search (its menu item has the id "search"): the search box gets the keyboard. Replace what's in it.
        let menu = attr_el(app_el.0, "AXMenuBar").ok_or("failed")?;
        let file = first(&menu, "com.apple.menu.file").unwrap_or(menu);
        let item = first(&file, "search").ok_or("unsupported")?;
        if !perform(&item, "AXPress") {
            return Err("failed");
        }
        until(1500, cancel, || attr_el(app_el.0, "AXFocusedUIElement").filter(|f| plain(&text_of(f, "AXIdentifier")) == plain("TokenizedSearchBar_TextView")))?.ok_or("no_field")?;
        press_code(0, Mods { cmd: true, ..Default::default() })?; // select all: what was searched before goes
        lap("typed");
        type_text(to.trim(), cancel)?;

        // The results for the whole name: read until two reads in a row agree.
        // The results for the whole name: read until two reads 40 ms apart agree (WhatsApp redraws as it searches).
        // After the first read, only the list that holds the rows is read again, not the whole window.
        let typed = Instant::now();
        let mut last: Option<Vec<String>> = None;
        let mut list: Option<Ax> = None;
        let names = until(2500, cancel, || {
            let rows = match &list { Some(l) => every(l, "ChatListSearchView_ChatResult"), None => every(&win, "ChatListSearchView_ChatResult") };
            if list.is_none() {
                list = rows.first().and_then(|r| above(r, 3));
            }
            let now: Vec<String> = rows.iter().map(|r| text_of(r, "AXDescription")).collect();
            let same = last.as_ref() == Some(&now) && typed.elapsed() >= Duration::from_millis(120);
            last = Some(now.clone());
            if same { Some(now) } else { sleep(Duration::from_millis(40)); None }
        })?
        .unwrap_or_default();
        lap("results");
        let exact: Vec<&String> = names.iter().filter(|n| plain(n) == want).collect();
        let starts: Vec<&String> = names.iter().filter(|n| plain(n).starts_with(&(want.clone() + " "))).collect();
        let pick = match (exact.len(), starts.len()) {
            (1, _) => exact[0].clone(),
            (0, 1) => starts[0].clone(),
            (0, 0) => {
                press_code(53, Mods::default())?; // Escape: leave the search as it was
                return Err("no_chat");
            }
            _ => {
                press_code(53, Mods::default())?;
                let mut options: Vec<String> = if exact.len() > 1 { exact } else { starts }.into_iter().map(|n| n.trim().to_string()).collect();
                options.dedup();
                return Ok(Opened::Several(options));
            }
        };
        let rows = match &list { Some(l) => every(l, "ChatListSearchView_ChatResult"), None => every(&win, "ChatListSearchView_ChatResult") };
        let row = rows.into_iter().find(|r| text_of(r, "AXDescription") == pick).ok_or("stale")?;
        // Where the chat's name shows (its navigation bar): looked at again after the tap instead of the whole window.
        let bar = first(&win, "NavigationBar_HeaderViewButton").and_then(|h| above(&h, 2));
        if !perform(&row, "AXPress") {
            return Err("not_clickable");
        }
        let target = plain(&pick);
        chat = until(2500, cancel, || Some(bar.as_ref().map(header).filter(|h| !h.is_empty()).unwrap_or_else(|| header(&win))).filter(|h| *h == target))?.ok_or("stale")?;
    }

    lap("chat open");
    Ok(Opened::Chat { app: app_el, win, chat })
}

pub fn chat_send(app: &str, to: &str, text: &str, send: bool, cancel: &AtomicBool) -> Res<ChatOut> {
    let t0 = Instant::now();
    let lap = |what: &str| if cfg!(test) { eprintln!("  {what}: {} ms", t0.elapsed().as_millis()) };
    if app != "whatsapp" {
        return Err("unsupported");
    }
    if text.trim().is_empty() {
        return Err("bad_args");
    }
    let (win, chat) = match open_chat(to, cancel)? {
        Opened::Chat { win, chat, .. } => (win, chat),
        Opened::Several(options) => return Ok(ChatOut { chat: String::new(), sent: false, options }),
    };
    // The chat with that exact name is open. The box must be empty (never wipe a draft) or already hold these words.
    let boxed = until(1500, cancel, || chat_part(&win, "ChatBar_ComposerTextView"))?.ok_or("no_field")?;
    let had = text_of(&boxed, "AXValue");
    if !had.trim().is_empty() && plain(&had) != plain(text) {
        return Err("draft");
    }
    focus(&boxed);
    if plain(&had) != plain(text) && !(set_text(&boxed, text) && plain(&text_of(&boxed, "AXValue")) == plain(text)) {
        type_text(text, cancel)?;
    }
    if plain(&text_of(&boxed, "AXValue")) != plain(text) {
        return Err("not_editable");
    }
    let name = chat_part(&win, "NavigationBar_HeaderViewButton").map(|h| text_of(&h, "AXDescription").replace(|c: char| matches!(c, '\u{200b}'..='\u{200f}'), "").trim().to_string()).unwrap_or(chat);
    lap("text in box");
    if !send {
        return Ok(ChatOut { chat: name, sent: false, options: Vec::new() });
    }
    // Still that chat, still those words: Return sends. Then the box empties.
    if header(&win) != plain(&name) || plain(&text_of(&boxed, "AXValue")) != plain(text) {
        return Err("stale");
    }
    press_code(KEY_RETURN, Mods::default())?;
    let sent = until(2000, cancel, || Some(()).filter(|_| text_of(&boxed, "AXValue").trim().is_empty()))?.is_some();
    Ok(ChatOut { chat: name, sent, options: Vec::new() })
}

/// A WhatsApp call by chat name (the server asks the user first): open that chat as for a message, check the call
/// button is that chat's own, press it, and wait for the call to show.
pub fn chat_call(app: &str, to: &str, video: bool, cancel: &AtomicBool) -> Res<CallOut> {
    if app != "whatsapp" {
        return Err("unsupported");
    }
    // A call (or its "call ended" window) is already open: WhatsApp ignores a second press, so don't press at all.
    if let Some(pid) = WHATSAPP_BUNDLES.iter().find_map(|b| running_pid(b)) {
        if extra_windows(&Ax(unsafe { AXUIElementCreateApplication(pid) })) > 0 {
            return Err("busy");
        }
    }
    let (app_el, win, chat) = match open_chat(to, cancel)? {
        Opened::Chat { app, win, chat } => (app, win, chat),
        Opened::Several(options) => return Ok(CallOut { chat: String::new(), calling: false, options }),
    };
    let id = if video { "NavigationBar_VideoCallButton" } else { "NavigationBar_CallButton" };
    let button = until(1500, cancel, || chat_part(&win, id))?.ok_or("unsupported")?;
    // The header must still say that name, and the button ("Start voice call with …") must be for it.
    if header(&win) != chat || !plain(&text_of(&button, "AXDescription")).ends_with(&chat) {
        return Err("stale");
    }
    let name = chat_part(&win, "NavigationBar_HeaderViewButton").map(|h| text_of(&h, "AXDescription").replace(|c: char| matches!(c, '\u{200b}'..='\u{200f}'), "").trim().to_string()).unwrap_or(chat);
    // WhatsApp shows a call in a window of its own: a new window appearing is the proof the call started. Newer
    // WhatsApp gives that window the same identifier as the main one, so a window more than before counts too.
    let before = all_windows(&app_el);
    let rang = |ms| until(ms, cancel, || Some(()).filter(|_| extra_windows(&app_el) > 0 || all_windows(&app_el) > before));
    if !perform(&button, "AXPress") {
        return Err("not_clickable");
    }
    let mut calling = rang(3500)?.is_some();
    if !calling && header(&win) == plain(&name) && extra_windows(&app_el) == 0 {
        // The press didn't take (WhatsApp sometimes ignores it right after coming forward): one real click on the
        // same button, still that chat's own, then wait again.
        if let (Some(at), Some(size)) = (ax_value::<CGPoint>(&attr(button.0, "AXPosition"), kAXValueTypeCGPoint), ax_value::<CGSize>(&attr(button.0, "AXSize"), kAXValueTypeCGSize)) {
            click(center([at.x as i32, at.y as i32, size.width as i32, size.height as i32])?)?;
            calling = rang(2500)?.is_some();
        }
    }
    Ok(CallOut { chat: name, calling, options: Vec::new() })
}

/// All of WhatsApp's windows, whatever they are called.
fn all_windows(app: &Ax) -> usize {
    children(&attr(app.0, "AXWindows")).len()
}

/// WhatsApp's windows other than its main one (a call, or a call that just ended).
fn extra_windows(app: &Ax) -> usize {
    children(&attr(app.0, "AXWindows")).iter().filter(|w| text_of(w, "AXIdentifier") != "SceneWindow").count()
}

#[cfg(test)]
mod chat_tests {
    // Needs WhatsApp Desktop and Accessibility for the terminal. Fills the box of the chat named in JASSI_CHAT and
    // does NOT press Return:  JASSI_CHAT="@you" cargo test chat_send_dry -- --ignored --nocapture
    // Opens the chat named in JASSI_CHAT and checks both call buttons are there for it. Presses neither.
    #[test]
    #[ignore]
    fn chat_call_buttons() {
        use super::*;
        let to = std::env::var("JASSI_CHAT").expect("JASSI_CHAT");
        match open_chat(&to, &AtomicBool::new(false)).expect("chat") {
            Opened::Chat { win, chat, .. } => {
                for id in ["NavigationBar_CallButton", "NavigationBar_VideoCallButton"] {
                    let b = chat_part(&win, id).expect(id);
                    assert!(plain(&text_of(&b, "AXDescription")).ends_with(&chat), "{id}");
                    println!("{id}: found for this chat");
                }
            }
            Opened::Several(options) => println!("several: {options:?}"),
        }
    }

    #[test]
    #[ignore]
    fn chat_send_dry() {
        let to = std::env::var("JASSI_CHAT").expect("JASSI_CHAT");
        let t0 = std::time::Instant::now();
        let out = super::chat_send("whatsapp", &to, "J.A.S.S.I test (not sent)", false, &std::sync::atomic::AtomicBool::new(false));
        match out {
            Ok(o) => println!("chat={:?} sent={} options={:?} in {} ms", o.chat, o.sent, o.options, t0.elapsed().as_millis()),
            Err(e) => println!("error {e} in {} ms", t0.elapsed().as_millis()),
        }
    }
}

/// "No" after `chat_send` got the chat ready: take the words back out of the box, only if the same chat is open and
/// the box still holds exactly them (anything the user typed since is theirs, and stays).
pub fn chat_clear(app: &str, to: &str, text: &str) -> Res<bool> {
    if app != "whatsapp" {
        return Err("unsupported");
    }
    let Some(front) = WHATSAPP_BUNDLES.iter().find_map(|b| running_pid(b)) else { return Ok(false) };
    let app_el = Ax(unsafe { AXUIElementCreateApplication(front) });
    let Some(win) = attr_el(app_el.0, "AXFocusedWindow").or_else(|| attr_el(app_el.0, "AXMainWindow")) else { return Ok(false) };
    let open = header(&win);
    if open != plain(to) && !open.starts_with(&(plain(to) + " ")) {
        return Ok(false);
    }
    let Some(boxed) = chat_part(&win, "ChatBar_ComposerTextView") else { return Ok(false) };
    if plain(&text_of(&boxed, "AXValue")) != plain(text) {
        return Ok(false);
    }
    Ok(set_text(&boxed, ""))
}

// ---------------------------------------------------------------- chat_send_file
/// Send a file to a WhatsApp chat by its name (the server asks the user first, showing the file's full path).
/// The chat is opened exactly as for a message; the file goes onto the clipboard as a file (what Finder's Copy does)
/// and is pasted into that chat's box, which makes WhatsApp show its "send this file" preview; Return sends it.
/// Nothing is pressed unless that preview showed up in the same chat. Whatever text was on the clipboard is put back.
pub fn chat_send_file(app: &str, to: &str, path: &str, caption: &str, send: bool, cancel: &AtomicBool) -> Res<ChatOut> {
    if app != "whatsapp" {
        return Err("unsupported");
    }
    let file = std::path::Path::new(path);
    if !file.is_absolute() || !file.is_file() {
        return Err("missing");
    }
    let (win, chat) = match open_chat(to, cancel)? {
        Opened::Chat { win, chat, .. } => (win, chat),
        Opened::Several(options) => return Ok(ChatOut { chat: String::new(), sent: false, options }),
    };
    let boxed = until(1500, cancel, || chat_part(&win, "ChatBar_ComposerTextView"))?.ok_or("no_field")?;
    let had = text_of(&boxed, "AXValue");
    if !had.trim().is_empty() {
        return Err("draft"); // never paste over (or send) a draft the user is writing
    }
    let name = chat_part(&win, "NavigationBar_HeaderViewButton").map(|h| text_of(&h, "AXDescription").replace(|c: char| matches!(c, '\u{200b}'..='\u{200f}'), "").trim().to_string()).unwrap_or(chat);
    let saved = Command::new("/usr/bin/pbpaste").output().ok().map(|o| o.stdout);
    let put_back = || {
        if let Some(bytes) = &saved {
            if let Ok(mut c) = Command::new("/usr/bin/pbcopy").stdin(std::process::Stdio::piped()).spawn() {
                use std::io::Write;
                if let Some(si) = c.stdin.as_mut() { let _ = si.write_all(bytes); }
                let _ = c.wait();
            }
        }
    };
    // The file on the clipboard as a file. The path goes in as an argument, never inside the script's text.
    let copied = Command::new("/usr/bin/osascript")
        .args(["-e", "on run argv", "-e", "set the clipboard to (POSIX file (item 1 of argv))", "-e", "end run", path])
        .stderr(std::process::Stdio::null()).status().map(|s| s.success()).unwrap_or(false);
    if !copied {
        put_back();
        return Err("failed");
    }
    // What the chat looks like before: which element has the keyboard, how many windows and sheets.
    let app_el = attr_el(win.0, "AXParent").unwrap_or_else(|| Ax(win.0));
    let looks = || (children(&attr(app_el.0, "AXWindows")).len(), children(&attr(win.0, "AXSheets")).len());
    let before = looks();
    focus(&boxed);
    sleep(Duration::from_millis(80));
    let pasted = press_code(9, Mods { cmd: true, ..Default::default() }); // Cmd+V
    // The preview: a new window or sheet, or the keyboard leaves the chat box. A file name typed into the box as words is not it.
    let shown = pasted.is_ok() && until(4000, cancel, || {
        let now = looks();
        let moved = attr_el(app_el.0, "AXFocusedUIElement").map(|f| text_of(&f, "AXIdentifier") != text_of(&boxed, "AXIdentifier")).unwrap_or(false);
        Some(()).filter(|_| now != before || moved)
    }).ok().flatten().is_some();
    let words = text_of(&boxed, "AXValue");
    if !words.trim().is_empty() {
        set_text(&boxed, ""); // only the path's words landed in the box: take them out again
    }
    put_back();
    if !shown {
        return Err("no_preview");
    }
    if !caption.trim().is_empty() {
        let _ = type_text(caption.trim(), cancel);
    }
    if !send {
        press_code(53, Mods::default())?; // Escape: close the preview, nothing sent
        return Ok(ChatOut { chat: name, sent: false, options: Vec::new() });
    }
    // Still that chat underneath: Return sends the file. Then the preview goes away.
    if header(&win) != plain(&name) {
        press_code(53, Mods::default())?;
        return Err("stale");
    }
    press_code(KEY_RETURN, Mods::default())?;
    let sent = until(6000, cancel, || Some(()).filter(|_| looks() == before && attr_el(app_el.0, "AXFocusedWindow").is_some())).ok().flatten().is_some();
    Ok(ChatOut { chat: name, sent, options: Vec::new() })
}

#[cfg(test)]
mod chat_send_file_dry {
    // Opens the chat, puts the file in and closes the preview again: NOTHING is sent.
    //   JASSI_CHAT="Pulin (You)" JASSI_FILE="/Users/…/a.pdf" cargo test chat_send_file_dry -- --ignored --nocapture
    #[test]
    #[ignore]
    fn chat_send_file_dry() {
        let to = std::env::var("JASSI_CHAT").expect("JASSI_CHAT");
        let file = std::env::var("JASSI_FILE").expect("JASSI_FILE");
        let t0 = std::time::Instant::now();
        let out = super::chat_send_file("whatsapp", &to, &file, "", false, &std::sync::atomic::AtomicBool::new(false));
        match out {
            Ok(o) => println!("chat={:?} preview shown, closed, sent={} in {} ms", o.chat, o.sent, t0.elapsed().as_millis()),
            Err(e) => println!("error {e} in {} ms", t0.elapsed().as_millis()),
        }
    }
}

fn running_pid(bundle: &str) -> Option<i32> {
    autoreleasepool(|_| {
        let id = objc2_foundation::NSString::from_str(bundle);
        #[allow(unused_unsafe)]
        let apps = unsafe { NSRunningApplication::runningApplicationsWithBundleIdentifier(&id) };
        #[allow(unused_unsafe)]
        apps.firstObject().map(|a| unsafe { a.processIdentifier() })
    })
}

#[cfg(test)]
mod chat_send_real {
    // SENDS a real message. Only with JASSI_SEND_TO set:  JASSI_SEND_TO="@you" cargo test chat_send_real -- --ignored --nocapture
    #[test]
    #[ignore]
    fn chat_send_real() {
        let to = std::env::var("JASSI_SEND_TO").expect("JASSI_SEND_TO");
        let cancel = std::sync::atomic::AtomicBool::new(false);
        let t0 = std::time::Instant::now();
        let ready = super::chat_send("whatsapp", &to, "J.A.S.S.I test ✓", false, &cancel);
        println!("ready: {:?} in {} ms", ready.as_ref().map(|o| o.chat.clone()), t0.elapsed().as_millis());
        let t1 = std::time::Instant::now();
        let out = super::chat_send("whatsapp", &to, "J.A.S.S.I test ✓", true, &cancel);
        match out {
            Ok(o) => println!("send: chat={:?} sent={} in {} ms after the yes", o.chat, o.sent, t1.elapsed().as_millis()),
            Err(e) => println!("send error {e} in {} ms", t1.elapsed().as_millis()),
        }
    }
}


