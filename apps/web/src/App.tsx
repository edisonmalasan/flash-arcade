import {
  DEFAULT_TRUSTED_EMAIL_DOMAINS,
  type CatalogTitleSummary,
  type DeliveryChannel,
  type FriendsOverview,
  type PlayerPublic,
} from "@flash-arcade/shared";
import { useEffect, useState, type FormEvent } from "react";
import { hubApi } from "./api.js";
import {
  canPlayerLaunchTitle,
  filterCatalogTitles,
  selectPreferredChannel,
} from "./catalog-helpers.js";
import { AdminPanel } from "./components/AdminPanel.js";

type ActiveTab = "catalog" | "friends" | "profile" | "admin" | "auth";
type AuthMode = "login" | "signup" | "verify";

export function App() {
  const [titles, setTitles] = useState<CatalogTitleSummary[]>([]);
  const [player, setPlayer] = useState<PlayerPublic | null>(null);
  const [friends, setFriends] = useState<FriendsOverview | null>(null);
  const [channelFilter, setChannelFilter] = useState<"All" | DeliveryChannel>("All");
  const [activeTab, setActiveTab] = useState<ActiveTab>("catalog");
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  // Auth & verification form state
  const [authMode, setAuthMode] = useState<AuthMode>("login");
  const [identifier, setIdentifier] = useState("");
  const [username, setUsername] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [verifyToken, setVerifyToken] = useState("");
  const [friendTarget, setFriendTarget] = useState("");

  async function refreshAll() {
    try {
      const cat = await hubApi.getTitles();
      setTitles(cat.titles);
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : "Failed to load catalog.");
    }
    try {
      const me = await hubApi.getMe();
      setPlayer(me.player);
      const fr = await hubApi.getFriends();
      setFriends(fr);
    } catch {
      setPlayer(null);
      setFriends(null);
    }
  }

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const urlToken = params.get("token");
    if (urlToken) {
      setVerifyToken(urlToken);
      setAuthMode("verify");
      setActiveTab("auth");
    }
    void refreshAll();
  }, []);

  async function handleLaunch(title: CatalogTitleSummary, channel: DeliveryChannel) {
    setErrorMessage(null);
    setStatusMessage(null);
    if (!player) {
      setActiveTab("auth");
      setStatusMessage(`Sign in to launch ${title.name}.`);
      return;
    }
    try {
      const res = await hubApi.launchTitle(title.slug, channel);
      setStatusMessage(`Issued single-use Launch Ticket for ${title.name} (${channel}).`);
      if (channel === "Web") {
        window.open(res.launchUrl, "_blank", "noopener,noreferrer");
      } else {
        window.location.href = res.launchUrl;
      }
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : "Launch failed.");
    }
  }

  async function handleAuthSubmit(e: FormEvent) {
    e.preventDefault();
    setErrorMessage(null);
    setStatusMessage(null);
    try {
      if (authMode === "login") {
        const res = await hubApi.login(identifier, password);
        setPlayer(res.player);
        setActiveTab("catalog");
        setStatusMessage(`Welcome back, ${res.player.username}.`);
        await refreshAll();
      } else if (authMode === "signup") {
        const res = await hubApi.signup({
          username,
          email,
          password,
          turnstileToken: "dev-turnstile-token",
        });
        if (res.devVerificationToken) {
          setVerifyToken(res.devVerificationToken);
          setAuthMode("verify");
          setStatusMessage(
            "Account created. Local dev verification token prefilled — click Verify Email to activate.",
          );
        } else {
          setStatusMessage(
            "Account created. Check your inbox to verify your email before signing in.",
          );
          setAuthMode("verify");
        }
      } else {
        const res = await hubApi.verifyEmail(verifyToken.trim());
        setStatusMessage(`Email verified for ${res.player.username}. You can now sign in.`);
        setIdentifier(res.player.username);
        setAuthMode("login");
      }
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : "Authentication error.");
    }
  }

  async function handleAddFriend(e: FormEvent) {
    e.preventDefault();
    setErrorMessage(null);
    setStatusMessage(null);
    try {
      await hubApi.sendFriendRequest(friendTarget);
      setFriendTarget("");
      setStatusMessage("Friend request sent.");
      await refreshAll();
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : "Could not send Friend request.");
    }
  }

  const visibleTitles = filterCatalogTitles(titles, channelFilter);

  return (
    <div className="shell">
      <header className="topbar">
        <div className="brand">
          <span className="brand-mark">FA</span>
          <div>
            <strong>Flash Arcade</strong>
            <span className="brand-sub">Non-Commercial Classic Web Preservation Hub</span>
          </div>
        </div>

        <nav className="nav">
          <button
            className={activeTab === "catalog" ? "nav-btn active" : "nav-btn"}
            onClick={() => setActiveTab("catalog")}
          >
            Catalog ({titles.length})
          </button>
          <button
            className={activeTab === "friends" ? "nav-btn active" : "nav-btn"}
            onClick={() => setActiveTab("friends")}
          >
            Friends ({friends?.friends.length ?? 0})
          </button>
          {player && (
            <button
              className={activeTab === "profile" ? "nav-btn active" : "nav-btn"}
              onClick={() => setActiveTab("profile")}
            >
              Profile
            </button>
          )}
          {player?.role === "Admin" && (
            <button
              className={activeTab === "admin" ? "nav-btn active" : "nav-btn"}
              onClick={() => setActiveTab("admin")}
            >
              Admin
            </button>
          )}
          {player ? (
            <button
              className="nav-btn"
              onClick={async () => {
                await hubApi.logout();
                setPlayer(null);
                setFriends(null);
                if (activeTab === "admin" || activeTab === "profile") {
                  setActiveTab("catalog");
                }
              }}
            >
              {player.username} · Sign out
            </button>
          ) : (
            <button
              className={activeTab === "auth" ? "nav-btn active" : "nav-btn"}
              onClick={() => setActiveTab("auth")}
            >
              Sign in / Register
            </button>
          )}
        </nav>
      </header>

      {statusMessage && <div className="banner ok">{statusMessage}</div>}
      {errorMessage && <div className="banner err">{errorMessage}</div>}

      {activeTab === "catalog" && (
        <main className="content">
          <section className="toolbar">
            <h1>Title Catalog</h1>
            <div className="filters">
              {(["All", "Web", "Desktop", "Android"] as const).map((channel) => (
                <button
                  key={channel}
                  className={channelFilter === channel ? "chip active" : "chip"}
                  onClick={() => setChannelFilter(channel)}
                >
                  {channel}
                </button>
              ))}
            </div>
          </section>

          <section className="grid">
            {visibleTitles.map((title) => {
              const launchable = canPlayerLaunchTitle(title, player?.role);
              const preferred = selectPreferredChannel(title);
              return (
                <article key={title.slug} className="card">
                  <div className="card-head">
                    <h2>{title.name}</h2>
                    <span className={`pill status-${title.effectiveAvailability.toLowerCase()}`}>
                      {title.effectiveAvailability}
                    </span>
                  </div>
                  <p className="desc">{title.description}</p>
                  <div className="meta">
                    <span>
                      Tier {title.tier} · {title.wave}
                    </span>
                    <span>{title.clientRuntimes.join(" / ")}</span>
                  </div>
                  <div className="channels">
                    {title.deliveryChannels.map((ch) => (
                      <span key={ch} className="channel-tag">
                        {ch}
                      </span>
                    ))}
                  </div>
                  <div className="actions">
                    <button
                      disabled={!launchable}
                      className="primary-btn"
                      onClick={() => handleLaunch(title, preferred)}
                    >
                      {launchable
                        ? preferred === "Web"
                          ? "Play in Browser"
                          : "Launch Desktop App"
                        : title.effectiveAvailability}
                    </button>
                    {title.deliveryChannels.includes("Desktop") && preferred === "Web" && (
                      <button
                        disabled={!launchable}
                        className="secondary-btn"
                        onClick={() => handleLaunch(title, "Desktop")}
                      >
                        Desktop
                      </button>
                    )}
                  </div>
                </article>
              );
            })}
          </section>
        </main>
      )}

      {activeTab === "friends" && (
        <main className="content panel-view">
          <h1>Cross-Title Friends</h1>
          {!player ? (
            <p className="muted">Sign in to manage mutual Friends projected into Neighbor lists.</p>
          ) : (
            <>
              <form className="inline-form" onSubmit={handleAddFriend}>
                <input
                  value={friendTarget}
                  onChange={(e) => setFriendTarget(e.target.value)}
                  placeholder="Enter Player username"
                  required
                />
                <button type="submit" className="primary-btn">
                  Send Friend Request
                </button>
              </form>

              <div className="split">
                <div>
                  <h3>Friends ({friends?.friends.length ?? 0})</h3>
                  <ul>
                    {friends?.friends.map((f) => (
                      <li key={f.playerId}>
                        <span>{f.username}</span>
                        <button
                          className="secondary-btn"
                          onClick={async () => {
                            await hubApi.removeFriend(f.playerId);
                            await refreshAll();
                          }}
                        >
                          Remove
                        </button>
                      </li>
                    ))}
                  </ul>
                </div>

                <div>
                  <h3>Incoming Requests ({friends?.incomingRequests.length ?? 0})</h3>
                  <ul>
                    {friends?.incomingRequests.map((req) => (
                      <li key={req.requestId}>
                        <span>{req.fromUsername}</span>
                        <div className="row-btns">
                          <button
                            className="primary-btn"
                            onClick={async () => {
                              await hubApi.respondFriendRequest(req.requestId, "accept");
                              await refreshAll();
                            }}
                          >
                            Accept
                          </button>
                          <button
                            className="secondary-btn"
                            onClick={async () => {
                              await hubApi.respondFriendRequest(req.requestId, "decline");
                              await refreshAll();
                            }}
                          >
                            Decline
                          </button>
                        </div>
                      </li>
                    ))}
                  </ul>
                </div>
              </div>
            </>
          )}
        </main>
      )}

      {activeTab === "profile" && player && (
        <main className="content panel-view">
          <h1>Player Profile</h1>
          <div className="admin-card">
            <p>
              <strong>Username:</strong> {player.username}
            </p>
            <p>
              <strong>Email:</strong> {player.email} ({player.emailVerified ? "Verified" : "Unverified"})
            </p>
            <p>
              <strong>Role:</strong> {player.role}
            </p>
            <p>
              <strong>Canonical Player ID:</strong> <code>{player.id}</code>
            </p>
            <p>
              <strong>Mutual Friends:</strong> {friends?.friends.length ?? 0}
            </p>
          </div>
        </main>
      )}

      {activeTab === "admin" && player?.role === "Admin" && (
        <AdminPanel
          titles={titles}
          onTitlesChanged={refreshAll}
          onStatus={setStatusMessage}
          onError={setErrorMessage}
        />
      )}

      {activeTab === "auth" && (
        <main className="content panel-view">
          <h1>
            {authMode === "login"
              ? "Sign in to Flash Arcade"
              : authMode === "signup"
                ? "Create Player Account"
                : "Verify Email Address"}
          </h1>
          <form className="auth-form" onSubmit={handleAuthSubmit}>
            {authMode === "signup" && (
              <>
                <label>
                  Username
                  <input
                    value={username}
                    onChange={(e) => setUsername(e.target.value)}
                    required
                  />
                </label>
                <label>
                  Verified Email (trusted providers only)
                  <input
                    type="email"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="player@gmail.com"
                    required
                  />
                </label>
                <p className="muted small">
                  Supported providers: {DEFAULT_TRUSTED_EMAIL_DOMAINS.join(", ")}
                </p>
                <label>
                  Password
                  <input
                    type="password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    required
                  />
                </label>
              </>
            )}

            {authMode === "login" && (
              <>
                <label>
                  Username or Email
                  <input
                    value={identifier}
                    onChange={(e) => setIdentifier(e.target.value)}
                    required
                  />
                </label>
                <label>
                  Password
                  <input
                    type="password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    required
                  />
                </label>
              </>
            )}

            {authMode === "verify" && (
              <label>
                Email Verification Token
                <input
                  value={verifyToken}
                  onChange={(e) => setVerifyToken(e.target.value)}
                  placeholder="Paste verification token"
                  required
                />
              </label>
            )}

            <button type="submit" className="primary-btn">
              {authMode === "login"
                ? "Sign in"
                : authMode === "signup"
                  ? "Create Account"
                  : "Verify Email"}
            </button>
          </form>

          <div className="row-btns" style={{ marginTop: "12px" }}>
            <button
              className="link-btn"
              onClick={() => setAuthMode(authMode === "login" ? "signup" : "login")}
            >
              {authMode === "login"
                ? "Need an account? Register with a verified email"
                : "Already registered? Sign in"}
            </button>
            {authMode !== "verify" && (
              <button className="link-btn" onClick={() => setAuthMode("verify")}>
                Have a verification token?
              </button>
            )}
          </div>
        </main>
      )}
    </div>
  );
}
