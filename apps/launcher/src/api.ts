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

const TOKEN_STORAGE_KEY = "fa_launcher_session_token";

function readStoredToken(): string | null {
  try {
    return typeof sessionStorage !== "undefined" ? sessionStorage.getItem(TOKEN_STORAGE_KEY) : null;
  } catch {
    return null;
  }
}

function writeStoredToken(token: string | null): void {
  try {
    if (typeof sessionStorage === "undefined") return;
    if (token) sessionStorage.setItem(TOKEN_STORAGE_KEY, token);
    else sessionStorage.removeItem(TOKEN_STORAGE_KEY);
  } catch {
    // ignore storage errors
  }
}

async function requestJson<T>(
  hubUrl: string,
  path: string,
  init: RequestInit = {},
  fetchImpl: typeof fetch = fetch,
  bearerToken: string | null = null,
): Promise<T> {
  const hasBody = init.body !== undefined && init.body !== null;
  const headers: Record<string, string> = {
    ...(hasBody ? { "content-type": "application/json" } : {}),
    ...(bearerToken ? { authorization: `Bearer ${bearerToken}` } : {}),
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
  let sessionToken: string | null = readStoredToken();

  return {
    health: () => requestJson<HubHealthResponse>(hubUrl, "/api/health", { method: "GET" }, fetchImpl),
    me: () =>
      requestJson<{ player: PlayerPublic }>(hubUrl, "/api/auth/me", { method: "GET" }, fetchImpl, sessionToken),
    login: async (identifier: string, password: string) => {
      const res = await requestJson<{ player: PlayerPublic; sessionToken?: string }>(
        hubUrl,
        "/api/auth/login",
        {
          method: "POST",
          headers: { "x-fa-client-mode": "desktop-launcher" },
          body: JSON.stringify({ identifier, password }),
        },
        fetchImpl,
      );
      if (res.sessionToken) {
        sessionToken = res.sessionToken;
        writeStoredToken(res.sessionToken);
      }
      return res;
    },
    logout: async () => {
      try {
        return await requestJson<{ ok: true }>(
          hubUrl,
          "/api/auth/logout",
          { method: "POST" },
          fetchImpl,
          sessionToken,
        );
      } finally {
        sessionToken = null;
        writeStoredToken(null);
      }
    },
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
        sessionToken,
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
