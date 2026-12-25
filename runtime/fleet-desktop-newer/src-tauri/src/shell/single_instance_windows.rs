//! Windows single-instance lock (Named Mutex) and activation / `fleet://` forwarding (Named Pipe).
//! Scoped per `user_data` path digest, with `PIPE_REJECT_REMOTE_CLIENTS` so only local processes connect.
#![allow(dead_code)]

use std::{
    ffi::OsStr,
    fs,
    os::windows::ffi::OsStrExt,
    path::Path,
    ptr,
    sync::Arc,
};

use serde_json::{json, Value};
use sha2::{Digest, Sha256};

use crate::core::{env::DesktopEnv, log::Logger};
use super::single_instance::{
    find_access_link_argument, on_peer_activate, receive_access_link, register_windows_bus,
};

type Handle = *mut std::ffi::c_void;
type Dword = u32;
type Bool = i32;

const INVALID_HANDLE_VALUE: Handle = -1isize as Handle;
const ERROR_ALREADY_EXISTS: Dword = 183;
const ERROR_PIPE_CONNECTED: Dword = 535;
const ERROR_PIPE_BUSY: Dword = 231;

const PIPE_ACCESS_DUPLEX: Dword = 0x0000_0003;
const PIPE_TYPE_BYTE: Dword = 0x0000_0000;
const PIPE_READMODE_BYTE: Dword = 0x0000_0000;
const PIPE_WAIT: Dword = 0x0000_0000;
const PIPE_REJECT_REMOTE_CLIENTS: Dword = 0x0000_0008;
const PIPE_UNLIMITED_INSTANCES: Dword = 255;

const GENERIC_READ: Dword = 0x8000_0000;
const GENERIC_WRITE: Dword = 0x4000_0000;
const OPEN_EXISTING: Dword = 3;
const FILE_ATTRIBUTE_NORMAL: Dword = 0x0000_0080;

#[link(name = "kernel32")]
extern "system" {
    fn CreateMutexW(
        security_attributes: *mut std::ffi::c_void,
        initial_owner: Bool,
        name: *const u16,
    ) -> Handle;
    fn CreateNamedPipeW(
        name: *const u16,
        open_mode: Dword,
        pipe_mode: Dword,
        max_instances: Dword,
        out_buffer_size: Dword,
        in_buffer_size: Dword,
        default_time_out: Dword,
        security_attributes: *mut std::ffi::c_void,
    ) -> Handle;
    fn ConnectNamedPipe(named_pipe: Handle, overlapped: *mut std::ffi::c_void) -> Bool;
    fn DisconnectNamedPipe(named_pipe: Handle) -> Bool;
    fn WaitNamedPipeW(named_pipe_name: *const u16, time_out: Dword) -> Bool;
    fn CreateFileW(
        file_name: *const u16,
        desired_access: Dword,
        share_mode: Dword,
        security_attributes: *mut std::ffi::c_void,
        creation_disposition: Dword,
        flags_and_attributes: Dword,
        template_file: Handle,
    ) -> Handle;
    fn ReadFile(
        file: Handle,
        buffer: *mut u8,
        number_of_bytes_to_read: Dword,
        number_of_bytes_read: *mut Dword,
        overlapped: *mut std::ffi::c_void,
    ) -> Bool;
    fn WriteFile(
        file: Handle,
        buffer: *const u8,
        number_of_bytes_to_write: Dword,
        number_of_bytes_written: *mut Dword,
        overlapped: *mut std::ffi::c_void,
    ) -> Bool;
    fn FlushFileBuffers(file: Handle) -> Bool;
    fn CloseHandle(object: Handle) -> Bool;
    fn GetLastError() -> Dword;
}

pub struct MutexGuardHandle(Handle);

unsafe impl Send for MutexGuardHandle {}
unsafe impl Sync for MutexGuardHandle {}

impl Drop for MutexGuardHandle {
    fn drop(&mut self) {
        if !self.0.is_null() {
            unsafe {
                CloseHandle(self.0);
            }
            self.0 = ptr::null_mut();
        }
    }
}

fn to_wide(s: &str) -> Vec<u16> {
    OsStr::new(s).encode_wide().chain(std::iter::once(0)).collect()
}

fn digest_for(user_data: &Path) -> String {
    let canonical = fs::canonicalize(user_data).unwrap_or_else(|_| user_data.to_path_buf());
    let lowered = canonical.to_string_lossy().to_ascii_lowercase();
    let mut hasher = Sha256::new();
    hasher.update(lowered.as_bytes());
    hex::encode(hasher.finalize())[..24].to_string()
}

fn mutex_name_for(digest: &str) -> String {
    format!(r"Local\FleetConsoleNewer-SI-{digest}")
}

fn pipe_name_for(digest: &str) -> String {
    format!(r"\\.\pipe\fleet-newer-si-{digest}")
}

pub fn acquire(env: &DesktopEnv, log: &Logger) -> bool {
    let _ = fs::create_dir_all(&env.user_data);
    let digest = digest_for(&env.user_data);
    let mutex_name = to_wide(&mutex_name_for(&digest));
    let pipe_name = pipe_name_for(&digest);

    let handle = unsafe { CreateMutexW(ptr::null_mut(), 0, mutex_name.as_ptr()) };
    if handle.is_null() {
        log.error(format!(
            "single-instance CreateMutexW failed: {}",
            std::io::Error::last_os_error()
        ));
        return true;
    }
    let already_exists = unsafe { GetLastError() } == ERROR_ALREADY_EXISTS;
    if already_exists {
        unsafe {
            CloseHandle(handle);
        }
        let link = find_access_link_argument(std::env::args().skip(1));
        notify_existing_instance(&pipe_name, link.as_deref(), log);
        return false;
    }

    register_windows_bus(MutexGuardHandle(handle), log.clone());

    if let Some(arg_link) = find_access_link_argument(std::env::args().skip(1)) {
        receive_access_link(&arg_link);
    }

    let pipe_for_thread = pipe_name;
    let log_for_thread = log.clone();
    std::thread::Builder::new()
        .name("fleet-single-instance".into())
        .spawn(move || accept_pipe_loop(&pipe_for_thread, &log_for_thread))
        .ok();

    true
}

fn accept_pipe_loop(pipe_name: &str, log: &Logger) {
    let wide_name = to_wide(pipe_name);
    loop {
        let pipe = unsafe {
            CreateNamedPipeW(
                wide_name.as_ptr(),
                PIPE_ACCESS_DUPLEX,
                PIPE_TYPE_BYTE | PIPE_READMODE_BYTE | PIPE_WAIT | PIPE_REJECT_REMOTE_CLIENTS,
                PIPE_UNLIMITED_INSTANCES,
                4096,
                4096,
                0,
                ptr::null_mut(),
            )
        };
        if pipe == INVALID_HANDLE_VALUE {
            log.error(format!(
                "single-instance CreateNamedPipeW failed: {}",
                std::io::Error::last_os_error()
            ));
            std::thread::sleep(std::time::Duration::from_millis(500));
            continue;
        }
        let connected = unsafe {
            ConnectNamedPipe(pipe, ptr::null_mut()) != 0 || GetLastError() == ERROR_PIPE_CONNECTED
        };
        if connected {
            handle_pipe_client(pipe);
            unsafe {
                FlushFileBuffers(pipe);
                DisconnectNamedPipe(pipe);
            }
        }
        unsafe {
            CloseHandle(pipe);
        }
    }
}

fn handle_pipe_client(pipe: Handle) {
    let mut buf = Vec::with_capacity(512);
    let mut chunk = [0u8; 512];
    while buf.len() < 8192 {
        let mut read: Dword = 0;
        let ok = unsafe {
            ReadFile(
                pipe,
                chunk.as_mut_ptr(),
                chunk.len() as Dword,
                &mut read,
                ptr::null_mut(),
            )
        };
        if ok == 0 || read == 0 {
            break;
        }
        buf.extend_from_slice(&chunk[..read as usize]);
        if buf.contains(&b'\n') {
            break;
        }
    }
    if let Ok(line) = std::str::from_utf8(&buf) {
        let first_line = line.lines().next().unwrap_or("").trim();
        if let Ok(msg) = serde_json::from_str::<Value>(first_line) {
            if let Some(link) = msg.get("link").and_then(Value::as_str) {
                receive_access_link(link);
            }
            if msg.get("cmd").and_then(Value::as_str) == Some("activate") {
                on_peer_activate();
            }
        }
    }
    let reply = b"{\"ok\":true}\n";
    let mut written: Dword = 0;
    unsafe {
        WriteFile(
            pipe,
            reply.as_ptr(),
            reply.len() as Dword,
            &mut written,
            ptr::null_mut(),
        );
    }
}

fn notify_existing_instance(pipe_name: &str, link: Option<&str>, log: &Logger) {
    let wide_name = to_wide(pipe_name);
    let mut handle = INVALID_HANDLE_VALUE;
    for _ in 0..4 {
        handle = unsafe {
            CreateFileW(
                wide_name.as_ptr(),
                GENERIC_READ | GENERIC_WRITE,
                0,
                ptr::null_mut(),
                OPEN_EXISTING,
                FILE_ATTRIBUTE_NORMAL,
                ptr::null_mut(),
            )
        };
        if handle != INVALID_HANDLE_VALUE {
            break;
        }
        if unsafe { GetLastError() } == ERROR_PIPE_BUSY {
            unsafe {
                WaitNamedPipeW(wide_name.as_ptr(), 500);
            }
        } else {
            std::thread::sleep(std::time::Duration::from_millis(100));
        }
    }
    if handle == INVALID_HANDLE_VALUE {
        log.info("another instance holds the mutex but activation pipe was unreachable");
        return;
    }
    let payload = format!("{}\n", json!({ "cmd": "activate", "link": link }));
    let mut written: Dword = 0;
    unsafe {
        WriteFile(
            handle,
            payload.as_ptr(),
            payload.len() as Dword,
            &mut written,
            ptr::null_mut(),
        );
        FlushFileBuffers(handle);
        let mut reply = [0u8; 64];
        let mut read: Dword = 0;
        ReadFile(
            handle,
            reply.as_mut_ptr(),
            reply.len() as Dword,
            &mut read,
            ptr::null_mut(),
        );
        CloseHandle(handle);
    }
}

#[allow(dead_code)]
fn _keep_arc_import(_: Arc<()>) {}
