import {
  isAllowedPlayOrigin,
  parseLauncherDeepLink,
  type CatalogTitleSummary,
  type DesktopRunnerKind,
  type LaunchResponse,
  type LauncherDeepLinkPayload,
} from "@flash-arcade/shared";

export type ActiveDesktopRunner = Exclude<DesktopRunnerKind, "none">;

export interface RuntimeSpawnPlan {
  runner: ActiveDesktopRunner;
  executable: string;
  args: string[];
}

export interface ValidatedDesktopLaunch {
  payload: LauncherDeepLinkPayload;
  redeemUrl: string;
  spawnPlan: RuntimeSpawnPlan;
}

export function derivePlaySubdomainSuffix(hubUrl: string): string {
  try {
    const parsed = new URL(hubUrl);
    const host = parsed.hostname.toLowerCase();
    if (host === "localhost" || host === "127.0.0.1" || host === "[::1]") {
      return "play.localhost";
    }
    return `play.${host}`;
  } catch {
    return "play.flasharcade.local";
  }
}

// Local development supports the edge proxy and the API's standalone default.
export function resolveSuffix(suffix: string, deepLink: string) {
  if (suffix === "play.localhost") {
    const origin = parseLauncherDeepLink(deepLink).origin;
    if (isAllowedPlayOrigin(origin, "play.flasharcade.local")) return "play.flasharcade.local";
  }
  return suffix;
}

export function buildLocalSpawnPlan(
  payload: LauncherDeepLinkPayload,
  playSubdomainSuffix: string,
  runtimeRoot = "./runtimes",
): RuntimeSpawnPlan {
  const root = runtimeRoot.replace(/[\\/]+$/, "");
  const normalizedOrigin = payload.origin.replace(/\/+$/, "");
  const redeemUrl = `${normalizedOrigin}/_fa/redeem?ticket=${encodeURIComponent(payload.ticket)}`;

  switch (payload.runner) {
    case "ppapi-kiosk": {
      const args = [
        `--title-slug=${payload.titleSlug}`,
        `--launch-url=${redeemUrl}`,
        `--allowed-suffix=${playSubdomainSuffix}`,
      ];
      if (payload.titleSlug === "millionaire-city") {
        args.push(`--facebook-shim-origin=${normalizedOrigin}`);
      }
      return {
        runner: "ppapi-kiosk",
        executable: `${root}/ppapi-kiosk/flash-arcade-ppapi.exe`,
        args,
      };
    }
    case "flash-projector":
      return {
        runner: "flash-projector",
        executable: `${root}/flash-projector/flashplayer_32_sa.exe`,
        args: [redeemUrl],
      };
    case "adobe-air":
      return {
        runner: "adobe-air",
        executable: `${root}/adobe-air/fa-air-runner.exe`,
        args: ["--title-slug", payload.titleSlug, "--ticket", payload.ticket, "--origin", normalizedOrigin],
      };
    case "none":
      throw new Error(`Title '${payload.titleSlug}' does not use a Desktop runner.`);
  }
}

export function prepareDesktopLaunch(
  deepLinkUrl: string,
  playSubdomainSuffix: string,
  runtimeRoot = "./runtimes",
): ValidatedDesktopLaunch {
  const payload = parseLauncherDeepLink(deepLinkUrl);
  const origin = new URL(payload.origin);
  if (
    !isAllowedPlayOrigin(payload.origin, playSubdomainSuffix) ||
    origin.hostname !== `${payload.titleSlug}.${playSubdomainSuffix}` ||
    origin.username ||
    origin.password ||
    origin.pathname !== "/" ||
    origin.search ||
    origin.hash
  ) {
    throw new Error(`Refused untrusted Title origin: ${payload.origin}`);
  }
  const normalizedOrigin = payload.origin.replace(/\/+$/, "");
  const redeemUrl = `${normalizedOrigin}/_fa/redeem?ticket=${encodeURIComponent(payload.ticket)}`;
  return {
    payload,
    redeemUrl,
    spawnPlan: buildLocalSpawnPlan(payload, playSubdomainSuffix, runtimeRoot),
  };
}

export function validateIssuedLaunch(
  title: Pick<CatalogTitleSummary, "slug" | "desktopRunner">,
  ticket: LaunchResponse,
  suffix: string,
) {
  const plan = prepareDesktopLaunch(ticket.launchUrl, suffix);
  if (
    ticket.channel !== "Desktop" ||
    ticket.titleSlug !== title.slug ||
    plan.payload.titleSlug !== title.slug ||
    plan.payload.runner !== title.desktopRunner ||
    plan.payload.origin !== ticket.titleOrigin ||
    plan.payload.ticket !== ticket.ticket
  ) {
    throw new Error("The Launch Ticket doesn’t match the selected Desktop Title.");
  }
  return plan;
}
