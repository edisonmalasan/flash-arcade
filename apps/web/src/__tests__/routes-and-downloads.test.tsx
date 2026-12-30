import { DEFAULT_TITLE_CATALOG, type CatalogTitleSummary } from "@flash-arcade/shared";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { HubContext } from "../HubContext.js";
import { ArcadeFloor } from "../components/ArcadeFloor.js";
import { Downloads } from "../components/Downloads.js";
import { TitleImage } from "../components/TitleImage.js";
import { readRoute, routePath } from "../routes.js";
import { hubApi, type PublicConfigResponse } from "../api.js";
import { appRuntime, installedAppUrl } from "../app-launch.js";

const sampleTitles: CatalogTitleSummary[] = DEFAULT_TITLE_CATALOG.map((entry) => ({
  ...entry,
  deliveryChannels:
    entry.slug === "empires-and-allies" || entry.slug === "restaurant-city"
      ? ["Web", "Desktop", "Android"]
      : entry.slug === "wild-ones"
        ? ["Web", "Android"]
        : entry.slug === "ninja-saga" || entry.slug === "backyard-monsters"
          ? ["Desktop", "Android"]
          : [...entry.deliveryChannels],
  desiredAvailability: entry.wave === "deferred" ? "Offline" : "Online",
  effectiveAvailability: entry.wave === "deferred" ? "Offline" : "Online",
  healthStatus: entry.wave === "deferred" ? "unintegrated" : "ok",
  integrated: entry.wave !== "deferred",
  lastHealthCheckAt: null,
  adminGrantsSupported: entry.wave !== "deferred",
}));

const sampleConfig: PublicConfigResponse = {
  domain: "flasharcade.example.com",
  publicUrl: "https://flasharcade.example.com",
  playSubdomainSuffix: "play.flasharcade.example.com",
  turnstileSiteKey: null,
  downloads: {
    windows: {
      available: true,
      filename: "FlashArcade-Setup.exe",
      version: "0.1.0",
      url: "https://assets.flasharcade.example.com/downloads/FlashArcade-Setup.exe",
      sha256: "a".repeat(64),
      notes: "Windows installer for all 10 Titles.",
    },
    android: {
      available: true,
      filename: "FlashArcade.apk",
      version: "0.1.0",
      url: "https://assets.flasharcade.example.com/downloads/FlashArcade.apk",
      sha256: "b".repeat(64),
      notes: "Bundled Android app.",
    },
    androidAirRunners: {},
  },
};

describe("routes, downloads, fallback artwork, and Android host mode", () => {
  it("round-trips /downloads?title=...&channel=Desktop and other SPA routes", () => {
    const targetRoute = {
      tab: "downloads" as const,
      target: { slug: "social-empires", channel: "Desktop" as const },
    };
    expect(routePath(targetRoute)).toBe("/downloads?title=social-empires&channel=Desktop");
    expect(
      readRoute({ pathname: "/downloads", search: "?title=social-empires&channel=Desktop" }, "web"),
    ).toEqual(targetRoute);
    expect(readRoute({ pathname: "/downloads", search: "" }, "web")).toEqual({ tab: "downloads" });
    expect(readRoute({ pathname: "/register", search: "" }, "web")).toEqual({
      tab: "auth",
      mode: "signup",
      returnTo: undefined,
    });
  });

  it("renders direct FlashArcade-Setup.exe download CTA on /downloads even while signed out", () => {
    const html = renderToStaticMarkup(
      <Downloads
        player={null}
        titles={sampleTitles}
        config={sampleConfig}
        target={{ slug: "social-empires", channel: "Desktop" }}
        onSignIn={() => {}}
      />,
    );
    expect(html).toContain("Social Empires");
    expect(html).toContain("Download FlashArcade-Setup.exe");
    expect(html).toContain("https://assets.flasharcade.example.com/downloads/FlashArcade-Setup.exe");
    expect(html).toContain("Already installed? Open in Flash Arcade Desktop");
    expect(html).toContain("Download FlashArcade.apk");
    expect(html.match(/primary-btn/g)).toHaveLength(1);
    expect(html.match(/class="download-link"/g)).toHaveLength(2);
    expect(html).toContain("Flash Player 32");
    expect(html).toContain("all 10 Titles");
    expect(html).toContain("a".repeat(64));
    expect(html).toContain("b".repeat(64));
  });

  it("keeps both release links equal when no Title was selected", () => {
    const html = renderToStaticMarkup(
      <Downloads player={null} titles={sampleTitles} config={sampleConfig} onSignIn={() => {}} />,
    );
    expect(html).not.toContain("primary-btn");
    expect(html.match(/class="download-link"/g)).toHaveLength(2);
  });

  it("keeps the app information usable when an older Hub has no downloads", () => {
    for (const config of [null, { turnstileSiteKey: null } as PublicConfigResponse]) {
      const html = renderToStaticMarkup(
        <Downloads player={null} titles={sampleTitles} config={config} onSignIn={() => {}} />,
      );
      expect(html).toContain("Release pending upload");
      expect(html).toContain("build-apps.yml");
      expect(html).toContain("FlashArcade-Setup.exe");
      expect(html).toContain("FlashArcade.apk");
      expect(html).not.toContain("href=");
    }
  });

  it("offers Web alongside Android only for a compatible Title", () => {
    const render = (slug: string) =>
      renderToStaticMarkup(
        <Downloads
          player={null}
          titles={sampleTitles}
          config={sampleConfig}
          target={{ slug, channel: "Android" }}
          onSignIn={() => {}}
        />,
      );
    const web = render("wild-ones");
    expect(web).toContain("Already installed? Open in Flash Arcade App");
    expect(web).toContain("Or play now on Web");
    const air = render("backyard-monsters");
    expect(air).toContain("Adobe AIR");
    expect(air).not.toContain("Or play now on Web");
    for (const slug of ["social-empires", "unknown-title", "neon-nights-club"]) {
      const html = render(slug);
      expect(html).not.toContain("Already installed?");
      expect(html).not.toContain("Or play now on Web");
    }
  });

  it("keeps the installed app intent across authentication but out of copied download URLs", () => {
    const target = { slug: "ninja-saga", channel: "Android" as const };
    const returnTo = { tab: "downloads", target, open: "Android" } as const;
    expect(readRoute({ pathname: "/login", search: "" }, "web", returnTo)).toMatchObject({ returnTo });
    const href = routePath({ tab: "downloads", target, resume: "Android" });
    expect(readRoute(new URL(href, "https://hub.test"), "web")).toEqual({ tab: "downloads", target });
    for (const host of ["android", "desktop"] as const) {
      expect(readRoute(new URL(href, "https://hub.test"), host)).toEqual({ tab: "floor" });
      expect(readRoute({ pathname: "/launcher", search: "" }, host)).toEqual({ tab: "launcher" });
    }
  });

  it("wraps a Ruffle redemption URL in the app protocol and preserves native AIR handoffs", () => {
    const titleSlug = "wild-ones";
    const ticket = "test-ticket-12345678";
    const titleOrigin = "https://wild-ones.play.hub.test";
    const issued = {
      titleSlug,
      channel: "Android" as const,
      ticket,
      titleOrigin,
      expiresAt: "2030-01-01T00:00:00Z",
      launchUrl: titleOrigin + "/_fa/redeem?ticket=" + ticket,
    };
    const link = new URL(installedAppUrl(issued));
    expect(link.protocol).toBe("flasharcade:");
    expect(link.hostname).toBe("launch");
    expect(link.searchParams.get("title")).toBe(titleSlug);
    expect(link.searchParams.get("origin")).toBe(titleOrigin);
    expect(link.searchParams.get("ticket")).toBe(ticket);
    const air = {
      ...issued,
      titleSlug: "ninja-saga",
      titleOrigin: "https://ninja-saga.play.hub.test",
      launchUrl:
        "flasharcade://launch?title=ninja-saga&origin=https%3A%2F%2Fninja-saga.play.hub.test&ticket=" +
        ticket +
        "&runner=adobe-air-android&pkg=org.flasharcade.air.ninjasaga",
    };
    expect(installedAppUrl(air)).toBe(air.launchUrl);
    expect(() => installedAppUrl({ ...issued, channel: "Desktop" })).toThrow();
    expect(() => installedAppUrl({ ...issued, launchUrl: "https://other.test/" })).toThrow();
  });

  it("labels Android runtimes separately from the PC Flash runtime", () => {
    const backyard = { clientRuntimes: ["Flash Player 32" as const], androidRunner: "adobe-air-android" };
    expect(appRuntime(backyard, "Android")).toContain("Adobe AIR");
    expect(appRuntime(backyard, "Desktop")).toBe("Flash Player 32");
    expect(appRuntime({ clientRuntimes: ["Ruffle WASM", "Flash Player 32"] }, "Android")).toContain(
      "Touch controls",
    );
  });

  it("allows installer navigation while the Title itself is offline", () => {
    const title = { ...sampleTitles[1], effectiveAvailability: "Offline" as const };
    const multiChannel = { ...sampleTitles[6], effectiveAvailability: "Offline" as const };
    const html = renderToStaticMarkup(
      <ArcadeFloor
        titles={[title, multiChannel]}
        player={null}
        onSelect={() => {}}
        onSignIn={() => {}}
        onGetApp={() => {}}
      />,
    );
    expect(html).toContain("Title offline");
    expect(html).toContain("Download or open Flash Arcade for Desktop");
    const actions = html.split('aria-label="Restaurant City Delivery Channels"')[1];
    expect(actions).toContain('disabled="" title="Title offline"');
    expect(actions).toContain("Download or open Flash Arcade for Android");
    expect(actions).toContain("Download or open Flash Arcade for Desktop");
  });

  it("renders crisp monogram fallback for Neon Nights Club when cover artwork is absent", () => {
    const html = renderToStaticMarkup(<TitleImage slug="neon-nights-club" />);
    expect(html).toContain("title-monogram");
    expect(html).toContain("NNC");
  });

  it("gives every cabinet separate inspect and launch controls with a single 1P marker", () => {
    const html = renderToStaticMarkup(
      <ArcadeFloor
        titles={sampleTitles}
        player={null}
        selectedSlug="restaurant-city"
        onSelect={() => {}}
        onSignIn={() => {}}
        onGetApp={() => {}}
      />,
    );
    expect(html.match(/class="cabinet-screen"/g)).toHaveLength(sampleTitles.length);
    expect(html.match(/class="cabinet-actions"/g)).toHaveLength(sampleTitles.length);
    expect(html.match(/class="cabinet-player"/g)).toHaveLength(1);
    expect(html).toContain('aria-label="Inspect 07 Restaurant City" aria-pressed="true"');
    expect(html).toContain('aria-label="Inspect 13 Neon Nights Club" aria-pressed="false"');
    expect(html).toContain('aria-label="Empires &amp; Allies Delivery Channels"');
    expect(html).toContain('class="locked" disabled="">Deferred');
  });

  it("locks Desktop-only Titles as PC Desktop Only in android host mode", () => {
    const html = renderToStaticMarkup(
      <HubContext.Provider value={{ api: hubApi, hostMode: "android" }}>
        <ArcadeFloor
          titles={sampleTitles}
          player={null}
          selectedSlug="social-empires"
          onSelect={() => {}}
          onSignIn={() => {}}
          onGetApp={() => {}}
        />
      </HubContext.Provider>,
    );
    expect(html).toContain("PC Desktop Only");
    expect(html).toContain("Ninja Saga");
  });
});
