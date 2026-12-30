import { DEFAULT_TRUSTED_EMAIL_DOMAINS, type FriendsOverview, type PlayerPublic } from "@flash-arcade/shared";
import { useEffect, useState, type FormEvent } from "react";
import { Turnstile } from "./Turnstile.js";
import { useHub } from "../HubContext.js";
import { Icon } from "./Icon.js";

export type AuthMode = "login" | "signup" | "verify";

interface CheckInProps {
  mode: AuthMode;
  token: string;
  turnstileSiteKey: string | null | undefined;
  setMode: (mode: AuthMode) => void;
  onLogin: (player: PlayerPublic) => void;
}

export function CheckIn({ mode, token, setMode, onLogin, turnstileSiteKey }: CheckInProps) {
  const { api: hubApi, bridge } = useHub();
  const [turnstileToken, setTurnstileToken] = useState("");
  const [attempts, setAttempts] = useState(0);
  const waitingForCheck = mode === "signup" && (turnstileSiteKey === undefined || (!!turnstileSiteKey && !turnstileToken));
  const [identifier, setIdentifier] = useState("");
  const [verifyToken, setVerifyToken] = useState(token);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    setVerifyToken(token);
  }, [token]);
  useEffect(() => {
    if (mode !== "signup") setTurnstileToken("");
  }, [mode]);

  function switchMode(next: AuthMode, note = "") {
    setError("");
    setMessage(note);
    setMode(next);
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (waitingForCheck || busy) return;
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
          turnstileToken: turnstileSiteKey ? turnstileToken : "dev-turnstile-token",
        });
        setVerifyToken(result.devVerificationToken ?? "");
        switchMode(
          "verify",
          result.devVerificationToken
            ? "Your local verification token is ready. Select Verify email."
            : "Open the link in your email or paste the token below.",
        );
      } else {
        const { player } = await hubApi.verifyEmail(verifyToken.trim());
        setIdentifier(player.username);
        setVerifyToken("");
        switchMode("login", `Email verified for ${player.username}.`);
      }
    } catch (err) {
      if (mode === "signup" && turnstileSiteKey) {
        setTurnstileToken("");
        setAttempts((n) => n + 1);
      }
      setError(err instanceof Error ? err.message : "Check-in failed.");
    } finally {
      setBusy(false);
    }
  }

  const labels = { login: "Sign in", signup: "Register", verify: "Verify email" };
  return (
    <main className="panel check-in">
      <div className="arena-pattern access-heading">
        <span className="plate">Player check-in</span>
        <h1>{labels[mode]}</h1>
      </div>
      {bridge && (
        <p className="small muted">
          Web Hub <code>{bridge.hubUrl}</code>
        </p>
      )}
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
              <input type="email" name="email" autoComplete="email" aria-describedby="email-help" required />
            </label>
            <details className="domains small muted">
              <summary id="email-help">Trusted email domains</summary>
              <p>{DEFAULT_TRUSTED_EMAIL_DOMAINS.join(", ")}</p>
            </details>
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
        {mode === "signup" && turnstileSiteKey && (
          <Turnstile siteKey={turnstileSiteKey} onToken={setTurnstileToken} attempts={attempts} />
        )}
        <button className="primary-btn" disabled={busy || waitingForCheck}>
          {busy ? "Working…" : labels[mode]}
        </button>
      </form>
      <div className="auth-links">
        <button
          className="ghost"
          disabled={busy}
          onClick={() => switchMode(mode === "login" ? "signup" : "login")}
        >
          {mode === "login" ? "Register" : "Sign in"}
        </button>
        {mode !== "verify" && (
          <button className="ghost" disabled={busy} onClick={() => switchMode("verify")}>
            Enter verification token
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
  const [copyStatus, setCopyStatus] = useState("");
  async function copyId() {
    try {
      await navigator.clipboard.writeText(player.id);
      setCopyStatus("Copied");
    } catch {
      setCopyStatus("Select the Player ID to copy it manually");
    }
  }
  return (
    <main className="profile">
      <h1>Profile</h1>
      <section className="receipt">
        <div className="arena-pattern access-heading toolbar">
          <span className="plate">Player ID</span>
          <span className="role">{player.role}</span>
          <h2>{player.username}</h2>
        </div>
        <dl>
          <div className="id-line">
            <dt>Canonical Player ID</dt>
            <dd>
              <code>{player.id}</code>
              <button className="ghost" aria-label="Copy Player ID" onClick={copyId}>
                <Icon name={copyStatus === "Copied" ? "check" : "copy"} />
                Copy
              </button>
              <span className="small muted" role="status">
                {copyStatus}
              </span>
            </dd>
          </div>
          <div>
            <dt>Email</dt>
            <dd>
              {player.email}
              <span className={`led ${player.emailVerified ? "status-online" : "status-maintenance"}`}>
                {player.emailVerified ? "Verified" : "Unverified"}
              </span>
            </dd>
          </div>
          <div>
            <dt>Member since</dt>
            <dd>
              <time>{new Date(player.createdAt).toLocaleDateString()}</time>
            </dd>
          </div>
        </dl>
        <div className="stub">
          <button className="ghost" onClick={onFriends}>
            <Icon name="friends" /> Mutual Friends <span className="number">{count ?? "—"}</span>
            <Icon name="next" />
          </button>
        </div>
      </section>
    </main>
  );
}
interface FriendsProps {
  friends: FriendsOverview | null;
  onUpdate: (friends: FriendsOverview) => void;
}

export function Friends({ friends, onUpdate }: FriendsProps) {
  const { api: hubApi } = useHub();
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
          <Icon name="reset" />
          Refresh
        </button>
      </div>
      <form
        className="inline-form"
        onSubmit={(event) => {
          event.preventDefault();
          void update(async () => {
            await hubApi.sendFriendRequest(target.trim());
            setTarget("");
          }, "Friend request sent.");
        }}
      >
        <label className="search">
          <Icon name="profile" />
          <input
            value={target}
            aria-label="Player username"
            onChange={(e) => setTarget(e.target.value)}
            placeholder="Player username"
            required
          />
        </label>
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
        <div className="friends-roster">
          <section>
            <h2>
              Mutual Friends <span className="number">{friends.friends.length}</span>
            </h2>
            {!friends.friends.length && <p className="muted">Send a request to add your first Friend.</p>}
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
          <section>
            <h2>
              Incoming requests <span className="number">{friends.incomingRequests.length}</span>
            </h2>
            {!friends.incomingRequests.length && <p className="muted">No incoming requests</p>}
            <ul>
              {friends.incomingRequests.map((req) => (
                <li key={req.requestId}>
                  <strong>{req.fromUsername}</strong>
                  <div className="row">
                    <button
                      className="accept"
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
          <section>
            <h2>
              Outgoing requests <span className="number">{friends.outgoingRequests.length}</span>
            </h2>
            {!friends.outgoingRequests.length && <p className="muted">No outgoing requests</p>}
            <ul>
              {friends.outgoingRequests.map((req) => (
                <li key={req.requestId}>
                  <strong>{req.toUsername}</strong>
                  <span className="muted small">Pending</span>
                </li>
              ))}
            </ul>
          </section>
        </div>
      )}
    </main>
  );
}
