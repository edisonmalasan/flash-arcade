import type { CatalogTitleSummary } from "@flash-arcade/shared";
import { describe, expect, it } from "vitest";
import {
  canPlayerLaunchTitle,
  featuredTitle,
  filterCatalogTitles,
  rosterPosition,
  selectPreferredChannel,
  stageDirection,
  swipeStep,
  verticalStep,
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
    androidRunner: "none",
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
  it("tracks the stage direction for jumps, arrow steps and wrapping", () => {
    expect(stageDirection(0, 8, 13)).toBe("next");
    expect(stageDirection(7, 6, 13)).toBe("prev");
    expect(stageDirection(12, 0, 13)).toBe("next");
    expect(stageDirection(0, 12, 13)).toBe("prev");
    expect(stageDirection(0, 1, 2)).toBe("next");
  });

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
  it("keeps the 1P cursor inside the visible page, including the last partial row", () => {
    expect(rosterPosition(0, 13)).toEqual({ start: 0, end: 8, column: 0, row: 0 });
    expect(rosterPosition(7, 13)).toEqual({ start: 0, end: 8, column: 3, row: 1 });
    expect(rosterPosition(8, 13)).toEqual({ start: 8, end: 13, column: 0, row: 0 });
    expect(rosterPosition(12, 13)).toEqual({ start: 8, end: 13, column: 0, row: 1 });
    expect(rosterPosition(2, 3)).toEqual({ start: 0, end: 3, column: 2, row: 0 });
  });

  it("accepts short flicks and long swipes, ignoring taps, vertical scroll and a flick back", () => {
    expect(swipeStep(-24, 3, -0.7)).toBe(1);
    expect(swipeStep(70, 10, 0)).toBe(-1);
    expect(swipeStep(7, 0, 0.9)).toBe(0);
    expect(swipeStep(-35, 0, 0)).toBe(0);
    expect(swipeStep(65, 70, 0.8)).toBe(0);
    expect(swipeStep(-80, 2, 0.9)).toBe(0);
  });

  it("moves vertically within the active roster page and handles its wide final portrait", () => {
    expect(verticalStep(2, 13, true)).toBe(4);
    expect(verticalStep(6, 13, false)).toBe(-4);
    expect(verticalStep(11, 13, true)).toBe(1);
    expect(verticalStep(12, 13, false)).toBe(-4);
    expect(verticalStep(12, 13, true)).toBe(0);
  });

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

  it("prefers Desktop inside the launcher, keeping Web-only Titles and manual selections available", () => {
    const webOnly = sampleTitle({ slug: "wild-ones", deliveryChannels: ["Web"] });
    expect(selectPreferredChannel(web, "Desktop")).toBe("Desktop");
    expect(selectPreferredChannel(webOnly, "Desktop")).toBe("Web");
    expect(featuredTitle([webOnly, desktop], undefined, "Desktop")).toBe(desktop);
    expect(featuredTitle([webOnly, desktop], "wild-ones", "Desktop")).toBe(webOnly);
    expect(featuredTitle([webOnly, offline], undefined, "Desktop")).toBe(webOnly);
  });

  it("never launches deferred Titles, even with an availability override", () => {
    expect(canPlayerLaunchTitle(deferred, "Admin")).toBe(false);
    expect(canPlayerLaunchTitle({ ...deferred, desiredAvailability: "Maintenance" }, "Moderator")).toBe(
      false,
    );
    expect(canPlayerLaunchTitle(sampleTitle({ deliveryChannels: [] }))).toBe(false);
  });
});
