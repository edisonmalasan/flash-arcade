# Electron-PPAPI kiosk runner and self-hosted runtime distribution

Five desktop **Titles** (*Social Empires*, *Social Wars*, *FarmVille*, *Pet Society*, and *Millionaire City*) require an HTML host with PPAPI Flash 32.0.0.371 for JavaScript `ExternalInterface` hooks (and *Millionaire City* additionally requires intercepting `graph.facebook.com` / `api.facebook.com` HTTPS requests), while the Tauri v2 launcher itself must stay isolated from EOL browser engines. We will spawn a dedicated, minimal Electron-PPAPI kiosk runner pinned to Flash 32.0.0.371—stripped of navigation chrome/DevTools and origin-locked to `*.play.<domain>`—and host all native runtime bundles (PPAPI runner, Flash 32 Projector, Adobe AIR 51.1) on Flash Arcade's own R2/CDN verified by SHA-256 manifests alongside Tauri Ed25519-signed auto-updates, shipping unsigned Windows installers in v0.2 and deferring paid Windows code signing until post-v0 adoption justifies it.

## Considered Options

- **Portable Chromium 82 in `--app` mode:** Avoids maintaining a minimal Electron wrapper, but lacks programmatic `webRequest` interception needed for *Millionaire City*'s Facebook HTTPS shim and exposes full Chromium shortcuts and flags.
- **Download Flash/AIR binaries directly from third-party mirrors (Archive.org / Harman):** Avoids hosting Adobe runtime binaries on our CDN, at the cost of slow or broken player onboarding when third-party mirrors throttle or drop links.
- **Paid Windows code-signing certificate from day one (v0.2):** Eliminates initial SmartScreen prompts immediately, at recurring certificate cost before launch demand is proven.

## Consequences

- One locked-down PPAPI runner handles all five HTML+Flash **Titles** cleanly without exposing general web browsing or platform credentials to an EOL Chromium engine.
- Initial v0.2 Windows users will see SmartScreen warnings on installer download and require clear verification documentation until code signing is added post-v0.
- All runtime downloads and launcher updates remain cryptographically verified (SHA-256 manifests + Tauri Ed25519 keys) from day one.
