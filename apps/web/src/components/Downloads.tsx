import type { CatalogTitleSummary as Title, DeliveryChannel, PlayerPublic } from "@flash-arcade/shared";
import { useEffect, useRef, useState } from "react";
import type { PublicAppDownload, PublicConfigResponse } from "../api.js";
import { useHub } from "../HubContext.js";
import { canPlayerLaunchTitle } from "../catalog-helpers.js";
import type { AppChannel, AppTarget } from "../routes.js";
import { Icon } from "./Icon.js";
import { TitleImage } from "./TitleImage.js";

const DEFAULT_WINDOWS_DOWNLOAD: PublicAppDownload = {
  available: false,
  filename: "FlashArcade-Setup.exe",
  version: "0.1.0",
  url: null,
  sha256: null,
  notes: "Windows 10/11 x64 desktop app with managed Flash Player 32 & Adobe AIR runtimes for all 10 Titles.",
};

const DEFAULT_ANDROID_DOWNLOAD: PublicAppDownload = {
  available: false,
  filename: "FlashArcade.apk",
  version: "0.1.0",
  url: null,
  sha256: null,
  notes:
    "Bundled Android app with Flash Arcade login, Cross-Title Friends, built-in Ruffle WASM + touch controls, and native Adobe AIR handoff.",
};

interface DownloadsProps {
  player: PlayerPublic | null;
  titles: Title[] | null;
  config: PublicConfigResponse | null | undefined;
  target?: AppTarget;
  resume?: DeliveryChannel;
  onSignIn: (open: DeliveryChannel) => void;
}

function DownloadAction({
  download,
  primary = true,
  label,
}: {
  download: PublicAppDownload;
  primary?: boolean;
  label: string;
}) {
  if (download.available && download.url) {
    return (
      <a
        className={`btn-link ${primary ? "primary-btn" : ""}`}
        href={download.url}
        download={download.filename}
        rel="noopener noreferrer"
      >
        <Icon name="play" />
        {label}
      </a>
    );
  }
  return (
    <button type="button" className={primary ? "primary-btn" : undefined} disabled>
      {download.filename} · Build via GitHub Actions
    </button>
  );
}

export function Downloads({ player, titles, config, target, resume, onSignIn }: DownloadsProps) {
  const { api: hubApi } = useHub();
  const [busy, setBusy] = useState(false);
  const [receipt, setReceipt] = useState<{
    titleName: string;
    channel: DeliveryChannel;
    origin: string;
    message: string;
    error?: boolean;
  } | null>(null);
  const resumedKey = useRef<string | null>(null);

  const windowsDownload = config?.downloads.windows ?? DEFAULT_WINDOWS_DOWNLOAD;
  const androidDownload = config?.downloads.android ?? DEFAULT_ANDROID_DOWNLOAD;
  const airRunners = Object.entries(config?.downloads.androidAirRunners ?? {});

  const selectedTitle = target && titles ? titles.find((t) => t.slug === target.slug) ?? null : null;
  const desktopTitles = (titles ?? []).filter((t) => t.deliveryChannels.includes("Desktop"));
  const androidTitles = (titles ?? []).filter((t) => t.deliveryChannels.includes("Android"));
  const desktopOnlyTitles = (titles ?? []).filter(
    (t) =>
      t.wave !== "deferred" &&
      t.deliveryChannels.includes("Desktop") &&
      !t.deliveryChannels.includes("Android") &&
      !t.deliveryChannels.includes("Web"),
  );

  async function launchChannel(title: Title, channel: DeliveryChannel) {
    if (!player) {
      onSignIn(channel);
      return;
    }
    setBusy(true);
    setReceipt(null);
    try {
      const issued = await hubApi.launchTitle(title.slug, channel);
      if (channel === "Web") {
        window.open(issued.launchUrl, "_blank", "noopener,noreferrer");
        setReceipt({
          titleName: title.name,
          channel,
          origin: issued.titleOrigin,
          message: "Opened in a new browser tab. Allow pop-ups for this site if it did not appear.",
        });
      } else {
        window.location.href = issued.launchUrl;
        setReceipt({
          titleName: title.name,
          channel,
          origin: issued.titleOrigin,
          message:
            channel === "Desktop"
              ? `Allow your browser to open Flash Arcade Desktop. If nothing appeared, download ${windowsDownload.filename} below first.`
              : `Allow your device to open Flash Arcade Android. If the app isn’t installed yet, download ${androidDownload.filename} below first.`,
        });
      }
    } catch (err) {
      setReceipt({
        titleName: title.name,
        channel,
        origin: "",
        error: true,
        message: err instanceof Error ? err.message : "Could not issue a Launch Ticket.",
      });
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => {
    if (!resume || !selectedTitle || !player) return;
    const key = `${selectedTitle.slug}:${resume}`;
    if (resumedKey.current === key) return;
    resumedKey.current = key;
    void launchChannel(selectedTitle, resume);
  }, [resume, selectedTitle, player]);

  const targetDownload: PublicAppDownload | null =
    target?.channel === "Desktop"
      ? windowsDownload
      : target?.channel === "Android"
        ? androidDownload
        : null;

  const canLaunchSelected = selectedTitle ? canPlayerLaunchTitle(selectedTitle, player?.role) : false;

  return (
    <main className="downloads">
      <div className="arena-pattern access-heading">
        <span className="plate">Client Apps</span>
        <h1>Get Flash Arcade Apps</h1>
      </div>

      {target && targetDownload && (
        <section className="panel target-handoff" aria-label="Selected Title launch options">
          <div className="target-head">
            <TitleImage slug={target.slug} />
            <div>
              <span className="plate">{target.channel} Launch</span>
              <h2>{selectedTitle?.name ?? target.slug}</h2>
              <p className="muted small">
                {target.channel === "Desktop"
                  ? `Requires the Windows Desktop App (${windowsDownload.filename}) for ${selectedTitle?.clientRuntimes.join(" / ") ?? "native Flash / AIR"}.`
                  : `Available in the bundled Android App (${androidDownload.filename}) via ${selectedTitle?.clientRuntimes.join(" / ") ?? "Android runtime"}.`}
              </p>
            </div>
          </div>
          <div className="row target-actions">
            <DownloadAction
              download={targetDownload}
              primary
              label={`Download ${targetDownload.filename}`}
            />
            {selectedTitle && canLaunchSelected && (
              <button
                type="button"
                disabled={busy}
                onClick={() => void launchChannel(selectedTitle, target.channel as AppChannel)}
              >
                <Icon name={target.channel} />
                {busy
                  ? "Preparing Launch Ticket…"
                  : `Already installed? Open in ${target.channel} App`}
              </button>
            )}
            {selectedTitle && canLaunchSelected && selectedTitle.deliveryChannels.includes("Web") && (
              <button
                type="button"
                className="ghost"
                disabled={busy}
                onClick={() => void launchChannel(selectedTitle, "Web")}
              >
                <Icon name="Web" />
                Play in Web Browser instead
              </button>
            )}
          </div>
          {!targetDownload.available && (
            <p className="small muted">
              Installer upload pending: run the <code>Build Native Apps</code> GitHub Actions workflow and set{" "}
              <code>{target.channel === "Desktop" ? "FA_DOWNLOAD_WINDOWS_URL" : "FA_DOWNLOAD_ANDROID_URL"}</code>{" "}
              in your server <code>.env</code>.
            </p>
          )}
        </section>
      )}

      {receipt && (
        <div
          className={`${receipt.error ? "banner err" : "receipt"} downloads-receipt`}
          role={receipt.error ? "alert" : "status"}
        >
          <div>
            <h2>
              {receipt.error
                ? `${receipt.titleName} launch failed`
                : `${receipt.channel} Launch Ticket issued · ${receipt.titleName}`}
            </h2>
            <p>{receipt.message}</p>
            {receipt.origin && (
              <div className="stub small">
                <span>Title origin</span>
                <code>{receipt.origin}</code>
              </div>
            )}
          </div>
          <button
            type="button"
            className="ghost"
            aria-label="Dismiss launch receipt"
            onClick={() => setReceipt(null)}
          >
            <Icon name="close" />
          </button>
        </div>
      )}

      <div className="downloads-grid">
        <section className="panel download-card" aria-label="Flash Arcade Windows Desktop App">
          <div className="card-head">
            <span className="plate">
              <Icon name="Desktop" /> Windows 10 / 11 (x64)
            </span>
            <span className="small muted number">v{windowsDownload.version}</span>
          </div>
          <h2>{windowsDownload.filename}</h2>
          <p className="muted">{windowsDownload.notes}</p>
          <dl className="download-meta small">
            <div>
              <dt>Supported Titles</dt>
              <dd>
                All <strong className="number">{desktopTitles.length || 9}</strong> Desktop Titles + full Web
                Hub (incl. <em>Social Empires</em>, <em>Social Wars</em>, <em>FarmVille</em>,{" "}
                <em>Pet Society</em>, <em>Millionaire City</em>, <em>Backyard Monsters</em>,{" "}
                <em>Ninja Saga</em>)
              </dd>
            </div>
            <div>
              <dt>SHA-256</dt>
              <dd>
                <code>{windowsDownload.sha256 ?? "Published with release artifact"}</code>
              </dd>
            </div>
          </dl>
          <div className="row">
            <DownloadAction
              download={windowsDownload}
              primary
              label={`Download ${windowsDownload.filename}`}
            />
          </div>
        </section>

        <section className="panel download-card" aria-label="Flash Arcade Bundled Android App">
          <div className="card-head">
            <span className="plate">
              <Icon name="Android" /> Android 9+ (APK)
            </span>
            <span className="small muted number">v{androidDownload.version}</span>
          </div>
          <h2>{androidDownload.filename}</h2>
          <p className="muted">{androidDownload.notes}</p>
          <dl className="download-meta small">
            <div>
              <dt>Playable on Android</dt>
              <dd>
                {androidTitles.length > 0
                  ? androidTitles.map((t) => t.name).join(", ")
                  : "Empires & Allies, Restaurant City, Wild Ones (Ruffle WASM + Touch Pad), Ninja Saga & Backyard Monsters (Adobe AIR Android)"}
              </dd>
            </div>
            <div>
              <dt>PC Desktop Only (not playable on Android Flash)</dt>
              <dd className="muted">
                {desktopOnlyTitles.length > 0
                  ? desktopOnlyTitles.map((t) => t.name).join(", ")
                  : "Social Empires, Social Wars, FarmVille, Pet Society, Millionaire City"}
              </dd>
            </div>
            <div>
              <dt>SHA-256</dt>
              <dd>
                <code>{androidDownload.sha256 ?? "Published with release artifact"}</code>
              </dd>
            </div>
          </dl>
          <div className="row">
            <DownloadAction
              download={androidDownload}
              primary
              label={`Download ${androidDownload.filename}`}
            />
          </div>
          {airRunners.length > 0 && (
            <details className="air-companions small">
              <summary>Optional Adobe AIR Android companion packages</summary>
              <ul>
                {airRunners.map(([slug, item]) => (
                  <li key={slug}>
                    <span>
                      <strong>{item.filename}</strong> ({slug})
                    </span>
                    <DownloadAction download={item} primary={false} label="Download APK" />
                  </li>
                ))}
              </ul>
            </details>
          )}
        </section>
      </div>
    </main>
  );
}
