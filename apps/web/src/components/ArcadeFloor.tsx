import { useRef, useState, type CSSProperties, type PointerEvent } from "react";
import type { CatalogTitleSummary as Title, DeliveryChannel, PlayerPublic } from "@flash-arcade/shared";
import { hubApi } from "../api.js";
import { titleArtwork } from "../artwork.js";
import {
  canPlayerLaunchTitle,
  featuredTitle,
  filterCatalogTitles,
  selectPreferredChannel,
} from "../catalog-helpers.js";
import { CabinetArt } from "./CabinetArt.js";
import { Icon } from "./Icon.js";
import { Segmented } from "./Segmented.js";

// Player-facing summaries keep the catalog's integration and licensing notes out of the spotlight.
const introductions: Readonly<Record<string, string>> = {
  "empires-and-allies": "Build your island base, form alliances and fight at sea.",
  "social-empires": "Raise an army of knights and dragons to defend your kingdom.",
  "social-wars": "Assemble a mech squad and raid rival bases with Friends.",
  farmville: "Grow seasonal crops, raise animals and visit your Friends’ farms.",
  "backyard-monsters": "Build a monster army and protect your yard from rival attacks.",
  "pet-society": "Care for a pet, decorate your home and enter races.",
  "restaurant-city": "Run a café with Friends, trade ingredients and learn new recipes.",
  "millionaire-city": "Buy property and build your own city.",
  "wild-ones": "Take turns lining up shots against other Players in live matches.",
  "ninja-saga": "Train your shinobi, join a clan and duel other Players.",
  "car-town": "A garage simulation planned for a later release.",
  "tetris-battle": "A competitive stacking game planned for a later release.",
  "neon-nights-club": "A nightclub simulation planned for a later release.",
};

function Status({ title }: { title: Title }) {
  return (
    <span className={`led status-${title.effectiveAvailability.toLowerCase()}`}>
      {title.effectiveAvailability}
    </span>
  );
}

function LaunchControls({
  title,
  player,
  busy,
  launch,
  compact = false,
}: {
  title: Title;
  player: PlayerPublic | null;
  busy: boolean;
  compact?: boolean;
  launch: (title: Title, channel: DeliveryChannel) => void;
}) {
  const preferred = selectPreferredChannel(title);
  if (!canPlayerLaunchTitle(title, player?.role)) {
    const reason =
      title.wave === "deferred"
        ? "Deferred"
        : !title.deliveryChannels.length
          ? "No Delivery Channel"
          : title.desiredAvailability === "Maintenance"
            ? "Under maintenance"
            : "Title offline";
    return (
      <button className="locked" disabled>
        {reason}
      </button>
    );
  }
  return (
    <>
      {[preferred, ...title.deliveryChannels.filter((c) => c !== preferred)].map((channel) => (
        <button
          key={channel}
          className={!compact && channel === preferred ? "primary-btn launch" : "launch"}
          disabled={busy}
          onClick={() => launch(title, channel)}
          title={channel === "Desktop" ? "Open in Flash Arcade Desktop Launcher" : undefined}
        >
          <Icon name={channel === "Web" ? "play" : channel} />
          {channel === "Web"
            ? compact
              ? "Web"
              : "Play on Web"
            : channel === preferred && !compact
              ? `Launch ${channel}`
              : channel}
        </button>
      ))}
    </>
  );
}

interface FloorProps {
  titles: Title[];
  player: PlayerPublic | null;
  selectedSlug?: string;
  onSelect: (slug: string) => void;
  onSignIn: (message: string) => void;
}

export function ArcadeFloor({ titles, player, selectedSlug, onSelect, onSignIn }: FloorProps) {
  const [channel, setChannel] = useState<"All" | DeliveryChannel>("All");
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{
    message: string;
    origin?: string;
    error?: boolean;
    channel?: DeliveryChannel;
  } | null>(null);
  const stage = useRef<HTMLElement>(null);
  const confirmation = useRef<HTMLDialogElement>(null);
  const [failed, setFailed] = useState<Set<string>>(() => new Set());
  function markFailed(src: string) {
    setFailed((previous) => new Set(previous).add(src));
  }
  function artwork(slug: string, large = false): ReturnType<typeof titleArtwork> {
    const art = titleArtwork(slug, large);
    if (art && !failed.has(art.src)) return art;
    if (large && art?.scene) return artwork(slug);
  }
  const swipe = useRef<{ x: number; y: number } | null>(null);

  const visible = filterCatalogTitles(titles, channel, query);
  const featured = featuredTitle(titles, selectedSlug);
  if (!featured) return <main className="panel">No Titles in the catalog.</main>;
  const index = titles.indexOf(featured);

  function cycle(direction: 1 | -1) {
    if (!busy && !confirmation.current?.open)
      inspect(titles[(index + direction + titles.length) % titles.length], false);
  }

  function finishSwipe(event: PointerEvent<HTMLDivElement>) {
    const start = swipe.current;
    swipe.current = null;
    if (!start) return;
    const dx = event.clientX - start.x;
    const dy = event.clientY - start.y;
    if (Math.abs(dx) > Math.max(48, Math.abs(dy) * 1.5)) cycle(dx < 0 ? 1 : -1);
  }

  function inspect(title: Title, goToStage = true) {
    onSelect(title.slug);
    setFeedback(null);
    if (goToStage) {
      stage.current?.focus({ preventScroll: true });
      stage.current?.scrollIntoView({ block: "start" });
    }
  }

  async function launch(title: Title, channel: DeliveryChannel) {
    inspect(title);
    if (!player) {
      onSignIn(
        `Sign in to launch ${title.name} on ${channel}.${channel === "Desktop" ? " You'll need the Desktop Launcher installed." : ""}`,
      );
      return;
    }
    setBusy(true);
    setFeedback({ message: `Requesting a ${channel} Launch Ticket for ${title.name}…` });
    try {
      const result = await hubApi.launchTitle(title.slug, channel);
      setFeedback({
        channel: result.channel,
        message:
          channel === "Desktop"
            ? "Allow your browser to open the Flash Arcade Desktop Launcher. If nothing happens, check that it’s installed."
            : "If the Title didn’t open, allow pop-ups for this site.",
        origin: result.titleOrigin,
      });
      if (channel === "Desktop") window.location.href = result.launchUrl;
      else window.open(result.launchUrl, "_blank", "noopener,noreferrer");
    } catch (err) {
      setFeedback({ error: true, message: err instanceof Error ? err.message : "Launch failed." });
    } finally {
      setBusy(false);
    }
  }

  async function resetGameSave(title: Title) {
    confirmation.current?.close();
    setBusy(true);
    setFeedback({ message: "Requesting Game Save reset…" });
    try {
      const result = await hubApi.resetGameSave(title.slug);
      setFeedback({
        message: `Game Save reset approved for ${title.name}. Next reset available ${new Date(result.nextAllowedResetAt).toLocaleString()}.`,
      });
    } catch (err) {
      setFeedback({ error: true, message: err instanceof Error ? err.message : "Game Save reset failed." });
    } finally {
      setBusy(false);
    }
  }

  const actions = { player, busy, launch };

  const art = artwork(featured.slug, true);
  const desktopOnly = featured.deliveryChannels.length === 1 && featured.deliveryChannels[0] === "Desktop";
  const reset = player && featured.integrated && featured.wave !== "deferred";
  return (
    <main className="floor">
      <section
        className="spotlight"
        ref={stage}
        data-title={featured.slug}
        aria-label="Featured Title"
        aria-roledescription="carousel"
        tabIndex={-1}
        onKeyDown={(e) => {
          if (e.target instanceof HTMLInputElement || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey)
            return;
          if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
            e.preventDefault();
            cycle(e.key === "ArrowLeft" ? -1 : 1);
          }
        }}
      >
        <div className="spotlight-info">
          <div className="toolbar">
            <span className="plate">Featured Title</span>
            {titles.length > 1 && (
              <div
                className="title-rail"
                style={{ "--count": titles.length, "--position": index } as CSSProperties}
              >
                {titles.map((t) => (
                  <span key={t.slug} />
                ))}
                <input
                  type="range"
                  aria-label="Featured Title position"
                  aria-valuetext={`${featured.name}, ${index + 1} of ${titles.length}`}
                  min={0}
                  max={titles.length - 1}
                  value={index}
                  disabled={busy}
                  onChange={(e) => inspect(titles[e.currentTarget.valueAsNumber], false)}
                />
              </div>
            )}
            <div className="stage-switch">
              <button
                className="ghost"
                aria-label="Previous Title"
                disabled={busy}
                onClick={() => cycle(-1)}
              >
                <Icon name="previous" />
              </button>
              <span className="number" aria-hidden="true">
                <CabinetArt slug={featured.slug} index={index} /> / {titles.length}
              </span>
              <button className="ghost" aria-label="Next Title" disabled={busy} onClick={() => cycle(1)}>
                <Icon name="next" />
              </button>
            </div>
          </div>
          <div className="title-copy" aria-live="polite" aria-atomic="true">
            <h1>{featured.name}</h1>
            <p>{introductions[featured.slug] ?? featured.description}</p>
          </div>
          <div className="specs">
            <Status title={featured} />
            <span className="channels">{featured.deliveryChannels.join(" / ")}</span>
            <span className="runtime">{featured.clientRuntimes.join(" / ")}</span>
          </div>
          <div className="row hero-actions">
            <LaunchControls {...actions} title={featured} />
            {reset && (
              <button
                className="ghost reset"
                aria-label="Reset Game Save"
                title="Reset Game Save"
                disabled={busy}
                onClick={() => confirmation.current?.showModal()}
              >
                <Icon name="reset" />
                <span>Reset Game Save</span>
              </button>
            )}
          </div>
          {desktopOnly && (
            <p className="small muted requirement">Requires the Flash Arcade Desktop Launcher</p>
          )}
        </div>
        <div
          className={`stage-art ${!art ? "no-art" : art.scene && art.width >= 1200 ? "scene" : "cover"}`}
          onPointerDown={(e) => {
            if (e.isPrimary && e.pointerType !== "mouse") {
              swipe.current = { x: e.clientX, y: e.clientY };
              e.currentTarget.setPointerCapture(e.pointerId);
            }
          }}
          onPointerCancel={() => {
            swipe.current = null;
          }}
          onPointerUp={finishSwipe}
        >
          {art ? (
            <img
              key={art.src}
              className="stage-image"
              style={{ maxWidth: Math.floor(art.width / 2), maxHeight: Math.floor(art.height / 2) }}
              src={art.src}
              alt=""
              fetchPriority="high"
              draggable={false}
              onError={() => markFailed(art.src)}
            />
          ) : (
            <dl>
              <dt>Title</dt>
              <dd>{featured.name}</dd>
              <dt>Tier</dt>
              <dd className="number">{featured.tier}</dd>
              <dt>Wave</dt>
              <dd className="number">{featured.wave}</dd>
            </dl>
          )}
        </div>
      </section>

      {feedback && (
        <div
          className={`feedback ${feedback.origin ? "receipt" : "banner"} ${feedback.error ? "err" : ""}`}
          role={feedback.error ? "alert" : "status"}
        >
          <div>
            {feedback.channel && <h2>{feedback.channel} Launch Ticket issued</h2>}
            <p>{feedback.message}</p>
            {feedback.origin && (
              <div className="stub small">
                <span>Title origin</span>
                <code>{feedback.origin}</code>
              </div>
            )}
          </div>
          <button
            disabled={busy}
            className="ghost"
            aria-label="Dismiss launch feedback"
            onClick={() => setFeedback(null)}
          >
            <Icon name="close" />
          </button>
        </div>
      )}
      <dialog ref={confirmation} aria-labelledby="reset-title" className="panel">
        <h2 id="reset-title">Reset Game Save?</h2>
        <p>
          This erases all progress in <strong>{featured.name}</strong> for{" "}
          <strong>{player?.username}</strong>, including character slots. You can’t undo this.
        </p>
        <div className="row">
          <button onClick={() => confirmation.current?.close()}>Cancel</button>
          <button className="danger" onClick={() => resetGameSave(featured)}>
            Reset Game Save
          </button>
        </div>
      </dialog>
      <section aria-labelledby="floor-heading" className="catalog">
        <div className="toolbar floor-heading">
          <h2 id="floor-heading">
            Arcade Floor{" "}
            <span className="number" aria-live="polite">
              {visible.length} {visible.length === 1 ? "Title" : "Titles"}
            </span>
          </h2>
          <div className="summary">
            {(["Online", "Maintenance", "Offline"] as const).map((status) => (
              <span key={status} className={`led status-${status.toLowerCase()}`}>
                <b className="number">{visible.filter((t) => t.effectiveAvailability === status).length}</b>
                {status}
              </span>
            ))}
          </div>
        </div>
        <div className="toolbar controls">
          <label className="search">
            <Icon name="search" />
            <input
              aria-label="Search Titles"
              type="search"
              placeholder="Search Titles"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </label>
          <div className="filters">
            <Segmented
              label="Delivery Channel"
              options={["All", "Web", "Desktop", "Android"] as const}
              value={channel}
              onChange={setChannel}
            />
          </div>
        </div>
        <div className="grid">
          {visible.map((title) => {
            const cover = artwork(title.slug);
            const enabled = canPlayerLaunchTitle(title, player?.role);
            return (
              <article
                key={title.slug}
                data-title={title.slug}
                className="cabinet"
                data-selected={title === featured}
              >
                {cover && (
                  <button
                    className="marquee"
                    aria-label={`Inspect ${title.name}`}
                    disabled={busy}
                    onClick={() => inspect(title)}
                  >
                    <img
                      src={cover.src}
                      alt=""
                      draggable={false}
                      loading="lazy"
                      onError={() => markFailed(cover.src)}
                    />
                  </button>
                )}
                <div className="console">
                  <h3>
                    <button
                      className={cover ? "inspect" : "inspect marquee-text"}
                      aria-label={`Inspect ${title.name}${cover ? " details" : ""}`}
                      disabled={busy}
                      onClick={() => inspect(title)}
                    >
                      {title.name}
                      <Icon name="next" />
                    </button>
                  </h3>
                  <div className="cabinet-data">
                    <Status title={title} />
                    <span>Tier {title.tier}</span>
                  </div>
                  {!enabled && <span className="small muted">{title.deliveryChannels.join(" / ")}</span>}
                  <div className="cabinet-actions" role="group" aria-label="Delivery Channels">
                    <LaunchControls {...actions} compact title={title} />
                  </div>
                </div>
              </article>
            );
          })}
        </div>
        {!visible.length && (
          <div className="panel empty">
            <h3>
              {channel === "Android" && !titles.some((t) => t.deliveryChannels.includes("Android"))
                ? "No Titles are available on Android yet."
                : "No Titles match your search."}
            </h3>
            <button
              onClick={() => {
                setQuery("");
                setChannel("All");
              }}
            >
              Show all Titles
            </button>
          </div>
        )}
        <div className="tier-counts">
          {[1, 2, 3].map((tier) => (
            <span key={tier}>
              Tier {tier} <b className="number">{visible.filter((t) => t.tier === tier).length}</b>
            </span>
          ))}
        </div>
      </section>
    </main>
  );
}
