import type { CatalogTitleSummary } from "@flash-arcade/shared";
import { describe, expect, it } from "vitest";
import {
  canPlayerLaunchTitle,
  featuredTitle,
  filterCatalogTitles,
  selectPreferredChannel,
} from "../catalog-helpers.js";

function sampleTitle(overrides: Partial<CatalogTitleSummary> = {}): CatalogTitleSummary {
  return {
    slug: "empires-and-allies",
    name: "Empires & Allies",
    tier: 1,
    wave: "v0.1",
    description: "Island strategy builder",
    upstreamRepo: "https://github.com/AcidCaos/raisetheempires",
    license: "GPL-3.0",
    clientRuntimes: ["Ruffle WASM", "Flash Player 32"],
    deliveryChannels: ["Web", "Desktop"],
    desktopRunner: "ppapi-kiosk",
    socialProjectionMode: "friend_filtered",
    desiredAvailability: "Online",
    effectiveAvailability: "Online",
    integrated: true,
    healthStatus: "ok",
    lastHealthCheckAt: null,
    adminGrantsSupported: false,
    ...overrides,
  };
}

describe("@flash-arcade/web catalog helpers", () => {
  it("allows staff bypass during Maintenance while blocking regular players", () => {
    const maint = sampleTitle({
      desiredAvailability: "Maintenance",
      effectiveAvailability: "Maintenance",
    });
    expect(canPlayerLaunchTitle(maint, "Player")).toBe(false);
    expect(canPlayerLaunchTitle(maint, "Moderator")).toBe(true);
    expect(canPlayerLaunchTitle(maint, "Admin")).toBe(true);
  });

  it("prefers Web when available and falls back to Desktop", () => {
    expect(selectPreferredChannel(sampleTitle())).toBe("Web");
    expect(selectPreferredChannel(sampleTitle({ deliveryChannels: ["Desktop"] }))).toBe("Desktop");
  });

  it("filters titles by Delivery Channel", () => {
    const list = [
      sampleTitle({ slug: "web-only", deliveryChannels: ["Web"] }),
      sampleTitle({ slug: "desktop-only", deliveryChannels: ["Desktop"] }),
    ];
    expect(filterCatalogTitles(list, "Web").map((t) => t.slug)).toEqual(["web-only"]);
    expect(filterCatalogTitles(list, "Desktop").map((t) => t.slug)).toEqual(["desktop-only"]);
    expect(filterCatalogTitles(list, "All")).toHaveLength(2);
  });
});

describe("Arcade Floor", () => {
  const desktop = sampleTitle({
    slug: "social-empires",
    name: "Social Empires",
    deliveryChannels: ["Desktop"],
  });
  const offline = sampleTitle({ slug: "offline", effectiveAvailability: "Offline" });
  const deferred = sampleTitle({ slug: "car-town", tier: 3, wave: "deferred" });
  const web = sampleTitle();
  const titles = [deferred, desktop, offline, web];

  it("combines trimmed, case-insensitive Title searches with Delivery Channels", () => {
    expect(filterCatalogTitles(titles, "Desktop", "  sOcIaL ")).toEqual([desktop]);
    expect(filterCatalogTitles(titles, "All", "social-empires")).toEqual([desktop]);
    expect(filterCatalogTitles(titles, "Web", "Social")).toEqual([]);
    expect(filterCatalogTitles(titles, "Android")).toEqual([]);
  });

  it("prefers an Online Web Title and respects explicit inspection", () => {
    expect(featuredTitle(titles)).toBe(web);
    expect(featuredTitle(titles, "offline")).toBe(offline);
    expect(featuredTitle([offline, desktop], "missing")).toBe(desktop);
    expect(featuredTitle([offline])).toBe(offline);
    expect(featuredTitle([])).toBeUndefined();
  });

  it("never launches deferred Titles, even with an availability override", () => {
    expect(canPlayerLaunchTitle(deferred, "Admin")).toBe(false);
    expect(canPlayerLaunchTitle({ ...deferred, desiredAvailability: "Maintenance" }, "Moderator")).toBe(
      false,
    );
    expect(canPlayerLaunchTitle(sampleTitle({ deliveryChannels: [] }))).toBe(false);
  });
});
