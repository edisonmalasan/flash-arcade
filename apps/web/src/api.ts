import type {
  CatalogTitleSummary,
  DeliveryChannel,
  FriendsOverview,
  LaunchResponse,
  PlayerPublic,
  TitleAvailability,
} from "@flash-arcade/shared";

const API_BASE = "";

async function apiRequest<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${API_BASE}${path}`, {
    credentials: "include",
    headers: {
      "content-type": "application/json",
      ...(init?.headers ?? {}),
    },
    ...init,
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
    apiRequest<{ player: PlayerPublic; verificationSent: true }>("/api/auth/signup", {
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
  setTitleAvailability: (slug: string, availability: TitleAvailability) =>
    apiRequest<{ title: CatalogTitleSummary }>(
      `/api/admin/titles/${encodeURIComponent(slug)}/availability`,
      {
        method: "PATCH",
        body: JSON.stringify({ availability }),
      },
    ),
};
