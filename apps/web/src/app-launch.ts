import { buildLauncherDeepLink, type CatalogTitleSummary, type LaunchResponse } from "@flash-arcade/shared";
import type { AppChannel } from "./routes.js";

type RuntimeInfo = Pick<CatalogTitleSummary, "clientRuntimes"> & { androidRunner?: string };

export function appRuntime(title: RuntimeInfo, channel: AppChannel) {
  if (channel === "Android") {
    // Older catalogs omit the Android runner and list only the PC and Web runtimes.
    const ruffle = title.androidRunner
      ? title.androidRunner === "ruffle-webview"
      : title.clientRuntimes.includes("Ruffle WASM");
    return ruffle ? "Ruffle WASM · Touch controls" : "Adobe AIR · Android companion";
  }
  return title.clientRuntimes.includes("Flash Player 32")
    ? "Flash Player 32"
    : title.clientRuntimes.join(" / ");
}

export function installedAppUrl(issued: LaunchResponse): string {
  const { titleSlug, ticket, titleOrigin, launchUrl, channel } = issued;
  const url = new URL(launchUrl);
  const params = url.searchParams;
  if (channel !== "Web" && params.get("ticket") === ticket) {
    // Keep the server's runner and package for Desktop and native Android AIR.
    if (
      url.protocol === "flasharcade:" &&
      url.host === "launch" &&
      params.get("title") === titleSlug &&
      params.get("origin") === titleOrigin
    )
      return launchUrl;

    // Ruffle receives a WebView redemption URL. The browser must hand the
    // single-use ticket to the app instead of redeeming it in the current tab.
    if (
      channel === "Android" &&
      (url.protocol === "https:" || url.protocol === "http:") &&
      url.origin === titleOrigin &&
      url.pathname === "/_fa/redeem"
    )
      return buildLauncherDeepLink({ titleSlug, ticket, origin: titleOrigin, runner: "none" });
  }
  throw new Error("The Launch Ticket did not include a matching app link.");
}
