import { z } from "zod";
import { DesktopRunnerKindSchema, TitleSlugSchema } from "./glossary.js";

export const LAUNCHER_PROTOCOL = "flasharcade:";

export const ANDROID_AIR_PACKAGES: Record<string, string> = {
  "ninja-saga": "org.flasharcade.air.ninjasaga",
  "backyard-monsters": "org.flasharcade.air.bym",
};

export interface LauncherDeepLinkPayload {
  titleSlug: string;
  ticket: string;
  origin: string;
  runner: z.infer<typeof DesktopRunnerKindSchema>;
}

export interface AndroidDeepLinkPayload {
  titleSlug: string;
  ticket: string;
  origin: string;
  packageName?: string;
}

export function buildLauncherDeepLink(payload: LauncherDeepLinkPayload): string {
  const params = new URLSearchParams({
    title: payload.titleSlug,
    ticket: payload.ticket,
    origin: payload.origin,
    runner: payload.runner,
  });
  return `${LAUNCHER_PROTOCOL}//launch?${params.toString()}`;
}

export function buildAndroidAirDeepLink(payload: AndroidDeepLinkPayload): string {
  const packageName =
    payload.packageName ??
    ANDROID_AIR_PACKAGES[payload.titleSlug] ??
    `org.flasharcade.air.${payload.titleSlug.replace(/[^a-z0-9]/gi, "")}`;
  const params = new URLSearchParams({
    title: payload.titleSlug,
    ticket: payload.ticket,
    origin: payload.origin,
    runner: "adobe-air-android",
    pkg: packageName,
  });
  return `${LAUNCHER_PROTOCOL}//launch?${params.toString()}`;
}

export function parseLauncherDeepLink(rawUrl: string): LauncherDeepLinkPayload {
  const url = new URL(rawUrl);
  if (url.protocol !== LAUNCHER_PROTOCOL || url.hostname !== "launch") {
    throw new Error("Invalid Flash Arcade deep link protocol or host.");
  }
  const titleSlug = TitleSlugSchema.parse(url.searchParams.get("title"));
  const ticket = z.string().min(16).parse(url.searchParams.get("ticket"));
  const origin = z.string().url().parse(url.searchParams.get("origin"));
  const runner = DesktopRunnerKindSchema.parse(url.searchParams.get("runner"));

  return { titleSlug, ticket, origin, runner };
}

export function isAllowedPlayOrigin(
  candidateUrl: string,
  playSubdomainSuffix: string,
): boolean {
  try {
    const parsed = new URL(candidateUrl);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
      return false;
    }
    const host = parsed.hostname.toLowerCase();
    const suffix = `.${playSubdomainSuffix.toLowerCase().replace(/^\./, "")}`;
    if (!host.endsWith(suffix)) return false;
    const label = host.slice(0, host.length - suffix.length);
    return /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(label);
  } catch {
    return false;
  }
}

export const RuntimeArtifactSchema = z.object({
  runner: DesktopRunnerKindSchema.exclude(["none"]),
  version: z.string().min(1),
  platform: z.enum(["win32-x64"]),
  downloadUrl: z.string().url(),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
  sizeBytes: z.number().int().positive(),
  executableRelativePath: z.string().min(1),
});
export type RuntimeArtifact = z.infer<typeof RuntimeArtifactSchema>;

export const RuntimeManifestSchema = z.object({
  schemaVersion: z.literal(1),
  publishedAt: z.string().datetime(),
  artifacts: z.array(RuntimeArtifactSchema).min(1),
});
export type RuntimeManifest = z.infer<typeof RuntimeManifestSchema>;
