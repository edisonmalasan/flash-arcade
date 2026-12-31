import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  PublicConfigResponseSchema,
  TitleManifestSchema,
  parseLauncherDeepLink,
  type CatalogTitleSummary,
  type TitleManifest,
} from "@flash-arcade/shared";
import { verifyAdminGrantHeaders, verifyGatewayHeaders } from "@flash-arcade/shared/node";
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

  it("discovers all 13 integrated Titles from titles/, launches every Title, and dispatches save resets", async () => {
    const repoTitlesDir = path.resolve(
      path.dirname(fileURLToPath(import.meta.url)),
      "..",
      "..",
      "..",
      "..",
      "titles",
    );
    const emailDelivery = new InMemoryEmailDelivery();
    const dispatchedResets: Array<{ titleSlug: string; internalPort: number; playerId: string }> = [];
    const { app } = buildApp({
      config: loadConfig({ FA_TITLES_DIR: repoTitlesDir }),
      emailDelivery,
      resetDispatcher: async (params) => {
        dispatchedResets.push({
          titleSlug: params.titleSlug,
          internalPort: params.internalPort,
          playerId: params.playerId,
        });
      },
    });

    const listRes = await app.inject({ method: "GET", url: "/api/titles" });
    expect(listRes.statusCode).toBe(200);
    const titles = listRes.json().titles as CatalogTitleSummary[];
    expect(titles).toHaveLength(13);

    const integrated = titles.filter((t) => t.integrated);
    expect(integrated).toHaveLength(13);
    expect(integrated.every((t) => t.effectiveAvailability === "Online")).toBe(true);

    // Register & login a Player to verify launching every integrated Title
    await app.inject({
      method: "POST",
      url: "/api/auth/signup",
      payload: {
        username: "catalog_tester",
        email: "catalog@gmail.com",
        password: "Password123!",
        turnstileToken: "ok",
      },
    });
    await app.inject({
      method: "POST",
      url: "/api/auth/verify-email",
      payload: { token: emailDelivery.sent[0]!.token },
    });
    const loginRes = await app.inject({
      method: "POST",
      url: "/api/auth/login",
      payload: { identifier: "catalog_tester", password: "Password123!" },
    });
    const cookie = extractCookie(loginRes.headers["set-cookie"], "fa_session");

    for (const t of integrated) {
      const channel = t.deliveryChannels.includes("Web") ? "Web" : "Desktop";
      const launch = await app.inject({
        method: "POST",
        url: `/api/titles/${t.slug}/launch`,
        headers: { cookie: `fa_session=${cookie}` },
        payload: { channel },
      });
      expect(launch.statusCode, t.slug).toBe(200);
      if (channel === "Desktop") {
        const parsed = parseLauncherDeepLink(launch.json().launchUrl);
        expect(parsed.titleSlug).toBe(t.slug);
        expect(parsed.runner).toBe(t.desktopRunner);
      } else {
        expect(launch.json().launchUrl).toContain(`://${t.slug}.play.`);
      }
    }

    // Save reset invokes downstream resetDispatcher
    const resetRes = await app.inject({
      method: "POST",
      url: "/api/titles/social-empires/save/reset",
      headers: { cookie: `fa_session=${cookie}` },
      payload: { confirmed: true },
    });
    expect(resetRes.statusCode).toBe(200);
    expect(dispatchedResets).toHaveLength(1);
    expect(dispatchedResets[0]!.titleSlug).toBe("social-empires");
    expect(dispatchedResets[0]!.internalPort).toBe(5051);

    await app.close();
  });

  it("enforces Admin-only progress-safe Admin Grants with HMAC signing, active-session revocation, bounds checks, and audit history", async () => {
    const emailDelivery = new InMemoryEmailDelivery();
    const config = loadConfig({
      FA_TITLE_UPSTREAM_OVERRIDES: "empires-and-allies=http://127.0.0.1:5050",
    });

    const manifestWithGrants = TitleManifestSchema.parse({
      ...makeEmpiresManifest(),
      adminGrants: {
        supported: true,
        endpoint: "/_fa/internal/admin-grant",
        activeSessionPolicy: "revoke_before_grant",
        requiresCharacterId: false,
        resources: [
          {
            key: "coins",
            label: "Coins",
            kind: "currency",
            minAmount: 1,
            maxAmount: 100000,
            maxTotalBalance: 1000000,
            description: "Safe coin balance addition.",
          },
          {
            key: "booster_pack",
            label: "Safe Consumable Item",
            kind: "consumable",
            minAmount: 1,
            maxAmount: 5,
            requiresItemId: true,
            allowedItemIds: ["energy_pack_small", "energy_pack_large"],
            description: "Safe allowlisted consumable item.",
          },
          {
            key: "level",
            label: "Player Level",
            kind: "stat",
            mode: "set",
            minAmount: 1,
            maxAmount: 99,
            maxTotalBalance: 99,
            description: "Sets player level and syncs XP.",
          },
        ],
        excludedFields: ["xp", "tutorial_step"],
        safetyNotes: "Locked SQLite WAL write; active Title Session revoked before write.",
      },
    });

    const dispatched: Array<{ url: string; resourceKey: string; amount: number }> = [];
    let balance = 1200;
    let level = 1;

    const { app, authService } = buildApp({
      config,
      emailDelivery,
      initialManifests: new Map([["empires-and-allies", manifestWithGrants]]),
      adminGrantDispatcher: async ({ url, headers, payload }) => {
        const verified = verifyAdminGrantHeaders(headers, payload, {
            expectedTitleSlug: "empires-and-allies",
            secret: config.gatewayHmacSecret,
          },
        );
        expect(verified.ok).toBe(true);
        dispatched.push({ url, resourceKey: payload.resourceKey, amount: payload.amount });
        if (payload.resourceKey === "level") {
          const before = level;
          level = payload.amount;
          return {
            status: 200,
            body: {
              ok: true,
              grantId: payload.grantId,
              idempotentReplay: false,
              titleSlug: payload.titleSlug,
              targetPlayerId: payload.targetPlayerId,
              resourceKey: payload.resourceKey,
              amountApplied: payload.amount,
              itemId: payload.itemId ?? null,
              characterId: payload.characterId ?? null,
              beforeBalance: before,
              afterBalance: level,
            },
          };
        }
        const before = balance;
        balance += payload.amount;
        return {
          status: 200,
          body: {
            ok: true,
            grantId: payload.grantId,
            idempotentReplay: false,
            titleSlug: payload.titleSlug,
            targetPlayerId: payload.targetPlayerId,
            resourceKey: payload.resourceKey,
            amountApplied: payload.amount,
            itemId: payload.itemId ?? null,
            characterId: payload.characterId ?? null,
            beforeBalance: before,
            afterBalance: balance,
            message: "Applied safely.",
          },
        };
      },
    });

    async function registerAndLogin(username: string, email: string) {
      await app.inject({
        method: "POST",
        url: "/api/auth/signup",
        payload: { username, email, password: "Password123!", turnstileToken: "ok" },
      });
      const token = emailDelivery.sent[emailDelivery.sent.length - 1]!.token;
      await app.inject({ method: "POST", url: "/api/auth/verify-email", payload: { token } });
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

    const alice = await registerAndLogin("alice_target", "alice_target@gmail.com");
    const admin = await registerAndLogin("arcade_admin", "arcade_admin@outlook.com");
    await authService.promoteRole(admin.player.id, "Admin");

    // Non-admin cannot search players, inspect capabilities, or issue grants
    const nonAdminSearch = await app.inject({
      method: "GET",
      url: "/api/admin/players?q=alice",
      headers: { cookie: `fa_session=${alice.cookie}` },
    });
    expect(nonAdminSearch.statusCode).toBe(403);

    const nonAdminGrant = await app.inject({
      method: "POST",
      url: "/api/admin/grants",
      headers: { cookie: `fa_session=${alice.cookie}` },
      payload: {
        targetPlayerId: alice.player.id,
        titleSlug: "empires-and-allies",
        resourceKey: "coins",
        amount: 500,
        reason: "Self grant attempt",
      },
    });
    expect(nonAdminGrant.statusCode).toBe(403);

    // Admin searches players and inspects safe grant capabilities
    const searchRes = await app.inject({
      method: "GET",
      url: "/api/admin/players?q=alice_target",
      headers: { cookie: `fa_session=${admin.cookie}` },
    });
    expect(searchRes.statusCode).toBe(200);
    expect(searchRes.json().players).toHaveLength(1);
    expect(searchRes.json().players[0].id).toBe(alice.player.id);

    const capsRes = await app.inject({
      method: "GET",
      url: "/api/admin/titles/empires-and-allies/grants/capabilities",
      headers: { cookie: `fa_session=${admin.cookie}` },
    });
    expect(capsRes.statusCode).toBe(200);
    expect(capsRes.json().adminGrants.supported).toBe(true);
    expect(capsRes.json().adminGrants.excludedFields).toContain("xp");

    // Out-of-bounds and unknown resources are rejected and still audited
    const badBounds = await app.inject({
      method: "POST",
      url: "/api/admin/grants",
      headers: { cookie: `fa_session=${admin.cookie}` },
      payload: {
        targetPlayerId: alice.player.id,
        titleSlug: "empires-and-allies",
        resourceKey: "coins",
        amount: 9999999,
        reason: "Way too large",
      },
    });
    expect(badBounds.statusCode).toBe(400);
    expect(badBounds.json().error.code).toBe("AMOUNT_OUT_OF_BOUNDS");

    const badResource = await app.inject({
      method: "POST",
      url: "/api/admin/grants",
      headers: { cookie: `fa_session=${admin.cookie}` },
      payload: {
        targetPlayerId: alice.player.id,
        titleSlug: "empires-and-allies",
        resourceKey: "xp",
        amount: 100,
        reason: "Attempt excluded field",
      },
    });
    expect(badResource.statusCode).toBe(400);
    expect(badResource.json().error.code).toBe("UNKNOWN_RESOURCE");

    // Give Alice an active Title Session first; revoke_before_grant MUST invalidate it before granting
    const launch = await app.inject({
      method: "POST",
      url: "/api/titles/empires-and-allies/launch",
      headers: { cookie: `fa_session=${alice.cookie}` },
      payload: { channel: "Web" },
    });
    const redeem = await app.inject({
      method: "GET",
      url: `/_fa/redeem?ticket=${launch.json().ticket}`,
      headers: { "x-fa-title-slug": "empires-and-allies" },
    });
    const activeTitleCookie = extractCookie(redeem.headers["set-cookie"], "fa_title_session");

    // Valid grant succeeds, revokes active Title Session, and uses FA_TITLE_UPSTREAM_OVERRIDES
    const grantRes = await app.inject({
      method: "POST",
      url: "/api/admin/grants",
      headers: { cookie: `fa_session=${admin.cookie}` },
      payload: {
        targetPlayerId: alice.player.id,
        titleSlug: "empires-and-allies",
        resourceKey: "coins",
        amount: 5000,
        reason: "Tournament winner reward",
      },
    });
    expect(grantRes.statusCode).toBe(201);
    const grantRecord = grantRes.json().grant;
    expect(grantRecord.outcome).toBe("succeeded");
    expect(grantRecord.beforeBalance).toBe(1200);
    expect(grantRecord.afterBalance).toBe(6200);
    expect(grantRecord.activeSessionRevoked).toBe(true);
    expect(dispatched).toEqual([
      {
        url: "http://127.0.0.1:5050/_fa/internal/admin-grant",
        resourceKey: "coins",
        amount: 5000,
      },
    ]);

    // Old active Title Session is now invalidated so stale Flash client cannot overwrite grant
    const fwdAfterGrant = await app.inject({
      method: "GET",
      url: "/api/gateway/forward-auth",
      headers: {
        cookie: `fa_title_session=${activeTitleCookie}`,
        "x-fa-title-slug": "empires-and-allies",
      },
    });
    expect(fwdAfterGrant.statusCode).toBe(401);

    // Set-mode level grant uses set wording & enforces range
    const badLevel = await app.inject({
      method: "POST",
      url: "/api/admin/grants",
      headers: { cookie: `fa_session=${admin.cookie}` },
      payload: {
        targetPlayerId: alice.player.id,
        titleSlug: "empires-and-allies",
        resourceKey: "level",
        amount: 100,
        reason: "Level too high",
      },
    });
    expect(badLevel.statusCode).toBe(400);
    expect(badLevel.json().error.code).toBe("AMOUNT_OUT_OF_BOUNDS");
    expect(badLevel.json().error.message).toContain("Target value");

    const setLevelRes = await app.inject({
      method: "POST",
      url: "/api/admin/grants",
      headers: { cookie: `fa_session=${admin.cookie}` },
      payload: {
        targetPlayerId: alice.player.id,
        titleSlug: "empires-and-allies",
        resourceKey: "level",
        amount: 35,
        reason: "Configure test player level",
      },
    });
    expect(setLevelRes.statusCode).toBe(201);
    expect(setLevelRes.json().grant).toMatchObject({
      resourceKey: "level",
      amount: 35,
      beforeBalance: 1,
      afterBalance: 35,
      outcome: "succeeded",
      outcomeMessage: "Set Player Level to 35.",
    });

    // Audit history contains succeeded + rejected entries
    const historyRes = await app.inject({
      method: "GET",
      url: `/api/admin/grants?targetPlayerId=${alice.player.id}`,
      headers: { cookie: `fa_session=${admin.cookie}` },
    });
    expect(historyRes.statusCode).toBe(200);
    const history = historyRes.json().grants as Array<{ outcome: string; outcomeCode: string }>;
    expect(history).toHaveLength(5);
    expect(history[0]!.outcome).toBe("succeeded");
    expect(history.filter((g) => g.outcome === "rejected")).toHaveLength(3);

    // Admin can explicitly revoke a Player's stale Title Session (used for reject_if_active Titles)
    const launchAgain = await app.inject({
      method: "POST",
      url: "/api/titles/empires-and-allies/launch",
      headers: { cookie: `fa_session=${alice.cookie}` },
      payload: { channel: "Web" },
    });
    const redeemAgain = await app.inject({
      method: "GET",
      url: `/_fa/redeem?ticket=${launchAgain.json().ticket}`,
      headers: { "x-fa-title-slug": "empires-and-allies" },
    });
    const activeCookie2 = extractCookie(redeemAgain.headers["set-cookie"], "fa_title_session");

    const revokeRes = await app.inject({
      method: "POST",
      url: `/api/admin/players/${alice.player.id}/titles/empires-and-allies/revoke-session`,
      headers: { cookie: `fa_session=${admin.cookie}` },
    });
    expect(revokeRes.statusCode).toBe(200);
    expect(revokeRes.json().revoked).toBe(true);

    const fwdRevoked = await app.inject({
      method: "GET",
      url: "/api/gateway/forward-auth",
      headers: {
        cookie: `fa_title_session=${activeCookie2}`,
        "x-fa-title-slug": "empires-and-allies",
      },
    });
    expect(fwdRevoked.statusCode).toBe(401);

    await app.close();
  });

  it("preserves non-default FA_PUBLIC_URL port in issued Title origins without duplicating an explicit suffix port", async () => {
    const emailDelivery = new InMemoryEmailDelivery();
    const manifests = new Map<string, TitleManifest>([
      ["empires-and-allies", makeEmpiresManifest()],
    ]);

    const { app: portInheritedApp } = buildApp({
      config: loadConfig({
        FA_PUBLIC_URL: "http://localhost:8080",
        FA_PLAY_SUBDOMAIN_SUFFIX: "play.localhost",
      }),
      emailDelivery,
      initialManifests: manifests,
    });

    await portInheritedApp.inject({
      method: "POST",
      url: "/api/auth/signup",
      payload: {
        username: "port_tester",
        email: "port_tester@gmail.com",
        password: "Password123!",
        turnstileToken: "ok",
      },
    });
    await portInheritedApp.inject({
      method: "POST",
      url: "/api/auth/verify-email",
      payload: { token: emailDelivery.sent[0]!.token },
    });
    const loginRes = await portInheritedApp.inject({
      method: "POST",
      url: "/api/auth/login",
      payload: { identifier: "port_tester", password: "Password123!" },
    });
    const cookie = extractCookie(loginRes.headers["set-cookie"], "fa_session");

    const launchRes = await portInheritedApp.inject({
      method: "POST",
      url: "/api/titles/empires-and-allies/launch",
      headers: { cookie: `fa_session=${cookie}` },
      payload: { channel: "Web" },
    });
    expect(launchRes.statusCode).toBe(200);
    expect(launchRes.json().titleOrigin).toBe("http://empires-and-allies.play.localhost:8080");
    expect(launchRes.json().launchUrl).toMatch(
      /^http:\/\/empires-and-allies\.play\.localhost:8080\/_fa\/redeem\?ticket=/,
    );
    await portInheritedApp.close();

    const emailDelivery2 = new InMemoryEmailDelivery();
    const { app: explicitSuffixPortApp } = buildApp({
      config: loadConfig({
        FA_PUBLIC_URL: "http://localhost:8080",
        FA_PLAY_SUBDOMAIN_SUFFIX: "play.localhost:9090",
      }),
      emailDelivery: emailDelivery2,
      initialManifests: manifests,
    });

    await explicitSuffixPortApp.inject({
      method: "POST",
      url: "/api/auth/signup",
      payload: {
        username: "port_tester_2",
        email: "port_tester_2@gmail.com",
        password: "Password123!",
        turnstileToken: "ok",
      },
    });
    await explicitSuffixPortApp.inject({
      method: "POST",
      url: "/api/auth/verify-email",
      payload: { token: emailDelivery2.sent[0]!.token },
    });
    const loginRes2 = await explicitSuffixPortApp.inject({
      method: "POST",
      url: "/api/auth/login",
      payload: { identifier: "port_tester_2", password: "Password123!" },
    });
    const cookie2 = extractCookie(loginRes2.headers["set-cookie"], "fa_session");

    const launchRes2 = await explicitSuffixPortApp.inject({
      method: "POST",
      url: "/api/titles/empires-and-allies/launch",
      headers: { cookie: `fa_session=${cookie2}` },
      payload: { channel: "Web" },
    });
    expect(launchRes2.statusCode).toBe(200);
    expect(launchRes2.json().titleOrigin).toBe("http://empires-and-allies.play.localhost:9090");
    await explicitSuffixPortApp.close();
  });

  it("enforces rate limiting, production secret guards, and strict CORS origin allowlisting", async () => {
    // Production fails closed on placeholder secrets / dev-bypass Turnstile
    expect(() =>
      loadConfig({
        NODE_ENV: "production",
        FA_GATEWAY_HMAC_SECRET: "dev-change-me-at-least-32-bytes-hmac-secret",
        FA_COOKIE_SECRET: "a-real-production-cookie-secret-32-chars!",
        FA_TURNSTILE_SECRET_KEY: "real-turnstile-secret",
      }),
    ).toThrow(/FA_GATEWAY_HMAC_SECRET/);

    expect(() =>
      loadConfig({
        NODE_ENV: "production",
        FA_GATEWAY_HMAC_SECRET: "a-real-production-hmac-secret-32-chars-ok!",
        FA_COOKIE_SECRET: "a-real-production-cookie-secret-32-chars!",
        FA_TURNSTILE_SECRET_KEY: "dev-bypass",
      }),
    ).toThrow(/FA_TURNSTILE_SECRET_KEY/);

    // Production CORS allows hub, *.play suffix, and Tauri launcher, but rejects untrusted origins
    const prodConfig = loadConfig({
      NODE_ENV: "production",
      FA_PUBLIC_URL: "https://arcade.example.org",
      FA_PLAY_SUBDOMAIN_SUFFIX: "play.arcade.example.org",
      FA_GATEWAY_HMAC_SECRET: "a-real-production-hmac-secret-32-chars-ok!",
      FA_COOKIE_SECRET: "a-real-production-cookie-secret-32-chars!",
      FA_TURNSTILE_SECRET_KEY: "real-turnstile-secret",
    });
    const { app: prodApp } = buildApp({ config: prodConfig });

    const okHub = await prodApp.inject({
      method: "GET",
      url: "/api/health",
      headers: { origin: "https://arcade.example.org" },
    });
    expect(okHub.headers["access-control-allow-origin"]).toBe("https://arcade.example.org");

    const okTauri = await prodApp.inject({
      method: "GET",
      url: "/api/health",
      headers: { origin: "tauri://localhost" },
    });
    expect(okTauri.headers["access-control-allow-origin"]).toBe("tauri://localhost");

    for (const androidOrigin of ["capacitor://localhost", "https://localhost", "http://localhost"]) {
      const okAndroid = await prodApp.inject({
        method: "GET",
        url: "/api/health",
        headers: { origin: androidOrigin },
      });
      expect(okAndroid.headers["access-control-allow-origin"]).toBe(androidOrigin);
    }

    const badOrigin = await prodApp.inject({
      method: "GET",
      url: "/api/health",
      headers: { origin: "https://evil.example.net" },
    });
    expect(badOrigin.headers["access-control-allow-origin"]).toBeUndefined();
    await prodApp.close();

    // Rate limiting returns 429 RATE_LIMITED with Retry-After on repeated verify attempts
    const { app: rlApp, authService } = buildApp({
      config: loadConfig({
        FA_SEED_ADMIN_USERNAME: "seeded_admin",
        FA_SEED_ADMIN_EMAIL: "seeded_admin@gmail.com",
        FA_SEED_ADMIN_PASSWORD: "AdminPassword123!",
        FA_SEED_PLAYER_USERNAME: "seeded_player",
        FA_SEED_PLAYER_EMAIL: "seeded_player@gmail.com",
        FA_SEED_PLAYER_PASSWORD: "Password123!",
      }),
    });

    const a1 = await authService.ensureSeedAdmin();
    const a2 = await authService.ensureSeedAdmin();
    expect(a1?.id).toBe(a2?.id);
    const p1 = await authService.ensureSeedPlayer();
    const p2 = await authService.ensureSeedPlayer();
    expect(p1?.id).toBe(p2?.id);
    expect(p1?.role).toBe("Player");

    let hit429 = false;
    for (let i = 0; i < 22; i += 1) {
      const r = await rlApp.inject({
        method: "POST",
        url: "/api/auth/verify-email",
        payload: { token: "00000000000000000000" },
      });
      if (r.statusCode === 429) {
        expect(r.json().error.code).toBe("RATE_LIMITED");
        expect(r.headers["retry-after"]).toBeTruthy();
        hit429 = true;
        break;
      }
    }
    expect(hit429).toBe(true);

    // Desktop Launcher cross-origin auth issues Bearer token only with explicit client-mode header
    const webLogin = await rlApp.inject({
      method: "POST",
      url: "/api/auth/login",
      payload: { identifier: "seeded_player", password: "Password123!" },
    });
    expect(webLogin.statusCode).toBe(200);
    expect(webLogin.json().sessionToken).toBeUndefined();

    const launcherLogin = await rlApp.inject({
      method: "POST",
      url: "/api/auth/login",
      payload: {
        identifier: "seeded_player",
        password: "Password123!",
        clientMode: "desktop-launcher",
      },
    });
    expect(launcherLogin.statusCode).toBe(200);
    const bearer = launcherLogin.json().sessionToken as string;
    expect(bearer.length).toBeGreaterThan(20);

    const meBearer = await rlApp.inject({
      method: "GET",
      url: "/api/auth/me",
      headers: { authorization: `Bearer ${bearer}` },
    });
    expect(meBearer.statusCode).toBe(200);
    expect(meBearer.json().player.username).toBe("seeded_player");

    await rlApp.inject({
      method: "POST",
      url: "/api/auth/logout",
      headers: { authorization: `Bearer ${bearer}` },
    });
    const meAfterLogout = await rlApp.inject({
      method: "GET",
      url: "/api/auth/me",
      headers: { authorization: `Bearer ${bearer}` },
    });
    expect(meAfterLogout.statusCode).toBe(401);
    await rlApp.close();
  });

  it("serves public config & downloads metadata, supports android-app session tokens, and issues Android launch responses", async () => {
    const repoTitlesDir = path.resolve(
      path.dirname(fileURLToPath(import.meta.url)),
      "..",
      "..",
      "..",
      "..",
      "titles",
    );
    const emailDelivery = new InMemoryEmailDelivery();
    const { app } = buildApp({
      config: loadConfig({
        FA_TITLES_DIR: repoTitlesDir,
        FA_TURNSTILE_SITE_KEY: "0x4AAAAAAA-public-key",
        FA_DOWNLOAD_WINDOWS_URL: "https://assets.flasharcade.local/FlashArcade-Setup.exe",
        FA_DOWNLOAD_WINDOWS_VERSION: "0.2.1",
        FA_DOWNLOAD_WINDOWS_SHA256: "a".repeat(64),
        FA_DOWNLOAD_ANDROID_URL: "https://assets.flasharcade.local/FlashArcade.apk",
        FA_DOWNLOAD_ANDROID_VERSION: "0.2.0",
        FA_DOWNLOAD_ANDROID_SHA256: "b".repeat(64),
        FA_DOWNLOAD_ANDROID_NINJA_SAGA_URL:
          "https://assets.flasharcade.local/FlashArcade-NinjaSaga-AIR.apk",
        FA_DOWNLOAD_ANDROID_NINJA_SAGA_SHA256: "c".repeat(64),
      }),
      emailDelivery,
    });

    const pubRes = await app.inject({
      method: "GET",
      url: "/api/config/public",
    });
    expect(pubRes.statusCode).toBe(200);
    const pub = PublicConfigResponseSchema.parse(pubRes.json());
    expect(pub.turnstileSiteKey).toBe("0x4AAAAAAA-public-key");
    expect(pub.downloads.windows).toMatchObject({
      available: true,
      filename: "FlashArcade-Setup.exe",
      version: "0.2.1",
      url: "https://assets.flasharcade.local/FlashArcade-Setup.exe",
      sha256: "a".repeat(64),
    });
    expect(pub.downloads.android).toMatchObject({
      available: true,
      filename: "FlashArcade.apk",
      version: "0.2.0",
      url: "https://assets.flasharcade.local/FlashArcade.apk",
      sha256: "b".repeat(64),
    });
    expect(pub.downloads.androidAirRunners["ninja-saga"]).toMatchObject({
      available: true,
      filename: "FlashArcade-NinjaSaga-AIR.apk",
      version: "0.2.0",
      url: "https://assets.flasharcade.local/FlashArcade-NinjaSaga-AIR.apk",
      sha256: "c".repeat(64),
    });
    expect(pub.downloads.androidAirRunners["backyard-monsters"]).toMatchObject({
      available: false,
      filename: "FlashArcade-BackyardMonsters-AIR.apk",
      url: null,
      sha256: null,
    });

    await app.inject({
      method: "POST",
      url: "/api/auth/signup",
      payload: {
        username: "android_player",
        email: "android_player@gmail.com",
        password: "Password123!",
        turnstileToken: "ok",
      },
    });
    await app.inject({
      method: "POST",
      url: "/api/auth/verify-email",
      payload: { token: emailDelivery.sent[0]!.token },
    });

    const webLogin = await app.inject({
      method: "POST",
      url: "/api/auth/login",
      payload: {
        identifier: "android_player",
        password: "Password123!",
        clientMode: "web",
      },
    });
    expect(webLogin.statusCode).toBe(200);
    expect(webLogin.json().sessionToken).toBeUndefined();

    const androidLogin = await app.inject({
      method: "POST",
      url: "/api/auth/login",
      payload: {
        identifier: "android_player",
        password: "Password123!",
        clientMode: "android-app",
      },
    });
    expect(androidLogin.statusCode).toBe(200);
    const androidToken = androidLogin.json().sessionToken as string;
    expect(typeof androidToken).toBe("string");
    expect(androidToken.length).toBeGreaterThan(20);

    const androidHeaderLogin = await app.inject({
      method: "POST",
      url: "/api/auth/login",
      headers: { "x-fa-client-mode": "android-app" },
      payload: {
        identifier: "android_player",
        password: "Password123!",
      },
    });
    expect(androidHeaderLogin.statusCode).toBe(200);
    expect(typeof androidHeaderLogin.json().sessionToken).toBe("string");

    // Ruffle WebView Android launch
    const eaLaunch = await app.inject({
      method: "POST",
      url: "/api/titles/empires-and-allies/launch",
      headers: { authorization: `Bearer ${androidToken}` },
      payload: { channel: "Android" },
    });
    expect(eaLaunch.statusCode).toBe(200);
    expect(eaLaunch.json().androidRunner).toBe("ruffle-webview");
    expect(eaLaunch.json().desktopRunner).toBe("ppapi-kiosk");
    expect(eaLaunch.json().launchUrl).toContain("/_fa/redeem?ticket=");

    // Adobe AIR Android launch
    const nsLaunch = await app.inject({
      method: "POST",
      url: "/api/titles/ninja-saga/launch",
      headers: { authorization: `Bearer ${androidToken}` },
      payload: { channel: "Android" },
    });
    expect(nsLaunch.statusCode).toBe(200);
    expect(nsLaunch.json().androidRunner).toBe("adobe-air-android");
    expect(nsLaunch.json().desktopRunner).toBe("adobe-air");
    expect(nsLaunch.json().launchUrl).toContain("flasharcade://launch?");
    expect(nsLaunch.json().launchUrl).toContain("runner=adobe-air-android");
    expect(nsLaunch.json().launchUrl).toContain("pkg=org.flasharcade.air.ninjasaga");

    // Desktop-only Title rejects Android channel
    const fvLaunch = await app.inject({
      method: "POST",
      url: "/api/titles/farmville/launch",
      headers: { authorization: `Bearer ${androidToken}` },
      payload: { channel: "Android" },
    });
    expect(fvLaunch.statusCode).toBe(400);
    expect(fvLaunch.json().error.code).toBe("CHANNEL_NOT_SUPPORTED");

    await app.close();
  });

  it("allows an authenticated Player to revoke their own active Title Session", async () => {
    const emailDelivery = new InMemoryEmailDelivery();
    const manifests = new Map<string, TitleManifest>([
      ["empires-and-allies", makeEmpiresManifest()],
    ]);
    const { app, dataStore } = buildApp({
      emailDelivery,
      initialManifests: manifests,
    });

    // Unauthenticated revocation returns 401
    const unauth = await app.inject({
      method: "POST",
      url: "/api/titles/empires-and-allies/session/revoke",
      payload: {},
    });
    expect(unauth.statusCode).toBe(401);

    await app.inject({
      method: "POST",
      url: "/api/auth/signup",
      payload: {
        username: "exit_player",
        email: "exit_player@gmail.com",
        password: "Password123!",
        turnstileToken: "ok",
      },
    });
    await app.inject({
      method: "POST",
      url: "/api/auth/verify-email",
      payload: { token: emailDelivery.sent[0]!.token },
    });
    const loginRes = await app.inject({
      method: "POST",
      url: "/api/auth/login",
      payload: { identifier: "exit_player", password: "Password123!" },
    });
    const playerId = loginRes.json().player.id as string;
    const cookie = extractCookie(loginRes.headers["set-cookie"], "fa_session");

    // Unknown title returns 404
    const unknown = await app.inject({
      method: "POST",
      url: "/api/titles/does-not-exist/session/revoke",
      headers: { cookie: `fa_session=${cookie}` },
      payload: {},
    });
    expect(unknown.statusCode).toBe(404);

    // Mint & redeem a Web Launch Ticket
    const launchRes = await app.inject({
      method: "POST",
      url: "/api/titles/empires-and-allies/launch",
      headers: { cookie: `fa_session=${cookie}` },
      payload: { channel: "Web" },
    });
    expect(launchRes.statusCode).toBe(200);
    const redeemRes = await app.inject({
      method: "GET",
      url: `/_fa/redeem?ticket=${launchRes.json().ticket}`,
      headers: { "x-fa-title-slug": "empires-and-allies" },
    });
    expect(redeemRes.statusCode).toBe(302);
    const titleCookie = extractCookie(redeemRes.headers["set-cookie"], "fa_title_session");

    // Session is valid before revoke
    const fwdBefore = await app.inject({
      method: "GET",
      url: "/api/gateway/forward-auth",
      headers: {
        cookie: `fa_title_session=${titleCookie}`,
        "x-fa-title-slug": "empires-and-allies",
      },
    });
    expect(fwdBefore.statusCode).toBe(200);

    // Player revokes own active session
    const revokeRes = await app.inject({
      method: "POST",
      url: "/api/titles/empires-and-allies/session/revoke",
      headers: { cookie: `fa_session=${cookie}` },
      payload: {},
    });
    expect(revokeRes.statusCode).toBe(200);
    expect(revokeRes.json()).toEqual({
      ok: true,
      titleSlug: "empires-and-allies",
      revoked: true,
    });

    // Forward-auth now rejects the revoked session cookie with 401
    const fwdAfter = await app.inject({
      method: "GET",
      url: "/api/gateway/forward-auth",
      headers: {
        cookie: `fa_title_session=${titleCookie}`,
        "x-fa-title-slug": "empires-and-allies",
      },
    });
    expect(fwdAfter.statusCode).toBe(401);

    // Revoking again succeeds idempotently with revoked: false
    const revokeAgain = await app.inject({
      method: "POST",
      url: "/api/titles/empires-and-allies/session/revoke",
      headers: { cookie: `fa_session=${cookie}` },
      payload: {},
    });
    expect(revokeAgain.statusCode).toBe(200);
    expect(revokeAgain.json()).toEqual({
      ok: true,
      titleSlug: "empires-and-allies",
      revoked: false,
    });

    // Audit log recorded
    const logs = await dataStore.listAuditLogs();
    const exited = logs.find(
      (entry) =>
        entry.action === "title_session.exited_by_player" &&
        entry.actorPlayerId === playerId &&
        entry.targetId === "empires-and-allies",
    );
    expect(exited).toBeTruthy();

    await app.close();
  });
});
