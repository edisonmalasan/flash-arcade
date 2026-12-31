import { z } from "zod";
import {
  AndroidRunnerKindSchema,
  DeliveryChannelSchema,
  DesktopRunnerKindSchema,
  PlayerRoleSchema,
  TitleSlugSchema,
} from "./glossary.js";

export const DEFAULT_TRUSTED_EMAIL_DOMAINS = [
  "gmail.com",
  "googlemail.com",
  "outlook.com",
  "hotmail.com",
  "live.com",
  "yahoo.com",
  "icloud.com",
  "me.com",
  "proton.me",
  "protonmail.com",
] as const;

export function parseTrustedEmailDomains(csv?: string): string[] {
  if (!csv || !csv.trim()) {
    return [...DEFAULT_TRUSTED_EMAIL_DOMAINS];
  }
  return [
    ...new Set(
      csv
        .split(",")
        .map((domain) => domain.trim().toLowerCase())
        .filter(Boolean),
    ),
  ];
}

export function extractEmailDomain(email: string): string | null {
  const trimmed = email.trim().toLowerCase();
  const atIndex = trimmed.lastIndexOf("@");
  if (atIndex <= 0 || atIndex === trimmed.length - 1) return null;
  return trimmed.slice(atIndex + 1);
}

export function isTrustedEmailDomain(
  email: string,
  allowedDomains: readonly string[] = DEFAULT_TRUSTED_EMAIL_DOMAINS,
): boolean {
  const domain = extractEmailDomain(email);
  if (!domain) return false;
  return allowedDomains.some((allowed) => allowed.toLowerCase() === domain);
}

export const UsernameSchema = z
  .string()
  .trim()
  .min(3, "Username must be at least 3 characters.")
  .max(24, "Username must be at most 24 characters.")
  .regex(/^[a-zA-Z0-9_]+$/, "Username may only contain letters, numbers, and underscores.");

export const PasswordSchema = z
  .string()
  .min(8, "Password must be at least 8 characters.")
  .max(128, "Password must be at most 128 characters.");

export const SignupInputSchema = z.object({
  username: UsernameSchema,
  email: z.string().trim().email("Must be a valid email address."),
  password: PasswordSchema,
  turnstileToken: z.string().min(1, "Bot challenge token is required."),
});
export type SignupInput = z.infer<typeof SignupInputSchema>;

export const VerifyEmailInputSchema = z.object({
  token: z.string().min(16),
});
export type VerifyEmailInput = z.infer<typeof VerifyEmailInputSchema>;

export const LoginInputSchema = z.object({
  identifier: z.string().trim().min(3),
  password: z.string().min(1),
  clientMode: z.enum(["web", "desktop-launcher", "android-app"]).optional(),
});
export type LoginInput = z.infer<typeof LoginInputSchema>;

export const ResendVerificationInputSchema = LoginInputSchema.pick({ identifier: true });
export const ForgotPasswordInputSchema = LoginInputSchema.pick({ identifier: true });
export const ResetPasswordInputSchema = z.object({
  token: z.string().trim().min(16).max(256),
  newPassword: PasswordSchema,
});
export const ChangePasswordInputSchema = z.object({
  currentPassword: z.string().min(1).max(128),
  newPassword: PasswordSchema,
});
export type ResendVerificationInput = z.infer<typeof ResendVerificationInputSchema>;
export type ForgotPasswordInput = z.infer<typeof ForgotPasswordInputSchema>;
export type ResetPasswordInput = z.infer<typeof ResetPasswordInputSchema>;
export type ChangePasswordInput = z.infer<typeof ChangePasswordInputSchema>;

export const SetPlayerRoleInputSchema = z.object({ role: PlayerRoleSchema });
export type SetPlayerRoleInput = z.infer<typeof SetPlayerRoleInputSchema>;

export const AdminAuditLogRecordSchema = z.object({
  id: z.string().uuid(),
  actorPlayerId: z.string().uuid().nullable(),
  actorUsername: z.string().nullable(),
  action: z.string(),
  targetType: z.string(),
  targetId: z.string(),
  metadata: z.record(z.string(), z.unknown()),
  createdAt: z.string(),
});
export type AdminAuditLogRecord = z.infer<typeof AdminAuditLogRecordSchema>;

export const PlayerPublicSchema = z.object({
  id: z.string().uuid(),
  username: z.string(),
  email: z.string().email(),
  emailVerified: z.boolean(),
  role: PlayerRoleSchema,
  banned: z.boolean(),
  createdAt: z.string(),
});
export type PlayerPublic = z.infer<typeof PlayerPublicSchema>;

export const LaunchRequestSchema = z.object({
  channel: DeliveryChannelSchema.default("Web"),
});
export type LaunchRequest = z.infer<typeof LaunchRequestSchema>;

export const LaunchResponseSchema = z.object({
  titleSlug: TitleSlugSchema,
  channel: DeliveryChannelSchema,
  ticket: z.string().min(16),
  expiresAt: z.string(),
  launchUrl: z.string().min(1),
  titleOrigin: z.string().url(),
  desktopRunner: DesktopRunnerKindSchema.optional(),
  androidRunner: AndroidRunnerKindSchema.optional(),
});
export type LaunchResponse = z.infer<typeof LaunchResponseSchema>;

export const RedeemTicketQuerySchema = z.object({
  ticket: z.string().min(16),
  title: TitleSlugSchema.optional(),
  mode: z.enum(["redirect", "json"]).default("redirect"),
});
export type RedeemTicketQuery = z.infer<typeof RedeemTicketQuerySchema>;

export const PublicAppDownloadSchema = z.object({
  available: z.boolean(),
  filename: z.string(),
  version: z.string(),
  url: z.string().nullable(),
  sha256: z.string().nullable(),
  notes: z.string(),
});
export type PublicAppDownload = z.infer<typeof PublicAppDownloadSchema>;

export const PublicConfigResponseSchema = z.object({
  domain: z.string(),
  publicUrl: z.string(),
  playSubdomainSuffix: z.string(),
  turnstileSiteKey: z.string().nullable(),
  downloads: z.object({
    windows: PublicAppDownloadSchema,
    android: PublicAppDownloadSchema,
    androidAirRunners: z.record(z.string(), PublicAppDownloadSchema),
  }),
});
export type PublicConfigResponse = z.infer<typeof PublicConfigResponseSchema>;
