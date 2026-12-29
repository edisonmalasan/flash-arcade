import { isAllowedPlayOrigin } from "@flash-arcade/shared";

export const PINNED_FLASH_PPAPI_VERSION = "32.0.0.371";

export function parseRunnerArgs(argv) {
  const result = {
    titleSlug: "",
    launchUrl: "",
    allowedSuffix: "play.flasharcade.local",
    flashPluginPath: "",
    facebookShimOrigin: "",
  };
  for (const arg of argv) {
    if (arg.startsWith("--title-slug=")) result.titleSlug = arg.slice(13);
    else if (arg.startsWith("--launch-url=")) result.launchUrl = arg.slice(13);
    else if (arg.startsWith("--allowed-suffix=")) result.allowedSuffix = arg.slice(17);
    else if (arg.startsWith("--flash-plugin-path=")) result.flashPluginPath = arg.slice(20);
    else if (arg.startsWith("--facebook-shim-origin=")) result.facebookShimOrigin = arg.slice(23);
  }
  return result;
}

export function isNavigationAllowed(targetUrl, allowedSuffix) {
  return isAllowedPlayOrigin(targetUrl, allowedSuffix);
}

export function buildElectronFlashSwitches(flashPluginPath) {
  if (!flashPluginPath) {
    throw new Error("flashPluginPath is required to configure PPAPI Flash 32.0.0.371.");
  }
  return [
    ["ppapi-flash-path", flashPluginPath],
    ["ppapi-flash-version", PINNED_FLASH_PPAPI_VERSION],
  ];
}

export function rewriteFacebookShimRequest(requestUrl, shimOrigin) {
  if (!shimOrigin) return null;
  try {
    const parsed = new URL(requestUrl);
    const host = parsed.hostname.toLowerCase();
    if (host === "graph.facebook.com" || host === "api.facebook.com") {
      const target = new URL(shimOrigin);
      target.pathname = `/_fb_shim/${host}${parsed.pathname}`;
      target.search = parsed.search;
      return target.toString();
    }
  } catch {
    return null;
  }
  return null;
}

export function createKioskWindowConfig() {
  return {
    width: 1280,
    height: 820,
    autoHideMenuBar: true,
    webPreferences: {
      plugins: true,
      nodeIntegration: false,
      contextIsolation: true,
      devTools: false,
      sandbox: false,
    },
  };
}
