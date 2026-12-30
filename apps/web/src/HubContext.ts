import type { CatalogTitleSummary, LaunchResponse } from "@flash-arcade/shared";
import { createContext, useContext, type ReactNode } from "react";
import { hubApi } from "./api.js";

interface Hub {
  api: typeof hubApi;
  launcher?: {
    hubUrl: string;
    tools: (refresh: () => Promise<void>) => ReactNode;
    launch: (title: CatalogTitleSummary, ticket: LaunchResponse) => Promise<ReactNode>;
  };
}

export const HubContext = createContext<Hub>({ api: hubApi });
export const useHub = () => useContext(HubContext);
