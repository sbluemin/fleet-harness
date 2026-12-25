//! Designated-window ScreenCaptureKit capture boundary shared with live preview and remote stream publisher.

use std::sync::Arc;

use bytes::Bytes;
use thiserror::Error;
use tokio::sync::watch;

use crate::core::Result;

/// One captured BGRA8888 frame from a designated window.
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
    pub(crate) fn new(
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

/// Opens a ScreenCaptureKit stream for a single designated window without showing a permission prompt.
pub fn open(_target: WindowTarget, _options: CaptureOptions) -> Result<CaptureSession> {
    Err(Box::new(CaptureError::Unavailable))
}
