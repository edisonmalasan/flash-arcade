import type { DeliveryChannel } from "@flash-arcade/shared";
import type { HostMode } from "./HubContext.js";
import type { AuthMode } from "./components/PlayerViews.js";

export const tabs = {
  floor: "Arcade Floor",
  downloads: "Get Apps",
  friends: "Friends",
  profile: "Profile",
  admin: "Admin",
  launcher: "Launcher",
} as const;

export type Tab = keyof typeof tabs;
export type AppChannel = Exclude<DeliveryChannel, "Web">;
export interface AppTarget {
  slug: string;
  channel: AppChannel;
}
export type ReturnTo =
  | { tab: "profile" | "friends" | "admin" }
  | { tab: "downloads"; target?: AppTarget; open?: DeliveryChannel };

export type Route =
  | { tab: Exclude<Tab, "downloads"> }
  | { tab: "downloads"; target?: AppTarget; resume?: DeliveryChannel }
  | { tab: "auth"; mode: AuthMode; token?: string; returnTo?: ReturnTo };

export function routePath(route: Route) {
  if (route.tab === "floor") return "/";
  if (route.tab === "auth") return route.mode === "signup" ? "/register" : "/" + route.mode;
  if (route.tab === "downloads" && route.target) {
    const { slug, channel } = route.target;
    return "/downloads?" + new URLSearchParams({ title: slug, channel });
  }
  return "/" + route.tab;
}

export function readRoute(
  { pathname, search }: Pick<Location, "pathname" | "search">,
  hostMode: HostMode,
  returnTo?: ReturnTo,
): Route {
  const params = new URLSearchParams(search);
  const token = params.get("token") ?? undefined;
  const path = pathname.replace(/\/+$/, "");
  if (path === "/verify" || (!path && token)) return { tab: "auth", mode: "verify", token, returnTo };
  if (path === "/login" || path === "/register") {
    return { tab: "auth", mode: path === "/login" ? "login" : "signup", returnTo };
  }
  if (path === "/friends") return { tab: "friends" };
  if (path === "/profile") return { tab: "profile" };
  if (path === "/admin") return { tab: "admin" };
  if (path === "/launcher") return { tab: hostMode === "web" ? "downloads" : "launcher" };
  if (path === "/downloads" && hostMode === "web") {
    const slug = params.get("title");
    const channel = params.get("channel");
    if (slug && (channel === "Desktop" || channel === "Android")) {
      return { tab: "downloads", target: { slug, channel } };
    }
    return { tab: "downloads" };
  }
  return { tab: "floor" };
}
