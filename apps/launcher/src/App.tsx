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

        <span className="plate">Desktop Launcher</span>
      </header>
      <section className="ticket-check panel">
        <div className="arena-pattern">
          <h1>Check a Launch Ticket</h1>
        </div>
        <p className="muted">
          Open Desktop Titles from the Arcade Floor. To check a link without redeeming its Launch Ticket,
          paste it here.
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
          <div className="receipt" role="status">
            <span className="plate">Link validated</span>
            <h2>
              {desktopTitles.find((t) => t.slug === prepared.payload.titleSlug)?.name ??
                prepared.payload.titleSlug}
            </h2>
            <p className="muted small">
              Title origin <code>{prepared.payload.origin}</code>
            </p>
            <div className="stub">
              <details>
                <summary>Show private launch data</summary>
                <pre>{JSON.stringify(prepared, null, 2)}</pre>
              </details>
            </div>
          </div>
        )}
      </section>

      <section className="runners">
        <h2>
          Desktop Titles <span className="number">{desktopTitles.length}</span>
        </h2>
        <table>
          <thead>
            <tr>
              <th>Title</th>
              <th>Client Runtime</th>
              <th>Runner</th>
            </tr>
          </thead>
          <tbody>
            {desktopTitles.map((t) => (
              <tr key={t.slug} aria-current={prepared?.payload.titleSlug === t.slug ? "true" : undefined}>
                <th scope="row">
                  <span className="number">
                    {String(DEFAULT_TITLE_CATALOG.indexOf(t) + 1).padStart(2, "0")}
                  </span>
                  {t.name}
                </th>
                <td>{t.clientRuntimes.join(" / ")}</td>
                <td>
                  <code>{t.desktopRunner}</code>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
      <footer className="small muted">Tauri v2 · Client Runtime verification with SHA-256</footer>
    </main>
  );
}
