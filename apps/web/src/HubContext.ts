import type { CatalogTitleSummary, LaunchResponse } from "@flash-arcade/shared";
import { createContext, useContext, type ReactNode } from "react";
import { hubApi, type HubApi } from "./api.js";

export type HostMode = "web" | "desktop" | "android";

export interface AppBridge {
  hubUrl: string;
  tools?: (refresh: () => Promise<void>) => ReactNode;
  launch: (title: CatalogTitleSummary, ticket: LaunchResponse) => Promise<ReactNode>;
}

export interface Hub {
  api: HubApi;
  hostMode: HostMode;
  launcher?: AppBridge;
  android?: AppBridge;
}

export const HubContext = createContext<Hub>({ api: hubApi, hostMode: "web" });
export function useHub() {
  const hub = useContext(HubContext);
  const bridge = hub.hostMode === "android" ? hub.android : hub.hostMode === "desktop" ? hub.launcher : undefined;
  return { ...hub, bridge };
}
