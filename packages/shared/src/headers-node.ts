import { createHmac, timingSafeEqual } from "node:crypto";
import { PlayerRoleSchema } from "./glossary.js";
import {
  GATEWAY_HEADERS,
  buildCanonicalGatewayPayload,
  normalizeFriendIds,
  type GatewayIdentityContext,
  type SignedGatewayHeaders,
} from "./headers.js";

export {
  GATEWAY_HEADERS,
  buildCanonicalGatewayPayload,
  normalizeFriendIds,
  type GatewayIdentityContext,
  type SignedGatewayHeaders,
};

export function computeGatewaySignature(
  secret: string,
  canonicalPayload: string,
): string {
  return createHmac("sha256", secret).update(canonicalPayload, "utf8").digest("hex");
}

export function signGatewayHeaders(
  ctx: GatewayIdentityContext,
  secret: string,
): SignedGatewayHeaders {
  const timestamp = String(ctx.timestamp ?? Math.floor(Date.now() / 1000));
  const friendIdsCsv = normalizeFriendIds(ctx.friendIds).join(",");
  const payload = buildCanonicalGatewayPayload({
    timestamp,
    titleSlug: ctx.titleSlug,
    playerId: ctx.playerId,
    sessionId: ctx.sessionId,
    playerRole: ctx.playerRole,
    friendIdsCsv,
  });
  const signature = computeGatewaySignature(secret, payload);

  return {
    "X-FA-Player-Id": ctx.playerId,
    "X-FA-Player-Name": ctx.playerName,
    "X-FA-Player-Role": ctx.playerRole,
    "X-FA-Title-Slug": ctx.titleSlug,
    "X-FA-Session-Id": ctx.sessionId,
    "X-FA-Friend-Ids": friendIdsCsv,
    "X-FA-Timestamp": timestamp,
    "X-FA-Signature": signature,
  };
}

export interface VerifyGatewayOptions {
  expectedTitleSlug: string;
  secret: string;
  nowSeconds?: number;
  maxSkewSeconds?: number;
}

export type VerifyGatewayResult =
  | { ok: true; identity: Required<GatewayIdentityContext> }
  | { ok: false; code: string; reason: string };

function readHeader(
  headers: Record<string, string | string[] | undefined>,
  lowerName: string,
): string | undefined {
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === lowerName) {
      if (Array.isArray(v)) return v[0];
      return v;
    }
  }
  return undefined;
}

export function verifyGatewayHeaders(
  headers: Record<string, string | string[] | undefined>,
  options: VerifyGatewayOptions,
): VerifyGatewayResult {
  const playerId = readHeader(headers, GATEWAY_HEADERS.playerId)?.trim();
  const playerName = readHeader(headers, GATEWAY_HEADERS.playerName)?.trim();
  const rawRole = readHeader(headers, GATEWAY_HEADERS.playerRole)?.trim();
  const titleSlug = readHeader(headers, GATEWAY_HEADERS.titleSlug)?.trim();
  const sessionId = readHeader(headers, GATEWAY_HEADERS.sessionId)?.trim();
  const friendIdsCsv = readHeader(headers, GATEWAY_HEADERS.friendIds)?.trim() ?? "";
  const timestampStr = readHeader(headers, GATEWAY_HEADERS.timestamp)?.trim();
  const signature = readHeader(headers, GATEWAY_HEADERS.signature)?.trim();

  if (!playerId || !playerName || !rawRole || !titleSlug || !sessionId || !timestampStr || !signature) {
    return { ok: false, code: "MISSING_HEADERS", reason: "Missing required X-FA-* gateway headers." };
  }

  const parsedRole = PlayerRoleSchema.safeParse(rawRole);
  if (!parsedRole.success) {
    return { ok: false, code: "INVALID_ROLE", reason: "Invalid X-FA-Player-Role header." };
  }

  if (titleSlug !== options.expectedTitleSlug) {
    return {
      ok: false,
      code: "TITLE_SLUG_MISMATCH",
      reason: `Expected title slug '${options.expectedTitleSlug}', got '${titleSlug}'.`,
    };
  }

  if (!/^\d+$/.test(timestampStr)) {
    return { ok: false, code: "INVALID_TIMESTAMP", reason: "Malformed X-FA-Timestamp header." };
  }
  const timestamp = Number.parseInt(timestampStr, 10);
  const nowSeconds = options.nowSeconds ?? Math.floor(Date.now() / 1000);
  const maxSkewSeconds = options.maxSkewSeconds ?? 300;
  if (Math.abs(nowSeconds - timestamp) > maxSkewSeconds) {
    return { ok: false, code: "EXPIRED_TIMESTAMP", reason: "Gateway signature timestamp outside skew window." };
  }

  const payload = buildCanonicalGatewayPayload({
    timestamp: timestampStr,
    titleSlug,
    playerId,
    sessionId,
    playerRole: parsedRole.data,
    friendIdsCsv,
  });
  const expectedSig = computeGatewaySignature(options.secret, payload);
  const sigBuf = Buffer.from(signature.toLowerCase(), "utf8");
  const expectedBuf = Buffer.from(expectedSig, "utf8");
  if (sigBuf.length !== expectedBuf.length || !timingSafeEqual(sigBuf, expectedBuf)) {
    return { ok: false, code: "INVALID_SIGNATURE", reason: "Gateway HMAC signature verification failed." };
  }

  const friendIds = friendIdsCsv
    ? friendIdsCsv.split(",").map((id) => id.trim()).filter(Boolean)
    : [];

  return {
    ok: true,
    identity: {
      playerId,
      playerName,
      playerRole: parsedRole.data,
      titleSlug,
      sessionId,
      friendIds,
      timestamp,
    },
  };
}
