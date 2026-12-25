//! Designated-window ScreenCaptureKit capture shared with live preview and remote stream publisher.
//!
//! Security & lifecycle invariants:
//! - Never triggers macOS Screen Recording permission dialogs: checks `CGPreflightScreenCaptureAccess()`
//!   before touching `SCShareableContent`.
//! - Captures strictly one designated window (`SCContentFilter::initWithDesktopIndependentWindow`)
//!   verified by `(window_id, pid, process_start)` before start and monitored while active.
//! - Dropping `CaptureSession` stops the `SCStream`, stops the watchdog, and closes the frame channel.

use std::sync::Arc;

use bytes::Bytes;
use thiserror::Error;
use tokio::sync::watch;

use crate::core::Result;

#[cfg(windows)]
#[path = "capture_windows.rs"]
mod windows;

/// One captured BGRA8888 frame from a designated window (tightly packed: `stride == width * 4`).
#[derive(Debug, Clone)]
pub struct Frame {
    pub width: u32,
    pub height: u32,
    pub stride: u32,
    pub timestamp_us: u64,
    pub bgra: Bytes,
}

/// Target window identity verified before capture starts and monitored while streaming.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct WindowTarget {
    pub window_id: u32,
    pub pid: i32,
    pub process_start: Option<u64>,
}

/// Capture bounds and frame rate cap for a session.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct CaptureOptions {
    pub max_width: u32,
    pub max_height: u32,
    pub fps: u32,
}

#[derive(Debug, Error)]
pub enum CaptureError {
    #[error("screen-recording-permission")]
    PermissionDenied,
    #[error("unavailable")]
    Unavailable,
    #[error("capture failed: {0}")]
    Failed(String),
}

impl CaptureError {
    /// Wire-compatible failure reason for `shell.managedPrepareCapture` / `captureWindow`.
    pub fn reason_code(&self) -> &'static str {
        match self {
            Self::PermissionDenied => "screen-recording-permission",
            Self::Unavailable | Self::Failed(_) => "unavailable",
        }
    }
}

/// Active window capture session. Dropping the session stops capture and releases OS resources.
pub struct CaptureSession {
    pub frames: watch::Receiver<Option<Arc<Frame>>>,
    stop: Option<Box<dyn FnOnce() + Send>>,
}

impl CaptureSession {
    fn new(
        frames: watch::Receiver<Option<Arc<Frame>>>,
        stop: impl FnOnce() + Send + 'static,
    ) -> Self {
        Self {
            frames,
            stop: Some(Box::new(stop)),
        }
    }
}

impl Drop for CaptureSession {
    fn drop(&mut self) {
        if let Some(stop) = self.stop.take() {
            stop();
        }
    }
}

/// Computes even output dimensions fitting `(src_w, src_h)` inside `(max_w, max_h)` without upscaling.
fn compute_capture_size(src_w: f64, src_h: f64, max_w: u32, max_h: u32) -> (u32, u32) {
    let sw = if src_w.is_finite() && src_w >= 2.0 { src_w } else { max_w.max(2) as f64 };
    let sh = if src_h.is_finite() && src_h >= 2.0 { src_h } else { max_h.max(2) as f64 };
    let mw = max_w.max(2) as f64;
    let mh = max_h.max(2) as f64;
    let scale = (mw / sw).min(mh / sh).min(1.0);
    let even = |v: f64| -> u32 {
        let rounded = v.round().max(2.0) as u32;
        if rounded % 2 == 0 {
            rounded
        } else {
            (rounded - 1).max(2)
        }
    };
    (even(sw * scale), even(sh * scale))
}

/// Compares expected `process_start` (Unix seconds or milliseconds) against observed launch seconds.
fn process_start_matches(expected: u64, observed_secs: f64) -> bool {
    if !observed_secs.is_finite() || observed_secs <= 0.0 || expected == 0 {
        return false;
    }
    if expected >= 1_000_000_000_000 {
        let observed_ms = (observed_secs * 1000.0).round() as u64;
        expected.abs_diff(observed_ms) <= 2_000
    } else {
        let observed_s = observed_secs.round() as u64;
        expected.abs_diff(observed_s) <= 2
    }
}

/// Maximum output BGRA frame byte budget (64 MiB).
const MAX_FRAME_BYTES: usize = 64 * 1024 * 1024;

/// Windows `FILETIME` epoch (1601-01-01) to Unix epoch (1970-01-01) offset in 100-ns ticks.
#[cfg(any(windows, test))]
const WINDOWS_TO_UNIX_EPOCH_100NS: u64 = 116_444_736_000_000_000;

/// Converts a Windows `FILETIME` (100-ns ticks since 1601-01-01 UTC) into Unix epoch seconds.
#[cfg(any(windows, test))]
fn filetime_to_unix_secs(low: u32, high: u32) -> Option<f64> {
    let ticks = ((high as u64) << 32) | (low as u64);
    if ticks <= WINDOWS_TO_UNIX_EPOCH_100NS {
        return None;
    }
    Some((ticks - WINDOWS_TO_UNIX_EPOCH_100NS) as f64 / 10_000_000.0)
}

/// Copies and optionally bilinearly downscales pitched SDR sRGB BGRA8888 pixels into tightly packed
/// BGRA8888 (`stride == out_w * 4`) with opaque alpha (`0xFF`).
#[cfg(any(windows, test))]
fn pack_and_scale_bgra(
    src: &[u8],
    src_w: u32,
    src_h: u32,
    row_pitch: usize,
    out_w: u32,
    out_h: u32,
) -> Option<Bytes> {
    if src_w < 2 || src_h < 2 || out_w < 2 || out_h < 2 {
        return None;
    }
    let src_row_bytes = (src_w as usize).checked_mul(4)?;
    if row_pitch < src_row_bytes {
        return None;
    }
    let min_src_len = (src_h as usize - 1)
        .checked_mul(row_pitch)?
        .checked_add(src_row_bytes)?;
    if src.len() < min_src_len {
        return None;
    }
    let out_stride = (out_w as usize).checked_mul(4)?;
    let out_total = out_stride.checked_mul(out_h as usize)?;
    if out_total == 0 || out_total > MAX_FRAME_BYTES {
        return None;
    }

    let mut out = vec![0u8; out_total];
    if out_w == src_w && out_h == src_h {
        for y in 0..out_h as usize {
            let src_row = &src[y * row_pitch..y * row_pitch + out_stride];
            let dst_row = &mut out[y * out_stride..(y + 1) * out_stride];
            dst_row.copy_from_slice(src_row);
            for px in dst_row.chunks_exact_mut(4) {
                px[3] = 0xFF;
            }
        }
        return Some(Bytes::from(out));
    }

    // Bilinear downscale in SDR sRGB BGRA8888 (fixed-point 16.16 weights).
    let sw_max = (src_w - 1) as u64;
    let sh_max = (src_h - 1) as u64;
    let x_step = ((src_w as u64) << 16) / (out_w as u64);
    let y_step = ((src_h as u64) << 16) / (out_h as u64);

    for dy in 0..out_h as usize {
        let sy_fp = (dy as u64) * y_step;
        let y0 = ((sy_fp >> 16).min(sh_max)) as usize;
        let y1 = (y0 + 1).min(sh_max as usize);
        let wy1 = (sy_fp & 0xFFFF) as u32;
        let wy0 = 65536 - wy1;
        let row0 = &src[y0 * row_pitch..y0 * row_pitch + src_row_bytes];
        let row1 = &src[y1 * row_pitch..y1 * row_pitch + src_row_bytes];
        let dst_row = &mut out[dy * out_stride..(dy + 1) * out_stride];

        for dx in 0..out_w as usize {
            let sx_fp = (dx as u64) * x_step;
            let x0 = ((sx_fp >> 16).min(sw_max)) as usize;
            let x1 = (x0 + 1).min(sw_max as usize);
            let wx1 = (sx_fp & 0xFFFF) as u32;
            let wx0 = 65536 - wx1;

            let i00 = x0 * 4;
            let i10 = x1 * 4;
            let d = dx * 4;

            for c in 0..3 {
                let top = (row0[i00 + c] as u64 * wx0 as u64 + row0[i10 + c] as u64 * wx1 as u64) >> 16;
                let bot = (row1[i00 + c] as u64 * wx0 as u64 + row1[i10 + c] as u64 * wx1 as u64) >> 16;
                let val = (top * wy0 as u64 + bot * wy1 as u64 + 32768) >> 16;
                dst_row[d + c] = val.min(255) as u8;
            }
            dst_row[d + 3] = 0xFF;
        }
    }

    Some(Bytes::from(out))
}

/// Checks OS screen recording permission without prompting the user.
/// macOS checks `CGPreflightScreenCaptureAccess()`; Windows has no TCC screen recording gate.
pub fn has_screen_recording_permission() -> bool {
    #[cfg(target_os = "macos")]
    {
        objc2_core_graphics::CGPreflightScreenCaptureAccess()
    }
    #[cfg(windows)]
    {
        windows::has_screen_recording_permission()
    }
    #[cfg(not(any(target_os = "macos", windows)))]
    {
        false
    }
}

/// Verifies that `target.window_id` currently exists and belongs to `target.pid`
/// (and matches `target.process_start` when provided).
#[allow(dead_code)]
pub fn verify_window_identity(target: WindowTarget) -> bool {
    if target.window_id == 0 || target.pid <= 0 {
        return false;
    }
    #[cfg(target_os = "macos")]
    {
        macos::verify_window_identity(target)
    }
    #[cfg(windows)]
    {
        windows::verify_window_identity(target)
    }
    #[cfg(not(any(target_os = "macos", windows)))]
    {
        let _ = target;
        false
    }
}

/// Opens a designated-window capture stream without showing a permission prompt.
pub fn open(target: WindowTarget, options: CaptureOptions) -> Result<CaptureSession> {
    if target.window_id == 0 || target.pid <= 0 || options.max_width < 2 || options.max_height < 2 || options.fps == 0 {
        return Err(Box::new(CaptureError::Unavailable));
    }
    if !has_screen_recording_permission() {
        return Err(Box::new(CaptureError::PermissionDenied));
    }
    #[cfg(target_os = "macos")]
    {
        macos::open(target, options)
    }
    #[cfg(windows)]
    {
        windows::open(target, options)
    }
    #[cfg(not(any(target_os = "macos", windows)))]
    {
        let _ = (target, options);
        Err(Box::new(CaptureError::Unavailable))
    }
}

#[cfg(target_os = "macos")]
mod macos {
    use super::*;

    use std::{
        ffi::c_void,
        sync::{
            atomic::{AtomicBool, Ordering},
            mpsc,
        },
        time::{Duration, Instant},
    };

    use bytes::BytesMut;
    use parking_lot::Mutex;

    use block2::RcBlock;
    use dispatch2::{DispatchQueue, DispatchQueueAttr};
    use objc2::{
        define_class, msg_send,
        rc::Retained,
        runtime::{NSObject, NSObjectProtocol, ProtocolObject},
        AnyThread, DefinedClass, Message,
    };
    use objc2_app_kit::NSRunningApplication;
    use objc2_core_foundation::{CFArray, CFDictionary, CFNumber, CFNumberType, CFType};
    use objc2_core_graphics::{
        kCGColorSpaceSRGB, kCGWindowNumber, kCGWindowOwnerPID, CGWindowListCopyWindowInfo,
        CGWindowListOption,
    };
    use objc2_core_media::{CMSampleBuffer, CMTime, CMTimeFlags};
    use objc2_core_video::{
        kCVPixelFormatType_32BGRA, CVPixelBuffer, CVPixelBufferGetBaseAddress,
        CVPixelBufferGetBytesPerRow, CVPixelBufferGetHeight, CVPixelBufferGetWidth,
        CVPixelBufferLockBaseAddress, CVPixelBufferLockFlags, CVPixelBufferUnlockBaseAddress,
    };
    use objc2_foundation::{NSError, NSNumber};
    use objc2_screen_capture_kit::{
        SCContentFilter, SCFrameStatus, SCShareableContent, SCStream, SCStreamConfiguration,
        SCStreamDelegate, SCStreamFrameInfoStatus, SCStreamOutput, SCStreamOutputType, SCWindow,
    };

    const CONTENT_TIMEOUT: Duration = Duration::from_secs(5);
    const START_TIMEOUT: Duration = Duration::from_secs(5);
    const WATCHDOG_INTERVAL: Duration = Duration::from_millis(500);

    /// Returns process launch time in Unix epoch seconds via AppKit or BSD `proc_pidinfo`.
    fn process_launch_secs(pid: i32) -> Option<f64> {
        if let Some(app) = NSRunningApplication::runningApplicationWithProcessIdentifier(pid) {
            if let Some(date) = app.launchDate() {
                let secs = date.timeIntervalSince1970();
                if secs.is_finite() && secs > 0.0 {
                    return Some(secs);
                }
            }
        }
        // Fallback for non-AppKit processes via libproc `PROC_PIDTBSDINFO`.
        unsafe {
            let mut info: libc::proc_bsdinfo = std::mem::zeroed();
            let size = std::mem::size_of::<libc::proc_bsdinfo>() as libc::c_int;
            let ret = libc::proc_pidinfo(
                pid,
                libc::PROC_PIDTBSDINFO,
                0,
                (&mut info as *mut libc::proc_bsdinfo).cast::<c_void>(),
                size,
            );
            if ret == size && info.pbi_start_tvsec > 0 {
                return Some(info.pbi_start_tvsec as f64 + (info.pbi_start_tvusec as f64 / 1_000_000.0));
            }
        }
        None
    }

    fn dict_i64(dict: &CFDictionary, key: &objc2_core_foundation::CFString) -> Option<i64> {
        let key_ptr: *const c_void = (key as *const objc2_core_foundation::CFString).cast();
        let val_ptr = unsafe { dict.value(key_ptr) };
        if val_ptr.is_null() {
            return None;
        }
        let cf_type: &CFType = unsafe { &*val_ptr.cast::<CFType>() };
        let num = cf_type.downcast_ref::<CFNumber>()?;
        let mut out: i64 = 0;
        let ok = unsafe {
            num.value(
                CFNumberType::SInt64Type,
                (&mut out as *mut i64).cast::<c_void>(),
            )
        };
        if ok { Some(out) } else { None }
    }

    pub(super) fn verify_window_identity(target: WindowTarget) -> bool {
        if let Some(expected_start) = target.process_start {
            let Some(observed) = process_launch_secs(target.pid) else {
                return false;
            };
            if !process_start_matches(expected_start, observed) {
                return false;
            }
        } else if unsafe { libc::kill(target.pid, 0) } != 0 {
            let err = std::io::Error::last_os_error().raw_os_error().unwrap_or(0);
            if err == libc::ESRCH {
                return false;
            }
        }

        let Some(list) = CGWindowListCopyWindowInfo(
            CGWindowListOption::OptionIncludingWindow,
            target.window_id,
        ) else {
            return false;
        };

        let count = list.count();
        for idx in 0..count {
            let entry_ptr = unsafe { list.value_at_index(idx) };
            if entry_ptr.is_null() {
                continue;
            }
            let entry: &CFType = unsafe { &*entry_ptr.cast::<CFType>() };
            let Some(dict) = entry.downcast_ref::<CFDictionary>() else {
                continue;
            };
            let win_num = unsafe { dict_i64(dict, kCGWindowNumber) };
            let owner_pid = unsafe { dict_i64(dict, kCGWindowOwnerPID) };
            if win_num == Some(target.window_id as i64) && owner_pid == Some(target.pid as i64) {
                return true;
            }
        }
        false
    }

    struct SendRetained<T: Message>(Retained<T>);
    unsafe impl<T: Message> Send for SendRetained<T> {}
    unsafe impl<T: Message> Sync for SendRetained<T> {}

    struct SharedState {
        target: WindowTarget,
        stopped: AtomicBool,
        sender: Mutex<Option<watch::Sender<Option<Arc<Frame>>>>>,
        started_at: Instant,
        last_verify_at: Mutex<Instant>,
    }

    impl SharedState {
        fn close_channel(&self) {
            self.stopped.store(true, Ordering::SeqCst);
            let _ = self.sender.lock().take();
        }
    }

    struct OutputIvars {
        state: Arc<SharedState>,
    }

    define_class!(
        #[unsafe(super(NSObject))]
        #[name = "FleetNewerScreenCaptureOutput"]
        #[ivars = OutputIvars]
        struct CaptureOutput;

        unsafe impl NSObjectProtocol for CaptureOutput {}

        unsafe impl SCStreamOutput for CaptureOutput {
            #[allow(non_snake_case)]
            #[unsafe(method(stream:didOutputSampleBuffer:ofType:))]
            unsafe fn stream_didOutputSampleBuffer_ofType(
                &self,
                stream: &SCStream,
                sample_buffer: &CMSampleBuffer,
                output_type: SCStreamOutputType,
            ) {
                if output_type != SCStreamOutputType::Screen {
                    return;
                }
                let state = &self.ivars().state;
                if state.stopped.load(Ordering::Acquire) {
                    return;
                }
                if !is_complete_frame(sample_buffer) {
                    return;
                }

                // Re-verify target window identity periodically so we never leak frames after window replacement.
                let should_verify = {
                    let mut last = state.last_verify_at.lock();
                    if last.elapsed() >= WATCHDOG_INTERVAL {
                        *last = Instant::now();
                        true
                    } else {
                        false
                    }
                };
                if should_verify && !verify_window_identity(state.target) {
                    state.close_channel();
                    stream.stopCaptureWithCompletionHandler(None);
                    return;
                }

                let Some(frame) = extract_bgra_frame(sample_buffer, state.started_at) else {
                    return;
                };
                let guard = state.sender.lock();
                if let Some(tx) = guard.as_ref() {
                    tx.send_replace(Some(Arc::new(frame)));
                }
            }
        }

        unsafe impl SCStreamDelegate for CaptureOutput {
            #[allow(non_snake_case)]
            #[unsafe(method(stream:didStopWithError:))]
            unsafe fn stream_didStopWithError(&self, _stream: &SCStream, _error: &NSError) {
                self.ivars().state.close_channel();
            }
        }
    );

    impl CaptureOutput {
        fn new(state: Arc<SharedState>) -> Retained<Self> {
            let allocated = Self::alloc().set_ivars(OutputIvars { state });
            unsafe { msg_send![super(allocated), init] }
        }
    }

    unsafe fn is_complete_frame(sample_buffer: &CMSampleBuffer) -> bool {
        let Some(attachments) = sample_buffer.sample_attachments_array(false) else {
            return true;
        };
        let arr: &CFArray = attachments.as_ref();
        if arr.count() <= 0 {
            return true;
        }
        let first_ptr = arr.value_at_index(0);
        if first_ptr.is_null() {
            return true;
        }
        let cf_type: &CFType = &*first_ptr.cast::<CFType>();
        let Some(dict) = cf_type.downcast_ref::<CFDictionary>() else {
            return true;
        };
        let key_ptr: *const c_void =
            (SCStreamFrameInfoStatus as *const objc2_foundation::NSString).cast();
        let status_ptr = dict.value(key_ptr);
        if status_ptr.is_null() {
            return true;
        }
        let num: &NSNumber = &*status_ptr.cast::<NSNumber>();
        num.integerValue() == SCFrameStatus::Complete.0
    }

    struct PixelBufferLockGuard<'a>(&'a CVPixelBuffer);
    impl Drop for PixelBufferLockGuard<'_> {
        fn drop(&mut self) {
            unsafe {
                let _ = CVPixelBufferUnlockBaseAddress(self.0, CVPixelBufferLockFlags::ReadOnly);
            }
        }
    }

    unsafe fn extract_bgra_frame(sample_buffer: &CMSampleBuffer, started_at: Instant) -> Option<Frame> {
        let image_buf = sample_buffer.image_buffer()?;
        let pixel_buf: &CVPixelBuffer = image_buf.as_ref();
        if CVPixelBufferLockBaseAddress(pixel_buf, CVPixelBufferLockFlags::ReadOnly) != 0 {
            return None;
        }
        let _unlock = PixelBufferLockGuard(pixel_buf);

        let width = CVPixelBufferGetWidth(pixel_buf);
        let height = CVPixelBufferGetHeight(pixel_buf);
        let bytes_per_row = CVPixelBufferGetBytesPerRow(pixel_buf);
        let base = CVPixelBufferGetBaseAddress(pixel_buf) as *const u8;

        if width < 2 || height < 2 || base.is_null() {
            return None;
        }
        let tight_stride = width.checked_mul(4)?;
        if bytes_per_row < tight_stride {
            return None;
        }
        let total_bytes = tight_stride.checked_mul(height)?;
        if total_bytes == 0 || total_bytes > MAX_FRAME_BYTES {
            return None;
        }

        let mut out = BytesMut::with_capacity(total_bytes);
        if bytes_per_row == tight_stride {
            let src = std::slice::from_raw_parts(base, total_bytes);
            out.extend_from_slice(src);
        } else {
            for row in 0..height {
                let row_ptr = base.add(row * bytes_per_row);
                let src_row = std::slice::from_raw_parts(row_ptr, tight_stride);
                out.extend_from_slice(src_row);
            }
        }

        let pts = sample_buffer.presentation_time_stamp();
        let timestamp_us = cmtime_to_us(pts).unwrap_or_else(|| started_at.elapsed().as_micros() as u64);

        Some(Frame {
            width: width as u32,
            height: height as u32,
            stride: tight_stride as u32,
            timestamp_us,
            bgra: out.freeze(),
        })
    }

    fn cmtime_to_us(t: CMTime) -> Option<u64> {
        if !t.flags.contains(CMTimeFlags::Valid) || t.timescale <= 0 || t.value < 0 {
            return None;
        }
        let us = (t.value as u128)
            .checked_mul(1_000_000)?
            .checked_div(t.timescale as u128)?;
        u64::try_from(us).ok()
    }

    fn find_shareable_window(target: WindowTarget) -> Result<SendRetained<SCWindow>> {
        let (tx, rx) = mpsc::channel::<std::result::Result<SendRetained<SCShareableContent>, String>>();
        let tx = Mutex::new(Some(tx));
        let block = RcBlock::new(move |content: *mut SCShareableContent, error: *mut NSError| {
            let Some(tx) = tx.lock().take() else {
                return;
            };
            if !error.is_null() {
                let msg = unsafe { (&*error).localizedDescription().to_string() };
                let _ = tx.send(Err(msg));
                return;
            }
            if content.is_null() {
                let _ = tx.send(Err("empty shareable content".into()));
                return;
            }
            let retained = unsafe { Retained::retain(content) };
            match retained {
                Some(content) => {
                    let _ = tx.send(Ok(SendRetained(content)));
                }
                None => {
                    let _ = tx.send(Err("failed to retain shareable content".into()));
                }
            }
        });

        unsafe {
            SCShareableContent::getShareableContentExcludingDesktopWindows_onScreenWindowsOnly_completionHandler(
                false,
                false,
                &block,
            );
        }

        let content = rx
            .recv_timeout(CONTENT_TIMEOUT)
            .map_err(|_| -> Box<dyn std::error::Error + Send + Sync> {
                Box::new(CaptureError::Failed("shareable content timeout".into()))
            })?
            .map_err(|msg| -> Box<dyn std::error::Error + Send + Sync> {
                if !has_screen_recording_permission() {
                    Box::new(CaptureError::PermissionDenied)
                } else {
                    Box::new(CaptureError::Failed(msg))
                }
            })?;

        let windows = unsafe { content.0.windows() };
        for window in windows.iter() {
            let win_id = unsafe { window.windowID() };
            if win_id != target.window_id {
                continue;
            }
            let owner_matches = unsafe {
                window
                    .owningApplication()
                    .is_some_and(|app| app.processID() == target.pid)
            };
            if owner_matches {
                return Ok(SendRetained(window.retain()));
            }
        }
        Err(Box::new(CaptureError::Unavailable))
    }

    pub(super) fn open(target: WindowTarget, options: CaptureOptions) -> Result<CaptureSession> {
        // Pre-check identity before querying ScreenCaptureKit.
        if !verify_window_identity(target) {
            return Err(Box::new(CaptureError::Unavailable));
        }

        let sc_window = find_shareable_window(target)?;

        // Re-verify identity right after locating the SCWindow.
        if !verify_window_identity(target) {
            return Err(Box::new(CaptureError::Unavailable));
        }

        let filter = unsafe {
            SCContentFilter::initWithDesktopIndependentWindow(SCContentFilter::alloc(), &sc_window.0)
        };
        let content_rect = unsafe { filter.contentRect() };
        let window_frame = unsafe { sc_window.0.frame() };
        let raw_w = if content_rect.size.width >= 2.0 { content_rect.size.width } else { window_frame.size.width };
        let raw_h = if content_rect.size.height >= 2.0 { content_rect.size.height } else { window_frame.size.height };
        let scale = unsafe { filter.pointPixelScale() }.max(1.0) as f64;
        let (out_w, out_h) = compute_capture_size(
            raw_w * scale,
            raw_h * scale,
            options.max_width,
            options.max_height,
        );

        let config = unsafe { SCStreamConfiguration::new() };
        unsafe {
            config.setWidth(out_w as usize);
            config.setHeight(out_h as usize);
            config.setPixelFormat(kCVPixelFormatType_32BGRA);
            config.setColorSpaceName(kCGColorSpaceSRGB);
            config.setScalesToFit(false);
            config.setPreservesAspectRatio(true);
            config.setShowsCursor(true);
            config.setCapturesAudio(false);
            config.setQueueDepth(3);
            config.setMinimumFrameInterval(CMTime {
                value: 1,
                timescale: options.fps.clamp(1, 60) as i32,
                flags: CMTimeFlags::Valid,
                epoch: 0,
            });
        }

        let (tx, rx) = watch::channel::<Option<Arc<Frame>>>(None);
        let state = Arc::new(SharedState {
            target,
            stopped: AtomicBool::new(false),
            sender: Mutex::new(Some(tx)),
            started_at: Instant::now(),
            last_verify_at: Mutex::new(Instant::now()),
        });
        let output = CaptureOutput::new(state.clone());
        let delegate_proto = ProtocolObject::from_ref(&*output);
        let stream = unsafe {
            SCStream::initWithFilter_configuration_delegate(
                SCStream::alloc(),
                &filter,
                &config,
                Some(delegate_proto),
            )
        };

        let sample_queue = DispatchQueue::new("com.fleet.desktop.capture", DispatchQueueAttr::SERIAL);
        let output_proto = ProtocolObject::from_ref(&*output);
        unsafe {
            stream
                .addStreamOutput_type_sampleHandlerQueue_error(
                    output_proto,
                    SCStreamOutputType::Screen,
                    Some(&sample_queue),
                )
                .map_err(|err| -> Box<dyn std::error::Error + Send + Sync> {
                    Box::new(CaptureError::Failed(err.localizedDescription().to_string()))
                })?;
        }

        let (start_tx, start_rx) = mpsc::channel::<std::result::Result<(), String>>();
        let start_tx = Mutex::new(Some(start_tx));
        let start_block = RcBlock::new(move |error: *mut NSError| {
            let Some(tx) = start_tx.lock().take() else {
                return;
            };
            if error.is_null() {
                let _ = tx.send(Ok(()));
            } else {
                let msg = unsafe { (&*error).localizedDescription().to_string() };
                let _ = tx.send(Err(msg));
            }
        });
        unsafe {
            stream.startCaptureWithCompletionHandler(Some(&start_block));
        }

        let start_result = start_rx
            .recv_timeout(START_TIMEOUT)
            .map_err(|_| -> Box<dyn std::error::Error + Send + Sync> {
                Box::new(CaptureError::Failed("start capture timeout".into()))
            })?;
        if let Err(msg) = start_result {
            unsafe {
                let _ = stream.removeStreamOutput_type_error(output_proto, SCStreamOutputType::Screen);
            }
            if !has_screen_recording_permission() {
                return Err(Box::new(CaptureError::PermissionDenied));
            }
            return Err(Box::new(CaptureError::Failed(msg)));
        }

        // Final identity check after stream start so a race during startCapture never streams another window.
        if !verify_window_identity(target) {
            state.close_channel();
            unsafe {
                let _ = stream.removeStreamOutput_type_error(output_proto, SCStreamOutputType::Screen);
                stream.stopCaptureWithCompletionHandler(None);
            }
            return Err(Box::new(CaptureError::Unavailable));
        }

        let stream_handle = Arc::new(SendRetained(stream));
        let output_handle = Arc::new(SendRetained(output));
        let watchdog_stop = Arc::new(AtomicBool::new(false));

        // Watchdog thread stops capture promptly even when the target window stops producing frames
        // (e.g. closed or process replaced while idle).
        {
            let state_w = state.clone();
            let stream_w = stream_handle.clone();
            let stop_flag = watchdog_stop.clone();
            let _ = std::thread::Builder::new()
                .name("fleet-capture-watchdog".into())
                .spawn(move || {
                    while !stop_flag.load(Ordering::Acquire) && !state_w.stopped.load(Ordering::Acquire) {
                        std::thread::sleep(WATCHDOG_INTERVAL);
                        if stop_flag.load(Ordering::Acquire) || state_w.stopped.load(Ordering::Acquire) {
                            break;
                        }
                        if !verify_window_identity(state_w.target) {
                            state_w.close_channel();
                            unsafe {
                                stream_w.0.stopCaptureWithCompletionHandler(None);
                            }
                            break;
                        }
                    }
                });
        }

        Ok(CaptureSession::new(rx, move || {
            watchdog_stop.store(true, Ordering::SeqCst);
            state.close_channel();
            unsafe {
                let proto = ProtocolObject::from_ref(&*output_handle.0);
                let _ = stream_handle
                    .0
                    .removeStreamOutput_type_error(proto, SCStreamOutputType::Screen);
                stream_handle.0.stopCaptureWithCompletionHandler(None);
            }
            drop(sample_queue);
        }))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn compute_capture_size_scales_down_preserving_aspect_and_even_dims() {
        assert_eq!(compute_capture_size(2560.0, 1440.0, 1280, 720), (1280, 720));
        assert_eq!(compute_capture_size(801.0, 601.0, 1920, 1080), (800, 600));
        assert_eq!(compute_capture_size(1920.0, 1080.0, 960, 1080), (960, 540));
    }

    #[test]
    fn process_start_matches_supports_seconds_and_milliseconds() {
        assert!(process_start_matches(1_766_620_123, 1_766_620_123.4));
        assert!(process_start_matches(1_766_620_124, 1_766_620_123.7));
        assert!(!process_start_matches(1_766_620_100, 1_766_620_123.0));
        assert!(process_start_matches(1_766_620_123_400, 1_766_620_123.4));
        assert!(!process_start_matches(1_766_620_100_000, 1_766_620_123.4));
    }

    #[test]
    fn open_rejects_invalid_target_without_prompting() {
        let err = open(
            WindowTarget {
                window_id: 0,
                pid: 1,
                process_start: None,
            },
            CaptureOptions {
                max_width: 1280,
                max_height: 720,
                fps: 30,
            },
        )
        .err()
        .expect("invalid window_id must fail");
        let capture_err = err
            .downcast_ref::<CaptureError>()
            .expect("error should downcast to CaptureError");
        assert_eq!(capture_err.reason_code(), "unavailable");
    }

    #[test]
    fn converts_windows_filetime_and_packs_or_scales_sdr_bgra() {
        // 2025-01-01T00:00:00Z = 1_735_689_600 Unix seconds.
        let unix_secs: u64 = 1_735_689_600;
        let ticks = WINDOWS_TO_UNIX_EPOCH_100NS + unix_secs * 10_000_000;
        let observed = filetime_to_unix_secs(ticks as u32, (ticks >> 32) as u32).unwrap();
        assert!((observed - unix_secs as f64).abs() < 1e-3);
        assert!(filetime_to_unix_secs(0, 0).is_none());

        // Tight packing from pitched BGRA with alpha forced to 0xFF.
        let mut pitched = vec![0u8; 2 * 16]; // width=2 (8 bytes), row_pitch=16
        pitched[0..4].copy_from_slice(&[10, 20, 30, 0]);
        pitched[4..8].copy_from_slice(&[40, 50, 60, 128]);
        pitched[16..20].copy_from_slice(&[70, 80, 90, 0]);
        pitched[20..24].copy_from_slice(&[100, 110, 120, 255]);
        let packed = pack_and_scale_bgra(&pitched, 2, 2, 16, 2, 2).unwrap();
        assert_eq!(packed.len(), 16);
        assert_eq!(&packed[0..4], &[10, 20, 30, 255]);
        assert_eq!(&packed[4..8], &[40, 50, 60, 255]);
        assert_eq!(&packed[8..12], &[70, 80, 90, 255]);
        assert_eq!(&packed[12..16], &[100, 110, 120, 255]);

        // Downscaling 4x4 uniform color -> 2x2 preserves color and opaque alpha.
        let mut src4 = Vec::with_capacity(4 * 4 * 4);
        for _ in 0..16 {
            src4.extend_from_slice(&[12, 34, 56, 0]);
        }
        let scaled = pack_and_scale_bgra(&src4, 4, 4, 16, 2, 2).unwrap();
        assert_eq!(scaled.len(), 16);
        for px in scaled.chunks_exact(4) {
            assert_eq!(px, &[12, 34, 56, 255]);
        }
    }
}
