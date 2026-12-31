# Bundled Android app, web download flows, and unified host modes

Flash Arcade shares one account and Friend graph across three clients. The [catalog](../title-catalog.md) contains 13 playable Titles, comprising 10 Flash/AIR integrations and 3 clean-room Native HTML5 games.

1. **Web Hub** (`apps/web`, optional PWA) opens ten games in the same tab at `/play/:slug`. The Web Play Shell embeds the Title origin and displays the Versus Select motion loader. Ruffle hosts disable their own splash screen.
2. **Desktop App** (`apps/launcher`, Tauri v2 Windows installer `FlashArcade-Setup.exe`) reuses the Hub in desktop mode. Nine Titles have native runners. The Client Runtimes panel reports installation and manifest verification for Flash Player 32 PPAPI, Flash Projector and Adobe AIR 51.1.
3. **Bundled Android App** (`apps/android`, `FlashArcade.apk`) supports 12 of 13 Titles. The floor defaults to playable games and offers an All Titles filter.
   - **Landscape WebView** (`ruffle-webview`) hosts ten games with optional touch controls. Empires & Allies, Social Empires, Social Wars, Pet Society, Restaurant City, Millionaire City and Wild Ones use Ruffle. Torque Yard (`car-town`), Tetris Battle and Neon Nights Club show the Native HTML5 badge and run directly in the WebView.
   - **Native HARMAN Adobe AIR Android companion handoff (`adobe-air-android`):** *Ninja Saga* (`org.flasharcade.air.ninjasaga`) and *Backyard Monsters* (`org.flasharcade.air.bym`), invoked with single-use signed `flasharcade://` **Launch Tickets**.
   - **PC Desktop Only** (`desktop-only`) applies only to FarmVille, which requires the Windows Flash Player 32 PPAPI runner.

Android validates a new single-use Launch Ticket on every WebView launch and reload. Its loading overlay waits for `fa:ready` from the current frame, matching the Title origin and slug, with a 12-second fallback. Confirming Exit requests Title Session revocation before returning to the floor. A separate signed-in action resets a Game Save after confirmation.

The Web Hub provides the shared account controls. See the [operator runbook](../operator-runbook.md) for Account Recovery, Player Moderation and Admin Level Configuration (`mode: "set"`).

## Logical Web Download Routing

On the Web Hub (`hostMode === "web"`), clicking **Desktop** or **Android** on any **Title** must never trap a visitor behind sign-in or silently trigger an unhandled `flasharcade://` link. Instead, the Hub routes to `/downloads?title=<slug>&channel=<Desktop|Android>` backed by `GET /api/config/public`, letting visitors:

- Download `FlashArcade-Setup.exe` or `FlashArcade.apk` (with published version and SHA-256 checksum) immediately—even while signed out, or
- Launch directly via `flasharcade://` if they already have the app installed.

## Considered Options

- **Android PWA only** covers seven Ruffle and three Native HTML5 games. Ninja Saga and Backyard Monsters require separate AIR packages and a native handoff.
- **Attempting to embed Windows Flash 32 inside Android:** Technically impossible on modern ARM64 Android without server-side cloud streaming (high recurring infrastructure cost).

## Consequences

- `TitleManifestSchema` and `CatalogTitleSummarySchema` declare `androidRunner` (`"none" | "ruffle-webview" | "adobe-air-android"`) alongside `desktopRunner`.
- `POST /api/auth/login` accepts `clientMode: "android-app"` (and `"desktop-launcher"`) for cross-origin Bearer sessions while keeping Web browser logins strictly `HttpOnly` cookie only.
- `GET /api/config/public` publishes the operator's Cloudflare Turnstile site key and Desktop/Android installer download URLs + SHA-256 hashes from environment variables so installers can be released via GitHub Actions (`.github/workflows/build-apps.yml`) and Cloudflare R2 without rebuilding the frontend.
