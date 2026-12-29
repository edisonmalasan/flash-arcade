import {
  isAllowedPlayOrigin,
  parseLauncherDeepLink,
  type LauncherDeepLinkPayload,
} from "@flash-arcade/shared";

export interface ValidatedDesktopLaunch {
  payload: LauncherDeepLinkPayload;
  redeemUrl: string;
}

export function prepareDesktopLaunch(
  deepLinkUrl: string,
  playSubdomainSuffix: string,
): ValidatedDesktopLaunch {
  const payload = parseLauncherDeepLink(deepLinkUrl);
  if (!isAllowedPlayOrigin(payload.origin, playSubdomainSuffix)) {
    throw new Error(`Refused untrusted Title origin: ${payload.origin}`);
  }
  const normalizedOrigin = payload.origin.replace(/\/$/, "");
  return {
    payload,
    redeemUrl: `${normalizedOrigin}/_fa/redeem?ticket=${encodeURIComponent(payload.ticket)}`,
  };
}
