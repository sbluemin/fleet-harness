//! Per-channel screen recorder. Ports runtime/fleet-desktop/src/recorder.ts.

use std::{
    collections::HashMap,
    future::Future,
    pin::Pin,
    sync::{
        atomic::{AtomicBool, AtomicUsize, Ordering},
        Arc,
    },
    time::{Duration, Instant},
};

use base64::Engine;
use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use tokio::sync::{mpsc, oneshot, watch};
use tokio_util::sync::CancellationToken;

use super::record_webp::{
    RecordRegion, WebpEncoder, DESKTOP_RECORD_CAPTURE_GAP_MS, DESKTOP_RECORD_FRAME_MS,
    DESKTOP_RECORD_MAX_BYTES, DESKTOP_RECORD_MAX_CAPTURE_GAPS, DESKTOP_RECORD_MAX_EDGE,
    DESKTOP_RECORD_MAX_MS,
};

const MAX_PENDING_BYTES: usize = 8 * 1024 * 1024;
const MAX_QUEUED_FRAMES: usize = 8;
const RETAIN_MS: u64 = 120_000;

#[derive(Debug, Clone, Deserialize)]
#[serde(tag = "action", rename_all = "lowercase")]
pub enum RecordCommand {
    Start {
        id: String,
        #[serde(default)]
        region: Option<RecordRegion>,
    },
    Stop {
        id: String,
    },
    Cancel {
        id: String,
    },
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CaptureGap {
    pub at_ms: u32,
    pub duration_ms: u32,
}

#[derive(Debug, Clone, Serialize)]
#[serde(tag = "status", rename_all = "lowercase")]
pub enum RecordReply {
    Started,
    Cancelled,
    #[serde(rename_all = "camelCase")]
    Stopped {
        webp_base64: String,
        width: u32,
        height: u32,
        frames: usize,
        duration_ms: u32,
        max_capture_gap_ms: u32,
        #[serde(skip_serializing_if = "Vec::is_empty")]
        capture_gaps: Vec<CaptureGap>,
    },
}

pub type CaptureFn = Arc<dyn Fn() -> Pin<Box<dyn Future<Output = Result<Vec<u8>, &'static str>> + Send>> + Send + Sync>;
pub type EndFn = Arc<dyn Fn() + Send + Sync>;

struct Job {
    cancel: CancellationToken,
    stop: CancellationToken,
    result_rx: watch::Receiver<Option<Result<RecordReply, &'static str>>>,
}

struct State {
    jobs: HashMap<String, Arc<Job>>,
    active_id: Option<String>,
    disposed: bool,
}

#[derive(Clone)]
pub struct Recorder {
    state: Arc<Mutex<State>>,
}

impl Recorder {
    pub fn new() -> Self {
        Self {
            state: Arc::new(Mutex::new(State {
                jobs: HashMap::new(),
                active_id: None,
                disposed: false,
            })),
        }
    }

    pub fn dispose(&self) {
        let jobs: Vec<Arc<Job>> = {
            let mut state = self.state.lock();
            state.disposed = true;
            state.active_id = None;
            state.jobs.drain().map(|(_, job)| job).collect()
        };
        for job in jobs {
            job.cancel.cancel();
            job.stop.cancel();
        }
    }

    fn discard(&self, id: &str, expected: &Arc<Job>) {
        let removed = {
            let mut state = self.state.lock();
            if state.jobs.get(id).is_some_and(|job| Arc::ptr_eq(job, expected)) {
                if state.active_id.as_deref() == Some(id) {
                    state.active_id = None;
                }
                state.jobs.remove(id)
            } else {
                None
            }
        };
        if let Some(job) = removed {
            job.cancel.cancel();
            job.stop.cancel();
        }
    }

    pub async fn run(
        &self,
        command: RecordCommand,
        capture: Option<CaptureFn>,
        on_capture_end: Option<EndFn>,
    ) -> Result<RecordReply, &'static str> {
        match command {
            RecordCommand::Cancel { id } => {
                let current = self.state.lock().jobs.get(&id).cloned();
                if let Some(job) = current {
                    self.discard(&id, &job);
                }
                Ok(RecordReply::Cancelled)
            }
            RecordCommand::Stop { id } => {
                let job = {
                    let state = self.state.lock();
                    if state.disposed {
                        return Err("record_disconnected");
                    }
                    let current = state.jobs.get(&id).cloned().ok_or("record_not_found")?;
                    if current.stop.is_cancelled() {
                        return Err("record_not_found");
                    }
                    current
                };
                job.stop.cancel();
                let mut rx = job.result_rx.clone();
                let outcome = loop {
                    if let Some(result) = rx.borrow().clone() {
                        break result;
                    }
                    if rx.changed().await.is_err() {
                        break Err("record_capture_failed");
                    }
                };
                let was_cancelled = job.cancel.is_cancelled();
                self.discard(&id, &job);
                if was_cancelled {
                    return Err("record_cancelled");
                }
                outcome
            }
            RecordCommand::Start { id, region } => {
                let capture = capture.ok_or("record_no_target")?;
                let cancel = CancellationToken::new();
                let stop = CancellationToken::new();
                let (result_tx, result_rx) = watch::channel(None);
                let job = Arc::new(Job {
                    cancel: cancel.clone(),
                    stop: stop.clone(),
                    result_rx: result_rx.clone(),
                });
                {
                    let mut state = self.state.lock();
                    if state.disposed {
                        return Err("record_disconnected");
                    }
                    if state.active_id.is_some() || state.jobs.contains_key(&id) || state.jobs.len() >= 3 {
                        return Err("record_busy");
                    }
                    state.active_id = Some(id.clone());
                    state.jobs.insert(id.clone(), job.clone());
                }

                let (ready_tx, ready_rx) = oneshot::channel::<()>();
                let recorder_clone = self.clone();
                let job_clone = job.clone();
                let id_clone = id.clone();

                // Watchdog: cancel if recording runs past max duration + 5s.
                let watchdog_cancel = cancel.clone();
                let watchdog = tokio::spawn(async move {
                    tokio::time::sleep(Duration::from_millis(DESKTOP_RECORD_MAX_MS as u64 + 5_000)).await;
                    watchdog_cancel.cancel();
                });

                let task_cancel = cancel.clone();
                let task_stop = stop.clone();
                tokio::spawn(async move {
                    let outcome = tokio::select! {
                        biased;
                        _ = task_cancel.cancelled() => Err("record_cancelled"),
                        res = record_loop(region, capture, ready_tx, task_cancel.clone(), task_stop) => res,
                    };
                    watchdog.abort();
                    if let Some(end_fn) = on_capture_end {
                        end_fn();
                    }
                    {
                        let mut state = recorder_clone.state.lock();
                        if state.active_id.as_deref() == Some(id_clone.as_str()) {
                            state.active_id = None;
                        }
                    }
                    let _ = result_tx.send(Some(outcome));

                    // Retain completed result for RETAIN_MS unless discarded earlier.
                    let expire_recorder = recorder_clone.clone();
                    let expire_id = id_clone.clone();
                    let expire_job = job_clone.clone();
                    tokio::spawn(async move {
                        tokio::select! {
                            _ = tokio::time::sleep(Duration::from_millis(RETAIN_MS)) => {
                                expire_recorder.discard(&expire_id, &expire_job);
                            }
                            _ = expire_job.cancel.cancelled() => {}
                        }
                    });
                });

                let mut wait_res = result_rx;
                tokio::select! {
                    biased;
                    ready = ready_rx => {
                        if ready.is_ok() && !cancel.is_cancelled() {
                            return Ok(RecordReply::Started);
                        }
                    }
                    _ = async {
                        loop {
                            if wait_res.borrow().is_some() { break; }
                            if wait_res.changed().await.is_err() { break; }
                        }
                    } => {}
                }
                let final_err = wait_res
                    .borrow()
                    .clone()
                    .and_then(|r| r.err())
                    .unwrap_or("record_cancelled");
                self.discard(&id, &job);
                Err(final_err)
            }
        }
    }
}

enum EncodeMsg {
    Frame { bytes: Vec<u8>, at_ms: u32 },
    Finish { at_ms: u32, reply: oneshot::Sender<Result<super::record_webp::EncodedClip, &'static str>> },
}

async fn record_loop(
    region: Option<RecordRegion>,
    capture: CaptureFn,
    ready_tx: oneshot::Sender<()>,
    cancel: CancellationToken,
    stop: CancellationToken,
) -> Result<RecordReply, &'static str> {
    let mut encoder = WebpEncoder::new(DESKTOP_RECORD_MAX_BYTES, DESKTOP_RECORD_MAX_EDGE, region)?;

    if cancel.is_cancelled() {
        return Err("record_cancelled");
    }
    let first_image = capture().await?;
    if cancel.is_cancelled() {
        return Err("record_cancelled");
    }

    // Encode first frame synchronously on a blocking thread before resolving start.
    let first_clone = first_image.clone();
    let (encoder, first_res) = tokio::task::spawn_blocking(move || {
        let res = encoder.add_frame(&first_clone, 0);
        (encoder, res)
    })
    .await
    .map_err(|_| "record_encode_failed")?;
    first_res?;

    let start = Instant::now();
    let _ = ready_tx.send(());

    let (enc_tx, mut enc_rx) = mpsc::unbounded_channel::<EncodeMsg>();
    let queued_frames = Arc::new(AtomicUsize::new(0));
    let pending_bytes = Arc::new(AtomicUsize::new(0));
    let encode_failed = Arc::new(AtomicBool::new(false));
    let enc_error: Arc<Mutex<Option<&'static str>>> = Arc::new(Mutex::new(None));

    let q_frames_worker = queued_frames.clone();
    let p_bytes_worker = pending_bytes.clone();
    let failed_worker = encode_failed.clone();
    let err_worker = enc_error.clone();
    let cancel_worker = cancel.clone();

    let worker = tokio::task::spawn_blocking(move || {
        let mut encoder = encoder;
        while let Some(msg) = enc_rx.blocking_recv() {
            match msg {
                EncodeMsg::Frame { bytes, at_ms } => {
                    let len = bytes.len();
                    if !failed_worker.load(Ordering::Relaxed) && !cancel_worker.is_cancelled() {
                        if let Err(code) = encoder.add_frame(&bytes, at_ms) {
                            *err_worker.lock() = Some(code);
                            failed_worker.store(true, Ordering::Relaxed);
                        }
                    }
                    q_frames_worker.fetch_sub(1, Ordering::Relaxed);
                    p_bytes_worker.fetch_sub(len, Ordering::Relaxed);
                }
                EncodeMsg::Finish { at_ms, reply } => {
                    let result = if cancel_worker.is_cancelled() {
                        Err("record_cancelled")
                    } else if let Some(code) = *err_worker.lock() {
                        Err(code)
                    } else {
                        encoder.finish(at_ms)
                    };
                    let _ = reply.send(result);
                    break;
                }
            }
        }
    });

    let mut previous = first_image;
    let mut last_capture_at: u32 = 0;
    let mut max_capture_gap_ms: u32 = 0;
    let mut raw_gaps: Vec<(u32, u32)> = Vec::new();
    let mut note_gap = |start_ms: u32, end_ms: u32| {
        let gap = end_ms.saturating_sub(start_ms);
        if gap > max_capture_gap_ms {
            max_capture_gap_ms = gap;
        }
        if gap >= DESKTOP_RECORD_CAPTURE_GAP_MS && raw_gaps.len() < DESKTOP_RECORD_MAX_CAPTURE_GAPS {
            raw_gaps.push((start_ms, gap));
        }
    };

    while !stop.is_cancelled() && !cancel.is_cancelled() && !encode_failed.load(Ordering::Relaxed) {
        let at = start.elapsed().as_millis().min(u32::MAX as u128) as u32;
        if at >= DESKTOP_RECORD_MAX_MS {
            break;
        }
        if queued_frames.load(Ordering::Relaxed) < MAX_QUEUED_FRAMES
            && pending_bytes.load(Ordering::Relaxed) < MAX_PENDING_BYTES
        {
            let image = capture().await?;
            if cancel.is_cancelled() {
                return Err("record_cancelled");
            }
            let captured_at = (start.elapsed().as_millis().min(DESKTOP_RECORD_MAX_MS as u128)) as u32;
            note_gap(last_capture_at, captured_at);
            last_capture_at = captured_at;
            if image != previous {
                let len = image.len();
                previous = image.clone();
                queued_frames.fetch_add(1, Ordering::Relaxed);
                pending_bytes.fetch_add(len, Ordering::Relaxed);
                let _ = enc_tx.send(EncodeMsg::Frame {
                    bytes: image,
                    at_ms: at.max(1),
                });
            }
        }
        let target_ms = (at as u64 + DESKTOP_RECORD_FRAME_MS).min(DESKTOP_RECORD_MAX_MS as u64);
        let elapsed_ms = start.elapsed().as_millis() as u64;
        if target_ms > elapsed_ms {
            let wait = Duration::from_millis(target_ms - elapsed_ms);
            tokio::select! {
                _ = tokio::time::sleep(wait) => {}
                _ = stop.cancelled() => {}
                _ = cancel.cancelled() => return Err("record_cancelled"),
            }
        }
    }

    if cancel.is_cancelled() {
        return Err("record_cancelled");
    }

    let duration = (start.elapsed().as_millis().min(DESKTOP_RECORD_MAX_MS as u128)) as u32;
    note_gap(last_capture_at, duration);

    let (finish_tx, finish_rx) = oneshot::channel();
    let _ = enc_tx.send(EncodeMsg::Finish {
        at_ms: duration.max(1),
        reply: finish_tx,
    });
    let clip = finish_rx.await.map_err(|_| "record_encode_failed")??;
    let _ = worker.await;

    let capture_gaps: Vec<CaptureGap> = raw_gaps
        .into_iter()
        .map(|(start_ms, dur)| CaptureGap {
            at_ms: start_ms.saturating_sub(clip.lead_trim_ms).min(clip.duration_ms),
            duration_ms: dur,
        })
        .collect();

    Ok(RecordReply::Stopped {
        webp_base64: base64::engine::general_purpose::STANDARD.encode(&clip.bytes),
        width: clip.width,
        height: clip.height,
        frames: clip.frames,
        duration_ms: clip.duration_ms,
        max_capture_gap_ms,
        capture_gaps,
    })
}
