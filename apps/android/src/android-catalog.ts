import {
  DEFAULT_TITLE_CATALOG,
  isAllowedPlayOrigin,
  parseLauncherDeepLink,
  type CatalogTitleSummary,
  type ClientRuntime,
  type DeliveryChannel,
  type DesktopRunnerKind,
  type SocialProjectionMode,
  type TitleAvailability,
} from "@flash-arcade/shared";

export type AndroidPlayabilityKind =
  | "ruffle-webview"
  | "adobe-air-android"
  | "desktop-only"
  | "deferred";

export interface AndroidPlayabilityInfo {
  kind: AndroidPlayabilityKind;
  playable: boolean;
  label: string;
  runtimeLabel: string;
  reason: string;
  companionPackageName?: string;
  touchControlsRecommended: boolean;
}

export interface AndroidCatalogEntry {
  slug: string;
  name: string;
  tier: 1 | 2 | 3;
  wave: "v0.1" | "v0.2" | "v1" | "deferred";
  description: string;
  clientRuntimes: ClientRuntime[];
  deliveryChannels: DeliveryChannel[];
  desktopRunner: DesktopRunnerKind;
  socialProjectionMode: SocialProjectionMode;
  effectiveAvailability: TitleAvailability;
  integrated: boolean;
  playability: AndroidPlayabilityInfo;
}

interface StaticClassification {
  kind: AndroidPlayabilityKind;
  nativeHtml5?: boolean;
  companionPackageName?: string;
  touchControlsRecommended?: boolean;
  reason?: string;
}

export const ANDROID_AIR_PACKAGES: Record<string, string> = {
  "ninja-saga": "org.flasharcade.air.ninjasaga",
  "backyard-monsters": "org.flasharcade.air.bym",
};

const STATIC_ANDROID_CLASSIFICATION: Readonly<Record<string, StaticClassification>> = {
  // Playable via Built-in Ruffle / HTML5 WebView
  "empires-and-allies": {
    kind: "ruffle-webview",
    reason: "Runs in-app inside the Flash Arcade landscape Ruffle WebView.",
  },
  "social-empires": {
    kind: "ruffle-webview",
    reason: "Runs in-app inside the Flash Arcade landscape Ruffle WebView.",
  },
  "social-wars": {
    kind: "ruffle-webview",
    reason: "Runs in-app inside the Flash Arcade landscape Ruffle WebView.",
  },
  "pet-society": {
    kind: "ruffle-webview",
    reason: "Runs in-app inside the Flash Arcade landscape Ruffle WebView.",
  },
  "restaurant-city": {
    kind: "ruffle-webview",
    reason: "Runs in-app inside the Flash Arcade landscape Ruffle WebView.",
  },
  "millionaire-city": {
    kind: "ruffle-webview",
    reason: "Runs in-app inside the Flash Arcade landscape Ruffle WebView.",
  },
  "wild-ones": {
    kind: "ruffle-webview",
    touchControlsRecommended: true,
    reason: "Runs in-app with built-in Ruffle WebView and touch D-pad/action controls.",
  },
  "car-town": {
    kind: "ruffle-webview",
    nativeHtml5: true,
    reason: "Runs natively in-app as an HTML5 Canvas game inside Flash Arcade WebView.",
  },
  "tetris-battle": {
    kind: "ruffle-webview",
    nativeHtml5: true,
    touchControlsRecommended: true,
    reason: "Runs natively in-app as an HTML5 Canvas stacker arena with touch controls.",
  },
  "neon-nights-club": {
    kind: "ruffle-webview",
    nativeHtml5: true,
    reason: "Runs natively in-app as an HTML5 Canvas club sim inside Flash Arcade WebView.",
  },

  // Playable via Native Adobe AIR Android Companion
  "ninja-saga": {
    kind: "adobe-air-android",
    companionPackageName: ANDROID_AIR_PACKAGES["ninja-saga"],
    reason: "Launches via the native HARMAN Adobe AIR Android companion app.",
  },
  "backyard-monsters": {
    kind: "adobe-air-android",
    companionPackageName: ANDROID_AIR_PACKAGES["backyard-monsters"],
    reason: "Launches via the native HARMAN Adobe AIR Android companion app.",
  },

  // PC Desktop App Only (requires Windows Flash Player 32 PPAPI)
  farmville: {
    kind: "desktop-only",
    reason: "Requires Windows Flash Player 32 PPAPI in FlashArcade-Setup.exe (not playable on Android).",
  },
};

export function isPlayableOnAndroid(kind: AndroidPlayabilityKind): boolean {
  return kind === "ruffle-webview" || kind === "adobe-air-android";
}

function buildPlayabilityInfo(
  kind: AndroidPlayabilityKind,
  opts: Omit<StaticClassification, "kind"> = {},
): AndroidPlayabilityInfo {
  switch (kind) {
    case "ruffle-webview":
      return {
        kind,
        playable: true,
        label: opts.nativeHtml5 ? "Native HTML5" : "In-App Ruffle WebView",
        runtimeLabel: opts.nativeHtml5 ? "Native HTML5" : "Ruffle WebView",
        reason: opts.reason ?? "Runs in-app inside the Flash Arcade landscape Ruffle WebView.",
        touchControlsRecommended: Boolean(opts.touchControlsRecommended),
      };
    case "adobe-air-android":
      return {
        kind,
        playable: true,
        label: "AIR Companion",
        runtimeLabel: "Adobe AIR 51.1",
        reason:
          opts.reason ?? "Launches via the native HARMAN Adobe AIR Android companion app.",
        companionPackageName: opts.companionPackageName,
        touchControlsRecommended: false,
      };
    case "desktop-only":
      return {
        kind,
        playable: false,
        label: "PC Desktop Only (Windows Flash 32)",
        runtimeLabel: "Flash Player 32 PPAPI",
        reason:
          opts.reason ??
          "Requires Windows Flash Player 32 PPAPI in FlashArcade-Setup.exe (not playable on Android).",
        touchControlsRecommended: false,
      };
    case "deferred":
      return {
        kind,
        playable: false,
        label: "Deferred",
        runtimeLabel: "Future HTML5",
        reason: opts.reason ?? "Deferred post-v1 for a future clean-room HTML5 build.",
        touchControlsRecommended: false,
      };
  }
}

export interface ClassifiableTitle {
  slug: string;
  wave?: "v0.1" | "v0.2" | "v1" | "deferred";
  clientRuntimes?: readonly ClientRuntime[];
  deliveryChannels?: readonly DeliveryChannel[];
  desktopRunner?: DesktopRunnerKind;
}

export function classifyTitleForAndroid(title: ClassifiableTitle): AndroidPlayabilityInfo {
  const known = STATIC_ANDROID_CLASSIFICATION[title.slug];
  const declaresAndroidChannel = title.deliveryChannels?.includes("Android") ?? false;

  if (known) {
    if (declaresAndroidChannel && !isPlayableOnAndroid(known.kind)) {
      const inferredKind: AndroidPlayabilityKind =
        title.desktopRunner === "adobe-air" ||
        title.clientRuntimes?.includes("Adobe AIR 51.1")
          ? "adobe-air-android"
          : "ruffle-webview";
      return buildPlayabilityInfo(inferredKind, {
        companionPackageName:
          inferredKind === "adobe-air-android"
            ? known.companionPackageName ?? ANDROID_AIR_PACKAGES[title.slug]
            : undefined,
        touchControlsRecommended: known.touchControlsRecommended,
      });
    }
    return buildPlayabilityInfo(known.kind, known);
  }

  if (title.wave === "deferred" && !declaresAndroidChannel) {
    return buildPlayabilityInfo("deferred");
  }

  if (declaresAndroidChannel) {
    if (
      title.desktopRunner === "adobe-air" ||
      title.clientRuntimes?.includes("Adobe AIR 51.1")
    ) {
      return buildPlayabilityInfo("adobe-air-android", {
        companionPackageName: ANDROID_AIR_PACKAGES[title.slug],
      });
    }
    return buildPlayabilityInfo("ruffle-webview");
  }

  if (title.clientRuntimes?.includes("Ruffle WASM")) {
    return buildPlayabilityInfo("ruffle-webview");
  }

  if (title.desktopRunner === "adobe-air") {
    return buildPlayabilityInfo("adobe-air-android", {
      companionPackageName: ANDROID_AIR_PACKAGES[title.slug],
    });
  }

  return buildPlayabilityInfo("desktop-only");
}

export function getFallbackCatalogTitles(): AndroidCatalogEntry[] {
  return DEFAULT_TITLE_CATALOG.map((entry) => ({
    slug: entry.slug,
    name: entry.name,
    tier: entry.tier,
    wave: entry.wave,
    description: entry.description,
    clientRuntimes: [...entry.clientRuntimes],
    deliveryChannels: [...entry.deliveryChannels],
    desktopRunner: entry.desktopRunner,
    socialProjectionMode: entry.socialProjectionMode,
    effectiveAvailability: entry.defaultAvailability,
    integrated: entry.defaultAvailability === "Online",
    playability: classifyTitleForAndroid(entry),
  }));
}

export function enrichCatalogTitles(
  liveTitles?: readonly CatalogTitleSummary[] | null,
): AndroidCatalogEntry[] {
  if (!liveTitles || liveTitles.length === 0) {
    return getFallbackCatalogTitles();
  }
  return liveTitles.map((title) => ({
    slug: title.slug,
    name: title.name,
    tier: title.tier,
    wave: title.wave,
    description: title.description,
    clientRuntimes: [...title.clientRuntimes],
    deliveryChannels: [...title.deliveryChannels],
    desktopRunner: title.desktopRunner,
    socialProjectionMode: title.socialProjectionMode,
    effectiveAvailability: title.effectiveAvailability,
    integrated: title.integrated,
    playability: classifyTitleForAndroid(title),
  }));
}

export function derivePlaySubdomainSuffix(hubUrl: string): string {
  try {
    const parsed = new URL(hubUrl);
    const host = parsed.hostname.toLowerCase();
    if (host === "localhost" || host === "127.0.0.1" || host === "10.0.2.2") {
      return host === "10.0.2.2" ? "play.10.0.2.2" : "play.localhost";
    }
    return `play.${host}`;
  } catch {
    return "play.flasharcade.local";
  }
}

export type AndroidLaunchValidationResult =
  | {
      ok: true;
      mode: "ruffle-webview" | "adobe-air-android";
      targetUrl: string;
      redeemUrl: string;
      origin: string;
      ticket: string;
      titleSlug?: string;
    }
  | {
      ok: false;
      reason: string;
    };

function validateRedeemHttpUrl(
  parsed: URL,
  playSubdomainSuffix: string,
): { ok: true; origin: string; ticket: string; redeemUrl: string } | { ok: false; reason: string } {
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    return { ok: false, reason: `Unsupported launch URL protocol: ${parsed.protocol}` };
  }
  if (!isAllowedPlayOrigin(parsed.toString(), playSubdomainSuffix)) {
    return {
      ok: false,
      reason: `Refused untrusted Title origin: ${parsed.origin}`,
    };
  }
  if (parsed.pathname !== "/_fa/redeem") {
    return {
      ok: false,
      reason: `Launch URL must target /_fa/redeem, got '${parsed.pathname}'.`,
    };
  }
  const ticket = parsed.searchParams.get("ticket")?.trim() ?? "";
  if (ticket.length < 16) {
    return {
      ok: false,
      reason: "Launch URL is missing a valid Launch Ticket.",
    };
  }
  return {
    ok: true,
    origin: parsed.origin,
    ticket,
    redeemUrl: parsed.toString(),
  };
}

export function validateAndroidLaunchTarget(
  launchUrl: string,
  playSubdomainSuffix: string,
  expectedKind?: "ruffle-webview" | "adobe-air-android",
): AndroidLaunchValidationResult {
  const trimmed = launchUrl.trim();
  if (!trimmed) {
    return { ok: false, reason: "Launch URL is empty." };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, reason: "Launch URL is malformed." };
  }

  if (parsed.protocol === "flasharcade:") {
    if (expectedKind === "ruffle-webview") {
      return {
        ok: false,
        reason: "Ruffle WebView Titles must launch via an HTTPS/HTTP /_fa/redeem URL.",
      };
    }
    try {
      // The shared parser understands desktop runner names. Keep the original Android
      // URI (including its package) intact for handoff and normalize only the parser input.
      if (parsed.searchParams.get("runner") === "adobe-air-android") {
        parsed.searchParams.set("runner", "adobe-air");
      }
      const payload = parseLauncherDeepLink(parsed.toString());
      if (payload.runner !== "adobe-air") {
        return { ok: false, reason: "Android companion links require an Adobe AIR runner." };
      }
      if (!isAllowedPlayOrigin(payload.origin, playSubdomainSuffix)) {
        return {
          ok: false,
          reason: `Refused untrusted Title origin: ${payload.origin}`,
        };
      }
      const normalizedOrigin = payload.origin.replace(/\/+$/, "");
      return {
        ok: true,
        mode: "adobe-air-android",
        targetUrl: trimmed,
        redeemUrl: `${normalizedOrigin}/_fa/redeem?ticket=${encodeURIComponent(payload.ticket)}`,
        origin: normalizedOrigin,
        ticket: payload.ticket,
        titleSlug: payload.titleSlug,
      };
    } catch (err) {
      return {
        ok: false,
        reason: err instanceof Error ? err.message : "Invalid flasharcade:// deep link.",
      };
    }
  }

  const httpCheck = validateRedeemHttpUrl(parsed, playSubdomainSuffix);
  if (!httpCheck.ok) {
    return httpCheck;
  }

  return {
    ok: true,
    mode: expectedKind ?? "ruffle-webview",
    targetUrl: httpCheck.redeemUrl,
    redeemUrl: httpCheck.redeemUrl,
    origin: httpCheck.origin,
    ticket: httpCheck.ticket,
  };
}
