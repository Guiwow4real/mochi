#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod acp;
mod index;

use std::path::PathBuf;
use std::sync::Mutex;
use tauri::{AppHandle, Manager, State};

/// Where this installation keeps its data. Detection proper lands in Phase 0's discovery
/// module; until then the OMP default location is used and reported back to the renderer.
struct AppState {
    sessions_root: PathBuf,
    config_root: PathBuf,
    /// One engine process at a time: the window is single-instance, and two hosts would fight
    /// over the same session files.
    acp: Mutex<Option<acp::AcpHost>>,
    /// The session file the window is currently tailing (CLI ⇄ Mochi sync).
    follow: index::Target,
    /// Rows keyed by (mtime, size): a rescan only re-reads files that changed.
    scan_cache: index::ScanCache,
    /// Parsed tails keyed by (mtime, size): reopening a session does not re-read the file.
    tail_cache: index::TailCache,
}

fn resolve_roots() -> (PathBuf, PathBuf) {
    let home = std::env::var("USERPROFILE")
        .or_else(|_| std::env::var("HOME"))
        .unwrap_or_default();
    let agent = PathBuf::from(home).join(".omp").join("agent");
    (agent.join("sessions"), agent)
}

#[tauri::command]
fn omp_paths(state: State<AppState>) -> serde_json::Value {
    serde_json::json!({
        "sessionsRoot": state.sessions_root.display().to_string(),
        "configRoot": state.config_root.display().to_string(),
        "sessionsRootExists": state.sessions_root.is_dir(),
    })
}

#[tauri::command]
fn sessions_scan(state: State<AppState>) -> index::ScanReport {
    index::scan(&state.sessions_root, &state.scan_cache)
}

#[tauri::command]
fn session_detail(state: State<AppState>, path: String) -> Result<index::SessionDetail, String> {
    index::session_detail(&state.sessions_root, &path)
}

#[tauri::command]
fn session_tail(
    state: State<AppState>,
    path: String,
    limit: Option<usize>,
) -> Result<Vec<index::SessionEvent>, String> {
    index::session_tail(&state.sessions_root, &path, limit, &state.tail_cache)
}

#[tauri::command]
fn session_follow(state: State<AppState>, path: Option<String>) -> Result<(), String> {
    index::set_target(&state.sessions_root, &state.follow, path.as_deref())
}

#[tauri::command]
fn watch_start(app: AppHandle, state: State<AppState>) -> Result<(), String> {
    index::spawn_watcher(app, state.sessions_root.clone())
}

// ---- ACP: the chat engine -------------------------------------------------

/// Starts (or reuses) the engine. `approval` defaults to `always-ask`: inheriting this
/// installation's global `yolo` silently would remove the approval gate entirely (I §R3).
#[tauri::command]
fn acp_start(app: AppHandle, state: State<AppState>, approval: Option<String>) -> Result<serde_json::Value, String> {
    let approval = approval.unwrap_or_else(|| "always-ask".to_string());
    let mut slot = state.acp.lock().map_err(|_| "acp state poisoned")?;
    if let Some(host) = slot.as_mut() {
        // a crashed engine still sits in the slot; reaping it here is what makes
        // "start a new turn to respawn it" true instead of a broken promise
        if !host.is_alive() {
            *slot = None;
        } else {
            return Ok(serde_json::json!({ "running": true, "approval": host.approval, "sessionId": host.session_id }));
        }
    }
    let host = acp::AcpHost::spawn(app, &approval)?;
    let info = host.initialize()?;
    let result = serde_json::json!({ "running": true, "approval": approval, "agentInfo": info });
    *slot = Some(host);
    Ok(result)
}

#[tauri::command]
fn acp_new(state: State<AppState>, cwd: String) -> Result<serde_json::Value, String> {
    let mut slot = state.acp.lock().map_err(|_| "acp state poisoned")?;
    let host = slot.as_mut().ok_or("engine not started")?;
    host.new_session(&cwd)
}

#[tauri::command]
fn acp_load(state: State<AppState>, session_id: String, cwd: String) -> Result<serde_json::Value, String> {
    let mut slot = state.acp.lock().map_err(|_| "acp state poisoned")?;
    let host = slot.as_mut().ok_or("engine not started")?;
    host.load_session(&session_id, &cwd)
}

/// The session the engine is actually writing to. OMP may fork on load, so this can differ
/// from what the window asked for; the UI follows it rather than pointing at a dead file.
#[tauri::command]
fn acp_session_id(state: State<AppState>) -> Result<Option<String>, String> {
    let slot = state.acp.lock().map_err(|_| "acp state poisoned")?;
    Ok(slot.as_ref().and_then(|host| host.session_id.clone()))
}

#[tauri::command]
fn acp_prompt(state: State<AppState>, text: String) -> Result<u64, String> {
    let slot = state.acp.lock().map_err(|_| "acp state poisoned")?;
    slot.as_ref().ok_or("engine not started")?.prompt(&text)
}

#[tauri::command]
fn acp_cancel(state: State<AppState>) -> Result<(), String> {
    let slot = state.acp.lock().map_err(|_| "acp state poisoned")?;
    slot.as_ref().ok_or("engine not started")?.cancel()
}

#[tauri::command]
fn acp_set_config(state: State<AppState>, config_id: String, value: String) -> Result<serde_json::Value, String> {
    let slot = state.acp.lock().map_err(|_| "acp state poisoned")?;
    slot.as_ref().ok_or("engine not started")?.set_config(&config_id, &value)
}

#[tauri::command]
fn acp_permission_reply(state: State<AppState>, request_id: serde_json::Value, option_id: String) -> Result<(), String> {
    let slot = state.acp.lock().map_err(|_| "acp state poisoned")?;
    slot.as_ref().ok_or("engine not started")?.reply_permission(request_id, &option_id)
}

#[tauri::command]
fn acp_stop(state: State<AppState>) -> Result<(), String> {
    let mut slot = state.acp.lock().map_err(|_| "acp state poisoned")?;
    if let Some(mut host) = slot.take() {
        host.kill();
    }
    Ok(())
}

fn main() {
    let (sessions_root, config_root) = resolve_roots();

    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(AppState {
            sessions_root,
            config_root,
            acp: Mutex::new(None),
            follow: index::new_target(),
            scan_cache: index::ScanCache::default(),
            tail_cache: index::TailCache::default(),
        })
        .invoke_handler(tauri::generate_handler![
            omp_paths,
            sessions_scan,
            session_detail,
            session_tail,
            session_follow,
            watch_start,
            acp_start,
            acp_new,
            acp_load,
            acp_session_id,
            acp_prompt,
            acp_cancel,
            acp_set_config,
            acp_permission_reply,
            acp_stop
        ])
        .setup(|app| {
            index::spawn_follower(app.handle().clone(), app.state::<AppState>().follow.clone());
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("mochi failed to start");
}
