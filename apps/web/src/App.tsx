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

type Tab = keyof typeof tabs | "auth";

const tabs = {
  floor: "Arcade Floor",
  friends: "Friends",
  profile: "Profile",
  admin: "Admin",
  launcher: "Launcher",
} as const;
const offlineTitles: CatalogTitleSummary[] = DEFAULT_TITLE_CATALOG.map((title) => ({
  ...title,
  desiredAvailability: "Offline",
  effectiveAvailability: "Offline",
  healthStatus: "unknown",
  integrated: false,
  lastHealthCheckAt: null,
  adminGrantsSupported: false,
}));

export function App() {
  const { api: hubApi, launcher } = useHub();
  const [titles, setTitles] = useState<CatalogTitleSummary[] | null>(null);
  const [offline, setOffline] = useState(false);
  const [selectedSlug, setSelectedSlug] = useState<string>();
  const [player, setPlayer] = useState<PlayerPublic | null>(null);
  const [friends, setFriends] = useState<FriendsOverview | null>(null);
  const [notice, setNotice] = useState<{ message: string; error: boolean } | null>(null);
  const [token] = useState(() => new URLSearchParams(location.search).get("token") ?? "");
  const verifying = Boolean(token) || location.pathname === "/verify";
  const [tab, setTab] = useState<Tab>(verifying ? "auth" : "floor");
  const [mode, setMode] = useState<AuthMode>(verifying ? "verify" : "login");

  const page = useRef<HTMLDivElement>(null);
  const navigation = useRef<HTMLDivElement>(null);
  const [compact, setCompact] = useState(() => matchMedia("(max-width: 800px)").matches);
  useEffect(() => {
    const media = matchMedia("(max-width: 800px)");
    const change = () => setCompact(media.matches);
    media.addEventListener("change", change);
    return () => media.removeEventListener("change", change);
  }, []);
  useEffect(() => {
    const name =
      tab === "auth" ? { login: "Sign in", signup: "Register", verify: "Verify email" }[mode] : tabs[tab];
    document.title = name + (launcher ? " · Flash Arcade Desktop Launcher" : " · Flash Arcade");
  }, [tab, mode, launcher]);

  function notify(message: string | null, error = false) {
    setNotice(message ? { message, error } : null);
  }

  function navigate(next: Tab) {
    if (navigation.current?.matches(":popover-open")) navigation.current.hidePopover();
    notify(null);
    setTab(next);
    page.current?.focus({ preventScroll: true });
    window.scrollTo(0, 0);
  }

  function checkIn(mode: AuthMode, message?: string) {
    setMode(mode);
    navigate("auth");
    if (message) notify(message);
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
    hubApi
      .getMe()
      .then((res) => {
        if (current) setPlayer(res.player);
      })
      .catch(() => {
        /* Signed out */
      });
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

  async function logout() {
    try {
      await hubApi.logout();
      setPlayer(null);
      setFriends(null);
      setSelectedSlug(undefined);
      navigate("floor");
    } catch (err) {
      notify(err instanceof Error ? err.message : "Sign out failed.", true);
    }
  }

  return (
    <>
      <header className="topbar">
        <div className="shell hud">
          <button className="home" aria-label="Flash Arcade home" onClick={() => navigate("floor")}>
            <span className="brand">
              Flash <span>Arcade</span>
            </span>
          </button>
          {launcher && compact && !player && (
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
                (key === "admin" && player?.role !== "Admin") || (key === "launcher" && !launcher) ? null : (
                  <button
                    key={key}
                    aria-current={tab === key ? "page" : undefined}
                    onClick={() =>
                      key === "profile" && !player
                        ? checkIn("login", "Sign in to view your Player profile.")
                        : navigate(key)
                    }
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
                    onClick={() => navigate("profile")}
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
                  <button className="primary-btn" onClick={() => checkIn("signup")}>
                    Register
                  </button>
                </>
              )}
            </div>
          </div>
        </div>
      </header>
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
              key={player?.id}
              titles={titles}
              selectedSlug={selectedSlug}
              onSelect={setSelectedSlug}
              player={player}
              onSignIn={(message) => checkIn("login", message)}
            />
          ) : (
            <main className="panel" role="status">
              Loading Titles…
            </main>
          ))}
        {tab === "auth" && (
          <CheckIn
            mode={mode}
            token={token}
            setMode={(mode) => checkIn(mode)}
            onLogin={(player) => {
              setPlayer(player);
              navigate("floor");
              void refreshTitles();
            }}
          />
        )}
        {tab === "friends" &&
          (player ? (
            <Friends friends={friends} onUpdate={setFriends} />
          ) : (
            <main className="panel check-in">
              <div className="arena-pattern access-heading">
                <h1>Cross-Title Friends</h1>
              </div>
              <p className="muted">
                Sign in to manage requests. Mutual Friends can appear as Neighbors in supported Titles.
              </p>
              <button className="primary-btn" onClick={() => checkIn("login")}>
                Sign in
              </button>
            </main>
          ))}
        {tab === "profile" && player && (
          <Profile player={player} count={friends?.friends.length} onFriends={() => navigate("friends")} />
        )}
        {tab === "launcher" && launcher?.tools(refreshTitles)}
        {tab === "admin" && player?.role === "Admin" && titles && !offline && (
          <AdminPanel
            titles={titles}
            onTitlesChanged={refreshTitles}
            onStatus={notify}
            onError={(msg) => notify(msg, true)}
          />
        )}
      </div>
      <footer className="shell">
        <span>{launcher ? "Flash Arcade Desktop Launcher" : "Flash Arcade"}</span> Non-commercial preservation
      </footer>
    </>
  );
}
