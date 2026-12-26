//! Windows kill-on-close Job Object and suspended-start helpers for refresh child processes.
//!
//! Spawning with `CREATE_NO_WINDOW | CREATE_SUSPENDED`, assigning the process handle to the job
//! before resuming its primary thread, ensures even a `.cmd` shim's `cmd.exe` cannot spawn a
//! grandchild outside the job. Failure to create or assign the job fails the spawn rather than
//! silently running unconfined.

use std::{ffi::c_void, io, mem::size_of, ptr::null};

use windows_sys::Win32::Foundation::{CloseHandle, HANDLE, INVALID_HANDLE_VALUE};
use windows_sys::Win32::System::Diagnostics::ToolHelp::{
    CreateToolhelp32Snapshot, Thread32First, Thread32Next, TH32CS_SNAPTHREAD, THREADENTRY32,
};
use windows_sys::Win32::System::JobObjects::{
    AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation,
    SetInformationJobObject, TerminateJobObject, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
    JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
};
use windows_sys::Win32::System::Threading::{
    OpenThread, ResumeThread, CREATE_NO_WINDOW, CREATE_SUSPENDED, THREAD_SUSPEND_RESUME,
};

pub(super) const SPAWN_FLAGS: u32 = CREATE_NO_WINDOW | CREATE_SUSPENDED;

pub(super) struct JobHandle(HANDLE);

unsafe impl Send for JobHandle {}
unsafe impl Sync for JobHandle {}

impl JobHandle {
    pub(super) fn kill_on_close() -> io::Result<Self> {
        // SAFETY: unnamed job object with default security attributes.
        let handle = unsafe { CreateJobObjectW(null(), null()) };
        if handle.is_null() {
            return Err(io::Error::last_os_error());
        }
        let job = Self(handle);
        // SAFETY: zeroed JOBOBJECT_EXTENDED_LIMIT_INFORMATION is valid.
        let mut info: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = unsafe { std::mem::zeroed() };
        info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        // SAFETY: `info` is valid for the exact byte size passed.
        let ok = unsafe {
            SetInformationJobObject(
                job.0,
                JobObjectExtendedLimitInformation,
                (&info as *const JOBOBJECT_EXTENDED_LIMIT_INFORMATION).cast::<c_void>(),
                size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
            )
        };
        if ok == 0 {
            return Err(io::Error::last_os_error());
        }
        Ok(job)
    }

    /// Assigns an existing process handle (such as `Child::as_raw_handle()`) to this job.
    pub(super) fn assign_process_handle(&self, process_handle: HANDLE) -> io::Result<()> {
        if process_handle.is_null() {
            return Err(io::Error::new(io::ErrorKind::InvalidInput, "null process handle"));
        }
        // SAFETY: both handles are live during the call.
        let assigned = unsafe { AssignProcessToJobObject(self.0, process_handle) };
        if assigned == 0 {
            Err(io::Error::last_os_error())
        } else {
            Ok(())
        }
    }

    pub(super) fn terminate(&self) {
        // SAFETY: handle stays owned until Drop.
        unsafe { TerminateJobObject(self.0, 1) };
    }
}

impl Drop for JobHandle {
    fn drop(&mut self) {
        // SAFETY: owned handle closed once; kill-on-close terminates remaining members.
        unsafe { CloseHandle(self.0) };
    }
}

/// Resumes the suspended primary thread of `process_id` after job assignment.
pub(super) fn resume_process_threads(process_id: u32) -> io::Result<()> {
    // SAFETY: taking a system thread snapshot has no preconditions.
    let snapshot = unsafe { CreateToolhelp32Snapshot(TH32CS_SNAPTHREAD, 0) };
    if snapshot.is_null() || snapshot == INVALID_HANDLE_VALUE {
        return Err(io::Error::last_os_error());
    }
    let result = resume_matching_threads(snapshot, process_id);
    // SAFETY: `snapshot` was opened above and is closed once.
    unsafe { CloseHandle(snapshot) };
    result
}

fn resume_matching_threads(snapshot: HANDLE, process_id: u32) -> io::Result<()> {
    // SAFETY: zero-initialized THREADENTRY32 with dwSize set as required by Win32.
    let mut entry: THREADENTRY32 = unsafe { std::mem::zeroed() };
    entry.dwSize = size_of::<THREADENTRY32>() as u32;
    // SAFETY: `snapshot` is valid and `entry.dwSize` is initialized.
    if unsafe { Thread32First(snapshot, &mut entry) } == 0 {
        return Err(io::Error::last_os_error());
    }
    let mut resumed = 0usize;
    loop {
        if entry.th32OwnerProcessID == process_id {
            // SAFETY: opening a thread belonging to our suspended child process.
            let thread = unsafe { OpenThread(THREAD_SUSPEND_RESUME, 0, entry.th32ThreadID) };
            if thread.is_null() {
                return Err(io::Error::last_os_error());
            }
            // SAFETY: `thread` was opened with THREAD_SUSPEND_RESUME.
            let prev = unsafe { ResumeThread(thread) };
            let err = io::Error::last_os_error();
            // SAFETY: `thread` is closed exactly once.
            unsafe { CloseHandle(thread) };
            if prev == u32::MAX {
                return Err(err);
            }
            resumed += 1;
        }
        entry.dwSize = size_of::<THREADENTRY32>() as u32;
        // SAFETY: `snapshot` is valid and `entry.dwSize` is reset before each call.
        if unsafe { Thread32Next(snapshot, &mut entry) } == 0 {
            break;
        }
    }
    if resumed == 0 {
        return Err(io::Error::new(io::ErrorKind::NotFound, "no child thread found to resume"));
    }
    Ok(())
}
