import { describe, expect, it } from "vitest";
import {
  AdapterHealthResponseSchema,
  DEFAULT_TITLE_CATALOG,
  TitleManifestSchema,
  buildLauncherDeepLink,
  isAllowedPlayOrigin,
  isTrustedEmailDomain,
  parseLauncherDeepLink,
  parseTrustedEmailDomains,
} from "../index.js";
import { signGatewayHeaders, verifyGatewayHeaders } from "../headers-node.js";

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
});

describe("@flash-arcade/shared catalog & health schemas", () => {
  it("seeds all 13 titles with 10 Tier 1/2 active and 3 Tier 3 deferred", () => {
    expect(DEFAULT_TITLE_CATALOG).toHaveLength(13);
    expect(DEFAULT_TITLE_CATALOG.filter((t) => t.tier <= 2)).toHaveLength(10);
    expect(DEFAULT_TITLE_CATALOG.filter((t) => t.tier === 3 && t.wave === "deferred")).toHaveLength(3);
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
});
