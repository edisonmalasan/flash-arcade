import { randomBytes } from "node:crypto";
import {
  buildAndroidAirDeepLink,
  buildLauncherDeepLink,
  type DeliveryChannel,
  type LaunchResponse,
  type PlayerRole,
  type SignedGatewayHeaders,
} from "@flash-arcade/shared";
import { signGatewayHeaders } from "@flash-arcade/shared/node";
import type { AppConfig } from "../env.js";
import type {
  CoreDataStore,
  EphemeralStore,
  PlayerRecord,
} from "../stores/interfaces.js";
import { DomainError } from "./auth.js";
import type { CatalogService } from "./catalog.js";
import type { FriendService } from "./friends.js";

const LAUNCH_TICKET_TTL_MS = 1000 * 60; // 60 seconds
const TITLE_SESSION_TTL_MS = 1000 * 60 * 60 * 12; // 12 hours
const SAVE_RESET_COOLDOWN_MS = 1000 * 60 * 60; // 1 hour

function isStaff(role: PlayerRole): boolean {
  return role === "Admin" || role === "Moderator";
}

export type SaveResetDispatcher = (params: {
  titleSlug: string;
  internalHost: string;
  internalPort: number;
  playerId: string;
  internalSecret: string;
}) => Promise<void>;

export class TicketGatewayService {
  constructor(
    private readonly config: AppConfig,
    private readonly dataStore: CoreDataStore,
    private readonly ephemeralStore: EphemeralStore,
    private readonly catalog: CatalogService,
    private readonly friends: FriendService,
    private readonly now: () => number = () => Date.now(),
    private readonly resetDispatcher?: SaveResetDispatcher,
  ) {}

  private buildTitleOrigin(slug: string): string {
    const parsedPublic = new URL(this.config.publicUrl);
    const scheme = parsedPublic.protocol === "http:" ? "http" : "https";
    const hasPortInSuffix = /:\d+$/.test(this.config.playSubdomainSuffix);
    const portSuffix = !hasPortInSuffix && parsedPublic.port ? `:${parsedPublic.port}` : "";
    return `${scheme}://${slug}.${this.config.playSubdomainSuffix}${portSuffix}`;
  }

  private assertTitleAccessible(
    summary: {
      desiredAvailability: "Online" | "Maintenance" | "Offline";
      effectiveAvailability: "Online" | "Maintenance" | "Offline";
      name: string;
    },
    role: PlayerRole,
  ): void {
    if (summary.effectiveAvailability === "Online") return;
    if (summary.desiredAvailability === "Maintenance" && isStaff(role)) return;
    if (summary.desiredAvailability === "Maintenance") {
      throw new DomainError(
        503,
        "TITLE_MAINTENANCE",
        `${summary.name} is currently under maintenance.`,
      );
    }
    throw new DomainError(503, "TITLE_OFFLINE", `${summary.name} is currently offline.`);
  }

  async issueLaunchTicket(
    player: PlayerRecord,
    titleSlug: string,
    channel: DeliveryChannel,
  ): Promise<LaunchResponse> {
    if (player.banned) {
      throw new DomainError(403, "PLAYER_BANNED", "Suspended Players cannot launch Titles.");
    }
    if (!player.emailVerified) {
      throw new DomainError(403, "EMAIL_NOT_VERIFIED", "Verified email required to launch Titles.");
    }

    const resolved = await this.catalog.getTitle(titleSlug);
    if (!resolved) {
      throw new DomainError(404, "TITLE_NOT_FOUND", `Unknown Title '${titleSlug}'.`);
    }

    this.assertTitleAccessible(resolved.summary, player.role);

    if (!resolved.summary.deliveryChannels.includes(channel)) {
      throw new DomainError(
        400,
        "CHANNEL_NOT_SUPPORTED",
        `${resolved.summary.name} is not available on the ${channel} Delivery Channel.`,
      );
    }

    const nowMs = this.now();
    const ticket = randomBytes(24).toString("hex");
    const expiresAtMs = nowMs + LAUNCH_TICKET_TTL_MS;
    await this.ephemeralStore.createLaunchTicket({
      ticket,
      playerId: player.id,
      titleSlug,
      channel,
      createdAt: nowMs,
      expiresAt: expiresAtMs,
    });

    const titleOrigin = this.buildTitleOrigin(titleSlug);
    const launchUrl =
      channel === "Desktop"
        ? buildLauncherDeepLink({
            titleSlug,
            ticket,
            origin: titleOrigin,
            runner: resolved.summary.desktopRunner,
          })
        : channel === "Android" && resolved.summary.androidRunner === "adobe-air-android"
          ? buildAndroidAirDeepLink({
              titleSlug,
              ticket,
              origin: titleOrigin,
            })
          : `${titleOrigin}/_fa/redeem?ticket=${encodeURIComponent(ticket)}`;

    return {
      titleSlug,
      channel,
      ticket,
      expiresAt: new Date(expiresAtMs).toISOString(),
      launchUrl,
      titleOrigin,
      desktopRunner: resolved.summary.desktopRunner,
      androidRunner: resolved.summary.androidRunner,
    };
  }

  async redeemLaunchTicket(params: {
    ticket: string;
    expectedTitleSlug?: string;
  }): Promise<{
    sessionId: string;
    titleSlug: string;
    playerId: string;
    entryPath: string;
    expiresAt: string;
  }> {
    const nowMs = this.now();
    const consumed = await this.ephemeralStore.consumeLaunchTicket(params.ticket, nowMs);
    if (!consumed) {
      throw new DomainError(401, "INVALID_LAUNCH_TICKET", "Launch Ticket is invalid, expired, or already used.");
    }
    if (params.expectedTitleSlug && consumed.titleSlug !== params.expectedTitleSlug) {
      throw new DomainError(403, "TITLE_MISMATCH", "Launch Ticket does not match target Title origin.");
    }

    const player = await this.dataStore.findPlayerById(consumed.playerId);
    if (!player || player.banned || !player.emailVerified) {
      throw new DomainError(403, "PLAYER_UNAVAILABLE", "Player is not authorized to redeem this Launch Ticket.");
    }

    const resolved = await this.catalog.getTitle(consumed.titleSlug);
    if (!resolved) {
      throw new DomainError(404, "TITLE_NOT_FOUND", "Target Title not found.");
    }
    this.assertTitleAccessible(resolved.summary, player.role);

    const sessionId = randomBytes(32).toString("hex");
    const expiresAtMs = nowMs + TITLE_SESSION_TTL_MS;
    await this.ephemeralStore.setActiveTitleSession({
      sessionId,
      playerId: player.id,
      titleSlug: consumed.titleSlug,
      createdAt: nowMs,
      expiresAt: expiresAtMs,
    });

    return {
      sessionId,
      titleSlug: consumed.titleSlug,
      playerId: player.id,
      entryPath: resolved.manifest?.service.entryPath ?? "/",
      expiresAt: new Date(expiresAtMs).toISOString(),
    };
  }

  async authorizeForwardAuth(params: {
    sessionId: string | undefined;
    titleSlug: string | undefined;
  }): Promise<SignedGatewayHeaders> {
    if (!params.sessionId || !params.titleSlug) {
      throw new DomainError(401, "NO_TITLE_SESSION", "Active Title Session cookie is required.");
    }

    const nowMs = this.now();
    const titleSession = await this.ephemeralStore.getTitleSession(params.sessionId, nowMs);
    if (!titleSession || titleSession.titleSlug !== params.titleSlug) {
      throw new DomainError(
        401,
        "SESSION_INVALIDATED",
        "Title Session is expired, revoked, or superseded by a newer session.",
      );
    }

    const player = await this.dataStore.findPlayerById(titleSession.playerId);
    if (!player || player.banned || !player.emailVerified) {
      throw new DomainError(403, "PLAYER_UNAUTHORIZED", "Player is suspended or unverified.");
    }

    const resolved = await this.catalog.getTitle(params.titleSlug);
    if (!resolved) {
      throw new DomainError(404, "TITLE_NOT_FOUND", "Unknown Title.");
    }
    this.assertTitleAccessible(resolved.summary, player.role);

    const friendIds = await this.friends.listFriendIds(player.id);

    return signGatewayHeaders(
      {
        playerId: player.id,
        playerName: player.username,
        playerRole: player.role,
        titleSlug: params.titleSlug,
        sessionId: titleSession.sessionId,
        friendIds,
        timestamp: Math.floor(nowMs / 1000),
      },
      this.config.gatewayHmacSecret,
    );
  }

  async revokeOwnTitleSession(
    player: PlayerRecord,
    titleSlug: string,
  ): Promise<{ ok: true; titleSlug: string; revoked: boolean }> {
    const resolved = await this.catalog.getTitle(titleSlug);
    if (!resolved) {
      throw new DomainError(404, "TITLE_NOT_FOUND", `Unknown Title '${titleSlug}'.`);
    }
    const revoked = await this.ephemeralStore.revokeActiveTitleSession(player.id, titleSlug);
    await this.dataStore.recordAuditLog({
      actorPlayerId: player.id,
      action: "title_session.exited_by_player",
      targetType: "title",
      targetId: titleSlug,
      metadata: { playerId: player.id, revoked },
    });
    return { ok: true, titleSlug, revoked };
  }

  async requestSaveReset(
    player: PlayerRecord,
    titleSlug: string,
    confirmed: boolean,
  ): Promise<{ titleSlug: string; resetApproved: true; nextAllowedResetAt: string }> {
    if (!confirmed) {
      throw new DomainError(400, "CONFIRMATION_REQUIRED", "Explicit confirmation is required to reset a Game Save.");
    }
    const resolved = await this.catalog.getTitle(titleSlug);
    if (!resolved) {
      throw new DomainError(404, "TITLE_NOT_FOUND", "Title not found.");
    }

    const nowMs = this.now();
    const lastReset = await this.ephemeralStore.getLastSaveResetAt(player.id, titleSlug);
    if (lastReset !== null && nowMs - lastReset < SAVE_RESET_COOLDOWN_MS) {
      throw new DomainError(
        429,
        "RESET_COOLDOWN",
        "Game Save reset cooldown is still active for this Title.",
      );
    }

    await this.ephemeralStore.setLastSaveResetAt(player.id, titleSlug, nowMs);
    if (this.resetDispatcher && resolved.manifest) {
      await this.resetDispatcher({
        titleSlug,
        internalHost: resolved.manifest.service.internalHost,
        internalPort: resolved.manifest.service.internalPort,
        playerId: player.id,
        internalSecret: this.config.gatewayHmacSecret,
      });
    }
    await this.dataStore.recordAuditLog({
      actorPlayerId: player.id,
      action: "game_save.reset_requested",
      targetType: "title",
      targetId: titleSlug,
      metadata: { playerId: player.id, dispatched: Boolean(this.resetDispatcher && resolved.manifest) },
    });

    return {
      titleSlug,
      resetApproved: true,
      nextAllowedResetAt: new Date(nowMs + SAVE_RESET_COOLDOWN_MS).toISOString(),
    };
  }
}
