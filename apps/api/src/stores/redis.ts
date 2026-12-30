import { Redis } from "ioredis";
import type {
  EphemeralStore,
  LaunchTicketRecord,
  PlatformSessionRecord,
  RateLimitResult,
  TitleHealthState,
  TitleSessionRecord,
} from "./interfaces.js";

export class RedisEphemeralStore implements EphemeralStore {
  private readonly redis: Redis;

  constructor(redisUrl: string) {
    this.redis = new Redis(redisUrl, { maxRetriesPerRequest: 3 });
  }

  async close(): Promise<void> {
    await this.redis.quit();
  }

  async createPlatformSession(record: PlatformSessionRecord): Promise<void> {
    const ttlSec = Math.max(1, Math.ceil((record.expiresAt - Date.now()) / 1000));
    const tx = this.redis.multi();
    tx.set(`fa:psess:${record.sessionId}`, JSON.stringify(record), "EX", ttlSec);
    tx.sadd(`fa:player:psess:${record.playerId}`, record.sessionId);
    tx.expire(`fa:player:psess:${record.playerId}`, ttlSec);
    await tx.exec();
  }

  async getPlatformSession(
    sessionId: string,
    nowMs: number,
  ): Promise<PlatformSessionRecord | null> {
    const raw = await this.redis.get(`fa:psess:${sessionId}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as PlatformSessionRecord;
    return parsed.expiresAt > nowMs ? parsed : null;
  }

  async deletePlatformSession(sessionId: string): Promise<void> {
    const raw = await this.redis.get(`fa:psess:${sessionId}`);
    await this.redis.del(`fa:psess:${sessionId}`);
    if (raw) {
      const parsed = JSON.parse(raw) as PlatformSessionRecord;
      await this.redis.srem(`fa:player:psess:${parsed.playerId}`, sessionId);
    }
  }

  async revokeAllPlatformSessionsForPlayer(playerId: string): Promise<void> {
    const key = `fa:player:psess:${playerId}`;
    const ids = await this.redis.smembers(key);
    if (ids.length > 0) {
      await this.redis.del(...ids.map((id) => `fa:psess:${id}`));
    }
    await this.redis.del(key);
  }

  async createLaunchTicket(record: LaunchTicketRecord): Promise<void> {
    const ttlSec = Math.max(1, Math.ceil((record.expiresAt - Date.now()) / 1000));
    await this.redis.set(`fa:ticket:${record.ticket}`, JSON.stringify(record), "EX", ttlSec);
  }

  async consumeLaunchTicket(
    ticket: string,
    nowMs: number,
  ): Promise<LaunchTicketRecord | null> {
    const key = `fa:ticket:${ticket}`;
    const raw = await this.redis.getdel(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as LaunchTicketRecord;
    return parsed.expiresAt > nowMs ? parsed : null;
  }

  async setActiveTitleSession(record: TitleSessionRecord): Promise<void> {
    const activeKey = `fa:active-tsess:${record.playerId}:${record.titleSlug}`;
    const priorSessionId = await this.redis.get(activeKey);
    const ttlSec = Math.max(1, Math.ceil((record.expiresAt - Date.now()) / 1000));
    const tx = this.redis.multi();
    if (priorSessionId) {
      tx.del(`fa:tsess:${priorSessionId}`);
    }
    tx.set(activeKey, record.sessionId, "EX", ttlSec);
    tx.set(`fa:tsess:${record.sessionId}`, JSON.stringify(record), "EX", ttlSec);
    tx.sadd(`fa:player:tsess:${record.playerId}`, `${record.sessionId}|${record.titleSlug}`);
    tx.expire(`fa:player:tsess:${record.playerId}`, ttlSec);
    await tx.exec();
  }

  async getTitleSession(
    sessionId: string,
    nowMs: number,
  ): Promise<TitleSessionRecord | null> {
    const raw = await this.redis.get(`fa:tsess:${sessionId}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as TitleSessionRecord;
    if (parsed.expiresAt <= nowMs) return null;
    const activeId = await this.redis.get(
      `fa:active-tsess:${parsed.playerId}:${parsed.titleSlug}`,
    );
    return activeId === sessionId ? parsed : null;
  }

  async hasActiveTitleSession(
    playerId: string,
    titleSlug: string,
    nowMs: number,
  ): Promise<boolean> {
    const activeId = await this.redis.get(`fa:active-tsess:${playerId}:${titleSlug}`);
    if (!activeId) return false;
    const rec = await this.getTitleSession(activeId, nowMs);
    return rec !== null;
  }

  async revokeActiveTitleSession(playerId: string, titleSlug: string): Promise<boolean> {
    const activeKey = `fa:active-tsess:${playerId}:${titleSlug}`;
    const activeId = await this.redis.get(activeKey);
    if (!activeId) return false;
    const tx = this.redis.multi();
    tx.del(activeKey);
    tx.del(`fa:tsess:${activeId}`);
    tx.srem(`fa:player:tsess:${playerId}`, `${activeId}|${titleSlug}`);
    await tx.exec();
    return true;
  }

  async revokeAllTitleSessionsForPlayer(playerId: string): Promise<void> {
    const setKey = `fa:player:tsess:${playerId}`;
    const members = await this.redis.smembers(setKey);
    const keysToDelete: string[] = [setKey];
    for (const member of members) {
      const [sessionId, titleSlug] = member.split("|");
      if (sessionId) keysToDelete.push(`fa:tsess:${sessionId}`);
      if (titleSlug) keysToDelete.push(`fa:active-tsess:${playerId}:${titleSlug}`);
    }
    await this.redis.del(...keysToDelete);
  }

  async getTitleHealth(slug: string): Promise<TitleHealthState | null> {
    const raw = await this.redis.get(`fa:health:${slug}`);
    return raw ? (JSON.parse(raw) as TitleHealthState) : null;
  }

  async setTitleHealth(slug: string, state: TitleHealthState): Promise<void> {
    await this.redis.set(`fa:health:${slug}`, JSON.stringify(state), "EX", 300);
  }

  async getLastSaveResetAt(playerId: string, titleSlug: string): Promise<number | null> {
    const raw = await this.redis.get(`fa:save-reset:${playerId}:${titleSlug}`);
    return raw ? Number.parseInt(raw, 10) : null;
  }

  async setLastSaveResetAt(
    playerId: string,
    titleSlug: string,
    timestampMs: number,
  ): Promise<void> {
    await this.redis.set(
      `fa:save-reset:${playerId}:${titleSlug}`,
      String(timestampMs),
      "EX",
      86400,
    );
  }

  async incrementRateLimit(
    key: string,
    windowMs: number,
    nowMs: number,
  ): Promise<RateLimitResult> {
    const redisKey = `fa:rl:${key}`;
    const count = await this.redis.incr(redisKey);
    if (count === 1) {
      await this.redis.pexpire(redisKey, windowMs);
      return { count, resetAtMs: nowMs + windowMs };
    }
    const ttlMs = await this.redis.pttl(redisKey);
    return {
      count,
      resetAtMs: nowMs + (ttlMs > 0 ? ttlMs : windowMs),
    };
  }
}
