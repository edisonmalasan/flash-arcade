import { DEFAULT_TRUSTED_EMAIL_DOMAINS, type FriendsOverview, type PlayerPublic } from "@flash-arcade/shared";
import { useEffect, useState, type FormEvent } from "react";
import { Turnstile } from "./Turnstile.js";
import { useHub } from "../HubContext.js";
import { Icon } from "./Icon.js";

export type AuthMode = "login" | "signup" | "verify" | "resend-verification" | "forgot-password" | "reset-password";

function NewPassword() {
  return (
    <label>
      New password
      <input type="password" name="newPassword" autoComplete="new-password" minLength={8} maxLength={128} required />
      <span className="muted small">At least 8 characters</span>
    </label>
  );
}

interface CheckInProps {
  mode: AuthMode;
  token: string;
  turnstileSiteKey: string | null | undefined;
  setMode: (mode: AuthMode) => void;
  onLogin: (player: PlayerPublic) => void;
  onPasswordReset: () => void | Promise<void>;
}

export function CheckIn({ mode, token, setMode, onLogin, onPasswordReset, turnstileSiteKey }: CheckInProps) {
  const { api: hubApi, bridge } = useHub();
  const [turnstileToken, setTurnstileToken] = useState("");
  const [attempts, setAttempts] = useState(0);
  const waitingForCheck =
    mode === "signup" && (turnstileSiteKey === undefined || (!!turnstileSiteKey && !turnstileToken));
  const [identifier, setIdentifier] = useState("");
  const [localToken, setLocalToken] = useState("");
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (mode !== "signup") setTurnstileToken("");
  }, [mode]);

  function switchMode(next: AuthMode, note = "", devToken = "") {
    setLocalToken(devToken);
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
        setIdentifier(result.player.username);
        switchMode(
          "verify",
          result.devVerificationToken
            ? "Your local verification token is ready. Select Verify email."
            : "Open the link in your email or paste the token below.",
          result.devVerificationToken,
        );
      } else if (mode === "resend-verification") {
        const { devVerificationToken } = await hubApi.resendVerification(identifier);
        switchMode("verify", devVerificationToken
          ? "Your local verification token is ready. Select Verify email."
          : "If this account needs verification, check your inbox for a link valid for 24 hours.",
          devVerificationToken);
      } else if (mode === "forgot-password") {
        const { devResetToken } = await hubApi.forgotPassword(identifier);
        switchMode("reset-password", devResetToken
          ? "Your local reset token is ready. Choose a new password."
          : "If the account exists, check your inbox for a reset link. The link expires in one hour.",
          devResetToken);
      } else if (mode === "reset-password") {
        await hubApi.resetPassword(String(fields.get("token")).trim(), String(fields.get("newPassword")));
        await onPasswordReset();
        switchMode("login", "Password reset. Sign in with your new password.");
      } else {
        const { player } = await hubApi.verifyEmail(String(fields.get("token")).trim());
        setIdentifier(player.username);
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

  const labels = {
    login: "Sign in", signup: "Register", verify: "Verify email",
    "forgot-password": "Send reset link", "reset-password": "Reset password",
    "resend-verification": "Resend verification",
  };
  return (
    <main className="panel check-in" key={mode}>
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
      <form onSubmit={submit} className="auth-form">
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
        {(mode === "login" || mode === "forgot-password" || mode === "resend-verification") && (
          <label>
            Username or email
            <input
              autoComplete="username"
              name="identifier"
              minLength={3}
              value={identifier}
              onChange={(e) => setIdentifier(e.target.value)}
              required
            />
          </label>
        )}
        {(mode === "verify" || mode === "reset-password") && (
          <label>
            {mode === "verify" ? "Email verification token" : "Password reset token"}
            <input
              key={token}
              name="token"
              defaultValue={token || localToken}
              minLength={16}
              placeholder="Paste your token"
              autoComplete="one-time-code"
              required
            />
          </label>
        )}
        {mode === "reset-password" && <NewPassword />}
        {(mode === "signup" || mode === "login") && (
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
        {(mode === "login" || mode === "reset-password") && (
          <button className="ghost" disabled={busy} onClick={() => switchMode("forgot-password")}>
            {mode === "login" ? "Forgot password?" : "Request another link"}
          </button>
        )}
        {mode === "forgot-password" && (
          <button className="ghost" disabled={busy} onClick={() => switchMode("reset-password")}>
            Enter reset token
          </button>
        )}
        {(mode === "login" || mode === "verify") && (
          <button className="ghost" disabled={busy} onClick={() => switchMode("resend-verification")}>
            Resend verification
          </button>
        )}
        {(mode === "login" || mode === "signup" || mode === "resend-verification") && (
          <button className="ghost" disabled={busy} onClick={() => switchMode("verify")}>
            Enter verification token
          </button>
        )}
      </div>
    </main>
  );
}

function ChangePassword() {
  const { api } = useHub();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [changed, setChanged] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const form = event.currentTarget;
    const fields = new FormData(form);
    setError("");
    setChanged(false);
    setBusy(true);
    try {
      await api.changePassword(String(fields.get("currentPassword")), String(fields.get("newPassword")));
      form.reset();
      setChanged(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not change password.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="panel">
      <form className="auth-form" onSubmit={submit}>
        <h2>Change password</h2>
        <label>
          Current password
          <input type="password" name="currentPassword" autoComplete="current-password" required />
        </label>
        <NewPassword />
        {error && <p className="banner err" role="alert">{error}</p>}
        {changed && <p className="banner ok" role="status">Password changed.</p>}
        <button className="primary-btn" disabled={busy}>{busy ? "Saving…" : "Change password"}</button>
      </form>
    </section>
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
      <section className="panel">
        <div className="toolbar">
          <h2>{player.username}</h2>
          <span className="metadata">{player.role}</span>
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
      <ChangePassword />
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
        <h2>Add a Friend</h2>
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
