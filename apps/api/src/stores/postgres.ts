import { and, eq, or } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import type { PlayerRole, TitleAvailability } from "@flash-arcade/shared";
import * as schema from "../db/schema.js";
import type {
  AuditLogEntry,
  CoreDataStore,
  EmailVerificationRecord,
  FriendRequestEntity,
  FriendshipEntity,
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
    this.db = drizzle(this.pool, { schema });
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
    const row = await this.db.query.emailVerifications.findFirst({
      where: eq(schema.emailVerifications.token, token),
    });
    if (!row || row.consumedAt !== null || row.expiresAt.getTime() < nowMs) {
      return null;
    }
    await this.db
      .update(schema.emailVerifications)
      .set({ consumedAt: new Date(nowMs) })
      .where(eq(schema.emailVerifications.token, token));
    return {
      token: row.token,
      playerId: row.playerId,
      expiresAt: row.expiresAt.getTime(),
      consumedAt: nowMs,
    };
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

  async listAuditLogs(): Promise<AuditLogEntry[]> {
    const rows = await this.db.query.auditLogs.findMany();
    return rows.map((row) => ({
      id: row.id,
      actorPlayerId: row.actorPlayerId,
      action: row.action,
      targetType: row.targetType,
      targetId: row.targetId,
      metadata: row.metadataJson ? (JSON.parse(row.metadataJson) as Record<string, unknown>) : undefined,
      createdAt: row.createdAt.toISOString(),
    }));
  }
}
