import type {
  CatalogTitleSummary,
  DeliveryChannel,
  FriendsOverview,
  LaunchResponse,
  PlayerPublic,
} from "@flash-arcade/shared";

export interface HubHealthResponse {
  status: string;
  service: string;
  storageBackend?: string;
  timestamp: string;
}

export interface CompanionRuntimeDownload {
  titleSlug: string;
  packageName: string;
  version: string;
  downloadUrl: string;
  sha256: string;
  sizeBytes?: number;
}

export interface PublicHubConfig {
  hubName?: string;
  playSubdomainSuffix?: string;
  turnstileSiteKey?: string;
  androidApkUrl?: string;
  androidApkSha256?: string;
  airCompanions?: Record<string, CompanionRuntimeDownload>;
}

export class AndroidApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

export const HUB_URL_STORAGE_KEY = "fa_android_hub_url";
export const SESSION_TOKEN_STORAGE_KEY = "fa_android_session_token";

export function getDefaultHubUrl(): string {
  const fromEnv =
    typeof import.meta !== "undefined" && import.meta.env
      ? (import.meta.env.VITE_FA_HUB_URL as string | undefined)
      : undefined;
  return normalizeHubUrl(fromEnv || "http://localhost:8080");
}

export function normalizeHubUrl(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, "");
  if (!trimmed) return "http://localhost:8080";
  return trimmed;
}

function safeStorageGet(key: string): string | null {
  try {
    return typeof localStorage !== "undefined" ? localStorage.getItem(key) : null;
  } catch {
    return null;
  }
}

function safeStorageSet(key: string, value: string | null): void {
  try {
    if (typeof localStorage === "undefined") return;
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    // Ignore storage quota or private browsing errors
  }
}

export function readStoredHubUrl(): string {
  const stored = safeStorageGet(HUB_URL_STORAGE_KEY);
  return stored ? normalizeHubUrl(stored) : getDefaultHubUrl();
}

export function writeStoredHubUrl(url: string): string {
  const normalized = normalizeHubUrl(url);
  safeStorageSet(HUB_URL_STORAGE_KEY, normalized);
  return normalized;
}

export function readStoredSessionToken(): string | null {
  return safeStorageGet(SESSION_TOKEN_STORAGE_KEY);
}

export function writeStoredSessionToken(token: string | null): void {
  safeStorageSet(SESSION_TOKEN_STORAGE_KEY, token);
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
    throw new AndroidApiError(
      res.status,
      errObj?.code ?? "REQUEST_FAILED",
      errObj?.message ?? `Request failed with HTTP ${res.status}`,
    );
  }

  return payload as T;
}

export interface AndroidApiClient {
  getHubUrl(): string;
  setHubUrl(url: string): string;
  getSessionToken(): string | null;
  clearSession(): void;
  health(): Promise<HubHealthResponse>;
  getPublicConfig(): Promise<PublicHubConfig>;
  signup(payload: {
    username: string;
    email: string;
    password: string;
    turnstileToken: string;
  }): Promise<{
    player: PlayerPublic;
    verificationSent: true;
    devVerificationToken?: string;
  }>;
  verifyEmail(token: string): Promise<{ player: PlayerPublic }>;
  login(
    identifier: string,
    password: string,
  ): Promise<{ player: PlayerPublic; sessionToken?: string }>;
  logout(): Promise<{ ok: true }>;
  me(): Promise<{ player: PlayerPublic }>;
  listTitles(): Promise<{ titles: CatalogTitleSummary[] }>;
  getFriends(): Promise<FriendsOverview>;
  sendFriendRequest(targetUsername: string): Promise<{ request: unknown }>;
  respondFriendRequest(requestId: string, action: "accept" | "decline"): Promise<{ request: unknown }>;
  removeFriend(friendId: string): Promise<{ ok: true }>;
  launchTitle(slug: string, channel?: DeliveryChannel): Promise<LaunchResponse>;
  revokeOwnTitleSession(slug: string): Promise<{ ok: true; titleSlug: string; revoked: boolean }>;
  resetGameSave(slug: string): Promise<{ titleSlug: string; resetApproved: true; nextAllowedResetAt: string }>;
}

export function createAndroidApi(
  initialHubUrl?: string,
  fetchImpl: typeof fetch = fetch,
): AndroidApiClient {
  let hubUrl = initialHubUrl ? normalizeHubUrl(initialHubUrl) : readStoredHubUrl();
  let sessionToken: string | null = readStoredSessionToken();

  return {
    getHubUrl: () => hubUrl,
    setHubUrl: (url: string) => {
      hubUrl = writeStoredHubUrl(url);
      return hubUrl;
    },
    getSessionToken: () => sessionToken,
    clearSession: () => {
      sessionToken = null;
      writeStoredSessionToken(null);
    },
    health: () =>
      requestJson<HubHealthResponse>(hubUrl, "/api/health", { method: "GET" }, fetchImpl),
    getPublicConfig: async () => {
      try {
        const raw = await requestJson<
          PublicHubConfig & {
            domain?: string;
            downloads?: {
              android?: { url?: string | null; sha256?: string | null };
              androidAirRunners?: Record<
                string,
                { filename?: string; version?: string; url?: string | null; sha256?: string | null }
              >;
            };
          }
        >(hubUrl, "/api/config/public", { method: "GET" }, fetchImpl);
        const mappedCompanions: Record<string, CompanionRuntimeDownload> = {
          ...(raw.airCompanions ?? {}),
        };
        if (raw.downloads?.androidAirRunners) {
          for (const [slug, item] of Object.entries(raw.downloads.androidAirRunners)) {
            if (item?.url && !mappedCompanions[slug]) {
              mappedCompanions[slug] = {
                titleSlug: slug,
                packageName:
                  slug === "ninja-saga"
                    ? "org.flasharcade.air.ninjasaga"
                    : slug === "backyard-monsters"
                      ? "org.flasharcade.air.bym"
                      : `org.flasharcade.air.${slug.replace(/[^a-z0-9]/gi, "")}`,
                version: item.version ?? "0.1.0",
                downloadUrl: item.url,
                sha256: item.sha256 ?? "",
              };
            }
          }
        }
        return {
          ...raw,
          turnstileSiteKey: raw.turnstileSiteKey ?? undefined,
          androidApkUrl: raw.androidApkUrl ?? raw.downloads?.android?.url ?? undefined,
          androidApkSha256: raw.androidApkSha256 ?? raw.downloads?.android?.sha256 ?? undefined,
          ...(Object.keys(mappedCompanions).length > 0 ? { airCompanions: mappedCompanions } : {}),
        };
      } catch (err) {
        if (err instanceof AndroidApiError && err.status === 404) {
          return {};
        }
        return {};
      }
    },
    signup: (payload) =>
      requestJson(
        hubUrl,
        "/api/auth/signup",
        {
          method: "POST",
          body: JSON.stringify(payload),
        },
        fetchImpl,
      ),
    verifyEmail: (token) =>
      requestJson(
        hubUrl,
        "/api/auth/verify-email",
        {
          method: "POST",
          body: JSON.stringify({ token }),
        },
        fetchImpl,
      ),
    login: async (identifier, password) => {
      const res = await requestJson<{ player: PlayerPublic; sessionToken?: string }>(
        hubUrl,
        "/api/auth/login",
        {
          method: "POST",
          headers: {
            "x-fa-client-mode": "android-app",
          },
          body: JSON.stringify({
            identifier,
            password,
            clientMode: "android-app",
          }),
        },
        fetchImpl,
      );
      if (res.sessionToken) {
        sessionToken = res.sessionToken;
        writeStoredSessionToken(res.sessionToken);
      }
      return res;
    },
    logout: async () => {
      try {
        return await requestJson<{ ok: true }>(
          hubUrl,
          "/api/auth/logout",
          { method: "POST", body: "{}" },
          fetchImpl,
          sessionToken,
        );
      } finally {
        sessionToken = null;
        writeStoredSessionToken(null);
      }
    },
    me: () =>
      requestJson<{ player: PlayerPublic }>(
        hubUrl,
        "/api/auth/me",
        { method: "GET" },
        fetchImpl,
        sessionToken,
      ),
    listTitles: () =>
      requestJson<{ titles: CatalogTitleSummary[] }>(
        hubUrl,
        "/api/titles",
        { method: "GET" },
        fetchImpl,
        sessionToken,
      ),
    getFriends: () =>
      requestJson<FriendsOverview>(
        hubUrl,
        "/api/friends",
        { method: "GET" },
        fetchImpl,
        sessionToken,
      ),
    sendFriendRequest: (targetUsername) =>
      requestJson(
        hubUrl,
        "/api/friends/requests",
        {
          method: "POST",
          body: JSON.stringify({ targetUsername }),
        },
        fetchImpl,
        sessionToken,
      ),
    respondFriendRequest: (requestId, action) =>
      requestJson(
        hubUrl,
        `/api/friends/requests/${encodeURIComponent(requestId)}/${action}`,
        { method: "POST", body: "{}" },
        fetchImpl,
        sessionToken,
      ),
    removeFriend: (friendId) =>
      requestJson(
        hubUrl,
        `/api/friends/${encodeURIComponent(friendId)}`,
        { method: "DELETE" },
        fetchImpl,
        sessionToken,
      ),
    revokeOwnTitleSession: (slug) =>
      requestJson(
        hubUrl,
        `/api/titles/${encodeURIComponent(slug)}/session/revoke`,
        { method: "POST", body: "{}", signal: AbortSignal.timeout(5000) },
        fetchImpl,
        sessionToken,
      ),
    resetGameSave: (slug) =>
      requestJson(
        hubUrl,
        `/api/titles/${encodeURIComponent(slug)}/save/reset`,
        { method: "POST", body: JSON.stringify({ confirmed: true }) },
        fetchImpl,
        sessionToken,
      ),
    launchTitle: (slug, channel = "Android") =>
      requestJson<LaunchResponse>(
        hubUrl,
        `/api/titles/${encodeURIComponent(slug)}/launch`,
        {
          method: "POST",
          body: JSON.stringify({ channel }),
        },
        fetchImpl,
        sessionToken,
      ),
  };
}
