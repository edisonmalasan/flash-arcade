import { DEFAULT_TITLE_CATALOG, type CatalogTitleSummary } from "@flash-arcade/shared";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { HubContext } from "../HubContext.js";
import { ArcadeFloor } from "../components/ArcadeFloor.js";
import { Downloads } from "../components/Downloads.js";
import { TitleImage } from "../components/TitleImage.js";
import { readRoute, routePath } from "../routes.js";
import { hubApi, type PublicConfigResponse } from "../api.js";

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
    const targetRoute = { tab: "downloads" as const, target: { slug: "social-empires", channel: "Desktop" as const } };
    expect(routePath(targetRoute)).toBe("/downloads?title=social-empires&channel=Desktop");
    expect(readRoute({ pathname: "/downloads", search: "?title=social-empires&channel=Desktop" }, "web")).toEqual(
      targetRoute,
    );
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
    expect(html).toContain("Already installed? Open in Desktop App");
    expect(html).toContain("Download FlashArcade.apk");
  });

  it("renders crisp monogram fallback for Neon Nights Club when cover artwork is absent", () => {
    const html = renderToStaticMarkup(<TitleImage slug="neon-nights-club" />);
    expect(html).toContain("title-monogram");
    expect(html).toContain("NNC");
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
