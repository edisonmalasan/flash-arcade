import { afterEach, expect, it, vi } from "vitest";
import { hubApi } from "../api.js";

afterEach(() => vi.unstubAllGlobals());

it("only declares JSON when sending a body, including bodyless Friend removal", async () => {
  const request = vi.fn(async (_url: string, _init: RequestInit) => Response.json({ ok: true }));
  vi.stubGlobal("fetch", request);
  await hubApi.removeFriend("friend-id");
  await hubApi.sendFriendRequest("example");

  const [remove, send] = request.mock.calls;
  expect(remove[0]).toBe("/api/friends/friend-id");
  expect(remove[1]).toMatchObject({ method: "DELETE", credentials: "include" });
  expect(new Headers(remove[1].headers).has("content-type")).toBe(false);
  expect(new Headers(send[1].headers).get("content-type")).toBe("application/json");
  expect(send[1].body).toBe(JSON.stringify({ targetUsername: "example" }));
});
