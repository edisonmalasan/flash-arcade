/**
 * Minimal origin-locked Electron-PPAPI kiosk runner (ADR 0012).
 * Invoked by the Tauri v2 Desktop Launcher using a legacy Electron 10/11 runtime binary
 * bundled outside Git in external asset storage.
 */
import { existsSync } from "node:fs";
import path from "node:path";
import {
  buildElectronFlashSwitches,
  createKioskWindowConfig,
  isNavigationAllowed,
  parseRunnerArgs,
  rewriteFacebookShimRequest,
} from "./security.mjs";

function resolveFlashPluginPath(explicitPath) {
  if (explicitPath) return explicitPath;
  const execDir = path.dirname(process.execPath);
  for (const name of [
    "pepflashplayer64_32_0_0_303.dll",
    "pepflashplayer64_32_0_0_371.dll",
    "pepflashplayer64.dll",
    "pepflashplayer.dll",
    "libpepflashplayer.so",
  ]) {
    const candidate = path.join(execDir, name);
    if (existsSync(candidate)) return candidate;
  }
  return "";
}

async function startKiosk() {
  const opts = parseRunnerArgs(process.argv.slice(2));
  if (!isNavigationAllowed(opts.launchUrl, opts.allowedSuffix)) {
    throw new Error(`Refused to launch disallowed origin: ${opts.launchUrl}`);
  }

  // Dynamic import so unit tests run cleanly on standard Node without Electron installed.
  const { app, BrowserWindow, session } = await import("electron");

  for (const [flag, value] of buildElectronFlashSwitches(resolveFlashPluginPath(opts.flashPluginPath))) {
    app.commandLine.appendSwitch(flag, value);
  }

  await app.whenReady();

  if (opts.facebookShimOrigin) {
    session.defaultSession.webRequest.onBeforeRequest(
      { urls: ["https://graph.facebook.com/*", "https://api.facebook.com/*"] },
      (details, callback) => {
        const redirectURL = rewriteFacebookShimRequest(details.url, opts.facebookShimOrigin);
        callback(redirectURL ? { redirectURL } : {});
      },
    );
  }

  const win = new BrowserWindow(createKioskWindowConfig());
  win.setMenuBarVisibility(false);

  win.webContents.on("will-navigate", (event, url) => {
    if (!isNavigationAllowed(url, opts.allowedSuffix)) {
      event.preventDefault();
    }
  });

  win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  await win.loadURL(opts.launchUrl);
}

if (process.versions.electron) {
  startKiosk().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
