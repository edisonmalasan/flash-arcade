/// <reference types="vite/client" />
import { createHubApi } from "../../web/src/api.js";
import type { ActiveDesktopRunner } from "./launch-plan.js";

const HUB_KEY = "fa_launcher_hub_url";

export function normalizeHubUrl(value: string) {
  const url = new URL(value.trim());
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (
    url.username ||
    url.password ||
    url.pathname !== "/" ||
    url.search ||
    url.hash ||
    (url.protocol !== "https:" &&
      !(url.protocol === "http:" && (local || url.origin === globalThis.location?.origin)))
  ) {
    throw new Error("Enter an HTTPS Web Hub address or a local HTTP address, without a path.");
  }
  return url.origin;
}

export function initialHubUrl() {
  try {
    const saved = localStorage.getItem(HUB_KEY);
    if (saved) return normalizeHubUrl(saved);
  } catch {
    // Private windows may disable storage, or a saved address may be invalid.
  }
  if (import.meta.env.VITE_FA_HUB_URL) return normalizeHubUrl(import.meta.env.VITE_FA_HUB_URL);
  return nativeHost() ||
    !["http:", "https:"].includes(location.protocol) ||
    location.hostname === "tauri.localhost"
    ? "http://localhost:8080"
    : location.origin;
}

export function saveHubUrl(url: string) {
  try {
    localStorage.setItem(HUB_KEY, normalizeHubUrl(url));
  } catch {
    // The current window can still use the selected Hub.
  }
}

export function createLauncherApi(hubUrl: string, fetchImpl?: typeof fetch) {
  const baseUrl = normalizeHubUrl(hubUrl);
  // The local Vite proxy uses the same HttpOnly cookie as the Web Hub.
  // Native webviews can instead receive a session bound to one Hub and window.
  const key = "fa_launcher_session_token:" + baseUrl;
  let token: string | null = null;
  try {
    token = sessionStorage.getItem(key);
  } catch {
    // Use memory only if session storage is unavailable.
  }
  const api = createHubApi({
    baseUrl,
    fetchImpl,
    clientMode: "desktop-launcher",
    desktopSession:
      baseUrl === globalThis.location?.origin
        ? undefined
        : {
            getToken: () => token,
            setToken(value) {
              token = value;
              try {
                if (token) sessionStorage.setItem(key, token);
                else sessionStorage.removeItem(key);
              } catch {
                // Keep the in-memory session until this window closes.
              }
            },
          },
  });
  return {
    ...api,
    issueDesktopLaunch: (slug: string) => api.launchTitle(slug, "Desktop"),
  };
}

export interface RuntimeStatus {
  runner: ActiveDesktopRunner;
  installed: boolean;
  verified: boolean;
  executable: string;
  expectedSha256: string | null;
  actualSha256: string | null;
  message: string;
}

interface TauriHost {
  invoke(command: "inspect_runtimes"): Promise<RuntimeStatus[]>;
  invoke(command: "launch_desktop_title", args: Record<string, string>): Promise<unknown>;
}

export function nativeHost() {
  const host = (globalThis.window as (Window & { __TAURI_INTERNALS__?: TauriHost }) | undefined)
    ?.__TAURI_INTERNALS__;
  return typeof host?.invoke === "function" ? host : undefined;
}
