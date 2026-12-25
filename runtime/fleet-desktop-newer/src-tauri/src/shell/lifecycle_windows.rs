//! Windows process lifecycle primitives: liveness, start time, termination, boot id, and Job Objects.
//! Uses raw Win32 FFI (`kernel32` / `advapi32`) so it compiles on Windows without extra crate dependencies
//! while preserving exact Windows semantics of `@fleet-console/lifecycle`.
#![allow(dead_code)]

use std::{
    ffi::OsStr,
    io,
    os::windows::ffi::OsStrExt,
    ptr,
};

type Handle = *mut std::ffi::c_void;
type Hkey = *mut std::ffi::c_void;
type Dword = u32;
type Bool = i32;

const PROCESS_TERMINATE: Dword = 0x0001;
const PROCESS_QUERY_LIMITED_INFORMATION: Dword = 0x1000;
const SYNCHRONIZE: Dword = 0x0010_0000;
const STILL_ACTIVE: Dword = 259;
const WAIT_TIMEOUT: Dword = 0x0000_0102;
const ERROR_ACCESS_DENIED: Dword = 5;
const ERROR_INVALID_PARAMETER: Dword = 87;

const JOB_OBJECT_EXTENDED_LIMIT_INFORMATION_CLASS: i32 = 9;
const JOB_OBJECT_LIMIT_BREAKAWAY_OK: Dword = 0x0000_0800;
const JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE: Dword = 0x0000_2000;

const HKEY_LOCAL_MACHINE: Hkey = 0x8000_0002_usize as Hkey;
const KEY_READ: Dword = 0x0002_0019;
const REG_DWORD: Dword = 4;

/// 100-ns ticks between 1601-01-01 (Windows FILETIME epoch) and 1970-01-01 (Unix epoch).
const WINDOWS_TO_UNIX_EPOCH_100NS: u64 = 116_444_736_000_000_000;

#[repr(C)]
#[derive(Default, Clone, Copy)]
struct FileTime {
    low_date_time: Dword,
    high_date_time: Dword,
}

#[repr(C)]
#[derive(Default)]
struct IoCounters {
    read_operation_count: u64,
    write_operation_count: u64,
    other_operation_count: u64,
    read_transfer_count: u64,
    write_transfer_count: u64,
    other_transfer_count: u64,
}

#[repr(C)]
#[derive(Default)]
struct JobObjectBasicLimitInformation {
    per_process_user_time_limit: i64,
    per_job_user_time_limit: i64,
    limit_flags: Dword,
    minimum_working_set_size: usize,
    maximum_working_set_size: usize,
    active_process_limit: Dword,
    affinity: usize,
    priority_class: Dword,
    scheduling_class: Dword,
}

#[repr(C)]
#[derive(Default)]
struct JobObjectExtendedLimitInformation {
    basic_limit_information: JobObjectBasicLimitInformation,
    io_info: IoCounters,
    process_memory_limit: usize,
    job_memory_limit: usize,
    peak_process_memory_used: usize,
    peak_job_memory_used: usize,
}

#[link(name = "kernel32")]
extern "system" {
    fn OpenProcess(desired_access: Dword, inherit_handle: Bool, process_id: Dword) -> Handle;
    fn GetExitCodeProcess(process: Handle, exit_code: *mut Dword) -> Bool;
    fn GetProcessTimes(
        process: Handle,
        creation_time: *mut FileTime,
        exit_time: *mut FileTime,
        kernel_time: *mut FileTime,
        user_time: *mut FileTime,
    ) -> Bool;
    fn TerminateProcess(process: Handle, exit_code: u32) -> Bool;
    fn WaitForSingleObject(handle: Handle, milliseconds: Dword) -> Dword;
    fn CloseHandle(object: Handle) -> Bool;
    fn GetLastError() -> Dword;
    fn CreateJobObjectW(job_attributes: *mut std::ffi::c_void, name: *const u16) -> Handle;
    fn SetInformationJobObject(
        job: Handle,
        info_class: i32,
        info: *const std::ffi::c_void,
        info_len: Dword,
    ) -> Bool;
    fn AssignProcessToJobObject(job: Handle, process: Handle) -> Bool;
    fn TerminateJobObject(job: Handle, exit_code: u32) -> Bool;
}

#[link(name = "advapi32")]
extern "system" {
    fn RegOpenKeyExW(
        hkey: Hkey,
        sub_key: *const u16,
        options: Dword,
        sam_desired: Dword,
        result: *mut Hkey,
    ) -> i32;
    fn RegQueryValueExW(
        hkey: Hkey,
        value_name: *const u16,
        reserved: *mut Dword,
        kind: *mut Dword,
        data: *mut u8,
        data_len: *mut Dword,
    ) -> i32;
    fn RegCloseKey(hkey: Hkey) -> i32;
}

fn to_wide(s: &str) -> Vec<u16> {
    OsStr::new(s).encode_wide().chain(std::iter::once(0)).collect()
}

/// Only a nonexistent or exited process counts as dead. Access-denied counts as alive (mirrors EPERM on POSIX).
pub fn is_pid_alive(pid: u32) -> bool {
    if pid == 0 {
        return false;
    }
    unsafe {
        let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION | SYNCHRONIZE, 0, pid);
        if !handle.is_null() {
            let wait = WaitForSingleObject(handle, 0);
            CloseHandle(handle);
            return wait == WAIT_TIMEOUT;
        }
        let err = GetLastError();
        if err == ERROR_ACCESS_DENIED {
            // Try without SYNCHRONIZE first; if still denied, the process exists.
            let q = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
            if q.is_null() {
                return GetLastError() == ERROR_ACCESS_DENIED;
            }
            let mut exit_code: Dword = 0;
            let ok = GetExitCodeProcess(q, &mut exit_code);
            CloseHandle(q);
            return ok == 0 || exit_code == STILL_ACTIVE;
        }
        err != ERROR_INVALID_PARAMETER
    }
}

/// Reads a process's creation time via `GetProcessTimes`, rounded down to whole seconds in UTC epoch ms.
pub fn read_process_start_time(pid: u32) -> Option<i64> {
    if pid == 0 {
        return None;
    }
    unsafe {
        let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        if handle.is_null() {
            return None;
        }
        let mut creation = FileTime::default();
        let mut exit = FileTime::default();
        let mut kernel = FileTime::default();
        let mut user = FileTime::default();
        let ok = GetProcessTimes(handle, &mut creation, &mut exit, &mut kernel, &mut user);
        CloseHandle(handle);
        if ok == 0 {
            return None;
        }
        filetime_to_epoch_ms_floor_sec(creation.low_date_time, creation.high_date_time)
    }
}

pub fn filetime_to_epoch_ms_floor_sec(low: u32, high: u32) -> Option<i64> {
    let ticks = ((high as u64) << 32) | (low as u64);
    let unix_100ns = ticks.checked_sub(WINDOWS_TO_UNIX_EPOCH_100NS)?;
    let millis = (unix_100ns / 10_000) as i64;
    if millis <= 0 {
        return None;
    }
    Some((millis / 1_000) * 1_000)
}

/// Force-terminates `pid` via `TerminateProcess`. A process that is already gone returns `Ok(())`.
pub fn terminate_pid(pid: u32) -> io::Result<()> {
    if pid == 0 {
        return Ok(());
    }
    unsafe {
        let handle = OpenProcess(PROCESS_TERMINATE, 0, pid);
        if handle.is_null() {
            let err = io::Error::last_os_error();
            if err.raw_os_error() == Some(ERROR_INVALID_PARAMETER as i32) {
                return Ok(());
            }
            return Err(err);
        }
        let ok = TerminateProcess(handle, 1);
        let err = if ok == 0 {
            Some(io::Error::last_os_error())
        } else {
            None
        };
        CloseHandle(handle);
        match err {
            None => Ok(()),
            Some(_) if !is_pid_alive(pid) => Ok(()),
            Some(e) => Err(e),
        }
    }
}

/// Reads Windows' clock-independent kernel boot id from `PrefetchParameters\BootId`.
pub fn read_windows_boot_id() -> Option<String> {
    let sub_key = to_wide(
        r"SYSTEM\CurrentControlSet\Control\Session Manager\Memory Management\PrefetchParameters",
    );
    let value_name = to_wide("BootId");
    unsafe {
        let mut hkey: Hkey = ptr::null_mut();
        if RegOpenKeyExW(HKEY_LOCAL_MACHINE, sub_key.as_ptr(), 0, KEY_READ, &mut hkey) != 0 {
            return None;
        }
        let mut kind: Dword = 0;
        let mut value: Dword = 0;
        let mut size: Dword = std::mem::size_of::<Dword>() as Dword;
        let rc = RegQueryValueExW(
            hkey,
            value_name.as_ptr(),
            ptr::null_mut(),
            &mut kind,
            (&mut value as *mut Dword).cast::<u8>(),
            &mut size,
        );
        RegCloseKey(hkey);
        if rc == 0 && kind == REG_DWORD && size == 4 && value > 0 {
            Some(value.to_string())
        } else {
            None
        }
    }
}

/// Windows Job Object handle holding a spawned Console sidecar (`KILL_ON_JOB_CLOSE | BREAKAWAY_OK`).
/// Ensures an abnormal exit of Desktop never leaves the managed sidecar orphaned, while allowing
/// Console's own detached children (e.g. update worker) to break away.
pub struct ChildJob {
    handle: Handle,
}

// Win32 Job handles are kernel objects safe to pass across threads.
unsafe impl Send for ChildJob {}
unsafe impl Sync for ChildJob {}

impl ChildJob {
    pub fn assign_pid(pid: u32) -> Option<Self> {
        if pid == 0 {
            return None;
        }
        unsafe {
            let job = CreateJobObjectW(ptr::null_mut(), ptr::null());
            if job.is_null() {
                return None;
            }
            let mut info = JobObjectExtendedLimitInformation::default();
            info.basic_limit_information.limit_flags =
                JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE | JOB_OBJECT_LIMIT_BREAKAWAY_OK;
            let set_ok = SetInformationJobObject(
                job,
                JOB_OBJECT_EXTENDED_LIMIT_INFORMATION_CLASS,
                (&info as *const JobObjectExtendedLimitInformation).cast(),
                std::mem::size_of::<JobObjectExtendedLimitInformation>() as Dword,
            );
            if set_ok == 0 {
                CloseHandle(job);
                return None;
            }
            // AssignProcessToJobObject requires PROCESS_SET_QUOTA | PROCESS_TERMINATE.
            const PROCESS_SET_QUOTA: Dword = 0x0100;
            let proc_handle = OpenProcess(PROCESS_SET_QUOTA | PROCESS_TERMINATE, 0, pid);
            if proc_handle.is_null() {
                CloseHandle(job);
                return None;
            }
            let assigned = AssignProcessToJobObject(job, proc_handle);
            CloseHandle(proc_handle);
            if assigned == 0 {
                CloseHandle(job);
                return None;
            }
            Some(Self { handle: job })
        }
    }

    pub fn terminate(&self) -> bool {
        unsafe { TerminateJobObject(self.handle, 1) != 0 }
    }
}

impl Drop for ChildJob {
    fn drop(&mut self) {
        if !self.handle.is_null() {
            unsafe {
                CloseHandle(self.handle);
            }
            self.handle = ptr::null_mut();
        }
    }
}
