import { createHash, createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { verifyGatewayHeaders } from "../../../packages/shared/dist/headers-node.js";

export const slug = "backyard-monsters";
export const emailFor = id => id + "@player.invalid";
export const tokenKey = ({ playerId, sessionId }) => `user-token:game:${playerId}:${sessionId}`;
const activeKey = id => "fa:active:" + id;
const ttl = 3600;
const encode = obj => Buffer.from(JSON.stringify(obj)).toString("base64url");

export class Denied extends Error {
  constructor(status = 403) {
    super("Access denied");
    this.status = status;
  }
}

export function identity(headers, secret) {
  if (!secret) throw new Error("Missing gateway secret");
  const result = verifyGatewayHeaders(headers, { expectedTitleSlug: slug, secret });
  if (!result.ok) throw new Denied(401);
  return result.identity;
}

// The Title Session ID is itself a gateway bearer. Only its digest belongs in Flash.
function claims({ playerId, sessionId }, userid) {
  return {
    playerId, userid, email: emailFor(playerId), sessionType: "game",
    sessionId: createHash("sha256").update(sessionId).digest("hex"),
  };
}

export function gameSessions(redis, secret) {
  if (!secret) throw new Error("Missing BYM secret");
  const mac = input => createHmac("sha256", secret).update(input).digest("base64url");

  // Called under the same per-Player transaction lock as launch and gameplay.
  async function revoke(playerId, userid) {
    const sessionId = await redis.get(activeKey(playerId));
    if (sessionId) {
      const key = tokenKey({ playerId, sessionId });
      await redis.setex("retired:" + key, 601, "1");
      await redis.del(key);
      await redis.del(activeKey(playerId));
    }
    await redis.del("chat-token:" + userid);
  }

  async function issue(id, userid) {
    const key = activeKey(id.playerId);
    if (await redis.get("retired:" + tokenKey(id))) throw new Denied(401);
    const previous = await redis.get(key);
    if (previous && previous !== id.sessionId) await revoke(id.playerId, userid);
    const iat = Math.floor(Date.now() / 1000);
    const payload = { user: claims(id, userid), iat, exp: iat + ttl, jti: randomUUID() };
    const input = encode({ alg: "HS256", typ: "JWT" }) + "." + encode(payload);
    const token = input + "." + mac(input);
    await redis.setex(tokenKey(id), ttl, token);
    await redis.setex(key, ttl, id.sessionId);
    await redis.del("chat-token:" + userid);
    return token;
  }

  async function requireActive(id, token) {
    const keys = [tokenKey(id), activeKey(id.playerId)];
    // One atomic Redis read per request or chat frame, including revocation.
    const [stored, active] = redis.send
      ? await redis.send("MGET", keys)
      : await Promise.all(keys.map(key => redis.get(key)));
    if (!stored || stored !== token || active !== id.sessionId) throw new Denied(401);
  }

  async function requireToken(id, authorization) {
    if (!authorization?.startsWith("Bearer ")) throw new Denied(401);
    const token = authorization.slice(7);
    await requireActive(id, token);
    // Only server-issued records can reach the parser.
    const [header, body, signature] = token.split(".");
    const expected = mac(header + "." + body);
    if (signature?.length !== expected.length ||
        !timingSafeEqual(Buffer.from(signature), Buffer.from(expected))) throw new Denied(401);
    const { user, exp } = JSON.parse(Buffer.from(body, "base64url"));
    if (exp <= Date.now() / 1000 || JSON.stringify(user) !== JSON.stringify(claims(id, user.userid))) {
      throw new Denied(401);
    }
    return { ...user, exp };
  }

  async function handshake(headers, gatewaySecret) {
    const id = identity(headers, gatewaySecret);
    const authorization = headers.authorization;
    const user = await requireToken(id, authorization);
    return { id, token: authorization.slice(7), userid: user.userid, exp: user.exp };
  }

  // The upgrade already verified this exact token and its signed claims.
  // Check the absolute expiry and both live Redis keys on every message.
  async function requireSocket({ id, token, exp }) {
    await requireActive(id, token);
    if (!(exp > Date.now() / 1000)) throw new Denied(401);
  }

  return { issue, requireToken, handshake, requireSocket, revoke };
}
