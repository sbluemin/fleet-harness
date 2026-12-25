//! ⌘Q, "Quit and Keep Windows", the Dock's Quit, a quit Apple event and logout all end in `-[NSApplication terminate:]`.
//! tao's delegate has no `applicationShouldTerminate:`, so AppKit would exit at once and leave the managed Console running.

use std::{ffi::CStr, sync::OnceLock};

use objc2::{ffi, msg_send, rc::Retained, runtime::{AnyObject, Imp, Sel}, sel, MainThreadMarker};
use objc2_app_kit::NSApplication;
use objc2_foundation::{NSAppleEventDescriptor, NSAppleEventManager};

const CANCEL: usize = 0;
const NOW: usize = 1;
const LATER: usize = 2;
/// kAEQuitReason, and kAELogOut / kAEReallyLogOut / kAEShowRestartDialog / kAERestart / kAEShowShutdownDialog / kAEShutDown.
const QUIT_REASON: u32 = u32::from_be_bytes(*b"why?");
const SESSION_ENDS: [&[u8; 4]; 6] = [b"logo", b"rlgo", b"rrst", b"rest", b"rsdn", b"shut"];

/// Starts the graceful quit. Returns true once it has finished and the app may go.
type Request = Box<dyn Fn() -> bool + Send + Sync>;
static REQUEST: OnceLock<Request> = OnceLock::new();

pub fn install(request: Request) -> Result<(), &'static str> {
    let main = MainThreadMarker::new().ok_or("not on the main thread")?;
    let delegate = NSApplication::sharedApplication(main).delegate().ok_or("no application delegate")?;
    if REQUEST.set(request).is_err() { return Ok(()) }
    let object: &AnyObject = (*delegate).as_ref();
    let selector = sel!(applicationShouldTerminate:);
    let class = object.class();
    if class.instance_method(selector).is_some() { return Err("the delegate already decides termination") }
    const TYPES: &CStr = c"Q@:@";
    let added = unsafe {
        let imp: Imp = std::mem::transmute::<unsafe extern "C-unwind" fn(*mut AnyObject, Sel, *mut AnyObject) -> usize, Imp>(should_terminate);
        ffi::class_addMethod(std::ptr::from_ref(class).cast_mut(), selector, imp, TYPES.as_ptr())
    };
    // AppKit caches which optional methods the delegate has when it is assigned.
    NSApplication::sharedApplication(main).setDelegate(Some(&delegate));
    if added.as_bool() { Ok(()) } else { Err("applicationShouldTerminate: could not be added") }
}

unsafe extern "C-unwind" fn should_terminate(_this: *mut AnyObject, _cmd: Sel, _app: *mut AnyObject) -> usize {
    let finished = REQUEST.get().is_none_or(|request| request());
    if finished { NOW } else if session_is_ending() { LATER } else { CANCEL }
}

/// Cancelling would interrupt a logout or shutdown; "later" holds it until this process has exited.
fn session_is_ending() -> bool {
    let event = NSAppleEventManager::sharedAppleEventManager().currentAppleEvent();
    let reason: Option<Retained<NSAppleEventDescriptor>> = event.and_then(|event| unsafe { msg_send![&*event, attributeDescriptorForKeyword: QUIT_REASON] });
    let code = reason.map(|value| match value.enumCodeValue() { 0 => value.typeCodeValue(), code => code });
    code.is_some_and(|code| SESSION_ENDS.iter().any(|known| u32::from_be_bytes(**known) == code))
}
