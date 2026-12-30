import {
  DEFAULT_TITLE_CATALOG,
  type CatalogTitleSummary,
  type PlayerPublic,
} from "@flash-arcade/shared";
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  createLauncherApi,
  invokeTauriCommand,
  isTauriNativeHost,
  LauncherApiError,
  normalizeHubUrl,
  type HubHealthResponse,
} from "./api.js";
import {
  derivePlaySubdomainSuffix,
  prepareDesktopLaunch,
  type ActiveDesktopRunner,
  type ValidatedDesktopLaunch,
} from "./launch-plan.js";

const STORAGE_HUB_KEY = "fa_launcher_hub_url";

interface ManagedRuntimeInfo {
  runner: ActiveDesktopRunner;
  label: string;
  runtimeVersion: string;
  executableRelPath: string;
  titlesUsing: string[];
}

const MANAGED_RUNTIMES: ManagedRuntimeInfo[] = [
  {
    runner: "ppapi-kiosk",
    label: "PPAPI Kiosk Runner",
    runtimeVersion: "Electron PPAPI + Flash Player 32.0.0.371",
    executableRelPath: "runtimes/ppapi-kiosk/flash-arcade-ppapi.exe",
    titlesUsing: [
      "Empires & Allies",
      "Social Empires",
      "Social Wars",
      "FarmVille",
      "Pet Society",
      "Restaurant City",
      "Millionaire City",
    ],
  },
  {
    runner: "flash-projector",
    label: "Flash Player 32 Projector",
    runtimeVersion: "Standalone Adobe Flash Player 32 SA",
    executableRelPath: "runtimes/flash-projector/flashplayer_32_sa.exe",
    titlesUsing: ["Backyard Monsters"],
  },
  {
    runner: "adobe-air",
    label: "Adobe AIR Runner",
    runtimeVersion: "Adobe AIR 51.1 Desktop Runtime",
    executableRelPath: "runtimes/adobe-air/fa-air-runner.exe",
    titlesUsing: ["Ninja Saga"],
  },
];

function fallbackDesktopCatalog(): CatalogTitleSummary[] {
  return DEFAULT_TITLE_CATALOG.map((entry) => ({
    slug: entry.slug,
    name: entry.name,
    description: entry.description,
    upstreamRepo: entry.upstreamRepo,
    license: entry.license,
    socialProjectionMode: entry.socialProjectionMode,
    tier: entry.tier,
    wave: entry.wave,
    deliveryChannels: entry.deliveryChannels,
    clientRuntimes: entry.clientRuntimes,
    desktopRunner: entry.desktopRunner,
    desiredAvailability: "Offline",
    effectiveAvailability: "Offline",
    healthStatus: "unknown",
    lastHealthCheckAt: null,
    integrated: entry.tier <= 2,
    adminGrantsSupported: entry.tier <= 2,
  }));
}

function getInitialHubUrl(): string {
  try {
    const saved = localStorage.getItem(STORAGE_HUB_KEY);
    if (saved) return normalizeHubUrl(saved);
  } catch {
    // ignore storage errors
  }
  return "http://localhost:8080";
}

export function LauncherApp() {
  const [hubUrl, setHubUrl] = useState<string>(getInitialHubUrl);
  const [hubInput, setHubInput] = useState<string>(getInitialHubUrl);
  const [hubHealth, setHubHealth] = useState<HubHealthResponse | null>(null);
  const [hubError, setHubError] = useState<string | null>(null);

  const [player, setPlayer] = useState<PlayerPublic | null>(null);
  const [identifier, setIdentifier] = useState("");
  const [password, setPassword] = useState("");
  const [authBusy, setAuthBusy] = useState(false);

  const [titles, setTitles] = useState<CatalogTitleSummary[]>(fallbackDesktopCatalog);
  const [filterMode, setFilterMode] = useState<"all" | "online">("all");
  const [search, setSearch] = useState("");

  const [launchingSlug, setLaunchingSlug] = useState<string | null>(null);
  const [activeLaunch, setActiveLaunch] = useState<{
    titleName: string;
    deepLink: string;
    validated: ValidatedDesktopLaunch;
    mode: "tauri" | "preview";
    expiresAt: string;
  } | null>(null);

  const [deepLinkInput, setDeepLinkInput] = useState("");
  const [prepared, setPrepared] = useState<ValidatedDesktopLaunch | null>(null);
  const [banner, setBanner] = useState<{ tone: "ok" | "err"; text: string } | null>(null);

  const playSuffix = useMemo(() => derivePlaySubdomainSuffix(hubUrl), [hubUrl]);
  const api = useMemo(() => createLauncherApi(hubUrl), [hubUrl]);
  const nativeTauri = isTauriNativeHost();

  const syncFromHub = useCallback(async () => {
    setHubError(null);
    try {
      const [health, catalog] = await Promise.all([api.health(), api.listTitles()]);
      setHubHealth(health);
      setTitles(catalog.titles);
      try {
        const meRes = await api.me();
        setPlayer(meRes.player);
      } catch (err) {
        if (err instanceof LauncherApiError && err.status === 401) {
          setPlayer(null);
        }
      }
    } catch (err) {
      setHubHealth(null);
      setHubError(err instanceof Error ? err.message : "Could not reach Flash Arcade Hub API.");
    }
  }, [api]);

  useEffect(() => {
    void syncFromHub();
  }, [syncFromHub]);

  const desktopTitles = useMemo(() => {
    const q = search.trim().toLowerCase();
    return titles
      .filter((t) => t.deliveryChannels.includes("Desktop"))
      .filter((t) => (filterMode === "online" ? t.effectiveAvailability === "Online" : true))
      .filter((t) => (!q ? true : t.name.toLowerCase().includes(q) || t.slug.includes(q)));
  }, [titles, filterMode, search]);

  const onlineDesktopCount = useMemo(
    () =>
      titles.filter(
        (t) => t.deliveryChannels.includes("Desktop") && t.effectiveAvailability === "Online",
      ).length,
    [titles],
  );

  function applyHubUrl(e: React.FormEvent) {
    e.preventDefault();
    const next = normalizeHubUrl(hubInput);
    setHubUrl(next);
    setHubInput(next);
    try {
      localStorage.setItem(STORAGE_HUB_KEY, next);
    } catch {
      // ignore
    }
    setBanner({ tone: "ok", text: `Switched Hub endpoint to ${next}.` });
  }

  async function handleSignIn(e: React.FormEvent) {
    e.preventDefault();
    setAuthBusy(true);
    setBanner(null);
    try {
      const res = await api.login(identifier, password);
      setPlayer(res.player);
      setPassword("");
      setBanner({ tone: "ok", text: `Signed in as ${res.player.username} (${res.player.role}).` });
    } catch (err) {
      setBanner({
        tone: "err",
        text: err instanceof Error ? err.message : "Sign-in failed.",
      });
    } finally {
      setAuthBusy(false);
    }
  }

  async function handleSignOut() {
    setBanner(null);
    try {
      await api.logout();
    } catch {
      // ignore
    }
    setPlayer(null);
    setActiveLaunch(null);
    setBanner({ tone: "ok", text: "Signed out of Flash Arcade." });
  }

  async function handleLaunchTitle(title: CatalogTitleSummary) {
    if (!player) {
      setBanner({ tone: "err", text: "Sign in to issue a single-use Desktop Launch Ticket." });
      return;
    }
    setLaunchingSlug(title.slug);
    setBanner(null);
    try {
      const issued = await api.issueDesktopLaunch(title.slug);
      const validated = prepareDesktopLaunch(issued.launchUrl, playSuffix);
      setDeepLinkInput(issued.launchUrl);
      setPrepared(validated);

      let mode: "tauri" | "preview" = "preview";
      if (nativeTauri) {
        await invokeTauriCommand("launch_desktop_title", {
          deepLink: issued.launchUrl,
          playSubdomainSuffix: playSuffix,
        });
        mode = "tauri";
      }

      setActiveLaunch({
        titleName: title.name,
        deepLink: issued.launchUrl,
        validated,
        mode,
        expiresAt: issued.expiresAt,
      });
      setBanner({
        tone: "ok",
        text:
          mode === "tauri"
            ? `Launched ${title.name} via ${validated.spawnPlan.runner}.`
            : `Issued verified Desktop Launch Ticket for ${title.name} (${validated.spawnPlan.runner}).`,
      });
    } catch (err) {
      setBanner({
        tone: "err",
        text: err instanceof Error ? err.message : "Failed to issue Desktop Launch Ticket.",
      });
    } finally {
      setLaunchingSlug(null);
    }
  }

  function inspectDeepLink(e: React.FormEvent) {
    e.preventDefault();
    setBanner(null);
    try {
      const plan = prepareDesktopLaunch(deepLinkInput, playSuffix);
      setPrepared(plan);
      setBanner({
        tone: "ok",
        text: `Validated flasharcade:// Launch Ticket for ${plan.payload.titleSlug} (${plan.spawnPlan.runner}).`,
      });
    } catch (err) {
      setPrepared(null);
      setBanner({
        tone: "err",
        text: err instanceof Error ? err.message : "Invalid deep link.",
      });
    }
  }

  return (
    <main className="launcher-shell">
      <header className="launcher-header">
        <div className="launcher-brand-group">
          <span className="brand">
            Flash <span>Arcade</span>
          </span>
          <span className="plate">{nativeTauri ? "Tauri v2 Native" : "Desktop Companion"}</span>
        </div>

        <div className="launcher-status-group">
          <span className={`pill ${hubHealth ? "online" : "offline"}`}>
            <span className="led" />
            {hubHealth
              ? `Hub Connected${hubHealth.storageBackend ? ` · ${hubHealth.storageBackend}` : ""}`
              : "Hub Offline"}
          </span>
          {player ? (
            <div className="player-chip">
              <strong>{player.username}</strong>
              <span className="plate">{player.role}</span>
              <button type="button" className="ghost-btn" onClick={handleSignOut}>
                Sign out
              </button>
            </div>
          ) : (
            <span className="small muted">Not signed in</span>
          )}
        </div>
      </header>

      <section className="hero-strip">
        <div>
          <h1>Desktop Launcher</h1>
          <p className="muted">
            Sign in with your Flash Arcade account, browse Desktop Titles, issue single-use{" "}
            <code>flasharcade://</code> Launch Tickets, and launch SHA-256-verified Flash 32 / Adobe AIR
            Client Runtimes.
          </p>
        </div>

        <form className="hub-form" onSubmit={applyHubUrl} aria-label="Hub connection">
          <label className="small muted" htmlFor="hub-url-input">
            Hub API URL
          </label>
          <div className="inline-row">
            <input
              id="hub-url-input"
              aria-label="Hub API URL"
              value={hubInput}
              onChange={(e) => setHubInput(e.target.value)}
              placeholder="http://localhost:8080"
              spellCheck={false}
            />
            <button type="submit" className="ghost-btn">
              Connect
            </button>
            <button type="button" className="ghost-btn" onClick={() => void syncFromHub()}>
              Refresh
            </button>
          </div>
          <span className="small muted">
            Allowed Title origin suffix: <code>*.{playSuffix}</code>
          </span>
        </form>
      </section>

      {hubError && (
        <p className="banner err" role="alert">
          Hub connection error: {hubError}
        </p>
      )}
      {banner && (
        <p className={`banner ${banner.tone}`} role={banner.tone === "err" ? "alert" : "status"}>
          {banner.text}
        </p>
      )}

      {!player && (
        <section className="panel" aria-label="Player sign in">
          <h2>Sign In to Launch Desktop Titles</h2>
          <p className="small muted">
            Authenticate against <code>{hubUrl}</code> using your verified Flash Arcade Player account.
          </p>
          <form className="auth-form" onSubmit={handleSignIn}>
            <input
              aria-label="Username or email"
              placeholder="Username or email (e.g., player_one)"
              value={identifier}
              onChange={(e) => setIdentifier(e.target.value)}
              autoComplete="username"
              required
            />
            <input
              aria-label="Password"
              type="password"
              placeholder="Password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              autoComplete="current-password"
              required
            />
            <button type="submit" className="primary-btn" disabled={authBusy || !hubHealth}>
              {authBusy ? "Signing in…" : "Sign in"}
            </button>
          </form>
        </section>
      )}

      {activeLaunch && (
        <section className="panel launch-console" aria-label="Active Launch Plan">
          <div className="row-between">
            <div>
              <h2>Ready to Launch · {activeLaunch.titleName}</h2>
              <p className="small muted">
                Single-use Launch Ticket verified for <code>{activeLaunch.validated.payload.origin}</code>{" "}
                (expires {new Date(activeLaunch.expiresAt).toLocaleTimeString()}).
              </p>
            </div>
            <span className="plate">{activeLaunch.validated.spawnPlan.runner}</span>
          </div>
          <div className="launch-grid">
            <div>
              <span className="small muted">Runner Executable</span>
              <pre>{activeLaunch.validated.spawnPlan.executable}</pre>
            </div>
            <div>
              <span className="small muted">Origin-Locked Runner Arguments</span>
              <pre>{activeLaunch.validated.spawnPlan.args.join("\n")}</pre>
            </div>
          </div>
          <details>
            <summary>Inspect deep link &amp; redeem URL</summary>
            <pre>{`Deep link: ${activeLaunch.deepLink}\nRedeem URL: ${activeLaunch.validated.redeemUrl}`}</pre>
          </details>
        </section>
      )}

      <section aria-label="Desktop Title Catalog">
        <div className="catalog-bar">
          <div>
            <h2>
              Desktop Cabinets{" "}
              <span className="number">
                {onlineDesktopCount} / {titles.filter((t) => t.deliveryChannels.includes("Desktop")).length} Online
              </span>
            </h2>
          </div>
          <div className="inline-row">
            <input
              aria-label="Filter Desktop Titles"
              placeholder="Filter Titles…"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
            <button
              type="button"
              className={filterMode === "all" ? "primary-btn" : "ghost-btn"}
              onClick={() => setFilterMode("all")}
            >
              All
            </button>
            <button
              type="button"
              className={filterMode === "online" ? "primary-btn" : "ghost-btn"}
              onClick={() => setFilterMode("online")}
            >
              Online Only
            </button>
          </div>
        </div>

        <ul className="cabinet-list">
          {desktopTitles.map((title) => {
            const isOnline = title.effectiveAvailability === "Online";
            const isMaintenance = title.effectiveAvailability === "Maintenance";
            const canLaunch =
              Boolean(player) &&
              Boolean(hubHealth) &&
              (isOnline || (isMaintenance && (player?.role === "Admin" || player?.role === "Moderator")));
            return (
              <li key={title.slug} data-title={title.slug} className="cabinet-item">
                <div className="row-between">
                  <strong>{title.name}</strong>
                  <span
                    className={`pill ${
                      isOnline ? "online" : isMaintenance ? "maintenance" : "offline"
                    }`}
                  >
                    <span className="led" />
                    {title.effectiveAvailability}
                  </span>
                </div>
                <p className="small muted">{title.description}</p>
                <div className="meta-row">
                  <span className="plate">{title.clientRuntimes.join(" / ")}</span>
                  <code>{title.desktopRunner}</code>
                </div>
                <button
                  type="button"
                  className={canLaunch ? "primary-btn" : "ghost-btn"}
                  disabled={!canLaunch || launchingSlug === title.slug}
                  onClick={() => void handleLaunchTitle(title)}
                >
                  {launchingSlug === title.slug
                    ? "Issuing Ticket…"
                    : !player
                      ? "Sign in to Launch"
                      : isOnline
                        ? "Launch Desktop"
                        : isMaintenance && canLaunch
                          ? "Staff Launch (Maintenance)"
                          : `Title ${title.effectiveAvailability}`}
                </button>
              </li>
            );
          })}
        </ul>
      </section>

      <section className="panel" aria-label="Managed Client Runtimes">
        <h2>Managed Client Runtimes</h2>
        <p className="small muted">
          External Flash Player 32 and Adobe AIR 51.1 binaries stay outside Git (ADR 0003 &amp; ADR 0012).
          Stage your local archive with <code>pnpm assets:provision all --from &lt;archive&gt;</code>.
        </p>
        <div className="runtime-grid">
          {MANAGED_RUNTIMES.map((rt) => (
            <article key={rt.runner} className="runtime-card">
              <div className="row-between">
                <strong>{rt.label}</strong>
                <code>{rt.runner}</code>
              </div>
              <p className="small muted">{rt.runtimeVersion}</p>
              <code className="path-code">{rt.executableRelPath}</code>
              <p className="small muted">Titles: {rt.titlesUsing.join(", ")}</p>
            </article>
          ))}
        </div>
      </section>

      <section className="panel" aria-label="Deep Link Inspector">
        <h2>Deep Link Test Harness</h2>
        <p className="small muted">
          Validate any <code>flasharcade://launch</code> URI against <code>*.{playSuffix}</code> and
          inspect its origin-locked spawn plan without redeeming the ticket.
        </p>
        <form className="inline-row" onSubmit={inspectDeepLink}>
          <input
            aria-label="Desktop deep link"
            autoComplete="off"
            spellCheck={false}
            value={deepLinkInput}
            onChange={(e) => {
              setDeepLinkInput(e.target.value);
              setPrepared(null);
            }}
            placeholder={`flasharcade://launch?title=social-empires&ticket=…&origin=http%3A%2F%2Fsocial-empires.${playSuffix}%3A8080&runner=ppapi-kiosk`}
            required
          />
          <button type="submit" className="primary-btn">
            Validate Launch Ticket
          </button>
        </form>
        {prepared && (
          <div className="banner ok" role="status">
            <strong>
              Link validated · {prepared.payload.titleSlug} ({prepared.spawnPlan.runner})
            </strong>
            <p>
              <code>{prepared.payload.origin}</code>
            </p>
            <details>
              <summary>Show private launch plan</summary>
              <pre>{JSON.stringify(prepared, null, 2)}</pre>
            </details>
          </div>
        )}
      </section>
    </main>
  );
}
