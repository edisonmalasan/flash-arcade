import {
  DEFAULT_TRUSTED_EMAIL_DOMAINS,
  type FriendsOverview,
  type PlayerPublic,
} from "@flash-arcade/shared";
import { useState, type FormEvent } from "react";
import { hubApi } from "../api.js";
import { Icon } from "./Icon.js";

export type AuthMode = "login" | "signup" | "verify";

interface CheckInProps {
  mode: AuthMode;
  token: string;
  setMode: (mode: AuthMode) => void;
  onLogin: (player: PlayerPublic) => void;
}

export function CheckIn({ mode, token, setMode, onLogin }: CheckInProps) {
  const [identifier, setIdentifier] = useState("");
  const [verifyToken, setVerifyToken] = useState(token);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  function switchMode(next: AuthMode, note = "") {
    setError("");
    setMessage(note);
    setMode(next);
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    setBusy(true);
    setError("");
    setMessage("");
    try {
      if (mode === "login") {
        const result = await hubApi.login(identifier, String(fields.get("password")));
        onLogin(result.player);
      } else if (mode === "signup") {
        const result = await hubApi.signup({
          username: String(fields.get("username")),
          email: String(fields.get("email")),
          password: String(fields.get("password")),
          turnstileToken: "dev-turnstile-token",
        });
        setVerifyToken(result.devVerificationToken ?? "");
        switchMode(
          "verify",
          result.devVerificationToken
            ? "Local development token filled in. Select Verify email to continue."
            : "Check your inbox for a verification link before signing in.",
        );
      } else {
        const { player } = await hubApi.verifyEmail(verifyToken.trim());
        setIdentifier(player.username);
        setVerifyToken("");
        if (location.pathname === "/verify" || token) history.replaceState(null, "", "/");
        switchMode("login", `Email verified for ${player.username}. You can now sign in.`);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Check-in failed.");
    } finally {
      setBusy(false);
    }
  }

  const labels = { login: "Sign in", signup: "Register", verify: "Verify email" };
  return (
    <main className="panel check-in">
      <span className="plate">
        <Icon name="floor" />
        Player check-in
      </span>
      <h1>{labels[mode]}</h1>
      {message && (
        <p className="banner ok" role="status">
          {message}
        </p>
      )}
      {error && (
        <p className="banner err" role="alert">
          {error}
        </p>
      )}
      <form key={mode} onSubmit={submit} className="auth-form">
        {mode === "signup" && (
          <>
            <label>
              Username
              <input name="username" autoComplete="username" minLength={3} maxLength={24} required />
              <span className="muted small">3–24 letters, numbers or underscores</span>
            </label>
            <label>
              Email address
              <input
                type="email"
                name="email"
                autoComplete="email"
                placeholder="player@gmail.com"
                required
              />
            </label>
            <div className="inset small muted">
              <strong>Trusted email domains</strong>
              <br />
              {DEFAULT_TRUSTED_EMAIL_DOMAINS.join(", ")}
            </div>
          </>
        )}
        {mode === "login" && (
          <label>
            Username or email
            <input
              autoComplete="username"
              name="identifier"
              value={identifier}
              onChange={(e) => setIdentifier(e.target.value)}
              required
            />
          </label>
        )}
        {mode === "verify" ? (
          <label>
            Email verification token
            <input
              value={verifyToken}
              onChange={(e) => setVerifyToken(e.target.value)}
              placeholder="Paste your token"
              autoComplete="one-time-code"
              required
            />
          </label>
        ) : (
          <label>
            Password
            <input
              type="password"
              name="password"
              autoComplete={mode === "signup" ? "new-password" : "current-password"}
              minLength={mode === "signup" ? 8 : 1}
              required
            />
            {mode === "signup" && <span className="muted small">At least 8 characters</span>}
          </label>
        )}
        <button className="primary-btn" disabled={busy}>
          {busy ? "Please wait…" : labels[mode]}
        </button>
      </form>
      <div className="row">
        <button
          className="link"
          disabled={busy}
          onClick={() => switchMode(mode === "login" ? "signup" : "login")}
        >
          {mode === "login" ? "Register" : "Sign in"}
        </button>
        {mode !== "verify" && (
          <button className="link" disabled={busy} onClick={() => switchMode("verify")}>
            Have a verification token?
          </button>
        )}
      </div>
    </main>
  );
}

export function Profile({
  player,
  count,
  onFriends,
}: {
  player: PlayerPublic;
  count?: number;
  onFriends: () => void;
}) {
  return (
    <main className="profile panel">
      <div className="toolbar">
        <span className="plate">
          <Icon name="profile" />
          Player ID
        </span>
        <strong>{player.role}</strong>
      </div>
      <h1>{player.username}</h1>
      <dl>
        <dt>Canonical Player ID</dt>
        <dd>
          <code>{player.id}</code>
        </dd>
        <dt>Email</dt>
        <dd>
          {player.email}{" "}
          <span className={`pill ${player.emailVerified ? "status-online" : "status-maintenance"}`}>
            {player.emailVerified ? "Verified" : "Unverified"}
          </span>
        </dd>
        <dt>Member since</dt>
        <dd>
          <time>{new Date(player.createdAt).toLocaleDateString()}</time>
        </dd>
      </dl>
      <button onClick={onFriends}>
        <Icon name="friends" />
        Mutual Friends <span className="number">{count ?? "—"}</span>
      </button>
    </main>
  );
}

interface FriendsProps {
  friends: FriendsOverview | null;
  onUpdate: (friends: FriendsOverview) => void;
}

export function Friends({ friends, onUpdate }: FriendsProps) {
  const [target, setTarget] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");

  async function update(action?: () => Promise<unknown>, note = "") {
    setBusy(true);
    setMessage("");
    setError("");
    try {
      await action?.();
      setMessage(note);
      onUpdate(await hubApi.getFriends());
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn’t update Friends.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="friends">
      <div className="toolbar">
        <h1>Cross-Title Friends</h1>
        <button disabled={busy} onClick={() => update()}>
          <Icon name="reset" size={16} />
          Refresh
        </button>
      </div>
      <form
        className="panel inline-form"
        onSubmit={(event) => {
          event.preventDefault();
          void update(async () => {
            await hubApi.sendFriendRequest(target.trim());
            setTarget("");
          }, "Friend request sent.");
        }}
      >
        <input
          value={target}
          aria-label="Player username"
          onChange={(e) => setTarget(e.target.value)}
          placeholder="Enter Player username"
          required
        />
        <button className="primary-btn" disabled={busy}>
          Send Friend Request
        </button>
      </form>
      {error && (
        <p className="banner err" role="alert">
          {error}
        </p>
      )}
      {message && (
        <p className="banner ok" role="status">
          {message}
        </p>
      )}
      {friends && (
        <div className="split">
          <section className="panel">
            <h2>
              Mutual Friends <span className="number">{friends.friends.length}</span>
            </h2>
            {!friends.friends.length && <p className="muted">No mutual Friends yet.</p>}
            <ul>
              {friends.friends.map((friend) => (
                <li key={friend.playerId}>
                  <div>
                    <strong>{friend.username}</strong>
                    <div className="muted small">
                      Since <time>{new Date(friend.since).toLocaleDateString()}</time>
                    </div>
                  </div>
                  <button
                    disabled={busy}
                    onClick={() => update(() => hubApi.removeFriend(friend.playerId), "Friend removed.")}
                  >
                    Remove
                  </button>
                </li>
              ))}
            </ul>
          </section>
          <div>
            <section className="panel">
              <h2>
                Incoming requests <span className="number">{friends.incomingRequests.length}</span>
              </h2>
              {!friends.incomingRequests.length && <p className="muted">No incoming requests.</p>}
              <ul>
                {friends.incomingRequests.map((req) => (
                  <li key={req.requestId}>
                    <strong>{req.fromUsername}</strong>
                    <div className="row">
                      <button
                        className="primary-btn"
                        disabled={busy}
                        onClick={() =>
                          update(
                            () => hubApi.respondFriendRequest(req.requestId, "accept"),
                            "Friend request accepted.",
                          )
                        }
                      >
                        Accept
                      </button>
                      <button
                        disabled={busy}
                        onClick={() =>
                          update(
                            () => hubApi.respondFriendRequest(req.requestId, "decline"),
                            "Friend request declined.",
                          )
                        }
                      >
                        Decline
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
            </section>
            <section className="panel">
              <h2>
                Outgoing requests <span className="number">{friends.outgoingRequests.length}</span>
              </h2>
              {!friends.outgoingRequests.length && <p className="muted">No outgoing requests.</p>}
              <ul>
                {friends.outgoingRequests.map((req) => (
                  <li key={req.requestId}>
                    <strong>{req.toUsername}</strong>
                    <span className="pill status-maintenance">Pending</span>
                  </li>
                ))}
              </ul>
            </section>
          </div>
        </div>
      )}
    </main>
  );
}
