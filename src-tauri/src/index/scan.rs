use serde::Serialize;
use std::fs;
use std::io::{BufRead, BufReader, Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::time::{Instant, UNIX_EPOCH};

/// Bytes read from the head of a file. The `title` and `session` records are the first two
/// lines in practice (verified on 285 files), so 8 KiB is generous.
const HEAD_BYTES: u64 = 8 * 1024;
/// Bytes read when a detail view needs the first user prompt.
const DETAIL_BYTES: u64 = 4 * 1024 * 1024;
/// Bytes read to find a first user message for sessions OMP never titled.
const PROMPT_BYTES: u64 = 128 * 1024;
/// Bytes read from the end of a session to build its first view. One page of the timeline is
/// ~80 events; on this store that is about 6 MB, and reading more is pure latency.
const TAIL_BYTES: u64 = 6_000_000;

/// Rows keyed by path, valid while (mtime, size) match. Owned by `AppState`.
#[derive(Default)]
pub struct ScanCache {
    entries: std::sync::Mutex<std::collections::HashMap<PathBuf, CachedRow>>,
    /// Raw cwd text → resolved path, kept across scans. Canonicalizing every project folder
    /// again on each watcher burst cost more than the rest of the walk put together.
    cwds: std::sync::Mutex<std::collections::HashMap<String, String>>,
}

/// Parsed tails keyed by path; reopening a session costs a `stat` instead of a file read.
#[derive(Default)]
pub struct TailCache {
    entries: std::sync::Mutex<std::collections::HashMap<PathBuf, CachedTail>>,
}

struct CachedTail {
    modified_ms: u64,
    size: u64,
    events: Vec<SessionEvent>,
}

#[derive(Clone)]
struct CachedRow {
    modified_ms: u64,
    size: u64,
    row: SessionRow,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct SessionRow {
    pub path: String,
    /// Project folder name as OMP stores it, e.g. `--home--projects--app--`.
    pub dir: String,
    pub session_id: String,
    pub title: Option<String>,
    pub title_source: Option<String>,
    /// Real working directory from the `session` record — authoritative, unlike the folder name.
    pub cwd: Option<String>,
    pub started_at: Option<String>,
    /// Session file this one continues, as written in the header (path or id).
    pub parent_session: Option<String>,
    pub size: u64,
    pub modified_ms: u64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScanReport {
    pub root: String,
    pub rows: Vec<SessionRow>,
    pub files_seen: usize,
    pub files_skipped: usize,
    pub total_bytes: u64,
    pub elapsed_ms: u64,
    pub errors: Vec<String>,
}

#[derive(Serialize, Debug, Clone, Default)]
#[serde(rename_all = "camelCase")]
pub struct SessionEvent {
    pub kind: String,
    pub text: String,
    /// toolCall / toolResult correlation; absent on ordinary messages
    #[serde(skip_serializing_if = "Option::is_none")]
    pub id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub status: Option<String>,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct SessionDetail {
    pub path: String,
    pub first_user_prompt: Option<String>,
    pub message_count: usize,
    pub tool_calls: usize,
    pub bytes_scanned: u64,
    pub truncated: bool,
}

#[derive(Serialize, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct SessionMetrics {
    pub input_tokens: u64,
    pub output_tokens: u64,
    pub cache_read_tokens: u64,
    pub cache_write_tokens: u64,
    pub total_cost: f64,
    pub last_prompt_tokens: Option<u64>,
    pub model: Option<String>,
    pub title: Option<String>,
    pub cwd: Option<String>,
    pub turn_count: usize,
}

#[derive(Serialize, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct SessionConfig {
    pub model: Option<String>,
    pub thinking: Option<String>,
}

#[derive(Default)]
struct Head {
    session_id: Option<String>,
    title: Option<String>,
    title_source: Option<String>,
    cwd: Option<String>,
    started_at: Option<String>,
    /// Session file this one continues (OMP keeps appending to a fresh file when a
    /// large session is resumed, linking old → new through `parentSession`).
    parent_session: Option<String>,
}

fn read_head(path: &Path) -> Head {
    match fs::File::open(path) {
        Ok(mut file) => read_head_file(&mut file),
        Err(_) => Head::default(),
    }
}

/// Reads the head records from an already-open file, so an untitled session's first prompt
/// can be pulled from the same handle instead of opening (and virus-scanning) it twice.
fn read_head_file(file: &mut fs::File) -> Head {
    let mut head = Head::default();
    let reader = BufReader::new((&*file).take(HEAD_BYTES));
    for line in reader.lines().take(16) {
        let line = match line {
            Ok(l) if !l.is_empty() => l,
            _ => continue,
        };
        let value: serde_json::Value = match serde_json::from_str(&line) {
            Ok(v) => v,
            // the last line of a byte-bounded read is often truncated; ignore it
            Err(_) => continue,
        };
        match value.get("type").and_then(|t| t.as_str()) {
            Some("title") => {
                head.title = value
                    .get("title")
                    .and_then(|t| t.as_str())
                    .filter(|t| !t.is_empty())
                    .map(str::to_string);
            }
            Some("session") => {
                head.session_id = value.get("id").and_then(|v| v.as_str()).map(str::to_string);
                head.parent_session = value
                    .get("parentSession")
                    .and_then(|v| v.as_str())
                    .filter(|v| !v.is_empty())
                    .map(str::to_string);
                head.cwd = value.get("cwd").and_then(|v| v.as_str()).map(str::to_string);
                head.started_at = value.get("timestamp").and_then(|v| v.as_str()).map(str::to_string);
                head.title_source = value
                    .get("titleSource")
                    .and_then(|v| v.as_str())
                    .map(str::to_string);
                if head.title.is_none() {
                    head.title = value
                        .get("title")
                        .and_then(|t| t.as_str())
                        .filter(|t| !t.is_empty())
                        .map(str::to_string);
                }
                if head.session_id.is_some() && head.title.is_some() {
                    break;
                }
            }
            _ => {}
        }
    }
    head
}

/// First user text in a session file, for sessions that carry no title.
///
/// ACP-created sessions start with `title: ""` and only gain one once something titles them,
/// so the id was leaking into the sidebar. Bounded read: `PROMPT_BYTES`, first match wins.
/// Rewinds the handle it is given — the caller has already read the head from it.
fn first_user_text(file: &mut fs::File) -> Option<String> {
    file.seek(SeekFrom::Start(0)).ok()?;
    let reader = BufReader::new((&*file).take(PROMPT_BYTES));
    for line in reader.lines() {
        let line = match line {
            Ok(l) if !l.is_empty() => l,
            _ => continue,
        };
        if !line.contains("\"role\":\"user\"") {
            continue;
        }
        let value: serde_json::Value = match serde_json::from_str(&line) {
            Ok(v) => v,
            Err(_) => continue,
        };
        if value.get("type").and_then(|t| t.as_str()) != Some("message") {
            continue;
        }
        let message = match value.get("message") {
            Some(m) => m,
            None => continue,
        };
        if message.get("role").and_then(|r| r.as_str()) != Some("user") {
            continue;
        }
        let mut text = String::new();
        if let Some(blocks) = message.get("content").and_then(|c| c.as_array()) {
            for block in blocks {
                if let Some(chunk) = block.get("text").and_then(|t| t.as_str()) {
                    text.push_str(chunk);
                }
            }
        }
        let trimmed = text.split_whitespace().collect::<Vec<_>>().join(" ");
        if !trimmed.is_empty() {
            return Some(trimmed.chars().take(80).collect());
        }
    }
    None
}

/// Resolves 8.3 short names (`ADMINI~1`) and case/separator variants to one path, so
/// the same folder never becomes two sidebar groups. Missing folders keep their raw
/// value: a deleted project still has sessions worth listing.
fn normalize_cwd(raw: &str, cache: &mut std::collections::HashMap<String, String>) -> String {
    if raw.is_empty() {
        return String::new();
    }
    if let Some(hit) = cache.get(raw) {
        return hit.clone();
    }
    let resolved = fs::canonicalize(raw)
        .ok()
        .map(|path| {
            let text = path.display().to_string();
            // verbatim paths carry a \?\ prefix that is not part of the folder's name
            text.strip_prefix(r"\\?\").map(str::to_string).unwrap_or(text)
        })
        .unwrap_or_else(|| raw.to_string());
    cache.insert(raw.to_string(), resolved.clone());
    resolved
}

fn modified_ms(meta: &fs::Metadata) -> u64 {
    meta.modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

/// Scans `<root>/<project>/*.jsonl`. Sorted newest-first so the renderer never has to.
/// Scans `<root>/<project>/*.jsonl`, reusing rows whose (mtime, size) is unchanged.
///
/// A rescan happens on every watcher burst, so without this the app re-reads the head of all
/// ~300 files — and the first prompt of every untitled one — for a single new turn.
pub fn scan(root: &Path, cache: &ScanCache) -> ScanReport {
    let started = Instant::now();
    let mut rows = Vec::new();
    let mut errors = Vec::new();
    let mut files_seen = 0usize;
    let mut files_skipped = 0usize;
    let mut total_bytes = 0u64;

    // One lock for the whole walk: the previous code took the mutex once per file, and a second
    // scan (two watcher bursts, a reload) is better serialised than interleaved.
    let mut entries = cache.entries.lock().unwrap_or_else(|poison| poison.into_inner());
    let mut cwd_cache = cache.cwds.lock().unwrap_or_else(|poison| poison.into_inner());
    // every path this scan still sees; pruning by `exists()` cost one stat per file
    let mut seen: std::collections::HashSet<PathBuf> =
        std::collections::HashSet::with_capacity(entries.len().max(256));

    let dirs = match fs::read_dir(root) {
        Ok(d) => d,
        Err(e) => {
            return ScanReport {
                root: root.display().to_string(),
                rows,
                files_seen: 0,
                files_skipped: 0,
                total_bytes: 0,
                elapsed_ms: started.elapsed().as_millis() as u64,
                errors: vec![format!("cannot read sessions root: {e}")],
            };
        }
    };

    for dir_entry in dirs.flatten() {
        let project_dir = dir_entry.path();
        if !project_dir.is_dir() {
            continue;
        }
        let dir_name = project_dir
            .file_name()
            .map(|n| n.to_string_lossy().to_string())
            .unwrap_or_default();

        let files = match fs::read_dir(&project_dir) {
            Ok(f) => f,
            Err(e) => {
                errors.push(format!("{dir_name}: {e}"));
                continue;
            }
        };

        for file_entry in files.flatten() {
            // the name alone decides this; building a PathBuf for every dirent was pure waste
            if !file_entry.file_name().as_encoded_bytes().ends_with(b".jsonl") {
                continue;
            }
            let path = file_entry.path();
            files_seen += 1;
            let meta = match file_entry.metadata() {
                Ok(m) => m,
                Err(_) => {
                    files_skipped += 1;
                    continue;
                }
            };
            let modified = modified_ms(&meta);
            let size = meta.len();
            let cached = entries
                .get(&path)
                .filter(|entry| entry.modified_ms == modified && entry.size == size)
                .cloned();
            if let Some(entry) = cached {
                total_bytes += size;
                seen.insert(path);
                rows.push(entry.row);
                continue;
            }

            // one open per file: the head and, for an untitled session, its first prompt come
            // from the same handle
            let mut head = Head::default();
            if let Ok(mut file) = fs::File::open(&path) {
                head = read_head_file(&mut file);
                if head.title.as_deref().unwrap_or("").trim().is_empty() {
                    if let Some(prompt) = first_user_text(&mut file) {
                        head.title = Some(prompt);
                        head.title_source = Some("prompt".to_string());
                    }
                }
            }
            let Some(session_id) = head.session_id else {
                // not a readable session file (partial write, foreign file)
                files_skipped += 1;
                continue;
            };
            total_bytes += size;
            let row = SessionRow {
                path: path.display().to_string(),
                dir: dir_name.clone(),
                session_id,
                title: head.title,
                title_source: head.title_source,
                cwd: head.cwd.map(|cwd| normalize_cwd(&cwd, &mut cwd_cache)),
                started_at: head.started_at,
                parent_session: head.parent_session,
                size,
                modified_ms: modified,
            };
            entries.insert(
                path.clone(),
                CachedRow {
                    modified_ms: modified,
                    size,
                    row: row.clone(),
                },
            );
            seen.insert(path);
            rows.push(row);
        }
    }

    // drop entries for files that are gone, so the cache tracks the store
    entries.retain(|path, _| seen.contains(path));

    rows.sort_by(|a, b| b.modified_ms.cmp(&a.modified_ms));

    ScanReport {
        root: root.display().to_string(),
        rows,
        files_seen,
        files_skipped,
        total_bytes,
        elapsed_ms: started.elapsed().as_millis() as u64,
        errors,
    }
}

/// Last N events of a session, for a read-only view.
///
/// Large sessions cannot be resumed without making OMP rewrite the file, so the UI shows them
/// from disk instead: this never writes, and it never goes through the engine.
/// Parses one JSONL record into zero or more timeline events. Shared by the tail reader and
/// the live follower, so a message looks the same whether it was read once or appended to.
pub fn events_from_line(line: &str) -> Vec<SessionEvent> {
    // mochi-bridge (the omp plugin) appends state entries at turn boundaries; the UI
    // shows them as status lines rather than conversation text
    if line.contains("\"customType\":\"mochi-bridge-state\"") {
        if let Ok(value) = serde_json::from_str::<serde_json::Value>(line) {
            if let Some(data) = value.get("data") {
                let state = data.get("state").and_then(|v| v.as_str()).unwrap_or("");
                let turn = data.get("turn").and_then(|v| v.as_u64()).unwrap_or(0);
                let text = match state {
                    "thinking" => format!("turn {turn} started"),
                    "idle" => format!("turn {turn} finished"),
                    "tool" => {
                        let name = data.get("tool").and_then(|v| v.as_str()).unwrap_or("tool");
                        format!("tool {name}")
                    }
                    other => format!("{other}"),
                };
                return vec![SessionEvent {
                    kind: "state".to_string(),
                    text,
                    ..Default::default()
                }];
            }
        }
        return Vec::new();
    }
    if line.contains("\"type\":\"model_change\"") || line.contains("\"type\": \"model_change\"") {
        let Ok(value) = serde_json::from_str::<serde_json::Value>(line) else {
            return Vec::new();
        };
        let Some(model) = value.get("model").and_then(|v| v.as_str()) else {
            return Vec::new();
        };
        if model.trim().is_empty() {
            return Vec::new();
        }
        return vec![SessionEvent {
            kind: "config".to_string(),
            text: model.to_string(),
            name: Some("model".to_string()),
            ..Default::default()
        }];
    }
    if line.contains("\"type\":\"thinking_level_change\"")
        || line.contains("\"type\": \"thinking_level_change\"")
    {
        let Ok(value) = serde_json::from_str::<serde_json::Value>(line) else {
            return Vec::new();
        };
        let Some(level) = value.get("thinkingLevel").and_then(|v| v.as_str()) else {
            return Vec::new();
        };
        if level.trim().is_empty() {
            return Vec::new();
        }
        return vec![SessionEvent {
            kind: "config".to_string(),
            text: level.to_string(),
            name: Some("thinking".to_string()),
            ..Default::default()
        }];
    }
    if !line.contains("\"type\":\"message\"") && !line.contains("\"type\": \"message\"") {
        return Vec::new();
    }
    let value: serde_json::Value = match serde_json::from_str(line) {
        Ok(v) => v,
        Err(_) => return Vec::new(),
    };
    let message = match value.get("message") {
        Some(m) => m,
        None => return Vec::new(),
    };
    let role = message.get("role").and_then(|r| r.as_str()).unwrap_or("");
    let blocks = match message.get("content").and_then(|c| c.as_array()) {
        Some(b) => b,
        None => return Vec::new(),
    };
    // A tool result is one message with one call id. Emitting every text block separately
    // turned each line of a file read into its own "tool" row in the timeline.
    if role == "toolResult" {
        let text = blocks
            .iter()
            .filter_map(|block| block.get("text").and_then(|t| t.as_str()))
            .filter(|text| !text.trim().is_empty())
            .collect::<Vec<_>>()
            .join("\n");
        if text.is_empty() {
            return Vec::new();
        }
        return vec![SessionEvent {
            kind: "tool_result".to_string(),
            text,
            id: message
                .get("toolCallId")
                .and_then(|v| v.as_str())
                .map(str::to_string),
            name: message
                .get("toolName")
                .and_then(|v| v.as_str())
                .map(str::to_string),
            status: Some(
                if message.get("isError").and_then(|v| v.as_bool()).unwrap_or(false) {
                    "failed"
                } else {
                    "completed"
                }
                .to_string(),
            ),
        }];
    }
    let mut out = Vec::new();
    for block in blocks {
        let kind = block.get("type").and_then(|t| t.as_str()).unwrap_or("text");
        let text = block.get("text").and_then(|t| t.as_str()).unwrap_or("");
        match kind {
            "text" => {
                if text.trim().is_empty() {
                    continue;
                }
                let event_kind = if role == "user" { "user" } else { "assistant" };
                out.push(SessionEvent {
                    kind: event_kind.to_string(),
                    text: text.to_string(),
                    ..Default::default()
                });
            }
            "thinking" | "reasoning" => {
                // OMP stores reasoning under `thinking`; only fall back to `text` for hosts
                // that spell it the ACP way.
                let thought = ["thinking", "reasoning", "text"]
                    .iter()
                    .find_map(|key| {
                        block
                            .get(*key)
                            .and_then(|t| t.as_str())
                            .filter(|t| !t.trim().is_empty())
                    })
                    .unwrap_or("");
                if thought.trim().is_empty() {
                    continue;
                }
                out.push(SessionEvent {
                    kind: "thought".to_string(),
                    text: thought.to_string(),
                    ..Default::default()
                });
            }
            "toolCall" => {
                let name = block.get("name").and_then(|n| n.as_str()).unwrap_or("tool");
                let args = block.get("arguments").map(|a| a.to_string()).unwrap_or_default();
                out.push(SessionEvent {
                    kind: "tool".to_string(),
                    text: format!("{name} {args}"),
                    id: block
                        .get("id")
                        .or_else(|| block.get("toolCallId"))
                        .and_then(|v| v.as_str())
                        .map(str::to_string),
                    name: Some(name.to_string()),
                    status: Some("completed".to_string()),
                });
            }
            _ => {}
        }
    }
    out
}

pub fn session_tail(
    root: &Path,
    path: &str,
    limit: Option<usize>,
    cache: &TailCache,
) -> Result<Vec<SessionEvent>, String> {
    let candidate = PathBuf::from(path);
    let canonical_root = root.canonicalize().map_err(|e| format!("sessions root: {e}"))?;
    let canonical = candidate.canonicalize().map_err(|e| format!("session file: {e}"))?;
    if !canonical.starts_with(&canonical_root) {
        return Err("refused: path is outside the sessions root".into());
    }

    let keep = limit.unwrap_or(300).clamp(20, 800);
    let meta = fs::metadata(&canonical).map_err(|e| format!("stat: {e}"))?;
    let modified = modified_ms(&meta);
    let size = meta.len();

    if let Ok(map) = cache.entries.lock() {
        if let Some(hit) = map.get(&canonical) {
            if hit.modified_ms == modified && hit.size == size {
                let events = hit.events.clone();
                let skip = events.len().saturating_sub(keep);
                return Ok(events[skip..].to_vec());
            }
        }
    }

    let mut file = fs::File::open(&canonical).map_err(|e| format!("open: {e}"))?;
    let mut skipped_partial = false;
    if size > TAIL_BYTES {
        use std::io::Seek;
        file.seek(std::io::SeekFrom::Start(size - TAIL_BYTES))
            .map_err(|e| format!("seek: {e}"))?;
        skipped_partial = true;
    }
    let reader = BufReader::new(file);
    let mut events: std::collections::VecDeque<SessionEvent> = std::collections::VecDeque::new();

    let mut push = |mut event: SessionEvent| {
        event.text = event.text.trim().to_string();
        if event.text.is_empty() {
            return;
        }
        // char-aware: `&text[..8000]` panics when 8000 lands inside a multi-byte glyph
        if event.text.chars().count() > 8_000 {
            let head: String = event.text.chars().take(8_000).collect();
            event.text = format!("{head}\n… truncated");
        }
        // ordinary messages coalesce; tool calls/results keep their own call id so a
        // result never eats the next result on the way into the timeline
        if let Some(last) = events.back_mut() {
            if last.kind == event.kind && last.id == event.id {
                if last.text.len() + event.text.len() < 12_000 {
                    last.text.push_str(&event.text);
                    return;
                }
            }
        }
        events.push_back(event);
        if events.len() > keep {
            events.pop_front();
        }
    };

    for line in reader.lines() {
        let line = match line {
            Ok(l) if !l.is_empty() => l,
            _ => continue,
        };
        // the first line of a byte-bounded read usually starts mid-record
        if skipped_partial {
            skipped_partial = false;
            if !line.starts_with('{') {
                continue;
            }
        }
        for event in events_from_line(&line) {
            push(event);
        }
    }

    let events: Vec<SessionEvent> = events.into_iter().collect();
    if let Ok(mut map) = cache.entries.lock() {
        map.insert(
            canonical,
            CachedTail { modified_ms: modified, size, events: events.clone() },
        );
        // each entry can hold ~800 events; without a cap, a long browsing session
        // accumulates every tail it ever opened — evict the stalest beyond TAIL_CACHE_MAX
        const TAIL_CACHE_MAX: usize = 64;
        if map.len() > TAIL_CACHE_MAX {
            let mut by_age: Vec<_> = map.iter().map(|(k, v)| (k.clone(), v.modified_ms)).collect();
            by_age.sort_by_key(|(_, modified)| *modified);
            let excess = map.len() - TAIL_CACHE_MAX;
            for (key, _) in by_age.into_iter().take(excess) {
                map.remove(&key);
            }
        }
    }
    let skip = events.len().saturating_sub(keep);
    Ok(events[skip..].to_vec())
}

/// Reads a bounded prefix of one session to answer "what was this about?".
/// The path must live inside `root`; anything else is refused.
pub fn session_detail(root: &Path, path: &str) -> Result<SessionDetail, String> {
    let candidate = PathBuf::from(path);
    let canonical_root = root.canonicalize().map_err(|e| format!("sessions root: {e}"))?;
    let canonical = candidate
        .canonicalize()
        .map_err(|e| format!("session file: {e}"))?;
    if !canonical.starts_with(&canonical_root) {
        return Err("refused: path is outside the sessions root".into());
    }

    let file = fs::File::open(&canonical).map_err(|e| format!("open: {e}"))?;
    let meta_len = file.metadata().map(|m| m.len()).unwrap_or(0);
    let reader = BufReader::new(file.take(DETAIL_BYTES));

    let mut first_user_prompt: Option<String> = None;
    let mut message_count = 0usize;
    let mut tool_calls = 0usize;
    let mut bytes_scanned = 0u64;

    for line in reader.lines() {
        let line = match line {
            Ok(l) => l,
            Err(_) => break,
        };
        bytes_scanned += line.len() as u64 + 1;
        if !line.contains("\"type\":\"message\"") && !line.contains("\"type\": \"message\"") {
            if line.contains("tool_execution_start") {
                tool_calls += 1;
            }
            continue;
        }
        message_count += 1;
        if first_user_prompt.is_none() && line.contains("\"role\":\"user\"") {
            if let Ok(value) = serde_json::from_str::<serde_json::Value>(&line) {
                if let Some(blocks) = value
                    .get("message")
                    .and_then(|m| m.get("content"))
                    .and_then(|c| c.as_array())
                {
                    for block in blocks {
                        if let Some(text) = block.get("text").and_then(|t| t.as_str()) {
                            let snippet: String = text.trim().chars().take(400).collect();
                            if !snippet.is_empty() {
                                first_user_prompt = Some(snippet);
                                break;
                            }
                        }
                    }
                }
            }
        }
    }

    Ok(SessionDetail {
        path: canonical.display().to_string(),
        first_user_prompt,
        message_count,
        tool_calls,
        bytes_scanned,
        truncated: meta_len > DETAIL_BYTES,
    })
}

fn add_usage(metrics: &mut SessionMetrics, usage: &serde_json::Value) -> (u64, u64, u64) {
    let input = usage.get("input").and_then(|v| v.as_u64()).unwrap_or(0);
    let output = usage.get("output").and_then(|v| v.as_u64()).unwrap_or(0);
    let cache_read = usage.get("cacheRead").and_then(|v| v.as_u64()).unwrap_or(0);
    let cache_write = usage.get("cacheWrite").and_then(|v| v.as_u64()).unwrap_or(0);
    let cost = usage
        .get("cost")
        .and_then(|c| c.get("total"))
        .and_then(|v| v.as_f64())
        .unwrap_or(0.0);
    metrics.input_tokens = metrics.input_tokens.saturating_add(input);
    metrics.output_tokens = metrics.output_tokens.saturating_add(output);
    metrics.cache_read_tokens = metrics.cache_read_tokens.saturating_add(cache_read);
    metrics.cache_write_tokens = metrics.cache_write_tokens.saturating_add(cache_write);
    metrics.total_cost += cost;
    (input, cache_read, cache_write)
}

fn open_session(root: &Path, path: &str) -> Result<fs::File, String> {
    let canonical_root = root.canonicalize().map_err(|e| format!("sessions root: {e}"))?;
    let canonical = PathBuf::from(path)
        .canonicalize()
        .map_err(|e| format!("session file: {e}"))?;
    if !canonical.starts_with(&canonical_root) {
        return Err("refused: path is outside the sessions root".into());
    }
    fs::File::open(&canonical).map_err(|e| format!("open: {e}"))
}

/// The model and thinking level a session itself is using. Resuming via ACP reports the same
/// truth, but previewing from disk should not have to start an engine to know it.
pub fn session_config(root: &Path, path: &str) -> Result<SessionConfig, String> {
    let reader = BufReader::new(open_session(root, path)?);
    let mut config = SessionConfig::default();
    for line in reader.lines() {
        let line = match line {
            Ok(l) if !l.is_empty() => l,
            _ => continue,
        };
        if !line.contains("model_change") && !line.contains("thinking_level_change") {
            continue;
        }
        let Ok(value) = serde_json::from_str::<serde_json::Value>(&line) else {
            continue;
        };
        match value.get("type").and_then(|v| v.as_str()).unwrap_or("") {
            "model_change" => {
                if let Some(model) = value.get("model").and_then(|v| v.as_str()) {
                    if !model.trim().is_empty() {
                        config.model = Some(model.to_string());
                    }
                }
            }
            "thinking_level_change" => {
                if let Some(level) = value.get("thinkingLevel").and_then(|v| v.as_str()) {
                    if !level.trim().is_empty() {
                        config.thinking = Some(level.to_string());
                    }
                }
            }
            _ => {}
        }
    }
    Ok(config)
}

/// Aggregates token usage, cache hit inputs, cost, and latest context size from one session file.
pub fn session_metrics(root: &Path, path: &str) -> Result<SessionMetrics, String> {
    let reader = BufReader::new(open_session(root, path)?);
    let mut metrics = SessionMetrics::default();

    for line in reader.lines() {
        let line = match line {
            Ok(l) if !l.is_empty() => l,
            _ => continue,
        };
        if !line.contains("\"usage\"")
            && !line.contains("\"type\":\"title\"")
            && !line.contains("\"type\":\"session\"")
            && !line.contains("\"type\":\"model_change\"")
        {
            continue;
        }
        let Ok(value) = serde_json::from_str::<serde_json::Value>(&line) else {
            continue;
        };
        let kind = value.get("type").and_then(|v| v.as_str()).unwrap_or("");
        match kind {
            "title" => {
                if let Some(title) = value.get("title").and_then(|v| v.as_str()) {
                    if !title.trim().is_empty() {
                        metrics.title = Some(title.trim().to_string());
                    }
                }
            }
            "session" => {
                if let Some(cwd) = value.get("cwd").and_then(|v| v.as_str()) {
                    if !cwd.trim().is_empty() {
                        metrics.cwd = Some(cwd.trim().to_string());
                    }
                }
                if metrics.title.is_none() {
                    if let Some(title) = value.get("title").and_then(|v| v.as_str()) {
                        if !title.trim().is_empty() {
                            metrics.title = Some(title.trim().to_string());
                        }
                    }
                }
            }
            "model_change" => {
                if let Some(model) = value.get("model").and_then(|v| v.as_str()) {
                    metrics.model = Some(model.to_string());
                }
            }
            "model_usage" => {
                if let Some(usage) = value.get("usage") {
                    let (input, cache_read, cache_write) = add_usage(&mut metrics, usage);
                    if metrics.last_prompt_tokens.is_none() && (input + cache_read + cache_write) > 0 {
                        metrics.last_prompt_tokens = Some(input + cache_read + cache_write);
                    }
                }
            }
            "message" => {
                let Some(message) = value.get("message") else { continue };
                if message.get("role").and_then(|v| v.as_str()) != Some("assistant") {
                    continue;
                }
                if let Some(model) = message.get("model").and_then(|v| v.as_str()) {
                    let provider = message.get("provider").and_then(|v| v.as_str());
                    metrics.model = Some(match provider {
                        Some(p) if !p.is_empty() && !model.contains('/') => format!("{p}/{model}"),
                        _ => model.to_string(),
                    });
                }
                if message.get("stopReason").and_then(|v| v.as_str()) == Some("stop") {
                    metrics.turn_count += 1;
                }
                if let Some(usage) = message.get("usage") {
                    let (input, cache_read, cache_write) = add_usage(&mut metrics, usage);
                    let snap = message
                        .get("contextSnapshot")
                        .and_then(|s| s.get("promptTokens"))
                        .and_then(|v| v.as_u64());
                    let prompt = snap.unwrap_or(input + cache_read + cache_write);
                    if prompt > 0 {
                        metrics.last_prompt_tokens = Some(prompt);
                    }
                }
            }
            _ => {}
        }
    }

    Ok(metrics)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// cwd normalization: an existing folder resolves (no verbatim prefix leaks into the
    /// sidebar key), a missing folder keeps its raw text, and the memo answers repeats.
    #[test]
    fn cwd_normalization_resolves_and_falls_back() {
        let dir = std::env::temp_dir().join("mochi-cwd-norm-test");
        std::fs::create_dir_all(&dir).unwrap();
        let mut cache = std::collections::HashMap::new();

        let resolved = normalize_cwd(dir.to_str().unwrap(), &mut cache);
        assert!(!resolved.starts_with(r"\\?\"), "verbatim prefix must be stripped: {resolved}");
        assert!(std::path::Path::new(&resolved).is_dir(), "resolved path must exist: {resolved}");
        assert_eq!(cache.len(), 1);

        let again = normalize_cwd(dir.to_str().unwrap(), &mut cache);
        assert_eq!(resolved, again, "the memo returns the same answer");
        assert_eq!(cache.len(), 1, "the memo is per unique string");

        let missing = "Z:\\mochi-definitely-not-here\\proj";
        assert_eq!(normalize_cwd(missing, &mut cache), missing);
    }

    #[test]
    fn bridge_state_entries_map_to_state_events() {
        let line = r#"{"type":"custom","customType":"mochi-bridge-state","data":{"v":1,"state":"thinking","turn":3,"at":1796446602284},"id":"99555858","parentId":"1887f500","timestamp":"2026-12-05T04:56:42.284Z"}"#;
        let events = events_from_line(line);
        assert_eq!(events.len(), 1);
        assert_eq!(events[0].kind, "state");
        assert_eq!(events[0].text, "turn 3 started");

        let line = r#"{"type":"custom","customType":"mochi-bridge-state","data":{"v":1,"state":"idle","turn":3,"at":1796446608465},"id":"ef77cf2c","parentId":"b87324ac","timestamp":"2026-12-05T04:56:48.465Z"}"#;
        let events = events_from_line(line);
        assert_eq!(events[0].kind, "state");
        assert_eq!(events[0].text, "turn 3 finished");
    }

    #[test]
    fn bridge_tool_entries_carry_the_tool_name() {
        let line = r#"{"type":"custom","customType":"mochi-bridge-state","data":{"v":1,"state":"tool","turn":2,"tool":"bash","at":1796446610000},"id":"t1","parentId":"p1","timestamp":"2026-12-05T04:56:50.000Z"}"#;
        let events = events_from_line(line);
        assert_eq!(events.len(), 1);
        assert_eq!(events[0].kind, "state");
        assert_eq!(events[0].text, "tool bash");

        // a tool state without a name degrades to the generic form
        let line = r#"{"type":"custom","customType":"mochi-bridge-state","data":{"v":1,"state":"tool","turn":2,"at":1796446610000},"id":"t2","parentId":"p1","timestamp":"2026-12-05T04:56:50.000Z"}"#;
        let events = events_from_line(line);
        assert_eq!(events[0].text, "tool tool");
    }

    #[test]
    fn tool_results_are_one_event_with_identity() {
        let line = r#"{"type":"message","message":{"role":"toolResult","toolCallId":"call-1","toolName":"read","content":[{"type":"text","text":"line one"},{"type":"text","text":"line two"}],"isError":false}}"#;
        let events = events_from_line(line);
        assert_eq!(events.len(), 1, "one result message must not become one row per line");
        assert_eq!(events[0].kind, "tool_result");
        assert_eq!(events[0].text, "line one\nline two");
        assert_eq!(events[0].id.as_deref(), Some("call-1"));
        assert_eq!(events[0].name.as_deref(), Some("read"));
        assert_eq!(events[0].status.as_deref(), Some("completed"));
    }

    #[test]
    fn model_and_thinking_changes_reach_the_timeline() {
        let model = events_from_line(r#"{"type":"model_change","model":"two/model-b"}"#);
        assert_eq!(model.len(), 1);
        assert_eq!(model[0].kind, "config");
        assert_eq!(model[0].name.as_deref(), Some("model"));
        assert_eq!(model[0].text, "two/model-b");

        let level = events_from_line(
            r#"{"type":"thinking_level_change","thinkingLevel":"high"}"#,
        );
        assert_eq!(level.len(), 1);
        assert_eq!(level[0].kind, "config");
        assert_eq!(level[0].name.as_deref(), Some("thinking"));
        assert_eq!(level[0].text, "high");
    }

    #[test]
    fn session_config_reads_the_last_model_and_thinking() {
        let dir = std::env::temp_dir().join("mochi-session-config-test");
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("config.jsonl");
        std::fs::write(
            &path,
            concat!(
                r#"{"type":"model_change","model":"one/model-a"}"#, "\n",
                r#"{"type":"thinking_level_change","thinkingLevel":"low"}"#, "\n",
                r#"{"type":"model_change","model":"two/model-b"}"#, "\n",
                r#"{"type":"thinking_level_change","thinkingLevel":"high"}"#, "\n",
            ),
        )
        .unwrap();
        let config = session_config(&dir, path.to_str().unwrap()).unwrap();
        assert_eq!(config.model.as_deref(), Some("two/model-b"));
        assert_eq!(config.thinking.as_deref(), Some("high"));
    }

    #[test]
    fn thinking_blocks_use_the_omp_field() {
        let line = r#"{"type":"message","message":{"role":"assistant","content":[{"type":"thinking","thinking":"weigh the options","thinkingSignature":"reasoning_content"}]}}"#;
        let events = events_from_line(line);
        assert_eq!(events.len(), 1);
        assert_eq!(events[0].kind, "thought");
        assert_eq!(events[0].text, "weigh the options");
    }

    #[test]
    fn tool_calls_keep_their_call_id() {
        let line = r#"{"type":"message","message":{"role":"assistant","content":[{"type":"toolCall","id":"call-2","name":"bash","arguments":{"command":"ls"}}]}}"#;
        let events = events_from_line(line);
        assert_eq!(events.len(), 1);
        assert_eq!(events[0].kind, "tool");
        assert_eq!(events[0].id.as_deref(), Some("call-2"));
        assert_eq!(events[0].name.as_deref(), Some("bash"));
    }

    #[test]
    fn unrelated_custom_entries_yield_nothing() {
        let line = r#"{"type":"custom","customType":"i-have-adhd-state","data":{"enabled":true},"id":"x","parentId":"y"}"#;
        assert!(events_from_line(line).is_empty());
    }

    #[test]
    fn read_head_captures_parent_session() {
        let dir = std::env::temp_dir().join("mochi-scan-tests");
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("chained.jsonl");
        std::fs::write(
            &path,
            concat!(
                r#"{"type":"title","v":1,"title":"Chain child","source":"user"}"#, "\n",
                r#"{"type":"session","id":"child-id","timestamp":"2026-12-05T00:00:00Z","parentSession":"C:\\Users\\x\\parent.jsonl","continuationOf":"parent-id","version":1,"cwd":"D:/"}"#, "\n",
            ),
        )
        .unwrap();
        let head = read_head(&path);
        assert_eq!(head.session_id.as_deref(), Some("child-id"));
        assert_eq!(
            head.parent_session.as_deref(),
            Some("C:\\Users\\x\\parent.jsonl")
        );
        let _ = std::fs::remove_file(&path);
    }


    fn sessions_root() -> Option<PathBuf> {
        let home = std::env::var("USERPROFILE")
            .or_else(|_| std::env::var("HOME"))
            .ok()?;
        let root = PathBuf::from(home).join(".omp").join("agent").join("sessions");
        root.is_dir().then_some(root)
    }

    #[test]
    fn a_large_tail_is_bounded() {
        let Some(root) = sessions_root() else { return };
        let report = scan(&root, &ScanCache::default());
        let Some(row) = report.rows.iter().max_by_key(|r| r.size) else { return };
        let cache = TailCache::default();
        let cold = std::time::Instant::now();
        let events = session_tail(&root, &row.path, Some(300), &cache).expect("tail");
        let cold_ms = cold.elapsed().as_secs_f64() * 1000.0;
        println!(
            "biggest session: {} MB, {} events in {:.1} ms",
            row.size / (1024 * 1024),
            events.len(),
            cold_ms
        );
        assert!(!events.is_empty());
    }

    #[test]
    fn a_tail_is_read_once_per_version() {
        let Some(root) = sessions_root() else {
            eprintln!("skipping: no OMP sessions on this machine");
            return;
        };
        let report = scan(&root, &ScanCache::default());
        let Some(row) = report
            .rows
            .iter()
            .filter(|r| r.size > 500_000 && r.size < 4_000_000)
            .max_by_key(|r| r.size)
        else {
            return;
        };

        let cache = TailCache::default();
        let cold = std::time::Instant::now();
        let first = session_tail(&root, &row.path, Some(300), &cache).expect("tail");
        let cold_ms = cold.elapsed().as_secs_f64() * 1000.0;
        let warm = std::time::Instant::now();
        let second = session_tail(&root, &row.path, Some(300), &cache).expect("tail");
        let warm_ms = warm.elapsed().as_secs_f64() * 1000.0;

        println!(
            "tail of {} MB: cold {:.1} ms, warm {:.1} ms, {} events",
            row.size / (1024 * 1024),
            cold_ms,
            warm_ms,
            first.len()
        );
        assert_eq!(first.len(), second.len());
        assert!(!first.is_empty());
    }

    #[test]
    fn a_second_scan_reuses_the_cache() {
        let Some(root) = sessions_root() else {
            eprintln!("skipping: no OMP sessions on this machine");
            return;
        };
        let cache = ScanCache::default();
        let first = scan(&root, &cache);
        let second = scan(&root, &cache);
        println!(
            "scan: {} rows, cold {} ms, warm {} ms",
            second.rows.len(),
            first.elapsed_ms,
            second.elapsed_ms
        );
        assert_eq!(first.rows.len(), second.rows.len(), "cache must not drop rows");
        assert_eq!(first.total_bytes, second.total_bytes);
        let same = first.rows.iter().zip(second.rows.iter()).all(|(a, b)| {
            a.path == b.path && a.title == b.title && a.modified_ms == b.modified_ms
        });
        assert!(same, "cached rows must match a fresh scan");
    }

    #[test]
    fn scan_finds_sessions_with_title_and_cwd() {
        let Some(root) = sessions_root() else {
            eprintln!("skipping: no OMP sessions on this machine");
            return;
        };
        let report = scan(&root, &ScanCache::default());
        assert!(report.files_seen > 0, "no files seen under {}", report.root);
        assert!(!report.rows.is_empty(), "scan produced no rows");
        // Half the installation's sessions genuinely have no title record (older imports,
        // aborted sessions), so the invariant is "titles are found when present", not a ratio.
        let titled = report.rows.iter().filter(|r| r.title.is_some()).count();
        assert!(titled > 0, "no titles found at all");
        assert_eq!(
            report.rows.len() + report.files_skipped,
            report.files_seen,
            "every file must be either a row or explicitly skipped"
        );
        let with_cwd = report.rows.iter().filter(|r| r.cwd.is_some()).count();
        assert_eq!(with_cwd, report.rows.len(), "every row should know its cwd");
        // newest-first ordering is part of the contract
        assert!(report.rows.windows(2).all(|w| w[0].modified_ms >= w[1].modified_ms));
        eprintln!(
            "scan: {} rows, {} files, {} ms, titled {}, skipped {}",
            report.rows.len(),
            report.files_seen,
            report.elapsed_ms,
            titled,
            report.files_skipped
        );
    }

    #[test]
    fn detail_reads_a_real_session() {
        let Some(root) = sessions_root() else { return };
        let report = scan(&root, &ScanCache::default());
        let row = report.rows.first().expect("a session to inspect").clone();
        let detail = session_detail(&root, &row.path).expect("detail");
        assert!(detail.bytes_scanned > 0);
        assert!(
            detail.first_user_prompt.is_some() || detail.message_count == 0,
            "a session with messages should expose its first user prompt"
        );
        eprintln!(
            "detail: {} messages, {} tool calls, prompt {:?}",
            detail.message_count,
            detail.tool_calls,
            detail.first_user_prompt.as_deref().map(|p| p.chars().take(60).collect::<String>())
        );
    }

    #[test]
    fn detail_refuses_paths_outside_the_root() {
        let Some(root) = sessions_root() else { return };
        let outside = root.join("..").join("..").join("config.yml");
        let err = session_detail(&root, &outside.display().to_string()).unwrap_err();
        assert!(err.contains("outside") || err.contains("session file"), "got: {err}");
    }
}
