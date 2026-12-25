//! CPU usage per process on Linux, from the CPU time each process has used in total.
//!
//! sysinfo's own percentage cannot be used here: on Linux every refresh of a process restarts its
//! delta, also a refresh that does not ask for CPU. A sample refreshes twice (the whole table, then
//! the terminal trees), so the second refresh only ever sees the time between the two, about zero.

use std::collections::HashMap;
use std::hash::Hash;
use std::time::{Duration, Instant};

/// CPU time is counted in steps of 10 ms, so a shorter interval gives no usable percentage.
const MIN_INTERVAL: Duration = Duration::from_millis(200);

/// What one refresh says about a process.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) struct CpuTime {
    pub(super) start_time: u64,
    /// CPU time of all threads since the process started.
    pub(super) used_ms: u64,
}

pub(super) struct CpuUsage<P> {
    baseline: Option<(Instant, HashMap<P, CpuTime>)>,
    percents: HashMap<P, f32>,
}

impl<P> Default for CpuUsage<P> {
    fn default() -> Self {
        Self { baseline: None, percents: HashMap::new() }
    }
}

impl<P: Clone + Eq + Hash> CpuUsage<P> {
    /// Takes the CPU times read at `now`. Sooner than `MIN_INTERVAL` after the last accepted ones
    /// they are ignored and the last percentages stay.
    pub(super) fn update(&mut self, now: Instant, times: HashMap<P, CpuTime>) {
        if let Some((taken, previous)) = &self.baseline {
            let elapsed = now.saturating_duration_since(*taken);
            if elapsed < MIN_INTERVAL {
                return;
            }
            self.percents = times
                .iter()
                .filter_map(|(pid, time)| {
                    let before = previous.get(pid).filter(|before| before.start_time == time.start_time)?;
                    let used = time.used_ms.saturating_sub(before.used_ms) as f32;
                    Some((pid.clone(), used / (elapsed.as_secs_f32() * 1000.0) * 100.0))
                })
                .collect();
        }
        self.baseline = Some((now, times));
    }

    /// 100 per fully busy core; `None` until the process was in two accepted samples.
    pub(super) fn percent(&self, pid: &P) -> Option<f32> {
        self.percents.get(pid).copied()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn times(entries: &[(u32, u64, u64)]) -> HashMap<u32, CpuTime> {
        entries
            .iter()
            .map(|&(pid, start_time, used_ms)| (pid, CpuTime { start_time, used_ms }))
            .collect()
    }

    #[test]
    fn usage_is_the_cpu_time_used_between_two_samples() {
        let start = Instant::now();
        let mut usage = CpuUsage::default();
        usage.update(start, times(&[(1, 7, 5_000), (2, 7, 0)]));
        assert_eq!(usage.percent(&1), None);
        usage.update(start + Duration::from_secs(2), times(&[(1, 7, 7_000), (2, 7, 5_000)]));
        assert_eq!(usage.percent(&1), Some(100.0));
        assert_eq!(usage.percent(&2), Some(250.0));
    }

    #[test]
    fn a_sample_taken_too_soon_keeps_the_last_usage_and_baseline() {
        let start = Instant::now();
        let mut usage = CpuUsage::default();
        usage.update(start, times(&[(1, 7, 0)]));
        usage.update(start + Duration::from_secs(1), times(&[(1, 7, 500)]));
        usage.update(start + Duration::from_millis(1_050), times(&[(1, 7, 550)]));
        assert_eq!(usage.percent(&1), Some(50.0));
        usage.update(start + Duration::from_secs(2), times(&[(1, 7, 1_500)]));
        assert_eq!(usage.percent(&1), Some(100.0));
    }

    #[test]
    fn a_new_process_or_a_reused_pid_has_no_usage_yet() {
        let start = Instant::now();
        let mut usage = CpuUsage::default();
        usage.update(start, times(&[(1, 7, 9_000)]));
        usage.update(start + Duration::from_secs(1), times(&[(1, 8, 100), (2, 8, 100)]));
        assert_eq!(usage.percent(&1), None);
        assert_eq!(usage.percent(&2), None);
    }
}
