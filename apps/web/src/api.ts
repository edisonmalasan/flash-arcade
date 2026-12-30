import type {
  AdminGrantAuditRecord,
  AdminGrantRequestInput,
  CatalogTitleSummary,
  DeliveryChannel,
  FriendsOverview,
  LaunchResponse,
  PlayerPublic,
  TitleAdminGrantsConfig,
  TitleAvailability,
} from "@flash-arcade/shared";

const API_BASE = "";

export interface TitleGrantCapabilitiesResponse {
  titleSlug: string;
  titleName: string;
  integrated: boolean;
  adminGrants: TitleAdminGrantsConfig;
}

async function apiRequest<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${API_BASE}${path}`, {
    credentials: "include",
    ...init,
    headers: {
      ...(init?.body != null ? { "content-type": "application/json" } : {}),
      ...(init?.headers ?? {}),
    },
  });
  const data = (await res.json().catch(() => ({}))) as {
    error?: { code?: string; message?: string };
  } & T;
  if (!res.ok) {
    throw new Error(data.error?.message ?? `Request failed (${res.status})`);
  }
  return data;
}

export const hubApi = {
  getTitles: () => apiRequest<{ titles: CatalogTitleSummary[] }>("/api/titles"),
  getMe: () => apiRequest<{ player: PlayerPublic }>("/api/auth/me"),
  signup: (payload: {
    username: string;
    email: string;
    password: string;
    turnstileToken: string;
  }) =>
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
  login: (identifier: string, password: string) =>
    apiRequest<{ player: PlayerPublic }>("/api/auth/login", {
      method: "POST",
      body: JSON.stringify({ identifier, password }),
    }),
  logout: () => apiRequest<{ ok: true }>("/api/auth/logout", { method: "POST", body: "{}" }),
  launchTitle: (slug: string, channel: DeliveryChannel) =>
    apiRequest<LaunchResponse>(`/api/titles/${encodeURIComponent(slug)}/launch`, {
      method: "POST",
      body: JSON.stringify({ channel }),
    }),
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
    apiRequest<{ request: unknown }>(
      `/api/friends/requests/${encodeURIComponent(requestId)}/${action}`,
      { method: "POST", body: "{}" },
    ),
  removeFriend: (friendId: string) =>
    apiRequest<{ ok: true }>(`/api/friends/${encodeURIComponent(friendId)}`, {
      method: "DELETE",
    }),

  // --- Admin endpoints ---
  setTitleAvailability: (slug: string, availability: TitleAvailability, reason?: string) =>
    apiRequest<{ title: CatalogTitleSummary }>(
      `/api/admin/titles/${encodeURIComponent(slug)}/availability`,
      {
        method: "PATCH",
        body: JSON.stringify({ availability, ...(reason ? { reason } : {}) }),
      },
    ),
  searchAdminPlayers: (q: string) =>
    apiRequest<{ players: PlayerPublic[] }>(
      `/api/admin/players?q=${encodeURIComponent(q)}&limit=20`,
    ),
  getTitleGrantCapabilities: (slug: string) =>
    apiRequest<TitleGrantCapabilitiesResponse>(
      `/api/admin/titles/${encodeURIComponent(slug)}/grants/capabilities`,
    ),
  submitAdminGrant: (payload: AdminGrantRequestInput) =>
    apiRequest<{ grant: AdminGrantAuditRecord; idempotentReplay: boolean }>(
      "/api/admin/grants",
      {
        method: "POST",
        body: JSON.stringify(payload),
      },
    ),
  revokeAdminTitleSession: (playerId: string, slug: string) =>
    apiRequest<{ ok: true; revoked: boolean }>(
      `/api/admin/players/${encodeURIComponent(playerId)}/titles/${encodeURIComponent(slug)}/revoke-session`,
      {
        method: "POST",
        body: "{}",
      },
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
