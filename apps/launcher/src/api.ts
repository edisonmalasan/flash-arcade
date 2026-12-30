import type {
  CatalogTitleSummary,
  LaunchResponse,
  PlayerPublic,
} from "@flash-arcade/shared";

export interface HubHealthResponse {
  status: string;
  service: string;
  storageBackend?: string;
  timestamp: string;
}

export class LauncherApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

export function normalizeHubUrl(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, "");
  if (!trimmed) return "http://localhost:8080";
  return trimmed;
}

async function requestJson<T>(
  hubUrl: string,
  path: string,
  init: RequestInit = {},
  fetchImpl: typeof fetch = fetch,
): Promise<T> {
  const hasBody = init.body !== undefined && init.body !== null;
  const headers: Record<string, string> = {
    ...(hasBody ? { "content-type": "application/json" } : {}),
    ...(init.headers as Record<string, string> | undefined),
  };
  const res = await fetchImpl(`${normalizeHubUrl(hubUrl)}${path}`, {
    ...init,
    credentials: "include",
    headers,
  });
  let payload: unknown = null;
  try {
    payload = await res.json();
  } catch {
    payload = null;
  }
  if (!res.ok) {
    const errObj =
      payload && typeof payload === "object" && "error" in payload
        ? (payload as { error?: { code?: string; message?: string } }).error
        : undefined;
    throw new LauncherApiError(
      res.status,
      errObj?.code ?? "REQUEST_FAILED",
      errObj?.message ?? `Request failed with HTTP ${res.status}`,
    );
  }
  return payload as T;
}

export function createLauncherApi(hubUrl: string, fetchImpl: typeof fetch = fetch) {
  return {
    health: () => requestJson<HubHealthResponse>(hubUrl, "/api/health", { method: "GET" }, fetchImpl),
    me: () => requestJson<{ player: PlayerPublic }>(hubUrl, "/api/auth/me", { method: "GET" }, fetchImpl),
    login: (identifier: string, password: string) =>
      requestJson<{ player: PlayerPublic }>(
        hubUrl,
        "/api/auth/login",
        {
          method: "POST",
          body: JSON.stringify({ identifier, password }),
        },
        fetchImpl,
      ),
    logout: () => requestJson<{ ok: true }>(hubUrl, "/api/auth/logout", { method: "POST" }, fetchImpl),
    listTitles: () =>
      requestJson<{ titles: CatalogTitleSummary[] }>(hubUrl, "/api/titles", { method: "GET" }, fetchImpl),
    issueDesktopLaunch: (slug: string) =>
      requestJson<LaunchResponse>(
        hubUrl,
        `/api/titles/${encodeURIComponent(slug)}/launch`,
        {
          method: "POST",
          body: JSON.stringify({ channel: "Desktop" }),
        },
        fetchImpl,
      ),
  };
}

interface TauriInternals {
  invoke?: <T>(cmd: string, args?: Record<string, unknown>) => Promise<T>;
}

export function isTauriNativeHost(): boolean {
  return typeof window !== "undefined" && Boolean((window as unknown as { __TAURI_INTERNALS__?: TauriInternals }).__TAURI_INTERNALS__?.invoke);
}

export async function invokeTauriCommand<T>(
  cmd: string,
  args: Record<string, unknown> = {},
): Promise<T | null> {
  if (!isTauriNativeHost()) return null;
  const internals = (window as unknown as { __TAURI_INTERNALS__?: TauriInternals }).__TAURI_INTERNALS__;
  if (!internals?.invoke) return null;
  return internals.invoke<T>(cmd, args);
}
