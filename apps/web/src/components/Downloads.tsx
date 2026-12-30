import type { CatalogTitleSummary as Title, DeliveryChannel, PlayerPublic } from "@flash-arcade/shared";
import { useEffect, useRef, useState, type ReactNode } from "react";
import type { PublicAppDownload, PublicConfigResponse } from "../api.js";
import { appRuntime, installedAppUrl } from "../app-launch.js";
import { useHub } from "../HubContext.js";
import { canPlayerLaunchTitle } from "../catalog-helpers.js";
import type { AppChannel, AppTarget } from "../routes.js";
import { Icon } from "./Icon.js";
import { TitleImage } from "./TitleImage.js";

interface DownloadsProps {
  player: PlayerPublic | null;
  titles: Title[] | null;
  config: PublicConfigResponse | null | undefined;
  target?: AppTarget;
  resume?: DeliveryChannel;
  onSignIn: (open: DeliveryChannel) => void;
}

const platforms = {
  Desktop: { name: "Flash Arcade Desktop", os: "Windows 10/11 · x64", filename: "FlashArcade-Setup.exe" },
  Android: { name: "Flash Arcade Android", os: "Android 9+", filename: "FlashArcade.apk" },
};

function DownloadAction({
  download,
  loading,
  primary = false,
}: {
  download: PublicAppDownload;
  loading: boolean;
  primary?: boolean;
}) {
  const { available, url, filename } = download;
  if (loading)
    return (
      <span role="status" className="muted">
        Checking release…
      </span>
    );
  if (!available || !url || !/^(https?:\/\/|\/(?!\/))/i.test(url)) {
    return (
      <div className="pending-release">
        <strong>Release pending upload</strong>
        <span className="small muted">
          Build {filename} via GitHub Actions <code>build-apps.yml</code>
        </span>
      </div>
    );
  }
  return (
    <a
      className={primary ? "download-link primary-btn" : "download-link"}
      href={url}
      download={filename}
      rel="noopener noreferrer"
    >
      <Icon name="download" />
      <span>Download {filename}</span>
    </a>
  );
}

function ReleaseCard({
  channel,
  download,
  loading,
  children,
}: {
  channel: AppChannel;
  download: PublicAppDownload;
  loading: boolean;
  children: ReactNode;
}) {
  const platform = platforms[channel];
  return (
    <section className="panel download-card" aria-label={platform.name}>
      <h2>{platform.name}</h2>
      <div className="card-head metadata">
        <span>{platform.os}</span>
        {download.version && <span className="number">v{download.version}</span>}
      </div>
      <DownloadAction download={download} loading={loading} />
      {children}
      {download.notes && (
        <details className="small">
          <summary>Release notes</summary>
          <p className="muted">{download.notes}</p>
        </details>
      )}
      <div className="checksum small">
        <strong>SHA-256</strong>
        {download.sha256 ? (
          <code>{download.sha256}</code>
        ) : (
          <span className="muted">Pending publication</span>
        )}
      </div>
    </section>
  );
}

function release(channel: AppChannel, entry?: PublicAppDownload): PublicAppDownload {
  return {
    available: false,
    version: "",
    url: null,
    sha256: null,
    notes: "",
    ...entry,
    filename: entry?.filename || platforms[channel].filename,
  };
}

function LaunchOptions({
  title,
  channel,
  download,
  loading,
  player,
  resume,
  onSignIn,
}: {
  title: Title;
  channel: AppChannel;
  download: PublicAppDownload;
  loading: boolean;
} & Pick<DownloadsProps, "player" | "resume" | "onSignIn">) {
  const { api } = useHub();
  const [busy, setBusy] = useState(false);
  const [receipt, setReceipt] = useState<{
    channel: DeliveryChannel;
    origin?: string;
    message: string;
    error?: boolean;
  }>();
  const resumed = useRef(false);
  const active = useRef(false);
  const playable = canPlayerLaunchTitle(title, player?.role);
  const web = title.deliveryChannels.includes("Web");
  const installer = <DownloadAction primary download={download} loading={loading} />;
  const showInReceipt = receipt && receipt.channel !== "Web";

  async function launch(choice: DeliveryChannel) {
    if (busy || !playable || !title.deliveryChannels.includes(choice)) return;
    if (!player) return onSignIn(choice);
    setBusy(true);
    setReceipt(undefined);
    try {
      const issued = await api.launchTitle(title.slug, choice);
      if (!active.current) return;
      if (issued.channel !== choice || issued.titleSlug !== title.slug) {
        throw new Error("The Launch Ticket did not match this Title and Delivery Channel.");
      }
      if (choice === "Web") {
        window.open(issued.launchUrl, "_blank", "noopener,noreferrer");
      } else {
        window.location.href = installedAppUrl(issued);
      }
      setReceipt({
        channel: choice,
        origin: issued.titleOrigin,
        message:
          choice === "Web"
            ? "Allow pop-ups for Flash Arcade if the new tab didn’t open."
            : "Allow the browser to open the app. If nothing happens, install it and try again.",
      });
    } catch (err) {
      setReceipt({
        channel: choice,
        error: true,
        message: err instanceof Error ? err.message : "Could not issue a Launch Ticket.",
      });
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);

  useEffect(() => {
    if (!resume || !player || resumed.current || (resume !== channel && resume !== "Web")) return;
    resumed.current = true;
    void launch(resume);
  }, [resume, player, channel]);

  return (
    <section
      className="panel target-handoff"
      data-title={title.slug}
      aria-label="Selected Title launch options"
    >
      <div className="target-head">
        <TitleImage slug={title.slug} />
        <div>
          <h2>{title.name}</h2>
          <span className="metadata">
            {channel} · {appRuntime(title, channel)}
          </span>
        </div>
      </div>
      <div className="row target-actions">
        {!showInReceipt && installer}
        {playable && (
          <button type="button" disabled={busy} onClick={() => void launch(channel)}>
            <Icon name={channel} />
            {busy
              ? "Preparing Launch Ticket…"
              : channel === "Desktop"
                ? "Already installed? Open in Flash Arcade Desktop"
                : "Already installed? Open in Flash Arcade App"}
          </button>
        )}
        {playable && web && (
          <button type="button" className="ghost" disabled={busy} onClick={() => void launch("Web")}>
            <Icon name="Web" />
            Or play now on Web
          </button>
        )}
      </div>
      {!playable && (
        <p className="muted">
          {title.name} is {title.effectiveAvailability === "Maintenance" ? "under maintenance" : "offline"}.
          You can still install the app.
        </p>
      )}
      {receipt && (
        <div
          className={`feedback downloads-receipt ${receipt.error ? "banner err" : "receipt"}`}
          role={receipt.error ? "alert" : "status"}
        >
          <div>
            <h3>
              {receipt.error
                ? `${title.name} launch failed`
                : `${receipt.channel} Launch Ticket issued · ${title.name}`}
            </h3>
            <p>{receipt.message}</p>
            {showInReceipt && installer}
            {receipt.origin && (
              <div className="stub small">
                Title origin <code>{receipt.origin}</code>
              </div>
            )}
          </div>
          <button
            type="button"
            className="ghost"
            aria-label="Dismiss launch receipt"
            onClick={() => setReceipt(undefined)}
          >
            <Icon name="close" />
          </button>
        </div>
      )}
    </section>
  );
}

export function Downloads({ player, titles, config, target, resume, onSignIn }: DownloadsProps) {
  const loading = config === undefined;
  const downloads = {
    Desktop: release("Desktop", config?.downloads?.windows),
    Android: release("Android", config?.downloads?.android),
  };
  const companions = Object.entries(config?.downloads?.androidAirRunners ?? {});
  const selected = target && titles?.find((title) => title.slug === target.slug);

  return (
    <main className="downloads">
      {target &&
        (!titles ? (
          <p role="status">Loading Title…</p>
        ) : selected && selected.wave !== "deferred" && selected.deliveryChannels.includes(target.channel) ? (
          <LaunchOptions
            key={selected.slug + target.channel}
            title={selected}
            channel={target.channel}
            download={downloads[target.channel]}
            loading={loading}
            player={player}
            resume={resume}
            onSignIn={onSignIn}
          />
        ) : (
          <p className="banner" role="status">
            {selected?.name ?? "This Title"} isn’t available on {target.channel}.
          </p>
        ))}
      <div className="downloads-grid">
        <ReleaseCard channel="Desktop" download={downloads.Desktop} loading={loading}>
          <p>
            Play all 13 Titles on Windows. Run the installer, sign in, and select a Title. Web-native HTML5
            Titles and Wild Ones open on Web.
          </p>
          <dl className="download-meta">
            <dt>Flash Player 32</dt>
            <dd>
              FarmVille, Backyard Monsters, Social Empires, Social Wars, Pet Society, Millionaire City,
              Empires &amp; Allies and Restaurant City
            </dd>
            <dt>Adobe AIR</dt>
            <dd>Ninja Saga</dd>
          </dl>
        </ReleaseCard>
        <ReleaseCard channel="Android" download={downloads.Android} loading={loading}>
          <p>
            Open the APK to install Flash Arcade. Sign in with the same Player details to see your Cross-Title
            Friends.
          </p>
          <dl className="download-meta">
            <dt>Built-in Ruffle WASM &amp; Native HTML5 WebView</dt>
            <dd>
              Empires &amp; Allies, Social Empires, Social Wars, Pet Society, Restaurant City, Millionaire
              City, Wild Ones, Torque Yard, Tetris Battle and Neon Nights Club
            </dd>
            <dt>Native Adobe AIR handoff</dt>
            <dd>Ninja Saga and Backyard Monsters</dd>
            <dt>Windows Desktop only</dt>
            <dd>
              FarmVille requires Windows Flash Player 32 PPAPI in FlashArcade-Setup.exe and cannot run on
              Android.
            </dd>
          </dl>
          {companions.length > 0 && (
            <details className="air-companions small">
              <summary>Adobe AIR companion packages</summary>
              {companions.map(([slug, item]) => (
                <div key={slug}>
                  <DownloadAction download={item} loading={loading} />
                </div>
              ))}
            </details>
          )}
        </ReleaseCard>
      </div>
    </main>
  );
}
