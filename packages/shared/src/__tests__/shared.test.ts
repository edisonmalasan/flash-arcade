import { describe, expect, it } from "vitest";
import {
  ANDROID_AIR_PACKAGES,
  AdapterHealthResponseSchema,
  DEFAULT_TITLE_CATALOG,
  LoginInputSchema,
  PublicConfigResponseSchema,
  TitleAdminGrantsConfigSchema,
  TitleManifestSchema,
  buildAndroidAirDeepLink,
  buildLauncherDeepLink,
  isAllowedPlayOrigin,
  isTrustedEmailDomain,
  parseLauncherDeepLink,
  parseTrustedEmailDomains,
} from "../index.js";
import {
  signAdminGrantHeaders,
  signGatewayHeaders,
  verifyAdminGrantHeaders,
  verifyGatewayHeaders,
} from "../headers-node.js";

describe("@flash-arcade/shared gateway HMAC headers", () => {
  const secret = "super-secret-gateway-hmac-key-32bytes";

  it("signs and verifies valid gateway headers", () => {
    const signed = signGatewayHeaders(
      {
        playerId: "11111111-1111-4111-8111-111111111111",
        playerName: "ace_commander",
        playerRole: "Player",
        titleSlug: "empires-and-allies",
        sessionId: "sess-abc-123",
        friendIds: ["b-id", "a-id", "a-id"],
        timestamp: 1_700_000_000,
      },
      secret,
    );

    expect(signed["X-FA-Friend-Ids"]).toBe("a-id,b-id");

    const verified = verifyGatewayHeaders(signed, {
      expectedTitleSlug: "empires-and-allies",
      secret,
      nowSeconds: 1_700_000_030,
    });
    expect(verified.ok).toBe(true);
    if (verified.ok) {
      expect(verified.identity.playerId).toBe("11111111-1111-4111-8111-111111111111");
      expect(verified.identity.friendIds).toEqual(["a-id", "b-id"]);
    }
  });

  it("rejects tampered friend list, wrong title slug, and expired timestamps", () => {
    const signed = signGatewayHeaders(
      {
        playerId: "11111111-1111-4111-8111-111111111111",
        playerName: "ace_commander",
        playerRole: "Player",
        titleSlug: "empires-and-allies",
        sessionId: "sess-abc-123",
        friendIds: ["friend-1"],
        timestamp: 1_700_000_000,
      },
      secret,
    );

    const tampered = verifyGatewayHeaders(
      { ...signed, "X-FA-Friend-Ids": "friend-1,injected-stranger" },
      { expectedTitleSlug: "empires-and-allies", secret, nowSeconds: 1_700_000_010 },
    );
    expect(tampered.ok).toBe(false);
    if (!tampered.ok) expect(tampered.code).toBe("INVALID_SIGNATURE");

    const wrongSlug = verifyGatewayHeaders(signed, {
      expectedTitleSlug: "social-empires",
      secret,
      nowSeconds: 1_700_000_010,
    });
    expect(wrongSlug.ok).toBe(false);
    if (!wrongSlug.ok) expect(wrongSlug.code).toBe("TITLE_SLUG_MISMATCH");

    const expired = verifyGatewayHeaders(signed, {
      expectedTitleSlug: "empires-and-allies",
      secret,
      nowSeconds: 1_700_000_600,
    });
    expect(expired.ok).toBe(false);
    if (!expired.ok) expect(expired.code).toBe("EXPIRED_TIMESTAMP");
  });
});

describe("@flash-arcade/shared trusted email domain allowlist", () => {
  it("accepts configured trusted providers and rejects temp-mail or unknown domains", () => {
    expect(isTrustedEmailDomain("Player@Gmail.com")).toBe(true);
    expect(isTrustedEmailDomain("hero@outlook.com")).toBe(true);
    expect(isTrustedEmailDomain("retro@proton.me")).toBe(true);
    expect(isTrustedEmailDomain("throwaway@mailinator.com")).toBe(false);
    expect(isTrustedEmailDomain("spam@10minutemail.com")).toBe(false);
    expect(isTrustedEmailDomain("custom@myrandomdomain.xyz")).toBe(false);

    const custom = parseTrustedEmailDomains("gmail.com, custom.edu");
    expect(isTrustedEmailDomain("student@custom.edu", custom)).toBe(true);
    expect(isTrustedEmailDomain("user@yahoo.com", custom)).toBe(false);
  });
});

describe("@flash-arcade/shared launcher deep links & origins", () => {
  it("round-trips flasharcade:// deep links and validates *.play.<domain> origins", () => {
    const uri = buildLauncherDeepLink({
      titleSlug: "social-empires",
      ticket: "ticket-1234567890abcdef",
      origin: "https://social-empires.play.flasharcade.local",
      runner: "ppapi-kiosk",
    });
    const parsed = parseLauncherDeepLink(uri);
    expect(parsed.titleSlug).toBe("social-empires");
    expect(parsed.runner).toBe("ppapi-kiosk");

    expect(
      isAllowedPlayOrigin("https://social-empires.play.flasharcade.local/_fa/redeem", "play.flasharcade.local"),
    ).toBe(true);
    expect(
      isAllowedPlayOrigin("https://evil.example.com/", "play.flasharcade.local"),
    ).toBe(false);
    expect(
      isAllowedPlayOrigin("https://a.b.play.flasharcade.local/", "play.flasharcade.local"),
    ).toBe(false);
  });

  it("builds Android AIR deep links with default and custom package names", () => {
    expect(ANDROID_AIR_PACKAGES["ninja-saga"]).toBe("org.flasharcade.air.ninjasaga");
    expect(ANDROID_AIR_PACKAGES["backyard-monsters"]).toBe("org.flasharcade.air.bym");

    const nsUri = buildAndroidAirDeepLink({
      titleSlug: "ninja-saga",
      ticket: "ticket-1234567890abcdef",
      origin: "https://ninja-saga.play.flasharcade.local",
    });
    const parsedNs = new URL(nsUri);
    expect(parsedNs.protocol).toBe("flasharcade:");
    expect(parsedNs.hostname).toBe("launch");
    expect(parsedNs.searchParams.get("title")).toBe("ninja-saga");
    expect(parsedNs.searchParams.get("ticket")).toBe("ticket-1234567890abcdef");
    expect(parsedNs.searchParams.get("origin")).toBe("https://ninja-saga.play.flasharcade.local");
    expect(parsedNs.searchParams.get("runner")).toBe("adobe-air-android");
    expect(parsedNs.searchParams.get("pkg")).toBe("org.flasharcade.air.ninjasaga");

    const customUri = buildAndroidAirDeepLink({
      titleSlug: "backyard-monsters",
      ticket: "ticket-abcdef1234567890",
      origin: "https://backyard-monsters.play.flasharcade.local",
      packageName: "org.example.custom.bym",
    });
    expect(new URL(customUri).searchParams.get("pkg")).toBe("org.example.custom.bym");
  });
});

describe("@flash-arcade/shared catalog & health schemas", () => {
  it("seeds all 13 active titles with verified Web/Ruffle, HTML5, Desktop, and Android channels", () => {
    expect(DEFAULT_TITLE_CATALOG).toHaveLength(13);
    expect(DEFAULT_TITLE_CATALOG.filter((t) => t.tier <= 2)).toHaveLength(10);
    expect(DEFAULT_TITLE_CATALOG.filter((t) => t.tier === 3 && t.wave === "v1")).toHaveLength(3);

    const bySlug = new Map(DEFAULT_TITLE_CATALOG.map((t) => [t.slug, t]));
    for (const slug of [
      "empires-and-allies",
      "social-empires",
      "social-wars",
      "pet-society",
      "restaurant-city",
      "millionaire-city",
    ]) {
      expect(bySlug.get(slug)?.deliveryChannels, slug).toEqual(["Web", "Desktop", "Android"]);
      expect(bySlug.get(slug)?.androidRunner, slug).toBe("ruffle-webview");
    }

    for (const slug of ["wild-ones", "car-town", "tetris-battle", "neon-nights-club"]) {
      expect(bySlug.get(slug)?.deliveryChannels, slug).toEqual(["Web", "Android"]);
      expect(bySlug.get(slug)?.androidRunner, slug).toBe("ruffle-webview");
    }

    expect(bySlug.get("ninja-saga")?.deliveryChannels).toEqual(["Desktop", "Android"]);
    expect(bySlug.get("ninja-saga")?.androidRunner).toBe("adobe-air-android");
    expect(bySlug.get("backyard-monsters")?.deliveryChannels).toEqual(["Desktop", "Android"]);
    expect(bySlug.get("backyard-monsters")?.androidRunner).toBe("adobe-air-android");

    expect(bySlug.get("farmville")?.deliveryChannels).toEqual(["Desktop"]);
    expect(bySlug.get("farmville")?.androidRunner).toBe("none");

    expect(
      LoginInputSchema.parse({
        identifier: "player1",
        password: "Password123!",
        clientMode: "android-app",
      }).clientMode,
    ).toBe("android-app");

    const publicCfg = PublicConfigResponseSchema.parse({
      domain: "flasharcade.local",
      publicUrl: "https://flasharcade.local",
      playSubdomainSuffix: "play.flasharcade.local",
      turnstileSiteKey: "0x4AAAAAAA-test",
      downloads: {
        windows: {
          available: true,
          filename: "FlashArcade-Setup.exe",
          version: "0.1.0",
          url: "https://assets.flasharcade.local/FlashArcade-Setup.exe",
          sha256: "a".repeat(64),
          notes: "Windows app",
        },
        android: {
          available: false,
          filename: "FlashArcade.apk",
          version: "0.1.0",
          url: null,
          sha256: null,
          notes: "Android app",
        },
        androidAirRunners: {},
      },
    });
    expect(publicCfg.turnstileSiteKey).toBe("0x4AAAAAAA-test");
  });

  it("validates a conforming TitleManifest and AdapterHealthResponse", () => {
    const manifest = TitleManifestSchema.parse({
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
    expect(manifest.slug).toBe("empires-and-allies");
    expect(manifest.runtime.androidRunner).toBe("none");

    const health = AdapterHealthResponseSchema.parse({
      status: "ok",
      titleSlug: "empires-and-allies",
      emulator: {
        repo: "https://github.com/AcidCaos/raisetheempires",
        pinnedCommit: "2065a43",
      },
      checks: { storage: "ok", assets: "ok" },
      timestamp: new Date().toISOString(),
    });
    expect(health.status).toBe("ok");
  });

  it("validates adminGrants config and signs/verifies internal Admin Grant HMAC headers", () => {
    const cfg = TitleAdminGrantsConfigSchema.parse({
      supported: true,
      endpoint: "/_fa/internal/admin-grant",
      activeSessionPolicy: "revoke_before_grant",
      resources: [
        {
          key: "coins",
          label: "Coins",
          kind: "currency",
          minAmount: 1,
          maxAmount: 500000,
          maxTotalBalance: 99999999,
          description: "Safe coins addition",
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
      safetyNotes: "Locked via SQLite WAL transaction.",
    });
    expect(cfg.resources).toHaveLength(2);
    expect(cfg.resources[0]?.mode).toBe("add");
    expect(cfg.resources[1]?.mode).toBe("set");

    const secret = "super-secret-gateway-hmac-key-32bytes";
    const body = {
      grantId: "33333333-3333-4333-8333-333333333333",
      titleSlug: "empires-and-allies",
      targetPlayerId: "11111111-1111-4111-8111-111111111111",
      adminPlayerId: "22222222-2222-4222-8222-222222222222",
      resourceKey: "coins",
      amount: 5000,
      itemId: null,
      characterId: null,
    };
    const headers = signAdminGrantHeaders({ ...body, timestamp: 1_700_000_000 }, secret);
    const ok = verifyAdminGrantHeaders(headers, body, {
      expectedTitleSlug: "empires-and-allies",
      secret,
      nowSeconds: 1_700_000_020,
    });
    expect(ok.ok).toBe(true);

    // Tampered amount fails
    const tampered = verifyAdminGrantHeaders(
      headers,
      { ...body, amount: 999999 },
      {
        expectedTitleSlug: "empires-and-allies",
        secret,
        nowSeconds: 1_700_000_020,
      },
    );
    expect(tampered.ok).toBe(false);
    if (!tampered.ok) expect(tampered.code).toBe("INVALID_SIGNATURE");

    // Wrong slug fails
    const wrongSlug = verifyAdminGrantHeaders(headers, body, {
      expectedTitleSlug: "social-empires",
      secret,
      nowSeconds: 1_700_000_020,
    });
    expect(wrongSlug.ok).toBe(false);
    if (!wrongSlug.ok) expect(wrongSlug.code).toBe("TITLE_SLUG_MISMATCH");
  });
});
