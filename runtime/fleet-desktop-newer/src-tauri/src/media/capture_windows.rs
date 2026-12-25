//! Windows designated-window capture using `Windows.Graphics.Capture` + Direct3D11.
//!
//! Security & lifecycle invariants (matching `capture.rs` on macOS and `computer-capture.ts`):
//! - Captures strictly one designated `HWND` via `IGraphicsCaptureItemInterop::CreateForWindow`
//!   (never falls back to monitor capture).
//! - Verifies window identity by `(HWND, PID, process_start)` before opening, right after creating
//!   the capture item, right after starting capture, and periodically while streaming.
//! - Rejects closed, hidden, or minimized (`IsIconic`) windows at open time and closes the frame
//!   channel promptly when the target window closes, minimizes, or changes owner/process.
//! - Recreates the `Direct3D11CaptureFramePool` whenever the window content size changes.
//! - Requests `DirectXPixelFormat::B8G8R8A8UIntNormalized` so DWM outputs SDR sRGB BGRA8888,
//!   matching macOS `kCVPixelFormatType_32BGRA` + `kCGColorSpaceSRGB`.
//! - Sets `IsCursorCaptureEnabled = true` and `IsBorderRequired = true`, matching Electron's
//!   `getDisplayMedia` live window capture behavior on Windows.

use std::{
    ffi::c_void,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    },
    time::{Duration, Instant},
};

use parking_lot::Mutex;
use tokio::sync::watch;
use windows::{
    core::{Interface, Ref},
    Foundation::TypedEventHandler,
    Graphics::{
        Capture::{
            Direct3D11CaptureFramePool, GraphicsCaptureItem, GraphicsCaptureSession,
        },
        DirectX::{Direct3D11::IDirect3DDevice, DirectXPixelFormat},
        SizeInt32,
    },
    Win32::{
        Foundation::{CloseHandle, FILETIME, HANDLE, HWND, STILL_ACTIVE},
        Graphics::{
            Direct3D::{D3D_DRIVER_TYPE_HARDWARE, D3D_DRIVER_TYPE_WARP},
            Direct3D11::{
                D3D11CreateDevice, ID3D11Device, ID3D11DeviceContext, ID3D11Multithread,
                ID3D11Texture2D, D3D11_CPU_ACCESS_READ, D3D11_CREATE_DEVICE_BGRA_SUPPORT,
                D3D11_MAPPED_SUBRESOURCE, D3D11_MAP_READ, D3D11_SDK_VERSION,
                D3D11_TEXTURE2D_DESC, D3D11_USAGE_STAGING,
            },
            Dxgi::{Common::DXGI_SAMPLE_DESC, IDXGIDevice},
        },
        System::{
            Threading::{
                GetExitCodeProcess, GetProcessTimes, OpenProcess,
                PROCESS_QUERY_LIMITED_INFORMATION,
            },
            WinRT::{
                Direct3D11::{
                    CreateDirect3D11DeviceFromDXGIDevice, IDirect3DDxgiInterfaceAccess,
                },
                Graphics::Capture::IGraphicsCaptureItemInterop,
                RoInitialize, RO_INIT_MULTITHREADED,
            },
        },
        UI::WindowsAndMessaging::{
            GetWindowThreadProcessId, IsIconic, IsWindow, IsWindowVisible,
        },
    },
};

use crate::core::Result;

use super::{
    compute_capture_size, filetime_to_unix_secs, pack_and_scale_bgra, process_start_matches,
    CaptureError, CaptureOptions, CaptureSession, Frame, WindowTarget,
};

const WATCHDOG_INTERVAL: Duration = Duration::from_millis(500);
const FRAME_POOL_BUFFERS: i32 = 2;

struct OwnedHandle(HANDLE);

impl Drop for OwnedHandle {
    fn drop(&mut self) {
        if !self.0.is_invalid() {
            unsafe {
                let _ = CloseHandle(self.0);
            }
        }
    }
}

/// Windows has no macOS-style Screen Recording TCC prompt; live window capture is available
/// whenever the OS supports `Windows.Graphics.Capture`.
pub(super) fn has_screen_recording_permission() -> bool {
    true
}

fn hwnd_of(window_id: u32) -> HWND {
    HWND(window_id as usize as *mut c_void)
}

/// Returns the process launch time in Unix epoch seconds via `GetProcessTimes`, or `None` if the
/// process has exited or cannot be queried.
fn process_launch_secs(pid: i32) -> Option<f64> {
    if pid <= 0 {
        return None;
    }
    unsafe {
        let raw = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid as u32).ok()?;
        let handle = OwnedHandle(raw);

        let mut exit_code: u32 = 0;
        if GetExitCodeProcess(handle.0, &mut exit_code).is_ok()
            && exit_code != STILL_ACTIVE.0 as u32
        {
            return None;
        }

        let mut created = FILETIME::default();
        let mut exited = FILETIME::default();
        let mut kernel = FILETIME::default();
        let mut user = FILETIME::default();
        GetProcessTimes(handle.0, &mut created, &mut exited, &mut kernel, &mut user).ok()?;
        filetime_to_unix_secs(created.dwLowDateTime, created.dwHighDateTime)
    }
}

fn is_process_alive(pid: i32) -> bool {
    if pid <= 0 {
        return false;
    }
    unsafe {
        let Ok(raw) = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid as u32) else {
            return false;
        };
        let handle = OwnedHandle(raw);
        let mut exit_code: u32 = 0;
        GetExitCodeProcess(handle.0, &mut exit_code).is_ok()
            && exit_code == STILL_ACTIVE.0 as u32
    }
}

/// Verifies that `target.window_id` is a valid visible `HWND` owned by `target.pid` whose
/// process launch timestamp matches `target.process_start` when provided.
pub(super) fn verify_window_identity(target: WindowTarget) -> bool {
    if target.window_id == 0 || target.pid <= 0 {
        return false;
    }
    if let Some(expected_start) = target.process_start {
        let Some(observed) = process_launch_secs(target.pid) else {
            return false;
        };
        if !process_start_matches(expected_start, observed) {
            return false;
        }
    } else if !is_process_alive(target.pid) {
        return false;
    }

    let hwnd = hwnd_of(target.window_id);
    unsafe {
        if !IsWindow(Some(hwnd)).as_bool() {
            return false;
        }
        let mut owner_pid: u32 = 0;
        GetWindowThreadProcessId(hwnd, Some(&mut owner_pid));
        if owner_pid != target.pid as u32 {
            return false;
        }
        if !IsWindowVisible(hwnd).as_bool() {
            return false;
        }
    }
    true
}

/// Returns `true` when the target window matches identity AND is not minimized (`IsIconic`).
/// DWM does not compose minimized windows, so capture rejects/ends when minimized.
fn is_window_capturable(target: WindowTarget) -> bool {
    if !verify_window_identity(target) {
        return false;
    }
    let hwnd = hwnd_of(target.window_id);
    unsafe { !IsIconic(hwnd).as_bool() }
}

fn create_d3d_resources() -> Result<(ID3D11Device, ID3D11DeviceContext, IDirect3DDevice)> {
    let mut device: Option<ID3D11Device> = None;
    let mut context: Option<ID3D11DeviceContext> = None;

    // Prefer hardware D3D11; fall back to WARP software adapter (VMs / headless / remote sessions).
    let hw_ok = unsafe {
        D3D11CreateDevice(
            None,
            D3D_DRIVER_TYPE_HARDWARE,
            Default::default(),
            D3D11_CREATE_DEVICE_BGRA_SUPPORT,
            None,
            D3D11_SDK_VERSION,
            Some(&mut device),
            None,
            Some(&mut context),
        )
        .is_ok()
    };
    if !hw_ok {
        device = None;
        context = None;
        unsafe {
            D3D11CreateDevice(
                None,
                D3D_DRIVER_TYPE_WARP,
                Default::default(),
                D3D11_CREATE_DEVICE_BGRA_SUPPORT,
                None,
                D3D11_SDK_VERSION,
                Some(&mut device),
                None,
                Some(&mut context),
            )
            .map_err(|err| -> Box<dyn std::error::Error + Send + Sync> {
                Box::new(CaptureError::Failed(format!("D3D11CreateDevice failed: {err}")))
            })?;
        }
    }

    let device = device.ok_or_else(|| Box::new(CaptureError::Unavailable))?;
    let context = context.ok_or_else(|| Box::new(CaptureError::Unavailable))?;

    if let Ok(multithread) = device.cast::<ID3D11Multithread>() {
        unsafe {
            let _ = multithread.SetMultithreadProtected(true);
        }
    }

    let dxgi_device: IDXGIDevice = device
        .cast()
        .map_err(|err| -> Box<dyn std::error::Error + Send + Sync> {
            Box::new(CaptureError::Failed(format!("QI IDXGIDevice failed: {err}")))
        })?;
    let inspectable = unsafe {
        CreateDirect3D11DeviceFromDXGIDevice(&dxgi_device).map_err(
            |err| -> Box<dyn std::error::Error + Send + Sync> {
                Box::new(CaptureError::Failed(format!(
                    "CreateDirect3D11DeviceFromDXGIDevice failed: {err}"
                )))
            },
        )?
    };
    let winrt_device: IDirect3DDevice = inspectable
        .cast()
        .map_err(|err| -> Box<dyn std::error::Error + Send + Sync> {
            Box::new(CaptureError::Failed(format!("QI IDirect3DDevice failed: {err}")))
        })?;

    Ok((device, context, winrt_device))
}

fn create_window_capture_item(hwnd: HWND) -> Result<GraphicsCaptureItem> {
    let interop: IGraphicsCaptureItemInterop =
        windows::core::factory::<GraphicsCaptureItem, IGraphicsCaptureItemInterop>().map_err(
            |err| -> Box<dyn std::error::Error + Send + Sync> {
                Box::new(CaptureError::Failed(format!(
                    "IGraphicsCaptureItemInterop unavailable: {err}"
                )))
            },
        )?;
    unsafe {
        interop
            .CreateForWindow::<GraphicsCaptureItem>(hwnd)
            .map_err(|_| -> Box<dyn std::error::Error + Send + Sync> {
                Box::new(CaptureError::Unavailable)
            })
    }
}

struct StagingSurface {
    texture: ID3D11Texture2D,
    width: u32,
    height: u32,
    format: windows::Win32::Graphics::Dxgi::Common::DXGI_FORMAT,
}

struct RuntimeInner {
    pool_size: SizeInt32,
    staging: Option<StagingSurface>,
    last_emit_at: Option<Instant>,
    last_verify_at: Instant,
    session: Option<GraphicsCaptureSession>,
    pool: Option<Direct3D11CaptureFramePool>,
    item: Option<GraphicsCaptureItem>,
    frame_token: Option<i64>,
    closed_token: Option<i64>,
}

struct SharedState {
    target: WindowTarget,
    options: CaptureOptions,
    min_frame_interval: Duration,
    started_at: Instant,
    stopped: AtomicBool,
    sender: Mutex<Option<watch::Sender<Option<Arc<Frame>>>>>,
    d3d_device: ID3D11Device,
    d3d_context: ID3D11DeviceContext,
    winrt_device: IDirect3DDevice,
    runtime: Mutex<RuntimeInner>,
}

// SAFETY: `d3d_device` has `ID3D11Multithread::SetMultithreadProtected(true)` enabled, the frame
// pool is created free-threaded (`CreateFreeThreaded`), `GraphicsCaptureItem` / `IDirect3DDevice`
// are agile WinRT interfaces, and every access to `d3d_context`, `staging`, `pool`, `session`, and
// `item` is serialized under `self.runtime`.
unsafe impl Send for SharedState {}
unsafe impl Sync for SharedState {}

impl SharedState {
    fn close_all(&self) {
        self.stopped.store(true, Ordering::SeqCst);
        let _ = self.sender.lock().take();

        let (session, pool, item, frame_token, closed_token) = {
            let mut rt = self.runtime.lock();
            rt.staging = None;
            (
                rt.session.take(),
                rt.pool.take(),
                rt.item.take(),
                rt.frame_token.take(),
                rt.closed_token.take(),
            )
        };

        if let (Some(p), Some(tok)) = (&pool, frame_token) {
            let _ = p.RemoveFrameArrived(tok);
        }
        if let (Some(it), Some(tok)) = (&item, closed_token) {
            let _ = it.RemoveClosed(tok);
        }
        if let Some(s) = session {
            let _ = s.Close();
        }
        if let Some(p) = pool {
            let _ = p.Close();
        }
    }

    fn handle_frame_arrived(&self, pool: &Direct3D11CaptureFramePool) {
        let Ok(frame) = pool.TryGetNextFrame() else {
            return;
        };
        if self.stopped.load(Ordering::Acquire) {
            let _ = frame.Close();
            return;
        }

        let mut rt = self.runtime.lock();
        if self.stopped.load(Ordering::Acquire) {
            let _ = frame.Close();
            return;
        }

        let Ok(content_size) = frame.ContentSize() else {
            let _ = frame.Close();
            return;
        };

        let size_changed =
            content_size.Width != rt.pool_size.Width || content_size.Height != rt.pool_size.Height;

        let should_verify = size_changed || rt.last_verify_at.elapsed() >= WATCHDOG_INTERVAL;
        if should_verify {
            rt.last_verify_at = Instant::now();
            if !is_window_capturable(self.target) {
                drop(rt);
                let _ = frame.Close();
                self.close_all();
                return;
            }
        }

        if content_size.Width < 2 || content_size.Height < 2 {
            let _ = frame.Close();
            return;
        }

        // Pace GPU->CPU readback to the requested FPS cap, while still handling pool resize below.
        let now = Instant::now();
        let should_emit = match rt.last_emit_at {
            Some(last) => now.saturating_duration_since(last) >= self.min_frame_interval,
            None => true,
        };

        let extracted = if should_emit {
            self.extract_frame_locked(&mut rt, &frame, content_size)
        } else {
            None
        };

        // Always release the current frame buffer BEFORE recreating the frame pool (WGC contract).
        let _ = frame.Close();

        // Recreate the frame pool whenever the window's captured content dimensions change.
        if size_changed
            && pool
                .Recreate(
                    &self.winrt_device,
                    DirectXPixelFormat::B8G8R8A8UIntNormalized,
                    FRAME_POOL_BUFFERS,
                    content_size,
                )
                .is_ok()
        {
            rt.pool_size = content_size;
            rt.staging = None;
        }

        if let Some(captured) = extracted {
            rt.last_emit_at = Some(now);
            let guard = self.sender.lock();
            if let Some(tx) = guard.as_ref() {
                tx.send_replace(Some(Arc::new(captured)));
            }
        }
    }

    fn extract_frame_locked(
        &self,
        rt: &mut RuntimeInner,
        frame: &windows::Graphics::Capture::Direct3D11CaptureFrame,
        content_size: SizeInt32,
    ) -> Option<Frame> {
        let surface = frame.Surface().ok()?;
        let access: IDirect3DDxgiInterfaceAccess = surface.cast().ok()?;
        let src_tex: ID3D11Texture2D = unsafe { access.GetInterface().ok()? };

        let mut desc = D3D11_TEXTURE2D_DESC::default();
        unsafe {
            src_tex.GetDesc(&mut desc);
        }
        let src_w = (content_size.Width as u32).min(desc.Width);
        let src_h = (content_size.Height as u32).min(desc.Height);
        if src_w < 2 || src_h < 2 {
            return None;
        }

        let need_new_staging = match rt.staging.as_ref() {
            Some(s) => s.width != desc.Width || s.height != desc.Height || s.format != desc.Format,
            None => true,
        };
        if need_new_staging {
            let staging_desc = D3D11_TEXTURE2D_DESC {
                Width: desc.Width,
                Height: desc.Height,
                MipLevels: 1,
                ArraySize: 1,
                Format: desc.Format,
                SampleDesc: DXGI_SAMPLE_DESC {
                    Count: 1,
                    Quality: 0,
                },
                Usage: D3D11_USAGE_STAGING,
                BindFlags: 0,
                CPUAccessFlags: D3D11_CPU_ACCESS_READ.0 as u32,
                MiscFlags: 0,
            };
            let mut created: Option<ID3D11Texture2D> = None;
            unsafe {
                self.d3d_device
                    .CreateTexture2D(&staging_desc, None, Some(&mut created))
                    .ok()?;
            }
            let texture = created?;
            rt.staging = Some(StagingSurface {
                texture,
                width: desc.Width,
                height: desc.Height,
                format: desc.Format,
            });
        }

        let staging_tex = &rt.staging.as_ref()?.texture;
        unsafe {
            self.d3d_context.CopyResource(staging_tex, &src_tex);
        }

        let mut mapped = D3D11_MAPPED_SUBRESOURCE::default();
        unsafe {
            self.d3d_context
                .Map(staging_tex, 0, D3D11_MAP_READ, 0, Some(&mut mapped))
                .ok()?;
        }

        struct UnmapGuard<'a> {
            ctx: &'a ID3D11DeviceContext,
            tex: &'a ID3D11Texture2D,
        }
        impl Drop for UnmapGuard<'_> {
            fn drop(&mut self) {
                unsafe {
                    self.ctx.Unmap(self.tex, 0);
                }
            }
        }
        let _unmap = UnmapGuard {
            ctx: &self.d3d_context,
            tex: staging_tex,
        };

        if mapped.pData.is_null() {
            return None;
        }
        let row_pitch = mapped.RowPitch as usize;
        let total_mapped = row_pitch.checked_mul(desc.Height as usize)?;
        let raw_slice = unsafe { std::slice::from_raw_parts(mapped.pData.cast::<u8>(), total_mapped) };

        let (out_w, out_h) = compute_capture_size(
            src_w as f64,
            src_h as f64,
            self.options.max_width,
            self.options.max_height,
        );
        let bgra = pack_and_scale_bgra(raw_slice, src_w, src_h, row_pitch, out_w, out_h)?;
        let timestamp_us = self.started_at.elapsed().as_micros() as u64;

        Some(Frame {
            width: out_w,
            height: out_h,
            stride: out_w * 4,
            timestamp_us,
            bgra,
        })
    }
}

pub(super) fn open(target: WindowTarget, options: CaptureOptions) -> Result<CaptureSession> {
    // Ensure WinRT is initialized on this worker thread (ignore RPC_E_CHANGED_MODE if already STA).
    unsafe {
        let _ = RoInitialize(RO_INIT_MULTITHREADED);
    }

    if !GraphicsCaptureSession::IsSupported().unwrap_or(false) {
        return Err(Box::new(CaptureError::Unavailable));
    }

    // 1. Pre-check window identity & non-minimized state before touching WGC.
    if !is_window_capturable(target) {
        return Err(Box::new(CaptureError::Unavailable));
    }

    let (d3d_device, d3d_context, winrt_device) = create_d3d_resources()?;
    let hwnd = hwnd_of(target.window_id);
    let item = create_window_capture_item(hwnd)?;

    // 2. Re-verify window identity right after creating the capture item.
    if !is_window_capturable(target) {
        return Err(Box::new(CaptureError::Unavailable));
    }

    let initial_size = item
        .Size()
        .map_err(|_| -> Box<dyn std::error::Error + Send + Sync> {
            Box::new(CaptureError::Unavailable)
        })?;
    if initial_size.Width < 2 || initial_size.Height < 2 {
        return Err(Box::new(CaptureError::Unavailable));
    }

    // Free-threaded frame pool in SDR sRGB (`B8G8R8A8UIntNormalized`), no UI DispatcherQueue needed.
    let pool = Direct3D11CaptureFramePool::CreateFreeThreaded(
        &winrt_device,
        DirectXPixelFormat::B8G8R8A8UIntNormalized,
        FRAME_POOL_BUFFERS,
        initial_size,
    )
    .map_err(|err| -> Box<dyn std::error::Error + Send + Sync> {
        Box::new(CaptureError::Failed(format!(
            "CreateFreeThreaded failed: {err}"
        )))
    })?;

    let session = pool
        .CreateCaptureSession(&item)
        .map_err(|err| -> Box<dyn std::error::Error + Send + Sync> {
            let _ = pool.Close();
            Box::new(CaptureError::Failed(format!(
                "CreateCaptureSession failed: {err}"
            )))
        })?;

    // Match Electron `getDisplayMedia` live window capture behavior (cursor shown, yellow capture border kept).
    let _ = session.SetIsCursorCaptureEnabled(true);
    let _ = session.SetIsBorderRequired(true);

    let (tx, rx) = watch::channel::<Option<Arc<Frame>>>(None);
    let clamped_fps = options.fps.clamp(1, 60);
    let min_frame_interval = Duration::from_secs_f64(1.0 / clamped_fps as f64);

    let state = Arc::new(SharedState {
        target,
        options,
        min_frame_interval,
        started_at: Instant::now(),
        stopped: AtomicBool::new(false),
        sender: Mutex::new(Some(tx)),
        d3d_device,
        d3d_context,
        winrt_device,
        runtime: Mutex::new(RuntimeInner {
            pool_size: initial_size,
            staging: None,
            last_emit_at: None,
            last_verify_at: Instant::now(),
            session: Some(session.clone()),
            pool: Some(pool.clone()),
            item: Some(item.clone()),
            frame_token: None,
            closed_token: None,
        }),
    });

    let frame_token = {
        let st = Arc::clone(&state);
        pool.FrameArrived(&TypedEventHandler::new(
            move |sender: Ref<Direct3D11CaptureFramePool>, _| {
                if let Some(pool) = sender.as_ref() {
                    st.handle_frame_arrived(pool);
                }
                Ok(())
            },
        ))
        .map_err(|err| -> Box<dyn std::error::Error + Send + Sync> {
            state.close_all();
            Box::new(CaptureError::Failed(format!("FrameArrived failed: {err}")))
        })?
    };

    let closed_token = {
        let st = Arc::clone(&state);
        item.Closed(&TypedEventHandler::new(
            move |_sender: Ref<GraphicsCaptureItem>, _| {
                st.close_all();
                Ok(())
            },
        ))
        .map_err(|err| -> Box<dyn std::error::Error + Send + Sync> {
            let _ = pool.RemoveFrameArrived(frame_token);
            state.close_all();
            Box::new(CaptureError::Failed(format!("Item.Closed failed: {err}")))
        })?
    };

    {
        let mut rt = state.runtime.lock();
        rt.frame_token = Some(frame_token);
        rt.closed_token = Some(closed_token);
    }

    if let Err(err) = session.StartCapture() {
        state.close_all();
        return Err(Box::new(CaptureError::Failed(format!(
            "StartCapture failed: {err}"
        ))));
    }

    // 3. Post-start identity & minimized verification so a race during StartCapture never leaks frames.
    if !is_window_capturable(target) {
        state.close_all();
        return Err(Box::new(CaptureError::Unavailable));
    }

    let watchdog_stop = Arc::new(AtomicBool::new(false));
    {
        let st = Arc::clone(&state);
        let stop_flag = Arc::clone(&watchdog_stop);
        let _ = std::thread::Builder::new()
            .name("fleet-capture-watchdog".into())
            .spawn(move || {
                while !stop_flag.load(Ordering::Acquire) && !st.stopped.load(Ordering::Acquire) {
                    std::thread::sleep(WATCHDOG_INTERVAL);
                    if stop_flag.load(Ordering::Acquire) || st.stopped.load(Ordering::Acquire) {
                        break;
                    }
                    if !is_window_capturable(st.target) {
                        st.close_all();
                        break;
                    }
                }
            });
    }

    Ok(CaptureSession::new(rx, move || {
        watchdog_stop.store(true, Ordering::SeqCst);
        state.close_all();
    }))
}
