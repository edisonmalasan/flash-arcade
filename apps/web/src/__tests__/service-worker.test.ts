import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { expect, it, vi } from "vitest";

const script = readFileSync(new URL("../../public/sw.js", import.meta.url), "utf8");

function worker(origin = "https://hub.test") {
  const handlers: Record<string, (event: object) => void> = {};
  const cache = { addAll: vi.fn(), match: vi.fn() };
  const caches = {
    open: async () => cache,
    keys: async () => ["flash-arcade-shell-v1", "another-app"],
    delete: vi.fn(),
  };
  const self = {
    location: new URL(origin),
    shellAssets: ["/assets/index-test.js", "/assets/index-test.css"],
    addEventListener: (name: string, listener: (event: object) => void) => {
      handlers[name] = listener;
    },
    clients: { claim: vi.fn() },
  };
  runInNewContext(script, {
    self,
    caches,
    URL,
    Response,
    fetch: async () => {
      throw new Error("Offline");
    },
  });
  function dispatch(event: string, path = "/", mode = "navigate", method = "GET") {
    let result: Promise<Response> | undefined;
    const capture = (promise: Promise<Response>) => {
      result = promise;
    };
    handlers[event]({
      request: { url: new URL(path, origin).href, mode, method },
      waitUntil: capture,
      respondWith: capture,
    });
    return result;
  }
  return { dispatch, cache, caches };
}

it("installs the versioned shell before the first offline visit and only expires Hub shell caches", async () => {
  const { dispatch, cache, caches } = worker();
  await dispatch("install");
  expect(cache.addAll).toHaveBeenCalledWith(
    expect.arrayContaining(["/", "/manifest.webmanifest", "/assets/index-test.js", "/assets/index-test.css"]),
  );
  await dispatch("activate");
  expect(caches.delete.mock.calls).toEqual([["flash-arcade-shell-v1"]]);
  cache.match.mockResolvedValueOnce(new Response("cached shell"));
  expect(await (await dispatch("fetch", "/downloads"))?.text()).toBe("cached shell");
  expect(cache.match).toHaveBeenCalledWith("/");
  expect((await dispatch("fetch", "/profile"))?.status).toBe(503);
});

it("leaves private requests, other origins and Title traffic to the network", () => {
  const { dispatch } = worker();
  for (const path of ["/api", "/api/auth/me", "/api/config/public", "/_fa/redeem", "https://other.test/"]) {
    expect(dispatch("fetch", path)).toBeUndefined();
  }
  expect(dispatch("fetch", "/assets/index-test.js", "cors", "POST")).toBeUndefined();
  expect(dispatch("fetch", "/assets/unknown.js", "cors")).toBeUndefined();
  expect(worker("https://wild-ones.play.hub.test").dispatch("fetch", "/")).toBeUndefined();
});
