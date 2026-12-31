import { randomUUID } from "node:crypto";
import type {
  AdminGrantAuditRecord,
  PlayerRole,
  TitleAvailability,
} from "@flash-arcade/shared";
import type {
  AdminGrantFilter,
  AuditLogEntry,
  CoreDataStore,
  EmailDelivery,
  EmailVerificationRecord,
  EphemeralStore,
  FriendRequestEntity,
  FriendshipEntity,
  LaunchTicketRecord,
  PasswordResetEmail,
  PasswordResetRecord,
  PlatformSessionRecord,
  PlayerRecord,
  RateLimitResult,
  TitleHealthState,
  TitleSessionRecord,
  TurnstileVerifier,
} from "./interfaces.js";

export class InMemoryCoreDataStore implements CoreDataStore {
  private readonly players = new Map<string, PlayerRecord>();
  private readonly verifications = new Map<string, EmailVerificationRecord>();
  private readonly passwordResets = new Map<string, PasswordResetRecord>();
  private readonly friendRequests = new Map<string, FriendRequestEntity>();
  private readonly friendships = new Map<string, Map<string, FriendshipEntity>>();
  private readonly titleAvailability = new Map<string, TitleAvailability>();
  private readonly auditLogs: AuditLogEntry[] = [];
  private readonly adminGrants: AdminGrantAuditRecord[] = [];

  async createPlayer(input: Omit<PlayerRecord, "id" | "createdAt">): Promise<PlayerRecord> {
    const existingEmail = await this.findPlayerByEmail(input.email);
    if (existingEmail) throw new Error("EMAIL_EXISTS");
    const existingUser = await this.findPlayerByUsername(input.username);
    if (existingUser) throw new Error("USERNAME_EXISTS");

    const record: PlayerRecord = {
      ...input,
      id: randomUUID(),
      createdAt: new Date().toISOString(),
    };
    this.players.set(record.id, record);
    return record;
  }

  async findPlayerById(id: string): Promise<PlayerRecord | null> {
    return this.players.get(id) ?? null;
  }

  async findPlayerByUsername(username: string): Promise<PlayerRecord | null> {
    const target = username.trim().toLowerCase();
    for (const player of this.players.values()) {
      if (player.username.toLowerCase() === target) return player;
    }
    return null;
  }

  async findPlayerByEmail(email: string): Promise<PlayerRecord | null> {
    const target = email.trim().toLowerCase();
    for (const player of this.players.values()) {
      if (player.email.toLowerCase() === target) return player;
    }
    return null;
  }

  async searchPlayers(query: string, limit = 20): Promise<PlayerRecord[]> {
    const q = query.trim().toLowerCase();
    const all = [...this.players.values()].sort((a, b) =>
      a.username.localeCompare(b.username),
    );
    const filtered = q
      ? all.filter(
          (p) =>
            p.username.toLowerCase().includes(q) ||
            p.email.toLowerCase().includes(q) ||
            p.id.toLowerCase() === q,
        )
      : all;
    return filtered.slice(0, Math.max(1, Math.min(limit, 50)));
  }

  async markPlayerEmailVerified(playerId: string): Promise<PlayerRecord | null> {
    const player = this.players.get(playerId);
    if (!player) return null;
    const updated: PlayerRecord = { ...player, emailVerified: true };
    this.players.set(playerId, updated);
    return updated;
  }

  async setPlayerBan(
    playerId: string,
    banned: boolean,
    reason: string | null,
    saveRetainedUntil: string | null,
  ): Promise<PlayerRecord | null> {
    const player = this.players.get(playerId);
    if (!player) return null;
    const updated: PlayerRecord = {
      ...player,
      banned,
      banReason: banned ? reason : null,
      saveRetainedUntil: banned ? saveRetainedUntil : null,
    };
    this.players.set(playerId, updated);
    return updated;
  }

  async setPlayerRole(playerId: string, role: PlayerRole): Promise<PlayerRecord | null> {
    const player = this.players.get(playerId);
    if (!player) return null;
    const updated: PlayerRecord = { ...player, role };
    this.players.set(playerId, updated);
    return updated;
  }

  async createEmailVerification(record: EmailVerificationRecord): Promise<void> {
    this.verifications.set(record.token, { ...record });
  }

  async consumeEmailVerification(
    token: string,
    nowMs: number,
  ): Promise<EmailVerificationRecord | null> {
    const existing = this.verifications.get(token);
    if (!existing || existing.consumedAt !== null || existing.expiresAt <= nowMs) {
      return null;
    }
    const consumed: EmailVerificationRecord = { ...existing, consumedAt: nowMs };
    this.verifications.set(token, consumed);
    return consumed;
  }

  async createPasswordReset(record: PasswordResetRecord): Promise<void> {
    this.passwordResets.set(record.playerId, { ...record });
  }

  async consumePasswordReset(token: string, nowMs: number): Promise<PasswordResetRecord | null> {
    for (const record of this.passwordResets.values()) {
      if (record.token !== token || record.consumedAt !== null || record.expiresAt <= nowMs) continue;
      record.consumedAt = nowMs;
      return { ...record };
    }
    return null;
  }

  async updatePlayerPassword(playerId: string, passwordHash: string, expectedHash?: string): Promise<boolean> {
    const player = this.players.get(playerId);
    if (!player || (expectedHash !== undefined && player.passwordHash !== expectedHash)) return false;
    this.players.set(playerId, { ...player, passwordHash });
    this.passwordResets.delete(playerId);
    return true;
  }

  async createFriendRequest(
    fromPlayerId: string,
    toPlayerId: string,
  ): Promise<FriendRequestEntity> {
    const entity: FriendRequestEntity = {
      id: randomUUID(),
      fromPlayerId,
      toPlayerId,
      status: "pending",
      createdAt: new Date().toISOString(),
    };
    this.friendRequests.set(entity.id, entity);
    return entity;
  }

  async findFriendRequestById(id: string): Promise<FriendRequestEntity | null> {
    return this.friendRequests.get(id) ?? null;
  }

  async listFriendRequestsForPlayer(playerId: string): Promise<FriendRequestEntity[]> {
    return [...this.friendRequests.values()].filter(
      (req) => req.fromPlayerId === playerId || req.toPlayerId === playerId,
    );
  }

  async updateFriendRequestStatus(
    id: string,
    status: "accepted" | "declined",
  ): Promise<FriendRequestEntity | null> {
    const existing = this.friendRequests.get(id);
    if (!existing) return null;
    const updated: FriendRequestEntity = { ...existing, status };
    this.friendRequests.set(id, updated);
    return updated;
  }

  async addMutualFriendship(playerA: string, playerB: string): Promise<void> {
    const now = new Date().toISOString();
    if (!this.friendships.has(playerA)) this.friendships.set(playerA, new Map());
    if (!this.friendships.has(playerB)) this.friendships.set(playerB, new Map());
    this.friendships.get(playerA)!.set(playerB, {
      playerId: playerA,
      friendPlayerId: playerB,
      createdAt: now,
    });
    this.friendships.get(playerB)!.set(playerA, {
      playerId: playerB,
      friendPlayerId: playerA,
      createdAt: now,
    });
  }

  async removeMutualFriendship(playerA: string, playerB: string): Promise<void> {
    this.friendships.get(playerA)?.delete(playerB);
    this.friendships.get(playerB)?.delete(playerA);
  }

  async listFriendsForPlayer(playerId: string): Promise<FriendshipEntity[]> {
    return [...(this.friendships.get(playerId)?.values() ?? [])];
  }

  async areFriends(playerA: string, playerB: string): Promise<boolean> {
    return Boolean(this.friendships.get(playerA)?.has(playerB));
  }

  async getDesiredTitleAvailability(slug: string): Promise<TitleAvailability | null> {
    return this.titleAvailability.get(slug) ?? null;
  }

  async setDesiredTitleAvailability(
    slug: string,
    availability: TitleAvailability,
    actorPlayerId: string | null,
    reason?: string,
  ): Promise<void> {
    this.titleAvailability.set(slug, availability);
    await this.recordAuditLog({
      actorPlayerId,
      action: "title.availability.updated",
      targetType: "title",
      targetId: slug,
      metadata: { availability, reason: reason ?? null },
    });
  }

  async recordAuditLog(entry: Omit<AuditLogEntry, "id" | "createdAt">): Promise<void> {
    this.auditLogs.push({
      ...entry,
      id: randomUUID(),
      createdAt: new Date().toISOString(),
    });
  }

  async listAuditLogs(limit = 50) {
    return this.auditLogs.slice(-limit).reverse().map((entry) => ({
      ...entry,
      actorUsername: entry.actorPlayerId ? this.players.get(entry.actorPlayerId)?.username ?? null : null,
      metadata: entry.metadata ?? {},
    }));
  }

  async recordAdminGrant(record: AdminGrantAuditRecord): Promise<AdminGrantAuditRecord> {
    const copy = { ...record };
    this.adminGrants.unshift(copy);
    return copy;
  }

  async listAdminGrants(filter: AdminGrantFilter = {}): Promise<AdminGrantAuditRecord[]> {
    const limit = Math.max(1, Math.min(filter.limit ?? 50, 200));
    return this.adminGrants
      .filter((entry) => {
        if (filter.targetPlayerId && entry.targetPlayerId !== filter.targetPlayerId) {
          return false;
        }
        if (filter.titleSlug && entry.titleSlug !== filter.titleSlug) {
          return false;
        }
        return true;
      })
      .slice(0, limit);
  }
}

export class InMemoryEphemeralStore implements EphemeralStore {
  private readonly platformSessions = new Map<string, PlatformSessionRecord>();
  private readonly launchTickets = new Map<string, LaunchTicketRecord>();
  private readonly titleSessions = new Map<string, TitleSessionRecord>();
  private readonly activeTitleSessionByKey = new Map<string, string>();
  private readonly titleHealth = new Map<string, TitleHealthState>();
  private readonly saveResets = new Map<string, number>();
  private readonly rateLimits = new Map<string, { count: number; resetAtMs: number }>();

  async createPlatformSession(record: PlatformSessionRecord): Promise<void> {
    this.platformSessions.set(record.sessionId, { ...record });
  }

  async getPlatformSession(
    sessionId: string,
    nowMs: number,
  ): Promise<PlatformSessionRecord | null> {
    const rec = this.platformSessions.get(sessionId);
    if (!rec || rec.expiresAt <= nowMs) {
      this.platformSessions.delete(sessionId);
      return null;
    }
    return rec;
  }

  async deletePlatformSession(sessionId: string): Promise<void> {
    this.platformSessions.delete(sessionId);
  }

  async revokeAllPlatformSessionsForPlayer(playerId: string): Promise<void> {
    for (const [id, rec] of this.platformSessions.entries()) {
      if (rec.playerId === playerId) this.platformSessions.delete(id);
    }
  }

  async createLaunchTicket(record: LaunchTicketRecord): Promise<void> {
    this.launchTickets.set(record.ticket, { ...record });
  }

  async consumeLaunchTicket(
    ticket: string,
    nowMs: number,
  ): Promise<LaunchTicketRecord | null> {
    const rec = this.launchTickets.get(ticket);
    this.launchTickets.delete(ticket);
    if (!rec || rec.expiresAt <= nowMs) return null;
    return rec;
  }

  async setActiveTitleSession(record: TitleSessionRecord): Promise<void> {
    const activeKey = `${record.playerId}:${record.titleSlug}`;
    const priorSessionId = this.activeTitleSessionByKey.get(activeKey);
    if (priorSessionId) {
      this.titleSessions.delete(priorSessionId);
    }
    this.activeTitleSessionByKey.set(activeKey, record.sessionId);
    this.titleSessions.set(record.sessionId, { ...record });
  }

  async getTitleSession(
    sessionId: string,
    nowMs: number,
  ): Promise<TitleSessionRecord | null> {
    const rec = this.titleSessions.get(sessionId);
    if (!rec || rec.expiresAt <= nowMs) {
      this.titleSessions.delete(sessionId);
      return null;
    }
    const activeKey = `${rec.playerId}:${rec.titleSlug}`;
    if (this.activeTitleSessionByKey.get(activeKey) !== sessionId) {
      this.titleSessions.delete(sessionId);
      return null;
    }
    return rec;
  }

  async hasActiveTitleSession(
    playerId: string,
    titleSlug: string,
    nowMs: number,
  ): Promise<boolean> {
    const activeKey = `${playerId}:${titleSlug}`;
    const sessionId = this.activeTitleSessionByKey.get(activeKey);
    if (!sessionId) return false;
    const rec = await this.getTitleSession(sessionId, nowMs);
    return rec !== null;
  }

  async revokeActiveTitleSession(playerId: string, titleSlug: string): Promise<boolean> {
    const activeKey = `${playerId}:${titleSlug}`;
    const sessionId = this.activeTitleSessionByKey.get(activeKey);
    if (!sessionId) return false;
    this.activeTitleSessionByKey.delete(activeKey);
    this.titleSessions.delete(sessionId);
    return true;
  }

  async revokeAllTitleSessionsForPlayer(playerId: string): Promise<void> {
    for (const [id, rec] of this.titleSessions.entries()) {
      if (rec.playerId === playerId) {
        this.titleSessions.delete(id);
        this.activeTitleSessionByKey.delete(`${rec.playerId}:${rec.titleSlug}`);
      }
    }
  }

  async getTitleHealth(slug: string): Promise<TitleHealthState | null> {
    return this.titleHealth.get(slug) ?? null;
  }

  async setTitleHealth(slug: string, state: TitleHealthState): Promise<void> {
    this.titleHealth.set(slug, { ...state });
  }

  async getLastSaveResetAt(playerId: string, titleSlug: string): Promise<number | null> {
    return this.saveResets.get(`${playerId}:${titleSlug}`) ?? null;
  }

  async setLastSaveResetAt(
    playerId: string,
    titleSlug: string,
    timestampMs: number,
  ): Promise<void> {
    this.saveResets.set(`${playerId}:${titleSlug}`, timestampMs);
  }

  async incrementRateLimit(
    key: string,
    windowMs: number,
    nowMs: number,
  ): Promise<RateLimitResult> {
    const existing = this.rateLimits.get(key);
    if (!existing || existing.resetAtMs <= nowMs) {
      const fresh = { count: 1, resetAtMs: nowMs + windowMs };
      this.rateLimits.set(key, fresh);
      return fresh;
    }
    const updated = { count: existing.count + 1, resetAtMs: existing.resetAtMs };
    this.rateLimits.set(key, updated);
    return updated;
  }
}

export class InMemoryEmailDelivery implements EmailDelivery {
  public readonly passwordResets: PasswordResetEmail[] = [];

  async sendPasswordResetEmail(params: PasswordResetEmail): Promise<void> {
    this.passwordResets.push(params);
  }

  public readonly sent: Array<{
    to: string;
    username: string;
    token: string;
    verifyUrl: string;
  }> = [];

  async sendVerificationEmail(params: {
    to: string;
    username: string;
    token: string;
    verifyUrl: string;
  }): Promise<void> {
    this.sent.push(params);
  }
}

export class ConfigurableTurnstileVerifier implements TurnstileVerifier {
  constructor(private readonly secretKey: string) {}

  async verify(token: string, remoteIp?: string): Promise<boolean> {
    if (this.secretKey === "dev-bypass") {
      return token !== "invalid-bot-token" && token.trim().length > 0;
    }
    const body = new URLSearchParams({
      secret: this.secretKey,
      response: token,
      ...(remoteIp ? { remoteip: remoteIp } : {}),
    });
    const res = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
      method: "POST",
      body,
    });
    if (!res.ok) return false;
    const json = (await res.json()) as { success?: boolean };
    return Boolean(json.success);
  }
}
