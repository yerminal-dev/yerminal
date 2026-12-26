//! Windows kill-on-close Job Object for on-demand refresh child processes.

use std::{ffi::c_void, io, mem::size_of, ptr::null};

use windows_sys::Win32::Foundation::{CloseHandle, HANDLE};
use windows_sys::Win32::System::JobObjects::{
    AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation,
    SetInformationJobObject, TerminateJobObject, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
    JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
};
use windows_sys::Win32::System::Threading::{OpenProcess, PROCESS_SET_QUOTA, PROCESS_TERMINATE};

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

    pub(super) fn assign(&self, process_id: u32) -> io::Result<()> {
        // SAFETY: plain Win32 call; handle is checked for null and closed once.
        let process = unsafe { OpenProcess(PROCESS_SET_QUOTA | PROCESS_TERMINATE, 0, process_id) };
        if process.is_null() {
            return Err(io::Error::last_os_error());
        }
        // SAFETY: both handles are live during the call.
        let assigned = unsafe { AssignProcessToJobObject(self.0, process) };
        let error = io::Error::last_os_error();
        // SAFETY: `process` was opened above and is closed once.
        unsafe { CloseHandle(process) };
        if assigned == 0 {
            Err(error)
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
