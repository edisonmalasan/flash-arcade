// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AndroidApp } from "../App.js";
import { createAndroidApi } from "../android-api.js";

const origin = "https://car-town.play.example.test";
const container = document.createElement("div");
let root: Root;
const frame = () => container.querySelector("iframe")!;
const overlay = () => container.querySelector(".stage-loading");
const request = vi.fn<typeof fetch>();

async function click(label: string) {
  const button = Array.from(container.querySelectorAll("button"))
    .find((b) => (b.getAttribute("aria-label") ?? b.textContent?.trim()) === label);
  expect(button?.disabled, label).toBe(false);
  await act(async () => button!.click());
}

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  let seq = 0;
  request.mockReset().mockImplementation(async (input) => {
    const url = String(input);
    if (url.endsWith("/me")) return Response.json({ player: { username: "Alex" } });
    if (url.endsWith("/friends")) return Response.json({ incomingRequests: [] });
    if (url.endsWith("/launch")) {
      const ticket = `fresh-android-ticket-${++seq}`;
      return Response.json({
        titleSlug: "car-town", titleOrigin: origin, channel: "Android", ticket,
        launchUrl: `${origin}/_fa/redeem?ticket=${ticket}`,
      });
    }
    return Response.json({});
  });
  const api = createAndroidApi("https://example.test", request);
  // Happy DOM disables iframe navigation. Give each detached frame a distinct message source.
  const sources = new WeakMap<HTMLIFrameElement, Window>();
  vi.spyOn(HTMLIFrameElement.prototype, "contentWindow", "get").mockImplementation(
    function (this: HTMLIFrameElement) {
      if (!sources.has(this)) sources.set(this, {} as Window);
      return sources.get(this)!;
    },
  );
  root = createRoot(container);
  await act(async () => root.render(<AndroidApp api={api} initialFilter="all" />));
});

afterEach(async () => {
  await act(async () => root.unmount());
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("only accepts ready from this Title and frame, then reloads with a fresh Android ticket and timeout", async () => {
  await click("Play Torque Yard");
  expect(container.querySelector(".stage-runtime")?.textContent).toBe("Native HTML5");
  expect(frame().src).toContain("ticket=fresh-android-ticket-1");
  const first = frame().contentWindow!;
  function ready(from = origin, slug = "car-town", source: Window = first) {
    act(() => {
      window.dispatchEvent(new MessageEvent("message", { origin: from, source, data: { type: "fa:ready", slug } }));
    });
  }
  ready("https://untrusted.test");
  ready(origin, "other");
  ready(origin, "car-town", window);
  expect(overlay()?.textContent).toContain("Flash Arcade");
  ready();
  expect(overlay()).toBeNull();
  await click("Reload game");
  expect(frame().src).toContain("ticket=fresh-android-ticket-2");
  expect(request.mock.calls.filter(([url]) => String(url).endsWith("/car-town/launch"))).toMatchObject([
    [expect.any(String), { body: '{"channel":"Android"}' }],
    [expect.any(String), { body: '{"channel":"Android"}' }],
  ]);
  ready();
  act(() => { vi.advanceTimersByTime(11_999); });
  expect(overlay()).toBeTruthy();
  act(() => { vi.advanceTimersByTime(1); });
  expect(overlay()).toBeNull();
});

it("keeps the existing game when a reload target is untrusted", async () => {
  await click("Play Torque Yard");
  const previous = frame();
  request.mockResolvedValueOnce(Response.json({ launchUrl: "https://bad.test/_fa/redeem?ticket=0123456789abcdef" }));
  await click("Reload game");
  expect(container.querySelector(".game-stage [role=alert]")?.textContent).toMatch(/untrusted/i);
  expect(frame()).toBe(previous);
});

it("revokes only on confirmed exit and still exits if the Hub is unreachable", async () => {
  await click("Play Torque Yard");
  request.mockClear();
  await click("Exit");
  await click("Cancel");
  expect(frame()).toBeTruthy();
  expect(request).not.toHaveBeenCalled();
  await click("Exit");
  request.mockRejectedValueOnce(new Error("Offline"));
  await click("Confirm Exit");
  expect(request).toHaveBeenCalledExactlyOnceWith(
    "https://example.test/api/titles/car-town/session/revoke", expect.objectContaining({ method: "POST" }),
  );
  expect(frame()).toBeNull();
});

it("discards a pending reload while waiting for the Hub to revoke the session", async () => {
  await click("Play Torque Yard");
  const previous = frame();
  let finishLaunch!: (response: Response) => void;
  let finishRevoke!: (response: Response) => void;
  request.mockImplementationOnce(() => new Promise((resolve) => { finishLaunch = resolve; }));
  request.mockImplementationOnce(() => new Promise((resolve) => { finishRevoke = resolve; }));
  await click("Reload game");
  await click("Exit");
  await click("Confirm Exit");
  await act(async () => finishLaunch(Response.json({
    titleSlug: "car-town", titleOrigin: origin, channel: "Android", ticket: "late-android-ticket",
    launchUrl: `${origin}/_fa/redeem?ticket=late-android-ticket`,
  })));
  expect(frame()).toBe(previous);
  await act(async () => finishRevoke(Response.json({ ok: true, revoked: true })));
  expect(frame()).toBeNull();
});

it("offers reset on playable games, requires confirmation and shows the Hub outcome", async () => {
  expect(container.querySelectorAll('[aria-label^="Reset Game Save for"]')).toHaveLength(12);
  request.mockClear();
  await click("Reset Game Save for Torque Yard");
  await click("Cancel");
  expect(request).not.toHaveBeenCalled();
  await click("Reset Game Save for Torque Yard");
  await click("Confirm Reset");
  expect(request).toHaveBeenCalledExactlyOnceWith(
    "https://example.test/api/titles/car-town/save/reset", expect.objectContaining({ body: '{"confirmed":true}' }),
  );
  expect(container.textContent).toContain("Game Save reset approved for Torque Yard");
  request.mockResolvedValueOnce(Response.json({ error: { message: "Cooldown active" } }, { status: 429 }));
  await click("Reset Game Save for Torque Yard");
  await click("Confirm Reset");
  expect(container.querySelector("[role=alert]")?.textContent).toContain("Cooldown active");
});
