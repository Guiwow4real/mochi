//! ACP host: one long-lived `omp acp` child process (G §3–§6).
//!
//! Two call shapes, deliberately different:
//!   · `call`   — blocks until the matching response arrives (initialize, session/new)
//!   · `send`   — fire and forget, the answer arrives as an event (session/prompt: a turn can last minutes)
//!
//! Every server→client notification is forwarded verbatim; the renderer decides what to render.
//! Permission requests are forwarded too, and answered through `reply_permission`.

use serde_json::{json, Value};
use std::collections::HashMap;
use std::io::{BufRead, BufReader, Write};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc::{channel, Sender};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::{AppHandle, Emitter};

/// Where the host sends events. A closure instead of an `AppHandle` so the whole protocol path
/// can be exercised by a test that never starts the GUI.
pub type Emit = Box<dyn Fn(&str, Value) + Send + Sync>;

const CALL_TIMEOUT: Duration = Duration::from_secs(30);

pub struct AcpHost {
    stdin: Mutex<ChildStdin>,
    child: Child,
    next_id: AtomicU64,
    /// Shared with the reader thread: a fresh map here would silently swallow every response.
    pending: Arc<Mutex<HashMap<u64, Sender<Value>>>>,
    pub session_id: Option<String>,
    pub approval: String,
}

impl AcpHost {
    /// Spawns the engine and wires its stdout into Tauri events.
    /// `approval` is passed to the process, because that is the only per-session approval lever
    /// the engine exposes (see I §R2).
    pub fn spawn(app: AppHandle, approval: &str) -> Result<Self, String> {
        Self::spawn_with(
            Box::new(move |event, payload| {
                let _ = app.emit(event, payload);
            }),
            approval,
        )
    }

    /// Same, with the event sink supplied by the caller (tests).
    pub fn spawn_with(emit: Emit, approval: &str) -> Result<Self, String> {
        let mut command = Command::new("omp");
        command
            .arg("acp")
            .arg("--approval-mode")
            .arg(approval)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            command.creation_flags(CREATE_NO_WINDOW);
        }

        let mut child = command.spawn().map_err(|e| format!("cannot start `omp acp`: {e}"))?;
        let stdin = child.stdin.take().ok_or("acp: no stdin")?;
        let stdout = child.stdout.take().ok_or("acp: no stdout")?;

        let pending: Arc<Mutex<HashMap<u64, Sender<Value>>>> = Arc::new(Mutex::new(HashMap::new()));

        {
            let emit = std::sync::Arc::new(emit);
            let pending = pending.clone();
            std::thread::spawn(move || {
                let reader = BufReader::new(stdout);
                for line in reader.lines() {
                    let Ok(line) = line else { break };
                    if line.trim().is_empty() {
                        continue;
                    }
                    let Ok(value) = serde_json::from_str::<Value>(&line) else {
                        continue;
                    };
                    let method = value.get("method").and_then(|m| m.as_str()).unwrap_or("");

                    if !method.is_empty() {
                        // server → client notification or request
                        if method == "session/request_permission" {
                            emit("acp://permission", value.clone());
                        }
                        emit("acp://update", value.clone());
                        continue;
                    }

                    // response to one of our requests
                    if let Some(id) = value.get("id").and_then(|i| i.as_u64()) {
                        let sender = pending.lock().ok().and_then(|mut map| map.remove(&id));
                        if let Some(sender) = sender {
                            let _ = sender.send(value);
                            continue;
                        }
                    }
                    emit("acp://result", value);
                }
                emit("acp://status", json!({ "state": "exited" }));
            });
        }
        Ok(Self {
            stdin: Mutex::new(stdin),
            child,
            next_id: AtomicU64::new(1),
            pending: pending.clone(),
            session_id: None,
            approval: approval.to_string(),
        })
    }

    fn write(&self, payload: Value) -> Result<(), String> {
        let mut w = self.stdin.lock().map_err(|_| "acp stdin poisoned")?;
        writeln!(w, "{payload}").map_err(|e| format!("acp write: {e}"))?;
        w.flush().map_err(|e| format!("acp flush: {e}"))
    }

    /// Blocks until the response with our id comes back.
    fn call(&self, method: &str, params: Value) -> Result<Value, String> {
        let id = self.next_id.fetch_add(1, Ordering::Relaxed);
        let (tx, rx) = channel();
        self.pending
            .lock()
            .map_err(|_| "acp pending poisoned")?
            .insert(id, tx);
        self.write(json!({ "jsonrpc": "2.0", "id": id, "method": method, "params": params }))?;

        match rx.recv_timeout(CALL_TIMEOUT) {
            Ok(value) => {
                if let Some(error) = value.get("error") {
                    Err(format!("{} failed: {}", method, error))
                } else {
                    Ok(value.get("result").cloned().unwrap_or(Value::Null))
                }
            }
            Err(_) => {
                let _ = self.pending.lock().map(|mut m| m.remove(&id));
                Err(format!("{method} timed out after {CALL_TIMEOUT:?}"))
            }
        }
    }

    /// Fire and forget: the turn's result arrives as an `acp://result` event.
    fn send(&self, method: &str, params: Value) -> Result<u64, String> {
        let id = self.next_id.fetch_add(1, Ordering::Relaxed);
        self.write(json!({ "jsonrpc": "2.0", "id": id, "method": method, "params": params }))?;
        Ok(id)
    }

    pub fn initialize(&self) -> Result<Value, String> {
        self.call(
            "initialize",
            json!({ "protocolVersion": 1, "clientCapabilities": {} }),
        )
    }

    pub fn new_session(&mut self, cwd: &str) -> Result<Value, String> {
        let result = self.call("session/new", json!({ "cwd": cwd, "mcpServers": [] }))?;
        self.session_id = result
            .get("sessionId")
            .and_then(|s| s.as_str())
            .map(str::to_string);
        if self.session_id.is_none() {
            return Err("session/new returned no sessionId".into());
        }
        Ok(result)
    }

    /// Resumes an existing session without replaying its history. Mochi already paints the
    /// transcript from disk, and `session/resume` is also the path that avoids the file fork
    /// `session/load` can create. Older hosts fall back to `session/load`.
    pub fn load_session(&mut self, session_id: &str, cwd: &str) -> Result<Value, String> {
        let params = json!({ "sessionId": session_id, "cwd": cwd, "mcpServers": [] });
        let result = self
            .call("session/resume", params.clone())
            .or_else(|_| self.call("session/load", params))?;
        // a plain resume keeps the id we asked for (verified: the response carries only
        // configOptions and modes); a forking load names the new one, and the window
        // follows that instead of pointing at a dead file
        self.session_id = result
            .get("sessionId")
            .and_then(|s| s.as_str())
            .map(str::to_string)
            .or_else(|| Some(session_id.to_string()));
        Ok(result)
    }

    pub fn prompt(&self, text: &str) -> Result<u64, String> {
        let session_id = self.session_id.clone().ok_or("no active session")?;
        self.send(
            "session/prompt",
            json!({
                "sessionId": session_id,
                "prompt": [{ "type": "text", "text": text }]
            }),
        )
    }

    pub fn cancel(&self) -> Result<(), String> {
        let session_id = self.session_id.clone().ok_or("no active session")?;
        self.send("session/cancel", json!({ "sessionId": session_id }))?;
        Ok(())
    }

    pub fn set_config(&self, config_id: &str, value: &str) -> Result<Value, String> {
        let session_id = self.session_id.clone().ok_or("no active session")?;
        self.call(
            "session/set_config_option",
            json!({ "sessionId": session_id, "configId": config_id, "value": value }),
        )
    }

    /// Answers a `session/request_permission` request by echoing its own id back.
    pub fn reply_permission(&self, request_id: Value, option_id: &str) -> Result<(), String> {
        self.write(json!({
            "jsonrpc": "2.0",
            "id": request_id,
            "result": { "outcome": { "outcome": "selected", "optionId": option_id } }
        }))
    }

    /// False once the engine process has exited; the slot then needs reaping.
    pub fn is_alive(&mut self) -> bool {
        match self.child.try_wait() {
            Ok(Some(_)) => false,
            Ok(None) => true,
            Err(_) => false,
        }
    }

    pub fn kill(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::{Arc, Mutex};
    use std::time::{Duration, Instant};

    /// Diagnostic: spawn the engine by hand and show what it says on stderr.
    #[test]
    fn spawn_probe() {
        use std::io::{BufRead, BufReader, Write};
        use std::process::{Command, Stdio};
        let mut child = Command::new("omp")
            .args(["acp", "--approval-mode", "always-ask"])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .expect("spawn");
        {
            let mut stdin = child.stdin.take().unwrap();
            writeln!(
                stdin,
                "{}",
                json!({"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":1,"clientCapabilities":{}}})
            )
            .unwrap();
            stdin.flush().unwrap();
        }
        let stdout = child.stdout.take().unwrap();
        let mut reader = BufReader::new(stdout);
        let mut line = String::new();
        let read = std::thread::spawn(move || {
            let _ = reader.read_line(&mut line);
            line
        });
        std::thread::sleep(Duration::from_secs(8));
        let stderr_text = std::fs::read_to_string("nul").unwrap_or_default();
        let _ = stderr_text;
        match read.join() {
            Ok(line) if !line.trim().is_empty() => eprintln!("engine said: {}", line.trim()),
            _ => {
                let mut err = String::new();
                if let Some(mut e) = child.stderr.take() {
                    use std::io::Read;
                    let _ = e.read_to_string(&mut err);
                }
                eprintln!("no stdout after 8s. stderr: {err:?}");
            }
        }
        let _ = child.kill();
    }

    /// The whole engine path in one test: spawn → initialize → session/new → prompt → stream → result.
    /// It calls a real model, so it only runs when asked: `MOCHI_LIVE_ACP=1 cargo test --release`.
    #[test]
    fn a_full_turn_over_acp() {
        if std::env::var("MOCHI_LIVE_ACP").is_err() {
            eprintln!("skipping live ACP turn: set MOCHI_LIVE_ACP=1 to run it");
            return;
        }
        let events: Arc<Mutex<Vec<(String, Value)>>> = Arc::new(Mutex::new(Vec::new()));
        let sink = events.clone();
        let mut host = AcpHost::spawn_with(
            Box::new(move |name, payload| {
                if let Ok(mut list) = sink.lock() {
                    list.push((name.to_string(), payload));
                }
            }),
            "always-ask",
        )
        .expect("spawn omp acp");

        let info = host.initialize().expect("initialize");
        assert!(info.get("agentInfo").is_some(), "no agentInfo in {info}");

        let sandbox = std::env::temp_dir().join("mochi-acp-test");
        std::fs::create_dir_all(&sandbox).expect("temp cwd");
        let session = host
            .new_session(&sandbox.display().to_string())
            .expect("session/new");
        assert!(session.get("sessionId").is_some(), "no sessionId in {session}");
        assert!(
            session.get("configOptions").is_some(),
            "no configOptions in {session}"
        );

        let started = Instant::now();
        let id = host.prompt("Reply with exactly: ok").expect("prompt");

        let deadline = Instant::now() + Duration::from_secs(120);
        let mut result: Option<Value> = None;
        let mut updates = 0usize;
        let mut assistant_text = String::new();

        while Instant::now() < deadline {
            let batch = {
                let mut guard = events.lock().unwrap();
                std::mem::take(&mut *guard)
            };
            for (name, payload) in batch {
                if name == "acp://update" {
                    updates += 1;
                    if let Some(update) = payload
                        .get("params")
                        .and_then(|p| p.get("update"))
                        .filter(|u| u.get("sessionUpdate").and_then(|s| s.as_str()) == Some("agent_message_chunk"))
                    {
                        if let Some(text) = update
                            .get("content")
                            .and_then(|c| c.get("text"))
                            .and_then(|t| t.as_str())
                        {
                            assistant_text.push_str(text);
                        }
                    }
                }
                if name == "acp://result" && payload.get("id").and_then(|v| v.as_u64()) == Some(id) {
                    result = Some(payload);
                }
            }
            if result.is_some() {
                break;
            }
            std::thread::sleep(Duration::from_millis(80));
        }

        let result = result.expect("no acp://result for the prompt id");
        let stop = result
            .get("result")
            .and_then(|r| r.get("stopReason"))
            .and_then(|s| s.as_str());
        eprintln!(
            "turn: stop={stop:?} updates={updates} elapsed={}ms text={assistant_text:?}",
            started.elapsed().as_millis()
        );
        assert_eq!(stop, Some("end_turn"), "result: {result}");
        assert!(updates > 0, "no session/update notifications arrived");
        assert!(
            assistant_text.to_lowercase().contains("ok"),
            "assistant text was {assistant_text:?}"
        );
        host.kill();
    }
}
