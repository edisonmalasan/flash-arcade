#![cfg_attr(
    all(not(debug_assertions), feature = "tauri-desktop"),
    windows_subsystem = "windows"
)]

use std::env;
use std::path::{Path, PathBuf};

use flash_arcade_launcher::deep_link::parse_deep_link;
#[cfg(not(feature = "tauri-desktop"))]
use flash_arcade_launcher::runtime::build_spawn_plan;
use flash_arcade_launcher::runtime::{inspect_all_runtimes, spawn_verified_runtime};

fn escape_json(s: &str) -> String {
    s.replace('\\', "\\\\").replace('"', "\\\"")
}

fn handle_check_runtimes(runtime_root: &Path) {
    let statuses = inspect_all_runtimes(runtime_root);
    println!("[");
    for (idx, st) in statuses.iter().enumerate() {
        let comma = if idx + 1 < statuses.len() { "," } else { "" };
        println!(
            "  {{\"runner\":\"{}\",\"installed\":{},\"verified\":{},\"executable\":\"{}\",\"message\":\"{}\"}}{}",
            st.runner_id,
            st.installed,
            st.verified,
            escape_json(&st.executable.display().to_string()),
            escape_json(&st.message),
            comma
        );
    }
    println!("]");
}

fn handle_launch_cli(uri: Option<&str>, runtime_root: &Path, suffix: &str) {
    let uri = match uri {
        Some(u) => u,
        None => {
            eprintln!("Usage: flash-arcade-launcher --launch <flasharcade://...>");
            std::process::exit(2);
        }
    };
    match parse_deep_link(uri, suffix) {
        Ok(launch) => match spawn_verified_runtime(&launch, runtime_root, suffix, None) {
            Ok(child) => {
                println!(
                    "Launched {} via {:?} (pid={})",
                    launch.title_slug,
                    launch.runner,
                    child.id()
                );
            }
            Err(err) => {
                eprintln!("Launch failed: {}", err);
                std::process::exit(1);
            }
        },
        Err(err) => {
            eprintln!("Rejected deep link: {}", err);
            std::process::exit(1);
        }
    }
}

fn main() {
    let args: Vec<String> = env::args().collect();
    let suffix = env::var("FA_PLAY_SUBDOMAIN_SUFFIX")
        .unwrap_or_else(|_| "play.flasharcade.local".to_string());
    let runtime_root = PathBuf::from(
        env::var("FA_RUNTIME_ROOT").unwrap_or_else(|_| "./runtimes".to_string()),
    );

    match args.get(1).map(|s| s.as_str()) {
        Some("--check-runtimes") => handle_check_runtimes(&runtime_root),
        Some("--launch") => handle_launch_cli(args.get(2).map(|s| s.as_str()), &runtime_root, &suffix),
        #[cfg(feature = "tauri-desktop")]
        _ => {
            flash_arcade_launcher::tauri_app::run();
        }
        #[cfg(not(feature = "tauri-desktop"))]
        Some(uri) => match parse_deep_link(uri, &suffix) {
            Ok(launch) => {
                let plan = build_spawn_plan(&launch, &runtime_root, &suffix);
                println!("Prepared launch plan: {:?} {:?}", plan.executable, plan.args);
            }
            Err(err) => {
                eprintln!("Rejected deep link: {}", err);
                std::process::exit(1);
            }
        },
        #[cfg(not(feature = "tauri-desktop"))]
        None => {
            println!(
                "Flash Arcade Desktop Launcher ready (use --check-runtimes, --launch <uri>, or pass a flasharcade:// deep link URI)."
            );
        }
    }
}
