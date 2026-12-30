import { useEffect, useRef, useState } from "react";
import type { AndroidCatalogEntry } from "../android-catalog.js";
import { setLandscapeMode } from "../android-bridge.js";
import { CloseIcon, GamepadIcon, RefreshIcon } from "./Icons.js";
import { TouchController } from "./TouchController.js";

export interface GameStageProps {
  title: AndroidCatalogEntry;
  launchUrl: string;
  onExit: () => void;
}

export function GameStage({ title, launchUrl, onExit }: GameStageProps) {
  const [reloadCount, setReloadCount] = useState(0);
  const [touchPadEnabled, setTouchPadEnabled] = useState(
    title.playability.touchControlsRecommended,
  );
  const iframeRef = useRef<HTMLIFrameElement | null>(null);

  useEffect(() => {
    void setLandscapeMode(true);
    return () => {
      void setLandscapeMode(false);
    };
  }, []);

  const handleExit = () => {
    void setLandscapeMode(false);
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
          <span className="stage-runtime">Ruffle WebView</span>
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
            onClick={() => setReloadCount((c) => c + 1)}
            aria-label="Reload game"
          >
            <RefreshIcon size={15} />
            <span>Reload</span>
          </button>
          <button
            type="button"
            className="stage-btn stage-btn-exit"
            onClick={handleExit}
          >
            <CloseIcon size={15} />
            <span>Exit</span>
          </button>
        </div>
      </div>

      <div className="stage-viewport">
        <iframe
          key={`${title.slug}-${reloadCount}`}
          ref={iframeRef}
          src={launchUrl}
          title={title.name}
          className="stage-iframe"
          allow="fullscreen; autoplay; gamepad"
          sandbox="allow-scripts allow-same-origin allow-forms allow-pointer-lock allow-popups"
        />
        {touchPadEnabled && <TouchController targetRef={iframeRef} />}
      </div>
    </div>
  );
}
