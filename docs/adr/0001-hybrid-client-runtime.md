# Hybrid client runtime delivery

Flash Arcade delivers all **Titles** through a hybrid model matching proven community portals: a single web hub for accounts, catalog, profiles, and **Friends** that plays Ruffle-viable Flash **Titles** and clean-room `Native HTML5` **Titles** directly in the browser (and Android WebView), paired with the companion **Flash Arcade Desktop Launcher** (`FlashArcade-Setup.exe`) and native Android Adobe AIR companions for **Titles** that still require Adobe Flash Player 32 or Adobe AIR 51.1.

Empirical verification against self-hosted Ruffle WASM (`nightly-2026-12-30`, served at `/_fa/ruffle/` on every `*.play.<domain>` origin) confirmed that **7 of 10 classic Flash Titles** boot, authenticate, communicate with their backend **Emulators**, and play cleanly directly in modern browsers and Android WebView:
- **Empires & Allies**, **Restaurant City**, **Wild Ones** (pinned/custom Ruffle builds)
- **Pet Society**, **Millionaire City** (via Ruffle `urlRewriteRules` for `/_fb_shim/`), **Social Empires**, and **Social Wars** (`ruffle#24594` resolved in 2026-12-30)

Three classic **Titles** remain on managed native runtimes after live empirical verification:
- **FarmVille** — hits an AVM2 `Error dispatching event "complete": RustError("Error: Invalid object")` stall in Ruffle 2026-12-30; delivered via Desktop **Flash Player 32** (`ppapi-kiosk`).
- **Backyard Monsters** — upstream `ruffle#22654` wgpu crash remains open; delivered via Desktop **Flash Player 32** (`flash-projector`) and Android **Adobe AIR 51.1**.
- **Ninja Saga** — SWF v51 AIR application (`NinjaSage.swf`); delivered via Desktop and Android **Adobe AIR 51.1**.

## Considered Options

- **Browser-only (Ruffle + HTML5):** Lowest player friction, but drops *FarmVille*, *Backyard Monsters*, and *Ninja Saga*.
- **Desktop-launcher-only for all Flash Titles:** Forces every **Player** to install a desktop binary before trying the 10 browser-playable **Titles**.
- **Server-side cloud video streaming:** Prohibitive GPU/bandwidth cost and input latency compared to client-side Ruffle WASM + local Desktop runtimes.

## Consequences

- Each **Title** in the catalog declares its empirically verified **Client Runtimes** and **Delivery Channels** (`Web`, `Desktop`, `Android`).
- Dual-mode Flash HTML hosts prefer native Flash Player 32 PPAPI when running inside `ppapi-kiosk` and automatically load self-hosted Ruffle WASM (`/_fa/ruffle/ruffle.js`) in standard browsers and Android WebView.
- The auth layer supports both browser sessions and short-lived handoff tokens (`flasharcade://` deep links) for launching native **Client Runtimes**.
- Ruffle-hosted **Titles** pin verified Ruffle builds (shared `/_fa/ruffle/` nightly or per-Title pinned builds for *Empires & Allies* / *Restaurant City* / *Wild Ones*) outside Git per ADR 0003.
