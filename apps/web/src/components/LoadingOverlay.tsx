import playerWasmUrl from "@lottiefiles/dotlottie-web/dotlottie-player.wasm?url";
import { useCallback, useEffect, useRef, useState, type CSSProperties } from "react";
import { CabinetArt } from "./CabinetArt.js";

export type LoaderType = "placeholder" | "lottie" | "video";

export interface LoaderConfig {
  type: LoaderType;
  src: string;
  loop: boolean;
  minDurationMs: number;
  fallbackTimeoutMs: number;
  background: string;
}

export const DEFAULT_LOADER_CONFIG: LoaderConfig = {
  type: "placeholder",
  src: "",
  loop: true,
  minDurationMs: 1500,
  fallbackTimeoutMs: 12000,
  background: "var(--ink)",
};

export function parseLoaderConfig(raw: unknown): LoaderConfig {
  if (!raw || typeof raw !== "object") return DEFAULT_LOADER_CONFIG;
  const input = raw as Record<string, unknown>;
  const type: LoaderType =
    input.type === "lottie" || input.type === "video" || input.type === "placeholder"
      ? input.type
      : "placeholder";
  const src = typeof input.src === "string" ? input.src.trim() : "";
  const loop = typeof input.loop === "boolean" ? input.loop : true;
  const minDurationMs =
    typeof input.minDurationMs === "number" && Number.isFinite(input.minDurationMs) && input.minDurationMs >= 0
      ? input.minDurationMs
      : DEFAULT_LOADER_CONFIG.minDurationMs;
  const fallbackTimeoutMs =
    typeof input.fallbackTimeoutMs === "number" &&
    Number.isFinite(input.fallbackTimeoutMs) &&
    input.fallbackTimeoutMs >= 0
      ? input.fallbackTimeoutMs
      : DEFAULT_LOADER_CONFIG.fallbackTimeoutMs;
  const background =
    typeof input.background === "string" && input.background.trim()
      ? input.background.trim()
      : DEFAULT_LOADER_CONFIG.background;

  return { type, src, loop, minDurationMs, fallbackTimeoutMs, background };
}

export interface LoadingOverlayProps {
  titleName: string;
  slug?: string;
  cabinetIndex?: number;
  ready: boolean;
  launchKey: number | string;
  configUrl?: string;
  initialConfig?: LoaderConfig;
  fadeDurationMs?: number;
  onDismissed?: () => void;
}

function CabinetBroadcast({
  titleName,
  slug,
  cabinetIndex,
}: Pick<LoadingOverlayProps, "titleName" | "slug" | "cabinetIndex">) {
  return (
    <div className="loader-broadcast" aria-hidden="true">
      <div className="arena-pattern loader-ribbon" />
      <div className="loader-lockup">
        {/* The shared bolt, with a solid ink keyline where it cuts across the ribbon. */}
        <svg className="loader-bolt" viewBox="0 0 40 40" fill="currentColor">
          <path d="M19 2h19L25 16h12L9 39l8-17H7zM5 8h7l-2 4H3zm-3 7h6l-2 4H0z" />
        </svg>
        <div className="loader-marquee">
          <span className="brand loader-wordmark">
            Flash <span>Arcade</span>
          </span>
          <div className="loader-plate">
            {slug && <CabinetArt slug={slug} index={cabinetIndex} />}
            <span className="loader-game">{titleName}</span>
            <span className="loader-signal" />
          </div>
        </div>
      </div>
    </div>
  );
}

function LottieLoader({
  src,
  loop,
  onLoad,
  onError,
}: {
  src: string;
  loop: boolean;
  onLoad: () => void;
  onError: () => void;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !src) {
      onError();
      return;
    }

    let disposed = false;
    let instance: { destroy: () => void } | null = null;
    import("@lottiefiles/dotlottie-web")
      .then(({ DotLottie }) => {
        if (disposed) return;
        // Only a configured animation needs the renderer. Keep it on the Hub origin.
        DotLottie.setWasmUrl(playerWasmUrl);
        const player = new DotLottie({
          canvas,
          src,
          loop,
          autoplay: true,
        });
        instance = player;
        player.addEventListener("load", () => {
          if (!disposed) onLoad();
        });
        const fail = () => {
          if (!disposed) onError();
        };
        player.addEventListener("loadError", fail);
        player.addEventListener("renderError", fail);
      })
      .catch(() => {
        if (!disposed) onError();
      });

    return () => {
      disposed = true;
      try {
        instance?.destroy();
      } catch {
        // Ignore teardown errors during unmount
      }
    };
  }, [src, loop, onLoad, onError]);

  return <canvas ref={canvasRef} className="loader-lottie-canvas" aria-hidden="true" />;
}

export function LoadingOverlay({
  titleName,
  slug,
  cabinetIndex,
  ready,
  launchKey,
  configUrl = "/loading/loader-config.json",
  initialConfig,
  fadeDurationMs = 240,
  onDismissed,
}: LoadingOverlayProps) {
  const [config, setConfig] = useState<LoaderConfig>(initialConfig ?? DEFAULT_LOADER_CONFIG);
  const [configLoaded, setConfigLoaded] = useState(Boolean(initialConfig));
  const [media, setMedia] = useState<"pending" | "ready" | "failed">("pending");
  const onMediaLoad = useCallback(() => setMedia("ready"), []);
  const onMediaError = useCallback(() => setMedia("failed"), []);
  const [motion] = useState(() => globalThis.matchMedia?.("(prefers-reduced-motion: reduce)"));
  const [reducedMotion, setReducedMotion] = useState(motion?.matches ?? false);
  const exitDuration = reducedMotion ? 0 : fadeDurationMs;
  const [minElapsed, setMinElapsed] = useState(false);
  const [fallbackElapsed, setFallbackElapsed] = useState(false);
  const [phase, setPhase] = useState<"visible" | "fading" | "hidden">("visible");

  useEffect(() => {
    if (!motion) return;
    const change = () => setReducedMotion(motion.matches);
    motion.addEventListener("change", change);
    return () => motion.removeEventListener("change", change);
  }, [motion]);

  useEffect(() => {
    if (initialConfig) {
      setConfig(initialConfig);
      setConfigLoaded(true);
      return;
    }
    let active = true;
    fetch(configUrl, { cache: "no-store" })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (active) {
          setConfig(parseLoaderConfig(data));
          setConfigLoaded(true);
        }
      })
      .catch(() => {
        if (active) {
          setConfig(DEFAULT_LOADER_CONFIG);
          setConfigLoaded(true);
        }
      });
    return () => {
      active = false;
    };
  }, [configUrl, initialConfig]);

  // Reset timers whenever a new launch cycle starts (initial mount or Reload).
  useEffect(() => {
    setMedia("pending");
    setMinElapsed(false);
    setFallbackElapsed(false);
    setPhase("visible");

    if (!configLoaded) return;

    const minTimer = window.setTimeout(() => {
      setMinElapsed(true);
    }, config.minDurationMs);

    const fallbackTimer = window.setTimeout(() => {
      setFallbackElapsed(true);
    }, config.fallbackTimeoutMs);

    return () => {
      window.clearTimeout(minTimer);
      window.clearTimeout(fallbackTimer);
    };
  }, [launchKey, configLoaded, config.minDurationMs, config.fallbackTimeoutMs]);

  // Dismiss only once BOTH (ready || fallbackElapsed) AND minElapsed are true.
  const canDismiss = minElapsed && (ready || fallbackElapsed);

  useEffect(() => {
    if (!canDismiss || phase !== "visible") return;
    setPhase("fading");
  }, [canDismiss, phase]);

  useEffect(() => {
    if (phase !== "fading") return;
    const hideTimer = window.setTimeout(() => {
      setPhase("hidden");
      onDismissed?.();
    }, exitDuration);
    return () => {
      window.clearTimeout(hideTimer);
    };
  }, [phase, exitDuration, onDismissed]);

  if (phase === "hidden") return null;

  const effectiveType = reducedMotion || media === "failed" || !config.src ? "placeholder" : config.type;

  return (
    <div
      key={launchKey}
      className="play-loader"
      data-phase={phase}
      data-loader-type={effectiveType}
      style={{ backgroundColor: config.background, "--exit-duration": `${exitDuration}ms` } as CSSProperties}
      role="status"
      aria-live="polite"
      aria-label={`Loading ${titleName}`}
    >
      {(effectiveType === "placeholder" || media !== "ready") && (
        <CabinetBroadcast titleName={titleName} slug={slug} cabinetIndex={cabinetIndex} />
      )}
      {effectiveType === "video" && (
        <video
          className="loader-video"
          src={config.src}
          autoPlay
          muted
          loop={config.loop}
          playsInline
          aria-hidden="true"
          onLoadedData={onMediaLoad}
          onError={onMediaError}
        />
      )}
      {effectiveType === "lottie" && (
        <LottieLoader src={config.src} loop={config.loop} onLoad={onMediaLoad} onError={onMediaError} />
      )}
    </div>
  );
}
