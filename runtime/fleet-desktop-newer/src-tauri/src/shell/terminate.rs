//! ⌘Q, "Quit and Keep Windows", the Dock's Quit, a quit Apple event and logout all end in `-[NSApplication terminate:]`.
//! tao's delegate has no `applicationShouldTerminate:`, so AppKit would exit at once and leave the managed Console running.

/// Starts the graceful quit. Returns true once it has finished and the app may go.
pub type Request = Box<dyn Fn() -> bool + Send + Sync>;
/// Gets one line for the app's log when the quit had to be repaired.
pub type Report = Box<dyn Fn(&str) + Send + Sync>;

#[cfg(target_os = "macos")]
mod macos {
    use std::{ffi::CStr, sync::{atomic::{AtomicBool, Ordering}, OnceLock}};

    use objc2::{ffi, msg_send, rc::Retained, runtime::{AnyClass, AnyObject, Imp, ProtocolObject, Sel}, sel, MainThreadMarker};
    use objc2_app_kit::{NSApplication, NSApplicationDelegate};
    use objc2_foundation::NSAppleEventManager;

    use super::{Report, Request};

    const CANCEL: usize = 0;
    const NOW: usize = 1;
    const LATER: usize = 2;
    /// kCoreEventClass, kAEQuitApplication
    const CORE_EVENT: u32 = u32::from_be_bytes(*b"aevt");
    const QUIT_EVENT: u32 = u32::from_be_bytes(*b"quit");
    type Terminate = unsafe extern "C-unwind" fn(*mut AnyObject, Sel, *mut AnyObject);
    type Delegate = ProtocolObject<dyn NSApplicationDelegate>;

    static DEFERRED: AtomicBool = AtomicBool::new(false);
    static HOOK: OnceLock<Hook> = OnceLock::new();

    struct Hook {
        request: Request,
        report: Report,
        terminate: Terminate,
        /// AppKit does not own its delegate. Address of the one tao installed, retained for the life of the process.
        delegate: usize,
    }

    /// AppKit asks `[NSApp delegate]` whether it has `applicationShouldTerminate:` inside every `terminate:`, and quits at once when
    /// it has not. A method added at launch was gone by then on a person's Mac (macOS 27.2.1), so check at the moment it counts.
    pub fn install(request: Request, report: Report) -> Result<(), &'static str> {
        let main = MainThreadMarker::new().ok_or("not on the main thread")?;
        let app = NSApplication::sharedApplication(main);
        let delegate = app.delegate().ok_or("no application delegate")?;
        if HOOK.get().is_some() { return Ok(()) }
        let selector = sel!(terminate:);
        let class = declared_class((*app).as_ref());
        let original = class.instance_method(selector).ok_or("no terminate: to wrap")?.implementation();
        let hook = Hook {
            request,
            report,
            terminate: unsafe { std::mem::transmute::<Imp, Terminate>(original) },
            delegate: Retained::into_raw(delegate) as usize,
        };
        if HOOK.set(hook).is_err() { return Ok(()) }
        const TYPES: &CStr = c"v@:@";
        unsafe {
            let imp = std::mem::transmute::<Terminate, Imp>(terminate);
            ffi::class_replaceMethod(std::ptr::from_ref(class).cast_mut(), selector, imp, TYPES.as_ptr());
        }
        if prepare(&app).is_ok() { Ok(()) } else { Err("the delegate does not take applicationShouldTerminate:") }
    }

    unsafe extern "C-unwind" fn terminate(this: *mut AnyObject, selector: Sel, sender: *mut AnyObject) {
        let (Some(hook), Some(main)) = (HOOK.get(), MainThreadMarker::new()) else { return };
        let prepared = prepare(&NSApplication::sharedApplication(main));
        match &prepared {
            Ok(None) => {}
            Ok(Some(found)) => (hook.report)(&format!("quit handler was missing and is back: {found}")),
            Err(found) => (hook.report)(&format!("quit handler is missing and cannot be put back: {found}")),
        }
        // Only the sender of a quit event waits for AppKit's answer. ⌘Q and the menu need neither AppKit nor its delegate to start.
        let appkit_asks = prepared.is_ok() && quit_event_is_pending();
        if !appkit_asks && !(hook.request)() { return }
        unsafe { (hook.terminate)(this, selector, sender) }
    }

    /// Makes the current delegate answer. Ok(Some) and Err say what was found instead of a working delegate.
    fn prepare(app: &NSApplication) -> Result<Option<String>, String> {
        let Some(hook) = HOOK.get() else { return Err("not installed".into()) };
        let current = app.delegate();
        if current.as_deref().is_some_and(answers) { return Ok(None) }
        let found = match current.as_deref() {
            None => "no delegate".to_owned(),
            Some(delegate) => {
                let object: &AnyObject = delegate.as_ref();
                let own = std::ptr::from_ref(object) as usize == hook.delegate;
                format!("{} delegate of class {} ({})", if own { "tao's" } else { "another" }, object.class().name().to_string_lossy(), declared_class(object).name().to_string_lossy())
            }
        };
        if current.is_none() {
            app.setDelegate(Some(unsafe { &*(hook.delegate as *const Delegate) }));
        }
        let Some(delegate) = app.delegate() else { return Err(found) };
        let object: &AnyObject = (*delegate).as_ref();
        // KVO swaps in a subclass and later takes it away again; a method on the declared class outlives that.
        add_should_terminate(declared_class(object));
        if !answers(&delegate) { add_should_terminate(object.class()) }
        if answers(&delegate) { Ok(Some(found)) } else { Err(found) }
    }

    /// The class the object says it has, which leaves out a subclass that KVO put in place.
    fn declared_class(object: &AnyObject) -> &'static AnyClass { unsafe { msg_send![object, class] } }

    fn answers(delegate: &Delegate) -> bool {
        let object: &AnyObject = delegate.as_ref();
        let responds: bool = unsafe { msg_send![object, respondsToSelector: sel!(applicationShouldTerminate:)] };
        responds && object.class().instance_method(sel!(applicationShouldTerminate:))
            .is_some_and(|method| method.implementation() as usize == should_terminate as *const () as usize)
    }

    fn add_should_terminate(class: &AnyClass) {
        const TYPES: &CStr = c"Q@:@";
        unsafe {
            let imp = std::mem::transmute::<unsafe extern "C-unwind" fn(*mut AnyObject, Sel, *mut AnyObject) -> usize, Imp>(should_terminate);
            ffi::class_replaceMethod(std::ptr::from_ref(class).cast_mut(), sel!(applicationShouldTerminate:), imp, TYPES.as_ptr());
        }
    }

    unsafe extern "C-unwind" fn should_terminate(_this: *mut AnyObject, _cmd: Sel, _app: *mut AnyObject) -> usize {
        let finished = HOOK.get().is_none_or(|hook| (hook.request)());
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

pub fn install(request: Request, report: Report) -> Result<(), &'static str> {
    #[cfg(target_os = "macos")]
    {
        macos::install(request, report)
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (request, report);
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
