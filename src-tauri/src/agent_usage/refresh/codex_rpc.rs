//! Codex `app-server` stdio JSON-RPC client for `account/rateLimits/read`.

use std::ffi::OsStr;
use std::io::{BufRead, BufReader, Write};
use std::path::Path;
use std::process::Stdio;
use std::sync::mpsc;
use std::time::{Duration, Instant};

use serde_json::Value;

use super::process::{
    base_command, spawn_stderr_reader, BoundedThread, ManagedChild, ProcError, JOIN_BOUND,
    LEADER_EXIT_DRAIN, MAX_STDOUT_BYTES, POLL_SLICE,
};

const MAX_RPC_LINE_BYTES: usize = 256 * 1024;
const MAX_RPC_LINES: usize = 256;
const GRACEFUL_EXIT_WAIT: Duration = Duration::from_millis(300);

#[derive(Debug)]
pub enum CodexRpcOutput {
    Result(Value),
    RpcError { code: i64, message: String },
    Exited { stderr: String },
}

/// Runs `codex app-server`, performs `initialize` -> `initialized` -> `account/rateLimits/read`,
/// and always terminates and reaps the child tree with bounded thread joins afterward.
pub fn run_codex_rpc(
    executable: &Path,
    path_env: Option<&OsStr>,
    timeout: Duration,
) -> Result<CodexRpcOutput, ProcError> {
    let mut cmd = base_command(executable, &["app-server"], path_env);
    cmd.stdin(Stdio::piped());
    let mut managed = ManagedChild::spawn(cmd)?;
    let mut stdin = managed.take_stdin().ok_or(ProcError::Io)?;
    let stdout_pipe = managed.take_stdout().ok_or(ProcError::Io)?;
    let stderr_pipe = managed.take_stderr().ok_or(ProcError::Io)?;

    let (line_tx, line_rx) = mpsc::sync_channel::<Result<Option<String>, ProcError>>(32);
    let stdout_thread = BoundedThread::spawn(move || {
        let mut reader = BufReader::new(stdout_pipe);
        let mut total_bytes: usize = 0;
        let mut line_count: usize = 0;
        loop {
            match read_bounded_line(&mut reader, MAX_RPC_LINE_BYTES) {
                Ok(Some(line)) => {
                    total_bytes = total_bytes.saturating_add(line.len());
                    line_count += 1;
                    if total_bytes > MAX_STDOUT_BYTES || line_count > MAX_RPC_LINES {
                        let _ = line_tx.send(Err(ProcError::OutputTooLarge));
                        break;
                    }
                    if line_tx.send(Ok(Some(line))).is_err() {
                        break;
                    }
                }
                Ok(None) => {
                    let _ = line_tx.send(Ok(None));
                    break;
                }
                Err(err) => {
                    let _ = line_tx.send(Err(err));
                    break;
                }
            }
        }
    });
    let stderr_thread = spawn_stderr_reader(stderr_pipe);

    let deadline = Instant::now() + timeout;
    let init_payload = serde_json::json!({
        "id": 1,
        "method": "initialize",
        "params": {
            "clientInfo": {
                "name": "yerminal",
                "version": env!("CARGO_PKG_VERSION"),
            },
            "capabilities": {
                "experimentalApi": false,
            },
        },
    });
    let outcome = (|| -> Result<CodexRpcOutput, ProcError> {
        write_json_line(&mut stdin, &init_payload)?;
        match wait_rpc_response(&line_rx, &mut managed, 1, deadline)? {
            RpcMessage::Result(_) => {}
            RpcMessage::Error { code, message } => {
                return Ok(CodexRpcOutput::RpcError { code, message });
            }
            RpcMessage::Eof => return Ok(CodexRpcOutput::Exited { stderr: String::new() }),
        }

        write_json_line(&mut stdin, &serde_json::json!({ "method": "initialized" }))?;
        write_json_line(
            &mut stdin,
            &serde_json::json!({
                "id": 2,
                "method": "account/rateLimits/read",
                "params": Value::Null,
            }),
        )?;

        match wait_rpc_response(&line_rx, &mut managed, 2, deadline)? {
            RpcMessage::Result(val) => Ok(CodexRpcOutput::Result(val)),
            RpcMessage::Error { code, message } => Ok(CodexRpcOutput::RpcError { code, message }),
            RpcMessage::Eof => Ok(CodexRpcOutput::Exited { stderr: String::new() }),
        }
    })();

    // Drop `line_rx` BEFORE waiting on `stdout_thread` so a full sync_channel can never deadlock
    // `line_tx.send(...)`, and always kill descendants before reaping.
    drop(line_rx);
    drop(stdin);
    match &outcome {
        Ok(CodexRpcOutput::Result(_)) | Ok(CodexRpcOutput::RpcError { .. }) => {
            managed.wait_briefly_then_kill(GRACEFUL_EXIT_WAIT);
        }
        _ => {
            let _ = managed.terminate_and_reap();
        }
    }
    let _ = stdout_thread.finish_within(JOIN_BOUND);
    let stderr = stderr_thread.finish_within(JOIN_BOUND).unwrap_or_default();

    match outcome {
        Ok(CodexRpcOutput::Exited { .. }) => Ok(CodexRpcOutput::Exited { stderr }),
        Err(ProcError::Io) if !stderr.trim().is_empty() => Ok(CodexRpcOutput::Exited { stderr }),
        other => other,
    }
}

enum RpcMessage {
    Result(Value),
    Error { code: i64, message: String },
    Eof,
}

fn wait_rpc_response(
    rx: &mpsc::Receiver<Result<Option<String>, ProcError>>,
    managed: &mut ManagedChild,
    expected_id: i64,
    deadline: Instant,
) -> Result<RpcMessage, ProcError> {
    let mut leader_drain_until: Option<Instant> = None;
    loop {
        if managed.slot().is_cancelled() {
            return Err(ProcError::Cancelled);
        }
        let now = Instant::now();
        if now >= deadline {
            return Err(ProcError::TimedOut);
        }
        let wait = (deadline - now).min(POLL_SLICE);
        let line = match rx.recv_timeout(wait) {
            Ok(Ok(Some(line))) => line,
            Ok(Ok(None)) | Err(mpsc::RecvTimeoutError::Disconnected) => return Ok(RpcMessage::Eof),
            Ok(Err(err)) => return Err(err),
            Err(mpsc::RecvTimeoutError::Timeout) => {
                if managed.leader_has_exited() {
                    let now = Instant::now();
                    let drain_end = *leader_drain_until
                        .get_or_insert_with(|| (now + LEADER_EXIT_DRAIN).min(deadline));
                    if now >= drain_end {
                        return Ok(RpcMessage::Eof);
                    }
                }
                continue;
            }
        };
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let Ok(msg) = serde_json::from_str::<Value>(trimmed) else {
            continue;
        };
        if msg.get("id").and_then(Value::as_i64) != Some(expected_id) {
            continue;
        }
        if let Some(error) = msg.get("error").and_then(Value::as_object) {
            let code = error.get("code").and_then(Value::as_i64).unwrap_or(-1);
            let message = error
                .get("message")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_owned();
            return Ok(RpcMessage::Error { code, message });
        }
        if let Some(result) = msg.get("result") {
            return Ok(RpcMessage::Result(result.clone()));
        }
    }
}

fn write_json_line(stdin: &mut impl Write, payload: &Value) -> Result<(), ProcError> {
    let mut line = serde_json::to_string(payload).map_err(|_| ProcError::Io)?;
    line.push('\n');
    stdin.write_all(line.as_bytes()).map_err(|_| ProcError::Io)?;
    stdin.flush().map_err(|_| ProcError::Io)
}

fn read_bounded_line(reader: &mut impl BufRead, max_bytes: usize) -> Result<Option<String>, ProcError> {
    let mut bytes = Vec::new();
    loop {
        let chunk = reader.fill_buf().map_err(|_| ProcError::Io)?;
        if chunk.is_empty() {
            if bytes.is_empty() {
                return Ok(None);
            }
            return Ok(Some(String::from_utf8_lossy(&bytes).into_owned()));
        }
        if let Some(pos) = chunk.iter().position(|&b| b == b'\n') {
            let take = pos + 1;
            if bytes.len().saturating_add(take) > max_bytes {
                return Err(ProcError::OutputTooLarge);
            }
            bytes.extend_from_slice(&chunk[..take]);
            reader.consume(take);
            return Ok(Some(String::from_utf8_lossy(&bytes).into_owned()));
        }
        let len = chunk.len();
        if bytes.len().saturating_add(len) > max_bytes {
            return Err(ProcError::OutputTooLarge);
        }
        bytes.extend_from_slice(chunk);
        reader.consume(len);
    }
}
