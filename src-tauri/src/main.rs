#![cfg_attr(windows, windows_subsystem = "windows")]

mod acp;
mod index;
mod we;

use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::Mutex;
use std::time::Instant;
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
async fn we_wallpaper() -> we::WeWallpaper {
    we::current()
}

#[tauri::command]
fn omp_paths(state: State<'_, AppState>) -> serde_json::Value {
    serde_json::json!({
        "sessionsRoot": state.sessions_root.display().to_string(),
        "configRoot": state.config_root.display().to_string(),
        "sessionsRootExists": state.sessions_root.is_dir(),
    })
}

#[tauri::command]
fn window_drag(app: AppHandle) -> Result<(), String> {
    let window = app
        .get_webview_window("main")
        .ok_or_else(|| "main window is missing".to_string())?;
    window.start_dragging().map_err(|error| error.to_string())
}

#[tauri::command]
async fn sessions_scan(state: State<'_, AppState>) -> Result<index::ScanReport, String> {
    // async on purpose: a 971 MB walk on the IPC thread freezes the window while it runs
    Ok(index::scan(&state.sessions_root, &state.scan_cache))
}

/* ── environment dashboard: read-only discovery ────────────────────────────
   The start page sells "uses the environment you already have", so it needs
   real evidence, not a decorative summary. Nothing here writes, installs or
   starts anything; each probe is a file read or `<tool> --version`. */

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct EnvItem {
    name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    detail: Option<String>,
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct GitInfo {
    repo: bool,
    branch: String,
    dirty: usize,
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct ToolInfo {
    name: String,
    available: bool,
    version: String,
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct AgentInfo {
    name: String,
    logged_in: bool,
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct EnvReport {
    cwd: String,
    elapsed_ms: u128,
    git: GitInfo,
    rules: Vec<EnvItem>,
    skills: Vec<EnvItem>,
    mcp: Vec<EnvItem>,
    tools: Vec<ToolInfo>,
    agents: Vec<AgentInfo>,
}

fn hidden_command(program: &str) -> Command {
    let mut command = Command::new(program);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x08000000); // CREATE_NO_WINDOW
    }
    command
}

fn command_output(name: &str, args: &[&str]) -> Option<String> {
    let run = |program: &str, argv: &[&str]| -> Option<String> {
        let output = hidden_command(program).args(argv).output().ok()?;
        if !output.status.success() {
            return None;
        }
        let text = String::from_utf8_lossy(&output.stdout).trim().to_string();
        Some(if text.is_empty() {
            String::from_utf8_lossy(&output.stderr).trim().to_string()
        } else {
            text
        })
    };
    if let Some(value) = run(name, args) {
        return Some(value);
    }
    // npm/pnpm are .cmd shims on Windows; CreateProcess only finds .exe, so retry via cmd.
    #[cfg(windows)]
    {
        let line = std::iter::once(name).chain(args.iter().copied()).collect::<Vec<_>>().join(" ");
        if let Some(value) = run("cmd", &["/C", &line]) {
            return Some(value);
        }
    }
    None
}

fn home_dir() -> PathBuf {
    let home = std::env::var("USERPROFILE")
        .or_else(|_| std::env::var("HOME"))
        .unwrap_or_default();
    PathBuf::from(home)
}

fn dir_names(path: &Path) -> Vec<String> {
    let mut names = Vec::new();
    if let Ok(entries) = fs::read_dir(path) {
        for entry in entries.flatten() {
            let entry_path = entry.path();
            if !entry_path.is_dir() {
                continue;
            }
            let name = entry.file_name().to_string_lossy().to_string();
            if name.starts_with('.') {
                continue;
            }
            names.push(name);
        }
    }
    names.sort();
    names
}

fn git_info(cwd: &str) -> GitInfo {
    if cwd.is_empty() {
        return GitInfo { repo: false, branch: String::new(), dirty: 0 };
    }
    let branch = command_output("git", &["-C", cwd, "rev-parse", "--abbrev-ref", "HEAD"])
        .unwrap_or_default();
    if branch.is_empty() {
        return GitInfo { repo: false, branch: String::new(), dirty: 0 };
    }
    let status = command_output("git", &["-C", cwd, "status", "--porcelain"]).unwrap_or_default();
    let dirty = status.lines().filter(|line| !line.trim().is_empty()).count();
    GitInfo { repo: true, branch, dirty }
}

fn collect_rules(cwd: &str, config_root: &Path) -> Vec<EnvItem> {
    let cwd_path = Path::new(cwd);
    let candidates: [(&str, PathBuf); 7] = [
        ("AGENTS.md", cwd_path.join("AGENTS.md")),
        ("RULES.md", cwd_path.join("RULES.md")),
        ("CLAUDE.md", cwd_path.join("CLAUDE.md")),
        (".cursorrules", cwd_path.join(".cursorrules")),
        ("copilot-instructions.md", cwd_path.join(".github/copilot-instructions.md")),
        ("AGENTS.md", config_root.join("AGENTS.md")),
        ("APPEND_SYSTEM.md", config_root.join("APPEND_SYSTEM.md")),
    ];
    let mut seen = std::collections::HashSet::new();
    let mut found = Vec::new();
    for (name, path) in candidates {
        if path.is_file() && seen.insert(path.clone()) {
            found.push(EnvItem {
                name: name.to_string(),
                detail: Some(path.display().to_string()),
            });
        }
    }
    found
}

fn collect_mcp(config_root: &Path) -> Vec<EnvItem> {
    let path = config_root.join("mcp.json");
    let Ok(text) = fs::read_to_string(path) else { return Vec::new() };
    let Ok(value) = serde_json::from_str::<serde_json::Value>(&text) else { return Vec::new() };
    let Some(servers) = value.get("mcpServers").and_then(|entry| entry.as_object()) else {
        return Vec::new();
    };
    let mut names: Vec<String> = servers.keys().cloned().collect();
    names.sort();
    names
        .into_iter()
        .map(|name| {
            let detail = servers
                .get(&name)
                .and_then(|entry| entry.get("type"))
                .and_then(|entry| entry.as_str())
                .map(|kind| kind.to_string());
            EnvItem { name, detail }
        })
        .collect()
}

fn collect_tools() -> Vec<ToolInfo> {
    ["git", "node", "npm", "pnpm", "bun", "python", "cargo", "rg", "docker"]
        .into_iter()
        .map(|name| {
            let version = command_output(name, &["--version"])
                .and_then(|text| text.lines().next().map(|line| line.trim().to_string()))
                .unwrap_or_default();
            ToolInfo { name: name.to_string(), available: !version.is_empty(), version }
        })
        .collect()
}

fn collect_agents(config_root: &Path) -> Vec<AgentInfo> {
    let home = home_dir();
    let candidates: [(&str, Vec<PathBuf>); 6] = [
        ("omp", vec![config_root.to_path_buf()]),
        (
            "claude",
            vec![home.join(".claude.json"), home.join(".claude").join(".credentials.json")],
        ),
        ("codex", vec![home.join(".codex").join("auth.json")]),
        ("gemini", vec![home.join(".gemini").join("oauth_creds.json")]),
        (
            "opencode",
            vec![
                home.join(".config").join("opencode").join("auth.json"),
                home.join(".local").join("share").join("opencode").join("auth.json"),
            ],
        ),
        ("cursor", vec![home.join(".cursor").join("cli-config.json")]),
    ];
    candidates
        .into_iter()
        .map(|(name, markers)| AgentInfo {
            name: name.to_string(),
            logged_in: markers.iter().any(|marker| marker.exists()),
        })
        .collect()
}

#[tauri::command]
async fn env_scan(state: State<'_, AppState>, cwd: String) -> Result<EnvReport, String> {
    Ok(env_probe(state, cwd))
}

fn env_probe(state: State<AppState>, cwd: String) -> EnvReport {
    let started = Instant::now();
    let config_root = state.config_root.clone();
    let rules = collect_rules(&cwd, &config_root);
    let skill_names = dir_names(&config_root.join("skills"));
    let managed = dir_names(&config_root.join("managed-skills"));
    let mut seen_skills = std::collections::HashSet::new();
    let mut skills: Vec<EnvItem> = Vec::new();
    for name in skill_names {
        if seen_skills.insert(name.clone()) {
            skills.push(EnvItem { name, detail: None });
        }
    }
    for name in managed {
        if seen_skills.insert(name.clone()) {
            skills.push(EnvItem { name, detail: Some("managed".to_string()) });
        }
    }
    let mcp = collect_mcp(&config_root);
    let tools = collect_tools();
    let agents = collect_agents(&config_root);
    let git = git_info(&cwd);
    EnvReport {
        cwd,
        elapsed_ms: started.elapsed().as_millis(),
        git,
        rules,
        skills,
        mcp,
        tools,
        agents,
    }
}

/* ── extensions page: read and toggle skills, MCP servers, rule files ─────── */

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct ExtSkill {
    name: String,
    source: String,
    path: String,
    enabled: bool,
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct ExtMcp {
    name: String,
    kind: String,
    enabled: bool,
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct ExtRule {
    name: String,
    path: String,
    scope: String,
    enabled: bool,
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct ExtensionsReport {
    skills: Vec<ExtSkill>,
    mcp: Vec<ExtMcp>,
    rules: Vec<ExtRule>,
}

fn ext_skills(config_root: &Path) -> Vec<ExtSkill> {
    let roots = [
        ("skills", "skills", true),
        ("managed-skills", "managed-skills", true),
        ("skills-disabled", "skills", false),
        ("managed-skills-disabled", "managed-skills", false),
    ];
    let mut out = Vec::new();
    for (folder, source, enabled) in roots {
        let root = config_root.join(folder);
        for name in dir_names(&root) {
            out.push(ExtSkill {
                path: root.join(&name).display().to_string(),
                name,
                source: source.to_string(),
                enabled,
            });
        }
    }
    out.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));
    out
}

fn ext_mcp(config_root: &Path) -> Vec<ExtMcp> {
    let path = config_root.join("mcp.json");
    let Ok(text) = fs::read_to_string(path) else { return Vec::new() };
    let Ok(value) = serde_json::from_str::<serde_json::Value>(&text) else { return Vec::new() };
    let servers = value.get("mcpServers").and_then(|entry| entry.as_object());
    let disabled: std::collections::HashSet<&str> = value
        .get("disabledServers")
        .and_then(|entry| entry.as_array())
        .map(|list| list.iter().filter_map(|entry| entry.as_str()).collect())
        .unwrap_or_default();
    let Some(servers) = servers else { return Vec::new() };
    let mut out: Vec<ExtMcp> = servers
        .iter()
        .map(|(name, entry)| ExtMcp {
            name: name.clone(),
            kind: entry
                .get("type")
                .and_then(|kind| kind.as_str())
                .unwrap_or("stdio")
                .to_string(),
            enabled: !disabled.contains(name.as_str()),
        })
        .collect();
    out.sort_by(|a, b| a.name.cmp(&b.name));
    out
}

fn ext_rules(cwd: &str, config_root: &Path) -> Vec<ExtRule> {
    let candidates = [
        "AGENTS.md",
        "RULES.md",
        "CLAUDE.md",
        ".cursorrules",
        ".github/copilot-instructions.md",
        "APPEND_SYSTEM.md",
    ];
    let mut out = Vec::new();
    let mut seen = std::collections::HashSet::new();
    for (base, scope) in [(Path::new(cwd), "project"), (config_root, "agent")] {
        for relative in candidates {
            let path = base.join(relative);
            for (candidate, enabled) in [
                (path.clone(), true),
                (PathBuf::from(format!("{}.disabled", path.display())), false),
            ] {
                if !candidate.is_file() || !seen.insert(candidate.clone()) {
                    continue;
                }
                out.push(ExtRule {
                    name: candidate
                        .file_name()
                        .map(|name| name.to_string_lossy().replace(".disabled", ""))
                        .unwrap_or_else(|| relative.to_string()),
                    path: candidate.display().to_string(),
                    scope: scope.to_string(),
                    enabled,
                });
            }
        }
    }
    out
}

#[tauri::command]
async fn extensions_scan(state: State<'_, AppState>, cwd: String) -> Result<ExtensionsReport, String> {
    Ok(extensions_probe(state, cwd))
}

fn extensions_probe(state: State<AppState>, cwd: String) -> ExtensionsReport {
    ExtensionsReport {
        skills: ext_skills(&state.config_root),
        mcp: ext_mcp(&state.config_root),
        rules: ext_rules(&cwd, &state.config_root),
    }
}

fn toggle_mcp(config_root: &Path, name: &str, enabled: bool) -> Result<(), String> {
    let path = config_root.join("mcp.json");
    let text = fs::read_to_string(&path).unwrap_or_else(|_| "{\"mcpServers\":{}}".to_string());
    let mut value: serde_json::Value = serde_json::from_str(&text).map_err(|error| error.to_string())?;
    let root = value
        .as_object_mut()
        .ok_or_else(|| "mcp.json root is not an object".to_string())?;
    let disabled = root
        .entry("disabledServers".to_string())
        .or_insert_with(|| serde_json::Value::Array(Vec::new()));
    let list = disabled
        .as_array_mut()
        .ok_or_else(|| "disabledServers is not an array".to_string())?;
    list.retain(|entry| entry.as_str() != Some(name));
    if !enabled {
        list.push(serde_json::Value::String(name.to_string()));
    }
    let output = serde_json::to_string_pretty(&value).map_err(|error| error.to_string())?;
    fs::write(&path, format!("{output}\n")).map_err(|error| error.to_string())
}

fn toggle_skill(config_root: &Path, source: &str, name: &str, enabled: bool) -> Result<(), String> {
    if source != "skills" && source != "managed-skills" {
        return Err("unknown skill source".to_string());
    }
    let (from_root, to_root) = if enabled {
        (format!("{source}-disabled"), source.to_string())
    } else {
        (source.to_string(), format!("{source}-disabled"))
    };
    let from = config_root.join(from_root).join(name);
    let to = config_root.join(to_root).join(name);
    if !from.is_dir() {
        return Err(format!("skill not found: {}", from.display()));
    }
    if to.exists() {
        return Err(format!("target already exists: {}", to.display()));
    }
    if let Some(parent) = to.parent() {
        fs::create_dir_all(parent).map_err(|error| error.to_string())?;
    }
    fs::rename(&from, &to).map_err(|error| error.to_string())
}

fn toggle_rule(path: &str, enabled: bool) -> Result<(), String> {
    let source = PathBuf::from(path);
    if !source.is_file() {
        return Err("rule file not found".to_string());
    }
    if enabled {
        if !path.ends_with(".disabled") {
            return Err("rule is already enabled".to_string());
        }
        let target = PathBuf::from(path.trim_end_matches(".disabled"));
        if target.exists() {
            return Err(format!("target already exists: {}", target.display()));
        }
        fs::rename(&source, &target).map_err(|error| error.to_string())
    } else {
        if path.ends_with(".disabled") {
            return Ok(());
        }
        let target = PathBuf::from(format!("{path}.disabled"));
        if target.exists() {
            return Err(format!("target already exists: {}", target.display()));
        }
        fs::rename(&source, &target).map_err(|error| error.to_string())
    }
}

#[tauri::command]
async fn extension_toggle(
    state: State<'_, AppState>,
    kind: String,
    name: Option<String>,
    path: Option<String>,
    source: Option<String>,
    enabled: bool,
) -> Result<(), String> {
    match kind.as_str() {
        "mcp" => toggle_mcp(
            &state.config_root,
            name.ok_or_else(|| "name is required for an MCP server".to_string())?.as_str(),
            enabled,
        ),
        "skill" => toggle_skill(
            &state.config_root,
            source.ok_or_else(|| "source is required for a skill".to_string())?.as_str(),
            name.ok_or_else(|| "name is required for a skill".to_string())?.as_str(),
            enabled,
        ),
        "rule" => toggle_rule(
            path.ok_or_else(|| "path is required for a rule".to_string())?.as_str(),
            enabled,
        ),
        _ => Err(format!("unknown extension kind: {kind}")),
    }
}


#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct ExtensionDraft {
    kind: String,
    name: String,
    content: String,
    path: Option<String>,
    source: Option<String>,
    scope: Option<String>,
    create: bool,
}

fn read_mcp(value: &serde_json::Value, name: &str) -> Result<String, String> {
    let config = value
        .get("mcpServers")
        .and_then(|servers| servers.get(name))
        .ok_or_else(|| format!("MCP server not found: {name}"))?;
    serde_json::to_string_pretty(config).map_err(|error| error.to_string())
}

fn write_mcp(config_root: &Path, value: &serde_json::Value) -> Result<(), String> {
    let path = config_root.join("mcp.json");
    let output = serde_json::to_string_pretty(value).map_err(|error| error.to_string())?;
    fs::write(path, format!("{output}\n")).map_err(|error| error.to_string())
}

#[tauri::command]
async fn extension_read(
    state: State<'_, AppState>,
    kind: String,
    path: Option<String>,
    name: Option<String>,
) -> Result<String, String> {
    match kind.as_str() {
        "skill" => {
            let path = PathBuf::from(path.ok_or_else(|| "path is required".to_string())?);
            fs::read_to_string(path.join("SKILL.md")).map_err(|error| error.to_string())
        }
        "rule" => {
            let path = PathBuf::from(path.ok_or_else(|| "path is required".to_string())?);
            fs::read_to_string(path).map_err(|error| error.to_string())
        }
        "mcp" => {
            let name = name.ok_or_else(|| "name is required".to_string())?;
            let text = fs::read_to_string(state.config_root.join("mcp.json"))
                .map_err(|error| error.to_string())?;
            let value: serde_json::Value =
                serde_json::from_str(&text).map_err(|error| error.to_string())?;
            read_mcp(&value, &name)
        }
        _ => Err(format!("unknown extension kind: {kind}")),
    }
}

#[tauri::command]
async fn extension_save(
    state: State<'_, AppState>,
    cwd: String,
    draft: ExtensionDraft,
) -> Result<(), String> {
    let name = draft.name.trim();
    if name.is_empty() || name.contains("..") || name.starts_with('/') || name.starts_with('\\') {
        return Err("invalid name".to_string());
    }
    match draft.kind.as_str() {
        "skill" => {
            if name.contains('/') || name.contains('\\') {
                return Err("skill name cannot contain a path separator".to_string());
            }
            let root = if draft.path.is_some() {
                PathBuf::from(draft.path.clone().unwrap())
            } else {
                let source = draft.source.as_deref().unwrap_or("skills");
                if source != "skills" && source != "managed-skills" {
                    return Err("unknown skill source".to_string());
                }
                state.config_root.join(source).join(name)
            };
            fs::create_dir_all(&root).map_err(|error| error.to_string())?;
            fs::write(root.join("SKILL.md"), draft.content).map_err(|error| error.to_string())
        }
        "rule" => {
            let path = if draft.path.is_some() {
                PathBuf::from(draft.path.clone().unwrap())
            } else {
                let scope = draft.scope.as_deref().unwrap_or("project");
                let root = if scope == "agent" {
                    state.config_root.clone()
                } else {
                    PathBuf::from(&cwd)
                };
                root.join(name)
            };
            if let Some(parent) = path.parent() {
                fs::create_dir_all(parent).map_err(|error| error.to_string())?;
            }
            fs::write(path, draft.content).map_err(|error| error.to_string())
        }
        "mcp" => {
            let path = state.config_root.join("mcp.json");
            let text = fs::read_to_string(&path).unwrap_or_else(|_| "{\"mcpServers\":{}}".to_string());
            let mut value: serde_json::Value =
                serde_json::from_str(&text).map_err(|error| error.to_string())?;
            let root = value
                .as_object_mut()
                .ok_or_else(|| "mcp.json root is not an object".to_string())?;
            let servers = root
                .entry("mcpServers".to_string())
                .or_insert_with(|| serde_json::Value::Object(serde_json::Map::new()));
            let servers = servers
                .as_object_mut()
                .ok_or_else(|| "mcpServers is not an object".to_string())?;
            if draft.create && servers.contains_key(name) {
                return Err(format!("MCP server already exists: {name}"));
            }
            let config: serde_json::Value =
                serde_json::from_str(&draft.content).map_err(|error| error.to_string())?;
            if !config.is_object() {
                return Err("MCP server config must be a JSON object".to_string());
            }
            servers.insert(name.to_string(), config);
            if draft.create {
                if let Some(disabled) = root.get_mut("disabledServers").and_then(|entry| entry.as_array_mut()) {
                    disabled.retain(|entry| entry.as_str() != Some(name));
                }
            }
            write_mcp(&state.config_root, &value)
        }
        _ => Err(format!("unknown extension kind: {}", draft.kind)),
    }
}

#[tauri::command]
async fn extension_delete(
    state: State<'_, AppState>,
    kind: String,
    path: Option<String>,
    name: Option<String>,
) -> Result<(), String> {
    match kind.as_str() {
        "skill" => {
            let path = PathBuf::from(path.ok_or_else(|| "path is required".to_string())?);
            if !path.is_dir() {
                return Err("skill folder not found".to_string());
            }
            fs::remove_dir_all(path).map_err(|error| error.to_string())
        }
        "rule" => {
            let path = PathBuf::from(path.ok_or_else(|| "path is required".to_string())?);
            if !path.is_file() {
                return Err("rule file not found".to_string());
            }
            fs::remove_file(path).map_err(|error| error.to_string())
        }
        "mcp" => {
            let name = name.ok_or_else(|| "name is required".to_string())?;
            let path = state.config_root.join("mcp.json");
            let text = fs::read_to_string(&path).unwrap_or_else(|_| "{\"mcpServers\":{}}".to_string());
            let mut value: serde_json::Value =
                serde_json::from_str(&text).map_err(|error| error.to_string())?;
            if let Some(servers) = value.get_mut("mcpServers").and_then(|entry| entry.as_object_mut()) {
                servers.remove(&name);
            }
            if let Some(disabled) = value.get_mut("disabledServers").and_then(|entry| entry.as_array_mut()) {
                disabled.retain(|entry| entry.as_str() != Some(&name));
            }
            write_mcp(&state.config_root, &value)
        }
        _ => Err(format!("unknown extension kind: {kind}")),
    }
}


#[tauri::command]
async fn session_detail(state: State<'_, AppState>, path: String) -> Result<index::SessionDetail, String> {
    index::session_detail(&state.sessions_root, &path)
}

#[tauri::command]
async fn session_config(state: State<'_, AppState>, path: String) -> Result<index::SessionConfig, String> {
    index::session_config(&state.sessions_root, &path)
}

#[tauri::command]
async fn session_metrics(state: State<'_, AppState>, path: String) -> Result<index::SessionMetrics, String> {
    index::session_metrics(&state.sessions_root, &path)
}

/// Deleting a session removes its transcript and the folder omp keeps beside it (blobs, per-turn
/// logs, pasted images). Both go to the Recycle Bin, so a wrong click is recoverable.
///
/// The path arrives from the renderer, so it is resolved and checked against the sessions root
/// first: a command that deletes files should never trust a path just because it was sent.
#[tauri::command]
async fn session_delete(state: State<'_, AppState>, path: String) -> Result<(), String> {
    let targets = delete_targets(&state.sessions_root, &path)?;
    recycle(&targets)
}

/// What a "delete this session" click actually removes: the transcript, plus the folder omp keeps
/// beside it. Resolved and range-checked here so the rule is testable without a window.
fn delete_targets(root: &Path, path: &str) -> Result<Vec<PathBuf>, String> {
    let transcript = Path::new(path)
        .canonicalize()
        .map_err(|error| format!("cannot resolve that session: {error}"))?;
    let root = root
        .canonicalize()
        .map_err(|error| format!("cannot resolve the sessions folder: {error}"))?;
    if !transcript.starts_with(&root) {
        return Err("refusing to delete something outside the sessions folder".into());
    }
    if transcript.extension().and_then(|ext| ext.to_str()) != Some("jsonl") {
        return Err("only session transcripts (.jsonl) can be deleted".into());
    }

    let mut targets = vec![transcript.clone()];
    // Leaving the sidecar behind would orphan megabytes of blobs and logs per deleted session.
    if let Some(stem) = transcript.file_stem() {
        let sidecar = transcript.with_file_name(stem);
        if sidecar.is_dir() {
            targets.push(sidecar);
        }
    }
    Ok(targets)
}

/// The Recycle Bin, not an unlink: the user can always put the session back.
#[cfg(windows)]
fn recycle(targets: &[PathBuf]) -> Result<(), String> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::UI::Shell::{
        SHFileOperationW, SHFILEOPSTRUCTW, FO_DELETE, FOF_ALLOWUNDO, FOF_NOCONFIRMATION, FOF_NOERRORUI,
        FOF_SILENT,
    };

    // One call handles the transcript and its folder: a double-null-terminated path list.
    let mut from: Vec<u16> = Vec::new();
    for target in targets {
        from.extend(shell_path(target).as_os_str().encode_wide());
        from.push(0);
    }
    from.push(0);

    let mut op: SHFILEOPSTRUCTW = unsafe { std::mem::zeroed() };
    op.wFunc = FO_DELETE;
    op.pFrom = from.as_ptr();
    op.fFlags = (FOF_ALLOWUNDO | FOF_NOCONFIRMATION | FOF_SILENT | FOF_NOERRORUI) as u16;
    let code = unsafe { SHFileOperationW(&mut op) };
    if code != 0 {
        return Err(format!(
            "the shell could not move it to the Recycle Bin (code {code})"
        ));
    }
    if op.fAnyOperationsAborted != 0 {
        return Err("the shell cancelled the delete".into());
    }
    Ok(())
}

/// `canonicalize` hands back `\\?\C:\…`, which the shell's file operations reject outright
/// (DE_INVALIDFILES). The plain form is the same file, spelled the way Explorer expects.
#[cfg(windows)]
fn shell_path(path: &Path) -> PathBuf {
    let text = path.display().to_string();
    if let Some(rest) = text.strip_prefix(r"\\?\UNC\") {
        return PathBuf::from(format!(r"\\{rest}"));
    }
    if let Some(rest) = text.strip_prefix(r"\\?\") {
        return PathBuf::from(rest);
    }
    path.to_path_buf()
}

#[cfg(not(windows))]
fn recycle(targets: &[PathBuf]) -> Result<(), String> {
    for target in targets {
        if target.is_dir() {
            fs::remove_dir_all(target).map_err(|error| error.to_string())?;
        } else {
            fs::remove_file(target).map_err(|error| error.to_string())?;
        }
    }
    Ok(())
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct GitFileStatus {
    path: String,
    status: String,
    staged: bool,
    added: u32,
    deleted: u32,
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct GitWorkspace {
    repo: bool,
    branch: String,
    root: String,
    files: Vec<GitFileStatus>,
}

fn parse_numstat(raw: Option<String>, map: &mut std::collections::HashMap<String, (u32, u32)>) {
    let Some(text) = raw else { return };
    for line in text.lines() {
        let mut parts = line.splitn(3, '\t');
        let add = parts.next().and_then(|v| v.parse::<u32>().ok()).unwrap_or(0);
        let del = parts.next().and_then(|v| v.parse::<u32>().ok()).unwrap_or(0);
        let Some(file) = parts.next().map(|v| v.trim().to_string()) else { continue };
        if file.is_empty() {
            continue;
        }
        let entry = map.entry(file).or_insert((0, 0));
        entry.0 = entry.0.saturating_add(add);
        entry.1 = entry.1.saturating_add(del);
    }
}

#[tauri::command]
async fn git_workspace(cwd: String) -> GitWorkspace {
    if cwd.is_empty() || !Path::new(&cwd).is_dir() {
        return GitWorkspace { repo: false, branch: String::new(), root: String::new(), files: Vec::new() };
    }
    let root = match command_output("git", &["-C", &cwd, "rev-parse", "--show-toplevel"]) {
        Some(value) if !value.is_empty() => value,
        _ => return GitWorkspace { repo: false, branch: String::new(), root: String::new(), files: Vec::new() },
    };
    let branch = command_output("git", &["-C", &root, "rev-parse", "--abbrev-ref", "HEAD"])
        .unwrap_or_else(|| "HEAD".to_string());
    let mut stats = std::collections::HashMap::<String, (u32, u32)>::new();
    parse_numstat(command_output("git", &["-C", &root, "-c", "core.quotepath=false", "diff", "--numstat"]), &mut stats);
    parse_numstat(command_output("git", &["-C", &root, "-c", "core.quotepath=false", "diff", "--cached", "--numstat"]), &mut stats);

    let status_out = command_output(
        "git",
        &["-C", &root, "-c", "core.quotepath=false", "status", "--porcelain=v1"],
    )
    .unwrap_or_default();

    let mut files = Vec::new();
    for line in status_out.lines().take(200) {
        if line.len() < 4 {
            continue;
        }
        let x = line.as_bytes()[0] as char;
        let y = line.as_bytes()[1] as char;
        let raw_path = line[3..].trim();
        let path = raw_path
            .rsplit(" -> ")
            .next()
            .unwrap_or(raw_path)
            .trim_matches('"')
            .to_string();
        if path.is_empty() {
            continue;
        }
        let status = if x == '?' && y == '?' {
            "?".to_string()
        } else if x == 'A' || y == 'A' {
            "A".to_string()
        } else if x == 'D' || y == 'D' {
            "D".to_string()
        } else if x == 'R' {
            "R".to_string()
        } else {
            "M".to_string()
        };
        let staged = x != ' ' && x != '?';
        let (added, deleted) = stats.get(&path).copied().unwrap_or((0, 0));
        files.push(GitFileStatus { path, status, staged, added, deleted });
    }
    GitWorkspace { repo: true, branch, root, files }
}

fn clamp_diff_text(mut diff: String) -> String {
    const MAX_BYTES: usize = 80 * 1024;
    if diff.len() > MAX_BYTES {
        let mut end = MAX_BYTES;
        while !diff.is_char_boundary(end) {
            end -= 1;
        }
        diff.truncate(end);
        diff.push_str("\n… diff truncated");
    }
    diff
}

#[tauri::command]
async fn git_file_diff(cwd: String, file: String) -> Result<String, String> {
    if cwd.is_empty() || file.is_empty() || file.contains("..") {
        return Err("invalid file path".to_string());
    }
    let root = command_output("git", &["-C", &cwd, "rev-parse", "--show-toplevel"])
        .unwrap_or_else(|| cwd.clone());
    if let Some(diff) = command_output(
        "git",
        &["-C", &root, "-c", "core.quotepath=false", "diff", "HEAD", "--", &file],
    ) {
        if !diff.trim().is_empty() {
            return Ok(clamp_diff_text(diff));
        }
    }
    let staged = command_output(
        "git",
        &["-C", &root, "-c", "core.quotepath=false", "diff", "--cached", "--", &file],
    )
    .unwrap_or_default();
    let unstaged = command_output(
        "git",
        &["-C", &root, "-c", "core.quotepath=false", "diff", "--", &file],
    )
    .unwrap_or_default();
    let combined = [staged, unstaged]
        .into_iter()
        .filter(|part| !part.trim().is_empty())
        .collect::<Vec<_>>()
        .join("\n");
    if !combined.is_empty() {
        return Ok(clamp_diff_text(combined));
    }

    // Untracked file: show its lines as an added diff so the inspector stays uniform.
    let root_canon = Path::new(&root).canonicalize().map_err(|e| e.to_string())?;
    let target = root_canon.join(&file).canonicalize().map_err(|e| e.to_string())?;
    if !target.starts_with(&root_canon) || !target.is_file() {
        return Err("file is outside repository".to_string());
    }
    let bytes = fs::read(&target).map_err(|e| e.to_string())?;
    if bytes.iter().take(4096).any(|&b| b == 0) {
        return Ok(format!("--- /dev/null\n+++ b/{file}\n@@ binary file ({} bytes) @@", bytes.len()));
    }
    let text = String::from_utf8_lossy(&bytes);
    let lines: Vec<&str> = text.lines().take(400).collect();
    let mut out = format!("--- /dev/null\n+++ b/{file}\n@@ -0,0 +1,{} @@\n", lines.len());
    for line in &lines {
        out.push('+');
        out.push_str(line);
        out.push('\n');
    }
    if text.lines().count() > 400 {
        out.push_str("… truncated\n");
    }
    Ok(clamp_diff_text(out))
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct WorkspaceEntry {
    name: String,
    path: String,
    is_dir: bool,
    size: u64,
}

#[tauri::command]
async fn workspace_files(cwd: String, dir: Option<String>) -> Result<Vec<WorkspaceEntry>, String> {
    if cwd.is_empty() {
        return Ok(Vec::new());
    }
    let base = Path::new(&cwd).canonicalize().map_err(|e| e.to_string())?;
    let target = match dir.as_deref() {
        Some(sub) if !sub.is_empty() => base.join(sub).canonicalize().map_err(|e| e.to_string())?,
        _ => base.clone(),
    };
    if !target.starts_with(&base) || !target.is_dir() {
        return Err("folder is outside workspace".to_string());
    }
    let mut entries = Vec::new();
    let read_dir = fs::read_dir(&target).map_err(|e| e.to_string())?;
    for entry in read_dir.flatten() {
        let name = entry.file_name().to_string_lossy().to_string();
        if name == ".git" || name == "node_modules" || name == "target" {
            continue;
        }
        let path = entry.path();
        let meta = match entry.metadata() {
            Ok(m) => m,
            Err(_) => continue,
        };
        let rel = path
            .strip_prefix(&base)
            .unwrap_or(&path)
            .to_string_lossy()
            .replace('\\', "/");
        entries.push(WorkspaceEntry {
            name,
            path: rel,
            is_dir: meta.is_dir(),
            size: if meta.is_file() { meta.len() } else { 0 },
        });
    }
    entries.sort_by(|a, b| {
        b.is_dir
            .cmp(&a.is_dir)
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
    });
    entries.truncate(250);
    Ok(entries)
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct FilePreview {
    path: String,
    content: String,
    size: u64,
    lines: usize,
    truncated: bool,
    binary: bool,
}

#[tauri::command]
async fn workspace_read_file(state: State<'_, AppState>, cwd: String, path: String) -> Result<FilePreview, String> {
    if path.is_empty() {
        return Err("path is required".to_string());
    }
    let raw = Path::new(&path);
    let candidate = if raw.is_absolute() {
        raw.to_path_buf()
    } else if !cwd.is_empty() {
        PathBuf::from(&cwd).join(raw)
    } else {
        return Err("working directory is empty".to_string());
    };
    let canonical = candidate.canonicalize().map_err(|e| e.to_string())?;
    let mut allowed = Vec::new();
    if !cwd.is_empty() {
        if let Ok(root) = Path::new(&cwd).canonicalize() {
            allowed.push(root);
        }
    }
    if let Ok(root) = state.config_root.canonicalize() {
        allowed.push(root);
    }
    if let Ok(root) = state.sessions_root.canonicalize() {
        allowed.push(root);
    }
    if !allowed.iter().any(|root| canonical.starts_with(root)) || !canonical.is_file() {
        return Err("file is outside allowed roots".to_string());
    }
    let meta = fs::metadata(&canonical).map_err(|e| e.to_string())?;
    let size = meta.len();
    let file = fs::File::open(&canonical).map_err(|e| e.to_string())?;
    const MAX_READ: usize = 120 * 1024;
    let mut buf = Vec::new();
    use std::io::Read;
    file.take((MAX_READ + 1) as u64)
        .read_to_end(&mut buf)
        .map_err(|e| e.to_string())?;
    let over_bytes = buf.len() > MAX_READ;
    if over_bytes {
        buf.truncate(MAX_READ);
    }
    if buf.iter().take(4096).any(|&b| b == 0) {
        return Ok(FilePreview {
            path,
            content: String::new(),
            size,
            lines: 0,
            truncated: false,
            binary: true,
        });
    }
    let text = String::from_utf8_lossy(&buf);
    let mut kept = Vec::new();
    let mut total_lines = 0usize;
    for line in text.lines() {
        total_lines += 1;
        if kept.len() < 1500 {
            kept.push(line);
        }
    }
    let over_lines = total_lines > 1500;
    Ok(FilePreview {
        path,
        content: kept.join("\n"),
        size,
        lines: total_lines,
        truncated: over_bytes || over_lines,
        binary: false,
    })
}

#[tauri::command]
async fn session_tail(
    state: State<'_, AppState>,
    path: String,
    limit: Option<usize>,
) -> Result<Vec<index::SessionEvent>, String> {
    index::session_tail(&state.sessions_root, &path, limit, &state.tail_cache)
}

#[tauri::command]
async fn session_follow(state: State<'_, AppState>, path: Option<String>) -> Result<(), String> {
    index::set_target(&state.sessions_root, &state.follow, path.as_deref())
}

#[tauri::command]
async fn watch_start(app: AppHandle, state: State<'_, AppState>) -> Result<(), String> {
    index::spawn_watcher(app, state.sessions_root.clone())
}

// ---- ACP: the chat engine -------------------------------------------------

/// Starts (or reuses) the engine. `approval` defaults to `always-ask`: inheriting this
/// installation's global `yolo` silently would remove the approval gate entirely (I §R3).
#[tauri::command]
async fn acp_start(app: AppHandle, state: State<'_, AppState>, approval: Option<String>) -> Result<serde_json::Value, String> {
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
async fn acp_new(state: State<'_, AppState>, cwd: String) -> Result<serde_json::Value, String> {
    let mut slot = state.acp.lock().map_err(|_| "acp state poisoned")?;
    let host = slot.as_mut().ok_or("engine not started")?;
    host.new_session(&cwd)
}

#[tauri::command]
async fn acp_load(state: State<'_, AppState>, session_id: String, cwd: String) -> Result<serde_json::Value, String> {
    let mut slot = state.acp.lock().map_err(|_| "acp state poisoned")?;
    let host = slot.as_mut().ok_or("engine not started")?;
    host.load_session(&session_id, &cwd)
}

/// The session the engine is actually writing to. OMP may fork on load, so this can differ
/// from what the window asked for; the UI follows it rather than pointing at a dead file.
#[tauri::command]
fn acp_session_id(state: State<'_, AppState>) -> Result<Option<String>, String> {
    let slot = state.acp.lock().map_err(|_| "acp state poisoned")?;
    Ok(slot.as_ref().and_then(|host| host.session_id.clone()))
}

#[tauri::command]
async fn acp_prompt(state: State<'_, AppState>, text: String) -> Result<u64, String> {
    let slot = state.acp.lock().map_err(|_| "acp state poisoned")?;
    slot.as_ref().ok_or("engine not started")?.prompt(&text)
}

#[tauri::command]
fn acp_cancel(state: State<'_, AppState>) -> Result<(), String> {
    let slot = state.acp.lock().map_err(|_| "acp state poisoned")?;
    slot.as_ref().ok_or("engine not started")?.cancel()
}

#[tauri::command]
async fn acp_set_config(state: State<'_, AppState>, config_id: String, value: String) -> Result<serde_json::Value, String> {
    let slot = state.acp.lock().map_err(|_| "acp state poisoned")?;
    slot.as_ref().ok_or("engine not started")?.set_config(&config_id, &value)
}

#[tauri::command]
fn acp_permission_reply(state: State<'_, AppState>, request_id: serde_json::Value, option_id: String) -> Result<(), String> {
    let slot = state.acp.lock().map_err(|_| "acp state poisoned")?;
    slot.as_ref().ok_or("engine not started")?.reply_permission(request_id, &option_id)
}

#[tauri::command]
fn acp_stop(state: State<'_, AppState>) -> Result<(), String> {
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
            we_wallpaper,
            window_drag,
            sessions_scan,
            env_scan,
            extensions_scan,
            extension_toggle,
            extension_read,
            extension_save,
            extension_delete,
            session_detail,
            session_config,
            session_metrics,
            session_delete,
            git_workspace,
            git_file_diff,
            workspace_files,
            workspace_read_file,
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
            let config_root = app.state::<AppState>().config_root.clone();
            if let Some(window) = app.get_webview_window("main") {
                if let Ok(text) = fs::read_to_string(config_root.join("mochi-window.json")) {
                    if let Ok(value) = serde_json::from_str::<serde_json::Value>(&text) {
                        let width = value.get("width").and_then(|entry| entry.as_u64()).unwrap_or(0) as u32;
                        let height = value.get("height").and_then(|entry| entry.as_u64()).unwrap_or(0) as u32;
                        if width > 600 && height > 400 {
                            let _ = window.set_size(tauri::PhysicalSize::new(width, height));
                        }
                    }
                }
                let last_size = window.clone();
                let last_root = config_root.clone();
                window.on_window_event(move |event| {
                    if let tauri::WindowEvent::CloseRequested { .. } = event {
                        if let Ok(size) = last_size.inner_size() {
                            if size.width > 600 && size.height > 400 {
                                let text = format!(
                                    "{{\"width\":{},\"height\":{}}}\n",
                                    size.width, size.height
                                );
                                let _ = fs::write(last_root.join("mochi-window.json"), text);
                            }
                        }
                    }
                });
                let _ = window.show();
                let _ = window.set_focus();
            }
            index::spawn_follower(app.handle().clone(), app.state::<AppState>().follow.clone());
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("mochi failed to start");
}

#[cfg(test)]
mod delete_tests {
    use super::delete_targets;
    #[cfg(windows)]
    use super::shell_path;
    use std::fs;
    use std::path::PathBuf;
    use std::time::{SystemTime, UNIX_EPOCH};

    struct Sandbox {
        root: PathBuf,
    }

    impl Drop for Sandbox {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.root);
        }
    }

    /// A throwaway sessions root shaped like omp's: one project folder, one transcript.
    fn sandbox() -> (Sandbox, PathBuf) {
        let stamp = SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos();
        let root = std::env::temp_dir().join(format!("mochi-delete-{}-{stamp}", std::process::id()));
        let project = root.join("--tmp--");
        fs::create_dir_all(&project).unwrap();
        let transcript = project.join("2026-01-01T00-00-00-000Z_abc.jsonl");
        fs::write(&transcript, "{}").unwrap();
        (Sandbox { root }, transcript)
    }

    #[test]
    fn a_transcript_alone_is_one_target() {
        let (_sandbox, transcript) = sandbox();
        let targets = delete_targets(_sandbox.root.as_path(), &transcript.display().to_string()).unwrap();
        assert_eq!(targets.len(), 1);
        assert!(targets[0].ends_with("2026-01-01T00-00-00-000Z_abc.jsonl"));
    }

    #[test]
    fn the_sidecar_folder_travels_with_its_transcript() {
        let (_sandbox, transcript) = sandbox();
        let sidecar = transcript.with_extension("");
        fs::create_dir_all(sidecar.join("blobs")).unwrap();
        fs::write(sidecar.join("changes.jsonl"), "{}").unwrap();
        let targets = delete_targets(_sandbox.root.as_path(), &transcript.display().to_string()).unwrap();
        assert_eq!(targets.len(), 2);
        assert!(targets.iter().any(|target| target.ends_with("2026-01-01T00-00-00-000Z_abc")));
    }

    #[test]
    fn a_path_outside_the_sessions_folder_is_refused() {
        let (_sandbox, transcript) = sandbox();
        let elsewhere = std::env::temp_dir().join("mochi-delete-outside.jsonl");
        fs::write(&elsewhere, "{}").unwrap();
        let refused = delete_targets(_sandbox.root.as_path(), &elsewhere.display().to_string());
        let _ = fs::remove_file(&elsewhere);
        assert!(refused.is_err());
        assert!(refused.err().unwrap().contains("outside the sessions folder"));
        // the sandbox transcript is untouched by the refusal
        assert!(transcript.is_file());
    }

    #[cfg(windows)]
    #[test]
    fn the_shell_gets_a_plain_path() {
        // SHFileOperationW answers DE_INVALIDFILES for the extended-length form canonicalize emits.
        let extended = PathBuf::from(r"\\?\C:\Users\x\.omp\agent\sessions\a.jsonl");
        assert_eq!(
            shell_path(&extended).display().to_string(),
            r"C:\Users\x\.omp\agent\sessions\a.jsonl"
        );
        let unc = PathBuf::from(r"\\?\UNC\server\share\a.jsonl");
        assert_eq!(shell_path(&unc).display().to_string(), r"\\server\share\a.jsonl");
        // an already plain path is left alone
        let plain = PathBuf::from(r"C:\Users\x\a.jsonl");
        assert_eq!(shell_path(&plain).display().to_string(), r"C:\Users\x\a.jsonl");
    }

    #[test]
    fn anything_that_is_not_a_transcript_is_refused() {        let (_sandbox, transcript) = sandbox();
        let config = transcript.with_extension("json");
        fs::write(&config, "{}").unwrap();
        let refused = delete_targets(_sandbox.root.as_path(), &config.display().to_string());
        assert!(refused.is_err());
        assert!(refused.err().unwrap().contains(".jsonl"));
    }
}
