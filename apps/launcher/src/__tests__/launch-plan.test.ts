import { buildLauncherDeepLink } from "@flash-arcade/shared";
import { describe, expect, it, vi } from "vitest";
import { createLauncherApi } from "../api.js";
import { buildLocalSpawnPlan, derivePlaySubdomainSuffix, prepareDesktopLaunch } from "../launch-plan.js";

describe("@flash-arcade/launcher", () => {
  it("validates a trusted flasharcade:// deep link and builds spawn plans matching Rust core", () => {
    const uri =
      "flasharcade://launch?title=millionaire-city&ticket=0123456789abcdef0123456789abcdef&origin=http%3A%2F%2Fmillionaire-city.play.localhost%3A8080&runner=ppapi-kiosk";
    const plan = prepareDesktopLaunch(uri, "play.localhost", "C:/runtimes");
    expect(plan.payload.titleSlug).toBe("millionaire-city");
    expect(plan.payload.runner).toBe("ppapi-kiosk");
    expect(plan.redeemUrl).toBe(
      "http://millionaire-city.play.localhost:8080/_fa/redeem?ticket=0123456789abcdef0123456789abcdef",
    );
    expect(plan.spawnPlan.executable).toBe("C:/runtimes/ppapi-kiosk/flash-arcade-ppapi.exe");
    expect(plan.spawnPlan.args).toContain(
      "--facebook-shim-origin=http://millionaire-city.play.localhost:8080",
    );
  });

  it("builds spawn plans for flash-projector and adobe-air runners", () => {
    const bym = buildLocalSpawnPlan(
      {
        titleSlug: "backyard-monsters",
        ticket: "abcdef0123456789abcdef0123456789",
        origin: "http://backyard-monsters.play.localhost:8080",
        runner: "flash-projector",
      },
      "play.localhost",
    );
    expect(bym.executable).toBe("./runtimes/flash-projector/flashplayer_32_sa.exe");
    expect(bym.args).toEqual([
      "http://backyard-monsters.play.localhost:8080/_fa/redeem?ticket=abcdef0123456789abcdef0123456789",
    ]);

    const ns = buildLocalSpawnPlan(
      {
        titleSlug: "ninja-saga",
        ticket: "abcdef0123456789abcdef0123456789",
        origin: "https://ninja-saga.play.flasharcade.local",
        runner: "adobe-air",
      },
      "play.flasharcade.local",
    );
    expect(ns.executable).toBe("./runtimes/adobe-air/fa-air-runner.exe");
    expect(ns.args).toEqual([
      "--title-slug",
      "ninja-saga",
      "--ticket",
      "abcdef0123456789abcdef0123456789",
      "--origin",
      "https://ninja-saga.play.flasharcade.local",
    ]);
  });

  it("derives play subdomain suffix from local and production Hub URLs", () => {
    expect(derivePlaySubdomainSuffix("http://localhost:8080")).toBe("play.localhost");
    expect(derivePlaySubdomainSuffix("http://127.0.0.1:8080")).toBe("play.localhost");
    expect(derivePlaySubdomainSuffix("https://arcade.example.org")).toBe("play.arcade.example.org");
  });

  it("rejects untrusted origins in deep links", () => {
    const uri =
      "flasharcade://launch?title=social-empires&ticket=0123456789abcdef0123456789abcdef&origin=https%3A%2F%2Fevil.example.com&runner=ppapi-kiosk";
    expect(() => prepareDesktopLaunch(uri, "play.flasharcade.local")).toThrow(/untrusted/i);
  });

  it("authenticates, lists catalog Titles, and issues Desktop Launch Tickets via Launcher API client", async () => {
    const calls: Array<{ url: string; method?: string; credentials?: RequestCredentials }> = [];
    const fakeFetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      calls.push({ url, method: init?.method, credentials: init?.credentials });
      if (url.endsWith("/api/auth/login")) {
        return new Response(
          JSON.stringify({
            sessionToken: "test-launcher-session",
            player: {
              id: "00000000-0000-4000-8000-000000000001",
              username: "player_one",
              email: "playerone@gmail.com",
              emailVerified: true,
              role: "Player",
              banned: false,
              createdAt: "2026-12-30T00:00:00.000Z",
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.endsWith("/api/titles/backyard-monsters/launch")) {
        return new Response(
          JSON.stringify({
            titleSlug: "backyard-monsters",
            channel: "Desktop",
            ticket: "0123456789abcdef0123456789abcdef",
            expiresAt: "2026-12-30T05:00:00.000Z",
            launchUrl:
              "flasharcade://launch?title=backyard-monsters&ticket=0123456789abcdef0123456789abcdef&origin=http%3A%2F%2Fbackyard-monsters.play.localhost%3A8080&runner=flash-projector",
            titleOrigin: "http://backyard-monsters.play.localhost:8080",
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    });

    const api = createLauncherApi("http://localhost:8080/", fakeFetch as unknown as typeof fetch);
    const logged = await api.login("player_one", "Password123!");
    expect(logged.player.username).toBe("player_one");
    const launched = await api.issueDesktopLaunch("backyard-monsters");
    expect(launched.channel).toBe("Desktop");
    expect(launched.launchUrl).toContain("runner=flash-projector");
    expect(calls.every((c) => c.credentials === "include")).toBe(true);
  });
});

describe("@flash-arcade/launcher launch plan", () => {
  it("accepts valid *.play.<domain> deep links and builds the /_fa/redeem URL", () => {
    const uri = buildLauncherDeepLink({
      titleSlug: "social-empires",
      ticket: "0123456789abcdef0123456789abcdef",
      origin: "https://social-empires.play.flasharcade.local",
      runner: "ppapi-kiosk",
    });

    const plan = prepareDesktopLaunch(uri, "play.flasharcade.local");
    expect(plan.payload.titleSlug).toBe("social-empires");
    expect(plan.payload.runner).toBe("ppapi-kiosk");
    expect(plan.redeemUrl).toBe(
      "https://social-empires.play.flasharcade.local/_fa/redeem?ticket=0123456789abcdef0123456789abcdef",
    );
  });

  it("refuses deep links pointing to untrusted external origins", () => {
    const uri = buildLauncherDeepLink({
      titleSlug: "social-empires",
      ticket: "0123456789abcdef0123456789abcdef",
      origin: "https://evil.example.com",
      runner: "ppapi-kiosk",
    });
    expect(() => prepareDesktopLaunch(uri, "play.flasharcade.local")).toThrow(/untrusted Title origin/i);
  });
});
