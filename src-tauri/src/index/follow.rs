//! Live session follower: tails one `.jsonl` file and emits the events appended to it.
//!
//! The point is the CLI and the window showing the same conversation. OMP appends every
//! message to the session file, so reading the tail is enough — no second protocol, no
//! coupling to the TUI, and it works while this window only has the file open read-only.
//!
//! Polling beats inotify here: it survives the file being rewritten (offset reset), it costs
//! one `stat` per tick when idle, and it cannot miss a write that lands between watcher events.

use std::fs::File;
use std::io::{BufReader, Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Duration;

use tauri::{AppHandle, Emitter};

use super::scan::{events_from_line, SessionEvent};

const TICK: Duration = Duration::from_millis(400);

/// (canonical path for reading, the string the UI asked for — echoed back so it can match)
pub type Target = Arc<Mutex<Option<(PathBuf, String)>>>;

pub fn new_target() -> Target {
    Arc::new(Mutex::new(None))
}

/// Points the follower at one session file, or at nothing. Paths outside `root` are refused.
pub fn set_target(root: &Path, target: &Target, path: Option<&str>) -> Result<(), String> {
    let next = match path {
        None => None,
        Some(candidate) => {
            let canonical_root = root.canonicalize().map_err(|e| format!("sessions root: {e}"))?;
            let canonical = PathBuf::from(candidate)
                .canonicalize()
                .map_err(|e| format!("session file: {e}"))?;
            if !canonical.starts_with(&canonical_root) {
                return Err("refused: path is outside the sessions root".into());
            }
            // Windows canonicalise returns \?\-prefixed paths; the UI matches on what it sent
            Some((canonical, candidate.to_string()))
        }
    };
    *target.lock().map_err(|_| "follow target poisoned")? = next;
    Ok(())
}

/// A partial line longer than this is corruption, not a slow write; drop it.
const MAX_PENDING: usize = 1 << 20;

struct Cursor {
    path: PathBuf,
    offset: u64,
    pending_bytes: Vec<u8>,
}

impl Cursor {
    fn new(path: PathBuf) -> Self {
        let offset = std::fs::metadata(&path).map(|m| m.len()).unwrap_or(0);
        Self { path, offset, pending_bytes: Vec::new() }
    }
}

/// Reads whatever was appended since the last tick. Returns (events, reset).
fn drain(cursor: &mut Cursor) -> (Vec<SessionEvent>, bool) {
    let size = match std::fs::metadata(&cursor.path) {
        Ok(meta) => meta.len(),
        Err(_) => return (Vec::new(), false),
    };

    let mut reset = false;
    if size < cursor.offset {
        // the session was rewritten or rotated: start over and let the UI rebuild
        cursor.offset = 0;
        cursor.pending_bytes.clear();
        reset = true;
    }
    if size == cursor.offset {
        return (Vec::new(), reset);
    }

    let mut file = match File::open(&cursor.path) {
        Ok(f) => f,
        Err(_) => return (Vec::new(), reset),
    };
    if file.seek(SeekFrom::Start(cursor.offset)).is_err() {
        return (Vec::new(), reset);
    }

    let mut reader = BufReader::new(file);
    // read BYTES, not &str: a multibyte character can straddle the read boundary, and
    // read_to_string would fail the whole tick over one split character
    let mut chunk = Vec::new();
    if reader.read_to_end(&mut chunk).is_err() {
        return (Vec::new(), reset);
    }
    cursor.offset = size;

    let mut buffer = std::mem::take(&mut cursor.pending_bytes);
    buffer.extend_from_slice(&chunk);

    let mut events = Vec::new();
    let mut start = 0usize;
    for (index, byte) in buffer.iter().enumerate() {
        if *byte != b'\n' {
            continue;
        }
        let line = &buffer[start..index];
        start = index + 1;
        // an incomplete multibyte tail stays pending; only well-formed lines parse
        let Ok(text) = std::str::from_utf8(line) else {
            continue;
        };
        if text.trim().is_empty() {
            continue;
        }
        events.extend(events_from_line(text));
    }
    // cap the carry: a crashed writer's garbage must not grow without bound
    let carry = &buffer[start..];
    if carry.len() > MAX_PENDING {
        cursor.pending_bytes = Vec::new();
    } else {
        cursor.pending_bytes = carry.to_vec();
    }
    (events, reset)
}

/// One pump iteration: read the target, drain new bytes, emit what appeared.
/// Split out of `spawn` so the loop runs under test with a captured sink.
fn pump<S, E>(target: &Target, cursor: &mut Option<Cursor>, sink: &mut S, emit: E) -> ()
where
    E: FnOnce(&mut S, &str, serde_json::Value),
{
    let wanted = target.lock().ok().and_then(|guard| guard.clone());
    match wanted {
        None => {
            *cursor = None;
        }
        Some((canonical, requested)) => {
            let same = cursor.as_ref().map(|c| c.path == canonical).unwrap_or(false);
            if !same {
                *cursor = Some(Cursor::new(canonical.clone()));
            }
            if let Some(state) = cursor.as_mut() {
                let (events, reset) = drain(state);
                if reset || !events.is_empty() {
                    emit(
                        sink,
                        "session://append",
                        serde_json::json!({
                            "path": requested,
                            "events": events,
                            "reset": reset,
                        }),
                    );
                }
            }
        }
    }
}

/// One thread for the whole app. It sleeps until a target is set, so an idle window is free.
pub fn spawn(app: AppHandle, target: Target) {
    thread::spawn(move || {
        let mut cursor: Option<Cursor> = None;
        loop {
            // the sink is the handle itself; `emit` borrows it once per iteration
            pump(&target, &mut cursor, &mut (), |_, event, payload| {
                let _ = app.emit(event, payload);
            });
            thread::sleep(TICK);
        }
    });
}
#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    fn temp_session(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join("mochi-follow-tests");
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join(name);
        std::fs::write(&path, b"").unwrap();
        path
    }

    fn message(role: &str, text: &str) -> String {
        format!(
            "{{\"type\":\"message\",\"message\":{{\"role\":\"{role}\",\"content\":[{{\"type\":\"text\",\"text\":\"{text}\"}}]}}}}\n"
        )
    }

    #[test]
    fn drain_reads_only_what_was_appended() {
        let path = temp_session("append.jsonl");
        let mut cursor = Cursor::new(path.clone());

        let mut file = std::fs::OpenOptions::new().append(true).open(&path).unwrap();
        file.write_all(message("user", "hi").as_bytes()).unwrap();
        file.flush().unwrap();

        let (events, reset) = drain(&mut cursor);
        assert!(!reset);
        assert_eq!(events.len(), 1);
        assert_eq!(events[0].kind, "user");
        assert_eq!(events[0].text, "hi");

        // nothing new → nothing emitted
        let (again, _) = drain(&mut cursor);
        assert!(again.is_empty());

        // a second append is picked up, still without replaying the first
        file.write_all(message("assistant", "hello").as_bytes()).unwrap();
        file.flush().unwrap();
        let (next, _) = drain(&mut cursor);
        assert_eq!(next.len(), 1);
        assert_eq!(next[0].text, "hello");
    }

    #[test]
    fn a_partial_line_waits_for_its_newline() {
        let path = temp_session("partial.jsonl");
        let mut cursor = Cursor::new(path.clone());
        let line = message("assistant", "streamed");
        let (head, tail) = line.split_at(20);

        let mut file = std::fs::OpenOptions::new().append(true).open(&path).unwrap();
        file.write_all(head.as_bytes()).unwrap();
        file.flush().unwrap();
        assert!(drain(&mut cursor).0.is_empty(), "no event before the line ends");

        file.write_all(tail.as_bytes()).unwrap();
        file.flush().unwrap();
        let (events, _) = drain(&mut cursor);
        assert_eq!(events.len(), 1);
        assert_eq!(events[0].text, "streamed");
    }

    /// set_target refuses paths outside the sessions root and accepts files inside;
    /// clearing with None always succeeds. This is the gate the renderer talks to.
    #[test]
    fn target_gate_refuses_outside_root() {
        let dir = std::env::temp_dir().join("mochi-follow-gate-test");
        std::fs::create_dir_all(&dir).unwrap();
        let inside = dir.join("in.jsonl");
        std::fs::write(&inside, b"").unwrap();
        let root = dir.clone();
        let target = new_target();

        set_target(&root, &target, inside.to_str()).unwrap();
        let guard = target.lock().unwrap();
        assert!(guard.is_some(), "a path inside the root is accepted");
        let (canonical, requested) = guard.clone().unwrap();
        drop(guard);
        assert_eq!(requested, inside.to_str().unwrap().to_string());
        assert!(canonical.ends_with("in.jsonl"));

        set_target(&root, &target, None).unwrap();
        assert!(target.lock().unwrap().is_none(), "None clears the target");

        let outside = std::env::temp_dir().join("mochi-follow-outside.jsonl");
        std::fs::write(&outside, b"").unwrap();
        let result = set_target(&root, &target, outside.to_str());
        assert!(result.is_err(), "a path outside the root is refused");
        assert!(target.lock().unwrap().is_none(), "the refusal leaves no target");
    }

    /// The loop as the UI meets it: set a target, append lines, one pump emits them;
    /// point elsewhere and the next pump reports a reset. Zero GUI involved.
    #[test]
    fn pump_loop_emits_and_resets() {
        let dir = std::env::temp_dir().join("mochi-follow-pump-test");
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("live.jsonl");
        std::fs::write(&path, b"").unwrap();
        let root = dir.clone();
        let target = new_target();
        set_target(&root, &target, path.to_str()).unwrap();

        let mut cursor: Option<Cursor> = None;
        let mut emitted: Vec<(String, serde_json::Value)> = Vec::new();
        let mut pump_once = |cursor: &mut Option<Cursor>, sink: &mut Vec<(String, serde_json::Value)>| {
            pump(&target, cursor, sink, |sink, event, payload| {
                sink.push((event.to_string(), payload));
            });
        };

        // quiet file: nothing emitted
        pump_once(&mut cursor, &mut emitted);
        assert!(emitted.is_empty());

        // one user line appears: one append event carrying it
        let mut file = std::fs::OpenOptions::new().append(true).open(&path).unwrap();
        file.write_all(message("user", "live hi").as_bytes()).unwrap();
        file.flush().unwrap();
        pump_once(&mut cursor, &mut emitted);
        assert_eq!(emitted.len(), 1);
        assert_eq!(emitted[0].0, "session://append");
        assert_eq!(emitted[0].1["path"], path.to_str().unwrap());
        assert_eq!(emitted[0].1["reset"], false);
        let events = emitted[0].1["events"].as_array().unwrap();
        assert_eq!(events.len(), 1);
        assert_eq!(events[0]["kind"], "user");
        assert_eq!(events[0]["text"], "live hi");

        // rewrite the whole file SMALLER (the compaction shape): reset is reported
        std::fs::write(&path, message("assistant", "x").as_bytes()).unwrap();
        pump_once(&mut cursor, &mut emitted);
        assert_eq!(emitted.len(), 2);
        assert_eq!(emitted[1].1["reset"], true);
    }

    #[test]
    fn a_rewritten_file_reports_reset() {
        let path = temp_session("rewrite.jsonl");
        let mut cursor = Cursor::new(path.clone());
        let mut file = std::fs::OpenOptions::new().append(true).open(&path).unwrap();
        file.write_all(message("user", "first").as_bytes()).unwrap();
        file.flush().unwrap();
        assert_eq!(drain(&mut cursor).0.len(), 1);

        std::fs::write(&path, b"").unwrap();
        let (events, reset) = drain(&mut cursor);
        assert!(reset, "a shorter file means it was rewritten");
        assert!(events.is_empty());
    }
}
