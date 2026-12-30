import { AdapterHealthResponseSchema } from "@flash-arcade/shared";
import { resolveTitleUpstreamBaseUrl, type AppConfig } from "../env.js";
import type { EphemeralStore } from "../stores/interfaces.js";
import type { CatalogService } from "./catalog.js";

export type HealthFetcher = (url: string, init?: RequestInit) => Promise<Response>;

export class HealthPollerService {
  private timer: NodeJS.Timeout | null = null;

  constructor(
    private readonly config: AppConfig,
    private readonly catalog: CatalogService,
    private readonly ephemeralStore: EphemeralStore,
    private readonly fetcher: HealthFetcher = fetch,
  ) {}

  async pollTitle(slug: string): Promise<void> {
    const resolved = await this.catalog.getTitle(slug);
    if (!resolved || !resolved.manifest) return;
    if (resolved.summary.desiredAvailability !== "Online") return;

    const { internalHost, internalPort, healthPath } = resolved.manifest.service;
    const baseUrl = resolveTitleUpstreamBaseUrl(this.config, slug, internalHost, internalPort);
    const url = `${baseUrl}${healthPath}`;
    const prev = await this.ephemeralStore.getTitleHealth(slug);
    const nowIso = new Date().toISOString();

    try {
      const response = await this.fetcher(url, {
        method: "GET",
        signal: AbortSignal.timeout(4000),
      });
      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }
      const body = (await response.json()) as unknown;
      const parsed = AdapterHealthResponseSchema.parse(body);
      if (parsed.titleSlug !== slug || parsed.status !== "ok") {
        throw new Error(`Unhealthy adapter status '${parsed.status}'`);
      }

      await this.ephemeralStore.setTitleHealth(slug, {
        status: "ok",
        consecutiveFailures: 0,
        lastCheckedAt: nowIso,
        lastError: null,
      });
    } catch (err) {
      const failures = (prev?.consecutiveFailures ?? 0) + 1;
      await this.ephemeralStore.setTitleHealth(slug, {
        status: "degraded",
        consecutiveFailures: failures,
        lastCheckedAt: nowIso,
        lastError: err instanceof Error ? err.message : String(err),
      });
    }
  }

  async pollAll(): Promise<void> {
    const manifests = this.catalog.listManifests();
    await Promise.all(manifests.map((m) => this.pollTitle(m.slug)));
  }

  start(): void {
    if (this.timer) return;
    void this.pollAll().catch((err) => {
      console.error("[health-poller] Initial poll failed:", err);
    });
    this.timer = setInterval(() => {
      void this.pollAll().catch((err) => {
        console.error("[health-poller] Periodic poll failed:", err);
      });
    }, this.config.healthPollIntervalMs);
    this.timer.unref();
  }

  stop(): void {
    if (!this.timer) return;
    clearInterval(this.timer);
    this.timer = null;
  }
}
