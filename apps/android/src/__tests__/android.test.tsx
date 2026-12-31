import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildAndroidAirDeepLink } from "@flash-arcade/shared";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  HUB_URL_STORAGE_KEY,
  SESSION_TOKEN_STORAGE_KEY,
  createAndroidApi,
} from "../android-api.js";
import {
  isNativeAndroid,
  isPackageInstalled,
  launchAirPackage,
  setLandscapeMode,
} from "../android-bridge.js";
import {
  classifyTitleForAndroid,
  derivePlaySubdomainSuffix,
  enrichCatalogTitles,
  getFallbackCatalogTitles,
  validateAndroidLaunchTarget,
} from "../android-catalog.js";
import { AndroidApp } from "../App.js";
import { AirHandoffModal } from "../components/AirHandoffModal.js";
import { GameStage } from "../components/GameStage.js";
import { TouchController, dispatchVirtualKey } from "../components/TouchController.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const appRoot = path.resolve(__dirname, "..", "..");

function createMemoryStorage(): Storage {
  const store = new Map<string, string>();
  return {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(key: string) {
      return store.has(key) ? store.get(key)! : null;
    },
    key(index: number) {
      return Array.from(store.keys())[index] ?? null;
    },
    removeItem(key: string) {
      store.delete(key);
    },
    setItem(key: string, value: string) {
      store.set(key, String(value));
    },
  };
}

describe("@flash-arcade/android playability gating", () => {
  it("classifies all 13 catalog Titles accurately for Android", () => {
    const titles = getFallbackCatalogTitles();
    const bySlug = new Map(titles.map((t) => [t.slug, t.playability]));

    // Ruffle / HTML5 WebView playable titles (10 total)
    for (const webSlug of [
      "empires-and-allies",
      "social-empires",
      "social-wars",
      "pet-society",
      "restaurant-city",
      "millionaire-city",
      "wild-ones",
      "car-town",
      "tetris-battle",
      "neon-nights-club",
    ]) {
      expect(bySlug.get(webSlug)?.kind, webSlug).toBe("ruffle-webview");
      expect(bySlug.get(webSlug)?.playable, webSlug).toBe(true);
    }
    expect(bySlug.get("wild-ones")?.touchControlsRecommended).toBe(true);
    expect(bySlug.get("tetris-battle")?.touchControlsRecommended).toBe(true);

    // Native Adobe AIR Android companions (2 total)
    expect(bySlug.get("ninja-saga")?.kind).toBe("adobe-air-android");
    expect(bySlug.get("ninja-saga")?.playable).toBe(true);
    expect(bySlug.get("ninja-saga")?.companionPackageName).toBe(
      "org.flasharcade.air.ninjasaga",
    );
    expect(bySlug.get("backyard-monsters")?.kind).toBe("adobe-air-android");
    expect(bySlug.get("backyard-monsters")?.playable).toBe(true);
    expect(bySlug.get("backyard-monsters")?.companionPackageName).toBe(
      "org.flasharcade.air.bym",
    );

    // PC Desktop-only title must be blocked on Android
    const fv = bySlug.get("farmville");
    expect(fv?.kind).toBe("desktop-only");
    expect(fv?.playable).toBe(false);
    expect(fv?.reason).toContain("FlashArcade-Setup.exe");
  });

  it("dynamically respects live deliveryChannels containing 'Android'", () => {
    const promoted = classifyTitleForAndroid({
      slug: "farmville",
      deliveryChannels: ["Desktop", "Android"],
      clientRuntimes: ["Ruffle WASM"],
    });
    expect(promoted.kind).toBe("ruffle-webview");
    expect(promoted.playable).toBe(true);

    const customAir = classifyTitleForAndroid({
      slug: "future-air-game",
      deliveryChannels: ["Android"],
      desktopRunner: "adobe-air",
    });
    expect(customAir.kind).toBe("adobe-air-android");
    expect(customAir.playable).toBe(true);

    const enriched = enrichCatalogTitles([
      {
        slug: "empires-and-allies",
        name: "Empires & Allies",
        tier: 1,
        wave: "v0.1",
        description: "Island strategy builder",
        upstreamRepo: null,
        license: "GPL-3.0",
        clientRuntimes: ["Ruffle WASM"],
        deliveryChannels: ["Web", "Desktop"],
        desktopRunner: "ppapi-kiosk",
        androidRunner: "ruffle-webview",
        socialProjectionMode: "friend_filtered",
        desiredAvailability: "Online",
        effectiveAvailability: "Online",
        integrated: true,
        healthStatus: "ok",
        lastHealthCheckAt: null,
        adminGrantsSupported: false,
      },
    ]);
    expect(enriched).toHaveLength(1);
    expect(enriched[0].playability.kind).toBe("ruffle-webview");
  });
});

describe("@flash-arcade/android origin lock & launch validation", () => {
  it("derives play subdomain suffixes for local, emulator, and production Hubs", () => {
    expect(derivePlaySubdomainSuffix("http://localhost:8080")).toBe("play.localhost");
    expect(derivePlaySubdomainSuffix("http://127.0.0.1:8080")).toBe("play.localhost");
    expect(derivePlaySubdomainSuffix("http://10.0.2.2:8080")).toBe("play.10.0.2.2");
    expect(derivePlaySubdomainSuffix("https://arcade.example.org")).toBe("play.arcade.example.org");
  });

  it("validates trusted Ruffle WebView redeem URLs and rejects untrusted origins", () => {
    const valid = validateAndroidLaunchTarget(
      "https://wild-ones.play.flasharcade.local/_fa/redeem?ticket=0123456789abcdef0123456789abcdef",
      "play.flasharcade.local",
      "ruffle-webview",
    );
    expect(valid.ok).toBe(true);
    if (valid.ok) {
      expect(valid.mode).toBe("ruffle-webview");
      expect(valid.origin).toBe("https://wild-ones.play.flasharcade.local");
      expect(valid.ticket).toBe("0123456789abcdef0123456789abcdef");
    }

    const evilOrigin = validateAndroidLaunchTarget(
      "https://evil.example.com/_fa/redeem?ticket=0123456789abcdef0123456789abcdef",
      "play.flasharcade.local",
      "ruffle-webview",
    );
    expect(evilOrigin.ok).toBe(false);
    if (!evilOrigin.ok) {
      expect(evilOrigin.reason).toMatch(/untrusted/i);
    }

    const wrongPath = validateAndroidLaunchTarget(
      "https://wild-ones.play.flasharcade.local/game?ticket=0123456789abcdef0123456789abcdef",
      "play.flasharcade.local",
      "ruffle-webview",
    );
    expect(wrongPath.ok).toBe(false);

    const missingTicket = validateAndroidLaunchTarget(
      "https://wild-ones.play.flasharcade.local/_fa/redeem",
      "play.flasharcade.local",
      "ruffle-webview",
    );
    expect(missingTicket.ok).toBe(false);

    const deepLinkForRuffle = validateAndroidLaunchTarget(
      "flasharcade://launch?title=wild-ones&ticket=0123456789abcdef0123456789abcdef&origin=https%3A%2F%2Fwild-ones.play.flasharcade.local&runner=none",
      "play.flasharcade.local",
      "ruffle-webview",
    );
    expect(deepLinkForRuffle.ok).toBe(false);
  });

  it.each(["ninja-saga", "backyard-monsters"])("preserves Hub-issued Android AIR links for %s", (titleSlug) => {
    const link = buildAndroidAirDeepLink({
      titleSlug,
      origin: `https://${titleSlug}.play.example.test`,
      ticket: "fresh-android-air-ticket",
    });
    expect(validateAndroidLaunchTarget(link, "play.example.test", "adobe-air-android")).toMatchObject({
      ok: true, titleSlug, targetUrl: link, mode: "adobe-air-android",
    });
    const wrongRunner = link.replace("runner=adobe-air-android", "runner=ppapi-kiosk");
    expect(validateAndroidLaunchTarget(wrongRunner, "play.example.test", "adobe-air-android").ok).toBe(false);
  });

  it("validates Adobe AIR companion deep links and redeem URLs while blocking untrusted origins", () => {
    const deepLinkOk = validateAndroidLaunchTarget(
      "flasharcade://launch?title=ninja-saga&ticket=0123456789abcdef0123456789abcdef&origin=https%3A%2F%2Fninja-saga.play.flasharcade.local&runner=adobe-air",
      "play.flasharcade.local",
      "adobe-air-android",
    );
    expect(deepLinkOk.ok).toBe(true);
    if (deepLinkOk.ok) {
      expect(deepLinkOk.mode).toBe("adobe-air-android");
      expect(deepLinkOk.titleSlug).toBe("ninja-saga");
    }

    const redeemOk = validateAndroidLaunchTarget(
      "https://backyard-monsters.play.flasharcade.local/_fa/redeem?ticket=0123456789abcdef0123456789abcdef",
      "play.flasharcade.local",
      "adobe-air-android",
    );
    expect(redeemOk.ok).toBe(true);

    const evilDeepLink = validateAndroidLaunchTarget(
      "flasharcade://launch?title=ninja-saga&ticket=0123456789abcdef0123456789abcdef&origin=https%3A%2F%2Fevil.example.com&runner=adobe-air",
      "play.flasharcade.local",
      "adobe-air-android",
    );
    expect(evilDeepLink.ok).toBe(false);
    if (!evilDeepLink.ok) {
      expect(evilDeepLink.reason).toMatch(/untrusted/i);
    }
  });
});

describe("@flash-arcade/android API client & native bridge", () => {
  const originalLocalStorage = globalThis.localStorage;
  const originalWindow = globalThis.window;

  beforeEach(() => {
    Object.defineProperty(globalThis, "localStorage", {
      value: createMemoryStorage(),
      configurable: true,
      writable: true,
    });
  });

  afterEach(() => {
    Object.defineProperty(globalThis, "localStorage", {
      value: originalLocalStorage,
      configurable: true,
      writable: true,
    });
    if (originalWindow === undefined) {
      // @ts-expect-error cleanup test global
      delete globalThis.window;
    } else {
      Object.defineProperty(globalThis, "window", {
        value: originalWindow,
        configurable: true,
        writable: true,
      });
    }
  });

  it("sends clientMode='android-app', stores Bearer token, and attaches Authorization on authenticated calls", async () => {
    const requests: Array<{
      url: string;
      method: string;
      headers: Record<string, string>;
      body?: string;
    }> = [];

    const fakeFetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      const headers = (init?.headers ?? {}) as Record<string, string>;
      requests.push({
        url,
        method: init?.method ?? "GET",
        headers,
        body: typeof init?.body === "string" ? init.body : undefined,
      });

      if (url.endsWith("/api/auth/login")) {
        return new Response(
          JSON.stringify({
            player: {
              id: "00000000-0000-4000-8000-000000000001",
              username: "android_player",
              email: "android@gmail.com",
              emailVerified: true,
              role: "Player",
              banned: false,
              createdAt: "2026-12-30T00:00:00.000Z",
            },
            sessionToken: "tok_android_secret_123456",
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }

      if (url.endsWith("/api/config/public")) {
        return new Response(JSON.stringify({ error: { code: "NOT_FOUND", message: "Not found" } }), {
          status: 404,
          headers: { "content-type": "application/json" },
        });
      }

      return new Response(JSON.stringify({ ok: true, friends: [], incomingRequests: [], outgoingRequests: [] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    });

    const api = createAndroidApi("http://localhost:8080/", fakeFetch as unknown as typeof fetch);
    const loginRes = await api.login("android_player", "Password123!");
    expect(loginRes.player.username).toBe("android_player");
    expect(api.getSessionToken()).toBe("tok_android_secret_123456");
    expect(globalThis.localStorage.getItem(SESSION_TOKEN_STORAGE_KEY)).toBe(
      "tok_android_secret_123456",
    );

    const loginReq = requests.find((r) => r.url.endsWith("/api/auth/login"))!;
    expect(JSON.parse(loginReq.body!)).toMatchObject({
      identifier: "android_player",
      password: "Password123!",
      clientMode: "android-app",
    });
    expect(loginReq.headers["x-fa-client-mode"]).toBe("android-app");

    await api.me();
    await api.getFriends();
    await api.sendFriendRequest("buddy_one");
    await api.respondFriendRequest("req-1", "accept");
    await api.removeFriend("friend-1");
    await api.launchTitle("wild-ones");
    await api.revokeOwnTitleSession("wild-ones");
    await api.resetGameSave("wild-ones");
    expect(requests.slice(-2)).toMatchObject([
      { method: "POST", body: "{}" },
      { method: "POST", body: JSON.stringify({ confirmed: true }) },
    ]);

    const authedPaths = [
      "/api/auth/me",
      "/api/friends",
      "/api/friends/requests",
      "/api/friends/requests/req-1/accept",
      "/api/friends/friend-1",
      "/api/titles/wild-ones/launch",
      "/api/titles/wild-ones/session/revoke",
      "/api/titles/wild-ones/save/reset",
    ];
    for (const p of authedPaths) {
      const req = requests.find((r) => r.url.endsWith(p));
      expect(req, p).toBeDefined();
      expect(req?.headers.authorization, p).toBe("Bearer tok_android_secret_123456");
    }

    // Graceful fallback on 404 for /api/config/public
    const cfg = await api.getPublicConfig();
    expect(cfg).toEqual({});

    // Hub URL persistence
    expect(api.setHubUrl("https://hub.example.org/")).toBe("https://hub.example.org");
    expect(globalThis.localStorage.getItem(HUB_URL_STORAGE_KEY)).toBe("https://hub.example.org");

    // Logout clears stored token
    await api.logout();
    expect(api.getSessionToken()).toBeNull();
    expect(globalThis.localStorage.getItem(SESSION_TOKEN_STORAGE_KEY)).toBeNull();
  });

  it("handles browser preview fallbacks and delegates to Capacitor FlashArcadeRuntime plugin when present", async () => {
    // @ts-expect-error simulate absence of browser window
    delete globalThis.window;
    expect(isNativeAndroid()).toBe(false);
    expect(await isPackageInstalled("org.flasharcade.air.ninjasaga")).toBe(false);
    const previewLaunch = await launchAirPackage({
      packageName: "org.flasharcade.air.ninjasaga",
      deepLink: "flasharcade://launch?title=ninja-saga",
      titleSlug: "ninja-saga",
    });
    expect(previewLaunch.launched).toBe(false);
    expect(previewLaunch.message).toMatch(/unavailable/i);

    const plugin = {
      isPackageInstalled: vi.fn(async () => ({ installed: true })),
      launchAirPackage: vi.fn(async () => ({ launched: true, message: "Launched Ninja Saga." })),
      setLandscapeMode: vi.fn(async () => undefined),
    };
    Object.defineProperty(globalThis, "window", {
      value: {
        Capacitor: {
          getPlatform: () => "android",
          Plugins: { FlashArcadeRuntime: plugin },
        },
        dispatchEvent: vi.fn(),
      },
      configurable: true,
      writable: true,
    });

    expect(isNativeAndroid()).toBe(true);
    expect(await isPackageInstalled("org.flasharcade.air.ninjasaga")).toBe(true);
    expect(plugin.isPackageInstalled).toHaveBeenCalledWith({
      packageName: "org.flasharcade.air.ninjasaga",
    });

    const launchRes = await launchAirPackage({
      packageName: "org.flasharcade.air.ninjasaga",
      deepLink: "flasharcade://launch?title=ninja-saga",
      titleSlug: "ninja-saga",
    });
    expect(launchRes.launched).toBe(true);
    await setLandscapeMode(true);
    expect(plugin.setLandscapeMode).toHaveBeenCalledWith({ enabled: true });
  });
});

describe("@flash-arcade/android UI rendering & touch controller", () => {
  const originalWindow = globalThis.window;
  const originalKeyboardEvent = globalThis.KeyboardEvent;

  afterEach(() => {
    if (originalWindow === undefined) {
      // @ts-expect-error cleanup test global
      delete globalThis.window;
    } else {
      Object.defineProperty(globalThis, "window", {
        value: originalWindow,
        configurable: true,
        writable: true,
      });
    }
    if (originalKeyboardEvent === undefined) {
      // @ts-expect-error cleanup test global
      delete globalThis.KeyboardEvent;
    } else {
      Object.defineProperty(globalThis, "KeyboardEvent", {
        value: originalKeyboardEvent,
        configurable: true,
        writable: true,
      });
    }
  });

  it("renders the Arcade Floor slash banner without legacy eyebrow kickers", () => {
    const html = renderToStaticMarkup(<AndroidApp />);
    expect(html).toContain('class="fa-slash-banner"');
    expect(html).toContain("fa-slash-banner__title");
    expect(html).toContain("Arcade Floor");
    expect(html).not.toContain('class="eyebrow"');

    const styles = readFileSync(path.join(appRoot, "src", "styles.css"), "utf8");
    expect(styles).toContain("--ink: #0d0e12");
    expect(styles).toContain("--bg: #121318");
    expect(styles).toContain("@media (prefers-reduced-motion: no-preference)");
    expect(styles).not.toMatch(/transition:\s*all\b/i);
  });

  it("renders Android Arcade Floor defaulting to the 12 Android-playable Titles", () => {
    const html = renderToStaticMarkup(<AndroidApp />);
    expect(html).toContain("Playable on Android (12)");
    expect(html).toContain("Empires &amp; Allies");
    expect(html).toContain("Social Empires");
    expect(html).toContain("Social Wars");
    expect(html).toContain("Pet Society");
    expect(html).toContain("Restaurant City");
    expect(html).toContain("Millionaire City");
    expect(html).toContain("Wild Ones");
    expect(html).toContain("Ninja Saga");
    expect(html).toContain("Backyard Monsters");
    expect(html).toContain("Torque Yard");
    expect(html).toContain("Tetris Battle");
    expect(html).toContain("Neon Nights Club");
    expect(html.match(/>Native HTML5<\/span>/g)).toHaveLength(3);
    expect(html.match(/>In-App Ruffle WebView<\/span>/g)).toHaveLength(7);
    expect(html).not.toContain("Reset Game Save");
    // PC-only title (FarmVille) is hidden by default filter
    expect(html).not.toContain('data-title="farmville"');
  });

  it("shows locked badges & PC-only explanation when toggled to All Titles", () => {
    const html = renderToStaticMarkup(<AndroidApp initialFilter="all" />);
    expect(html).toContain("All Titles (incl. PC-only) (13)");
    expect(html).toContain("PC Desktop Only (Windows Flash 32)");
    expect(html).toContain("FlashArcade-Setup.exe");
    expect(html).toContain("Requires PC Desktop App");
    expect(html).toContain('data-title="farmville"');
  });

  it("renders GameStage with TouchController enabled by default for Wild Ones", () => {
    const wildOnes = getFallbackCatalogTitles().find((t) => t.slug === "wild-ones")!;
    const redeemUrl =
      "https://wild-ones.play.flasharcade.local/_fa/redeem?ticket=0123456789abcdef0123456789abcdef";
    const html = renderToStaticMarkup(
      <GameStage title={wildOnes} launchUrl={redeemUrl} onReload={vi.fn()} revokeSession={vi.fn()} onExit={vi.fn()} />,
    );
    expect(html).toContain("Wild Ones");
    expect(html).toContain("Loading Wild Ones");
    expect(html).toContain(redeemUrl);
    expect(html).toContain("Touch Pad");
    expect(html).toContain("Reload");
    expect(html).toContain("Exit");
    expect(html).toContain("touch-controller");
    expect(html).toContain('data-virtual-key="Space"');
    expect(html).toContain('data-virtual-key="Enter"');
    expect(html).toContain('data-virtual-key="ArrowLeft"');
  });

  it("renders TouchController and dispatches KeyboardEvents cleanly", () => {
    const html = renderToStaticMarkup(<TouchController />);
    expect(html).toContain("FIRE");
    expect(html).toContain("JUMP");

    const dispatched: Array<{ type: string; key: string; code: string }> = [];
    class MockKeyboardEvent {
      type: string;
      key: string;
      code: string;
      bubbles: boolean;
      cancelable: boolean;
      constructor(type: string, init: { key: string; code: string; bubbles?: boolean; cancelable?: boolean }) {
        this.type = type;
        this.key = init.key;
        this.code = init.code;
        this.bubbles = Boolean(init.bubbles);
        this.cancelable = Boolean(init.cancelable);
      }
    }
    Object.defineProperty(globalThis, "KeyboardEvent", {
      value: MockKeyboardEvent,
      configurable: true,
      writable: true,
    });
    Object.defineProperty(globalThis, "window", {
      value: {
        dispatchEvent: (evt: { type: string; key: string; code: string }) => {
          dispatched.push({ type: evt.type, key: evt.key, code: evt.code });
        },
      },
      configurable: true,
      writable: true,
    });

    dispatchVirtualKey("keydown", { key: " ", code: "Space", keyCode: 32 });
    dispatchVirtualKey("keyup", { key: " ", code: "Space", keyCode: 32 });
    expect(dispatched).toEqual([
      { type: "keydown", key: " ", code: "Space" },
      { type: "keyup", key: " ", code: "Space" },
    ]);
  });

  it("renders AirHandoffModal for Ninja Saga with package ID, checksum, and Launch Companion button", () => {
    const ninjaSaga = getFallbackCatalogTitles().find((t) => t.slug === "ninja-saga")!;
    const sha = "a".repeat(64);
    const html = renderToStaticMarkup(
      <AirHandoffModal
        title={ninjaSaga}
        deepLink="flasharcade://launch?title=ninja-saga&ticket=0123456789abcdef0123456789abcdef&origin=https%3A%2F%2Fninja-saga.play.flasharcade.local&runner=adobe-air"
        companionPackageName="org.flasharcade.air.ninjasaga"
        companionDownload={{
          titleSlug: "ninja-saga",
          packageName: "org.flasharcade.air.ninjasaga",
          version: "0.1.0",
          downloadUrl: "https://cdn.example.org/flash-arcade-ninja-saga.apk",
          sha256: sha,
        }}
        onClose={() => undefined}
      />,
    );
    expect(html).toContain("Ninja Saga");
    expect(html).toContain("org.flasharcade.air.ninjasaga");
    expect(html).toContain("https://cdn.example.org/flash-arcade-ninja-saga.apk");
    expect(html).toContain(sha);
    expect(html).toContain("Launch Companion");
  });
});

describe("@flash-arcade/android AIR packager & ADR 0003 hygiene", () => {
  it("runs package-air-android.mjs --title ninja-saga --dry-run cleanly and prints adt command", () => {
    const script = path.join(appRoot, "air-packager", "package-air-android.mjs");
    const res = spawnSync(
      process.execPath,
      [script, "--title", "ninja-saga", "--dry-run"],
      { encoding: "utf8" },
    );
    expect(res.status).toBe(0);
    expect(res.stdout).toContain("org.flasharcade.air.ninjasaga");
    expect(res.stdout).toContain("-package -target apk-captive-runtime");
    expect(res.stdout).toContain("ninja-saga-app.xml");
  });

  it("contains no prohibited binary files inside apps/android (ADR 0003)", () => {
    const prohibited = [".apk", ".swf", ".air", ".exe", ".dll", ".keystore", ".jks", ".jar"];
    const walk = (dir: string): string[] => {
      const out: string[] = [];
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        if (entry.name === "node_modules" || entry.name === "dist") continue;
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) out.push(...walk(full));
        else out.push(full);
      }
      return out;
    };
    const bad = walk(appRoot).filter((f) =>
      prohibited.some((ext) => f.toLowerCase().endsWith(ext)),
    );
    expect(bad).toEqual([]);
  });
});
