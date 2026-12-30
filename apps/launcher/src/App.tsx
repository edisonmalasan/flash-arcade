import { DEFAULT_TITLE_CATALOG } from "@flash-arcade/shared";
import { useState } from "react";
import { prepareDesktopLaunch, type ValidatedDesktopLaunch } from "./launch-plan.js";

export function LauncherApp() {
  const [deepLinkInput, setDeepLinkInput] = useState("");
  const [prepared, setPrepared] = useState<ValidatedDesktopLaunch | null>(null);
  const [error, setError] = useState<string | null>(null);

  const desktopTitles = DEFAULT_TITLE_CATALOG.filter((t) => t.deliveryChannels.includes("Desktop"));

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
    <main>
      <header>
        <span className="brand">
          Flash <span>Arcade</span>
        </span>
        <span className="plate">Tauri v2</span>
      </header>
      <h1>Desktop Launcher</h1>
      <p className="muted">
        Open Desktop Titles from the Arcade Floor. The launcher handles <code>flasharcade://</code> Launch
        Tickets and manages SHA-256-verified Client Runtimes.
      </p>

      <section className="panel">
        <h2>Deep Link Test Harness</h2>
        <p className="small muted">
          Check a link’s format and Title origin locally without redeeming the Launch Ticket.
        </p>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            inspectDeepLink();
          }}
        >
          <input
            aria-label="Desktop deep link"
            autoComplete="off"
            spellCheck={false}
            value={deepLinkInput}
            onChange={(e) => {
              setDeepLinkInput(e.target.value);
              setPrepared(null);
              setError(null);
            }}
            placeholder="flasharcade://launch?title=…"
            required
          />
          <button className="primary-btn">Validate Launch Ticket</button>
        </form>
        {error && (
          <p className="banner err" role="alert">
            {error}
          </p>
        )}
        {prepared && (
          <div className="banner ok" role="status">
            <strong>Link validated · {prepared.payload.titleSlug}</strong>
            <p>
              <code>{prepared.payload.origin}</code>
            </p>
            <details>
              <summary>Show private launch data</summary>
              <pre>{JSON.stringify(prepared, null, 2)}</pre>
            </details>
          </div>
        )}
      </section>

      <section>
        <h2>
          Desktop Titles <span className="number">{desktopTitles.length}</span>
        </h2>
        <ul>
          {desktopTitles.map((t) => (
            <li key={t.slug} data-title={t.slug}>
              <strong>{t.name}</strong>
              <span className="small muted">{t.clientRuntimes.join(" / ")}</span>
              <code>{t.desktopRunner}</code>
            </li>
          ))}
        </ul>
      </section>
    </main>
  );
}
