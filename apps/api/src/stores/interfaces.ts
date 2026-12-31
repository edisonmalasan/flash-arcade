import type {
  AdminAuditLogRecord,
  AdminGrantAuditRecord,
  DeliveryChannel,
  PlayerRole,
  TitleAvailability,
} from "@flash-arcade/shared";

export interface PlayerRecord {
  id: string;
  username: string;
  email: string;
  emailVerified: boolean;
  passwordHash: string;
  role: PlayerRole;
  banned: boolean;
  banReason: string | null;
  saveRetainedUntil: string | null;
  createdAt: string;
}

export interface EmailVerificationRecord {
  token: string;
  playerId: string;
  expiresAt: number;
  consumedAt: number | null;
}

export type PasswordResetRecord = EmailVerificationRecord;

export interface FriendRequestEntity {
  id: string;
  fromPlayerId: string;
  toPlayerId: string;
  status: "pending" | "accepted" | "declined";
  createdAt: string;
}

export interface FriendshipEntity {
  playerId: string;
  friendPlayerId: string;
  createdAt: string;
}

export interface PlatformSessionRecord {
  sessionId: string;
  playerId: string;
  createdAt: number;
  expiresAt: number;
}

export interface LaunchTicketRecord {
  ticket: string;
  playerId: string;
  titleSlug: string;
  channel: DeliveryChannel;
  createdAt: number;
  expiresAt: number;
}

export interface TitleSessionRecord {
  sessionId: string;
  playerId: string;
  titleSlug: string;
  createdAt: number;
  expiresAt: number;
}

export interface TitleHealthState {
  status: "ok" | "degraded" | "unknown";
  consecutiveFailures: number;
  lastCheckedAt: string | null;
  lastError: string | null;
}

export interface AuditLogEntry {
  id: string;
  actorPlayerId: string | null;
  action: string;
  targetType: string;
  targetId: string;
  metadata?: Record<string, unknown>;
  createdAt: string;
}

export interface AdminGrantFilter {
  targetPlayerId?: string;
  titleSlug?: string;
  limit?: number;
}

export interface RateLimitResult {
  count: number;
  resetAtMs: number;
}

export interface CoreDataStore {
  ensureSchema?(): Promise<void>;
  close?(): Promise<void>;
  createPlayer(input: Omit<PlayerRecord, "id" | "createdAt">): Promise<PlayerRecord>;
  findPlayerById(id: string): Promise<PlayerRecord | null>;
  findPlayerByUsername(username: string): Promise<PlayerRecord | null>;
  findPlayerByEmail(email: string): Promise<PlayerRecord | null>;
  searchPlayers(query: string, limit?: number): Promise<PlayerRecord[]>;
  markPlayerEmailVerified(playerId: string): Promise<PlayerRecord | null>;
  setPlayerBan(
    playerId: string,
    banned: boolean,
    reason: string | null,
    saveRetainedUntil: string | null,
  ): Promise<PlayerRecord | null>;
  setPlayerRole(playerId: string, role: PlayerRole): Promise<PlayerRecord | null>;

  createEmailVerification(record: EmailVerificationRecord): Promise<void>;
  consumeEmailVerification(token: string, nowMs: number): Promise<EmailVerificationRecord | null>;
  createPasswordReset(record: PasswordResetRecord): Promise<void>;
  consumePasswordReset(token: string, nowMs: number): Promise<PasswordResetRecord | null>;
  updatePlayerPassword(playerId: string, passwordHash: string, expectedHash?: string): Promise<boolean>;

  createFriendRequest(fromPlayerId: string, toPlayerId: string): Promise<FriendRequestEntity>;
  findFriendRequestById(id: string): Promise<FriendRequestEntity | null>;
  listFriendRequestsForPlayer(playerId: string): Promise<FriendRequestEntity[]>;
  updateFriendRequestStatus(
    id: string,
    status: "accepted" | "declined",
  ): Promise<FriendRequestEntity | null>;

  addMutualFriendship(playerA: string, playerB: string): Promise<void>;
  removeMutualFriendship(playerA: string, playerB: string): Promise<void>;
  listFriendsForPlayer(playerId: string): Promise<FriendshipEntity[]>;
  areFriends(playerA: string, playerB: string): Promise<boolean>;

  getDesiredTitleAvailability(slug: string): Promise<TitleAvailability | null>;
  setDesiredTitleAvailability(
    slug: string,
    availability: TitleAvailability,
    actorPlayerId: string | null,
    reason?: string,
  ): Promise<void>;

  recordAuditLog(entry: Omit<AuditLogEntry, "id" | "createdAt">): Promise<void>;
  listAuditLogs(limit?: number): Promise<AdminAuditLogRecord[]>;

  recordAdminGrant(record: AdminGrantAuditRecord): Promise<AdminGrantAuditRecord>;
  listAdminGrants(filter?: AdminGrantFilter): Promise<AdminGrantAuditRecord[]>;
}

export interface EphemeralStore {
  createPlatformSession(record: PlatformSessionRecord): Promise<void>;
  getPlatformSession(sessionId: string, nowMs: number): Promise<PlatformSessionRecord | null>;
  deletePlatformSession(sessionId: string): Promise<void>;
  revokeAllPlatformSessionsForPlayer(playerId: string): Promise<void>;

  createLaunchTicket(record: LaunchTicketRecord): Promise<void>;
  consumeLaunchTicket(ticket: string, nowMs: number): Promise<LaunchTicketRecord | null>;

  setActiveTitleSession(record: TitleSessionRecord): Promise<void>;
  getTitleSession(sessionId: string, nowMs: number): Promise<TitleSessionRecord | null>;
  hasActiveTitleSession(playerId: string, titleSlug: string, nowMs: number): Promise<boolean>;
  revokeActiveTitleSession(playerId: string, titleSlug: string): Promise<boolean>;
  revokeAllTitleSessionsForPlayer(playerId: string): Promise<void>;

  getTitleHealth(slug: string): Promise<TitleHealthState | null>;
  setTitleHealth(slug: string, state: TitleHealthState): Promise<void>;

  getLastSaveResetAt(playerId: string, titleSlug: string): Promise<number | null>;
  setLastSaveResetAt(playerId: string, titleSlug: string, timestampMs: number): Promise<void>;

  incrementRateLimit(key: string, windowMs: number, nowMs: number): Promise<RateLimitResult>;
  close?(): Promise<void>;
}

export interface PasswordResetEmail {
  to: string;
  username: string;
  token: string;
  resetUrl: string;
}

export interface EmailDelivery {
  sendPasswordResetEmail(params: PasswordResetEmail): Promise<void>;
  sendVerificationEmail(params: {
    to: string;
    username: string;
    token: string;
    verifyUrl: string;
  }): Promise<void>;
}

export interface TurnstileVerifier {
  verify(token: string, remoteIp?: string): Promise<boolean>;
}
