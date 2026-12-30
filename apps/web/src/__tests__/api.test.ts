import { afterEach, expect, it, vi } from "vitest";
import { hubApi } from "../api.js";

afterEach(() => vi.unstubAllGlobals());

it("loads public app metadata and clears only the selected Player's Title Session", async () => {
  const request = vi.fn<typeof fetch>(async () => Response.json({ ok: true, revoked: true }));
  vi.stubGlobal("fetch", request);
  await hubApi.getPublicConfig();
  const result = await hubApi.revokePlayerTitleSession("player/1", "wild-ones");
  expect(request.mock.calls[0][0]).toBe("/api/config/public");
  expect(request.mock.calls[1][0]).toBe("/api/admin/players/player%2F1/titles/wild-ones/revoke-session");
  expect(request.mock.calls[1][1]).toMatchObject({ method: "POST", body: "{}" });
  expect(result.revoked).toBe(true);
});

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
