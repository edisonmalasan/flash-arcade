import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import {
  buildAndroidAirDeepLink,
  type FriendsOverview,
  type PlayerPublic,
} from "@flash-arcade/shared";
import {
  AndroidApiError,
  createAndroidApi,
  type AndroidApiClient,
  type HubHealthResponse,
  type PublicHubConfig,
} from "./android-api.js";
import {
  derivePlaySubdomainSuffix,
  enrichCatalogTitles,
  getFallbackCatalogTitles,
  validateAndroidLaunchTarget,
  type AndroidCatalogEntry,
} from "./android-catalog.js";
import { isNativeAndroid } from "./android-bridge.js";
import { AirHandoffModal } from "./components/AirHandoffModal.js";
import { ConfirmDialog } from "./components/ConfirmDialog.js";
import { GameStage } from "./components/GameStage.js";
import {
  BoltIcon,
  GamepadIcon,
  GridIcon,
  LockIcon,
  SlidersIcon,
  UserIcon,
  UsersIcon,
} from "./components/Icons.js";

type NavTab = "floor" | "friends" | "profile" | "settings";
type FloorFilter = "android-playable" | "all";
type AuthMode = "login" | "signup" | "verify";

interface ActiveStageState {
  title: AndroidCatalogEntry;
  launchUrl: string;
}

interface ActiveAirHandoffState {
  title: AndroidCatalogEntry;
  deepLink: string;
  companionPackageName: string;
}

export interface AndroidAppProps {
  api?: AndroidApiClient;
  initialFilter?: FloorFilter;
}

function emptyFriends(): FriendsOverview {
  return { friends: [], incomingRequests: [], outgoingRequests: [] };
}

export function AndroidApp({ api: injectedApi, initialFilter = "android-playable" }: AndroidAppProps) {
  const api = useMemo(() => injectedApi ?? createAndroidApi(), [injectedApi]);

  const [tab, setTab] = useState<NavTab>("floor");
  const [floorFilter, setFloorFilter] = useState<FloorFilter>(initialFilter);
  const [authMode, setAuthMode] = useState<AuthMode>("login");

  const [hubUrl, setHubUrl] = useState<string>(() => api.getHubUrl());
  const [hubInput, setHubInput] = useState<string>(() => api.getHubUrl());
  const [health, setHealth] = useState<HubHealthResponse | null>(null);
  const [healthStatus, setHealthStatus] = useState<"unknown" | "online" | "offline">("unknown");
  const [publicConfig, setPublicConfig] = useState<PublicHubConfig>({});

  const [titles, setTitles] = useState<AndroidCatalogEntry[]>(() => getFallbackCatalogTitles());
  const [player, setPlayer] = useState<PlayerPublic | null>(null);
  const [friends, setFriends] = useState<FriendsOverview>(emptyFriends);

  const [notice, setNotice] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const [launchingSlug, setLaunchingSlug] = useState<string | null>(null);
  const [resetTarget, setResetTarget] = useState<AndroidCatalogEntry | null>(null);
  const [activeStage, setActiveStage] = useState<ActiveStageState | null>(null);
  const [activeAirHandoff, setActiveAirHandoff] = useState<ActiveAirHandoffState | null>(null);

  // Auth form state
  const [loginId, setLoginId] = useState("");
  const [loginPassword, setLoginPassword] = useState("");
  const [signupUsername, setSignupUsername] = useState("");
  const [signupEmail, setSignupEmail] = useState("");
  const [signupPassword, setSignupPassword] = useState("");
  const [turnstileToken, setTurnstileToken] = useState("dev-android-token");
  const [verifyToken, setVerifyToken] = useState("");
  const [authBusy, setAuthBusy] = useState(false);

  // Friends form state
  const [friendTarget, setFriendTarget] = useState("");
  const [friendsBusy, setFriendsBusy] = useState(false);

  const playSubdomainSuffix = useMemo(
    () => publicConfig.playSubdomainSuffix || derivePlaySubdomainSuffix(hubUrl),
    [publicConfig.playSubdomainSuffix, hubUrl],
  );

  const visibleTitles = useMemo(() => {
    if (floorFilter === "android-playable") {
      return titles.filter((t) => t.playability.playable);
    }
    return titles;
  }, [floorFilter, titles]);

  const playableCount = useMemo(
    () => titles.filter((t) => t.playability.playable).length,
    [titles],
  );

  const loadFriends = useCallback(async () => {
    try {
      const overview = await api.getFriends();
      setFriends(overview);
    } catch {
      // Ignore if unauthenticated or Hub unreachable
    }
  }, [api]);

  const refreshHub = useCallback(async () => {
    try {
      const h = await api.health();
      setHealth(h);
      setHealthStatus("online");
    } catch {
      setHealth(null);
      setHealthStatus("offline");
    }

    const cfg = await api.getPublicConfig();
    setPublicConfig(cfg);

    try {
      const catalog = await api.listTitles();
      setTitles(enrichCatalogTitles(catalog.titles));
    } catch {
      setTitles(getFallbackCatalogTitles());
    }

    try {
      const me = await api.me();
      setPlayer(me.player);
      await loadFriends();
    } catch {
      setPlayer(null);
      setFriends(emptyFriends());
    }
  }, [api, loadFriends]);

  useEffect(() => {
    void refreshHub();
  }, [refreshHub]);

  const handleLogin = async (e: FormEvent) => {
    e.preventDefault();
    setAuthBusy(true);
    setNotice(null);
    try {
      const res = await api.login(loginId.trim(), loginPassword);
      setPlayer(res.player);
      setLoginPassword("");
      setNotice({ kind: "ok", text: `Signed in as ${res.player.username}.` });
      await loadFriends();
      setTab("floor");
    } catch (err) {
      setNotice({
        kind: "error",
        text: err instanceof Error ? err.message : "Sign in failed.",
      });
    } finally {
      setAuthBusy(false);
    }
  };

  const handleSignup = async (e: FormEvent) => {
    e.preventDefault();
    setAuthBusy(true);
    setNotice(null);
    try {
      const res = await api.signup({
        username: signupUsername.trim(),
        email: signupEmail.trim(),
        password: signupPassword,
        turnstileToken: turnstileToken.trim() || "dev-android-token",
      });
      setSignupPassword("");
      if (res.devVerificationToken) {
        setVerifyToken(res.devVerificationToken);
      }
      setAuthMode("verify");
      setNotice({
        kind: "ok",
        text: "Account created. Enter your verification token to activate your Player account.",
      });
    } catch (err) {
      setNotice({
        kind: "error",
        text: err instanceof Error ? err.message : "Registration failed.",
      });
    } finally {
      setAuthBusy(false);
    }
  };

  const handleVerifyEmail = async (e: FormEvent) => {
    e.preventDefault();
    setAuthBusy(true);
    setNotice(null);
    try {
      const res = await api.verifyEmail(verifyToken.trim());
      setNotice({
        kind: "ok",
        text: `Email verified for ${res.player.username}. You can now sign in.`,
      });
      setAuthMode("login");
      setLoginId(res.player.username);
      setVerifyToken("");
    } catch (err) {
      setNotice({
        kind: "error",
        text: err instanceof Error ? err.message : "Email verification failed.",
      });
    } finally {
      setAuthBusy(false);
    }
  };

  const handleLogout = async () => {
    try {
      await api.logout();
    } catch {
      api.clearSession();
    }
    setPlayer(null);
    setFriends(emptyFriends());
    setActiveStage(null);
    setActiveAirHandoff(null);
    setNotice({ kind: "ok", text: "Signed out." });
  };

  const handleSaveHubUrl = async (e: FormEvent) => {
    e.preventDefault();
    const updated = api.setHubUrl(hubInput);
    setHubUrl(updated);
    setHubInput(updated);
    setNotice({ kind: "ok", text: `Hub URL updated to ${updated}. Checking health…` });
    await refreshHub();
  };

  const handleSendFriendRequest = async (e: FormEvent) => {
    e.preventDefault();
    if (!friendTarget.trim()) return;
    setFriendsBusy(true);
    setNotice(null);
    try {
      await api.sendFriendRequest(friendTarget.trim());
      setFriendTarget("");
      setNotice({ kind: "ok", text: "Friend request sent." });
      await loadFriends();
    } catch (err) {
      setNotice({
        kind: "error",
        text: err instanceof Error ? err.message : "Could not send friend request.",
      });
    } finally {
      setFriendsBusy(false);
    }
  };

  const handleRespondFriendRequest = async (
    requestId: string,
    action: "accept" | "decline",
  ) => {
    setFriendsBusy(true);
    setNotice(null);
    try {
      await api.respondFriendRequest(requestId, action);
      setNotice({
        kind: "ok",
        text: action === "accept" ? "Friend request accepted." : "Friend request declined.",
      });
      await loadFriends();
    } catch (err) {
      setNotice({
        kind: "error",
        text: err instanceof Error ? err.message : "Request update failed.",
      });
    } finally {
      setFriendsBusy(false);
    }
  };

  const handleRemoveFriend = async (friendId: string, username: string) => {
    setFriendsBusy(true);
    setNotice(null);
    try {
      await api.removeFriend(friendId);
      setNotice({ kind: "ok", text: `Removed ${username} from Friends.` });
      await loadFriends();
    } catch (err) {
      setNotice({
        kind: "error",
        text: err instanceof Error ? err.message : "Could not remove friend.",
      });
    } finally {
      setFriendsBusy(false);
    }
  };

  const resetSave = async (entry: AndroidCatalogEntry) => {
    try {
      await api.resetGameSave(entry.slug);
      setNotice({ kind: "ok", text: `Game Save reset approved for ${entry.name}.` });
    } catch (err) {
      setNotice({ kind: "error", text: err instanceof Error ? err.message : "Game Save reset failed." });
    } finally {
      setResetTarget(null);
      window.scrollTo(0, 0);
    }
  };

  const issueLaunch = async (entry: AndroidCatalogEntry) => {
    const kind = entry.playability.kind;
    if (kind !== "ruffle-webview" && kind !== "adobe-air-android") {
      throw new Error(entry.playability.reason);
    }
    const launch = await api.launchTitle(entry.slug, "Android");
    const validation = validateAndroidLaunchTarget(launch.launchUrl, playSubdomainSuffix, kind);
    if (!validation.ok) throw new Error(validation.reason);
    if (
      launch.channel !== "Android" ||
      launch.titleSlug !== entry.slug ||
      (validation.titleSlug && validation.titleSlug !== entry.slug) ||
      validation.origin !== launch.titleOrigin ||
      validation.ticket !== launch.ticket
    ) {
      throw new Error("Launch Ticket does not match the requested Title.");
    }
    return validation;
  };

  const handlePlayTitle = async (entry: AndroidCatalogEntry) => {
    if (!entry.playability.playable) {
      setNotice({
        kind: "error",
        text: entry.playability.reason,
      });
      return;
    }

    if (!player) {
      setTab("profile");
      setAuthMode("login");
      setNotice({
        kind: "error",
        text: `Sign in to launch ${entry.name}.`,
      });
      return;
    }

    setLaunchingSlug(entry.slug);
    setNotice(null);
    try {
      const validation = await issueLaunch(entry);
      if (validation.mode === "ruffle-webview") {
        setActiveStage({
          title: entry,
          launchUrl: validation.redeemUrl,
        });
      } else {
        const pkg =
          entry.playability.companionPackageName ??
          publicConfig.airCompanions?.[entry.slug]?.packageName ??
          `org.flasharcade.air.${entry.slug.replace(/-/g, "")}`;
        const deepLink = validation.targetUrl.startsWith("flasharcade://")
          ? validation.targetUrl
          : buildAndroidAirDeepLink({
              titleSlug: entry.slug,
              ticket: validation.ticket,
              origin: validation.origin,
              packageName: pkg,
            });
        setActiveAirHandoff({
          title: entry,
          deepLink,
          companionPackageName: pkg,
        });
      }
    } catch (err) {
      const message =
        err instanceof AndroidApiError
          ? err.message
          : err instanceof Error
            ? err.message
            : "Launch failed.";
      setNotice({ kind: "error", text: message });
    } finally {
      setLaunchingSlug(null);
    }
  };

  const bannerCopy = useMemo((): { title: string; subtitle: string } => {
    switch (tab) {
      case "floor":
        return {
          title: "Arcade Floor",
          subtitle: `${playableCount} Titles playable on Android via Ruffle, Native HTML5 or Adobe AIR 51.1.`,
        };
      case "friends":
        return {
          title: "Cross-Title Friends",
          subtitle: "Mutual Friends sync automatically across every friend-filtered Title.",
        };
      case "profile":
        return {
          title: "Profile",
          subtitle: "Single Flash Arcade account across Web, Desktop, and Android.",
        };
      case "settings":
        return {
          title: "Hub Settings",
          subtitle: "Point this Android app at any Flash Arcade Hub server URL.",
        };
    }
  }, [tab, playableCount]);

  const renderAuthPanel = () => (
    <section className="panel" aria-label="Player account sign in">
      <div className="panel-heading">
        <p className="panel-kicker">Single Flash Arcade account</p>
        <h2>
          {authMode === "login" && "Sign In"}
          {authMode === "signup" && "Create Account"}
          {authMode === "verify" && "Verify Email"}
        </h2>
        <p className="small muted">
          Same account and cross-Title Friends list used on Web and Desktop.
        </p>
      </div>

      <div className="auth-tabs" role="tablist" aria-label="Authentication mode">
        <button
          type="button"
          aria-pressed={authMode === "login"}
          onClick={() => setAuthMode("login")}
        >
          Sign In
        </button>
        <button
          type="button"
          aria-pressed={authMode === "signup"}
          onClick={() => setAuthMode("signup")}
        >
          Register
        </button>
        <button
          type="button"
          aria-pressed={authMode === "verify"}
          onClick={() => setAuthMode("verify")}
        >
          Verify
        </button>
      </div>

      {authMode === "login" && (
        <form className="form-stack" onSubmit={handleLogin}>
          <label className="field">
            <span>Username or Email</span>
            <input
              type="text"
              autoComplete="username"
              value={loginId}
              onChange={(e) => setLoginId(e.target.value)}
              placeholder="player_one"
              required
            />
          </label>
          <label className="field">
            <span>Password</span>
            <input
              type="password"
              autoComplete="current-password"
              value={loginPassword}
              onChange={(e) => setLoginPassword(e.target.value)}
              placeholder="••••••••"
              required
            />
          </label>
          <button type="submit" className="primary-btn" disabled={authBusy}>
            {authBusy ? "Signing in…" : "Sign In"}
          </button>
        </form>
      )}

      {authMode === "signup" && (
        <form className="form-stack" onSubmit={handleSignup}>
          <label className="field">
            <span>Username</span>
            <input
              type="text"
              autoComplete="username"
              value={signupUsername}
              onChange={(e) => setSignupUsername(e.target.value)}
              placeholder="arcade_ace"
              required
            />
          </label>
          <label className="field">
            <span>Email</span>
            <input
              type="email"
              autoComplete="email"
              value={signupEmail}
              onChange={(e) => setSignupEmail(e.target.value)}
              placeholder="you@gmail.com"
              required
            />
          </label>
          <label className="field">
            <span>Password</span>
            <input
              type="password"
              autoComplete="new-password"
              value={signupPassword}
              onChange={(e) => setSignupPassword(e.target.value)}
              placeholder="At least 8 characters"
              required
            />
          </label>
          <label className="field">
            <span>Challenge Token</span>
            <input
              type="text"
              value={turnstileToken}
              onChange={(e) => setTurnstileToken(e.target.value)}
              placeholder="Turnstile token"
              required
            />
          </label>
          <button type="submit" className="primary-btn" disabled={authBusy}>
            {authBusy ? "Creating…" : "Create Account"}
          </button>
        </form>
      )}

      {authMode === "verify" && (
        <form className="form-stack" onSubmit={handleVerifyEmail}>
          <label className="field">
            <span>Email Verification Token</span>
            <input
              type="text"
              value={verifyToken}
              onChange={(e) => setVerifyToken(e.target.value)}
              placeholder="Paste token from verification email"
              required
            />
          </label>
          <button type="submit" className="primary-btn" disabled={authBusy}>
            {authBusy ? "Verifying…" : "Verify Email"}
          </button>
        </form>
      )}
    </section>
  );

  return (
    <div className="android-app">
      <header className="android-topbar">
        <div className="brand-mark">
          <div className="brand-glyph" aria-hidden="true">
            <BoltIcon size={17} />
          </div>
          <div>
            <div className="brand-name">Flash Arcade</div>
            <div className="brand-tag">Android</div>
          </div>
        </div>

        <div className="topbar-right">
          <span
            className={`pill ${
              healthStatus === "online"
                ? "status-online"
                : healthStatus === "offline"
                  ? "status-offline"
                  : "status-maintenance"
            }`}
          >
            {healthStatus === "online" && "Hub Online"}
            {healthStatus === "offline" && "Hub Offline"}
            {healthStatus === "unknown" && "Connecting"}
          </span>
        </div>
      </header>

      <section className="fa-slash-banner" key={tab} aria-label={bannerCopy.title}>
        <div className="fa-slash-banner__inner">
          <h1 className="fa-slash-banner__title">{bannerCopy.title}</h1>
          <p className="fa-slash-banner__sub">{bannerCopy.subtitle}</p>
        </div>
      </section>

      <main className="android-main">
        {notice && (
          <div
            className={`banner ${notice.kind === "error" ? "banner-error" : "banner-ok"}`}
            role={notice.kind === "error" ? "alert" : "status"}
          >
            <span>{notice.text}</span>
            <button
              type="button"
              className="banner-btn"
              onClick={() => setNotice(null)}
              aria-label="Dismiss notification"
            >
              Dismiss
            </button>
          </div>
        )}

        {tab === "floor" && (
          <>
            {!player && (
              <div className="signin-strip">
                <p>Sign in with your Flash Arcade account to launch Titles and sync Friends.</p>
                <button
                  type="button"
                  className="secondary-btn"
                  onClick={() => {
                    setAuthMode("login");
                    setTab("profile");
                  }}
                >
                  Sign In
                </button>
              </div>
            )}

            <div className="filter-bar" role="group" aria-label="Android title filter">
              <button
                type="button"
                className="filter-chip"
                aria-pressed={floorFilter === "android-playable"}
                onClick={() => setFloorFilter("android-playable")}
              >
                Playable on Android ({playableCount})
              </button>
              <button
                type="button"
                className="filter-chip"
                aria-pressed={floorFilter === "all"}
                onClick={() => setFloorFilter("all")}
              >
                All Titles (incl. PC-only) ({titles.length})
              </button>
            </div>

            <div
              className="cabinet-grid"
              key={floorFilter}
              data-testid="android-cabinet-grid"
            >
              {visibleTitles.map((entry) => {
                const { playability } = entry;
                const isBusy = launchingSlug === entry.slug;
                return (
                  <article
                    key={entry.slug}
                    className={`cabinet-card${playability.playable ? "" : " locked"}`}
                    data-title={entry.slug}
                    data-playability={playability.kind}
                  >
                    <div className="cabinet-head">
                      <h2>{entry.name}</h2>
                      <span
                        className={`pill ${
                          entry.effectiveAvailability === "Online"
                            ? "status-online"
                            : entry.effectiveAvailability === "Maintenance"
                              ? "status-maintenance"
                              : "status-offline"
                        }`}
                      >
                        {entry.effectiveAvailability}
                      </span>
                    </div>

                    <p className="cabinet-desc">{entry.description}</p>

                    <div className="badge-row">
                      {playability.kind === "ruffle-webview" && (
                        <span className="runtime-badge ruffle">{playability.label}</span>
                      )}
                      {playability.kind === "adobe-air-android" && (
                        <span className="runtime-badge air">Adobe AIR Companion</span>
                      )}
                      {playability.kind === "desktop-only" && (
                        <span className="runtime-badge pc-only">
                          <LockIcon size={12} />
                          PC Desktop Only (Windows Flash 32)
                        </span>
                      )}
                      {playability.kind === "deferred" && (
                        <span className="runtime-badge deferred">Deferred Post-v1</span>
                      )}
                      {playability.touchControlsRecommended && (
                        <span className="touch-tag">
                          <GamepadIcon size={12} />
                          Touch Pad
                        </span>
                      )}
                    </div>

                    {!playability.playable && (
                      <p className="lock-note">{playability.reason}</p>
                    )}

                    <div className="cabinet-footer">
                      {playability.playable ? (
                        <button
                          type="button"
                          className="primary-btn"
                          disabled={launchingSlug !== null || entry.effectiveAvailability === "Offline"}
                          onClick={() => void handlePlayTitle(entry)}
                        >
                          {isBusy
                            ? "Issuing ticket…"
                            : playability.kind === "adobe-air-android"
                              ? `Launch ${entry.name}`
                              : `Play ${entry.name}`}
                        </button>
                      ) : (
                        <button type="button" disabled aria-disabled="true">
                          <LockIcon size={14} />
                          {playability.kind === "desktop-only"
                            ? "Requires PC Desktop App"
                            : "Not Yet Available"}
                        </button>
                      )}
                      {player && playability.playable && (
                        <button
                          type="button"
                          className="danger-btn"
                          disabled={launchingSlug !== null || entry.effectiveAvailability !== "Online"}
                          aria-label={`Reset Game Save for ${entry.name}`}
                          onClick={() => setResetTarget(entry)}
                        >
                          Reset Game Save
                        </button>
                      )}
                    </div>
                  </article>
                );
              })}
            </div>
          </>
        )}

        {tab === "friends" && (
          <>
            {!player ? (
              renderAuthPanel()
            ) : (
              <>
                <section className="panel">
                  <h2>Add a Friend</h2>
                  <form className="inline-form" onSubmit={handleSendFriendRequest}>
                    <input
                      type="text"
                      value={friendTarget}
                      onChange={(e) => setFriendTarget(e.target.value)}
                      placeholder="Player username"
                      aria-label="Friend username"
                      required
                    />
                    <button type="submit" className="primary-btn" disabled={friendsBusy}>
                      Send
                    </button>
                  </form>
                </section>

                <section className="panel">
                  <h2>Incoming Requests ({friends.incomingRequests.length})</h2>
                  {friends.incomingRequests.length === 0 ? (
                    <p className="small muted">No pending friend requests.</p>
                  ) : (
                    <ul className="list-stack">
                      {friends.incomingRequests.map((req) => (
                        <li key={req.requestId} className="list-row">
                          <strong>{req.fromUsername}</strong>
                          <div className="list-row-actions">
                            <button
                              type="button"
                              className="primary-btn"
                              disabled={friendsBusy}
                              onClick={() =>
                                void handleRespondFriendRequest(req.requestId, "accept")
                              }
                            >
                              Accept
                            </button>
                            <button
                              type="button"
                              disabled={friendsBusy}
                              onClick={() =>
                                void handleRespondFriendRequest(req.requestId, "decline")
                              }
                            >
                              Decline
                            </button>
                          </div>
                        </li>
                      ))}
                    </ul>
                  )}
                </section>

                <section className="panel">
                  <h2>Mutual Friends ({friends.friends.length})</h2>
                  {friends.friends.length === 0 ? (
                    <p className="small muted">No mutual friends yet.</p>
                  ) : (
                    <ul className="list-stack">
                      {friends.friends.map((friend) => (
                        <li key={friend.playerId} className="list-row">
                          <div>
                            <strong>{friend.username}</strong>
                            <div className="small muted tabular">
                              Since {new Date(friend.since).toLocaleDateString()}
                            </div>
                          </div>
                          <button
                            type="button"
                            disabled={friendsBusy}
                            onClick={() =>
                              void handleRemoveFriend(friend.playerId, friend.username)
                            }
                          >
                            Remove
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                </section>
              </>
            )}
          </>
        )}

        {tab === "profile" && (
          <>
            {!player ? (
              renderAuthPanel()
            ) : (
              <section className="panel">
                <div className="meta-line">
                  <h2>{player.username}</h2>
                  <span
                    className={`pill ${player.emailVerified ? "status-online" : "status-maintenance"}`}
                  >
                    {player.emailVerified ? "Verified" : "Unverified"}
                  </span>
                </div>

                <dl className="profile-dl">
                  <div>
                    <dt>Player ID</dt>
                    <dd>
                      <code>{player.id}</code>
                    </dd>
                  </div>
                  <div>
                    <dt>Role</dt>
                    <dd>{player.role}</dd>
                  </div>
                  <div>
                    <dt>Email</dt>
                    <dd>{player.email}</dd>
                  </div>
                  <div>
                    <dt>Friends Count</dt>
                    <dd className="number">{friends.friends.length}</dd>
                  </div>
                  <div>
                    <dt>Runtime Mode</dt>
                    <dd>{isNativeAndroid() ? "Native Capacitor Android" : "Web Preview"}</dd>
                  </div>
                </dl>

                <button type="button" className="danger-btn" onClick={() => void handleLogout()}>
                  Sign Out
                </button>
              </section>
            )}
          </>
        )}

        {tab === "settings" && (
          <>
            <section className="panel">
              <h2>Hub Server</h2>
              <form className="form-stack" onSubmit={handleSaveHubUrl}>
                <label className="field">
                  <span>Flash Arcade Hub URL</span>
                  <input
                    type="url"
                    value={hubInput}
                    onChange={(e) => setHubInput(e.target.value)}
                    placeholder="https://arcade.example.org"
                    required
                  />
                </label>
                <div className="inline-form">
                  <button type="submit" className="primary-btn">
                    Save &amp; Check Health
                  </button>
                  <button type="button" onClick={() => void refreshHub()}>
                    Refresh
                  </button>
                </div>
              </form>
            </section>

            <section className="panel">
              <h2>Connection Status</h2>
              <dl className="profile-dl">
                <div>
                  <dt>Active Hub</dt>
                  <dd>
                    <code>{hubUrl}</code>
                  </dd>
                </div>
                <div>
                  <dt>Allowed Play Suffix</dt>
                  <dd>
                    <code>*.{playSubdomainSuffix}</code>
                  </dd>
                </div>
                <div>
                  <dt>Health Check</dt>
                  <dd>
                    {health
                      ? `${health.status} (${health.service})`
                      : healthStatus === "offline"
                        ? "Unreachable"
                        : "Pending"}
                  </dd>
                </div>
                <div>
                  <dt>Android Host</dt>
                  <dd>{isNativeAndroid() ? "Native Android App" : "Browser Preview"}</dd>
                </div>
              </dl>
            </section>
          </>
        )}
      </main>

      <nav className="bottom-nav" aria-label="Primary navigation">
        <button
          type="button"
          aria-current={tab === "floor" ? "page" : undefined}
          onClick={() => setTab("floor")}
        >
          <GridIcon size={20} />
          <span>Floor</span>
        </button>
        <button
          type="button"
          aria-current={tab === "friends" ? "page" : undefined}
          onClick={() => setTab("friends")}
        >
          <UsersIcon size={20} />
          <span>Friends</span>
          {friends.incomingRequests.length > 0 && (
            <span className="nav-count">{friends.incomingRequests.length}</span>
          )}
        </button>
        <button
          type="button"
          aria-current={tab === "profile" ? "page" : undefined}
          onClick={() => setTab("profile")}
        >
          <UserIcon size={20} />
          <span>Profile</span>
        </button>
        <button
          type="button"
          aria-current={tab === "settings" ? "page" : undefined}
          onClick={() => setTab("settings")}
        >
          <SlidersIcon size={20} />
          <span>Settings</span>
        </button>
      </nav>

      {resetTarget && (
        <ConfirmDialog
          heading={`Reset Game Save for ${resetTarget.name}?`}
          message="This permanently erases your progress in this game. You can reset it once per hour."
          action="Confirm Reset"
          onCancel={() => setResetTarget(null)}
          onConfirm={() => resetSave(resetTarget)}
        />
      )}

      {activeStage && (
        <GameStage
          title={activeStage.title}
          launchUrl={activeStage.launchUrl}
          onReload={async () => (await issueLaunch(activeStage.title)).redeemUrl}
          revokeSession={() => api.revokeOwnTitleSession(activeStage.title.slug)}
          onExit={() => setActiveStage(null)}
        />
      )}

      {activeAirHandoff && (
        <AirHandoffModal
          title={activeAirHandoff.title}
          deepLink={activeAirHandoff.deepLink}
          companionPackageName={activeAirHandoff.companionPackageName}
          companionDownload={publicConfig.airCompanions?.[activeAirHandoff.title.slug]}
          onClose={() => setActiveAirHandoff(null)}
        />
      )}
    </div>
  );
}
