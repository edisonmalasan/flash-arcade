import {
  TitleManifestSchema,
  type TitleManifest,
} from "@flash-arcade/shared";
import { verifyGatewayHeaders } from "@flash-arcade/shared/node";
import { describe, expect, it } from "vitest";
import { buildApp } from "../app.js";
import { loadConfig } from "../env.js";
import { InMemoryEmailDelivery } from "../stores/memory.js";

function extractCookie(setCookieHeader: string | string[] | undefined, name: string): string {
  const list = Array.isArray(setCookieHeader)
    ? setCookieHeader
    : setCookieHeader
      ? [setCookieHeader]
      : [];
  for (const raw of list) {
    const [pair] = raw.split(";");
    if (pair?.startsWith(`${name}=`)) {
      return pair.slice(name.length + 1);
    }
  }
  throw new Error(`Cookie ${name} not found in Set-Cookie headers`);
}

function makeEmpiresManifest(): TitleManifest {
  return TitleManifestSchema.parse({
    slug: "empires-and-allies",
    name: "Empires & Allies",
    tier: 1,
    wave: "v0.1",
    upstream: {
      repo: "https://github.com/AcidCaos/raisetheempires",
      pinnedCommit: "2065a43",
      license: "GPL-3.0",
    },
    runtime: {
      clientRuntimes: ["Ruffle WASM", "Flash Player 32"],
      deliveryChannels: ["Web", "Desktop"],
      desktopRunner: "ppapi-kiosk",
    },
    social: {
      projectionMode: "friend_filtered",
      multiCharacterSlots: false,
    },
    service: {
      composeService: "title-empires-and-allies",
      internalHost: "title-empires-and-allies",
      internalPort: 5050,
      healthPath: "/health",
      entryPath: "/ruffle.html",
      persistenceEngine: "sqlite-wal",
    },
    testing: {
      command: "python -m unittest",
    },
  });
}

describe("@flash-arcade/api end-to-end platform flows", () => {
  it("enforces mandatory verified email with trusted-provider allowlist and Turnstile", async () => {
    const emailDelivery = new InMemoryEmailDelivery();
    const { app } = buildApp({ emailDelivery });

    // Disposable temp-mail rejected
    const badDomain = await app.inject({
      method: "POST",
      url: "/api/auth/signup",
      payload: {
        username: "spammer",
        email: "spammer@mailinator.com",
        password: "Password123!",
        turnstileToken: "valid-dev-token",
      },
    });
    expect(badDomain.statusCode).toBe(400);
    expect(badDomain.json().error.code).toBe("EMAIL_DOMAIN_NOT_ALLOWED");

    // Failed Turnstile rejected
    const badBot = await app.inject({
      method: "POST",
      url: "/api/auth/signup",
      payload: {
        username: "botplayer",
        email: "bot@gmail.com",
        password: "Password123!",
        turnstileToken: "invalid-bot-token",
      },
    });
    expect(badBot.statusCode).toBe(400);
    expect(badBot.json().error.code).toBe("TURNSTILE_FAILED");

    // Valid trusted domain succeeds
    const created = await app.inject({
      method: "POST",
      url: "/api/auth/signup",
      payload: {
        username: "alice_commander",
        email: "alice@gmail.com",
        password: "Password123!",
        turnstileToken: "valid-dev-token",
      },
    });
    expect(created.statusCode).toBe(201);
    expect(emailDelivery.sent).toHaveLength(1);

    // Login blocked until email verified
    const unverifiedLogin = await app.inject({
      method: "POST",
      url: "/api/auth/login",
      payload: { identifier: "alice_commander", password: "Password123!" },
    });
    expect(unverifiedLogin.statusCode).toBe(403);
    expect(unverifiedLogin.json().error.code).toBe("EMAIL_NOT_VERIFIED");

    // Verify email and sign in
    const verified = await app.inject({
      method: "POST",
      url: "/api/auth/verify-email",
      payload: { token: emailDelivery.sent[0]!.token },
    });
    expect(verified.statusCode).toBe(200);

    const loggedIn = await app.inject({
      method: "POST",
      url: "/api/auth/login",
      payload: { identifier: "alice_commander", password: "Password123!" },
    });
    expect(loggedIn.statusCode).toBe(200);
    const sessionCookie = extractCookie(loggedIn.headers["set-cookie"], "fa_session");

    const me = await app.inject({
      method: "GET",
      url: "/api/auth/me",
      headers: { cookie: `fa_session=${sessionCookie}` },
    });
    expect(me.statusCode).toBe(200);
    expect(me.json().player.username).toBe("alice_commander");

    await app.close();
  });

  it("issues single-use Launch Tickets, enforces single active Title Session, signs forward_auth headers with mutual Friends, and revokes on ban", async () => {
    const emailDelivery = new InMemoryEmailDelivery();
    const config = loadConfig({ FA_HEALTH_FAILURE_THRESHOLD: "2" });
    const manifests = new Map<string, TitleManifest>([
      ["empires-and-allies", makeEmpiresManifest()],
    ]);
    const { app, authService } = buildApp({
      config,
      emailDelivery,
      initialManifests: manifests,
    });

    async function registerAndLogin(username: string, email: string) {
      await app.inject({
        method: "POST",
        url: "/api/auth/signup",
        payload: { username, email, password: "Password123!", turnstileToken: "ok" },
      });
      const token = emailDelivery.sent[emailDelivery.sent.length - 1]!.token;
      await app.inject({
        method: "POST",
        url: "/api/auth/verify-email",
        payload: { token },
      });
      const loginRes = await app.inject({
        method: "POST",
        url: "/api/auth/login",
        payload: { identifier: username, password: "Password123!" },
      });
      return {
        player: loginRes.json().player as { id: string; username: string },
        cookie: extractCookie(loginRes.headers["set-cookie"], "fa_session"),
      };
    }

    const alice = await registerAndLogin("alice", "alice@outlook.com");
    const bob = await registerAndLogin("bob", "bob@yahoo.com");
    const admin = await registerAndLogin("site_admin", "admin@proton.me");
    await authService.promoteRole(admin.player.id, "Admin");

    // Mutual friend handshake
    const reqRes = await app.inject({
      method: "POST",
      url: "/api/friends/requests",
      headers: { cookie: `fa_session=${alice.cookie}` },
      payload: { targetUsername: "bob" },
    });
    expect(reqRes.statusCode).toBe(201);
    const requestId = reqRes.json().request.requestId as string;

    const acceptRes = await app.inject({
      method: "POST",
      url: `/api/friends/requests/${requestId}/accept`,
      headers: { cookie: `fa_session=${bob.cookie}` },
    });
    expect(acceptRes.statusCode).toBe(200);

    // Launch Web ticket #1
    const launch1 = await app.inject({
      method: "POST",
      url: "/api/titles/empires-and-allies/launch",
      headers: { cookie: `fa_session=${alice.cookie}` },
      payload: { channel: "Web" },
    });
    expect(launch1.statusCode).toBe(200);
    const ticket1 = launch1.json().ticket as string;

    // Redeem ticket #1
    const redeem1 = await app.inject({
      method: "GET",
      url: `/_fa/redeem?ticket=${ticket1}`,
      headers: { "x-fa-title-slug": "empires-and-allies" },
    });
    expect(redeem1.statusCode).toBe(302);
    expect(redeem1.headers.location).toBe("/ruffle.html");
    const titleCookie1 = extractCookie(redeem1.headers["set-cookie"], "fa_title_session");

    // Single-use: reusing ticket #1 fails
    const replay = await app.inject({
      method: "GET",
      url: `/_fa/redeem?ticket=${ticket1}`,
      headers: { "x-fa-title-slug": "empires-and-allies" },
    });
    expect(replay.statusCode).toBe(401);

    // forward_auth succeeds and returns valid HMAC-signed headers with Bob in X-FA-Friend-Ids
    const fwd1 = await app.inject({
      method: "GET",
      url: "/api/gateway/forward-auth",
      headers: {
        cookie: `fa_title_session=${titleCookie1}`,
        "x-fa-title-slug": "empires-and-allies",
      },
    });
    expect(fwd1.statusCode).toBe(200);
    const verified = verifyGatewayHeaders(
      fwd1.headers as Record<string, string | string[] | undefined>,
      {
        expectedTitleSlug: "empires-and-allies",
        secret: config.gatewayHmacSecret,
      },
    );
    expect(verified.ok).toBe(true);
    if (verified.ok) {
      expect(verified.identity.playerId).toBe(alice.player.id);
      expect(verified.identity.friendIds).toEqual([bob.player.id]);
    }

    // Launch Desktop ticket #2 -> supersedes titleCookie1!
    const launch2 = await app.inject({
      method: "POST",
      url: "/api/titles/empires-and-allies/launch",
      headers: { cookie: `fa_session=${alice.cookie}` },
      payload: { channel: "Desktop" },
    });
    expect(launch2.statusCode).toBe(200);
    expect(launch2.json().launchUrl).toContain("flasharcade://launch?");
    const redeem2 = await app.inject({
      method: "POST",
      url: "/api/gateway/redeem",
      payload: {
        ticket: launch2.json().ticket,
        title: "empires-and-allies",
        mode: "json",
      },
    });
    expect(redeem2.statusCode).toBe(200);
    const titleCookie2 = redeem2.json().sessionId as string;

    // Prior tab cookie #1 is immediately invalidated
    const fwdOld = await app.inject({
      method: "GET",
      url: "/api/gateway/forward-auth",
      headers: {
        cookie: `fa_title_session=${titleCookie1}`,
        "x-fa-title-slug": "empires-and-allies",
      },
    });
    expect(fwdOld.statusCode).toBe(401);

    // Maintenance blocks regular players, allows Admin bypass
    const maint = await app.inject({
      method: "PATCH",
      url: "/api/admin/titles/empires-and-allies/availability",
      headers: { cookie: `fa_session=${admin.cookie}` },
      payload: { availability: "Maintenance", reason: "Deploying patch" },
    });
    expect(maint.statusCode).toBe(200);

    const fwdDuringMaint = await app.inject({
      method: "GET",
      url: "/api/gateway/forward-auth",
      headers: {
        cookie: `fa_title_session=${titleCookie2}`,
        "x-fa-title-slug": "empires-and-allies",
      },
    });
    expect(fwdDuringMaint.statusCode).toBe(503);

    const adminLaunchMaint = await app.inject({
      method: "POST",
      url: "/api/titles/empires-and-allies/launch",
      headers: { cookie: `fa_session=${admin.cookie}` },
      payload: { channel: "Web" },
    });
    expect(adminLaunchMaint.statusCode).toBe(200);

    // Restore Online, then ban Alice -> immediate revocation of titleCookie2 and platform cookie
    await app.inject({
      method: "PATCH",
      url: "/api/admin/titles/empires-and-allies/availability",
      headers: { cookie: `fa_session=${admin.cookie}` },
      payload: { availability: "Online" },
    });

    const banRes = await app.inject({
      method: "POST",
      url: `/api/admin/players/${alice.player.id}/ban`,
      headers: { cookie: `fa_session=${admin.cookie}` },
      payload: { reason: "Abusive behavior" },
    });
    expect(banRes.statusCode).toBe(200);

    const fwdAfterBan = await app.inject({
      method: "GET",
      url: "/api/gateway/forward-auth",
      headers: {
        cookie: `fa_title_session=${titleCookie2}`,
        "x-fa-title-slug": "empires-and-allies",
      },
    });
    expect(fwdAfterBan.statusCode).toBe(401);

    const meAfterBan = await app.inject({
      method: "GET",
      url: "/api/auth/me",
      headers: { cookie: `fa_session=${alice.cookie}` },
    });
    expect(meAfterBan.statusCode).toBe(401);

    await app.close();
  });

  it("automatically downgrades an Online Title to Offline after consecutive /health probe failures and recovers", async () => {
    let healthy = false;
    const config = loadConfig({ FA_HEALTH_FAILURE_THRESHOLD: "2" });
    const manifests = new Map<string, TitleManifest>([
      ["empires-and-allies", makeEmpiresManifest()],
    ]);

    const { app, healthPoller } = buildApp({
      config,
      initialManifests: manifests,
      healthFetcher: async () => {
        if (!healthy) {
          return new Response(JSON.stringify({ status: "degraded" }), { status: 503 });
        }
        return new Response(
          JSON.stringify({
            status: "ok",
            titleSlug: "empires-and-allies",
            emulator: {
              repo: "https://github.com/AcidCaos/raisetheempires",
              pinnedCommit: "2065a43",
            },
            checks: { storage: "ok" },
            timestamp: new Date().toISOString(),
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      },
    });

    await healthPoller.pollTitle("empires-and-allies");
    let res = await app.inject({ method: "GET", url: "/api/titles/empires-and-allies" });
    expect(res.json().title.effectiveAvailability).toBe("Online");

    // Second consecutive failure crosses threshold -> auto-Offline
    await healthPoller.pollTitle("empires-and-allies");
    res = await app.inject({ method: "GET", url: "/api/titles/empires-and-allies" });
    expect(res.json().title.effectiveAvailability).toBe("Offline");
    expect(res.json().title.healthStatus).toBe("degraded");

    // Recovery -> back Online
    healthy = true;
    await healthPoller.pollTitle("empires-and-allies");
    res = await app.inject({ method: "GET", url: "/api/titles/empires-and-allies" });
    expect(res.json().title.effectiveAvailability).toBe("Online");
    expect(res.json().title.healthStatus).toBe("ok");

    await app.close();
  });
});
