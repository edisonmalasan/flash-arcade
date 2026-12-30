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
  FA_TURNSTILE_SECRET_KEY: z.string().default("dev-bypass"),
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
  FA_DEV_EXPOSE_VERIFY_TOKEN: z.enum(["true", "false"]).optional(),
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
  turnstileSecretKey: string;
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
  devExposeVerifyToken: boolean;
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
    turnstileSecretKey: parsed.FA_TURNSTILE_SECRET_KEY,
    storageBackend: parsed.FA_STORAGE_BACKEND,
    databaseUrl: parsed.DATABASE_URL,
    redisUrl: parsed.REDIS_URL,
    healthPollIntervalMs: parsed.FA_HEALTH_POLL_INTERVAL_MS,
    healthFailureThreshold: parsed.FA_HEALTH_FAILURE_THRESHOLD,
    titlesDir: parsed.FA_TITLES_DIR,
    titleUpstreamOverrides: parseTitleUpstreamOverrides(parsed.FA_TITLE_UPSTREAM_OVERRIDES),
    seedAdmin,
    devExposeVerifyToken:
      parsed.NODE_ENV !== "production" && parsed.FA_DEV_EXPOSE_VERIFY_TOKEN === "true",
  };
}
