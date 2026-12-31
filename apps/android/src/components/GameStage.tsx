import { useEffect, useRef, useState } from "react";
import type { AndroidCatalogEntry } from "../android-catalog.js";
import { setLandscapeMode } from "../android-bridge.js";
import { ConfirmDialog } from "./ConfirmDialog.js";
import { BoltIcon, CloseIcon, GamepadIcon, RefreshIcon } from "./Icons.js";
import { TouchController } from "./TouchController.js";

export interface GameStageProps {
  title: AndroidCatalogEntry;
  launchUrl: string;
  onReload: () => Promise<string>;
  revokeSession: () => Promise<unknown>;
  onExit: () => void;
}

export function GameStage({ title, launchUrl, onReload, revokeSession, onExit }: GameStageProps) {
  const [src, setSrc] = useState(launchUrl);
  const [loading, setLoading] = useState(true);
  const [reloading, setReloading] = useState(false);
  const [reloadError, setReloadError] = useState("");
  const [confirmExit, setConfirmExit] = useState(false);
  const [touchPadEnabled, setTouchPadEnabled] = useState(
    title.playability.touchControlsRecommended,
  );
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const exiting = useRef(false);

  useEffect(() => {
    void setLandscapeMode(true);
    return () => {
      void setLandscapeMode(false);
    };
  }, []);

  useEffect(() => {
    if (!loading) return;
    const titleOrigin = new URL(src).origin;
    function handleMessage(event: MessageEvent) {
      if (
        event.origin === titleOrigin &&
        event.source !== null &&
        event.source === iframeRef.current?.contentWindow &&
        event.data?.type === "fa:ready" &&
        event.data.slug === title.slug
      ) {
        setLoading(false);
      }
    }
    window.addEventListener("message", handleMessage);
    const fallback = window.setTimeout(() => setLoading(false), 12_000);
    return () => {
      window.removeEventListener("message", handleMessage);
      window.clearTimeout(fallback);
    };
  }, [src, title.slug, loading]);

  const handleReload = async () => {
    setReloadError("");
    setReloading(true);
    try {
      const next = await onReload();
      if (exiting.current) return;
      if (next === src) throw new Error("Could not get a fresh Launch Ticket.");
      setSrc(next);
      setLoading(true);
    } catch (err) {
      setReloadError(err instanceof Error ? err.message : "Reload failed. Please try again.");
    } finally {
      setReloading(false);
    }
  };

  const handleExit = async () => {
    // Never redeem a pending reload after session revocation has begun.
    exiting.current = true;
    try {
      await revokeSession();
    } catch {
      // A disconnected Hub must not trap the player in landscape mode.
    }
    onExit();
  };

  return (
    <div
      className="game-stage"
      role="dialog"
      aria-modal="true"
      aria-label={`${title.name} game stage`}
      data-title={title.slug}
    >
      <div className="stage-topbar">
        <div className="stage-title-group">
          <span className="stage-dot" aria-hidden="true" />
          <strong>{title.name}</strong>
          <span className="stage-runtime">{title.playability.runtimeLabel}</span>
        </div>

        <div className="stage-actions">
          <button
            type="button"
            className={`stage-btn${touchPadEnabled ? " stage-btn-active" : ""}`}
            aria-pressed={touchPadEnabled}
            onClick={() => setTouchPadEnabled((prev) => !prev)}
          >
            <GamepadIcon size={15} />
            <span>Touch Pad</span>
          </button>
          <button
            type="button"
            className="stage-btn"
            disabled={reloading}
            onClick={() => void handleReload()}
            aria-label="Reload game"
          >
            <RefreshIcon size={15} />
            <span>Reload</span>
          </button>
          <button
            type="button"
            className="stage-btn stage-btn-exit"
            onClick={() => setConfirmExit(true)}
          >
            <CloseIcon size={15} />
            <span>Exit</span>
          </button>
        </div>
      </div>

      {reloadError && <div className="banner banner-error" role="alert">{reloadError}</div>}
      <div className="stage-viewport">
        <iframe
          key={src}
          ref={iframeRef}
          src={src}
          title={title.name}
          className="stage-iframe"
          allow="fullscreen; autoplay; gamepad"
          sandbox="allow-scripts allow-same-origin allow-forms allow-pointer-lock allow-popups"
        />
        {touchPadEnabled && <TouchController targetRef={iframeRef} />}
        {(loading || reloading) && (
          <div className="stage-loading" role="status">
            <div className="brand-glyph" aria-hidden="true"><BoltIcon size={24} /></div>
            <strong>Flash Arcade</strong>
            <span>Loading {title.name}…</span>
          </div>
        )}
      </div>
      {confirmExit && (
        <ConfirmDialog
          heading={`Exit ${title.name}?`}
          message="Return to the Arcade Floor? Any unsaved progress may be lost."
          action="Confirm Exit"
          onCancel={() => setConfirmExit(false)}
          onConfirm={handleExit}
        />
      )}
    </div>
  );
}
