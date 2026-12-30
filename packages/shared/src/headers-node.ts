import { createHmac, timingSafeEqual } from "node:crypto";
import {
  ADMIN_GRANT_HEADERS,
  buildCanonicalAdminGrantPayload,
  type SignedAdminGrantHeaders,
} from "./admin-grants.js";
import { PlayerRoleSchema } from "./glossary.js";
import {
  GATEWAY_HEADERS,
  buildCanonicalGatewayPayload,
  normalizeFriendIds,
  type GatewayIdentityContext,
  type SignedGatewayHeaders,
} from "./headers.js";

export {
  ADMIN_GRANT_HEADERS,
  GATEWAY_HEADERS,
  buildCanonicalAdminGrantPayload,
  buildCanonicalGatewayPayload,
  normalizeFriendIds,
  type GatewayIdentityContext,
  type SignedAdminGrantHeaders,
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

export interface AdminGrantSignInput {
  grantId: string;
  adminPlayerId: string;
  targetPlayerId: string;
  titleSlug: string;
  resourceKey: string;
  amount: number;
  itemId?: string | null;
  characterId?: string | null;
  timestamp?: number;
}

export function signAdminGrantHeaders(
  input: AdminGrantSignInput,
  secret: string,
): SignedAdminGrantHeaders {
  const timestamp = String(input.timestamp ?? Math.floor(Date.now() / 1000));
  const payload = buildCanonicalAdminGrantPayload({
    timestamp,
    titleSlug: input.titleSlug,
    grantId: input.grantId,
    adminPlayerId: input.adminPlayerId,
    targetPlayerId: input.targetPlayerId,
    resourceKey: input.resourceKey,
    amount: input.amount,
    itemId: input.itemId ?? null,
    characterId: input.characterId ?? null,
  });
  const signature = computeGatewaySignature(secret, payload);
  return {
    "X-FA-Admin-Grant-Id": input.grantId,
    "X-FA-Admin-Actor-Id": input.adminPlayerId,
    "X-FA-Title-Slug": input.titleSlug,
    "X-FA-Timestamp": timestamp,
    "X-FA-Signature": signature,
  };
}

export interface VerifyAdminGrantOptions {
  expectedTitleSlug: string;
  secret: string;
  nowSeconds?: number;
  maxSkewSeconds?: number;
}

export interface VerifyAdminGrantBody {
  grantId: string;
  titleSlug: string;
  targetPlayerId: string;
  adminPlayerId: string;
  resourceKey: string;
  amount: number;
  itemId?: string | null;
  characterId?: string | null;
}

export type VerifyAdminGrantResult =
  | {
      ok: true;
      context: {
        grantId: string;
        adminPlayerId: string;
        titleSlug: string;
        timestamp: number;
      };
    }
  | { ok: false; code: string; reason: string };

export function verifyAdminGrantHeaders(
  headers: Record<string, string | string[] | undefined>,
  body: VerifyAdminGrantBody,
  options: VerifyAdminGrantOptions,
): VerifyAdminGrantResult {
  const grantId = readHeader(headers, ADMIN_GRANT_HEADERS.grantId)?.trim();
  const adminActorId = readHeader(headers, ADMIN_GRANT_HEADERS.adminActorId)?.trim();
  const titleSlug = readHeader(headers, ADMIN_GRANT_HEADERS.titleSlug)?.trim();
  const timestampStr = readHeader(headers, ADMIN_GRANT_HEADERS.timestamp)?.trim();
  const signature = readHeader(headers, ADMIN_GRANT_HEADERS.signature)?.trim();

  if (!grantId || !adminActorId || !titleSlug || !timestampStr || !signature) {
    return {
      ok: false,
      code: "MISSING_HEADERS",
      reason: "Missing required X-FA-Admin-* internal grant headers.",
    };
  }

  if (titleSlug !== options.expectedTitleSlug || body.titleSlug !== options.expectedTitleSlug) {
    return {
      ok: false,
      code: "TITLE_SLUG_MISMATCH",
      reason: `Expected title slug '${options.expectedTitleSlug}', got '${titleSlug}'.`,
    };
  }

  if (grantId !== body.grantId || adminActorId !== body.adminPlayerId) {
    return {
      ok: false,
      code: "HEADER_BODY_MISMATCH",
      reason: "Admin grant headers do not match request body identifiers.",
    };
  }

  if (!/^\d+$/.test(timestampStr)) {
    return {
      ok: false,
      code: "INVALID_TIMESTAMP",
      reason: "Malformed X-FA-Timestamp header.",
    };
  }
  const timestamp = Number.parseInt(timestampStr, 10);
  const nowSeconds = options.nowSeconds ?? Math.floor(Date.now() / 1000);
  const maxSkewSeconds = options.maxSkewSeconds ?? 300;
  if (Math.abs(nowSeconds - timestamp) > maxSkewSeconds) {
    return {
      ok: false,
      code: "EXPIRED_TIMESTAMP",
      reason: "Admin grant signature timestamp outside skew window.",
    };
  }

  const payload = buildCanonicalAdminGrantPayload({
    timestamp: timestampStr,
    titleSlug,
    grantId,
    adminPlayerId: adminActorId,
    targetPlayerId: body.targetPlayerId,
    resourceKey: body.resourceKey,
    amount: body.amount,
    itemId: body.itemId ?? null,
    characterId: body.characterId ?? null,
  });
  const expectedSig = computeGatewaySignature(options.secret, payload);
  const sigBuf = Buffer.from(signature.toLowerCase(), "utf8");
  const expectedBuf = Buffer.from(expectedSig, "utf8");
  if (sigBuf.length !== expectedBuf.length || !timingSafeEqual(sigBuf, expectedBuf)) {
    return {
      ok: false,
      code: "INVALID_SIGNATURE",
      reason: "Admin grant HMAC signature verification failed.",
    };
  }

  return {
    ok: true,
    context: {
      grantId,
      adminPlayerId: adminActorId,
      titleSlug,
      timestamp,
    },
  };
}
