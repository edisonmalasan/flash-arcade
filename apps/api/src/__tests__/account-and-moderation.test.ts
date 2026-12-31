import { AdminAuditLogRecordSchema } from "@flash-arcade/shared";
import { describe, expect, it } from "vitest";
import { buildApp } from "../app.js";
import { loadConfig } from "../env.js";
import { InMemoryEmailDelivery } from "../stores/memory.js";

const credentials = {
  username: "atlas",
  email: "atlas@gmail.com",
  password: "original-password",
  turnstileToken: "dev",
};
const newPassword = "replacement-password";

function fixture(expose = true) {
  let now = Date.now();
  const emailDelivery = new InMemoryEmailDelivery();
  const config = loadConfig({ FA_DEV_EXPOSE_VERIFY_TOKEN: String(expose) });
  const built = buildApp({ config, emailDelivery, now: () => now });
  const { app, authService } = built;
  const post = (route: string, payload: object, session?: string) => app.inject({
    method: "POST", url: "/api/auth/" + route, payload,
    headers: session ? { authorization: "Bearer " + session } : {},
  });
  async function account(username = credentials.username) {
    await authService.signup({ ...credentials, username, email: username + "@gmail.com" });
    await authService.verifyEmail(emailDelivery.sent.at(-1)!.token);
    return authService.login({ identifier: username, password: credentials.password });
  }
  return {
    ...built, emailDelivery, account, post,
    advance: (ms: number) => { now += ms; },
  };
}

describe("account recovery", () => {
  it("resends a fresh verification link for an unverified username and enforces its lifetime", async () => {
    const { app, post, emailDelivery, advance } = fixture();
    const signup = await post("signup", credentials);
    const resend = () => post("resend-verification", { identifier: " ATLAS " });
    const response = await resend();
    const token = response.json().devVerificationToken;
    expect(response.statusCode).toBe(200);
    expect(token).not.toBe(signup.json().devVerificationToken);
    expect(emailDelivery.sent[1]).toMatchObject({ token, to: credentials.email });
    advance(24 * 3600_000);
    expect((await post("verify-email", { token })).statusCode).toBe(400);
    const fresh = (await resend()).json().devVerificationToken;
    const attempts = await Promise.all([1, 2].map(() => post("verify-email", { token: fresh })));
    expect(attempts.map((attempt) => attempt.statusCode).sort()).toEqual([200, 400]);
    expect((await resend()).json()).toEqual({ ok: true, verificationSent: true });
    expect(emailDelivery.sent).toHaveLength(3);
    await app.close();
  });

  it.each(["resend-verification", "forgot-password"])("keeps %s private and rate limited", async (route) => {
    const { app, post, emailDelivery } = fixture(false);
    await post("signup", credentials);
    const request = (identifier: string) => post(route, { identifier });
    const known = await request(credentials.email);
    const unknown = await request("unknown");
    expect(known.statusCode).toBe(200);
    expect(unknown.statusCode).toBe(200);
    expect(known.json()).toEqual(route === "forgot-password" ? { ok: true } : { ok: true, verificationSent: true });
    expect(unknown.json()).toEqual(known.json());
    expect(emailDelivery.sent.length + emailDelivery.passwordResets.length).toBe(2);
    for (let i = 0; i < 3; i++) await request("unknown");
    expect((await request("unknown")).statusCode).toBe(429);
    await app.close();
  });

  it("rejects replaced tokens and reset links at the one-hour expiry boundary", async () => {
    const { app, account, post, advance } = fixture();
    await account();
    const request = async () => (await post("forgot-password", { identifier: credentials.username })).json().devResetToken;
    const first = await request();
    const second = await request();
    expect(first).not.toBe(second);
    expect((await post("reset-password", { token: first, newPassword })).statusCode).toBe(400);
    advance(3600_000);
    expect((await post("reset-password", { token: second, newPassword })).json().error.code).toBe("INVALID_RESET_TOKEN");
    await app.close();
  });

  it("accepts a reset link once, replaces the password and revokes every platform and Title Session", async () => {
    const { app, account, authService, post, emailDelivery, ephemeralStore, dataStore } = fixture();
    const { player, sessionId } = await account();
    const identifier = credentials.email;
    const other = await authService.login({ identifier, password: credentials.password });
    for (const titleSlug of ["social-wars", "social-empires"]) {
      await ephemeralStore.setActiveTitleSession({
        playerId: player.id, sessionId: titleSlug, titleSlug, createdAt: Date.now(), expiresAt: Date.now() + 60_000,
      });
    }
    const token = (await post("forgot-password", { identifier })).json().devResetToken;
    expect(emailDelivery.passwordResets[0]).toMatchObject({
      to: identifier, token, resetUrl: "https://flasharcade.local/reset-password?token=" + token,
    });
    expect((await post("reset-password", { token, newPassword: "short" })).statusCode).toBe(400);
    const results = await Promise.all([1, 2].map(() => post("reset-password", { token, newPassword })));
    expect(results.map((r) => r.statusCode).sort()).toEqual([200, 400]);
    for (const id of [sessionId, other.sessionId]) expect(await authService.resolveSessionPlayer(id)).toBeNull();
    for (const id of ["social-wars", "social-empires"]) {
      expect(await ephemeralStore.getTitleSession(id, Date.now())).toBeNull();
    }
    expect((await post("login", { identifier, password: credentials.password })).statusCode).toBe(401);
    expect((await post("login", { identifier, password: newPassword })).statusCode).toBe(200);
    expect(await dataStore.listAuditLogs()).toMatchObject([{ action: "auth.password_reset", targetId: player.id }]);
    await app.close();
  });

  it("requires authentication and the current password, invalidating pending links on change", async () => {
    const { app, account, post, dataStore } = fixture();
    const { sessionId, player } = await account();
    const identifier = player.username;
    const token = (await post("forgot-password", { identifier })).json().devResetToken;
    const payload = { currentPassword: credentials.password, newPassword };
    expect((await post("change-password", payload)).statusCode).toBe(401);
    const wrong = await post("change-password", { ...payload, currentPassword: "wrong" }, sessionId);
    expect(wrong.json().error.code).toBe("INVALID_CURRENT_PASSWORD");
    expect((await post("change-password", payload, sessionId)).statusCode).toBe(200);
    expect((await post("reset-password", { token, newPassword })).statusCode).toBe(400);
    expect((await post("login", { identifier, password: newPassword })).statusCode).toBe(200);
    expect(await dataStore.listAuditLogs()).toMatchObject([{ action: "auth.password_changed", targetId: player.id }]);
    await app.close();
  });
});

describe("platform moderation", () => {
  it("enforces Admin permissions, prevents self-demotion and returns recent resolved events", async () => {
    const { app, account, authService, dataStore } = fixture();
    const admin = await account("operator");
    const target = await account();
    await authService.promoteRole(admin.player.id, "Admin");
    const headers = { authorization: "Bearer " + admin.sessionId };
    const regular = { authorization: "Bearer " + target.sessionId };
    const url = "/api/admin/players/" + target.player.id;
    const role = { method: "PATCH" as const, url: url + "/role", headers, payload: { role: "Moderator" } };
    const log = { method: "GET" as const, url: "/api/admin/audit-logs", headers };
    expect((await app.inject({ ...role, headers: regular })).statusCode).toBe(403);
    expect((await app.inject({ ...log, headers: regular })).statusCode).toBe(403);
    expect((await app.inject({ ...role, payload: { role: "Invalid" } })).statusCode).toBe(400);
    const self = await app.inject({ ...role, url: "/api/admin/players/" + admin.player.id.toUpperCase() + "/role" });
    expect(self.statusCode).toBe(400);
    expect(self.json().error.code).toBe("CANNOT_DEMOTE_SELF");
    expect((await app.inject(role)).json().player.role).toBe("Moderator");
    expect((await app.inject({ ...log, headers: regular })).statusCode).toBe(403);
    expect((await app.inject({ ...role, headers: regular, payload: { role: "Admin" } })).statusCode).toBe(403);
    const ban = { method: "POST" as const, url: url + "/ban", headers };
    expect((await app.inject({ ...ban, payload: { reason: "  x  " } })).statusCode).toBe(400);
    expect((await app.inject({ ...ban, payload: { reason: "Spam reports" } })).json().player.banned).toBe(true);
    expect(await authService.resolveSessionPlayer(target.sessionId)).toBeNull();
    expect((await app.inject({ ...ban, url: url + "/unban" })).json().player.banned).toBe(false);
    await dataStore.setDesiredTitleAvailability("social-wars", "Online", admin.player.id);
    await app.inject({ ...ban, url: url + "/titles/social-wars/revoke-session" });
    const logs = AdminAuditLogRecordSchema.array().parse((await app.inject(log)).json().logs);
    expect(logs.map((row) => row.action)).toEqual([
      "title_session.revoked_by_admin", "title.availability.updated", "player.unbanned", "player.banned", "player.role_changed",
    ]);
    expect(logs.every((row) => row.actorUsername === "operator")).toBe(true);
    expect(logs[3]?.metadata.reason).toBe("Spam reports");
    expect(logs[4]?.metadata).toEqual({ previousRole: "Player", role: "Moderator" });
    expect((await app.inject({ ...log, url: log.url + "?limit=2" })).json().logs).toEqual(logs.slice(0, 2));
    expect((await app.inject({ ...log, url: log.url + "?limit=0" })).statusCode).toBe(400);
    await app.close();
  });
});
