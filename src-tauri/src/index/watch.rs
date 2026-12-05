use notify::{Config, Event, RecommendedWatcher, RecursiveMode, Watcher};
use serde::Serialize;
use std::collections::BTreeSet;
use std::path::PathBuf;
use std::sync::mpsc::{channel, RecvTimeoutError};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter};

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct ChangedPayload {
    paths: Vec<String>,
    count: usize,
}

/// Debounce window: OMP writes a session file in bursts (one line per record), and Windows
/// fires several events per burst. 250 ms collapses a burst into one re-scan.
const DEBOUNCE: Duration = Duration::from_millis(250);
/// A burst must flush at latest after this long even if events keep trickling in, so a
/// session that writes steadily cannot starve its own live updates.
const MAX_WAIT: Duration = Duration::from_millis(700);

/// Watches the sessions tree and emits `index://changed` once per burst.
/// The watcher is moved into the thread so it outlives this call.
/// One watcher per process: a renderer reload re-invokes `watch_start`, and a second
/// thread over the same tree would double every event.
static WATCHING: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

pub fn spawn_watcher(app: AppHandle, root: PathBuf) -> Result<(), String> {
    use std::sync::atomic::Ordering;
    if !root.is_dir() {
        return Err(format!("sessions root missing: {}", root.display()));
    }
    if WATCHING.swap(true, Ordering::SeqCst) {
        return Ok(());
    }
    let result = spawn_watcher_inner(app, root);
    if result.is_err() {
        // a failed start must not block a later retry
        WATCHING.store(false, Ordering::SeqCst);
    }
    result
}

fn spawn_watcher_inner(app: AppHandle, root: PathBuf) -> Result<(), String> {
    let (tx, rx) = channel();
    let mut watcher = RecommendedWatcher::new(
        move |result| {
            let _ = tx.send(result);
        },
        Config::default(),
    )
    .map_err(|e| format!("watcher: {e}"))?;

    watcher
        .watch(&root, RecursiveMode::Recursive)
        .map_err(|e| format!("watch {}: {e}", root.display()))?;

    std::thread::spawn(move || {
        let _watcher = watcher; // kept alive for the thread's lifetime
        let mut pending: BTreeSet<String> = BTreeSet::new();
        let mut oldest: Option<Instant> = None;

        loop {
            match rx.recv_timeout(DEBOUNCE) {
                Ok(Ok(Event { paths, .. })) => {
                    for path in paths {
                        if path.extension().and_then(|e| e.to_str()) == Some("jsonl") {
                            if oldest.is_none() {
                                oldest = Some(Instant::now());
                            }
                            pending.insert(path.display().to_string());
                        }
                    }
                    // steady writers must not hold their updates hostage: flush on age
                    if let Some(start) = oldest {
                        if start.elapsed() >= MAX_WAIT && !pending.is_empty() {
                            let paths: Vec<String> = std::mem::take(&mut pending).into_iter().collect();
                            oldest = None;
                            let _ = app.emit(
                                "index://changed",
                                ChangedPayload { count: paths.len(), paths },
                            );
                        }
                    }
                }
                Ok(Err(_)) => {}
                Err(RecvTimeoutError::Timeout) => {
                    oldest = None;
                    if pending.is_empty() {
                        continue;
                    }
                    let paths: Vec<String> = std::mem::take(&mut pending).into_iter().collect();
                    let payload = ChangedPayload {
                        count: paths.len(),
                        paths,
                    };
                    let _ = app.emit("index://changed", payload);
                }
                Err(RecvTimeoutError::Disconnected) => break,
            }
        }
    });

    Ok(())
}
