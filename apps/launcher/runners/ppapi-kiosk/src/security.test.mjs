import { describe, expect, it } from "vitest";
import {
  PINNED_FLASH_PPAPI_VERSION,
  buildElectronFlashSwitches,
  createKioskWindowConfig,
  isNavigationAllowed,
  rewriteFacebookShimRequest,
} from "./security.mjs";

describe("@flash-arcade/ppapi-kiosk security guards", () => {
  it("locks navigation strictly to *.play.<domain> origins", () => {
    expect(
      isNavigationAllowed(
        "https://social-empires.play.flasharcade.local/_fa/redeem?ticket=abc",
        "play.flasharcade.local",
      ),
    ).toBe(true);
    expect(
      isNavigationAllowed("https://google.com", "play.flasharcade.local"),
    ).toBe(false);
    expect(
      isNavigationAllowed("file:///C:/Windows/System32/cmd.exe", "play.flasharcade.local"),
    ).toBe(false);
  });

  it("configures pinned Flash 32.0.0.371 PPAPI switches and disables DevTools/nodeIntegration", () => {
    const switches = buildElectronFlashSwitches("C:/runtimes/pepflashplayer.dll");
    expect(switches).toEqual([
      ["ppapi-flash-path", "C:/runtimes/pepflashplayer.dll"],
      ["ppapi-flash-version", PINNED_FLASH_PPAPI_VERSION],
    ]);

    const winCfg = createKioskWindowConfig();
    expect(winCfg.webPreferences.plugins).toBe(true);
    expect(winCfg.webPreferences.nodeIntegration).toBe(false);
    expect(winCfg.webPreferences.contextIsolation).toBe(true);
    expect(winCfg.webPreferences.devTools).toBe(false);
  });

  it("redirects Millionaire City Facebook API calls to the configured title shim origin", () => {
    const rewritten = rewriteFacebookShimRequest(
      "https://graph.facebook.com/me/friends?access_token=fake",
      "https://millionaire-city.play.flasharcade.local",
    );
    expect(rewritten).toBe(
      "https://millionaire-city.play.flasharcade.local/_fb_shim/graph.facebook.com/me/friends?access_token=fake",
    );
    expect(
      rewriteFacebookShimRequest(
        "https://example.com/other",
        "https://millionaire-city.play.flasharcade.local",
      ),
    ).toBeNull();
  });
});
