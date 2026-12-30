//! Tauri v2 native desktop shell, IPC commands, and `flasharcade://` deep-link forwarding.
//!
//! Compiled strictly behind `--features tauri-desktop` so core unit tests and checks require
//! zero external dependencies or native toolchains.

use std::env;
use std::path::{Path, PathBuf};

use serde::Serialize;
use tauri::Emitter;
use tauri_plugin_deep_link::DeepLinkExt;

use crate::deep_link::parse_deep_link;
use crate::manifest::{
    inspect_all_runtimes_with_manifest, load_runtime_manifest, RuntimeManifest,
};
use crate::runtime::{
    build_spawn_plan, inspect_all_runtimes, runner_id, spawn_verified_runtime, RuntimeStatus,
};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LaunchResult {
    pub launched: bool,
    pub pid: u32,
    pub title_slug: String,
    pub runner: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RuntimeStatusDto {
    pub runner: String,
    pub installed: bool,
    pub verified: bool,
    pub executable: String,
    pub expected_sha256: Option<String>,
    pub actual_sha256: Option<String>,
    pub message: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PreparedPlanDto {
    pub title_slug: String,
    pub origin: String,
    pub runner: String,
    pub executable: String,
    pub args: Vec<String>,
    pub redeem_url: String,
}

impl From<RuntimeStatus> for RuntimeStatusDto {
    fn from(status: RuntimeStatus) -> Self {
        Self {
            runner: status.runner_id.to_string(),
            installed: status.installed,
            verified: status.verified,
            executable: status.executable.display().to_string(),
            expected_sha256: status.expected_sha256,
            actual_sha256: status.actual_sha256,
            message: status.message,
        }
    }
}

pub fn resolve_runtime_root() -> PathBuf {
    if let Ok(explicit) = env::var("FA_RUNTIME_ROOT") {
        let trimmed = explicit.trim();
        if !trimmed.is_empty() {
            return PathBuf::from(trimmed);
        }
    }
    if let Ok(local_app_data) = env::var("LOCALAPPDATA") {
        let trimmed = local_app_data.trim();
        if !trimmed.is_empty() {
            return PathBuf::from(trimmed).join("FlashArcade").join("runtimes");
        }
    }
    PathBuf::from("./runtimes")
}

fn load_optional_manifest(runtime_root: &Path) -> Option<RuntimeManifest> {
    if let Ok(explicit) = env::var("FA_RUNTIME_MANIFEST_PATH") {
        let trimmed = explicit.trim();
        if !trimmed.is_empty() {
            return load_runtime_manifest(Path::new(trimmed)).ok();
        }
    }
    let default_path = runtime_root.join("runtime-manifest.json");
    if default_path.is_file() {
        return load_runtime_manifest(&default_path).ok();
    }
    None
}

#[tauri::command]
pub fn launch_desktop_title(
    deep_link: String,
    play_subdomain_suffix: String,
) -> Result<LaunchResult, String> {
    let launch = parse_deep_link(&deep_link, &play_subdomain_suffix)?;
    let runtime_root = resolve_runtime_root();
    let expected_sha256 = load_optional_manifest(&runtime_root)
        .and_then(|manifest| manifest.entry_for(&launch.runner).map(|e| e.sha256.clone()));

    let child = spawn_verified_runtime(
        &launch,
        &runtime_root,
        &play_subdomain_suffix,
        expected_sha256.as_deref(),
    )?;

    Ok(LaunchResult {
        launched: true,
        pid: child.id(),
        title_slug: launch.title_slug,
        runner: runner_id(&launch.runner).to_string(),
    })
}

#[tauri::command]
pub fn inspect_runtimes() -> Vec<RuntimeStatusDto> {
    let runtime_root = resolve_runtime_root();
    let statuses = match load_optional_manifest(&runtime_root) {
        Some(manifest) => inspect_all_runtimes_with_manifest(&runtime_root, &manifest),
        None => inspect_all_runtimes(&runtime_root),
    };
    statuses.into_iter().map(RuntimeStatusDto::from).collect()
}

#[tauri::command]
pub fn prepare_deep_link(
    deep_link: String,
    play_subdomain_suffix: String,
) -> Result<PreparedPlanDto, String> {
    let launch = parse_deep_link(&deep_link, &play_subdomain_suffix)?;
    let runtime_root = resolve_runtime_root();
    let plan = build_spawn_plan(&launch, &runtime_root, &play_subdomain_suffix);
    let redeem_url = format!(
        "{}/_fa/redeem?ticket={}",
        launch.origin.trim_end_matches('/'),
        launch.ticket
    );
    Ok(PreparedPlanDto {
        title_slug: launch.title_slug,
        origin: launch.origin,
        runner: runner_id(&launch.runner).to_string(),
        executable: plan.executable.display().to_string(),
        args: plan.args,
        redeem_url,
    })
}

pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_deep_link::init())
        .setup(|app| {
            #[cfg(any(target_os = "linux", all(debug_assertions, windows)))]
            {
                let _ = app.deep_link().register_all();
            }

            let handle_open = app.handle().clone();
            app.deep_link().on_open_url(move |event| {
                for url in event.urls() {
                    let _ = handle_open.emit("fa://deep-link", url.to_string());
                }
            });

            if let Ok(Some(startup_urls)) = app.deep_link().get_current() {
                let handle_start = app.handle().clone();
                for url in startup_urls {
                    let _ = handle_start.emit("fa://deep-link", url.to_string());
                }
            }

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            launch_desktop_title,
            inspect_runtimes,
            prepare_deep_link,
        ])
        .run(tauri::generate_context!())
        .expect("Failed to start Flash Arcade desktop launcher");
}
