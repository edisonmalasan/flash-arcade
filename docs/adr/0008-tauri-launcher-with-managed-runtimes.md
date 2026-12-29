# Tauri v2 desktop launcher shell with managed per-title runtimes

Flash Arcade's non-Ruffle **Titles** require three distinct native **Client Runtimes**: an HTML+PPAPI Flash 32 browser host for **Titles** relying on JavaScript `ExternalInterface` or HTTPS shims (*Social Empires*, *Social Wars*, *FarmVille*, *Pet Society*, *Millionaire City*), standalone Flash Player 32 Projector for *Backyard Monsters*, and Adobe AIR 51.1 for *Ninja Saga*. We will build the **Flash Arcade Desktop Launcher** as a modern **Tauri v2** (Rust + TypeScript) shell targeting Windows 10/11 x64 first, which handles authentication, `flasharcade://` **Launch Tickets**, updates, and on-demand runtime downloads, then spawns an isolated, origin-locked **Client Runtime** per **Title**.

## Considered Options

- **All-in-one legacy Electron (v10/11) + bundled PepperFlash:** Simplifies embedding HTML+Flash **Titles** into one process, but runs the entire launcher UI and authentication flows inside an unpatched, EOL Chromium 85 engine.
- **No custom launcher (BYO FlashBrowser / standalone installers):** Eliminates launcher maintenance and runtime management, but creates steep setup friction for public **Players** and cannot transparently run Adobe AIR (*Ninja Saga*) or HTTPS Facebook shims (*Millionaire City*).

## Consequences

- Authentication tokens and launcher UI stay isolated inside modern WebView2/Rust rather than an EOL browser engine.
- The launcher must manage downloading, integrity-checking, and launching three distinct runtime artifacts from external asset storage.
- macOS and Linux desktop support are deferred until after Windows 10/11 x64 is proven.
