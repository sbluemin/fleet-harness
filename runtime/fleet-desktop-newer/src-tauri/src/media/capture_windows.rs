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
    // Allow 10% VSync jitter so e.g. 30 fps (33.3 ms) does not alias to 20 fps (50 ms) on 60 Hz DWM.
    let min_frame_interval = Duration::from_secs_f64((1.0 / clamped_fps as f64) * 0.90);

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

#[cfg(test)]
mod live_tests {
    use super::*;
    use std::sync::atomic::{AtomicU32, Ordering};
    use std::sync::mpsc;
    use windows::{
        core::PCWSTR,
        Win32::{
            Foundation::{COLORREF, HINSTANCE, LPARAM, LRESULT, RECT, WPARAM},
            Graphics::Gdi::{
                BeginPaint, CreateSolidBrush, DeleteObject, EndPaint, FillRect, InvalidateRect,
                UpdateWindow, PAINTSTRUCT,
            },
            System::LibraryLoader::GetModuleHandleW,
            UI::WindowsAndMessaging::{
                CreateWindowExW, DefWindowProcW, DestroyWindow, DispatchMessageW, GetClientRect,
                GetMessageW, PostMessageW, PostQuitMessage, RegisterClassW, SetWindowPos,
                ShowWindow, TranslateMessage, MSG, SWP_NOACTIVATE, SWP_NOMOVE,
                SWP_NOZORDER, SW_MINIMIZE, SW_RESTORE, SW_SHOW, WM_CLOSE, WM_DESTROY, WM_ERASEBKGND,
                WM_PAINT, WM_USER, WNDCLASSW, WS_EX_TOPMOST, WS_OVERLAPPEDWINDOW, WS_POPUP,
                WS_VISIBLE,
            },
        },
    };

    const WM_APP_STOP: u32 = WM_USER + 10;

    static PAINT_COLOR: AtomicU32 = AtomicU32::new(0x0028_28E6); // COLORREF = 0x00BBGGRR
    static OCCLUDE_COLOR: AtomicU32 = AtomicU32::new(0x00FF_00FF); // Bright Magenta

    unsafe extern "system" fn target_wnd_proc(
        hwnd: HWND,
        msg: u32,
        wparam: WPARAM,
        lparam: LPARAM,
    ) -> LRESULT {
        match msg {
            WM_ERASEBKGND => LRESULT(1),
            WM_PAINT => {
                let mut ps = PAINTSTRUCT::default();
                let hdc = BeginPaint(hwnd, &mut ps);
                let mut rc = RECT::default();
                let _ = GetClientRect(hwnd, &mut rc);
                let brush = CreateSolidBrush(COLORREF(PAINT_COLOR.load(Ordering::SeqCst)));
                FillRect(hdc, &rc, brush);
                let _ = DeleteObject(brush.into());
                let _ = EndPaint(hwnd, &ps);
                LRESULT(0)
            }
            WM_APP_STOP => {
                let _ = DestroyWindow(hwnd);
                LRESULT(0)
            }
            WM_DESTROY => {
                PostQuitMessage(0);
                LRESULT(0)
            }
            _ => DefWindowProcW(hwnd, msg, wparam, lparam),
        }
    }

    unsafe extern "system" fn occlude_wnd_proc(
        hwnd: HWND,
        msg: u32,
        wparam: WPARAM,
        lparam: LPARAM,
    ) -> LRESULT {
        match msg {
            WM_ERASEBKGND => LRESULT(1),
            WM_PAINT => {
                let mut ps = PAINTSTRUCT::default();
                let hdc = BeginPaint(hwnd, &mut ps);
                let mut rc = RECT::default();
                let _ = GetClientRect(hwnd, &mut rc);
                let brush = CreateSolidBrush(COLORREF(OCCLUDE_COLOR.load(Ordering::SeqCst)));
                FillRect(hdc, &rc, brush);
                let _ = DeleteObject(brush.into());
                let _ = EndPaint(hwnd, &ps);
                LRESULT(0)
            }
            WM_DESTROY => {
                PostQuitMessage(0);
                LRESULT(0)
            }
            _ => DefWindowProcW(hwnd, msg, wparam, lparam),
        }
    }

    fn spawn_test_window(
        class_name: &str,
        title: &str,
        ex_style: windows::Win32::UI::WindowsAndMessaging::WINDOW_EX_STYLE,
        style: windows::Win32::UI::WindowsAndMessaging::WINDOW_STYLE,
        x: i32,
        y: i32,
        w: i32,
        h: i32,
        proc_fn: unsafe extern "system" fn(HWND, u32, WPARAM, LPARAM) -> LRESULT,
    ) -> (u32, std::thread::JoinHandle<()>) {
        let cls_w: Vec<u16> = class_name.encode_utf16().chain(Some(0)).collect();
        let title_w: Vec<u16> = title.encode_utf16().chain(Some(0)).collect();
        let (tx, rx) = mpsc::channel::<u32>();
        let handle = std::thread::spawn(move || unsafe {
            let hinst: HINSTANCE = GetModuleHandleW(None).unwrap().into();
            let wc = WNDCLASSW {
                lpfnWndProc: Some(proc_fn),
                hInstance: hinst,
                lpszClassName: PCWSTR(cls_w.as_ptr()),
                ..Default::default()
            };
            let _ = RegisterClassW(&wc);
            let hwnd = CreateWindowExW(
                ex_style,
                PCWSTR(cls_w.as_ptr()),
                PCWSTR(title_w.as_ptr()),
                style,
                x,
                y,
                w,
                h,
                None,
                None,
                Some(hinst),
                None,
            )
            .expect("CreateWindowExW failed");
            let _ = ShowWindow(hwnd, SW_SHOW);
            let _ = UpdateWindow(hwnd);
            let _ = tx.send(hwnd.0 as usize as u32);
            let mut msg = MSG::default();
            while GetMessageW(&mut msg, None, 0, 0).as_bool() {
                let _ = TranslateMessage(&msg);
                DispatchMessageW(&msg);
            }
        });
        let hwnd_u32 = rx.recv_timeout(Duration::from_secs(5)).expect("window spawn timed out");
        (hwnd_u32, handle)
    }

    /// Samples a 32x32 center patch and returns average (r, g, b, a) plus max channel delta from expected.
    fn sample_center_color(frame: &Frame, exp_r: u8, exp_g: u8, exp_b: u8) -> (u8, u8, u8, u8, u8) {
        let cx = frame.width / 2;
        let cy = frame.height / 2;
        let half = 16u32.min(frame.width / 4).min(frame.height / 4).max(1);
        let (mut sr, mut sg, mut sb, mut sa, mut n) = (0u64, 0u64, 0u64, 0u64, 0u64);
        let mut max_delta = 0u8;
        for y in (cy - half)..(cy + half) {
            for x in (cx - half)..(cx + half) {
                let off = (y * frame.stride + x * 4) as usize;
                let b = frame.bgra[off];
                let g = frame.bgra[off + 1];
                let r = frame.bgra[off + 2];
                let a = frame.bgra[off + 3];
                sr += r as u64;
                sg += g as u64;
                sb += b as u64;
                sa += a as u64;
                n += 1;
                max_delta = max_delta
                    .max(r.abs_diff(exp_r))
                    .max(g.abs_diff(exp_g))
                    .max(b.abs_diff(exp_b))
                    .max(a.abs_diff(255));
            }
        }
        (
            (sr / n) as u8,
            (sg / n) as u8,
            (sb / n) as u8,
            (sa / n) as u8,
            max_delta,
        )
    }

    async fn wait_for_color(
        session: &mut CaptureSession,
        hwnd: HWND,
        r: u8,
        g: u8,
        b: u8,
        timeout: Duration,
    ) -> Frame {
        let colorref = (r as u32) | ((g as u32) << 8) | ((b as u32) << 16);
        PAINT_COLOR.store(colorref, Ordering::SeqCst);
        unsafe {
            let _ = InvalidateRect(Some(hwnd), None, false);
        }
        let deadline = Instant::now() + timeout;
        let mut last_sample = None;
        while Instant::now() < deadline {
            unsafe {
                let _ = InvalidateRect(Some(hwnd), None, false);
            }
            let wait = tokio::time::timeout(Duration::from_millis(250), session.frames.changed()).await;
            if let Ok(Ok(())) = wait {
                if let Some(frame) = session.frames.borrow_and_update().clone() {
                    let s = sample_center_color(&frame, r, g, b);
                    last_sample = Some((frame.width, frame.height, s));
                    if s.4 <= 3 {
                        return (*frame).clone();
                    }
                }
            } else if let Ok(Err(_)) = wait {
                panic!("capture session closed unexpectedly while waiting for color ({r},{g},{b})");
            }
        }
        panic!("timed out waiting for color ({r},{g},{b}); last={last_sample:?}");
    }

    #[tokio::test]
    #[ignore = "requires live interactive Windows desktop session (Windows.Graphics.Capture)"]
    async fn windows_wgc_live_verification() {
        let pid = std::process::id() as i32;
        let started = process_launch_secs(pid).expect("process_launch_secs");
        let cls = format!("FleetWgcTest_{}", std::process::id());
        let (hwnd_id, wnd_thread) = spawn_test_window(
            &cls,
            "Fleet WGC Target",
            Default::default(),
            WS_OVERLAPPEDWINDOW | WS_VISIBLE,
            100,
            100,
            400,
            300,
            target_wnd_proc,
        );
        let hwnd = hwnd_of(hwnd_id);
        tokio::time::sleep(Duration::from_millis(300)).await;

        let target = WindowTarget {
            window_id: hwnd_id,
            pid,
            process_start: Some(started.round() as u64),
        };
        let opts = CaptureOptions {
            max_width: 1920,
            max_height: 1080,
            fps: 30,
        };

        let mut session = open(target, opts).expect("WGC open failed");

        // 1. Color accuracy: Red, Green, Blue, Gray (tolerance <= 3 per channel)
        let colors = [
            ("red", 230u8, 40u8, 40u8),
            ("green", 40, 220, 60),
            ("blue", 40, 80, 240),
            ("gray", 128, 128, 128),
        ];
        for (name, r, g, b) in colors {
            let f = wait_for_color(&mut session, hwnd, r, g, b, Duration::from_secs(5)).await;
            let (mr, mg, mb, ma, delta) = sample_center_color(&f, r, g, b);
            println!(
                "[WGC color] {name}: expected=({r},{g},{b},255) got=({mr},{mg},{mb},{ma}) max_delta={delta} size={}x{}",
                f.width, f.height
            );
            assert!(delta <= 3, "color {name} delta {delta} > 3");
        }

        // 2. FPS measurement over 1.5s while continuously invalidating target window
        let repainter_stop = Arc::new(AtomicBool::new(false));
        let stop_clone = Arc::clone(&repainter_stop);
        let repainter = std::thread::spawn(move || {
            let mut tick = 0u32;
            let rep_hwnd = hwnd_of(hwnd_id);
            while !stop_clone.load(Ordering::Relaxed) {
                // Alternate slightly in channel 0 so DWM actually composes new frames every tick.
                let r = 120 + (tick % 16);
                PAINT_COLOR.store(r | (128 << 8) | (128 << 16), Ordering::Relaxed);
                unsafe {
                    let _ = InvalidateRect(Some(rep_hwnd), None, false);
                }
                tick = tick.wrapping_add(1);
                std::thread::sleep(Duration::from_millis(12));
            }
        });
        let measure_start = Instant::now();
        let mut frame_count = 0u32;
        while measure_start.elapsed() < Duration::from_millis(1500) {
            if let Ok(Ok(())) =
                tokio::time::timeout(Duration::from_millis(200), session.frames.changed()).await
            {
                let _ = session.frames.borrow_and_update();
                frame_count += 1;
            }
        }
        repainter_stop.store(true, Ordering::Relaxed);
        let _ = repainter.join();
        let elapsed_s = measure_start.elapsed().as_secs_f64();
        let measured_fps = frame_count as f64 / elapsed_s;
        println!("[WGC fps] frames={frame_count} elapsed={elapsed_s:.2}s fps={measured_fps:.1}");
        assert!(measured_fps >= 10.0 && measured_fps <= 36.0, "unexpected fps={measured_fps:.1}");

        // 3. Occlusion test: place a TOPMOST Magenta window completely covering target window
        let occ_cls = format!("FleetWgcOcclude_{}", std::process::id());
        let (occ_id, occ_thread) = spawn_test_window(
            &occ_cls,
            "Fleet WGC Occluder",
            WS_EX_TOPMOST,
            WS_POPUP | WS_VISIBLE,
            60,
            60,
            520,
            420,
            occlude_wnd_proc,
        );
        let occ_hwnd = hwnd_of(occ_id);
        tokio::time::sleep(Duration::from_millis(300)).await;
        // Switch target to Green while covered by Magenta TOPMOST window.
        let occ_frame = wait_for_color(&mut session, hwnd, 40, 220, 60, Duration::from_secs(5)).await;
        let (mr, mg, mb, ma, delta) = sample_center_color(&occ_frame, 40, 220, 60);
        // Verify ZERO magenta pixels across the entire frame!
        let mut magenta_pixels = 0usize;
        for y in 0..occ_frame.height {
            for x in 0..occ_frame.width {
                let off = (y * occ_frame.stride + x * 4) as usize;
                let b = occ_frame.bgra[off];
                let g = occ_frame.bgra[off + 1];
                let r = occ_frame.bgra[off + 2];
                if r > 230 && g < 30 && b > 230 {
                    magenta_pixels += 1;
                }
            }
        }
        println!(
            "[WGC occlude] center=({mr},{mg},{mb},{ma}) delta={delta} magenta_pixels={magenta_pixels}"
        );
        assert!(delta <= 3 && magenta_pixels == 0, "occluding window bled into capture!");
        unsafe {
            let _ = PostMessageW(Some(occ_hwnd), WM_CLOSE, WPARAM(0), LPARAM(0));
        }
        let _ = occ_thread.join();

        // 4. Resize test: grow to 600x420, then shrink to 280x200
        let initial_w = occ_frame.width;
        let initial_h = occ_frame.height;
        unsafe {
            let _ = SetWindowPos(hwnd, None, 0, 0, 600, 420, SWP_NOMOVE | SWP_NOZORDER | SWP_NOACTIVATE);
            let _ = InvalidateRect(Some(hwnd), None, false);
        }
        let mut grown = None;
        let grow_deadline = Instant::now() + Duration::from_secs(5);
        while Instant::now() < grow_deadline {
            unsafe {
                let _ = InvalidateRect(Some(hwnd), None, false);
            }
            if let Ok(Ok(())) =
                tokio::time::timeout(Duration::from_millis(250), session.frames.changed()).await
            {
                if let Some(f) = session.frames.borrow_and_update().clone() {
                    if f.width > initial_w + 100 && f.height > initial_h + 60 {
                        grown = Some((f.width, f.height));
                        break;
                    }
                }
            }
        }
        let grown = grown.expect("did not observe resized larger frame");
        println!("[WGC resize grow] {initial_w}x{initial_h} -> {}x{}", grown.0, grown.1);

        unsafe {
            let _ = SetWindowPos(hwnd, None, 0, 0, 280, 200, SWP_NOMOVE | SWP_NOZORDER | SWP_NOACTIVATE);
            let _ = InvalidateRect(Some(hwnd), None, false);
        }
        let mut shrunk = None;
        let shrink_deadline = Instant::now() + Duration::from_secs(5);
        while Instant::now() < shrink_deadline {
            unsafe {
                let _ = InvalidateRect(Some(hwnd), None, false);
            }
            if let Ok(Ok(())) =
                tokio::time::timeout(Duration::from_millis(250), session.frames.changed()).await
            {
                if let Some(f) = session.frames.borrow_and_update().clone() {
                    if f.width < initial_w - 50 && f.height < initial_h - 40 {
                        let s = sample_center_color(&f, 40, 220, 60);
                        if s.4 <= 3 {
                            shrunk = Some((f.width, f.height, s.4));
                            break;
                        }
                    }
                }
            }
        }
        let shrunk = shrunk.expect("did not observe resized smaller frame with valid color");
        println!("[WGC resize shrink] {}x{} -> {}x{} (delta={})", grown.0, grown.1, shrunk.0, shrunk.1, shrunk.2);

        // 5. Minimize test: live session ends promptly AND open() rejects minimized window
        let min_start = Instant::now();
        unsafe {
            let _ = ShowWindow(hwnd, SW_MINIMIZE);
        }
        let mut ended_on_minimize = false;
        while min_start.elapsed() < Duration::from_secs(3) {
            match tokio::time::timeout(Duration::from_millis(400), session.frames.changed()).await {
                Ok(Err(_)) => {
                    ended_on_minimize = true;
                    break;
                }
                Ok(Ok(())) => {
                    let _ = session.frames.borrow_and_update();
                }
                Err(_) => {}
            }
        }
        println!(
            "[WGC minimize] ended={} elapsed_ms={}",
            ended_on_minimize,
            min_start.elapsed().as_millis()
        );
        assert!(ended_on_minimize, "capture session did not end on minimize");
        let open_min = open(target, opts);
        assert!(open_min.is_err(), "open() must reject minimized window");
        println!("[WGC open-while-minimized] rejected ok");

        // 6. Restore -> reopen -> Close test: live session ends promptly AND open() rejects closed window
        unsafe {
            let _ = ShowWindow(hwnd, SW_RESTORE);
            let _ = InvalidateRect(Some(hwnd), None, false);
        }
        tokio::time::sleep(Duration::from_millis(400)).await;
        let mut session2 = open(target, opts).expect("reopen after restore failed");
        let _ = wait_for_color(&mut session2, hwnd, 40, 80, 240, Duration::from_secs(5)).await;
        println!("[WGC reopen-after-restore] ok");

        let close_start = Instant::now();
        unsafe {
            let _ = PostMessageW(Some(hwnd), WM_APP_STOP, WPARAM(0), LPARAM(0));
        }
        let mut ended_on_close = false;
        while close_start.elapsed() < Duration::from_secs(3) {
            match tokio::time::timeout(Duration::from_millis(400), session2.frames.changed()).await {
                Ok(Err(_)) => {
                    ended_on_close = true;
                    break;
                }
                Ok(Ok(())) => {
                    let _ = session2.frames.borrow_and_update();
                }
                Err(_) => {}
            }
        }
        println!(
            "[WGC close] ended={} elapsed_ms={}",
            ended_on_close,
            close_start.elapsed().as_millis()
        );
        assert!(ended_on_close, "capture session did not end on close");
        let _ = wnd_thread.join();
        assert!(open(target, opts).is_err(), "open() must reject closed window");
        println!("[WGC open-after-close] rejected ok");
    }
}
