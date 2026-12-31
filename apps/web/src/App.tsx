import {
  DEFAULT_TITLE_CATALOG,
  type CatalogTitleSummary,
  type FriendsOverview,
  type PlayerPublic,
} from "@flash-arcade/shared";
import { useEffect, useRef, useState } from "react";
import { useHub } from "./HubContext.js";
import { AdminPanel } from "./components/AdminPanel.js";
import { ArcadeFloor } from "./components/ArcadeFloor.js";
import { Icon } from "./components/Icon.js";
import { CheckIn, Friends, Profile, type AuthMode } from "./components/PlayerViews.js";

import type { PublicConfigResponse } from "./api.js";
import { Downloads } from "./components/Downloads.js";
import { PlayShell } from "./components/PlayShell.js";
import { readRoute, routePath, tabs, type ReturnTo, type Route, type Tab } from "./routes.js";

const offlineTitles: CatalogTitleSummary[] = DEFAULT_TITLE_CATALOG.map((title) => ({
  ...title,
  desiredAvailability: "Offline",
  effectiveAvailability: "Offline",
  healthStatus: "unknown",
  integrated: false,
  lastHealthCheckAt: null,
  adminGrantsSupported: false,
}));

const pageHeadings = {
  downloads: "Get Apps",
  friends: "Cross-Title Friends",
  profile: "Profile",
  admin: "Admin operations",
  launcher: "Launcher settings",
};
const authHeadings: Record<AuthMode, string> = {
  login: "Sign in", signup: "Register", verify: "Verify email",
  "forgot-password": "Forgot password?", "reset-password": "Reset password",
  "resend-verification": "Resend verification",
};

export function App() {
  const { api: hubApi, hostMode, bridge } = useHub();
  const [config, setConfig] = useState<PublicConfigResponse | null>();
  const [sessionReady, setSessionReady] = useState(false);
  const [titles, setTitles] = useState<CatalogTitleSummary[] | null>(null);
  const [offline, setOffline] = useState(false);
  const [selectedSlug, setSelectedSlug] = useState<string>();
  // Clear private launch feedback on sign-out. Restoring a session shouldn't replay the arena.
  const [floorKey, setFloorKey] = useState(0);
  const [player, setPlayer] = useState<PlayerPublic | null>(null);
  const [friends, setFriends] = useState<FriendsOverview | null>(null);
  const [notice, setNotice] = useState<{ message: string; error: boolean } | null>(null);
  const currentRoute = () => readRoute(location, hostMode, globalThis.history?.state?.returnTo);
  const [route, setRoute] = useState<Route>(currentRoute);
  const { tab } = route;
  const heading =
    route.tab === "auth"
      ? authHeadings[route.mode]
      : route.tab === "floor" || route.tab === "play"
        ? null
        : pageHeadings[route.tab];

  const page = useRef<HTMLDivElement>(null);
  const navigation = useRef<HTMLDivElement>(null);
  const playBackGuardRef = useRef<(() => boolean) | null>(null);
  const [compact, setCompact] = useState(() => matchMedia("(max-width: 800px)").matches);
  useEffect(() => {
    const media = matchMedia("(max-width: 800px)");
    const change = () => setCompact(media.matches);
    media.addEventListener("change", change);
    return () => media.removeEventListener("change", change);
  }, []);
  useEffect(() => {
    const suffix = hostMode === "desktop" ? " · Flash Arcade Desktop Launcher" : " · Flash Arcade";
    if (route.tab === "play") {
      const activeTitle = titles?.find((t) => t.slug === route.slug);
      document.title = (activeTitle?.name ?? route.slug) + suffix;
      return;
    }
    const name = route.tab === "auth" ? authHeadings[route.mode] : tabs[route.tab];
    document.title = name + suffix;
  }, [route, hostMode, titles]);

  useEffect(() => {
    function restore() {
      if (playBackGuardRef.current?.()) {
        return;
      }
      if (navigation.current?.matches(":popover-open")) navigation.current.hidePopover();
      setRoute(readRoute(location, hostMode, history.state?.returnTo));
      setNotice(null);
    }
    window.addEventListener("popstate", restore);
    return () => window.removeEventListener("popstate", restore);
  }, [hostMode]);

  function notify(message: string | null, error = false) {
    setNotice(message ? { message, error } : null);
  }

  function navigate(next: Route, replace = false) {
    if (navigation.current?.matches(":popover-open")) navigation.current.hidePopover();
    const path = routePath(next);
    const state = next.tab === "auth" ? {returnTo: next.returnTo} : null;
    if (location.protocol !== "about:" && location.protocol !== "file:") {
      if (replace || path === location.pathname + location.search + location.hash) history.replaceState(state, "", path);
      else history.pushState(state, "", path);
    }
    setRoute(next);
    notify(null);
    page.current?.focus({ preventScroll: true });
    window.scrollTo(0, 0);
  }

  function checkIn(mode: AuthMode, message?: string, returnTo?: ReturnTo) {
    const destination = returnTo ?? (route.tab === "auth" ? route.returnTo : route.tab === "downloads" ? { tab: "downloads", target: route.target } as const : undefined);
    const replaceToken = route.tab === "auth" && (route.mode === "verify" || route.mode === "reset-password");
    navigate({ tab: "auth", mode, returnTo: destination }, replaceToken);
    if (message) notify(message);
  }

  function visit(next: Tab) {
    if ((next === "profile" || next === "admin") && !player) {
      checkIn("login", next === "profile" ? "Sign in to view your Player profile." : "Sign in to access Admin operations.", { tab: next });
    } else navigate({ tab: next });
  }

  function signedIn(player: PlayerPublic) {
    setPlayer(player);
    const next = route.tab === "auth" ? route.returnTo : undefined;
    if (next?.tab === "play" && hostMode === "web") {
      navigate({ tab: "play", slug: next.slug }, true);
    } else if (next?.tab === "downloads" && next.open === "Web" && next.target && hostMode === "web") {
      navigate({ tab: "play", slug: next.target.slug }, true);
    } else if (next?.tab === "downloads" && hostMode === "web") {
      // Only an explicit installed-app action can resume a launch. Reloading the receipt never replays it.
      navigate({ tab: "downloads", target: next.target, resume: next.open }, true);
    } else if (next && (next.tab === "profile" || next.tab === "friends" || (next.tab === "admin" && player.role === "Admin"))) {
      navigate({ tab: next.tab }, true);
    } else navigate({ tab: "floor" }, true);
    void refreshTitles();
  }

  async function refreshTitles() {
    try {
      const result = await hubApi.getTitles();
      if (!Array.isArray(result.titles)) throw new Error("Invalid catalog");
      setTitles(result.titles);
      setOffline(false);
    } catch {
      setTitles(offlineTitles);
      setOffline(true);
    }
  }

  useEffect(() => {
    let current = true;
    void refreshTitles();
    hubApi.getPublicConfig().then(
      (value) => { if (current) setConfig(value); },
      () => { if (current) setConfig(null); },
    );
    hubApi
      .getMe()
      .then((res) => {
        if (current) setPlayer((player) => player ?? res.player);
      })
      .catch(() => {
        /* Signed out */
      })
      .finally(() => {if (current) setSessionReady(true)});
    return () => {
      current = false;
    };
  }, [hubApi]);

  useEffect(() => {
    if (!player) return;
    let current = true;
    hubApi
      .getFriends()
      .then((result) => {
        if (current) setFriends(result);
      })
      .catch(() => {
        if (current) notify("Couldn’t load Friends. Try again from Friends.", true);
      });
    return () => {
      current = false;
    };
  }, [player, hubApi]);

  useEffect(() => {
    if (sessionReady && !player && (tab === "profile" || tab === "admin")) {
      navigate({ tab: "auth", mode: "login", returnTo: { tab } }, true);
    }
  }, [sessionReady, player, tab]);

  async function logout() {
    try {
      await hubApi.logout();
      setPlayer(null);
      setFriends(null);
      setSelectedSlug(undefined);
      setFloorKey((key) => key + 1);
      navigate({ tab: "floor" }, true);
    } catch (err) {
      notify(err instanceof Error ? err.message : "Sign out failed.", true);
    }
  }

  if (route.tab === "play" && hostMode === "web") {
    return (
      <PlayShell
        slug={route.slug}
        titles={titles}
        offline={offline}
        player={player}
        sessionReady={sessionReady}
        backGuardRef={playBackGuardRef}
        onExit={() => navigate({ tab: "floor" }, true)}
        onSignIn={(message) => checkIn("login", message, { tab: "play", slug: route.slug })}
        onGetApp={(target) => navigate({ tab: "downloads", target })}
      />
    );
  }

  return (
    <>
      <header className="topbar">
        <div className="shell hud">
          <button className="home" aria-label="Flash Arcade home" onClick={() => visit("floor")}>
            <span className="brand">
              Flash <span>Arcade</span>
            </span>
          </button>
          {hostMode !== "web" && compact && !player && (
            <button className="compact-login ghost" onClick={() => checkIn("login")}>
              Sign in
            </button>
          )}
          <button className="menu-toggle ghost" aria-label="Navigation" popoverTarget="navigation">
            <Icon name="menu" size={28} />
          </button>
          <div id="navigation" ref={navigation} popover={compact ? "auto" : undefined}>
            <nav aria-label="Main">
              {(Object.keys(tabs) as (keyof typeof tabs)[]).map((key) =>
                (key === "admin" && player?.role !== "Admin") || (key === "launcher" && !bridge?.tools) || (key === "downloads" && hostMode !== "web") ? null : (
                  <button
                    key={key}
                    aria-current={tab === key ? "page" : undefined}
                    onClick={() => visit(key)}
                  >
                    {tabs[key]}
                    {key === "friends" && !!friends?.incomingRequests.length && (
                      <span className="number">{friends.incomingRequests.length}</span>
                    )}
                  </button>
                ),
              )}
            </nav>
            <div className="identity">
              {player ? (
                <>
                  <button
                    className="player-pill"
                    title={player.username + " · " + player.role}
                    onClick={() => visit("profile")}
                  >
                    <i aria-hidden="true">1P</i>
                    <span>{player.username}</span>
                    <b>{player.role}</b>
                  </button>
                  <button className="ghost" onClick={logout} aria-label="Sign out" title="Sign out">
                    <Icon name="logout" />
                  </button>
                </>
              ) : (
                <>
                  <button className="ghost" onClick={() => checkIn("login")}>
                    Sign in
                  </button>
                  <button className="register" onClick={() => checkIn("signup")}>
                    Register
                  </button>
                </>
              )}
            </div>
          </div>
        </div>
      </header>
      {heading && (
        <div className="arena-pattern page-strip" key={routePath(route)}>
          <div className="shell">
            <h1>{heading}</h1>
          </div>
        </div>
      )}
      <div className={`content ${tab === "floor" ? "floor-page" : "shell"}`} ref={page} tabIndex={-1}>
        {notice && (
          <div
            className={`banner feedback ${tab === "admin" ? "admin-message" : "page-message"} ${notice.error ? "err" : "ok"}`}
            role={notice.error ? "alert" : "status"}
          >
            <div>{notice.message}</div>
            <button className="ghost" aria-label="Dismiss message" onClick={() => notify(null)}>
              <Icon name="close" />
            </button>
          </div>
        )}
        {offline && (tab === "floor" || tab === "admin") && (
          <div className="shell banner feedback" role="alert">
            The live catalog is unavailable. Launches are paused.
            <button onClick={refreshTitles}>Retry</button>
          </div>
        )}
        {tab === "floor" &&
          (titles ? (
            <ArcadeFloor
              key={floorKey}
              titles={titles}
              selectedSlug={selectedSlug}
              onSelect={setSelectedSlug}
              player={player}
              onSignIn={(message, returnTo) => checkIn("login", message, returnTo)}
              onGetApp={(target) => navigate({ tab: "downloads", target })}
              onPlayWeb={(slug) => navigate({ tab: "play", slug })}
            />
          ) : (
            <main className="panel" role="status">
              Loading Titles…
            </main>
          ))}
        {route.tab === "downloads" && hostMode === "web" && (
          <Downloads
            key={routePath(route)}
            player={player}
            titles={titles}
            config={config}
            target={route.target}
            resume={route.resume}
            onSignIn={(open) => checkIn("login", "Sign in to open this Title.", { tab: "downloads", target: route.target, open })}
            onPlayWeb={(slug) => navigate({ tab: "play", slug })}
          />
        )}
        {route.tab === "auth" && (
          <CheckIn
            mode={route.mode}
            token={route.token ?? ""}
            turnstileSiteKey={config === undefined ? undefined : config?.turnstileSiteKey ?? null}
            setMode={(mode) => checkIn(mode)}
            onLogin={signedIn}
            onPasswordReset={async () => {
              if (player) {
                await hubApi.getMe().catch(() => {
                  setPlayer(null);
                  setFriends(null);
                });
              }
            }}
          />
        )}
        {tab === "friends" &&
          (player ? (
            <Friends friends={friends} onUpdate={setFriends} />
          ) : (
            <main className="panel check-in">
              <p className="muted">
                Sign in to manage requests. Mutual Friends can appear as Neighbors in supported Titles.
              </p>
              <button className="primary-btn" onClick={() => checkIn("login", undefined, {tab:"friends"})}>
                Sign in
              </button>
            </main>
          ))}
        {tab === "profile" && player && (
          <Profile player={player} count={friends?.friends.length} onFriends={() => visit("friends")} />
        )}
        {tab === "launcher" && (bridge?.tools?.(refreshTitles) ?? <main className="panel">Launcher tools are unavailable on this device.</main>)}
        {(tab === "profile" || tab === "admin") && !sessionReady && <main className="panel" role="status">Checking Player session…</main>}
        {tab === "admin" && player && player.role !== "Admin" && <main className="panel"><h2>Admin access required</h2></main>}
        {tab === "admin" && player?.role === "Admin" && titles && !offline && (
          <AdminPanel
            adminId={player.id}
            titles={titles}
            onTitlesChanged={refreshTitles}
            onStatus={notify}
            onError={(msg) => notify(msg, true)}
          />
        )}
      </div>
      <footer className="shell">
        <span>{hostMode === "desktop" ? "Flash Arcade Desktop Launcher" : "Flash Arcade"}</span> Non-commercial preservation
      </footer>
    </>
  );
}
