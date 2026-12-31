import { randomUUID } from "node:crypto";
import {
  InternalAdminGrantResponseSchema,
  type AdminGrantAuditRecord,
  type AdminGrantRequestInput,
  type InternalAdminGrantRequest,
  type InternalAdminGrantResponse,
  type PlayerPublic,
  type SignedAdminGrantHeaders,
  type TitleAdminGrantsConfig,
} from "@flash-arcade/shared";
import { signAdminGrantHeaders } from "@flash-arcade/shared/node";
import { resolveTitleUpstreamBaseUrl, type AppConfig } from "../env.js";
import type {
  AdminGrantFilter,
  CoreDataStore,
  EphemeralStore,
  PlayerRecord,
} from "../stores/interfaces.js";
import { DomainError, toPublicPlayer } from "./auth.js";
import type { CatalogService } from "./catalog.js";

export interface AdminGrantDispatchParams {
  url: string;
  headers: SignedAdminGrantHeaders;
  payload: InternalAdminGrantRequest;
}

export interface AdminGrantDispatchResult {
  status: number;
  body: unknown;
}

export type AdminGrantDispatcher = (
  params: AdminGrantDispatchParams,
) => Promise<AdminGrantDispatchResult>;

async function defaultHttpGrantDispatcher(
  params: AdminGrantDispatchParams,
): Promise<AdminGrantDispatchResult> {
  const res = await fetch(params.url, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...params.headers,
    },
    body: JSON.stringify(params.payload),
    signal: AbortSignal.timeout(10_000),
  });
  let body: unknown = null;
  try {
    body = await res.json();
  } catch {
    body = { ok: false, code: "INVALID_ADAPTER_RESPONSE", message: `Upstream HTTP ${res.status}` };
  }
  return { status: res.status, body };
}

export interface TitleGrantCapabilitiesResponse {
  titleSlug: string;
  titleName: string;
  integrated: boolean;
  adminGrants: TitleAdminGrantsConfig;
}

const UNSUPPORTED_DEFAULTS: TitleAdminGrantsConfig = {
  supported: false,
  endpoint: "/_fa/internal/admin-grant",
  activeSessionPolicy: "revoke_before_grant",
  requiresCharacterId: false,
  resources: [],
  excludedFields: [],
  safetyNotes: "This Title has not declared progress-safe Admin Grant capabilities.",
};

export class AdminGrantService {
  private readonly dispatcher: AdminGrantDispatcher;

  constructor(
    private readonly config: AppConfig,
    private readonly dataStore: CoreDataStore,
    private readonly ephemeralStore: EphemeralStore,
    private readonly catalog: CatalogService,
    private readonly now: () => number = () => Date.now(),
    dispatcher?: AdminGrantDispatcher,
  ) {
    this.dispatcher = dispatcher ?? defaultHttpGrantDispatcher;
  }

  private assertAdmin(actor: PlayerRecord): void {
    if (actor.role !== "Admin") {
      throw new DomainError(403, "FORBIDDEN", "Admin role required.");
    }
  }

  async searchPlayers(actor: PlayerRecord, query: string, limit = 20): Promise<PlayerPublic[]> {
    this.assertAdmin(actor);
    const players = await this.dataStore.searchPlayers(query, limit);
    return players.map(toPublicPlayer);
  }

  async getTitleCapabilities(
    actor: PlayerRecord,
    titleSlug: string,
  ): Promise<TitleGrantCapabilitiesResponse> {
    this.assertAdmin(actor);
    const resolved = await this.catalog.getTitle(titleSlug);
    if (!resolved) {
      throw new DomainError(404, "TITLE_NOT_FOUND", `Unknown Title '${titleSlug}'.`);
    }
    return {
      titleSlug: resolved.summary.slug,
      titleName: resolved.summary.name,
      integrated: resolved.summary.integrated,
      adminGrants: resolved.manifest?.adminGrants ?? UNSUPPORTED_DEFAULTS,
    };
  }

  async listAuditHistory(
    actor: PlayerRecord,
    filter: AdminGrantFilter = {},
  ): Promise<AdminGrantAuditRecord[]> {
    this.assertAdmin(actor);
    return this.dataStore.listAdminGrants(filter);
  }

  async executeGrant(
    actor: PlayerRecord,
    input: AdminGrantRequestInput,
  ): Promise<{ grant: AdminGrantAuditRecord; idempotentReplay: boolean }> {
    this.assertAdmin(actor);

    const target = await this.dataStore.findPlayerById(input.targetPlayerId);
    if (!target) {
      throw new DomainError(404, "PLAYER_NOT_FOUND", "Target Player not found.");
    }

    const resolved = await this.catalog.getTitle(input.titleSlug);
    if (!resolved) {
      throw new DomainError(404, "TITLE_NOT_FOUND", `Unknown Title '${input.titleSlug}'.`);
    }

    const grantId = randomUUID();
    const nowMs = this.now();
    const createdAt = new Date(nowMs).toISOString();
    const normalizedItemId = input.itemId ?? null;
    const normalizedCharacterId = input.characterId ?? null;

    const recordOutcome = async (params: {
      outcome: "succeeded" | "rejected" | "failed";
      outcomeCode: string | null;
      outcomeMessage: string | null;
      beforeBalance: number | null;
      afterBalance: number | null;
      activeSessionRevoked: boolean;
    }): Promise<AdminGrantAuditRecord> => {
      const saved = await this.dataStore.recordAdminGrant({
        id: grantId,
        adminPlayerId: actor.id,
        adminUsername: actor.username,
        targetPlayerId: target.id,
        targetUsername: target.username,
        titleSlug: resolved.summary.slug,
        resourceKey: input.resourceKey,
        amount: input.amount,
        itemId: normalizedItemId,
        characterId: normalizedCharacterId,
        reason: input.reason,
        outcome: params.outcome,
        outcomeCode: params.outcomeCode,
        outcomeMessage: params.outcomeMessage,
        beforeBalance: params.beforeBalance,
        afterBalance: params.afterBalance,
        activeSessionRevoked: params.activeSessionRevoked,
        createdAt,
      });
      await this.dataStore.recordAuditLog({
        actorPlayerId: actor.id,
        action: `admin_grant.${params.outcome}`,
        targetType: "player",
        targetId: target.id,
        metadata: {
          grantId,
          titleSlug: resolved.summary.slug,
          resourceKey: input.resourceKey,
          amount: input.amount,
          itemId: normalizedItemId,
          characterId: normalizedCharacterId,
          reason: input.reason,
          outcomeCode: params.outcomeCode,
          activeSessionRevoked: params.activeSessionRevoked,
        },
      });
      return saved;
    };

    const rejectAndAudit = async (
      statusCode: number,
      code: string,
      message: string,
      outcome: "rejected" | "failed" = "rejected",
      activeSessionRevoked = false,
    ): Promise<never> => {
      await recordOutcome({
        outcome,
        outcomeCode: code,
        outcomeMessage: message,
        beforeBalance: null,
        afterBalance: null,
        activeSessionRevoked,
      });
      throw new DomainError(statusCode, code, message);
    };

    const manifest = resolved.manifest;
    const grantsConfig = manifest?.adminGrants;
    if (!manifest || !grantsConfig || !grantsConfig.supported) {
      await rejectAndAudit(
        400,
        "ADMIN_GRANTS_UNSUPPORTED",
        `${resolved.summary.name} does not support progress-safe Admin Grants.`,
      );
    }

    const resource = grantsConfig!.resources.find((r) => r.key === input.resourceKey);
    if (!resource) {
      await rejectAndAudit(
        400,
        "UNKNOWN_RESOURCE",
        `Resource '${input.resourceKey}' is not an approved safe grant for ${resolved.summary.name}.`,
      );
    }

    if (input.amount < resource!.minAmount || input.amount > resource!.maxAmount) {
      const boundsMessage =
        resource!.mode === "set"
          ? `Target value for '${resource!.label}' must be between ${resource!.minAmount} and ${resource!.maxAmount}.`
          : `Amount for '${resource!.label}' must be between ${resource!.minAmount} and ${resource!.maxAmount}.`;
      await rejectAndAudit(400, "AMOUNT_OUT_OF_BOUNDS", boundsMessage);
    }

    if (resource!.requiresItemId) {
      if (!normalizedItemId) {
        await rejectAndAudit(
          400,
          "ITEM_ID_REQUIRED",
          `Resource '${resource!.label}' requires an explicit itemId.`,
        );
      }
      if (
        resource!.allowedItemIds &&
        resource!.allowedItemIds.length > 0 &&
        !resource!.allowedItemIds.includes(normalizedItemId!)
      ) {
        await rejectAndAudit(
          400,
          "ITEM_ID_NOT_ALLOWED",
          `Item '${normalizedItemId}' is not on the safe grant allowlist for ${resolved.summary.name}.`,
        );
      }
    } else if (normalizedItemId !== null) {
      await rejectAndAudit(
        400,
        "UNEXPECTED_ITEM_ID",
        `Resource '${resource!.label}' does not accept an itemId.`,
      );
    }

    if ((grantsConfig!.requiresCharacterId || resource!.requiresCharacterId) && !normalizedCharacterId) {
      await rejectAndAudit(
        400,
        "CHARACTER_ID_REQUIRED",
        `Resource '${resource!.label}' requires a target characterId.`,
      );
    }

    let activeSessionRevoked = false;
    if (grantsConfig!.activeSessionPolicy === "reject_if_active") {
      const hasActive = await this.ephemeralStore.hasActiveTitleSession(
        target.id,
        resolved.summary.slug,
        nowMs,
      );
      if (hasActive) {
        await rejectAndAudit(
          409,
          "ACTIVE_SESSION_CONFLICT",
          `${target.username} currently has an active Title Session in ${resolved.summary.name}. Close the session before granting.`,
        );
      }
    } else if (grantsConfig!.activeSessionPolicy === "revoke_before_grant") {
      activeSessionRevoked = await this.ephemeralStore.revokeActiveTitleSession(
        target.id,
        resolved.summary.slug,
      );
    }

    const payload: InternalAdminGrantRequest = {
      grantId,
      titleSlug: resolved.summary.slug,
      targetPlayerId: target.id,
      adminPlayerId: actor.id,
      resourceKey: resource!.key,
      amount: input.amount,
      itemId: normalizedItemId,
      characterId: normalizedCharacterId,
      reason: input.reason,
    };

    const signedHeaders = signAdminGrantHeaders(
      {
        grantId,
        adminPlayerId: actor.id,
        targetPlayerId: target.id,
        titleSlug: resolved.summary.slug,
        resourceKey: resource!.key,
        amount: input.amount,
        itemId: normalizedItemId,
        characterId: normalizedCharacterId,
        timestamp: Math.floor(nowMs / 1000),
      },
      this.config.gatewayHmacSecret,
    );

    const baseUrl = resolveTitleUpstreamBaseUrl(
      this.config,
      resolved.summary.slug,
      manifest!.service.internalHost,
      manifest!.service.internalPort,
    );
    const url = `${baseUrl}${grantsConfig!.endpoint}`;

    let dispatchResult: AdminGrantDispatchResult;
    try {
      dispatchResult = await this.dispatcher({
        url,
        headers: signedHeaders,
        payload,
      });
    } catch (err) {
      const message =
        err instanceof Error
          ? `Title adapter unreachable: ${err.message}`
          : "Title adapter unreachable.";
      await rejectAndAudit(502, "ADAPTER_UNREACHABLE", message, "failed", activeSessionRevoked);
      throw new Error("unreachable");
    }

    const parsed = InternalAdminGrantResponseSchema.safeParse(dispatchResult.body);
    if (!parsed.success) {
      await rejectAndAudit(
        502,
        "INVALID_ADAPTER_RESPONSE",
        `Title adapter returned malformed grant response (HTTP ${dispatchResult.status}).`,
        "failed",
        activeSessionRevoked,
      );
      throw new Error("unreachable");
    }

    const adapterBody: InternalAdminGrantResponse = parsed.data;
    if (!adapterBody.ok || dispatchResult.status < 200 || dispatchResult.status >= 300) {
      const code = adapterBody.ok ? "ADAPTER_HTTP_ERROR" : adapterBody.code;
      const message = adapterBody.ok
        ? `Title adapter rejected grant with HTTP ${dispatchResult.status}.`
        : adapterBody.message;
      const statusCode =
        dispatchResult.status >= 400 && dispatchResult.status < 600
          ? dispatchResult.status
          : 502;
      const outcome = statusCode >= 500 ? "failed" : "rejected";
      await rejectAndAudit(statusCode, code, message, outcome, activeSessionRevoked);
      throw new Error("unreachable");
    }

    if (
      adapterBody.grantId !== grantId ||
      adapterBody.titleSlug !== resolved.summary.slug ||
      adapterBody.targetPlayerId !== target.id
    ) {
      await rejectAndAudit(
        502,
        "ADAPTER_RESPONSE_MISMATCH",
        "Title adapter grant acknowledgement did not match requested grant identifiers.",
        "failed",
        activeSessionRevoked,
      );
      throw new Error("unreachable");
    }

    const defaultMessage =
      resource!.mode === "set"
        ? `Set ${resource!.label} to ${adapterBody.afterBalance ?? adapterBody.amountApplied}.`
        : `Granted ${adapterBody.amountApplied} ${resource!.label}.`;

    const saved = await recordOutcome({
      outcome: "succeeded",
      outcomeCode: adapterBody.idempotentReplay ? "IDEMPOTENT_REPLAY" : "GRANT_APPLIED",
      outcomeMessage: adapterBody.message ?? defaultMessage,
      beforeBalance: adapterBody.beforeBalance ?? null,
      afterBalance: adapterBody.afterBalance ?? null,
      activeSessionRevoked,
    });

    return {
      grant: saved,
      idempotentReplay: adapterBody.idempotentReplay,
    };
  }
}
