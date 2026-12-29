import { z } from "zod";
import { TitleSlugSchema } from "./glossary.js";

export const HealthCheckStateSchema = z.enum(["ok", "degraded", "error"]);
export type HealthCheckState = z.infer<typeof HealthCheckStateSchema>;

export const AdapterHealthResponseSchema = z.object({
  status: z.enum(["ok", "degraded"]),
  titleSlug: TitleSlugSchema,
  emulator: z.object({
    repo: z.string().url(),
    pinnedCommit: z.string().min(4),
  }),
  checks: z.record(z.string(), HealthCheckStateSchema),
  timestamp: z.string().datetime(),
});
export type AdapterHealthResponse = z.infer<typeof AdapterHealthResponseSchema>;
