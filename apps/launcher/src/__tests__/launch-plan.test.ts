import { buildLauncherDeepLink } from "@flash-arcade/shared";
import { describe, expect, it } from "vitest";
import { prepareDesktopLaunch } from "../launch-plan.js";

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
    expect(() => prepareDesktopLaunch(uri, "play.flasharcade.local")).toThrow(
      /untrusted Title origin/i,
    );
  });
});
