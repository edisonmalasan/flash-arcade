import { and, desc, eq, gt, ilike, isNull, or } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import type {
  AdminGrantAuditRecord,
  AdminGrantOutcome,
  PlayerRole,
  TitleAvailability,
} from "@flash-arcade/shared";
import { runPostgresMigrations } from "../db/migrate.js";
import * as schema from "../db/schema.js";
import type {
  AdminGrantFilter,
  AuditLogEntry,
  CoreDataStore,
  EmailVerificationRecord,
  FriendRequestEntity,
  FriendshipEntity,
  PasswordResetRecord,
  PlayerRecord,
} from "./interfaces.js";

function mapPlayer(row: typeof schema.players.$inferSelect): PlayerRecord {
  return {
    id: row.id,
    username: row.username,
    email: row.email,
    emailVerified: row.emailVerified,
    passwordHash: row.passwordHash,
    role: row.role as PlayerRole,
    banned: row.banned,
    banReason: row.banReason ?? null,
    saveRetainedUntil: row.saveRetainedUntil ? row.saveRetainedUntil.toISOString() : null,
    createdAt: row.createdAt.toISOString(),
  };
}

export class PostgresCoreDataStore implements CoreDataStore {
  private readonly pool: Pool;
  private readonly db;

  constructor(databaseUrl: string) {
    this.pool = new Pool({ connectionString: databaseUrl });
    this.pool.on("error", (err) => {
      console.error("[postgres-pool] Idle client error:", err.message);
    });
    this.db = drizzle(this.pool, { schema });
  }

  async ensureSchema(): Promise<void> {
    await runPostgresMigrations(this.pool);
  }

  async ping(): Promise<boolean> {
    const res = await this.pool.query("SELECT 1");
    return res.rowCount === 1;
  }

  async close(): Promise<void> {
    await this.pool.end();
  }

  async createPlayer(input: Omit<PlayerRecord, "id" | "createdAt">): Promise<PlayerRecord> {
    const [row] = await this.db
      .insert(schema.players)
      .values({
        username: input.username,
        usernameLower: input.username.toLowerCase(),
        email: input.email.toLowerCase(),
        emailVerified: input.emailVerified,
        passwordHash: input.passwordHash,
        role: input.role,
        banned: input.banned,
        banReason: input.banReason,
        saveRetainedUntil: input.saveRetainedUntil ? new Date(input.saveRetainedUntil) : null,
      })
      .returning();
    if (!row) throw new Error("PLAYER_CREATE_FAILED");
    return mapPlayer(row);
  }

  async findPlayerById(id: string): Promise<PlayerRecord | null> {
    const row = await this.db.query.players.findFirst({
      where: eq(schema.players.id, id),
    });
    return row ? mapPlayer(row) : null;
  }

  async findPlayerByUsername(username: string): Promise<PlayerRecord | null> {
    const row = await this.db.query.players.findFirst({
      where: eq(schema.players.usernameLower, username.trim().toLowerCase()),
    });
    return row ? mapPlayer(row) : null;
  }

  async findPlayerByEmail(email: string): Promise<PlayerRecord | null> {
    const row = await this.db.query.players.findFirst({
      where: eq(schema.players.email, email.trim().toLowerCase()),
    });
    return row ? mapPlayer(row) : null;
  }

  async searchPlayers(query: string, limit = 20): Promise<PlayerRecord[]> {
    const safeLimit = Math.max(1, Math.min(limit, 50));
    const q = query.trim();
    if (!q) {
      const rows = await this.db.query.players.findMany({
        limit: safeLimit,
        orderBy: (table, { asc }) => [asc(table.usernameLower)],
      });
      return rows.map(mapPlayer);
    }
    const pattern = `%${q.replace(/[%_]/g, "\\$&")}%`;
    const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(q);
    const rows = await this.db.query.players.findMany({
      where: isUuid
        ? or(
            eq(schema.players.id, q),
            ilike(schema.players.username, pattern),
            ilike(schema.players.email, pattern),
          )
        : or(
            ilike(schema.players.username, pattern),
            ilike(schema.players.email, pattern),
          ),
      limit: safeLimit,
      orderBy: (table, { asc }) => [asc(table.usernameLower)],
    });
    return rows.map(mapPlayer);
  }

  async markPlayerEmailVerified(playerId: string): Promise<PlayerRecord | null> {
    const [row] = await this.db
      .update(schema.players)
      .set({ emailVerified: true })
      .where(eq(schema.players.id, playerId))
      .returning();
    return row ? mapPlayer(row) : null;
  }

  async setPlayerBan(
    playerId: string,
    banned: boolean,
    reason: string | null,
    saveRetainedUntil: string | null,
  ): Promise<PlayerRecord | null> {
    const [row] = await this.db
      .update(schema.players)
      .set({
        banned,
        banReason: banned ? reason : null,
        saveRetainedUntil: banned && saveRetainedUntil ? new Date(saveRetainedUntil) : null,
      })
      .where(eq(schema.players.id, playerId))
      .returning();
    return row ? mapPlayer(row) : null;
  }

  async setPlayerRole(playerId: string, role: PlayerRole): Promise<PlayerRecord | null> {
    const [row] = await this.db
      .update(schema.players)
      .set({ role })
      .where(eq(schema.players.id, playerId))
      .returning();
    return row ? mapPlayer(row) : null;
  }

  async createPasswordReset(record: PasswordResetRecord): Promise<void> {
    const values = {
      playerId: record.playerId,
      token: record.token,
      expiresAt: new Date(record.expiresAt),
      consumedAt: null,
    };
    await this.db.insert(schema.passwordResets).values(values).onConflictDoUpdate({
      target: schema.passwordResets.playerId,
      set: { ...values, createdAt: new Date() },
    });
  }

  async consumePasswordReset(token: string, nowMs: number): Promise<PasswordResetRecord | null> {
    const resets = schema.passwordResets;
    const now = new Date(nowMs);
    const [row] = await this.db.update(resets)
      .set({ consumedAt: now })
      .where(and(eq(resets.token, token), isNull(resets.consumedAt), gt(resets.expiresAt, now)))
      .returning();
    return row ? { token, playerId: row.playerId, expiresAt: row.expiresAt.getTime(), consumedAt: nowMs } : null;
  }

  async updatePlayerPassword(playerId: string, passwordHash: string, expectedHash?: string): Promise<boolean> {
    return this.db.transaction(async (tx) => {
      const [updated] = await tx.update(schema.players).set({ passwordHash })
        .where(and(
          eq(schema.players.id, playerId),
          expectedHash === undefined ? undefined : eq(schema.players.passwordHash, expectedHash),
        ))
        .returning({ id: schema.players.id });
      if (!updated) return false;
      await tx.delete(schema.passwordResets).where(eq(schema.passwordResets.playerId, playerId));
      return true;
    });
  }

  async createEmailVerification(record: EmailVerificationRecord): Promise<void> {
    await this.db.insert(schema.emailVerifications).values({
      token: record.token,
      playerId: record.playerId,
      expiresAt: new Date(record.expiresAt),
      consumedAt: null,
    });
  }

  async consumeEmailVerification(
    token: string,
    nowMs: number,
  ): Promise<EmailVerificationRecord | null> {
    const links = schema.emailVerifications;
    const now = new Date(nowMs);
    const [row] = await this.db.update(links)
      .set({ consumedAt: now })
      .where(and(eq(links.token, token), isNull(links.consumedAt), gt(links.expiresAt, now)))
      .returning();
    return row ? { token, playerId: row.playerId, expiresAt: row.expiresAt.getTime(), consumedAt: nowMs } : null;
  }

  async createFriendRequest(
    fromPlayerId: string,
    toPlayerId: string,
  ): Promise<FriendRequestEntity> {
    const [row] = await this.db
      .insert(schema.friendRequests)
      .values({ fromPlayerId, toPlayerId, status: "pending" })
      .returning();
    if (!row) throw new Error("FRIEND_REQUEST_FAILED");
    return {
      id: row.id,
      fromPlayerId: row.fromPlayerId,
      toPlayerId: row.toPlayerId,
      status: row.status as "pending" | "accepted" | "declined",
      createdAt: row.createdAt.toISOString(),
    };
  }

  async findFriendRequestById(id: string): Promise<FriendRequestEntity | null> {
    const row = await this.db.query.friendRequests.findFirst({
      where: eq(schema.friendRequests.id, id),
    });
    if (!row) return null;
    return {
      id: row.id,
      fromPlayerId: row.fromPlayerId,
      toPlayerId: row.toPlayerId,
      status: row.status as "pending" | "accepted" | "declined",
      createdAt: row.createdAt.toISOString(),
    };
  }

  async listFriendRequestsForPlayer(playerId: string): Promise<FriendRequestEntity[]> {
    const rows = await this.db.query.friendRequests.findMany({
      where: or(
        eq(schema.friendRequests.fromPlayerId, playerId),
        eq(schema.friendRequests.toPlayerId, playerId),
      ),
    });
    return rows.map((row) => ({
      id: row.id,
      fromPlayerId: row.fromPlayerId,
      toPlayerId: row.toPlayerId,
      status: row.status as "pending" | "accepted" | "declined",
      createdAt: row.createdAt.toISOString(),
    }));
  }

  async updateFriendRequestStatus(
    id: string,
    status: "accepted" | "declined",
  ): Promise<FriendRequestEntity | null> {
    const [row] = await this.db
      .update(schema.friendRequests)
      .set({ status })
      .where(eq(schema.friendRequests.id, id))
      .returning();
    if (!row) return null;
    return {
      id: row.id,
      fromPlayerId: row.fromPlayerId,
      toPlayerId: row.toPlayerId,
      status: row.status as "pending" | "accepted" | "declined",
      createdAt: row.createdAt.toISOString(),
    };
  }

  async addMutualFriendship(playerA: string, playerB: string): Promise<void> {
    await this.db
      .insert(schema.friendships)
      .values([
        { playerId: playerA, friendPlayerId: playerB },
        { playerId: playerB, friendPlayerId: playerA },
      ])
      .onConflictDoNothing();
  }

  async removeMutualFriendship(playerA: string, playerB: string): Promise<void> {
    await this.db
      .delete(schema.friendships)
      .where(
        or(
          and(
            eq(schema.friendships.playerId, playerA),
            eq(schema.friendships.friendPlayerId, playerB),
          ),
          and(
            eq(schema.friendships.playerId, playerB),
            eq(schema.friendships.friendPlayerId, playerA),
          ),
        ),
      );
  }

  async listFriendsForPlayer(playerId: string): Promise<FriendshipEntity[]> {
    const rows = await this.db.query.friendships.findMany({
      where: eq(schema.friendships.playerId, playerId),
    });
    return rows.map((row) => ({
      playerId: row.playerId,
      friendPlayerId: row.friendPlayerId,
      createdAt: row.createdAt.toISOString(),
    }));
  }

  async areFriends(playerA: string, playerB: string): Promise<boolean> {
    const row = await this.db.query.friendships.findFirst({
      where: and(
        eq(schema.friendships.playerId, playerA),
        eq(schema.friendships.friendPlayerId, playerB),
      ),
    });
    return Boolean(row);
  }

  async getDesiredTitleAvailability(slug: string): Promise<TitleAvailability | null> {
    const row = await this.db.query.titleOverrides.findFirst({
      where: eq(schema.titleOverrides.slug, slug),
    });
    return row ? (row.desiredAvailability as TitleAvailability) : null;
  }

  async setDesiredTitleAvailability(
    slug: string,
    availability: TitleAvailability,
    actorPlayerId: string | null,
    reason?: string,
  ): Promise<void> {
    await this.db
      .insert(schema.titleOverrides)
      .values({
        slug,
        desiredAvailability: availability,
        reason: reason ?? null,
        updatedByPlayerId: actorPlayerId,
      })
      .onConflictDoUpdate({
        target: schema.titleOverrides.slug,
        set: {
          desiredAvailability: availability,
          reason: reason ?? null,
          updatedByPlayerId: actorPlayerId,
          updatedAt: new Date(),
        },
      });
    await this.recordAuditLog({
      actorPlayerId,
      action: "title.availability.updated",
      targetType: "title",
      targetId: slug,
      metadata: { availability, reason: reason ?? null },
    });
  }

  async recordAuditLog(entry: Omit<AuditLogEntry, "id" | "createdAt">): Promise<void> {
    await this.db.insert(schema.auditLogs).values({
      actorPlayerId: entry.actorPlayerId,
      action: entry.action,
      targetType: entry.targetType,
      targetId: entry.targetId,
      metadataJson: entry.metadata ? JSON.stringify(entry.metadata) : null,
    });
  }

  async listAuditLogs(limit = 50) {
    const rows = await this.db
      .select({ row: schema.auditLogs, actorUsername: schema.players.username })
      .from(schema.auditLogs)
      .leftJoin(schema.players, eq(schema.auditLogs.actorPlayerId, schema.players.id))
      .orderBy(desc(schema.auditLogs.createdAt))
      .limit(limit);
    return rows.map(({ row, actorUsername }) => ({
      id: row.id,
      actorUsername,
      actorPlayerId: row.actorPlayerId,
      action: row.action,
      targetType: row.targetType,
      targetId: row.targetId,
      metadata: row.metadataJson ? (JSON.parse(row.metadataJson) as Record<string, unknown>) : {},
      createdAt: row.createdAt.toISOString(),
    }));
  }

  async recordAdminGrant(record: AdminGrantAuditRecord): Promise<AdminGrantAuditRecord> {
    const [row] = await this.db
      .insert(schema.adminGrants)
      .values({
        id: record.id,
        adminPlayerId: record.adminPlayerId,
        adminUsername: record.adminUsername,
        targetPlayerId: record.targetPlayerId,
        targetUsername: record.targetUsername,
        titleSlug: record.titleSlug,
        resourceKey: record.resourceKey,
        amount: record.amount,
        itemId: record.itemId,
        characterId: record.characterId,
        reason: record.reason,
        outcome: record.outcome,
        outcomeCode: record.outcomeCode,
        outcomeMessage: record.outcomeMessage,
        beforeBalance: record.beforeBalance,
        afterBalance: record.afterBalance,
        activeSessionRevoked: record.activeSessionRevoked,
        createdAt: new Date(record.createdAt),
      })
      .returning();
    if (!row) throw new Error("ADMIN_GRANT_INSERT_FAILED");
    return {
      id: row.id,
      adminPlayerId: row.adminPlayerId,
      adminUsername: row.adminUsername,
      targetPlayerId: row.targetPlayerId,
      targetUsername: row.targetUsername,
      titleSlug: row.titleSlug,
      resourceKey: row.resourceKey,
      amount: row.amount,
      itemId: row.itemId ?? null,
      characterId: row.characterId ?? null,
      reason: row.reason,
      outcome: row.outcome as AdminGrantOutcome,
      outcomeCode: row.outcomeCode ?? null,
      outcomeMessage: row.outcomeMessage ?? null,
      beforeBalance: row.beforeBalance ?? null,
      afterBalance: row.afterBalance ?? null,
      activeSessionRevoked: row.activeSessionRevoked,
      createdAt: row.createdAt.toISOString(),
    };
  }

  async listAdminGrants(filter: AdminGrantFilter = {}): Promise<AdminGrantAuditRecord[]> {
    const limit = Math.max(1, Math.min(filter.limit ?? 50, 200));
    const conditions = [];
    if (filter.targetPlayerId) {
      conditions.push(eq(schema.adminGrants.targetPlayerId, filter.targetPlayerId));
    }
    if (filter.titleSlug) {
      conditions.push(eq(schema.adminGrants.titleSlug, filter.titleSlug));
    }
    const rows = await this.db.query.adminGrants.findMany({
      where: conditions.length > 0 ? and(...conditions) : undefined,
      orderBy: [desc(schema.adminGrants.createdAt)],
      limit,
    });
    return rows.map((row) => ({
      id: row.id,
      adminPlayerId: row.adminPlayerId,
      adminUsername: row.adminUsername,
      targetPlayerId: row.targetPlayerId,
      targetUsername: row.targetUsername,
      titleSlug: row.titleSlug,
      resourceKey: row.resourceKey,
      amount: row.amount,
      itemId: row.itemId ?? null,
      characterId: row.characterId ?? null,
      reason: row.reason,
      outcome: row.outcome as AdminGrantOutcome,
      outcomeCode: row.outcomeCode ?? null,
      outcomeMessage: row.outcomeMessage ?? null,
      beforeBalance: row.beforeBalance ?? null,
      afterBalance: row.afterBalance ?? null,
      activeSessionRevoked: row.activeSessionRevoked,
      createdAt: row.createdAt.toISOString(),
    }));
  }
}
