import { timingSafeEqual } from "node:crypto";
import cookie from "@fastify/cookie";
import cors from "@fastify/cors";
import {
  AdminGrantRequestInputSchema,
  ChangePasswordInputSchema,
  ForgotPasswordInputSchema,
  FriendRequestInputSchema,
  GATEWAY_HEADERS,
  LaunchRequestSchema,
  LoginInputSchema,
  PublicConfigResponseSchema,
  RedeemTicketQuerySchema,
  ResendVerificationInputSchema,
  ResetPasswordInputSchema,
  SetPlayerRoleInputSchema,
  SignupInputSchema,
  TitleAvailabilitySchema,
  VerifyEmailInputSchema,
  isAllowedPlayOrigin,
  type PublicConfigResponse,
  type TitleManifest,
} from "@flash-arcade/shared";
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from "fastify";
import { z, ZodError } from "zod";
import { loadConfig, type AppConfig } from "./env.js";
import {
  AdminGrantService,
  type AdminGrantDispatcher,
} from "./services/admin-grants.js";
import { AuthService, DomainError, toPublicPlayer } from "./services/auth.js";
import { CatalogService } from "./services/catalog.js";
import { FriendService } from "./services/friends.js";
import { HealthPollerService, type HealthFetcher } from "./services/health-poller.js";
import { TicketGatewayService, type SaveResetDispatcher } from "./services/tickets.js";
import type {
  CoreDataStore,
  EmailDelivery,
  EphemeralStore,
  PlayerRecord,
  TurnstileVerifier,
} from "./stores/interfaces.js";
import {
  ConfigurableTurnstileVerifier,
  InMemoryCoreDataStore,
  InMemoryEmailDelivery,
  InMemoryEphemeralStore,
} from "./stores/memory.js";
import { PostgresCoreDataStore } from "./stores/postgres.js";
import { RedisEphemeralStore } from "./stores/redis.js";
import { SmtpEmailDelivery } from "./stores/smtp.js";

export interface BuildAppOptions {
  config?: AppConfig;
  dataStore?: CoreDataStore;
  ephemeralStore?: EphemeralStore;
  emailDelivery?: EmailDelivery;
  turnstile?: TurnstileVerifier;
  healthFetcher?: HealthFetcher;
  resetDispatcher?: SaveResetDispatcher;
  adminGrantDispatcher?: AdminGrantDispatcher;
  initialManifests?: Map<string, TitleManifest>;
  now?: () => number;
  startHealthPoller?: boolean;
}

export interface BuiltFlashArcadeApp {
  app: FastifyInstance;
  config: AppConfig;
  dataStore: CoreDataStore;
  ephemeralStore: EphemeralStore;
  emailDelivery: EmailDelivery;
  authService: AuthService;
  catalogService: CatalogService;
  friendService: FriendService;
  gatewayService: TicketGatewayService;
  adminGrantService: AdminGrantService;
  healthPoller: HealthPollerService;
}

export function buildApp(options: BuildAppOptions = {}): BuiltFlashArcadeApp {
  const config = options.config ?? loadConfig();
  const now = options.now ?? (() => Date.now());

  const dataStore: CoreDataStore =
    options.dataStore ??
    (config.storageBackend === "postgres" && config.databaseUrl
      ? new PostgresCoreDataStore(config.databaseUrl)
      : new InMemoryCoreDataStore());

  const ephemeralStore: EphemeralStore =
    options.ephemeralStore ??
    (config.storageBackend === "postgres" && config.redisUrl
      ? new RedisEphemeralStore(config.redisUrl)
      : new InMemoryEphemeralStore());

  const emailDelivery: EmailDelivery =
    options.emailDelivery ??
    (config.smtp ? new SmtpEmailDelivery(config.smtp) : new InMemoryEmailDelivery());

  const turnstile: TurnstileVerifier =
    options.turnstile ?? new ConfigurableTurnstileVerifier(config.turnstileSecretKey);

  const authService = new AuthService(
    config,
    dataStore,
    ephemeralStore,
    emailDelivery,
    turnstile,
    now,
  );
  const catalogService = new CatalogService(
    config,
    dataStore,
    ephemeralStore,
    options.initialManifests,
  );
  const friendService = new FriendService(dataStore);
  const gatewayService = new TicketGatewayService(
    config,
    dataStore,
    ephemeralStore,
    catalogService,
    friendService,
    now,
    options.resetDispatcher,
  );
  const adminGrantService = new AdminGrantService(
    config,
    dataStore,
    ephemeralStore,
    catalogService,
    now,
    options.adminGrantDispatcher,
  );
  const healthPoller = new HealthPollerService(
    config,
    catalogService,
    ephemeralStore,
    options.healthFetcher,
  );

  const app = Fastify({ logger: false, trustProxy: true });

  const allowedPublicOrigin = new URL(config.publicUrl).origin.toLowerCase();
  const nativeAppOrigins = new Set([
    "tauri://localhost",
    "http://tauri.localhost",
    "https://tauri.localhost",
    "capacitor://localhost",
    "https://localhost",
    "http://localhost",
  ]);

  function isCorsOriginAllowed(origin: string | undefined): boolean {
    if (!origin) return true;
    const normalized = origin.toLowerCase().replace(/\/$/, "");
    if (normalized === allowedPublicOrigin || nativeAppOrigins.has(normalized)) return true;
    if (isAllowedPlayOrigin(normalized, config.playSubdomainSuffix)) return true;
    if (config.nodeEnv !== "production") {
      try {
        const parsed = new URL(normalized);
        if (parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1") {
          return true;
        }
      } catch {
        return false;
      }
    }
    return false;
  }

  app.register(cookie, { secret: config.cookieSecret });
  app.register(cors, {
    origin: (origin, cb) => {
      cb(null, isCorsOriginAllowed(origin));
    },
    credentials: true,
  });

  async function enforceRateLimit(
    reply: FastifyReply,
    bucket: string,
    subject: string,
    maxHits: number,
    windowMs: number,
  ): Promise<void> {
    if (!config.rateLimitEnabled) return;
    const nowMs = now();
    const res = await ephemeralStore.incrementRateLimit(`${bucket}:${subject}`, windowMs, nowMs);
    if (res.count > maxHits) {
      const retryAfterSec = Math.max(1, Math.ceil((res.resetAtMs - nowMs) / 1000));
      reply.header("Retry-After", String(retryAfterSec));
      throw new DomainError(
        429,
        "RATE_LIMITED",
        `Too many requests. Try again in ${retryAfterSec} second(s).`,
      );
    }
  }

  app.setErrorHandler((error, _request, reply) => {
    if (error instanceof DomainError) {
      return reply.status(error.statusCode).send({
        error: { code: error.code, message: error.message },
      });
    }
    if (error instanceof ZodError) {
      return reply.status(400).send({
        error: {
          code: "VALIDATION_ERROR",
          message: "Request validation failed.",
          issues: error.issues,
        },
      });
    }
    return reply.status(500).send({
      error: { code: "INTERNAL_ERROR", message: "Unexpected internal server error." },
    });
  });

  function extractPlatformSessionId(request: FastifyRequest): string | undefined {
    const cookieToken = request.cookies[config.sessionCookieName];
    if (cookieToken) return cookieToken;
    const authHeader = request.headers.authorization;
    if (typeof authHeader === "string" && authHeader.startsWith("Bearer ")) {
      const bearer = authHeader.slice(7).trim();
      if (bearer) return bearer;
    }
    return undefined;
  }

  async function requirePlayer(request: FastifyRequest): Promise<PlayerRecord> {
    const sessionId = extractPlatformSessionId(request);
    const player = await authService.resolveSessionPlayer(sessionId);
    if (!player) {
      throw new DomainError(401, "UNAUTHENTICATED", "Sign in required.");
    }
    return player;
  }

  function extractTitleSlugFromHost(hostHeader: string | undefined): string | undefined {
    if (!hostHeader) return undefined;
    const host = hostHeader.split(":")[0]?.toLowerCase() ?? "";
    const suffix = `.${config.playSubdomainSuffix.toLowerCase()}`;
    if (!host.endsWith(suffix)) return undefined;
    return host.slice(0, host.length - suffix.length) || undefined;
  }

  app.get("/api/health", async () => ({
    status: "ok",
    service: "flash-arcade-api",
    storageBackend: config.storageBackend,
    timestamp: new Date(now()).toISOString(),
  }));

  app.get("/api/config/public", async (): Promise<PublicConfigResponse> => {
    const { windows, android, androidNinjaSaga, androidBym } = config.downloads;
    return PublicConfigResponseSchema.parse({
      domain: config.domain,
      publicUrl: config.publicUrl,
      playSubdomainSuffix: config.playSubdomainSuffix,
      turnstileSiteKey: config.turnstileSiteKey ?? null,
      downloads: {
        windows: {
          available: Boolean(windows.url),
          filename: "FlashArcade-Setup.exe",
          version: windows.version,
          url: windows.url ?? null,
          sha256: windows.sha256 ?? null,
          notes:
            "Windows 10/11 x64 desktop app with managed Flash Player 32 & Adobe AIR runtimes for all Desktop Titles.",
        },
        android: {
          available: Boolean(android.url),
          filename: "FlashArcade.apk",
          version: android.version,
          url: android.url ?? null,
          sha256: android.sha256 ?? null,
          notes:
            "Bundled Android app with Flash Arcade login, Friends, built-in Ruffle WASM + touch controls, and native Adobe AIR handoff.",
        },
        androidAirRunners: {
          "ninja-saga": {
            available: Boolean(androidNinjaSaga.url),
            filename: "FlashArcade-NinjaSaga-AIR.apk",
            version: android.version,
            url: androidNinjaSaga.url ?? null,
            sha256: androidNinjaSaga.sha256 ?? null,
            notes: "Native Adobe AIR Android runner APK for Ninja Saga.",
          },
          "backyard-monsters": {
            available: Boolean(androidBym.url),
            filename: "FlashArcade-BackyardMonsters-AIR.apk",
            version: android.version,
            url: androidBym.url ?? null,
            sha256: androidBym.sha256 ?? null,
            notes: "Native Adobe AIR Android runner APK for Backyard Monsters.",
          },
        },
      },
    });
  });

  // --- Auth routes ---
  app.post("/api/auth/signup", async (request, reply) => {
    await enforceRateLimit(reply, "auth:signup", request.ip || "local", 15, 60_000);
    const body = SignupInputSchema.parse(request.body);
    const result = await authService.signup({
      ...body,
      remoteIp: request.ip,
    });
    return reply.status(201).send(result);
  });

  app.post("/api/auth/verify-email", async (request, reply) => {
    await enforceRateLimit(reply, "auth:verify", request.ip || "local", 20, 60_000);
    const body = VerifyEmailInputSchema.parse(request.body);
    const player = await authService.verifyEmail(body.token);
    return { player };
  });

  app.post("/api/auth/resend-verification", async (request, reply) => {
    await enforceRateLimit(reply, "auth:resend", request.ip || "local", 5, 60_000);
    const { identifier } = ResendVerificationInputSchema.parse(request.body);
    return authService.resendVerification(identifier);
  });

  app.post("/api/auth/forgot-password", async (request, reply) => {
    await enforceRateLimit(reply, "auth:forgot", request.ip || "local", 5, 60_000);
    const { identifier } = ForgotPasswordInputSchema.parse(request.body);
    return authService.forgotPassword(identifier);
  });

  app.post("/api/auth/reset-password", async (request, reply) => {
    await enforceRateLimit(reply, "auth:reset", request.ip || "local", 10, 60_000);
    return authService.resetPassword(ResetPasswordInputSchema.parse(request.body));
  });

  app.post("/api/auth/change-password", async (request, reply) => {
    const player = await requirePlayer(request);
    await enforceRateLimit(reply, "auth:change", player.id, 10, 60_000);
    return authService.changePassword(player, ChangePasswordInputSchema.parse(request.body));
  });

  app.post("/api/auth/login", async (request, reply) => {
    await enforceRateLimit(reply, "auth:login", request.ip || "local", 30, 60_000);
    const body = LoginInputSchema.parse(request.body);
    const { player, sessionId } = await authService.login(body);
    reply.setCookie(config.sessionCookieName, sessionId, {
      httpOnly: true,
      sameSite: "lax",
      secure: config.nodeEnv === "production",
      path: "/",
      maxAge: 60 * 60 * 24 * 14,
    });
    const clientModeHeader = String(request.headers["x-fa-client-mode"] ?? "").toLowerCase();
    const issueSessionToken =
      body.clientMode === "desktop-launcher" ||
      body.clientMode === "android-app" ||
      clientModeHeader === "desktop-launcher" ||
      clientModeHeader === "android-app";
    return issueSessionToken ? { player, sessionToken: sessionId } : { player };
  });

  app.post("/api/auth/logout", async (request, reply) => {
    await authService.logout(extractPlatformSessionId(request));
    reply.clearCookie(config.sessionCookieName, { path: "/" });
    return { ok: true };
  });

  app.get("/api/auth/me", async (request) => {
    const player = await requirePlayer(request);
    return { player: toPublicPlayer(player) };
  });

  // --- Catalog & Launch Ticket routes ---
  app.get("/api/titles", async () => {
    const titles = await catalogService.listTitles();
    return { titles };
  });

  app.get<{ Params: { slug: string } }>("/api/titles/:slug", async (request) => {
    const resolved = await catalogService.getTitle(request.params.slug);
    if (!resolved) {
      throw new DomainError(404, "TITLE_NOT_FOUND", "Title not found.");
    }
    return { title: resolved.summary };
  });

  app.post<{ Params: { slug: string } }>("/api/titles/:slug/launch", async (request, reply) => {
    const player = await requirePlayer(request);
    await enforceRateLimit(reply, "title:launch", player.id, 30, 60_000);
    const body = LaunchRequestSchema.parse(request.body ?? {});
    return gatewayService.issueLaunchTicket(player, request.params.slug, body.channel);
  });

  app.post<{ Params: { slug: string } }>("/api/titles/:slug/session/revoke", async (request) => {
    const player = await requirePlayer(request);
    return gatewayService.revokeOwnTitleSession(player, request.params.slug);
  });

  app.post<{ Params: { slug: string } }>("/api/titles/:slug/save/reset", async (request) => {
    const player = await requirePlayer(request);
    const body = z.object({ confirmed: z.boolean() }).parse(request.body ?? {});
    return gatewayService.requestSaveReset(player, request.params.slug, body.confirmed);
  });

  // --- Edge Auth Gateway routes (Caddy /_fa/redeem & forward_auth) ---
  async function handleRedeem(request: FastifyRequest, reply: import("fastify").FastifyReply) {
    const source =
      request.method === "POST"
        ? { ...(request.query as Record<string, unknown>), ...(request.body as Record<string, unknown>) }
        : (request.query as Record<string, unknown>);
    const parsed = RedeemTicketQuerySchema.parse(source);
    const headerSlug =
      (request.headers[GATEWAY_HEADERS.titleSlug] as string | undefined) ??
      extractTitleSlugFromHost(
        (request.headers["x-forwarded-host"] as string | undefined) ?? request.headers.host,
      );
    const expectedTitleSlug = parsed.title ?? headerSlug;

    const redeemed = await gatewayService.redeemLaunchTicket({
      ticket: parsed.ticket,
      expectedTitleSlug,
    });

    const isSecureContext =
      config.nodeEnv === "production" ||
      config.publicUrl.startsWith("https://") ||
      config.domain === "localhost" ||
      config.playSubdomainSuffix.endsWith("localhost");

    reply.setCookie(config.titleCookieName, redeemed.sessionId, {
      httpOnly: true,
      // Titles load inside the Hub Play Shell (/play/:slug) iframe. Browsers treat
      // localhost as a public suffix (cross-site from *.play.localhost), so SameSite=None;
      // Secure; Partitioned (CHIPS) lets the Title iframe send its host-only cookie while
      // double-keying it strictly to the Hub top-level site.
      sameSite: isSecureContext ? "none" : "lax",
      secure: isSecureContext,
      ...(isSecureContext ? { partitioned: true } : {}),
      path: "/",
      maxAge: 60 * 60 * 12,
    });

    if (parsed.mode === "json") {
      return reply.status(200).send(redeemed);
    }
    return reply.redirect(redeemed.entryPath, 302);
  }

  app.get("/api/gateway/redeem", handleRedeem);
  app.post("/api/gateway/redeem", handleRedeem);
  app.get("/_fa/redeem", handleRedeem);

  app.get("/api/gateway/forward-auth", async (request, reply) => {
    const titleSlug =
      (request.headers[GATEWAY_HEADERS.titleSlug] as string | undefined) ??
      extractTitleSlugFromHost(
        (request.headers["x-forwarded-host"] as string | undefined) ?? request.headers.host,
      );
    const titleSessionCookie =
      request.cookies[config.titleCookieName] ??
      (request.headers.authorization?.startsWith("Bearer ")
        ? request.headers.authorization.slice(7).trim()
        : undefined);

    const signedHeaders = await gatewayService.authorizeForwardAuth({
      sessionId: titleSessionCookie,
      titleSlug,
    });

    for (const [key, value] of Object.entries(signedHeaders)) {
      reply.header(key, value);
    }
    return reply.status(200).send({ ok: true });
  });

  // --- Mutual Friend Graph routes ---
  app.get("/api/friends", async (request) => {
    const player = await requirePlayer(request);
    return friendService.getOverview(player.id);
  });

  app.post("/api/friends/requests", async (request, reply) => {
    const player = await requirePlayer(request);
    await enforceRateLimit(reply, "friends:request", player.id, 30, 60_000);
    const body = FriendRequestInputSchema.parse(request.body);
    const created = await friendService.sendRequest(player, body.targetUsername);
    return reply.status(201).send({ request: created });
  });

  app.post<{ Params: { requestId: string } }>(
    "/api/friends/requests/:requestId/accept",
    async (request) => {
      const player = await requirePlayer(request);
      const updated = await friendService.respondToRequest(
        player,
        request.params.requestId,
        "accepted",
      );
      return { request: updated };
    },
  );

  app.post<{ Params: { requestId: string } }>(
    "/api/friends/requests/:requestId/decline",
    async (request) => {
      const player = await requirePlayer(request);
      const updated = await friendService.respondToRequest(
        player,
        request.params.requestId,
        "declined",
      );
      return { request: updated };
    },
  );

  app.delete<{ Params: { friendId: string } }>(
    "/api/friends/:friendId",
    async (request) => {
      const player = await requirePlayer(request);
      await friendService.removeFriend(player, request.params.friendId);
      return { ok: true };
    },
  );

  // --- Internal Adapter Helper route ---
  app.get<{ Params: { playerId: string } }>(
    "/api/internal/players/:playerId/friends",
    async (request) => {
      const secret = request.headers[GATEWAY_HEADERS.internalSecret];
      const expected = Buffer.from(config.gatewayHmacSecret, "utf8");
      const actual = typeof secret === "string" ? Buffer.from(secret, "utf8") : Buffer.alloc(0);
      if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) {
        throw new DomainError(401, "INVALID_INTERNAL_SECRET", "Unauthorized internal request.");
      }
      const overview = await friendService.getOverview(request.params.playerId);
      return { playerId: request.params.playerId, friends: overview.friends };
    },
  );

  // --- Admin & Moderation routes ---
  app.patch<{ Params: { slug: string } }>(
    "/api/admin/titles/:slug/availability",
    async (request) => {
      const actor = await requirePlayer(request);
      if (actor.role !== "Admin") {
        throw new DomainError(403, "FORBIDDEN", "Admin role required.");
      }
      const body = z
        .object({
          availability: TitleAvailabilitySchema,
          reason: z.string().max(240).optional(),
        })
        .parse(request.body);
      const updated = await catalogService.setDesiredAvailability(
        request.params.slug,
        body.availability,
        actor.id,
        body.reason,
      );
      if (!updated) {
        throw new DomainError(404, "TITLE_NOT_FOUND", "Title not found.");
      }
      return { title: updated };
    },
  );

  app.get("/api/admin/audit-logs", async (request) => {
    const actor = await requirePlayer(request);
    const { limit } = z.object({ limit: z.coerce.number().int().min(1).max(200).default(50) }).parse(request.query);
    return { logs: await authService.listAuditLogs(actor, limit) };
  });

  app.patch<{ Params: { playerId: string } }>(
    "/api/admin/players/:playerId/role",
    async (request) => {
      const actor = await requirePlayer(request);
      const playerId = z.string().uuid().toLowerCase().parse(request.params.playerId);
      const { role } = SetPlayerRoleInputSchema.parse(request.body);
      return { player: await authService.setPlayerRole(actor, playerId, role) };
    },
  );

  app.post<{ Params: { playerId: string } }>(
    "/api/admin/players/:playerId/ban",
    async (request) => {
      const actor = await requirePlayer(request);
      const body = z
        .object({ reason: z.string().trim().min(3).max(240) })
        .parse(request.body);
      const playerId = z.string().uuid().toLowerCase().parse(request.params.playerId);
      const player = await authService.banPlayer(actor, playerId, body.reason);
      return { player };
    },
  );

  app.post<{ Params: { playerId: string } }>(
    "/api/admin/players/:playerId/unban",
    async (request) => {
      const actor = await requirePlayer(request);
      const player = await authService.unbanPlayer(actor, request.params.playerId);
      return { player };
    },
  );

  app.post<{ Params: { playerId: string; slug: string } }>(
    "/api/admin/players/:playerId/titles/:slug/revoke-session",
    async (request) => {
      const actor = await requirePlayer(request);
      if (actor.role !== "Admin") {
        throw new DomainError(403, "FORBIDDEN", "Admin role required.");
      }
      const revoked = await ephemeralStore.revokeActiveTitleSession(
        request.params.playerId,
        request.params.slug,
      );
      await dataStore.recordAuditLog({
        actorPlayerId: actor.id,
        action: "title_session.revoked_by_admin",
        targetType: "player",
        targetId: request.params.playerId,
        metadata: { titleSlug: request.params.slug, revoked },
      });
      return { ok: true, revoked };
    },
  );

  app.get("/api/admin/players", async (request) => {
    const actor = await requirePlayer(request);
    const query = z
      .object({
        q: z.string().max(120).optional().default(""),
        limit: z.coerce.number().int().min(1).max(50).optional().default(20),
      })
      .parse(request.query ?? {});
    const players = await adminGrantService.searchPlayers(actor, query.q, query.limit);
    return { players };
  });

  app.get<{ Params: { slug: string } }>(
    "/api/admin/titles/:slug/grants/capabilities",
    async (request) => {
      const actor = await requirePlayer(request);
      return adminGrantService.getTitleCapabilities(actor, request.params.slug);
    },
  );

  app.post("/api/admin/grants", async (request, reply) => {
    const actor = await requirePlayer(request);
    await enforceRateLimit(reply, "admin:grant", actor.id, 60, 60_000);
    const body = AdminGrantRequestInputSchema.parse(request.body ?? {});
    const result = await adminGrantService.executeGrant(actor, body);
    return reply.status(201).send(result);
  });

  app.get("/api/admin/grants", async (request) => {
    const actor = await requirePlayer(request);
    const query = z
      .object({
        targetPlayerId: z.string().uuid().optional(),
        titleSlug: z.string().min(2).max(64).optional(),
        limit: z.coerce.number().int().min(1).max(200).optional().default(50),
      })
      .parse(request.query ?? {});
    const grants = await adminGrantService.listAuditHistory(actor, query);
    return { grants };
  });

  if (options.startHealthPoller) {
    healthPoller.start();
  }

  app.addHook("onClose", async () => {
    healthPoller.stop();
    if (!options.dataStore && dataStore.close) {
      await dataStore.close();
    }
    if (!options.ephemeralStore && ephemeralStore.close) {
      await ephemeralStore.close();
    }
  });

  return {
    app,
    config,
    dataStore,
    ephemeralStore,
    emailDelivery,
    authService,
    catalogService,
    friendService,
    gatewayService,
    adminGrantService,
    healthPoller,
  };
}
