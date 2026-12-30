import { createHash, createHmac, timingSafeEqual } from "node:crypto";

export const slug = "ninja-saga";

// The private realtime services receive only a session digest and a
// short-lived, purpose-specific MAC. No grant or bearer is forwarded.
export function evictionSignature(session, time, secret) {
  return createHmac("sha256", secret).update(["evict", slug, time, session].join(".")).digest("hex");
}

export function requireAccess(condition, status = 403) {
  if (!condition) throw Object.assign(new Error("Request denied"), { status });
}

// The same fields and byte order as packages/shared/src/headers-node.ts.
// Only these headers cross the proxy boundary. The name isn't a signed key.
export function verify(headers, secret) {
  const signed = {};
  function read(field) {
    const key = "x-fa-" + field;
    const value = headers[key]?.trim() ?? "";
    requireAccess(value || field === "friend-ids", 401);
    return signed[key] = value;
  }
  const player = read("player-id");
  read("player-name");
  const role = read("player-role");
  const title = read("title-slug");
  const session = read("session-id");
  const friends = read("friend-ids");
  const time = read("timestamp");
  const signature = read("signature");
  requireAccess(secret && title === slug && ["Player", "Moderator", "Admin"].includes(role));
  requireAccess(/^\d+$/.test(time) && Math.abs(Math.floor(Date.now() / 1000) - Number(time)) <= 300);
  const payload = [time, title, player, session, role, friends].join(".");
  const expected = createHmac("sha256", secret).update(payload).digest();
  requireAccess(/^[a-f\d]{64}$/i.test(signature) && timingSafeEqual(expected, Buffer.from(signature, "hex")));
  return {
    signed, player, friends: friends.split(",").filter(id => id && id !== player),
    session: createHash("sha256").update(session).digest("hex"),
  };
}

export function endpoints({ FA_DOMAIN: domain, FA_ASSET_CDN_BASE_URL: base }) {
  requireAccess(domain === "localhost" || /^[a-z\d-]+(?:\.[a-z\d-]+)+$/i.test(domain ?? ""), 503);
  const cdn = new URL(base);
  requireAccess(cdn.protocol === "https:" && !cdn.username && !cdn.password && !cdn.search && !cdn.hash, 503);
  const origin = "wss://" + slug + ".play." + domain;
  return {
    cdn: cdn.href.replace(/\/+$/, "") + "/" + slug + "/",
    pvp_socket: origin + "/pvp",
    chat_socket: origin + "/chat",
  };
}
