# Bundled Android app, web download flows, and unified host modes

Flash Arcade serves three client environments from one shared account and **Friend** graph:

1. **Web Hub (`apps/web`, with optional PWA install):** The primary browser portal. Players launch Ruffle WASM and future HTML5 **Titles** (*Empires & Allies*, *Restaurant City*, *Wild Ones*) directly in the browser with zero installs.
2. **Desktop App (`apps/launcher`, Tauri v2 Windows installer `FlashArcade-Setup.exe`):** Reuses the Web Hub UI in `desktop` host mode and manages SHA-256-verified **Flash Player 32** (PPAPI kiosk / standalone Projector) and **Adobe AIR 51.1** runtimes so Windows PC players can play all 10 integrated **Titles**.
3. **Bundled Android App (`apps/android`, native APK `FlashArcade.apk`):** Reuses the same Flash Arcade account, Cross-Title **Friends**, and catalog UI in `android` host mode, launching **only** the **Titles** genuinely playable on Android:
   - **Built-in fullscreen landscape Ruffle WebView + optional touch controller overlay (`ruffle-webview`):** *Empires & Allies*, *Restaurant City*, *Wild Ones*.
   - **Native HARMAN Adobe AIR Android companion handoff (`adobe-air-android`):** *Ninja Saga* (`org.flasharcade.air.ninjasaga`) and *Backyard Monsters* (`org.flasharcade.air.bym`), invoked with single-use signed `flasharcade://` **Launch Tickets**.
   - **Explicitly blocked on Android (`desktop-only`):** *Social Empires*, *Social Wars*, *FarmVille*, *Pet Society*, and *Millionaire City* remain strictly Windows Desktop **Titles** because modern 64-bit Android has no Adobe Flash Player 32 PPAPI plugin and upstream Ruffle does not yet run those SWFs reliably.

## Logical Web Download Routing

On the Web Hub (`hostMode === "web"`), clicking **Desktop** or **Android** on any **Title** must never trap a visitor behind sign-in or silently trigger an unhandled `flasharcade://` link. Instead, the Hub routes to `/downloads?title=<slug>&channel=<Desktop|Android>` backed by `GET /api/config/public`, letting visitors:

- Download `FlashArcade-Setup.exe` or `FlashArcade.apk` (with published version and SHA-256 checksum) immediately—even while signed out, or
- Launch directly via `flasharcade://` if they already have the app installed.

## Considered Options

- **Android PWA only:** Works for the 3 Ruffle WASM **Titles**, but cannot run *Ninja Saga* or *Backyard Monsters* (which require native Adobe AIR on Android) and lacks native landscape orientation locking and Android package intent handoff.
- **Attempting to embed Windows Flash 32 inside Android:** Technically impossible on modern ARM64 Android without server-side cloud streaming (high recurring infrastructure cost).

## Consequences

- `TitleManifestSchema` and `CatalogTitleSummarySchema` declare `androidRunner` (`"none" | "ruffle-webview" | "adobe-air-android"`) alongside `desktopRunner`.
- `POST /api/auth/login` accepts `clientMode: "android-app"` (and `"desktop-launcher"`) for cross-origin Bearer sessions while keeping Web browser logins strictly `HttpOnly` cookie only.
- `GET /api/config/public` publishes the operator's Cloudflare Turnstile site key and Desktop/Android installer download URLs + SHA-256 hashes from environment variables so installers can be released via GitHub Actions (`.github/workflows/build-apps.yml`) and Cloudflare R2 without rebuilding the frontend.
