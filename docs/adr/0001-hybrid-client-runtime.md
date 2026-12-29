# Hybrid client runtime delivery

Most target Flash **Titles** cannot run reliably in browser-based Ruffle today (*Social Wars* hangs, *Backyard Monsters* panics `wgpu`, *Ninja Saga* requires Adobe AIR 51.1, and several others rely on Adobe Flash Player 32), whereas a few (*Empires & Allies*, *Restaurant City*, *Wild Ones*) do run in-browser with patched/pinned Ruffle builds. We will deliver **Titles** through a hybrid model: a single web hub for accounts, catalog, profiles, and **Friends** that plays Ruffle-viable and native HTML5 **Titles** directly in the browser, paired with a companion **Flash Arcade Desktop Launcher** for **Titles** requiring native Flash Player 32 or Adobe AIR.

## Considered Options

- **Browser-only (Ruffle + HTML5):** Lowest player friction, but drops or indefinitely blocks 7–9 of the 13 target **Titles**.
- **Desktop-launcher-only for all Flash Titles:** Avoids maintaining custom Ruffle forks, but forces every **Player** to install a desktop binary before trying even browser-playable **Titles**.

## Consequences

- Each **Title** in the catalog must declare its supported **Client Runtimes** and target device platforms (e.g., Web, Desktop, Mobile).
- The auth layer must support both browser sessions and short-lived handoff tokens (`flasharcade://` deep links or equivalent) for launching native **Client Runtimes**.
- Ruffle-hosted **Titles** that depend on custom forks (*Empires & Allies*, *Restaurant City*) require pinning and tracking per-**Title** Ruffle WASM builds until upstream Ruffle catches up.
