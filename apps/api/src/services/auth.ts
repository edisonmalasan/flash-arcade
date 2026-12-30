import { randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import {
  isTrustedEmailDomain,
  type PlayerPublic,
  type PlayerRole,
} from "@flash-arcade/shared";
import type { AppConfig } from "../env.js";
import type {
  CoreDataStore,
  EmailDelivery,
  EphemeralStore,
  PlayerRecord,
  TurnstileVerifier,
} from "../stores/interfaces.js";

const PLATFORM_SESSION_TTL_MS = 1000 * 60 * 60 * 24 * 14; // 14 days
const VERIFICATION_TTL_MS = 1000 * 60 * 60 * 24; // 24 hours
const BAN_SAVE_RETENTION_MS = 1000 * 60 * 60 * 24 * 30; // 30 days (ADR 0013)

export class DomainError extends Error {
  constructor(
    public readonly statusCode: number,
    public readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

export function hashPassword(password: string): string {
  const salt = randomBytes(16).toString("hex");
  const derived = scryptSync(password, salt, 64).toString("hex");
  return `scrypt$${salt}$${derived}`;
}

export function verifyPassword(password: string, storedHash: string): boolean {
  const parts = storedHash.split("$");
  if (parts.length !== 3 || parts[0] !== "scrypt") return false;
  const [, salt, expectedHex] = parts;
  if (!salt || !expectedHex) return false;
  const actualBuf = scryptSync(password, salt, 64);
  const expectedBuf = Buffer.from(expectedHex, "hex");
  return actualBuf.length === expectedBuf.length && timingSafeEqual(actualBuf, expectedBuf);
}

export function toPublicPlayer(record: PlayerRecord): PlayerPublic {
  return {
    id: record.id,
    username: record.username,
    email: record.email,
    emailVerified: record.emailVerified,
    role: record.role,
    banned: record.banned,
    createdAt: record.createdAt,
  };
}

export class AuthService {
  constructor(
    private readonly config: AppConfig,
    private readonly dataStore: CoreDataStore,
    private readonly ephemeralStore: EphemeralStore,
    private readonly emailDelivery: EmailDelivery,
    private readonly turnstile: TurnstileVerifier,
    private readonly now: () => number = () => Date.now(),
  ) {}

  async signup(input: {
    username: string;
    email: string;
    password: string;
    turnstileToken: string;
    remoteIp?: string;
  }): Promise<{
    player: PlayerPublic;
    verificationSent: true;
    devVerificationToken?: string;
  }> {
    const human = await this.turnstile.verify(input.turnstileToken, input.remoteIp);
    if (!human) {
      throw new DomainError(400, "TURNSTILE_FAILED", "Bot verification failed.");
    }

    const normalizedEmail = input.email.trim().toLowerCase();
    if (!isTrustedEmailDomain(normalizedEmail, this.config.trustedEmailDomains)) {
      throw new DomainError(
        400,
        "EMAIL_DOMAIN_NOT_ALLOWED",
        "Please register using a supported trusted email provider.",
      );
    }

    if (await this.dataStore.findPlayerByUsername(input.username)) {
      throw new DomainError(409, "USERNAME_TAKEN", "Username is already registered.");
    }
    if (await this.dataStore.findPlayerByEmail(normalizedEmail)) {
      throw new DomainError(409, "EMAIL_TAKEN", "Email is already registered.");
    }

    const created = await this.dataStore.createPlayer({
      username: input.username.trim(),
      email: normalizedEmail,
      emailVerified: false,
      passwordHash: hashPassword(input.password),
      role: "Player",
      banned: false,
      banReason: null,
      saveRetainedUntil: null,
    });

    const token = randomBytes(24).toString("hex");
    await this.dataStore.createEmailVerification({
      token,
      playerId: created.id,
      expiresAt: this.now() + VERIFICATION_TTL_MS,
      consumedAt: null,
    });

    const verifyUrl = `${this.config.publicUrl.replace(/\/$/, "")}/verify?token=${encodeURIComponent(token)}`;
    await this.emailDelivery.sendVerificationEmail({
      to: created.email,
      username: created.username,
      token,
      verifyUrl,
    });

    return {
      player: toPublicPlayer(created),
      verificationSent: true,
      ...(this.config.devExposeVerifyToken ? { devVerificationToken: token } : {}),
    };
  }

  async ensureSeedAdmin(): Promise<PlayerRecord | null> {
    if (!this.config.seedAdmin) return null;
    const { username, email, password } = this.config.seedAdmin;
    const existing =
      (await this.dataStore.findPlayerByUsername(username)) ??
      (await this.dataStore.findPlayerByEmail(email));
    if (existing) {
      let current = existing;
      if (!current.emailVerified) {
        current = (await this.dataStore.markPlayerEmailVerified(current.id)) ?? current;
      }
      if (current.role !== "Admin") {
        current = (await this.dataStore.setPlayerRole(current.id, "Admin")) ?? current;
      }
      return current;
    }
    return this.dataStore.createPlayer({
      username,
      email,
      emailVerified: true,
      passwordHash: hashPassword(password),
      role: "Admin",
      banned: false,
      banReason: null,
      saveRetainedUntil: null,
    });
  }

  async ensureSeedPlayer(): Promise<PlayerRecord | null> {
    if (!this.config.seedPlayer) return null;
    const { username, email, password } = this.config.seedPlayer;
    const existing =
      (await this.dataStore.findPlayerByUsername(username)) ??
      (await this.dataStore.findPlayerByEmail(email));
    if (existing) {
      if (!existing.emailVerified) {
        return (await this.dataStore.markPlayerEmailVerified(existing.id)) ?? existing;
      }
      return existing;
    }
    return this.dataStore.createPlayer({
      username,
      email,
      emailVerified: true,
      passwordHash: hashPassword(password),
      role: "Player",
      banned: false,
      banReason: null,
      saveRetainedUntil: null,
    });
  }

  async verifyEmail(token: string): Promise<PlayerPublic> {
    const consumed = await this.dataStore.consumeEmailVerification(token, this.now());
    if (!consumed) {
      throw new DomainError(400, "INVALID_VERIFICATION_TOKEN", "Verification token is invalid or expired.");
    }
    const updated = await this.dataStore.markPlayerEmailVerified(consumed.playerId);
    if (!updated) {
      throw new DomainError(404, "PLAYER_NOT_FOUND", "Player not found.");
    }
    return toPublicPlayer(updated);
  }

  async login(input: {
    identifier: string;
    password: string;
  }): Promise<{ player: PlayerPublic; sessionId: string }> {
    const trimmed = input.identifier.trim();
    const record = trimmed.includes("@")
      ? await this.dataStore.findPlayerByEmail(trimmed)
      : await this.dataStore.findPlayerByUsername(trimmed);

    if (!record || !verifyPassword(input.password, record.passwordHash)) {
      throw new DomainError(401, "INVALID_CREDENTIALS", "Invalid username/email or password.");
    }
    if (!record.emailVerified) {
      throw new DomainError(403, "EMAIL_NOT_VERIFIED", "Please verify your email address before signing in.");
    }
    if (record.banned) {
      throw new DomainError(403, "PLAYER_BANNED", "This Player account is suspended.");
    }

    const sessionId = randomBytes(32).toString("hex");
    const nowMs = this.now();
    await this.ephemeralStore.createPlatformSession({
      sessionId,
      playerId: record.id,
      createdAt: nowMs,
      expiresAt: nowMs + PLATFORM_SESSION_TTL_MS,
    });

    return { player: toPublicPlayer(record), sessionId };
  }

  async logout(sessionId: string | undefined): Promise<void> {
    if (!sessionId) return;
    await this.ephemeralStore.deletePlatformSession(sessionId);
  }

  async resolveSessionPlayer(sessionId: string | undefined): Promise<PlayerRecord | null> {
    if (!sessionId) return null;
    const sess = await this.ephemeralStore.getPlatformSession(sessionId, this.now());
    if (!sess) return null;
    const player = await this.dataStore.findPlayerById(sess.playerId);
    if (!player || player.banned || !player.emailVerified) return null;
    return player;
  }

  async banPlayer(actor: PlayerRecord, targetPlayerId: string, reason: string): Promise<PlayerPublic> {
    if (actor.role !== "Admin" && actor.role !== "Moderator") {
      throw new DomainError(403, "FORBIDDEN", "Staff role required.");
    }
    const retainUntil = new Date(this.now() + BAN_SAVE_RETENTION_MS).toISOString();
    const updated = await this.dataStore.setPlayerBan(targetPlayerId, true, reason, retainUntil);
    if (!updated) {
      throw new DomainError(404, "PLAYER_NOT_FOUND", "Player not found.");
    }
    await this.ephemeralStore.revokeAllPlatformSessionsForPlayer(targetPlayerId);
    await this.ephemeralStore.revokeAllTitleSessionsForPlayer(targetPlayerId);
    await this.dataStore.recordAuditLog({
      actorPlayerId: actor.id,
      action: "player.banned",
      targetType: "player",
      targetId: targetPlayerId,
      metadata: { reason, saveRetainedUntil: retainUntil },
    });
    return toPublicPlayer(updated);
  }

  async unbanPlayer(actor: PlayerRecord, targetPlayerId: string): Promise<PlayerPublic> {
    if (actor.role !== "Admin") {
      throw new DomainError(403, "FORBIDDEN", "Admin role required.");
    }
    const updated = await this.dataStore.setPlayerBan(targetPlayerId, false, null, null);
    if (!updated) {
      throw new DomainError(404, "PLAYER_NOT_FOUND", "Player not found.");
    }
    await this.dataStore.recordAuditLog({
      actorPlayerId: actor.id,
      action: "player.unbanned",
      targetType: "player",
      targetId: targetPlayerId,
    });
    return toPublicPlayer(updated);
  }

  async promoteRole(playerId: string, role: PlayerRole): Promise<PlayerRecord | null> {
    return this.dataStore.setPlayerRole(playerId, role);
  }
}
