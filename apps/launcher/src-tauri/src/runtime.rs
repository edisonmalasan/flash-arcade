use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Child, Command};

use crate::deep_link::{DeepLinkLaunch, DesktopRunner};
use crate::sha256::{sha256_hex, verify_sha256};

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RuntimeSpawnPlan {
    pub executable: PathBuf,
    pub args: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RuntimeStatus {
    pub runner: DesktopRunner,
    pub runner_id: &'static str,
    pub executable: PathBuf,
    pub installed: bool,
    pub expected_sha256: Option<String>,
    pub actual_sha256: Option<String>,
    pub verified: bool,
    pub message: String,
}

pub fn runner_id(runner: &DesktopRunner) -> &'static str {
    match runner {
        DesktopRunner::PpapiKiosk => "ppapi-kiosk",
        DesktopRunner::FlashProjector => "flash-projector",
        DesktopRunner::AdobeAir => "adobe-air",
    }
}

pub fn runner_executable(runner: &DesktopRunner, runtime_root: &Path) -> PathBuf {
    match runner {
        DesktopRunner::PpapiKiosk => runtime_root.join("ppapi-kiosk").join("flash-arcade-ppapi.exe"),
        DesktopRunner::FlashProjector => {
            runtime_root.join("flash-projector").join("flashplayer_32_sa.exe")
        }
        DesktopRunner::AdobeAir => runtime_root.join("adobe-air").join("fa-air-runner.exe"),
    }
}

pub fn inspect_runtime_status(
    runner: &DesktopRunner,
    runtime_root: &Path,
    expected_sha256: Option<&str>,
) -> RuntimeStatus {
    let executable = runner_executable(runner, runtime_root);
    let id = runner_id(runner);

    if !executable.is_file() {
        return RuntimeStatus {
            runner: runner.clone(),
            runner_id: id,
            executable,
            installed: false,
            expected_sha256: expected_sha256.map(|s| s.to_string()),
            actual_sha256: None,
            verified: false,
            message: format!(
                "Runtime binary '{}' is not provisioned yet. Run `pnpm assets:provision` with your external runtime archive.",
                id
            ),
        };
    }

    match fs::read(&executable) {
        Ok(bytes) => {
            let actual = sha256_hex(&bytes);
            if let Some(expected) = expected_sha256 {
                let ok = verify_sha256(&bytes, expected);
                RuntimeStatus {
                    runner: runner.clone(),
                    runner_id: id,
                    executable,
                    installed: true,
                    expected_sha256: Some(expected.to_ascii_lowercase()),
                    actual_sha256: Some(actual),
                    verified: ok,
                    message: if ok {
                        format!("Runtime '{}' installed and SHA-256 verified.", id)
                    } else {
                        format!(
                            "SHA-256 mismatch for runtime '{}'; launch blocked until verified binary is provisioned.",
                            id
                        )
                    },
                }
            } else {
                RuntimeStatus {
                    runner: runner.clone(),
                    runner_id: id,
                    executable,
                    installed: true,
                    expected_sha256: None,
                    actual_sha256: Some(actual),
                    verified: true,
                    message: format!("Runtime '{}' present on disk (unpinned local hash).", id),
                }
            }
        }
        Err(err) => RuntimeStatus {
            runner: runner.clone(),
            runner_id: id,
            executable,
            installed: false,
            expected_sha256: expected_sha256.map(|s| s.to_string()),
            actual_sha256: None,
            verified: false,
            message: format!("Failed reading runtime binary '{}': {}", id, err),
        },
    }
}

pub fn inspect_all_runtimes(runtime_root: &Path) -> Vec<RuntimeStatus> {
    vec![
        inspect_runtime_status(&DesktopRunner::PpapiKiosk, runtime_root, None),
        inspect_runtime_status(&DesktopRunner::FlashProjector, runtime_root, None),
        inspect_runtime_status(&DesktopRunner::AdobeAir, runtime_root, None),
    ]
}

pub fn build_spawn_plan(
    launch: &DeepLinkLaunch,
    runtime_root: &Path,
    play_subdomain_suffix: &str,
) -> RuntimeSpawnPlan {
    let redeem_url = format!(
        "{}/_fa/redeem?ticket={}",
        launch.origin.trim_end_matches('/'),
        launch.ticket
    );
    let executable = runner_executable(&launch.runner, runtime_root);

    match launch.runner {
        DesktopRunner::PpapiKiosk => {
            let mut args = vec![
                format!("--title-slug={}", launch.title_slug),
                format!("--launch-url={}", redeem_url),
                format!("--allowed-suffix={}", play_subdomain_suffix),
            ];
            if launch.title_slug == "millionaire-city" {
                args.push(format!(
                    "--facebook-shim-origin={}",
                    launch.origin.trim_end_matches('/')
                ));
            }
            RuntimeSpawnPlan { executable, args }
        }
        DesktopRunner::FlashProjector => RuntimeSpawnPlan {
            executable,
            args: vec![redeem_url],
        },
        DesktopRunner::AdobeAir => RuntimeSpawnPlan {
            executable,
            args: vec![
                "--title-slug".to_string(),
                launch.title_slug.clone(),
                "--ticket".to_string(),
                launch.ticket.clone(),
                "--origin".to_string(),
                launch.origin.clone(),
            ],
        },
    }
}

pub fn spawn_verified_runtime(
    launch: &DeepLinkLaunch,
    runtime_root: &Path,
    play_subdomain_suffix: &str,
    expected_sha256: Option<&str>,
) -> Result<Child, String> {
    let status = inspect_runtime_status(&launch.runner, runtime_root, expected_sha256);
    if !status.installed {
        return Err(status.message);
    }
    if !status.verified {
        return Err(status.message);
    }
    let plan = build_spawn_plan(launch, runtime_root, play_subdomain_suffix);
    Command::new(&plan.executable)
        .args(&plan.args)
        .spawn()
        .map_err(|err| format!("Failed spawning {}: {}", plan.executable.display(), err))
}
