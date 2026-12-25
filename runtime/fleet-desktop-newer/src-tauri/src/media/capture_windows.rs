//! Windows designated-window capture (`Windows.Graphics.Capture`) — compiling stub slice.
//! Full WGC + Direct3D11 + HWND/PID/start-time verification follows in the next commit.

use super::{CaptureError, CaptureOptions, CaptureSession, WindowTarget};
use crate::core::Result;

pub(super) fn has_screen_recording_permission() -> bool {
    true
}

pub(super) fn verify_window_identity(_target: WindowTarget) -> bool {
    false
}

pub(super) fn open(_target: WindowTarget, _options: CaptureOptions) -> Result<CaptureSession> {
    Err(Box::new(CaptureError::Unavailable))
}
