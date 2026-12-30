import { z } from "zod";

export const PlayerRoleSchema = z.enum(["Player", "Moderator", "Admin"]);
export type PlayerRole = z.infer<typeof PlayerRoleSchema>;

export const TitleAvailabilitySchema = z.enum([
  "Online",
  "Maintenance",
  "Offline",
]);
export type TitleAvailability = z.infer<typeof TitleAvailabilitySchema>;

export const DeliveryChannelSchema = z.enum(["Web", "Desktop", "Android"]);
export type DeliveryChannel = z.infer<typeof DeliveryChannelSchema>;

export const ClientRuntimeSchema = z.enum([
  "Ruffle WASM",
  "Flash Player 32",
  "Adobe AIR 51.1",
  "Native HTML5",
]);
export type ClientRuntime = z.infer<typeof ClientRuntimeSchema>;

export const DesktopRunnerKindSchema = z.enum([
  "none",
  "ppapi-kiosk",
  "flash-projector",
  "adobe-air",
]);
export type DesktopRunnerKind = z.infer<typeof DesktopRunnerKindSchema>;

export const AndroidRunnerKindSchema = z.enum([
  "none",
  "ruffle-webview",
  "adobe-air-android",
]);
export type AndroidRunnerKind = z.infer<typeof AndroidRunnerKindSchema>;

export const SocialProjectionModeSchema = z.enum([
  "friend_filtered",
  "solo_cloud_save",
]);
export type SocialProjectionMode = z.infer<typeof SocialProjectionModeSchema>;

export const PersistenceEngineSchema = z.enum([
  "sqlite-wal",
  "locked-atomic-json",
  "locked-binary-file",
  "postgresql",
  "mysql",
  "mongodb",
]);
export type PersistenceEngine = z.infer<typeof PersistenceEngineSchema>;

export const TitleSlugSchema = z
  .string()
  .min(2)
  .max(64)
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, "Slug must be lowercase kebab-case");
export type TitleSlug = z.infer<typeof TitleSlugSchema>;
