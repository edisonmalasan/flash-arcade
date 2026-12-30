import type { CatalogTitleSummary, LaunchResponse, PlayerPublic } from "@flash-arcade/shared";
import { useEffect, useLayoutEffect, useRef, useState, type MutableRefObject, type ReactNode } from "react";
import { useHub } from "../HubContext.js";
import { canPlayerLaunchTitle } from "../catalog-helpers.js";
import { routePath, type AppTarget } from "../routes.js";
import { Icon } from "./Icon.js";
import { LoadingOverlay } from "./LoadingOverlay.js";
import { TitleImage } from "./TitleImage.js";

export type PlayConfirmAction = "reload" | "exit" | null;

export interface PlayShellProps {
  slug: string;
  titles: CatalogTitleSummary[] | null;
  offline: boolean;
  player: PlayerPublic | null;
  sessionReady: boolean;
  backGuardRef: MutableRefObject<(() => boolean) | null>;
  onExit: () => void;
  onSignIn: (message: string) => void;
  onGetApp: (target: AppTarget) => void;
}

function humanizeSlug(slug: string): string {
  return slug
    .split("-")
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
}

function GamePrompt({ slug, children }: { slug?: string; children: ReactNode }) {
  return (
    <div className="play-prompt">
      {slug && (
        <span className="play-portrait" aria-hidden="true">
          <span className="portrait-art" data-title={slug}>
            <TitleImage slug={slug} />
          </span>
        </span>
      )}
      <div>{children}</div>
    </div>
  );
}

export function PlayShell({
  slug,
  titles,
  offline,
  player,
  sessionReady,
  backGuardRef,
  onExit,
  onSignIn,
  onGetApp,
}: PlayShellProps) {
  const { api } = useHub();
  const stageRef = useRef<HTMLDivElement>(null);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [launch, setLaunch] = useState<LaunchResponse | null>(null);
  const [launchError, setLaunchError] = useState<string | null>(null);
  const [launchSeq, setLaunchSeq] = useState(0);
  const [ready, setReady] = useState(false);
  const [confirmAction, setConfirmAction] = useState<PlayConfirmAction>(null);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [exiting, setExiting] = useState(false);

  const mountedRef = useRef(true);
  const exitingRef = useRef(false);
  const lastMintKeyRef = useRef<string | null>(null);

  const cabinetIndex = titles?.findIndex((t) => t.slug === slug) ?? -1;
  const title = titles?.[cabinetIndex];
  const titleName = title?.name ?? humanizeSlug(slug);

  // Determine whether the requested Title can be launched on Web by this Player.
  const catalogLoaded = titles !== null;
  const webSupported = Boolean(title && title.wave !== "deferred" && title.deliveryChannels.includes("Web"));
  const playable = Boolean(title && webSupported && canPlayerLaunchTitle(title, player?.role));

  let blockingReason: {
    heading: string;
    message: string;
    showDesktop: boolean;
    showAndroid: boolean;
  } | null = null;

  if (catalogLoaded && offline) {
    blockingReason = {
      heading: "Catalog unavailable",
      message: "We couldn’t reach the catalog. Try again from the Arcade Floor.",
      showDesktop: false,
      showAndroid: false,
    };
  } else if (catalogLoaded && !title) {
    blockingReason = {
      heading: "Title not found",
      message: `There’s no game at “${slug}”. Check the link or choose a game on the Arcade Floor.`,
      showDesktop: false,
      showAndroid: false,
    };
  } else if (catalogLoaded && title && title.wave === "deferred") {
    blockingReason = {
      heading: `${title.name} isn’t available yet`,
      message: "Choose another game on the Arcade Floor",
      showDesktop: false,
      showAndroid: false,
    };
  } else if (catalogLoaded && title && !webSupported) {
    const showDesktop = title.deliveryChannels.includes("Desktop");
    const showAndroid = title.deliveryChannels.includes("Android");
    blockingReason = {
      heading: `${title.name} isn’t available on the web`,
      message:
        showDesktop && showAndroid
          ? "Play on Windows or Android with Flash Arcade"
          : showDesktop
            ? "Play with the Flash Arcade Desktop Launcher on Windows"
            : showAndroid
              ? "Play in the Flash Arcade app for Android"
              : "Choose another game on the Arcade Floor",
      showDesktop,
      showAndroid,
    };
  } else if (catalogLoaded && title && sessionReady && player && !playable) {
    blockingReason = {
      heading:
        title.desiredAvailability === "Maintenance"
          ? `${title.name} is under maintenance`
          : `${title.name} is offline`,
      message: "Try again later or choose another game on the Arcade Floor",
      showDesktop: title.deliveryChannels.includes("Desktop"),
      showAndroid: title.deliveryChannels.includes("Android"),
    };
  } else if (launchError) {
    blockingReason = {
      heading: `Couldn’t launch ${titleName}`,
      message: launchError,
      showDesktop: Boolean(title?.deliveryChannels.includes("Desktop")),
      showAndroid: Boolean(title?.deliveryChannels.includes("Android")),
    };
  }

  const isGameActive = Boolean(sessionReady && player && catalogLoaded && playable && !blockingReason && !exiting);

  // Redirect signed-out visitors to /login with returnTo: { tab: "play", slug }.
  useEffect(() => {
    if (sessionReady && !player) {
      onSignIn(`Sign in to play ${titleName} on Web.`);
    }
  }, [sessionReady, player, titleName, onSignIn]);

  // The mint key already includes the slug. Keep it through StrictMode's effect replay.
  useEffect(() => {
    setLaunch(null);
    setLaunchError(null);
    setReady(false);
    setConfirmAction(null);
    setExiting(false);
    exitingRef.current = false;
  }, [slug]);

  // Track mount status across StrictMode double-invocations.
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // Mint a fresh Web Launch Ticket once playable (guarded against StrictMode double-mint).
  useEffect(() => {
    if (!sessionReady || !player || !catalogLoaded || !playable || exitingRef.current) {
      lastMintKeyRef.current = null;
      return;
    }
    const mintKey = `${player.id}:${slug}:${launchSeq}`;
    if (lastMintKeyRef.current === mintKey) return;
    lastMintKeyRef.current = mintKey;

    const isCurrent = () => mountedRef.current && !exitingRef.current && lastMintKeyRef.current === mintKey;
    setLaunchError(null);
    setReady(false);

    api
      .launchTitle(slug, "Web")
      .then((issued) => {
        if (isCurrent()) setLaunch(issued);
      })
      .catch((err) => {
        if (isCurrent()) setLaunchError(err instanceof Error ? err.message : "Try again from the Arcade Floor");
      });
  }, [api, sessionReady, player, catalogLoaded, playable, slug, launchSeq]);

  // Strictly validate fa:ready postMessage events from launch.titleOrigin.
  useEffect(() => {
    if (!launch) return;
    function handleMessage(event: MessageEvent) {
      if (!launch) return;
      if (event.origin !== launch.titleOrigin) return;
      const data = event.data as { type?: unknown; slug?: unknown } | null;
      if (!data || typeof data !== "object") return;
      if (data.type === "fa:ready" && data.slug === slug) {
        setReady(true);
      }
    }
    window.addEventListener("message", handleMessage);
    return () => {
      window.removeEventListener("message", handleMessage);
    };
  }, [launch, slug]);

  // Listen to fullscreenchange on document to reflect stage fullscreen state.
  useEffect(() => {
    function handleFullscreenChange() {
      setIsFullscreen(Boolean(document.fullscreenElement && document.fullscreenElement === stageRef.current));
    }
    // Some hosts deliver Escape to the page instead of handling it in the browser.
    function handleEscape(event: KeyboardEvent) {
      if (event.key !== "Escape" || event.defaultPrevented || dialogRef.current?.open) return;
      if (document.fullscreenElement === stageRef.current) void document.exitFullscreen?.().catch(() => {});
    }
    document.addEventListener("fullscreenchange", handleFullscreenChange);
    window.addEventListener("keydown", handleEscape);
    return () => {
      document.removeEventListener("fullscreenchange", handleFullscreenChange);
      window.removeEventListener("keydown", handleEscape);
    };
  }, []);

  // Register browser Back (popstate) guard and beforeunload prompt while game is active.
  useEffect(() => {
    if (!isGameActive) {
      backGuardRef.current = null;
      return;
    }

    backGuardRef.current = () => {
      if (exitingRef.current) return false;
      if (typeof location !== "undefined" && location.protocol !== "about:" && location.protocol !== "file:") {
        history.pushState({ playGuard: true }, "", routePath({ tab: "play", slug }));
      }
      setConfirmAction("exit");
      return true;
    };

    function handleBeforeUnload(event: BeforeUnloadEvent) {
      if (exitingRef.current) return;
      event.preventDefault();
      event.returnValue = "";
    }

    window.addEventListener("beforeunload", handleBeforeUnload);
    return () => {
      backGuardRef.current = null;
      window.removeEventListener("beforeunload", handleBeforeUnload);
    };
  }, [isGameActive, slug, backGuardRef]);

  // The native top layer keeps focus out of the game and restores it on Cancel.
  useLayoutEffect(() => {
    dialogRef.current?.showModal();
  }, [confirmAction]);

  function dismissConfirmation() {
    dialogRef.current?.close();
    setConfirmAction(null);
  }

  function toggleFullscreen() {
    if (document.fullscreenElement === stageRef.current) {
      void document.exitFullscreen?.().catch(() => {});
      return;
    }
    void stageRef.current?.requestFullscreen?.().catch(() => {});
  }

  function requestExit() {
    if (isGameActive) setConfirmAction("exit");
    else onExit();
  }

  function confirmReload() {
    dismissConfirmation();
    setLaunch(null);
    setReady(false);
    setLaunchError(null);
    setLaunchSeq((seq) => seq + 1);
  }

  function confirmExit() {
    exitingRef.current = true;
    setExiting(true);
    dismissConfirmation();
    backGuardRef.current = null;
    if (document.fullscreenElement === stageRef.current) {
      void document.exitFullscreen?.().catch(() => {});
    }
    setLaunch(null);
    void api.revokeOwnTitleSession(slug).catch(() => {
      // Best-effort revocation so Exit never deadlocks while offline.
    });
    onExit();
  }

  const statusKind = blockingReason ? "error" : ready ? "ready" : "loading";
  const statusLabel = blockingReason ? "Unavailable" : ready ? "Running" : "Loading";
  const fullscreenLabel = isFullscreen ? "Exit Fullscreen" : "Fullscreen";
  const reloading = confirmAction === "reload";

  return (
    <div className="play-shell" data-title={slug}>
      <header className="play-topbar">
        <button
          type="button"
          className="play-brand-btn"
          aria-label="Return to Flash Arcade"
          onClick={requestExit}
        >
          <span className="brand play-brand">
            Flash <span>Arcade</span>
          </span>
        </button>
        <div className="play-title-info">
          <span
            className={`play-status-dot status-${statusKind}`}
            role="img"
            aria-label={statusLabel}
            title={statusLabel}
          />
          <span className="play-title-name" title={titleName}>
            {titleName}
          </span>
        </div>
        <nav aria-label="Game controls">
          <button
            type="button"
            className="play-nav-btn"
            aria-label="Reload"
            title="Reload"
            disabled={!isGameActive}
            onClick={() => setConfirmAction("reload")}
          >
            <Icon name="reset" size={16} />
            <span>Reload</span>
          </button>
          <button
            type="button"
            className="play-nav-btn"
            aria-label={fullscreenLabel}
            title={fullscreenLabel}
            aria-pressed={isFullscreen}
            disabled={!isGameActive}
            onClick={toggleFullscreen}
          >
            <Icon name={isFullscreen ? "fullscreenExit" : "fullscreen"} size={16} />
            <span>{fullscreenLabel}</span>
          </button>
          <button
            type="button"
            className="play-exit-btn"
            aria-label="Exit Game"
            title="Exit Game"
            onClick={requestExit}
          >
            <Icon name="logout" size={16} />
            <span>Exit Game</span>
          </button>
        </nav>
      </header>

      <div className="play-stage" ref={stageRef}>
        {blockingReason ? (
          <main className="play-error-wrap">
            <section className="panel play-error-card" role="alert">
              <GamePrompt slug={title?.slug}>
                <h1>{blockingReason.heading}</h1>
                <p>{blockingReason.message}</p>
              </GamePrompt>
              <div className="play-actions play-error-actions">
                {title && blockingReason.showDesktop && (
                  <button
                    type="button"
                    onClick={() => onGetApp({ slug: title.slug, channel: "Desktop" })}
                  >
                    <Icon name="Desktop" size={16} />
                    <span>Get Desktop App</span>
                  </button>
                )}
                {title && blockingReason.showAndroid && (
                  <button
                    type="button"
                    onClick={() => onGetApp({ slug: title.slug, channel: "Android" })}
                  >
                    <Icon name="Android" size={16} />
                    <span>Get Android App</span>
                  </button>
                )}
                <button type="button" className="primary-btn" onClick={onExit}>
                  Back to Arcade Floor
                </button>
              </div>
            </section>
          </main>
        ) : (
          <>
            {launch && (
              <iframe
                key={`${slug}-${launchSeq}-${launch.ticket}`}
                src={launch.launchUrl}
                title={titleName}
                allow="autoplay; fullscreen"
                allowFullScreen
                className="play-frame"
              />
            )}
            <LoadingOverlay
              titleName={titleName}
              slug={slug}
              cabinetIndex={cabinetIndex}
              ready={ready && Boolean(launch)}
              launchKey={`${slug}-${launchSeq}`}
            />
          </>
        )}
      </div>

      {confirmAction && (
        <dialog
          ref={dialogRef}
          className="panel play-modal"
          aria-labelledby="play-confirm-title"
          aria-describedby="play-confirm-message"
          onCancel={dismissConfirmation}
          onClick={(e) => {
            if (e.target === e.currentTarget) dismissConfirmation();
          }}
        >
          <GamePrompt slug={slug}>
            <h2 id="play-confirm-title">
              {reloading ? "Reload" : "Exit"} {titleName}?
            </h2>
            <p id="play-confirm-message">
              {reloading
                ? "You may lose unsaved progress"
                : "You’ll return to the Arcade Floor. Unsaved progress may be lost."}
            </p>
          </GamePrompt>
          <div className="play-actions">
            <button type="button" onClick={dismissConfirmation}>
              Cancel
            </button>
            <button type="button" className="primary-btn" onClick={reloading ? confirmReload : confirmExit}>
              {reloading ? "Reload" : "Exit Game"}
            </button>
          </div>
        </dialog>
      )}
    </div>
  );
}
