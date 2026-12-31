import { buildLauncherDeepLink } from "@flash-arcade/shared";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { App } from "../../../web/src/App.js";
import { ClientRuntimes, LauncherApp } from "../App.js";
import { createLauncherApi, normalizeHubUrl } from "../api.js";
import { resolveSuffix, validateIssuedLaunch } from "../launch-plan.js";

beforeEach(() => vi.stubGlobal("localStorage", { getItem: () => null }));
afterEach(() => vi.unstubAllGlobals());

it("lists all three managed runners in preview without claiming installation or verification", () => {
  const html = renderToStaticMarkup(<ClientRuntimes />);
  expect(html).toContain("Client Runtimes");
  expect(html).toContain("Browser preview");
  for (const runner of ["ppapi-kiosk", "flash-projector", "adobe-air"]) {
    expect(html).toContain(runner);
  }
  expect(html.match(/Not inspected/g)).toHaveLength(3);
  expect(html).not.toContain("SHA-256 verified");
  expect(html).toContain("Refresh");
});

it("keeps the Web Hub navigation and adds launcher tools without exposing Admin to guests", () => {
  vi.stubGlobal("location", new URL("http://localhost:1420/"));
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
  const web = renderToStaticMarkup(<App />);
  const launcher = renderToStaticMarkup(<LauncherApp />);
  for (const html of [web, launcher]) {
    for (const label of ["Arcade Floor", "Friends", "Profile", "Sign in", "Register"]) {
      expect(html).toContain(`>${label}</button>`);
    }
    expect(html).not.toContain(">Admin</button>");
  }
  expect(web).not.toContain(">Launcher</button>");
  expect(web).toContain(">Get Apps</button>");
  expect(launcher).not.toContain(">Get Apps</button>");
  expect(launcher).toContain(">Launcher</button>");
});

it("opens the same verification form when a launcher link contains a token", () => {
  vi.stubGlobal("location", new URL("http://localhost:1420/verify?token=verification-code"));
  vi.stubGlobal("matchMedia", () => ({ matches: true }));
  const html = renderToStaticMarkup(<LauncherApp />);
  expect(html).toContain("Verify email");
  expect(html).toContain('value="verification-code"');
});

it("identifies the launcher in the login body even through the same-origin cookie proxy", async () => {
  vi.stubGlobal("location", new URL("http://localhost:1420/"));
  const request = vi.fn<typeof fetch>(async () => Response.json({ player: { username: "Alex" } }));
  const api = createLauncherApi(location.origin, request);
  await api.login("Alex", "test-password");
  expect(request).toHaveBeenCalledWith(
    "http://localhost:1420/api/auth/login",
    expect.objectContaining({
      credentials: "include",
      body: JSON.stringify({ identifier: "Alex", password: "test-password", clientMode: "desktop-launcher" }),
    }),
  );
});

it("restores a desktop session only for its Hub, then forgets it on sign out", async () => {
  const storage = new Map<string, string>();
  vi.stubGlobal("sessionStorage", {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
    removeItem: (key: string) => storage.delete(key),
  });
  const request = vi.fn<typeof fetch>(async (url) =>
    String(url).endsWith("/login")
      ? Response.json({ player: { username: "Alex" }, sessionToken: "sample-session" })
      : Response.json({ ok: true }),
  );
  const url = "https://hub.example.test";
  await createLauncherApi(url + "/", request).login("Alex", "test-password");
  expect(JSON.parse(String(request.mock.calls[0][1]?.body))).toMatchObject({
    clientMode: "desktop-launcher",
  });
  const restored = createLauncherApi(url, request);
  await restored.getMe();
  await restored.getFriends();
  await restored.launchTitle("social-empires", "Desktop");
  await createLauncherApi("https://other.example.test", request).getMe();
  await restored.logout();
  await createLauncherApi(url, request).getMe();
  const auth = request.mock.calls.map(([, init]) => new Headers(init?.headers).get("authorization"));
  const token = "Bearer sample-session";
  expect(auth).toEqual([null, token, token, token, null, token, null]);
  expect(storage.size).toBe(0);
});

it("keeps the sign-in form active if the Hub returns a fallback HTML page", async () => {
  const api = createLauncherApi("https://hub.example.test", async () => new Response("<html></html>"));
  await expect(api.login("Alex", "test-password")).rejects.toThrow(/invalid response/);
});

it("verifies a cookie-only session before showing a signed-in Player across origins", async () => {
  const player = { id: "player-1", username: "Alex" };
  let accepted = false;
  const api = createLauncherApi("https://hub.example.test", async (url) =>
    String(url).endsWith("/login") || accepted
      ? Response.json({ player })
      : Response.json({ error: { message: "Sign in required." } }, { status: 401 }),
  );
  await expect(api.login("Alex", "test-password")).rejects.toThrow(/desktop session/);
  accepted = true;
  await expect(api.login("Alex", "test-password")).resolves.toEqual({ player });
});

it("rejects Hub addresses containing credentials, paths or insecure remote origins", () => {
  expect(normalizeHubUrl("http://127.0.0.1:8080/")).toBe("http://127.0.0.1:8080");
  for (const url of ["https://user@hub.test", "https://hub.test/account", "http://hub.test", "file:///"]) {
    expect(() => normalizeHubUrl(url)).toThrow();
  }
});

it("checks the Title, origin, runner and ticket before handing a launch to the desktop host", () => {
  const title = { slug: "social-empires", desktopRunner: "ppapi-kiosk" } as const;
  const payload = {
    titleSlug: title.slug,
    runner: title.desktopRunner,
    ticket: "0123456789abcdef",
    origin: "https://social-empires.play.flasharcade.local",
  };
  const ticket = {
    channel: "Desktop" as const,
    titleSlug: title.slug,
    titleOrigin: payload.origin,
    ticket: payload.ticket,
    launchUrl: buildLauncherDeepLink(payload),
    expiresAt: "2030-01-01T00:00:00Z",
  };
  const suffix = resolveSuffix("play.localhost", ticket.launchUrl);
  expect(validateIssuedLaunch(title, ticket, suffix).payload).toEqual(payload);
  expect(() => validateIssuedLaunch(title, ticket, "play.example.test")).toThrow();
  expect(() => validateIssuedLaunch(title, { ...ticket, ticket: "another-ticket" }, suffix)).toThrow();
  expect(() => validateIssuedLaunch({ ...title, desktopRunner: "adobe-air" }, ticket, suffix)).toThrow();
  expect(() => validateIssuedLaunch({ ...title, slug: "social-wars" }, ticket, suffix)).toThrow();
});
