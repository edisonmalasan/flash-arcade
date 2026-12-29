use std::path::{Path, PathBuf};

use crate::deep_link::{DeepLinkLaunch, DesktopRunner};

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RuntimeSpawnPlan {
    pub executable: PathBuf,
    pub args: Vec<String>,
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
            RuntimeSpawnPlan {
                executable: runtime_root.join("ppapi-kiosk").join("flash-arcade-ppapi.exe"),
                args,
            }
        }
        DesktopRunner::FlashProjector => RuntimeSpawnPlan {
            executable: runtime_root.join("flash-projector").join("flashplayer_32_sa.exe"),
            args: vec![redeem_url],
        },
        DesktopRunner::AdobeAir => RuntimeSpawnPlan {
            executable: runtime_root.join("adobe-air").join("fa-air-runner.exe"),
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
