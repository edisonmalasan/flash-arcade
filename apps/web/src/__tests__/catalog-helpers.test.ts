import type { CatalogTitleSummary } from "@flash-arcade/shared";
import { describe, expect, it } from "vitest";
import {
  canPlayerLaunchTitle,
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
    expect(
      selectPreferredChannel(sampleTitle({ deliveryChannels: ["Desktop"] })),
    ).toBe("Desktop");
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
