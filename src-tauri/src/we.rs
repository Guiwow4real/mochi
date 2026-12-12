//! Wallpaper Engine bridge: what it is showing right now, so Mochi can mirror it.
//!
//! Wallpaper Engine keeps its state in `config.json` beside the executable, keyed by Windows
//! profile name, with one `selectedwallpapers` entry per monitor. Only video and image wallpapers
//! can be mirrored: a scene is a `scene.pkg` built for WE's own renderer, and there is nothing to
//! hand a `<video>` or `<img>`.

use serde::Serialize;
use serde_json::Value;
use std::path::{Path, PathBuf};

#[derive(Serialize, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct WeWallpaper {
    /// Wallpaper Engine is running; everything below may still be empty.
    pub running: bool,
    pub path: Option<String>,
    pub title: Option<String>,
    /// "video" | "image"
    pub kind: Option<String>,
    /// Why there is no path, in words the settings row can print as-is.
    pub reason: Option<String>,
}

const VIDEO_EXT: [&str; 5] = ["mp4", "webm", "mov", "m4v", "ogv"];
const IMAGE_EXT: [&str; 7] = ["jpg", "jpeg", "png", "webp", "gif", "bmp", "avif"];

fn extension(path: &Path) -> String {
    path.extension()
        .and_then(|ext| ext.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase()
}

fn kind_of(path: &Path) -> Option<&'static str> {
    let ext = extension(path);
    if VIDEO_EXT.contains(&ext.as_str()) {
        Some("video")
    } else if IMAGE_EXT.contains(&ext.as_str()) {
        Some("image")
    } else {
        None
    }
}

/// Profiles sit beside one another: `{ "?installdirectory": …, "Alice": {…}, "Bob": {…} }`.
/// The running session belongs to one Windows user, so that profile wins; otherwise any profile
/// that actually has a wallpaper selected. Monitor0 first, then whatever monitor exists.
fn pick_selected(config: &Value, user: &str) -> Result<String, String> {
    let table = config
        .as_object()
        .ok_or("Wallpaper Engine's config.json is not an object")?;
    let mut profiles: Vec<(&String, &Value)> = table
        .iter()
        .filter(|(key, value)| key.as_str() != "?installdirectory" && value.is_object())
        .collect();
    if profiles.is_empty() {
        return Err("Wallpaper Engine has no saved profile yet".into());
    }
    profiles.sort_by_key(|(name, _)| !name.eq_ignore_ascii_case(user));
    for (_, profile) in profiles {
        let Some(screens) = profile.pointer("/general/wallpaperconfig/selectedwallpapers") else {
            continue;
        };
        let Some(screens) = screens.as_object() else { continue };
        let chosen = screens.get("Monitor0").or_else(|| screens.values().next());
        if let Some(file) = chosen
            .and_then(|screen| screen.get("file"))
            .and_then(Value::as_str)
        {
            return Ok(file.to_string());
        }
    }
    Err("Wallpaper Engine has no wallpaper selected".into())
}

/// A selection is usually the media file itself; a project is a folder with a `project.json`
/// whose `file` entry is where WE keeps the actual video or picture.
fn resolve_media(selected: &Path) -> Result<(PathBuf, String, Option<String>), String> {
    if let Some(kind) = kind_of(selected) {
        let title = selected
            .file_stem()
            .map(|stem| stem.to_string_lossy().into_owned());
        return Ok((selected.to_path_buf(), kind.to_string(), title));
    }
    let name = selected
        .file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_else(|| selected.display().to_string());
    let dir = selected
        .parent()
        .ok_or_else(|| format!("`{name}` has no folder to look in"))?;
    let manifest = dir.join("project.json");
    let text = std::fs::read_to_string(&manifest).map_err(|_| {
        format!("`{name}` is rendered by Wallpaper Engine itself — switch to a video or image wallpaper to mirror it")
    })?;
    let project: Value = serde_json::from_str(&text)
        .map_err(|_| format!("`{name}`'s project.json is not readable"))?;
    let title = project
        .get("title")
        .and_then(Value::as_str)
        .filter(|title| !title.is_empty())
        .map(str::to_string);
    let declared = project.get("type").and_then(Value::as_str).unwrap_or_default();
    let file = project
        .get("file")
        .and_then(Value::as_str)
        .ok_or_else(|| format!("`{name}`'s project.json names no media file"))?;
    let media = dir.join(file);
    let kind = kind_of(&media).ok_or_else(|| {
        let shown = title.clone().unwrap_or_else(|| name.clone());
        match declared {
            "scene" => format!(
                "“{shown}” is a scene wallpaper — Wallpaper Engine renders it itself, so switch to a video or image wallpaper to mirror one"
            ),
            "web" => format!(
                "“{shown}” is a web wallpaper — only video and image wallpapers can be mirrored"
            ),
            _ => format!("“{shown}” has no video or image inside, so there is nothing to mirror"),
        }
    })?;
    Ok((media, kind.to_string(), title.or_else(|| Some(file.to_string()))))
}

/// Where the running Wallpaper Engine lives, which is also where its config.json sits.
#[cfg(windows)]
fn install_dir() -> Option<PathBuf> {
    use std::os::windows::ffi::OsStringExt;
    use windows_sys::Win32::Foundation::{CloseHandle, INVALID_HANDLE_VALUE};
    use windows_sys::Win32::System::Diagnostics::ToolHelp::{
        CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W,
        TH32CS_SNAPPROCESS,
    };
    use windows_sys::Win32::System::Threading::{
        OpenProcess, QueryFullProcessImageNameW, PROCESS_NAME_WIN32,
        PROCESS_QUERY_LIMITED_INFORMATION,
    };

    unsafe {
        let snapshot = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
        if snapshot == INVALID_HANDLE_VALUE {
            return None;
        }
        let mut entry: PROCESSENTRY32W = std::mem::zeroed();
        entry.dwSize = std::mem::size_of::<PROCESSENTRY32W>() as u32;
        let mut found: Option<PathBuf> = None;
        if Process32FirstW(snapshot, &mut entry) != 0 {
            loop {
                let raw = &entry.szExeFile;
                let end = raw.iter().position(|ch| *ch == 0).unwrap_or(raw.len());
                let name = std::ffi::OsString::from_wide(&raw[..end])
                    .to_string_lossy()
                    .to_ascii_lowercase();
                if name == "wallpaper64.exe" || name == "wallpaper32.exe" {
                    let process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, entry.th32ProcessID);
                    if !process.is_null() {
                        let mut buffer = [0u16; 1024];
                        let mut len = buffer.len() as u32;
                        if QueryFullProcessImageNameW(process, PROCESS_NAME_WIN32, buffer.as_mut_ptr(), &mut len) != 0 {
                            let exe = std::ffi::OsString::from_wide(&buffer[..len as usize]);
                            found = PathBuf::from(exe).parent().map(Path::to_path_buf);
                        }
                        CloseHandle(process);
                    }
                    if found.is_some() {
                        break;
                    }
                }
                if Process32NextW(snapshot, &mut entry) == 0 {
                    break;
                }
            }
        }
        CloseHandle(snapshot);
        found
    }
}

#[cfg(not(windows))]
fn install_dir() -> Option<PathBuf> {
    None
}

/// Read the live selection. Never panics: every failure is a sentence for the settings row.
pub fn current() -> WeWallpaper {
    let Some(dir) = install_dir() else {
        return WeWallpaper::default();
    };
    let config_path = dir.join("config.json");
    let text = match std::fs::read_to_string(&config_path) {
        Ok(text) => text,
        Err(_) => {
            return WeWallpaper {
                running: true,
                reason: Some("could not read Wallpaper Engine's config.json".into()),
                ..WeWallpaper::default()
            }
        }
    };
    let config: Value = match serde_json::from_str(&text) {
        Ok(config) => config,
        Err(_) => {
            return WeWallpaper {
                running: true,
                reason: Some("Wallpaper Engine's config.json is not valid JSON".into()),
                ..WeWallpaper::default()
            }
        }
    };
    let user = std::env::var("USERNAME").unwrap_or_default();
    let selected = match pick_selected(&config, &user) {
        Ok(selected) => selected,
        Err(reason) => {
            return WeWallpaper {
                running: true,
                reason: Some(reason),
                ..WeWallpaper::default()
            }
        }
    };
    match resolve_media(Path::new(&selected)) {
        Ok((path, kind, title)) => WeWallpaper {
            running: true,
            path: Some(path.to_string_lossy().into_owned()),
            title,
            kind: Some(kind),
            reason: None,
        },
        Err(reason) => WeWallpaper {
            running: true,
            reason: Some(reason),
            ..WeWallpaper::default()
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Shape of a real config: one profile per Windows user, one selection per monitor.
    const CONFIG: &str = r#"{
      "?installdirectory": "F:/SteamLibrary/steamapps/common/wallpaper_engine",
      "Administrator": {
        "general": {
          "wallpaperconfig": {
            "profile": null,
            "selectedwallpapers": {
              "Monitor0": { "file": "F:/steam/2532058640/scene.pkg" },
              "Monitor1": { "file": "F:/steam/2263964714/watetmelon_1 (4).mp4" }
            }
          }
        }
      },
      "GuiwowUWU": {
        "general": {
          "wallpaperconfig": {
            "selectedwallpapers": { "Monitor0": { "file": "F:/steam/other/a.webm" } }
          }
        }
      }
    }"#;

    fn config() -> Value {
        serde_json::from_str(CONFIG).unwrap()
    }

    fn scratch(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("mochi-we-{tag}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn picks_the_windows_profile_and_monitor_zero() {
        let file = pick_selected(&config(), "Administrator").unwrap();
        assert_eq!(file, "F:/steam/2532058640/scene.pkg");
    }

    #[test]
    fn profile_match_is_case_insensitive() {
        let file = pick_selected(&config(), "administrator").unwrap();
        assert_eq!(file, "F:/steam/2532058640/scene.pkg");
    }

    #[test]
    fn an_unknown_windows_user_falls_back_to_a_profile_with_a_selection() {
        let file = pick_selected(&config(), "Nobody").unwrap();
        assert!(file.ends_with(".pkg") || file.ends_with(".webm") || file.ends_with(".mp4"));
    }

    #[test]
    fn a_config_without_selections_says_so() {
        let empty: Value = serde_json::from_str(r#"{ "?installdirectory": "x", "Someone": {} }"#).unwrap();
        assert!(pick_selected(&empty, "Someone").is_err());
    }

    #[test]
    fn a_media_selection_resolves_to_itself() {
        let (path, kind, title) =
            resolve_media(Path::new("F:/steam/2263964714/watetmelon_1 (4).mp4")).unwrap();
        assert_eq!(path, PathBuf::from("F:/steam/2263964714/watetmelon_1 (4).mp4"));
        assert_eq!(kind, "video");
        assert_eq!(title.as_deref(), Some("watetmelon_1 (4)"));
    }

    #[test]
    fn a_video_project_resolves_through_its_manifest() {
        let dir = scratch("project");
        std::fs::write(
            dir.join("project.json"),
            r#"{ "type": "video", "file": "clip.mp4", "title": "MONKEY IN WATERMELON" }"#,
        )
        .unwrap();
        let (path, kind, title) = resolve_media(&dir.join("project.json")).unwrap();
        assert_eq!(path, dir.join("clip.mp4"));
        assert_eq!(kind, "video");
        assert_eq!(title.as_deref(), Some("MONKEY IN WATERMELON"));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_scene_explains_why_it_cannot_be_mirrored() {
        let dir = scratch("scene");
        std::fs::write(dir.join("scene.pkg"), b"pkg").unwrap();
        let err = resolve_media(&dir.join("scene.pkg")).unwrap_err();
        assert!(err.contains("rendered by Wallpaper Engine itself"), "{err}");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_project_pointing_at_a_scene_is_refused_with_its_title() {
        let dir = scratch("scene-project");
        std::fs::write(
            dir.join("project.json"),
            r#"{ "type": "scene", "file": "scene.pkg", "title": "Neon Alley" }"#,
        )
        .unwrap();
        let err = resolve_media(&dir.join("project.json")).unwrap_err();
        assert!(err.contains("Neon Alley"), "{err}");
        assert!(err.contains("scene wallpaper"), "{err}");
        let _ = std::fs::remove_dir_all(&dir);
    }
}
