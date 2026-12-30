// @vitest-environment happy-dom
import {
  DEFAULT_TITLE_CATALOG,
  type CatalogTitleSummary,
  type LaunchResponse,
  type PlayerPublic,
} from "@flash-arcade/shared";
import { act, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HubContext } from "../HubContext.js";
import { hubApi, type HubApi } from "../api.js";
import { ArcadeFloor } from "../components/ArcadeFloor.js";
import { LoadingOverlay, parseLoaderConfig } from "../components/LoadingOverlay.js";
import { PlayShell } from "../components/PlayShell.js";
import { readRoute, routePath } from "../routes.js";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const sampleTitles: CatalogTitleSummary[] = DEFAULT_TITLE_CATALOG.map((entry) => ({
  ...entry,
  deliveryChannels: [...entry.deliveryChannels],
  desiredAvailability: "Online",
  effectiveAvailability: "Online",
  healthStatus: "ok",
  integrated: true,
  lastHealthCheckAt: null,
  adminGrantsSupported: true,
}));

const testPlayer: PlayerPublic = {
  id: "11111111-1111-4111-8111-111111111111",
  username: "arcade_player",
  email: "arcade_player@gmail.com",
  emailVerified: true,
  role: "Player",
  banned: false,
  createdAt: "2026-01-01T00:00:00.000Z",
};

function makeLaunch(slug: string, seq: number): LaunchResponse {
  const titleOrigin = `https://${slug}.play.flasharcade.test`;
  return {
    titleSlug: slug,
    channel: "Web",
    ticket: `ticket-${seq}`,
    expiresAt: "2030-01-01T00:00:00.000Z",
    launchUrl: `${titleOrigin}/_fa/redeem?ticket=ticket-${seq}`,
    titleOrigin,
  };
}

let container: HTMLDivElement;
let root: Root;

async function render(element: ReactElement) {
  await act(async () => {
    root.render(element);
  });
}

async function flush() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  vi.useFakeTimers();
  // Default loader config fetch returns fast placeholder config
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/loading/loader-config.json")) {
        return Response.json({
          type: "placeholder",
          src: "",
          loop: true,
          minDurationMs: 1500,
          fallbackTimeoutMs: 12000,
          background: "#0b0e14",
        });
      }
      if (url.includes("/session/revoke")) {
        return Response.json({ ok: true, titleSlug: "social-wars", revoked: true });
      }
      return Response.json({ ok: true });
    }),
  );
});

afterEach(async () => {
  await act(async () => {
    root.unmount();
  });
  container.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("PlayShell routing, launch, loader, reload, and exit flows", () => {
  it("parses and formats /play/:slug routes cleanly", () => {
    expect(routePath({ tab: "play", slug: "social-wars" })).toBe("/play/social-wars");
    expect(routePath({ tab: "play", slug: "my game" })).toBe("/play/my%20game");

    expect(readRoute({ pathname: "/play/social-wars", search: "" }, "web")).toEqual({
      tab: "play",
      slug: "social-wars",
    });
    expect(readRoute({ pathname: "/play/social-wars/", search: "" }, "web")).toEqual({
      tab: "play",
      slug: "social-wars",
    });
    expect(readRoute({ pathname: "/play/my%20game", search: "" }, "web")).toEqual({
      tab: "play",
      slug: "my game",
    });
    expect(readRoute({ pathname: "/play/", search: "" }, "web")).toEqual({ tab: "floor" });
    expect(readRoute({ pathname: "/play/a/b", search: "" }, "web")).toEqual({ tab: "floor" });
    expect(readRoute({ pathname: "/play/%E0%A4%A", search: "" }, "web")).toEqual({ tab: "floor" });
    expect(readRoute({ pathname: "/play/social-wars", search: "" }, "desktop")).toEqual({
      tab: "floor",
    });
    expect(readRoute({ pathname: "/play/social-wars", search: "" }, "android")).toEqual({
      tab: "floor",
    });
  });

  it("navigates in-tab to /play/:slug when clicking Web Start without calling window.open", async () => {
    const openSpy = vi.spyOn(window, "open").mockImplementation(() => null);
    const launchTitleSpy = vi.fn(async () => makeLaunch("social-wars", 1));
    const onPlayWeb = vi.fn();
    const onSignIn = vi.fn();
    const mockApi = { ...hubApi, launchTitle: launchTitleSpy } as HubApi;

    await render(
      <HubContext.Provider value={{ api: mockApi, hostMode: "web" }}>
        <ArcadeFloor
          titles={sampleTitles}
          player={testPlayer}
          selectedSlug="social-wars"
          onSelect={() => {}}
          onSignIn={onSignIn}
          onGetApp={() => {}}
          onPlayWeb={onPlayWeb}
        />
      </HubContext.Provider>,
    );

    const startBtn = Array.from(container.querySelectorAll("button")).find((btn) =>
      btn.textContent?.includes("Start Web"),
    );
    expect(startBtn).toBeTruthy();

    await act(async () => {
      startBtn!.click();
    });

    expect(onPlayWeb).toHaveBeenCalledWith("social-wars");
    expect(openSpy).not.toHaveBeenCalled();
    expect(launchTitleSpy).not.toHaveBeenCalled();

    // Signed-out click redirects to login with returnTo: { tab: "play", slug }
    await render(
      <HubContext.Provider value={{ api: mockApi, hostMode: "web" }}>
        <ArcadeFloor
          titles={sampleTitles}
          player={null}
          selectedSlug="social-wars"
          onSelect={() => {}}
          onSignIn={onSignIn}
          onGetApp={() => {}}
          onPlayWeb={onPlayWeb}
        />
      </HubContext.Provider>,
    );

    const guestStartBtn = Array.from(container.querySelectorAll("button")).find((btn) =>
      btn.textContent?.includes("Start Web"),
    );
    await act(async () => {
      guestStartBtn!.click();
    });

    expect(onSignIn).toHaveBeenCalledWith("Sign in to launch Social Wars on Web.", {
      tab: "play",
      slug: "social-wars",
    });
    expect(openSpy).not.toHaveBeenCalled();
  });

  it("renders slim navbar, fullscreen stage iframe, and keeps LoadingOverlay until minDurationMs + valid fa:ready", async () => {
    let ticketCount = 0;
    const launchTitle = vi.fn(async (slug: string) => {
      ticketCount += 1;
      return makeLaunch(slug, ticketCount);
    });
    const mockApi = { ...hubApi, launchTitle } as HubApi;
    const backGuardRef = { current: null as (() => boolean) | null };

    await render(
      <HubContext.Provider value={{ api: mockApi, hostMode: "web" }}>
        <PlayShell
          slug="social-wars"
          titles={sampleTitles}
          offline={false}
          player={testPlayer}
          sessionReady={true}
          backGuardRef={backGuardRef}
          onExit={() => {}}
          onSignIn={() => {}}
          onGetApp={() => {}}
        />
      </HubContext.Provider>,
    );
    await flush();

    // Navbar and iframe rendered
    expect(container.querySelector(".play-topbar")).toBeTruthy();
    expect(container.querySelector(".play-title-name")?.textContent).toBe("Social Wars");
    expect(launchTitle).toHaveBeenCalledTimes(1);
    expect(launchTitle).toHaveBeenCalledWith("social-wars", "Web");

    const iframe = container.querySelector("iframe.play-frame") as HTMLIFrameElement;
    expect(iframe).toBeTruthy();
    expect(iframe.getAttribute("allow")).toBe("autoplay; fullscreen");
    expect(iframe.getAttribute("src")).toBe(
      "https://social-wars.play.flasharcade.test/_fa/redeem?ticket=ticket-1",
    );

    // Fullscreen button targets stage container only (not topbar)
    const stage = container.querySelector(".play-stage") as HTMLDivElement;
    const fsSpy = vi.fn(async () => {});
    stage.requestFullscreen = fsSpy;
    const fsBtn = Array.from(container.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("Fullscreen"),
    );
    await act(async () => {
      fsBtn!.click();
    });
    expect(fsSpy).toHaveBeenCalledTimes(1);

    // Overlay initially visible
    expect(container.querySelector(".play-loader")).toBeTruthy();

    // Wrong origin postMessage must be ignored even after minDurationMs
    await act(async () => {
      vi.advanceTimersByTime(1600);
    });
    await act(async () => {
      window.dispatchEvent(
        new MessageEvent("message", {
          origin: "https://evil.example.com",
          data: { type: "fa:ready", slug: "social-wars" },
        }),
      );
    });
    expect(container.querySelector(".play-loader")?.getAttribute("data-phase")).toBe("visible");

    // Wrong slug postMessage must also be ignored
    await act(async () => {
      window.dispatchEvent(
        new MessageEvent("message", {
          origin: "https://social-wars.play.flasharcade.test",
          data: { type: "fa:ready", slug: "other-game" },
        }),
      );
    });
    expect(container.querySelector(".play-loader")?.getAttribute("data-phase")).toBe("visible");

    // Valid fa:ready from launch.titleOrigin fades and dismisses overlay
    await act(async () => {
      window.dispatchEvent(
        new MessageEvent("message", {
          origin: "https://social-wars.play.flasharcade.test",
          data: { type: "fa:ready", slug: "social-wars" },
        }),
      );
    });
    expect(container.querySelector(".play-loader")?.getAttribute("data-phase")).toBe("fading");

    await act(async () => {
      vi.advanceTimersByTime(400);
    });
    expect(container.querySelector(".play-loader")).toBeNull();
  });

  it("keeps LoadingOverlay visible until minDurationMs even when fa:ready arrives early", async () => {
    await render(
      <LoadingOverlay
        titleName="Social Wars"
        ready={true}
        launchKey="k1"
        initialConfig={parseLoaderConfig({
          type: "placeholder",
          src: "",
          loop: true,
          minDurationMs: 1500,
          fallbackTimeoutMs: 12000,
          background: "#0b0e14",
        })}
      />,
    );

    expect(container.querySelector(".play-loader")?.getAttribute("data-phase")).toBe("visible");
    expect(container.querySelector(".play-loader")?.getAttribute("aria-label")).toBe("Loading Social Wars");
    expect(container.querySelector(".loader-game")?.textContent).toBe("Social Wars");

    await act(async () => {
      vi.advanceTimersByTime(1400);
    });
    expect(container.querySelector(".play-loader")?.getAttribute("data-phase")).toBe("visible");

    await act(async () => {
      vi.advanceTimersByTime(150);
    });
    expect(container.querySelector(".play-loader")?.getAttribute("data-phase")).toBe("fading");

    await act(async () => {
      vi.advanceTimersByTime(400);
    });
    expect(container.querySelector(".play-loader")).toBeNull();
  });

  it("confirms Exit Game, revokes own Title Session, clears iframe, and calls onExit", async () => {
    const launchTitle = vi.fn(async (slug: string) => makeLaunch(slug, 1));
    const revokeOwnTitleSession = vi.fn(async (slug: string) => ({
      ok: true as const,
      titleSlug: slug,
      revoked: true,
    }));
    const onExit = vi.fn();
    const mockApi = { ...hubApi, launchTitle, revokeOwnTitleSession } as HubApi;
    const backGuardRef = { current: null as (() => boolean) | null };

    await render(
      <HubContext.Provider value={{ api: mockApi, hostMode: "web" }}>
        <PlayShell
          slug="social-wars"
          titles={sampleTitles}
          offline={false}
          player={testPlayer}
          sessionReady={true}
          backGuardRef={backGuardRef}
          onExit={onExit}
          onSignIn={() => {}}
          onGetApp={() => {}}
        />
      </HubContext.Provider>,
    );
    await flush();

    // Open Exit confirmation via navbar Exit Game button
    const exitNavBtn = container.querySelector(".play-exit-btn") as HTMLButtonElement;
    await act(async () => {
      exitNavBtn.click();
    });

    const dialog = container.querySelector("dialog[open]");
    expect(dialog?.querySelector("h2")?.textContent).toBe("Exit Social Wars?");
    expect(dialog?.querySelector("p")?.textContent).toContain("return to the Arcade Floor");

    // Cancel keeps game active
    const cancelBtn = Array.from(dialog!.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("Cancel"),
    );
    await act(async () => {
      cancelBtn!.click();
    });
    expect(container.querySelector("dialog[open]")).toBeNull();
    expect(revokeOwnTitleSession).not.toHaveBeenCalled();

    // Trigger via browser Back guard -> opens Exit confirmation again
    await act(async () => {
      const intercepted = backGuardRef.current?.();
      expect(intercepted).toBe(true);
    });
    expect(container.querySelector("dialog[open] h2")?.textContent).toBe("Exit Social Wars?");

    // Confirm Exit
    const confirmExitBtn = container.querySelector("dialog[open] button.primary-btn") as HTMLButtonElement;
    await act(async () => {
      confirmExitBtn.click();
    });
    await flush();

    expect(revokeOwnTitleSession).toHaveBeenCalledWith("social-wars");
    expect(container.querySelector("iframe.play-frame")).toBeNull();
    expect(onExit).toHaveBeenCalledTimes(1);
  });

  it("confirms Reload and mints a fresh Launch Ticket", async () => {
    let seq = 0;
    const launchTitle = vi.fn(async (slug: string) => {
      seq += 1;
      return makeLaunch(slug, seq);
    });
    const mockApi = { ...hubApi, launchTitle } as HubApi;
    const backGuardRef = { current: null as (() => boolean) | null };

    await render(
      <HubContext.Provider value={{ api: mockApi, hostMode: "web" }}>
        <PlayShell
          slug="social-wars"
          titles={sampleTitles}
          offline={false}
          player={testPlayer}
          sessionReady={true}
          backGuardRef={backGuardRef}
          onExit={() => {}}
          onSignIn={() => {}}
          onGetApp={() => {}}
        />
      </HubContext.Provider>,
    );
    await flush();

    expect(launchTitle).toHaveBeenCalledTimes(1);
    expect(container.querySelector("iframe.play-frame")?.getAttribute("src")).toContain("ticket=ticket-1");

    const reloadNavBtn = Array.from(container.querySelectorAll<HTMLButtonElement>(".play-topbar button")).find(
      (b) => b.textContent?.includes("Reload"),
    );
    await act(async () => {
      reloadNavBtn!.click();
    });

    const dialog = container.querySelector("dialog[open]");
    expect(dialog?.querySelector("h2")?.textContent).toBe("Reload Social Wars?");
    expect(dialog?.querySelector("p")?.textContent).toContain("unsaved progress");

    const confirmReloadBtn = dialog!.querySelector("button.primary-btn") as HTMLButtonElement;
    await act(async () => {
      confirmReloadBtn.click();
    });
    await flush();

    expect(launchTitle).toHaveBeenCalledTimes(2);
    expect(container.querySelector("iframe.play-frame")?.getAttribute("src")).toContain("ticket=ticket-2");
  });

  it("shows dark error card with app CTA for non-Web-playable titles", async () => {
    const onGetApp = vi.fn();
    const backGuardRef = { current: null as (() => boolean) | null };
    const launchTitle = vi.fn();
    const mockApi = { ...hubApi, launchTitle } as HubApi;

    await render(
      <HubContext.Provider value={{ api: mockApi, hostMode: "web" }}>
        <PlayShell
          slug="farmville"
          titles={sampleTitles}
          offline={false}
          player={testPlayer}
          sessionReady={true}
          backGuardRef={backGuardRef}
          onExit={() => {}}
          onSignIn={() => {}}
          onGetApp={onGetApp}
        />
      </HubContext.Provider>,
    );
    await flush();

    expect(launchTitle).not.toHaveBeenCalled();
    expect(container.querySelector(".play-error-card")?.textContent).toContain(
      "FarmVille isn’t available on the web",
    );
    const desktopBtn = Array.from(
      container.querySelectorAll<HTMLButtonElement>(".play-error-card button"),
    ).find((b) => b.textContent?.includes("Get Desktop App"));
    expect(desktopBtn).toBeTruthy();

    await act(async () => {
      desktopBtn!.click();
    });
    expect(onGetApp).toHaveBeenCalledWith({ slug: "farmville", channel: "Desktop" });
  });
});
