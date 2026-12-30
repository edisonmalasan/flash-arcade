import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import {
  DEFAULT_TITLE_CATALOG,
  TitleManifestSchema,
  type CatalogTitleSummary,
  type TitleAvailability,
  type TitleManifest,
} from "@flash-arcade/shared";
import type { AppConfig } from "../env.js";
import type { CoreDataStore, EphemeralStore } from "../stores/interfaces.js";

export interface ResolvedTitleEntry {
  summary: CatalogTitleSummary;
  manifest: TitleManifest | null;
}

export function discoverTitleManifests(titlesDir: string): Map<string, TitleManifest> {
  const discovered = new Map<string, TitleManifest>();
  if (!existsSync(titlesDir)) return discovered;

  for (const dirent of readdirSync(titlesDir, { withFileTypes: true })) {
    if (!dirent.isDirectory()) continue;
    const manifestPath = path.join(titlesDir, dirent.name, "title.manifest.json");
    if (!existsSync(manifestPath)) continue;
    const raw = JSON.parse(readFileSync(manifestPath, "utf8")) as unknown;
    const parsed = TitleManifestSchema.parse(raw);
    discovered.set(parsed.slug, parsed);
  }
  return discovered;
}

export class CatalogService {
  private manifests: Map<string, TitleManifest>;

  constructor(
    private readonly config: AppConfig,
    private readonly dataStore: CoreDataStore,
    private readonly ephemeralStore: EphemeralStore,
    initialManifests?: Map<string, TitleManifest>,
  ) {
    const titlesDir =
      config.titlesDir ?? path.resolve(process.cwd(), "titles");
    this.manifests = initialManifests ?? discoverTitleManifests(titlesDir);
  }

  reloadManifests(titlesDir?: string): void {
    const dir = titlesDir ?? this.config.titlesDir ?? path.resolve(process.cwd(), "titles");
    this.manifests = discoverTitleManifests(dir);
  }

  getManifest(slug: string): TitleManifest | null {
    return this.manifests.get(slug) ?? null;
  }

  listManifests(): TitleManifest[] {
    return [...this.manifests.values()];
  }

  async getTitle(slug: string): Promise<ResolvedTitleEntry | null> {
    const seed = DEFAULT_TITLE_CATALOG.find((entry) => entry.slug === slug);
    const manifest = this.manifests.get(slug) ?? null;
    if (!seed && !manifest) return null;

    const desiredOverride = await this.dataStore.getDesiredTitleAvailability(slug);
    const desiredAvailability: TitleAvailability =
      desiredOverride ?? (seed ? seed.defaultAvailability : "Online");

    const health = await this.ephemeralStore.getTitleHealth(slug);
    const integrated = manifest !== null;

    let effectiveAvailability: TitleAvailability = desiredAvailability;
    let healthStatus: CatalogTitleSummary["healthStatus"] = integrated
      ? (health?.status ?? "unknown")
      : "unintegrated";

    if (desiredAvailability === "Online") {
      if (
        health &&
        health.status === "degraded" &&
        health.consecutiveFailures >= this.config.healthFailureThreshold
      ) {
        effectiveAvailability = "Offline";
      }
    }

    const summary: CatalogTitleSummary = {
      slug,
      name: manifest?.name ?? seed!.name,
      tier: manifest?.tier ?? seed!.tier,
      wave: manifest?.wave ?? seed!.wave,
      description: seed?.description ?? `${manifest!.name} preserved on Flash Arcade.`,
      upstreamRepo: manifest?.upstream.repo ?? seed!.upstreamRepo,
      license: manifest?.upstream.license ?? seed!.license,
      clientRuntimes: manifest?.runtime.clientRuntimes ?? [...seed!.clientRuntimes],
      deliveryChannels: manifest?.runtime.deliveryChannels ?? [...seed!.deliveryChannels],
      desktopRunner: manifest?.runtime.desktopRunner ?? seed!.desktopRunner,
      androidRunner: manifest?.runtime.androidRunner ?? seed!.androidRunner,
      socialProjectionMode: manifest?.social.projectionMode ?? seed!.socialProjectionMode,
      desiredAvailability,
      effectiveAvailability,
      integrated,
      healthStatus,
      lastHealthCheckAt: health?.lastCheckedAt ?? null,
      adminGrantsSupported: Boolean(manifest?.adminGrants?.supported),
    };

    return { summary, manifest };
  }

  async listTitles(): Promise<CatalogTitleSummary[]> {
    const slugs = new Set<string>(DEFAULT_TITLE_CATALOG.map((entry) => entry.slug));
    for (const slug of this.manifests.keys()) slugs.add(slug);

    const results: CatalogTitleSummary[] = [];
    for (const slug of slugs) {
      const resolved = await this.getTitle(slug);
      if (resolved) results.push(resolved.summary);
    }
    return results;
  }

  async setDesiredAvailability(
    slug: string,
    availability: TitleAvailability,
    actorPlayerId: string,
    reason?: string,
  ): Promise<CatalogTitleSummary | null> {
    const existing = await this.getTitle(slug);
    if (!existing) return null;
    await this.dataStore.setDesiredTitleAvailability(slug, availability, actorPlayerId, reason);
    const refreshed = await this.getTitle(slug);
    return refreshed?.summary ?? null;
  }
}
