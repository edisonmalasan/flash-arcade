import { useEffect, useState } from "react";
import type { CompanionRuntimeDownload } from "../android-api.js";
import type { AndroidCatalogEntry } from "../android-catalog.js";
import {
  isNativeAndroid,
  isPackageInstalled,
  launchAirPackage,
} from "../android-bridge.js";
import { CloseIcon, ExternalIcon } from "./Icons.js";

export interface AirHandoffModalProps {
  title: AndroidCatalogEntry;
  deepLink: string;
  companionPackageName: string;
  companionDownload?: CompanionRuntimeDownload;
  onClose: () => void;
}

type HandoffState =
  | { phase: "checking" }
  | { phase: "launched"; message: string }
  | { phase: "installed"; message?: string }
  | { phase: "missing"; native: boolean; message?: string };

export function AirHandoffModal({
  title,
  deepLink,
  companionPackageName,
  companionDownload,
  onClose,
}: AirHandoffModalProps) {
  const [state, setState] = useState<HandoffState>({ phase: "checking" });
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let cancelled = false;
    async function probeAndAutoLaunch() {
      const native = isNativeAndroid();
      const installed = await isPackageInstalled(companionPackageName);
      if (cancelled) return;
      if (installed && native) {
        const res = await launchAirPackage({
          packageName: companionPackageName,
          deepLink,
          titleSlug: title.slug,
        });
        if (cancelled) return;
        if (res.launched) {
          setState({ phase: "launched", message: res.message });
        } else {
          setState({ phase: "installed", message: res.message });
        }
      } else {
        setState({ phase: "missing", native });
      }
    }
    void probeAndAutoLaunch();
    return () => {
      cancelled = true;
    };
  }, [companionPackageName, deepLink, title.slug]);

  const handleManualLaunch = async () => {
    setBusy(true);
    try {
      const res = await launchAirPackage({
        packageName: companionPackageName,
        deepLink,
        titleSlug: title.slug,
      });
      if (res.launched) {
        setState({ phase: "launched", message: res.message });
      } else {
        setState({
          phase: isNativeAndroid() ? "missing" : "missing",
          native: isNativeAndroid(),
          message: res.message,
        });
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label={`${title.name} Adobe AIR companion`}
      data-title={title.slug}
    >
      <div className="modal-sheet">
        <div className="modal-header">
          <div>
            <span className="eyebrow">HARMAN Adobe AIR 51.1 Companion</span>
            <h2>{title.name}</h2>
          </div>
          <button
            type="button"
            className="icon-btn"
            aria-label="Close modal"
            onClick={onClose}
          >
            <CloseIcon size={18} />
          </button>
        </div>

        <div className="handoff-meta">
          <div className="meta-line">
            <span className="muted">Package ID</span>
            <code>{companionPackageName}</code>
          </div>
          <div className="meta-line">
            <span className="muted">Runtime Status</span>
            <span
              className={`pill ${
                state.phase === "launched" || state.phase === "installed"
                  ? "status-online"
                  : state.phase === "checking"
                    ? "status-maintenance"
                    : "status-offline"
              }`}
            >
              {state.phase === "checking" && "Checking device…"}
              {state.phase === "launched" && "Launched"}
              {state.phase === "installed" && "Installed"}
              {state.phase === "missing" &&
                (state.native ? "Not Installed" : "Browser Preview")}
            </span>
          </div>
        </div>

        {state.phase === "launched" && (
          <p className="callout callout-ok">{state.message}</p>
        )}
        {state.phase === "installed" && state.message && (
          <p className="callout callout-warn">{state.message}</p>
        )}
        {state.phase === "missing" && (
          <p className="callout">
            {state.message ??
              (state.native
                ? `Install the companion APK (${companionPackageName}) to play ${title.name} natively via Adobe AIR 51.1.`
                : `In the native Flash Arcade Android app, this button hands a single-use signed ticket directly to ${companionPackageName}.`)}
          </p>
        )}

        {companionDownload && (
          <div className="download-box">
            <div className="meta-line">
              <span className="muted">Version</span>
              <code>{companionDownload.version}</code>
            </div>
            <div className="meta-line">
              <span className="muted">SHA-256</span>
              <code className="checksum">{companionDownload.sha256}</code>
            </div>
            <a
              className="secondary-link"
              href={companionDownload.downloadUrl}
              target="_blank"
              rel="noreferrer"
            >
              <ExternalIcon size={15} />
              <span>Download Companion APK</span>
            </a>
          </div>
        )}

        {!companionDownload && (
          <p className="small muted">
            Companion APK download URL and SHA-256 checksum will appear here once published by your
            Hub at <code>/api/config/public</code>. You can also build it locally with{" "}
            <code>apps/android/air-packager/package-air-android.mjs</code>.
          </p>
        )}

        <div className="modal-actions">
          <button
            type="button"
            className="primary-btn"
            disabled={busy || state.phase === "checking"}
            onClick={handleManualLaunch}
          >
            {busy ? "Launching…" : "Launch Companion"}
          </button>
          <button type="button" onClick={onClose}>
            Close
          </button>
        </div>
      </div>
    </div>
  );
}
