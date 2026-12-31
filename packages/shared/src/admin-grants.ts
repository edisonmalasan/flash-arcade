import { z } from "zod";
import { TitleSlugSchema } from "./glossary.js";

export const GrantResourceKindSchema = z.enum([
  "currency",
  "energy",
  "tokens",
  "consumable",
  "item",
  "stat",
]);
export type GrantResourceKind = z.infer<typeof GrantResourceKindSchema>;

export const GrantResourceModeSchema = z.enum(["add", "set"]);
export type GrantResourceMode = z.infer<typeof GrantResourceModeSchema>;

export const ActiveSessionGrantPolicySchema = z.enum([
  "revoke_before_grant",
  "reject_if_active",
  "safe_live_merge",
]);
export type ActiveSessionGrantPolicy = z.infer<typeof ActiveSessionGrantPolicySchema>;

export const TitleGrantResourceSchema = z
  .object({
    key: z
      .string()
      .min(2)
      .max(64)
      .regex(/^[a-z][a-z0-9_.-]*$/, "Resource key must be lowercase identifier"),
    label: z.string().min(1).max(80),
    kind: GrantResourceKindSchema,
    mode: GrantResourceModeSchema.default("add"),
    minAmount: z.number().int().min(1).default(1),
    maxAmount: z.number().int().min(1),
    maxTotalBalance: z.number().int().min(1).optional(),
    requiresItemId: z.boolean().default(false),
    allowedItemIds: z.array(z.string().min(1).max(120)).optional(),
    requiresCharacterId: z.boolean().default(false),
    description: z.string().min(1).max(280),
  })
  .refine((val) => val.maxAmount >= val.minAmount, {
    message: "maxAmount must be greater than or equal to minAmount",
    path: ["maxAmount"],
  })
  .refine(
    (val) =>
      !val.allowedItemIds ||
      val.allowedItemIds.length === 0 ||
      val.requiresItemId,
    {
      message: "allowedItemIds requires requiresItemId: true",
      path: ["allowedItemIds"],
    },
  );
export type TitleGrantResource = z.infer<typeof TitleGrantResourceSchema>;

export const TitleAdminGrantsConfigSchema = z.object({
  supported: z.boolean().default(false),
  endpoint: z
    .string()
    .regex(/^\/_fa\/internal\/[a-z0-9/_-]+$/, "Endpoint must live under /_fa/internal/")
    .default("/_fa/internal/admin-grant"),
  activeSessionPolicy: ActiveSessionGrantPolicySchema.default("revoke_before_grant"),
  requiresCharacterId: z.boolean().default(false),
  resources: z.array(TitleGrantResourceSchema).default([]),
  excludedFields: z.array(z.string().min(1).max(80)).default([]),
  safetyNotes: z.string().min(1).max(600).optional(),
});
export type TitleAdminGrantsConfig = z.infer<typeof TitleAdminGrantsConfigSchema>;

export const AdminGrantRequestInputSchema = z.object({
  targetPlayerId: z.string().uuid(),
  titleSlug: TitleSlugSchema,
  resourceKey: z
    .string()
    .min(2)
    .max(64)
    .regex(/^[a-z][a-z0-9_.-]*$/),
  amount: z.number().int().min(1),
  itemId: z.string().trim().min(1).max(120).nullable().optional(),
  characterId: z.string().trim().min(1).max(120).nullable().optional(),
  reason: z.string().trim().min(3).max(280),
});
export type AdminGrantRequestInput = z.infer<typeof AdminGrantRequestInputSchema>;

export const AdminGrantOutcomeSchema = z.enum(["succeeded", "rejected", "failed"]);
export type AdminGrantOutcome = z.infer<typeof AdminGrantOutcomeSchema>;

export const AdminGrantAuditRecordSchema = z.object({
  id: z.string().uuid(),
  adminPlayerId: z.string().uuid(),
  adminUsername: z.string(),
  targetPlayerId: z.string().uuid(),
  targetUsername: z.string(),
  titleSlug: TitleSlugSchema,
  resourceKey: z.string(),
  amount: z.number().int(),
  itemId: z.string().nullable(),
  characterId: z.string().nullable(),
  reason: z.string(),
  outcome: AdminGrantOutcomeSchema,
  outcomeCode: z.string().nullable(),
  outcomeMessage: z.string().nullable(),
  beforeBalance: z.number().nullable(),
  afterBalance: z.number().nullable(),
  activeSessionRevoked: z.boolean(),
  createdAt: z.string(),
});
export type AdminGrantAuditRecord = z.infer<typeof AdminGrantAuditRecordSchema>;

export const InternalAdminGrantRequestSchema = z.object({
  grantId: z.string().uuid(),
  titleSlug: TitleSlugSchema,
  targetPlayerId: z.string().uuid(),
  adminPlayerId: z.string().uuid(),
  resourceKey: z.string().min(2).max(64),
  amount: z.number().int().min(1),
  itemId: z.string().nullable().optional(),
  characterId: z.string().nullable().optional(),
  reason: z.string().min(3).max(280),
});
export type InternalAdminGrantRequest = z.infer<typeof InternalAdminGrantRequestSchema>;

export const InternalAdminGrantResponseSchema = z.discriminatedUnion("ok", [
  z.object({
    ok: z.literal(true),
    grantId: z.string().uuid(),
    idempotentReplay: z.boolean().default(false),
    titleSlug: TitleSlugSchema,
    targetPlayerId: z.string().uuid(),
    resourceKey: z.string(),
    amountApplied: z.number().int().nonnegative(),
    itemId: z.string().nullable().optional(),
    characterId: z.string().nullable().optional(),
    beforeBalance: z.number().nullable().optional(),
    afterBalance: z.number().nullable().optional(),
    message: z.string().optional(),
  }),
  z.object({
    ok: z.literal(false),
    code: z.string().min(1),
    message: z.string().min(1),
  }),
]);
export type InternalAdminGrantResponse = z.infer<typeof InternalAdminGrantResponseSchema>;

export const ADMIN_GRANT_HEADERS = {
  grantId: "x-fa-admin-grant-id",
  adminActorId: "x-fa-admin-actor-id",
  titleSlug: "x-fa-title-slug",
  timestamp: "x-fa-timestamp",
  signature: "x-fa-signature",
} as const;

export type SignedAdminGrantHeaders = {
  "X-FA-Admin-Grant-Id": string;
  "X-FA-Admin-Actor-Id": string;
  "X-FA-Title-Slug": string;
  "X-FA-Timestamp": string;
  "X-FA-Signature": string;
};

export function buildCanonicalAdminGrantPayload(params: {
  timestamp: string;
  titleSlug: string;
  grantId: string;
  adminPlayerId: string;
  targetPlayerId: string;
  resourceKey: string;
  amount: number | string;
  itemId?: string | null;
  characterId?: string | null;
}): string {
  return [
    "admin-grant",
    params.timestamp,
    params.titleSlug,
    params.grantId,
    params.adminPlayerId,
    params.targetPlayerId,
    params.resourceKey,
    String(params.amount),
    params.itemId ?? "",
    params.characterId ?? "",
  ].join(".");
}
