//! Linux counterpart of the Windows job object: finds and stops everything a terminal started.
//!
//! The kernel offers no unprivileged "job", so membership is worked out when the terminal closes.
//! A process belongs to the terminal when it carries the terminal's tag in its environment (which
//! survives `nohup`, `setsid` and a double fork), descends from a member, or shares a session led
//! by a member (which covers children started with a cleaned environment).

use std::{
    collections::{HashMap, HashSet},
    sync::atomic::{AtomicU64, Ordering},
    thread,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

use super::proc_table::{self, Identity, Process};

/// Tags of the terminals a process runs in, outermost first, separated by `/`. A yerminal started
/// inside a terminal hands its own tag down, so closing the outer terminal also stops the inner
/// yerminal and its terminals, while closing an inner terminal never reaches outwards.
pub(super) const TAG_ENV: &str = "YERMINAL_TERMINAL_TAGS";
const TAG_SEPARATOR: char = '/';

/// Time programs get to exit on their own before they are killed.
const GRACE: Duration = Duration::from_millis(500);
const POLL_INTERVAL: Duration = Duration::from_millis(10);
/// Rounds of "look again and kill", for processes forked between a look and its kill.
const MAX_KILL_ROUNDS: usize = 20;

/// Unique name of one started terminal. Not the session id, which a later terminal may reuse.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(in crate::terminal) struct TerminalTag {
    own: String,
    chain: String,
}

impl TerminalTag {
    pub(in crate::terminal) fn new() -> Self {
        Self::nested_in(std::env::var(TAG_ENV).ok().as_deref())
    }

    pub(super) fn nested_in(outer: Option<&str>) -> Self {
        static NEXT: AtomicU64 = AtomicU64::new(0);
        let started = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_or(0, |elapsed| elapsed.as_nanos());
        let count = NEXT.fetch_add(1, Ordering::Relaxed);
        let own = format!("{}-{started:x}-{count}", std::process::id());
        let chain = match outer.filter(|outer| !outer.is_empty()) {
            Some(outer) => format!("{outer}{TAG_SEPARATOR}{own}"),
            None => own.clone(),
        };
        Self { own, chain }
    }

    /// The variable the terminal's first process must start with.
    pub(in crate::terminal) fn env(&self) -> (&'static str, &str) {
        (TAG_ENV, &self.chain)
    }

    fn is_in(&self, chain: &str) -> bool {
        chain.split(TAG_SEPARATOR).any(|tag| tag == self.own)
    }
}

/// What is needed to find one terminal's processes again.
pub(super) struct TerminalTree {
    tag: TerminalTag,
    shell: Option<Identity>,
}

impl TerminalTree {
    /// `shell_pid` must be a child that has not been reaped yet, so its pid cannot be reused.
    pub(super) fn new(tag: TerminalTag, shell_pid: Option<u32>) -> Self {
        let shell = shell_pid.and_then(|pid| proc_table::identity(pid as i32));
        Self { tag, shell }
    }
}

/// Stops every process of `trees`: asks first, then kills what is left after `GRACE`. Blocks until
/// they are gone, but never much longer than the grace period. The terminals share the wait.
pub(super) fn terminate(trees: &[&TerminalTree]) {
    if trees.is_empty() {
        return;
    }
    // Members seen so far: they stay targets when their parent (and so the link to them) is gone.
    let mut known: HashSet<Identity> = trees.iter().filter_map(|tree| tree.shell).collect();
    let targets = find_targets(trees, &mut known);
    if targets.is_empty() {
        return;
    }
    // The terminal's own shell gets what a closing terminal sends: interactive shells ignore SIGTERM
    // and save their history on SIGHUP. Others get SIGTERM alone, since a SIGHUP right behind it
    // would end programs that only clean up on SIGTERM. A stopped process has to continue first.
    for target in &targets {
        let is_shell = trees.iter().any(|tree| tree.shell == Some(*target));
        let ask = if is_shell { libc::SIGHUP } else { libc::SIGTERM };
        proc_table::signal(*target, &[ask, libc::SIGCONT]);
    }
    if !all_exit_within(&targets, GRACE / 2) {
        // Shells started inside the shell.
        for target in &targets {
            proc_table::signal(*target, &[libc::SIGHUP]);
        }
        all_exit_within(&targets, GRACE / 2);
    }
    for _ in 0..MAX_KILL_ROUNDS {
        let left = find_targets(trees, &mut known);
        if left.is_empty() {
            return;
        }
        for target in left {
            proc_table::signal(target, &[libc::SIGKILL]);
        }
        thread::sleep(POLL_INTERVAL);
    }
}

fn all_exit_within(targets: &[Identity], limit: Duration) -> bool {
    let deadline = Instant::now() + limit;
    while targets.iter().any(|target| proc_table::is_running(*target)) {
        if Instant::now() >= deadline {
            return false;
        }
        thread::sleep(POLL_INTERVAL);
    }
    true
}

fn find_targets(trees: &[&TerminalTree], known: &mut HashSet<Identity>) -> Vec<Identity> {
    let processes = proc_table::read_all(TAG_ENV);
    let tags: Vec<&TerminalTag> = trees.iter().map(|tree| &tree.tag).collect();
    let members = members(&processes, &tags, known, std::process::id() as i32);
    known.extend(members.iter().map(|process| process.identity));
    // SAFETY: getuid has no preconditions and cannot fail.
    let uid = unsafe { libc::getuid() };
    members
        .into_iter()
        .filter(|process| process.running && process.uid == uid)
        .map(|process| process.identity)
        .collect()
}

/// The processes that belong to the terminals `tags`, given the members found earlier. Never
/// includes `own_pid`, its ancestors, or a process that is tagged for other terminals only.
pub(super) fn members<'a>(
    processes: &'a [Process],
    tags: &[&TerminalTag],
    known: &HashSet<Identity>,
    own_pid: i32,
) -> Vec<&'a Process> {
    let excluded = with_ancestors(processes, own_pid);
    let mut found: HashSet<i32> = HashSet::new();
    let mut candidates: Vec<&Process> = Vec::new();
    for process in processes {
        let pid = process.identity.pid;
        if excluded.contains(&pid) {
            continue;
        }
        let tagged = process
            .tags
            .as_deref()
            .map(|chain| tags.iter().any(|tag| tag.is_in(chain)));
        if known.contains(&process.identity) || tagged == Some(true) {
            found.insert(pid);
        } else if tagged.is_none() {
            candidates.push(process);
        }
    }
    // Links to members, until a pass adds nothing. A session id cannot be a reused pid while its
    // leader is a verified member, so only sessions with a present leader count.
    loop {
        let before = candidates.len();
        candidates.retain(|process| {
            let linked = found.contains(&process.parent) || found.contains(&process.session);
            if linked {
                found.insert(process.identity.pid);
            }
            !linked
        });
        if candidates.len() == before {
            break;
        }
    }
    processes
        .iter()
        .filter(|process| found.contains(&process.identity.pid))
        .collect()
}

fn with_ancestors(processes: &[Process], own_pid: i32) -> HashSet<i32> {
    let parents: HashMap<i32, i32> = processes
        .iter()
        .map(|process| (process.identity.pid, process.parent))
        .collect();
    // Pid 0 and 1 are never members, whatever the table says.
    let mut line = HashSet::from([0, 1]);
    let mut next = Some(own_pid);
    while let Some(pid) = next {
        if !line.insert(pid) {
            break;
        }
        next = parents.get(&pid).copied();
    }
    line
}

#[cfg(test)]
mod tests;
