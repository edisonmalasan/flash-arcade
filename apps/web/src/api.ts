import type {
  AdminAuditLogRecord,
  AdminGrantAuditRecord,
  AdminGrantRequestInput,
  CatalogTitleSummary,
  DeliveryChannel,
  FriendsOverview,
  LaunchResponse,
  PlayerPublic,
  PlayerRole,
  TitleAdminGrantsConfig,
  TitleAvailability,
} from "@flash-arcade/shared";

export interface TitleGrantCapabilitiesResponse {
  titleSlug: string;
  titleName: string;
  integrated: boolean;
  adminGrants: TitleAdminGrantsConfig;
}

export interface PublicAppDownload {
  available: boolean;
  filename: string;
  version: string;
  url: string | null;
  sha256: string | null;
  notes: string;
}

export interface PublicConfigResponse {
  domain: string;
  publicUrl: string;
  playSubdomainSuffix: string;
  turnstileSiteKey: string | null;
  downloads: {
    windows: PublicAppDownload;
    android: PublicAppDownload;
    androidAirRunners: Record<string, PublicAppDownload>;
  };
}

interface HubOptions {
  baseUrl?: string;
  fetchImpl?: typeof fetch;
  clientMode?: "desktop-launcher" | "android-app";
  desktopSession?: {
    getToken(): string | null;
    setToken(token: string | null): void;
  };
}

export function createHubApi({ baseUrl = "", fetchImpl, desktopSession, clientMode }: HubOptions = {}) {
  async function apiRequest<T>(path: string, init?: RequestInit): Promise<T> {
    const token = desktopSession?.getToken();
    const res = await (fetchImpl ?? fetch)(baseUrl + path, {
      credentials: "include",
      ...init,
      ...(desktopSession && { redirect: "error" }),
      headers: {
        ...(init?.body != null ? { "content-type": "application/json" } : {}),
        ...(token && { authorization: `Bearer ${token}` }),
        ...init?.headers,
      },
    });
    const data = await res.json().catch(() => null);
    if (!res.ok) {
      if (res.status === 401 && token && token === desktopSession?.getToken()) desktopSession.setToken(null);
      throw new Error(data?.error?.message ?? `Request failed (${res.status})`);
    }
    if (!data || typeof data !== "object") throw new Error("The Web Hub returned an invalid response.");
    return data as T;
  }

  return {
    getPublicConfig: () => apiRequest<PublicConfigResponse>("/api/config/public"),
    health: () => apiRequest<{ status: string; service: string; storageBackend?: string }>("/api/health"),
    getTitles: () => apiRequest<{ titles: CatalogTitleSummary[] }>("/api/titles"),
    getMe: () => apiRequest<{ player: PlayerPublic }>("/api/auth/me"),
    signup: (payload: { username: string; email: string; password: string; turnstileToken: string }) =>
      apiRequest<{
        player: PlayerPublic;
        verificationSent: true;
        devVerificationToken?: string;
      }>("/api/auth/signup", {
        method: "POST",
        body: JSON.stringify(payload),
      }),
    verifyEmail: (token: string) =>
      apiRequest<{ player: PlayerPublic }>("/api/auth/verify-email", {
        method: "POST",
        body: JSON.stringify({ token }),
      }),
    resendVerification: (identifier: string) =>
      apiRequest<{ ok: true; verificationSent: true; devVerificationToken?: string }>(
        "/api/auth/resend-verification", { method: "POST", body: JSON.stringify({ identifier }) },
      ),
    forgotPassword: (identifier: string) =>
      apiRequest<{ ok: true; devResetToken?: string }>("/api/auth/forgot-password", {
        method: "POST", body: JSON.stringify({ identifier }),
      }),
    resetPassword: (token: string, newPassword: string) =>
      apiRequest<{ ok: true }>("/api/auth/reset-password", {
        method: "POST", body: JSON.stringify({ token, newPassword }),
      }),
    changePassword: (currentPassword: string, newPassword: string) =>
      apiRequest<{ ok: true }>("/api/auth/change-password", {
        method: "POST", body: JSON.stringify({ currentPassword, newPassword }),
      }),
    login: async (identifier: string, password: string) => {
      const { player, sessionToken } = await apiRequest<{ player: PlayerPublic; sessionToken?: string }>(
        "/api/auth/login",
        {
          method: "POST",
          body: JSON.stringify({
            identifier,
            password,
            clientMode,
          }),
        },
      );
      if (!player) throw new Error("The Web Hub didn’t return a Player.");
      desktopSession?.setToken(sessionToken ?? null);
      // Older Hubs only set a cookie. A webview may block it across origins.
      if (desktopSession && !sessionToken) {
        const restored = await apiRequest<{ player: PlayerPublic }>("/api/auth/me").catch(() => null);
        if (restored?.player?.id !== player.id) {
          throw new Error(
            "This Web Hub couldn’t keep you signed in. Connect to a Hub with desktop session support.",
          );
        }
      }
      return { player };
    },
    logout: async () => {
      const result = await apiRequest<{ ok: true }>("/api/auth/logout", { method: "POST", body: "{}" });
      desktopSession?.setToken(null);
      return result;
    },
    launchTitle: (slug: string, channel: DeliveryChannel) =>
      apiRequest<LaunchResponse>(`/api/titles/${encodeURIComponent(slug)}/launch`, {
        method: "POST",
        body: JSON.stringify({ channel }),
      }),
    revokeOwnTitleSession: (slug: string) =>
      apiRequest<{ ok: true; titleSlug: string; revoked: boolean }>(
        `/api/titles/${encodeURIComponent(slug)}/session/revoke`,
        {
          method: "POST",
          body: "{}",
        },
      ),
    resetGameSave: (slug: string) =>
      apiRequest<{ titleSlug: string; resetApproved: true; nextAllowedResetAt: string }>(
        `/api/titles/${encodeURIComponent(slug)}/save/reset`,
        {
          method: "POST",
          body: JSON.stringify({ confirmed: true }),
        },
      ),
    getFriends: () => apiRequest<FriendsOverview>("/api/friends"),
    sendFriendRequest: (targetUsername: string) =>
      apiRequest<{ request: unknown }>("/api/friends/requests", {
        method: "POST",
        body: JSON.stringify({ targetUsername }),
      }),
    respondFriendRequest: (requestId: string, action: "accept" | "decline") =>
      apiRequest<{ request: unknown }>(`/api/friends/requests/${encodeURIComponent(requestId)}/${action}`, {
        method: "POST",
        body: "{}",
      }),
    removeFriend: (friendId: string) =>
      apiRequest<{ ok: true }>(`/api/friends/${encodeURIComponent(friendId)}`, {
        method: "DELETE",
      }),

    // --- Admin endpoints ---
    banPlayer: (playerId: string, reason: string) =>
      apiRequest<{ player: PlayerPublic }>(`/api/admin/players/${encodeURIComponent(playerId)}/ban`, {
        method: "POST", body: JSON.stringify({ reason }),
      }),
    unbanPlayer: (playerId: string) =>
      apiRequest<{ player: PlayerPublic }>(`/api/admin/players/${encodeURIComponent(playerId)}/unban`, {
        method: "POST", body: "{}",
      }),
    setPlayerRole: (playerId: string, role: PlayerRole) =>
      apiRequest<{ player: PlayerPublic }>(`/api/admin/players/${encodeURIComponent(playerId)}/role`, {
        method: "PATCH", body: JSON.stringify({ role }),
      }),
    listAuditLogs: (limit = 50) =>
      apiRequest<{ logs: AdminAuditLogRecord[] }>(`/api/admin/audit-logs?limit=${limit}`),
    setTitleAvailability: (slug: string, availability: TitleAvailability, reason?: string) =>
      apiRequest<{ title: CatalogTitleSummary }>(
        `/api/admin/titles/${encodeURIComponent(slug)}/availability`,
        {
          method: "PATCH",
          body: JSON.stringify({ availability, ...(reason ? { reason } : {}) }),
        },
      ),
    searchAdminPlayers: (q: string) =>
      apiRequest<{ players: PlayerPublic[] }>(`/api/admin/players?q=${encodeURIComponent(q)}&limit=20`),
    getTitleGrantCapabilities: (slug: string) =>
      apiRequest<TitleGrantCapabilitiesResponse>(
        `/api/admin/titles/${encodeURIComponent(slug)}/grants/capabilities`,
      ),
    submitAdminGrant: (payload: AdminGrantRequestInput) =>
      apiRequest<{ grant: AdminGrantAuditRecord; idempotentReplay: boolean }>("/api/admin/grants", {
        method: "POST",
        body: JSON.stringify(payload),
      }),
    revokePlayerTitleSession: (playerId: string, titleSlug: string) =>
      apiRequest<{ ok: true; revoked: boolean }>(
        `/api/admin/players/${encodeURIComponent(playerId)}/titles/${encodeURIComponent(titleSlug)}/revoke-session`,
        { method: "POST", body: "{}" },
      ),
    listAdminGrants: (filter?: { targetPlayerId?: string; titleSlug?: string; limit?: number }) => {
      const qs = new URLSearchParams();
      if (filter?.targetPlayerId) qs.set("targetPlayerId", filter.targetPlayerId);
      if (filter?.titleSlug) qs.set("titleSlug", filter.titleSlug);
      if (filter?.limit) qs.set("limit", String(filter.limit));
      const suffix = qs.toString() ? `?${qs.toString()}` : "";
      return apiRequest<{ grants: AdminGrantAuditRecord[] }>(`/api/admin/grants${suffix}`);
    },
  };
}

export const hubApi = createHubApi();
export type HubApi = typeof hubApi;
