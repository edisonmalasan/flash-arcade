pub mod deep_link;
pub mod manifest;
pub mod runtime;
pub mod sha256;

#[cfg(feature = "tauri-desktop")]
pub mod tauri_app;

#[cfg(test)]
mod tests {
    use std::fs;
    use std::path::Path;

    use crate::deep_link::{parse_deep_link, DesktopRunner};
    use crate::manifest::{
        inspect_all_runtimes_with_manifest, parse_runtime_manifest,
        validate_download_url, validate_executable_relative_path, validate_sha256_hex,
        verify_runtime_against_manifest,
    };
    use crate::runtime::{build_spawn_plan, inspect_all_runtimes, inspect_runtime_status};
    use crate::sha256::{sha256_hex, verify_sha256};

    #[test]
    fn sha256_matches_nist_vector() {
        assert_eq!(
            sha256_hex(b"abc"),
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
        assert!(verify_sha256(
            b"abc",
            "BA7816BF8F01CFEA414140DE5DAE2223B00361A396177A9CB410FF61F20015AD"
        ));
        assert!(!verify_sha256(
            b"abcd",
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        ));
    }

    #[test]
    fn parses_valid_deep_link_and_builds_ppapi_spawn_plan() {
        let raw = "flasharcade://launch?title=social-empires&ticket=0123456789abcdef0123456789abcdef&origin=https%3A%2F%2Fsocial-empires.play.flasharcade.local&runner=ppapi-kiosk";
        let parsed = parse_deep_link(raw, "play.flasharcade.local").expect("valid deep link");
        assert_eq!(parsed.title_slug, "social-empires");
        assert_eq!(parsed.runner, DesktopRunner::PpapiKiosk);

        let plan = build_spawn_plan(&parsed, Path::new("C:/runtimes"), "play.flasharcade.local");
        assert!(plan.executable.ends_with("flash-arcade-ppapi.exe"));
        assert!(plan
            .args
            .iter()
            .any(|a| a.starts_with("--launch-url=https://social-empires.play.flasharcade.local/_fa/redeem?ticket=")));
    }

    #[test]
    fn supports_localhost_ports_for_local_dev_stack() {
        let raw = "flasharcade://launch?title=backyard-monsters&ticket=0123456789abcdef0123456789abcdef&origin=http%3A%2F%2Fbackyard-monsters.play.localhost%3A8080&runner=flash-projector";
        let parsed = parse_deep_link(raw, "play.localhost").expect("valid local deep link");
        assert_eq!(parsed.title_slug, "backyard-monsters");
        assert_eq!(parsed.runner, DesktopRunner::FlashProjector);

        let plan = build_spawn_plan(&parsed, Path::new("C:/runtimes"), "play.localhost");
        assert!(plan.executable.ends_with("flashplayer_32_sa.exe"));
        assert_eq!(
            plan.args,
            vec!["http://backyard-monsters.play.localhost:8080/_fa/redeem?ticket=0123456789abcdef0123456789abcdef"]
        );
    }

    #[test]
    fn passes_facebook_shim_origin_for_millionaire_city() {
        let raw = "flasharcade://launch?title=millionaire-city&ticket=0123456789abcdef0123456789abcdef&origin=https%3A%2F%2Fmillionaire-city.play.flasharcade.local&runner=ppapi-kiosk";
        let parsed = parse_deep_link(raw, "play.flasharcade.local").expect("valid deep link");
        let plan = build_spawn_plan(&parsed, Path::new("C:/runtimes"), "play.flasharcade.local");
        assert!(plan
            .args
            .iter()
            .any(|a| a == "--facebook-shim-origin=https://millionaire-city.play.flasharcade.local"));
    }

    #[test]
    fn rejects_untrusted_origin_in_deep_link() {
        let raw = "flasharcade://launch?title=social-empires&ticket=0123456789abcdef0123456789abcdef&origin=https%3A%2F%2Fevil.example.com&runner=ppapi-kiosk";
        let err = parse_deep_link(raw, "play.flasharcade.local").unwrap_err();
        assert!(err.contains("not an allowed"));
    }

    #[test]
    fn inspects_runtime_installation_and_sha256_verification() {
        let temp_root = std::env::temp_dir().join("fa-launcher-rust-test");
        let _ = fs::remove_dir_all(&temp_root);
        let ppapi_dir = temp_root.join("ppapi-kiosk");
        fs::create_dir_all(&ppapi_dir).expect("create temp runtime dir");

        let missing = inspect_runtime_status(&DesktopRunner::PpapiKiosk, &temp_root, None);
        assert!(!missing.installed);
        assert!(!missing.verified);

        let bin_path = ppapi_dir.join("flash-arcade-ppapi.exe");
        fs::write(&bin_path, b"abc").expect("write dummy runtime binary");

        let ok = inspect_runtime_status(
            &DesktopRunner::PpapiKiosk,
            &temp_root,
            Some("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"),
        );
        assert!(ok.installed);
        assert!(ok.verified);

        let mismatch = inspect_runtime_status(
            &DesktopRunner::PpapiKiosk,
            &temp_root,
            Some("0000000000000000000000000000000000000000000000000000000000000000"),
        );
        assert!(mismatch.installed);
        assert!(!mismatch.verified);

        let all = inspect_all_runtimes(&temp_root);
        assert_eq!(all.len(), 3);
        let _ = fs::remove_dir_all(&temp_root);
    }

    fn sample_manifest_json(ppapi_url: &str, ppapi_sha: &str, ppapi_size: u64, ppapi_rel: &str) -> String {
        format!(
            r#"{{
              "schemaVersion": 1,
              "runtimes": {{
                "ppapi-kiosk": {{
                  "version": "32.0.0.371",
                  "downloadUrl": "{ppapi_url}",
                  "sha256": "{ppapi_sha}",
                  "sizeBytes": {ppapi_size},
                  "executableRelativePath": "{ppapi_rel}"
                }},
                "flash-projector": {{
                  "version": "32.0.0.465",
                  "downloadUrl": "http://127.0.0.1:9000/runtimes/flash-projector.zip",
                  "sha256": "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
                  "sizeBytes": 3,
                  "executableRelativePath": "flash-projector/flashplayer_32_sa.exe"
                }},
                "adobe-air": {{
                  "version": "51.1.1.4",
                  "downloadUrl": "http://localhost:8080/runtimes/adobe-air.zip",
                  "sha256": "BA7816BF8F01CFEA414140DE5DAE2223B00361A396177A9CB410FF61F20015AD",
                  "sizeBytes": 3,
                  "executableRelativePath": "adobe-air/fa-air-runner.exe"
                }}
              }}
            }}"#
        )
    }

    #[test]
    fn parses_valid_runtime_manifest_v1() {
        let json = sample_manifest_json(
            "https://assets.flasharcade.example/runtimes/ppapi-kiosk-32.0.0.371.zip",
            "BA7816BF8F01CFEA414140DE5DAE2223B00361A396177A9CB410FF61F20015AD",
            3,
            "ppapi-kiosk/flash-arcade-ppapi.exe",
        );
        let manifest = parse_runtime_manifest(&json).expect("valid manifest");
        assert_eq!(manifest.schema_version, 1);
        assert_eq!(manifest.runtimes.len(), 3);

        let ppapi = manifest
            .entry_for(&DesktopRunner::PpapiKiosk)
            .expect("ppapi entry");
        assert_eq!(ppapi.version, "32.0.0.371");
        assert_eq!(
            ppapi.sha256,
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
        assert_eq!(ppapi.size_bytes, 3);
        assert_eq!(ppapi.executable_relative_path, "ppapi-kiosk/flash-arcade-ppapi.exe");
    }

    #[test]
    fn rejects_path_traversal_and_absolute_paths_in_manifest() {
        let bad_paths = [
            "../evil.exe",
            "ppapi-kiosk/../../evil.exe",
            "..\\evil.exe",
            "/etc/passwd",
            "\\Windows\\System32\\cmd.exe",
            "C:/Windows/System32/cmd.exe",
            "C:evil.exe",
            "ppapi-kiosk/./flash-arcade-ppapi.exe",
            "ppapi-kiosk//flash-arcade-ppapi.exe",
            "ppapi-kiosk/",
            "ppapi-kiosk/flash.exe:stream",
            "",
        ];
        for bad in bad_paths {
            assert!(
                validate_executable_relative_path(bad).is_err(),
                "expected rejection for path {:?}",
                bad
            );
        }

        let json = sample_manifest_json(
            "https://assets.flasharcade.example/ppapi.zip",
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
            3,
            "ppapi-kiosk/../../cmd.exe",
        );
        assert!(parse_runtime_manifest(&json).is_err());
    }

    #[test]
    fn rejects_insecure_and_malformed_download_urls() {
        assert!(validate_download_url("https://cdn.flasharcade.org/rt.zip").is_ok());
        assert!(validate_download_url("http://localhost/rt.zip").is_ok());
        assert!(validate_download_url("http://localhost:8080/rt.zip").is_ok());
        assert!(validate_download_url("http://127.0.0.1:9001/rt.zip").is_ok());

        let bad_urls = [
            "http://assets.flasharcade.org/rt.zip",
            "http://localhost.evil.com/rt.zip",
            "http://127.0.0.1.evil.com/rt.zip",
            "http://localhost@evil.com/rt.zip",
            "https://user:pass@evil.com/rt.zip",
            "file:///C:/runtimes/rt.zip",
            "ftp://cdn.flasharcade.org/rt.zip",
            "https:///missing-host.zip",
            "http://localhost:0/rt.zip",
            "http://localhost:99999/rt.zip",
            "https://cdn.flasharcade.org/with space.zip",
            "",
        ];
        for bad in bad_urls {
            assert!(
                validate_download_url(bad).is_err(),
                "expected rejection for url {:?}",
                bad
            );
        }

        let json = sample_manifest_json(
            "http://evil.example.com/ppapi.zip",
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
            3,
            "ppapi-kiosk/flash-arcade-ppapi.exe",
        );
        assert!(parse_runtime_manifest(&json).is_err());
    }

    #[test]
    fn rejects_invalid_manifest_fields_and_unknown_runners() {
        assert!(validate_sha256_hex("deadbeef").is_err());
        assert!(validate_sha256_hex(
            "zz7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        )
        .is_err());

        let wrong_schema = sample_manifest_json(
            "https://cdn.flasharcade.org/ppapi.zip",
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
            3,
            "ppapi-kiosk/flash-arcade-ppapi.exe",
        )
        .replace(r#""schemaVersion": 1"#, r#""schemaVersion": 2"#);
        assert!(parse_runtime_manifest(&wrong_schema).is_err());

        let android_runner = r#"{
          "schemaVersion": 1,
          "runtimes": {
            "adobe-air-android": {
              "version": "51.1.0",
              "downloadUrl": "https://cdn.flasharcade.org/air-android.zip",
              "sha256": "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
              "sizeBytes": 3,
              "executableRelativePath": "adobe-air/runner"
            }
          }
        }"#;
        assert!(parse_runtime_manifest(android_runner).is_err());

        let zero_size = sample_manifest_json(
            "https://cdn.flasharcade.org/ppapi.zip",
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
            0,
            "ppapi-kiosk/flash-arcade-ppapi.exe",
        );
        assert!(parse_runtime_manifest(&zero_size).is_err());

        let trailing = format!(
            "{} trailing",
            sample_manifest_json(
                "https://cdn.flasharcade.org/ppapi.zip",
                "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
                3,
                "ppapi-kiosk/flash-arcade-ppapi.exe",
            )
        );
        assert!(parse_runtime_manifest(&trailing).is_err());
    }

    #[test]
    fn verifies_staged_runtime_against_manifest_sha256() {
        let temp_root = std::env::temp_dir().join("fa-launcher-manifest-test");
        let _ = fs::remove_dir_all(&temp_root);
        let ppapi_dir = temp_root.join("ppapi-kiosk");
        fs::create_dir_all(&ppapi_dir).expect("create temp dir");

        let abc_sha = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";
        let manifest = parse_runtime_manifest(&sample_manifest_json(
            "https://cdn.flasharcade.org/ppapi.zip",
            abc_sha,
            3,
            "ppapi-kiosk/flash-arcade-ppapi.exe",
        ))
        .expect("valid manifest");

        let missing = verify_runtime_against_manifest(&DesktopRunner::PpapiKiosk, &temp_root, &manifest);
        assert!(!missing.installed);
        assert!(!missing.verified);

        let bin_path = ppapi_dir.join("flash-arcade-ppapi.exe");
        fs::write(&bin_path, b"abc").expect("write valid binary");
        let ok = verify_runtime_against_manifest(&DesktopRunner::PpapiKiosk, &temp_root, &manifest);
        assert!(ok.installed);
        assert!(ok.verified);

        fs::write(&bin_path, b"xyz").expect("write tampered binary");
        let mismatch = verify_runtime_against_manifest(&DesktopRunner::PpapiKiosk, &temp_root, &manifest);
        assert!(mismatch.installed);
        assert!(!mismatch.verified);
        assert!(mismatch.message.contains("SHA-256 mismatch"));

        let size_manifest = parse_runtime_manifest(&sample_manifest_json(
            "https://cdn.flasharcade.org/ppapi.zip",
            abc_sha,
            999,
            "ppapi-kiosk/flash-arcade-ppapi.exe",
        ))
        .expect("valid manifest");
        fs::write(&bin_path, b"abc").expect("restore valid bytes");
        let bad_size =
            verify_runtime_against_manifest(&DesktopRunner::PpapiKiosk, &temp_root, &size_manifest);
        assert!(bad_size.installed);
        assert!(!bad_size.verified);
        assert!(bad_size.message.contains("Size mismatch"));

        let all = inspect_all_runtimes_with_manifest(&temp_root, &manifest);
        assert_eq!(all.len(), 3);
        let _ = fs::remove_dir_all(&temp_root);
    }
}
