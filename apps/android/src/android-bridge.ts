export interface AirLaunchOptions {
  packageName: string;
  deepLink: string;
  titleSlug: string;
}

export interface AirLaunchResult {
  launched: boolean;
  message: string;
}

export interface FlashArcadeRuntimePluginInterface {
  isPackageInstalled(options: { packageName: string }): Promise<{ installed: boolean }>;
  launchAirPackage(options: AirLaunchOptions): Promise<AirLaunchResult>;
  setLandscapeMode(options: { enabled: boolean }): Promise<void>;
}

interface CapacitorGlobal {
  isNativePlatform?: () => boolean;
  getPlatform?: () => string;
  Plugins?: {
    FlashArcadeRuntime?: FlashArcadeRuntimePluginInterface;
  };
}

function getCapacitorGlobal(): CapacitorGlobal | undefined {
  if (typeof window === "undefined") return undefined;
  return (window as unknown as { Capacitor?: CapacitorGlobal }).Capacitor;
}

function getRuntimePlugin(): FlashArcadeRuntimePluginInterface | undefined {
  return getCapacitorGlobal()?.Plugins?.FlashArcadeRuntime;
}

export function isNativeAndroid(): boolean {
  const cap = getCapacitorGlobal();
  if (!cap) return false;
  if (typeof cap.getPlatform === "function") {
    return cap.getPlatform() === "android";
  }
  if (typeof cap.isNativePlatform === "function" && cap.isNativePlatform()) {
    return true;
  }
  return Boolean(cap.Plugins?.FlashArcadeRuntime);
}

export async function isPackageInstalled(packageName: string): Promise<boolean> {
  const plugin = getRuntimePlugin();
  if (!plugin) return false;
  try {
    const result = await plugin.isPackageInstalled({ packageName });
    return Boolean(result?.installed);
  } catch {
    return false;
  }
}

export async function launchAirPackage(opts: AirLaunchOptions): Promise<AirLaunchResult> {
  const plugin = getRuntimePlugin();
  if (!plugin) {
    return {
      launched: false,
      message: `Native Android AIR bridge unavailable in browser preview (${opts.packageName}).`,
    };
  }
  try {
    const res = await plugin.launchAirPackage(opts);
    return {
      launched: Boolean(res?.launched),
      message: res?.message ?? (res?.launched ? "Companion app launched." : "Launch failed."),
    };
  } catch (err) {
    return {
      launched: false,
      message: err instanceof Error ? err.message : "Failed to launch AIR companion app.",
    };
  }
}

export async function setLandscapeMode(enabled: boolean): Promise<void> {
  const plugin = getRuntimePlugin();
  if (plugin) {
    try {
      await plugin.setLandscapeMode({ enabled });
      return;
    } catch {
      // Fall through to web Screen Orientation API best-effort
    }
  }
  if (typeof screen !== "undefined" && screen.orientation) {
    try {
      const orientation = screen.orientation as ScreenOrientation & {
        lock?: (type: string) => Promise<void>;
        unlock?: () => void;
      };
      if (enabled && typeof orientation.lock === "function") {
        await orientation.lock("landscape");
      } else if (!enabled && typeof orientation.unlock === "function") {
        orientation.unlock();
      }
    } catch {
      // Orientation lock is optional outside native Android WebView
    }
  }
}
