import { DEFAULT_TITLE_CATALOG } from "@flash-arcade/shared";
import { useState } from "react";
import { prepareDesktopLaunch, type ValidatedDesktopLaunch } from "./launch-plan.js";

export function LauncherApp() {
  const [deepLinkInput, setDeepLinkInput] = useState("");
  const [prepared, setPrepared] = useState<ValidatedDesktopLaunch | null>(null);
  const [error, setError] = useState<string | null>(null);

  const desktopTitles = DEFAULT_TITLE_CATALOG.filter((t) =>
    t.deliveryChannels.includes("Desktop"),
  );

  function inspectDeepLink() {
    setError(null);
    try {
      const plan = prepareDesktopLaunch(deepLinkInput, "play.flasharcade.local");
      setPrepared(plan);
    } catch (err) {
      setPrepared(null);
      setError(err instanceof Error ? err.message : "Invalid deep link");
    }
  }

  return (
    <main style={{ fontFamily: "system-ui, sans-serif", padding: 24, maxWidth: 820 }}>
      <h1>Flash Arcade Desktop Launcher (Tauri v2)</h1>
      <p>
        Manages SHA-256-verified native Client Runtimes (Electron-PPAPI Kiosk, Flash 32
        Projector, Adobe AIR 51.1) and handles <code>flasharcade://</code> Launch Tickets.
      </p>

      <section style={{ marginTop: 20 }}>
        <h2>Deep Link Test Harness</h2>
        <div style={{ display: "flex", gap: 8 }}>
          <input
            style={{ flex: 1, padding: 8 }}
            value={deepLinkInput}
            onChange={(e) => setDeepLinkInput(e.target.value)}
            placeholder="flasharcade://launch?title=social-empires&ticket=...&origin=https://social-empires.play.flasharcade.local&runner=ppapi-kiosk"
          />
          <button onClick={inspectDeepLink}>Validate Launch Ticket</button>
        </div>
        {error && <p style={{ color: "crimson" }}>{error}</p>}
        {prepared && (
          <pre style={{ background: "#111827", color: "#e5e7eb", padding: 12 }}>
            {JSON.stringify(prepared, null, 2)}
          </pre>
        )}
      </section>

      <section style={{ marginTop: 24 }}>
        <h2>Desktop-Supported Titles ({desktopTitles.length})</h2>
        <ul>
          {desktopTitles.map((t) => (
            <li key={t.slug}>
              <strong>{t.name}</strong> — Runner: <code>{t.desktopRunner}</code> ({t.clientRuntimes.join(", ")})
            </li>
          ))}
        </ul>
      </section>
    </main>
  );
}
