import type { PlayerRole } from "./glossary.js";

export const GATEWAY_HEADERS = {
  playerId: "x-fa-player-id",
  playerName: "x-fa-player-name",
  playerRole: "x-fa-player-role",
  titleSlug: "x-fa-title-slug",
  sessionId: "x-fa-session-id",
  friendIds: "x-fa-friend-ids",
  timestamp: "x-fa-timestamp",
  signature: "x-fa-signature",
  internalSecret: "x-fa-internal-secret",
} as const;

export interface GatewayIdentityContext {
  playerId: string;
  playerName: string;
  playerRole: PlayerRole;
  titleSlug: string;
  sessionId: string;
  friendIds: string[];
  timestamp?: number;
}

export type SignedGatewayHeaders = {
  "X-FA-Player-Id": string;
  "X-FA-Player-Name": string;
  "X-FA-Player-Role": PlayerRole;
  "X-FA-Title-Slug": string;
  "X-FA-Session-Id": string;
  "X-FA-Friend-Ids": string;
  "X-FA-Timestamp": string;
  "X-FA-Signature": string;
};

export function normalizeFriendIds(friendIds: readonly string[]): string[] {
  return [...new Set(friendIds.map((id) => id.trim()).filter(Boolean))].sort();
}

export function buildCanonicalGatewayPayload(params: {
  timestamp: string;
  titleSlug: string;
  playerId: string;
  sessionId: string;
  playerRole: string;
  friendIdsCsv: string;
}): string {
  return [
    params.timestamp,
    params.titleSlug,
    params.playerId,
    params.sessionId,
    params.playerRole,
    params.friendIdsCsv,
  ].join(".");
}
