//! Per-terminal-session process tree: every process started from a terminal
//! (the shell and everything it launches) dies with the session.
//!
//! On Windows this is a Job Object, on Linux a search of `/proc` (see `linux`);
//! other platforms have no tree kill.
//!
//! The Windows job is created with `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`, so closing the
//! last handle kills the tree. That also covers yerminal exiting or crashing,
//! because the OS closes the handle when the process goes away.

#[cfg(windows)]
use std::{io, sync::Once};

#[cfg(target_os = "linux")]
mod linux;
#[cfg(target_os = "linux")]
mod proc_table;
#[cfg(target_os = "linux")]
pub(super) use linux::TerminalTag;

#[cfg(windows)]
mod windows_job {
    use std::{ffi::c_void, io, mem::size_of, ptr::null};

    use windows_sys::Win32::Foundation::{CloseHandle, HANDLE};
    use windows_sys::Win32::System::JobObjects::{
        AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation,
        SetInformationJobObject, TerminateJobObject, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
        JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
    };
    use windows_sys::Win32::System::Threading::{OpenProcess, PROCESS_SET_QUOTA, PROCESS_TERMINATE};

    /// An owned job handle. Closing it kills every process still in the job.
    pub(super) struct JobHandle(HANDLE);

    // The handle is only used through thread-safe kernel calls: terminate and
    // close. Nothing mutates the Rust side.
    unsafe impl Send for JobHandle {}
    unsafe impl Sync for JobHandle {}

    impl JobHandle {
        /// Creates an anonymous job whose processes are killed when its last handle closes.
        pub(super) fn kill_on_close() -> io::Result<Self> {
            // SAFETY: null arguments request an unnamed job with default security.
            let handle = unsafe { CreateJobObjectW(null(), null()) };
            if handle.is_null() {
                return Err(io::Error::last_os_error());
            }
            // Owned from here on, so every early return below closes it.
            let job = Self(handle);
            // SAFETY: all-zero is a valid JOBOBJECT_EXTENDED_LIMIT_INFORMATION.
            let mut info: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = unsafe { std::mem::zeroed() };
            info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
            // SAFETY: `info` is a live struct of exactly the length passed.
            let set = unsafe {
                SetInformationJobObject(
                    job.0,
                    JobObjectExtendedLimitInformation,
                    (&info as *const JOBOBJECT_EXTENDED_LIMIT_INFORMATION).cast::<c_void>(),
                    size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
                )
            };
            if set == 0 {
                return Err(io::Error::last_os_error());
            }
            Ok(job)
        }

        /// Puts the process into the job. Nested jobs are allowed on Windows 8+.
        pub(super) fn assign(&self, process_id: u32) -> io::Result<()> {
            // SAFETY: plain FFI; a null result is checked below.
            let process = unsafe {
                OpenProcess(PROCESS_SET_QUOTA | PROCESS_TERMINATE, 0, process_id)
            };
            if process.is_null() {
                return Err(io::Error::last_os_error());
            }
            // SAFETY: both handles are valid for the duration of the call.
            let assigned = unsafe { AssignProcessToJobObject(self.0, process) };
            let error = io::Error::last_os_error();
            // SAFETY: `process` came from OpenProcess and is closed exactly once.
            unsafe { CloseHandle(process) };
            if assigned == 0 {
                Err(error)
            } else {
                Ok(())
            }
        }

        /// Kills every process in the job now. The handle stays open.
        pub(super) fn terminate(&self) {
            // SAFETY: the handle is owned and open until drop.
            unsafe { TerminateJobObject(self.0, 1) };
        }
    }

    impl Drop for JobHandle {
        fn drop(&mut self) {
            // SAFETY: the handle is owned and closed exactly once. Closing it
            // kills the processes still in the job (kill-on-close).
            unsafe { CloseHandle(self.0) };
        }
    }
}

/// Owns the process tree (on Windows the kill-on-close job) of one terminal session.
pub(super) struct ProcessJob {
    #[cfg(windows)]
    handle: windows_job::JobHandle,
    #[cfg(target_os = "linux")]
    tree: linux::TerminalTree,
}

impl ProcessJob {
    /// Creates a job for a freshly spawned terminal shell. Returns `None` when
    /// there is no shell pid or the job cannot be created or assigned: the
    /// terminal then runs without the tree kill, and the reason is logged once.
    #[cfg(not(target_os = "linux"))]
    pub(super) fn for_session(process_id: Option<u32>) -> Option<Self> {
        let process_id = process_id?;
        #[cfg(windows)]
        {
            match Self::kill_on_close().and_then(|job| job.assign(process_id).map(|()| job)) {
                Ok(job) => Some(job),
                Err(error) => {
                    log_unavailable_once(&error);
                    None
                }
            }
        }
        #[cfg(not(windows))]
        {
            let _ = process_id;
            None
        }
    }

    /// The tree of a freshly spawned terminal shell that was started with `tag` in its
    /// environment. The shell must not have been reaped yet.
    #[cfg(target_os = "linux")]
    pub(super) fn for_session(process_id: Option<u32>, tag: TerminalTag) -> Option<Self> {
        Some(Self {
            tree: linux::TerminalTree::new(tag, process_id),
        })
    }

    /// Kills every process started from the terminal, including the shell.
    /// The job stays owned until the session drops. Returns at once, except on
    /// Linux, where programs first get a moment to exit on their own.
    pub(super) fn terminate(&self) {
        Self::terminate_all([self]);
    }

    /// `terminate` for several terminals, which on Linux share one wait.
    pub(super) fn terminate_all<'a>(jobs: impl IntoIterator<Item = &'a Self>) {
        #[cfg(target_os = "linux")]
        linux::terminate(&jobs.into_iter().map(|job| &job.tree).collect::<Vec<_>>());
        #[cfg(not(target_os = "linux"))]
        for _job in jobs {
            #[cfg(windows)]
            _job.handle.terminate();
        }
    }

    #[cfg(windows)]
    fn kill_on_close() -> io::Result<Self> {
        Ok(Self {
            handle: windows_job::JobHandle::kill_on_close()?,
        })
    }

    #[cfg(windows)]
    fn assign(&self, process_id: u32) -> io::Result<()> {
        self.handle.assign(process_id)
    }
}

#[cfg(windows)]
fn log_unavailable_once(error: &io::Error) {
    static LOGGED: Once = Once::new();
    LOGGED.call_once(|| {
        eprintln!(
            "[terminal] job object unavailable, terminal processes are not killed as a tree: {error}"
        );
    });
}

#[cfg(test)]
mod tests;
