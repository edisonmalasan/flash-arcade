pub mod deep_link;
pub mod runtime;
pub mod sha256;

#[cfg(test)]
mod tests {
    use std::path::Path;

    use crate::deep_link::{parse_deep_link, DesktopRunner};
    use crate::runtime::build_spawn_plan;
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
        assert!(!verify_sha256(b"abcd", "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"));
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
}
