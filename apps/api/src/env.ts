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
}

export function loadConfig(rawEnv: Record<string, string | undefined> = process.env): AppConfig {
  const parsed = EnvSchema.parse(rawEnv);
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
  };
}
