import {
  DEFAULT_TITLE_CATALOG,
  buildLauncherDeepLink,
  type CatalogTitleSummary,
  type LaunchResponse,
} from "@flash-arcade/shared";
import { useEffect, useMemo, useState } from "react";
import { App } from "../../web/src/App.js";
import { HubContext, useHub } from "../../web/src/HubContext.js";
import { createLauncherApi, initialHubUrl, nativeHost, normalizeHubUrl, saveHubUrl, type RuntimeStatus } from "./api.js";
import {
  derivePlaySubdomainSuffix,
  prepareDesktopLaunch,
  resolveSuffix,
  validateIssuedLaunch,
  type ValidatedDesktopLaunch,
} from "./launch-plan.js";

const desktopTitles = DEFAULT_TITLE_CATALOG.filter((t) => t.deliveryChannels.includes("Desktop"));

function PrivatePlan({ plan }: { plan: ValidatedDesktopLaunch }) {
  return (
    <details className="private-plan">
      <summary>Show private launch data</summary>
      <pre>{JSON.stringify({ deepLink: buildLauncherDeepLink(plan.payload), ...plan }, null, 2)}</pre>
    </details>
  );
}

export function LauncherApp() {
  const [hubUrl, setHubUrl] = useState(initialHubUrl);
  const api = useMemo(() => createLauncherApi(hubUrl), [hubUrl]);
  const suffix = import.meta.env.VITE_FA_PLAY_SUBDOMAIN_SUFFIX || derivePlaySubdomainSuffix(hubUrl);

  useEffect(() => {
    const tauriEvents = (
      globalThis.window as
        | (Window & {
            __TAURI__?: {
              event?: {
                listen: (
                  name: string,
                  cb: (ev: { payload: string }) => void,
                ) => Promise<() => void>;
              };
            };
          })
        | undefined
    )?.__TAURI__?.event;
    const host = nativeHost();
    if (!tauriEvents || !host) return;
    let active = true;
    let unlisten: (() => void) | undefined;
    void tauriEvents
      .listen("fa://deep-link", ({ payload }) => {
        if (!active || typeof payload !== "string") return;
        try {
          const playSubdomainSuffix = resolveSuffix(suffix, payload);
          prepareDesktopLaunch(payload, playSubdomainSuffix);
          void host.invoke("launch_desktop_title", { deepLink: payload, playSubdomainSuffix });
        } catch {
          // Reject malformed or untrusted deep links silently
        }
      })
      .then((fn) => {
        if (active) unlisten = fn;
        else fn();
      });
    return () => {
      active = false;
      unlisten?.();
    };
  }, [suffix]);

  async function launch(title: CatalogTitleSummary, ticket: LaunchResponse) {
    const playSubdomainSuffix = resolveSuffix(suffix, ticket.launchUrl);
    const plan = validateIssuedLaunch(title, ticket, playSubdomainSuffix);
    const deepLink = buildLauncherDeepLink(plan.payload);
    const host = nativeHost();
    if (host) {
      await host.invoke("launch_desktop_title", { deepLink, playSubdomainSuffix });
    } else {
      window.location.href = deepLink;
    }
    return (
      <>
        <p>
          {host ? "Sent to the Desktop Launcher." : "Allow your browser to open the Desktop Launcher."} Runner{" "}
          <code>{plan.spawnPlan.runner}</code> · Expires {new Date(ticket.expiresAt).toLocaleTimeString()}
        </p>
        <PrivatePlan plan={plan} />
      </>
    );
  }

  const launcher = {
    hubUrl,
    launch,
    tools: (refresh: () => Promise<void>) => (
      <LauncherTools
        hubUrl={hubUrl}
        suffix={suffix}
        refresh={refresh}
        connect={(url) => {
          saveHubUrl(url);
          setHubUrl(url);
        }}
      />
    ),
  };
  // Changing Hubs must also discard the previous Player's views and private ticket data.
  return (
    <HubContext.Provider key={hubUrl} value={{ api, launcher, hostMode: "desktop" }}>
      <App />
    </HubContext.Provider>
  );
}

interface ToolsProps {
  hubUrl: string;
  suffix: string;
  refresh: () => Promise<void>;
  connect: (url: string) => void;
}

function HubConnection({ hubUrl, suffix, refresh, connect }: ToolsProps) {
  const { api } = useHub();
  const [address, setAddress] = useState(hubUrl);
  const [status, setStatus] = useState<"checking" | "online" | "offline">("checking");
  const [error, setError] = useState("");

  useEffect(() => {
    let current = true;
    api.health().then(
      (health) => {
        if (current) setStatus(health.status === "ok" ? "online" : "offline");
      },
      () => {
        if (current) setStatus("offline");
      },
    );
    return () => {
      current = false;
    };
  }, [api]);

  async function checkConnection(value: string) {
    setError("");
    try {
      const url = normalizeHubUrl(value);
      const change = url !== hubUrl;
      setStatus("checking");
      const health = await (change ? createLauncherApi(url) : api).health();
      if (health.status !== "ok" || health.service !== "flash-arcade-api")
        throw new Error("No Flash Arcade Web Hub at this address.");
      if (change) connect(url);
      else await refresh();
      setStatus("online");
    } catch (err) {
      setStatus("offline");
      setError(err instanceof Error ? err.message : "Couldn’t reach the Web Hub.");
    }
  }

  return (
    <section className="panel connection">
      <h2>Hub connection</h2>
      <form
        aria-label="Hub connection"
        onSubmit={(e) => {
          e.preventDefault();
          void checkConnection(address);
        }}
      >
        <label htmlFor="hub-url-input">Hub API URL</label>
        <div className="connection-fields">
          <input
            type="url"
            id="hub-url-input"
            aria-label="Hub API URL"
            spellCheck={false}
            required
            value={address}
            onChange={(e) => {
              setAddress(e.target.value);
              setError("");
            }}
          />
          <button type="submit" disabled={status === "checking"}>
            Connect
          </button>
          <button
            type="button"
            disabled={status === "checking"}
            onClick={() => {
              setAddress(hubUrl);
              void checkConnection(hubUrl);
            }}
          >
            Refresh
          </button>
        </div>
      </form>
      <div className="connection-status small muted">
        <span className={`led status-${status}`} role="status">
          {status === "checking" ? "Checking Hub…" : status === "online" ? "Hub connected" : "Hub offline"}
        </span>
        <span>
          Title origins <code>*.{suffix}</code>
          {suffix === "play.localhost" && (
            <>
              {" "}
              or <code>*.play.flasharcade.local</code>
            </>
          )}
        </span>
      </div>
      {error && (
        <p role="alert" className="banner err">
          {error}
        </p>
      )}
    </section>
  );
}

const managedRunners = ["ppapi-kiosk", "flash-projector", "adobe-air"] as const;

function RuntimeDetails({ status }: { status: RuntimeStatus }) {
  // The host also permits unpinned binaries locally. Only a pinned check verifies integrity.
  const { installed, verified, expectedSha256, executable, message } = status;
  const checked = installed && Boolean(expectedSha256);
  return (
    <>
      <div className="runtime-indicators">
        <span className={`led status-${installed ? "online" : "offline"}`}>
          {installed ? "Installed" : "Not installed"}
        </span>
        <span className={`led status-${!checked ? "maintenance" : verified ? "online" : "offline"}`}>
          {!checked ? "SHA-256 unchecked" : verified ? "SHA-256 verified" : "Verification failed"}
        </span>
      </div>
      <code>{executable}</code>
      <p className="small muted">{message}</p>
    </>
  );
}

export function ClientRuntimes() {
  const host = nativeHost();
  const [statuses, setStatuses] = useState<RuntimeStatus[]>([]);
  const [refresh, setRefresh] = useState(0);
  const [checking, setChecking] = useState(Boolean(host));
  const [error, setError] = useState("");

  useEffect(() => {
    if (!host) return;
    let current = true;
    setChecking(true);
    setError("");
    host.invoke("inspect_runtimes").then(
      (result) => {
        if (!current) return;
        setStatuses(result);
        setChecking(false);
      },
      (err) => {
        if (!current) return;
        setStatuses([]);
        setError(err instanceof Error ? err.message : String(err));
        setChecking(false);
      },
    );
    return () => { current = false; };
  }, [host, refresh]);

  return (
    <section className="panel runtime-inspector" aria-label="Client Runtimes">
      <div className="toolbar">
        <h2>Client Runtimes</h2>
        <button type="button" disabled={!host || checking} onClick={() => setRefresh((n) => n + 1)}>
          {checking ? "Checking…" : "Refresh"}
        </button>
      </div>
      {!host && (
        <p className="muted">Browser preview. Open the Desktop App to check installations and SHA-256 hashes.</p>
      )}
      {error && <p className="banner err" role="alert">Couldn’t inspect runtimes. {error}</p>}
      <div aria-live="polite" aria-busy={checking}>
        {managedRunners.map((runner) => {
          const status = statuses.find((item) => item.runner === runner);
          return (
            <div className="runtime-row" key={runner}>
              <h3>{runner}</h3>
              {status ? <RuntimeDetails status={status} /> : (
                <span className="led status-maintenance">{checking ? "Checking…" : "Not inspected"}</span>
              )}
            </div>
          );
        })}
      </div>
    </section>
  );
}

function LauncherTools(props: ToolsProps) {
  const [deepLinkInput, setDeepLinkInput] = useState("");
  const [prepared, setPrepared] = useState<ValidatedDesktopLaunch | null>(null);
  const [error, setError] = useState<string | null>(null);

  function inspectDeepLink() {
    setError(null);
    try {
      const suffix = resolveSuffix(props.suffix, deepLinkInput);
      setPrepared(prepareDesktopLaunch(deepLinkInput, suffix));
    } catch (err) {
      setPrepared(null);
      setError(err instanceof Error ? err.message : "Invalid deep link");
    }
  }

  return (
    <main className="launcher-tools">
      <HubConnection {...props} />
      <ClientRuntimes />
      <section className="ticket-check panel" aria-label="Deep Link Inspector">
        <h2>Check a Launch Ticket</h2>
        <p className="muted">Check a Desktop link without redeeming its Launch Ticket.</p>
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
            <div className="toolbar">
              <h3>
                {desktopTitles.find((t) => t.slug === prepared.payload.titleSlug)?.name ??
                  prepared.payload.titleSlug}
              </h3>
              <span className="metadata">Link validated</span>
            </div>
            <p className="muted small">
              Title origin <code>{prepared.payload.origin}</code>
            </p>
            <div className="stub">
              <PrivatePlan plan={prepared} />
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
    </main>
  );
}
