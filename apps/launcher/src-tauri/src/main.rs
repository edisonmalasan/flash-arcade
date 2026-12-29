use std::env;
use std::path::PathBuf;

use flash_arcade_launcher::deep_link::parse_deep_link;
use flash_arcade_launcher::runtime::build_spawn_plan;

fn main() {
    let args: Vec<String> = env::args().collect();
    if let Some(uri) = args.get(1) {
        let suffix = env::var("FA_PLAY_SUBDOMAIN_SUFFIX")
            .unwrap_or_else(|_| "play.flasharcade.local".to_string());
        match parse_deep_link(uri, &suffix) {
            Ok(launch) => {
                let plan = build_spawn_plan(&launch, &PathBuf::from("./runtimes"), &suffix);
                println!("Prepared launch plan: {:?} {:?}", plan.executable, plan.args);
            }
            Err(err) => {
                eprintln!("Rejected deep link: {}", err);
                std::process::exit(1);
            }
        }
    } else {
        println!("Flash Arcade Desktop Launcher ready (pass a flasharcade:// deep link URI).");
    }
}
