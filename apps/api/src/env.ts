import { parseTrustedEmailDomains } from "@flash-arcade/shared";
import { z } from "zod";

const EnvSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  PORT: z.coerce.number().int().min(1).max(65535).default(4000),
  FA_DOMAIN: z.string().default("flasharcade.local"),
  FA_PUBLIC_URL: z.string().url().default("https://flasharcade.local"),
  FA_PLAY_SUBDOMAIN_SUFFIX: z.string().default("play.flasharcade.local"),
  FA_GATEWAY_HMAC_SECRET: z
    .string()
    .min(16)
    .default("dev-change-me-at-least-32-bytes-hmac-secret"),
  FA_COOKIE_SECRET: z
    .string()
    .min(16)
    .default("dev-change-me-at-least-32-bytes-cookie-secret"),
  FA_SESSION_COOKIE_NAME: z.string().default("fa_session"),
  FA_TITLE_COOKIE_NAME: z.string().default("fa_title_session"),
  FA_TRUSTED_EMAIL_DOMAINS: z.string().optional(),
  FA_TURNSTILE_SITE_KEY: z.string().optional(),
  FA_TURNSTILE_SECRET_KEY: z.string().default("dev-bypass"),
  FA_ASSET_CDN_BASE_URL: z.string().optional(),
  FA_DOWNLOAD_WINDOWS_URL: z.string().optional(),
  FA_DOWNLOAD_WINDOWS_VERSION: z.string().default("0.1.0"),
  FA_DOWNLOAD_WINDOWS_SHA256: z.string().optional(),
  FA_DOWNLOAD_ANDROID_URL: z.string().optional(),
  FA_DOWNLOAD_ANDROID_VERSION: z.string().default("0.1.0"),
  FA_DOWNLOAD_ANDROID_SHA256: z.string().optional(),
  FA_DOWNLOAD_ANDROID_NINJA_SAGA_URL: z.string().optional(),
  FA_DOWNLOAD_ANDROID_NINJA_SAGA_SHA256: z.string().optional(),
  FA_DOWNLOAD_ANDROID_BYM_URL: z.string().optional(),
  FA_DOWNLOAD_ANDROID_BYM_SHA256: z.string().optional(),
  FA_STORAGE_BACKEND: z.enum(["memory", "postgres"]).default("memory"),
  DATABASE_URL: z.string().optional(),
  REDIS_URL: z.string().optional(),
  FA_HEALTH_POLL_INTERVAL_MS: z.coerce.number().int().min(1000).default(15000),
  FA_HEALTH_FAILURE_THRESHOLD: z.coerce.number().int().min(1).default(3),
  FA_TITLES_DIR: z.string().optional(),
  FA_TITLE_UPSTREAM_OVERRIDES: z.string().optional(),
  FA_SEED_ADMIN_USERNAME: z.string().optional(),
  FA_SEED_ADMIN_EMAIL: z.string().optional(),
  FA_SEED_ADMIN_PASSWORD: z.string().optional(),
  FA_SEED_PLAYER_USERNAME: z.string().optional(),
  FA_SEED_PLAYER_EMAIL: z.string().optional(),
  FA_SEED_PLAYER_PASSWORD: z.string().optional(),
  FA_DEV_EXPOSE_VERIFY_TOKEN: z.enum(["true", "false"]).optional(),
  FA_RATE_LIMIT_ENABLED: z.enum(["true", "false"]).optional(),
  FA_SMTP_HOST: z.string().optional(),
  FA_SMTP_PORT: z.coerce.number().int().min(1).max(65535).optional(),
  FA_SMTP_SECURE: z.enum(["true", "false"]).optional(),
  FA_SMTP_USER: z.string().optional(),
  FA_SMTP_PASS: z.string().optional(),
  FA_SMTP_FROM: z.string().default("no-reply@flasharcade.local"),
});

export interface AppConfig {
  nodeEnv: "development" | "test" | "production";
  port: number;
  domain: string;
  publicUrl: string;
  playSubdomainSuffix: string;
  gatewayHmacSecret: string;
  cookieSecret: string;
  sessionCookieName: string;
  titleCookieName: string;
  trustedEmailDomains: string[];
  turnstileSiteKey?: string;
  turnstileSecretKey: string;
  assetCdnBaseUrl?: string;
  downloads: {
    windows: {
      url?: string;
      version: string;
      sha256?: string;
    };
    android: {
      url?: string;
      version: string;
      sha256?: string;
    };
    androidNinjaSaga: {
      url?: string;
      sha256?: string;
    };
    androidBym: {
      url?: string;
      sha256?: string;
    };
  };
  storageBackend: "memory" | "postgres";
  databaseUrl?: string;
  redisUrl?: string;
  healthPollIntervalMs: number;
  healthFailureThreshold: number;
  titlesDir?: string;
  titleUpstreamOverrides: Record<string, string>;
  seedAdmin?: {
    username: string;
    email: string;
    password: string;
  };
  seedPlayer?: {
    username: string;
    email: string;
    password: string;
  };
  devExposeVerifyToken: boolean;
  rateLimitEnabled: boolean;
  smtp?: {
    host: string;
    port: number;
    secure: boolean;
    user?: string;
    pass?: string;
    from: string;
  };
}

export function parseTitleUpstreamOverrides(raw: string | undefined): Record<string, string> {
  if (!raw || !raw.trim()) return {};
  const trimmed = raw.trim();
  if (trimmed.startsWith("{")) {
    const parsed = JSON.parse(trimmed) as Record<string, unknown>;
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (typeof v === "string" && v.trim()) {
        out[k.trim().toLowerCase()] = v.trim().replace(/\/+$/, "");
      }
    }
    return out;
  }
  const out: Record<string, string> = {};
  for (const part of trimmed.split(",")) {
    const eq = part.indexOf("=");
    if (eq <= 0) continue;
    const slug = part.slice(0, eq).trim().toLowerCase();
    const url = part.slice(eq + 1).trim().replace(/\/+$/, "");
    if (slug && url) out[slug] = url;
  }
  return out;
}

export function resolveTitleUpstreamBaseUrl(
  config: AppConfig,
  slug: string,
  internalHost: string,
  internalPort: number,
): string {
  const override = config.titleUpstreamOverrides[slug.toLowerCase()];
  if (override) return override;
  return `http://${internalHost}:${internalPort}`;
}

export function loadConfig(rawEnv: Record<string, string | undefined> = process.env): AppConfig {
  const parsed = EnvSchema.parse(rawEnv);

  if (parsed.NODE_ENV === "production") {
    if (
      parsed.FA_GATEWAY_HMAC_SECRET.startsWith("dev-change-me") ||
      parsed.FA_GATEWAY_HMAC_SECRET.length < 32
    ) {
      throw new Error(
        "Production FA_GATEWAY_HMAC_SECRET must be a non-default secret of at least 32 characters.",
      );
    }
    if (
      parsed.FA_COOKIE_SECRET.startsWith("dev-change-me") ||
      parsed.FA_COOKIE_SECRET.length < 32
    ) {
      throw new Error(
        "Production FA_COOKIE_SECRET must be a non-default secret of at least 32 characters.",
      );
    }
    if (parsed.FA_TURNSTILE_SECRET_KEY === "dev-bypass") {
      throw new Error(
        "Production FA_TURNSTILE_SECRET_KEY must be configured (dev-bypass is forbidden in production).",
      );
    }
  }

  const seedAdmin =
    parsed.FA_SEED_ADMIN_USERNAME &&
    parsed.FA_SEED_ADMIN_EMAIL &&
    parsed.FA_SEED_ADMIN_PASSWORD
      ? {
          username: parsed.FA_SEED_ADMIN_USERNAME.trim(),
          email: parsed.FA_SEED_ADMIN_EMAIL.trim().toLowerCase(),
          password: parsed.FA_SEED_ADMIN_PASSWORD,
        }
      : undefined;

  const seedPlayer =
    parsed.NODE_ENV !== "production" &&
    parsed.FA_SEED_PLAYER_USERNAME &&
    parsed.FA_SEED_PLAYER_EMAIL &&
    parsed.FA_SEED_PLAYER_PASSWORD
      ? {
          username: parsed.FA_SEED_PLAYER_USERNAME.trim(),
          email: parsed.FA_SEED_PLAYER_EMAIL.trim().toLowerCase(),
          password: parsed.FA_SEED_PLAYER_PASSWORD,
        }
      : undefined;

  const smtp =
    parsed.FA_SMTP_HOST && parsed.FA_SMTP_HOST.trim()
      ? {
          host: parsed.FA_SMTP_HOST.trim(),
          port: parsed.FA_SMTP_PORT ?? (parsed.FA_SMTP_SECURE === "true" ? 465 : 587),
          secure: parsed.FA_SMTP_SECURE === "true",
          user: parsed.FA_SMTP_USER?.trim() || undefined,
          pass: parsed.FA_SMTP_PASS || undefined,
          from: parsed.FA_SMTP_FROM,
        }
      : undefined;

  const optionalTrimmed = (value: string | undefined): string | undefined => {
    const trimmed = value?.trim();
    return trimmed ? trimmed : undefined;
  };

  return {
    nodeEnv: parsed.NODE_ENV,
    port: parsed.PORT,
    domain: parsed.FA_DOMAIN,
    publicUrl: parsed.FA_PUBLIC_URL,
    playSubdomainSuffix: parsed.FA_PLAY_SUBDOMAIN_SUFFIX,
    gatewayHmacSecret: parsed.FA_GATEWAY_HMAC_SECRET,
    cookieSecret: parsed.FA_COOKIE_SECRET,
    sessionCookieName: parsed.FA_SESSION_COOKIE_NAME,
    titleCookieName: parsed.FA_TITLE_COOKIE_NAME,
    trustedEmailDomains: parseTrustedEmailDomains(parsed.FA_TRUSTED_EMAIL_DOMAINS),
    turnstileSiteKey: optionalTrimmed(parsed.FA_TURNSTILE_SITE_KEY),
    turnstileSecretKey: parsed.FA_TURNSTILE_SECRET_KEY,
    assetCdnBaseUrl: optionalTrimmed(parsed.FA_ASSET_CDN_BASE_URL),
    downloads: {
      windows: {
        url: optionalTrimmed(parsed.FA_DOWNLOAD_WINDOWS_URL),
        version: optionalTrimmed(parsed.FA_DOWNLOAD_WINDOWS_VERSION) ?? "0.1.0",
        sha256: optionalTrimmed(parsed.FA_DOWNLOAD_WINDOWS_SHA256),
      },
      android: {
        url: optionalTrimmed(parsed.FA_DOWNLOAD_ANDROID_URL),
        version: optionalTrimmed(parsed.FA_DOWNLOAD_ANDROID_VERSION) ?? "0.1.0",
        sha256: optionalTrimmed(parsed.FA_DOWNLOAD_ANDROID_SHA256),
      },
      androidNinjaSaga: {
        url: optionalTrimmed(parsed.FA_DOWNLOAD_ANDROID_NINJA_SAGA_URL),
        sha256: optionalTrimmed(parsed.FA_DOWNLOAD_ANDROID_NINJA_SAGA_SHA256),
      },
      androidBym: {
        url: optionalTrimmed(parsed.FA_DOWNLOAD_ANDROID_BYM_URL),
        sha256: optionalTrimmed(parsed.FA_DOWNLOAD_ANDROID_BYM_SHA256),
      },
    },
    storageBackend: parsed.FA_STORAGE_BACKEND,
    databaseUrl: parsed.DATABASE_URL,
    redisUrl: parsed.REDIS_URL,
    healthPollIntervalMs: parsed.FA_HEALTH_POLL_INTERVAL_MS,
    healthFailureThreshold: parsed.FA_HEALTH_FAILURE_THRESHOLD,
    titlesDir: parsed.FA_TITLES_DIR,
    titleUpstreamOverrides: parseTitleUpstreamOverrides(parsed.FA_TITLE_UPSTREAM_OVERRIDES),
    seedAdmin,
    seedPlayer,
    devExposeVerifyToken:
      parsed.NODE_ENV !== "production" && parsed.FA_DEV_EXPOSE_VERIFY_TOKEN === "true",
    rateLimitEnabled: parsed.FA_RATE_LIMIT_ENABLED !== "false",
    smtp,
  };
}
