//! ⌘Q, "Quit and Keep Windows", the Dock's Quit, a quit Apple event and logout all end in `-[NSApplication terminate:]`.
//! tao's delegate has no `applicationShouldTerminate:`, so AppKit would exit at once and leave the managed Console running.

/// Starts the graceful quit. Returns true once it has finished and the app may go.
pub type Request = Box<dyn Fn() -> bool + Send + Sync>;

#[cfg(target_os = "macos")]
mod macos {
    use std::{ffi::CStr, sync::{atomic::{AtomicBool, Ordering}, OnceLock}};

    use objc2::{ffi, msg_send, runtime::{AnyObject, Imp, Sel}, sel, MainThreadMarker};
    use objc2_app_kit::NSApplication;
    use objc2_foundation::NSAppleEventManager;

    use super::Request;

    const CANCEL: usize = 0;
    const NOW: usize = 1;
    const LATER: usize = 2;
    /// kCoreEventClass, kAEQuitApplication
    const CORE_EVENT: u32 = u32::from_be_bytes(*b"aevt");
    const QUIT_EVENT: u32 = u32::from_be_bytes(*b"quit");
    static DEFERRED: AtomicBool = AtomicBool::new(false);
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
        if finished { return NOW }
        // Whoever sent a quit event (the Dock, a script, logout) reads a cancel as "the person refused" and logout stops.
        // The menu item sends none; cancelling there keeps the ordinary run loop, so the farewell is drawn as usual.
        if quit_event_is_pending() { DEFERRED.store(true, Ordering::SeqCst); LATER } else { CANCEL }
    }

    fn quit_event_is_pending() -> bool {
        NSAppleEventManager::sharedAppleEventManager().currentAppleEvent()
            .is_some_and(|event| {
                let (class, id): (u32, u32) = unsafe { (msg_send![&*event, eventClass], msg_send![&*event, eventID]) };
                class == CORE_EVENT && id == QUIT_EVENT
            })
    }

    pub fn answer() -> bool {
        if !DEFERRED.swap(false, Ordering::SeqCst) { return false }
        dispatch2::DispatchQueue::main().exec_async(|| {
            if let Some(main) = MainThreadMarker::new() { NSApplication::sharedApplication(main).replyToApplicationShouldTerminate(true) }
        });
        true
    }
}

pub fn install(request: Request) -> Result<(), &'static str> {
    #[cfg(target_os = "macos")]
    {
        macos::install(request)
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = request;
        Ok(())
    }
}

/// Call when the graceful quit is over. True: AppKit was waiting for the answer and now ends the process itself.
pub fn answer() -> bool {
    #[cfg(target_os = "macos")]
    {
        macos::answer()
    }
    #[cfg(not(target_os = "macos"))]
    {
        false
    }
}
