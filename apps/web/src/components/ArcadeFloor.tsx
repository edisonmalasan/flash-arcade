import { useRef, useState, type PointerEvent } from "react";
import type { CatalogTitleSummary as Title, DeliveryChannel, PlayerPublic } from "@flash-arcade/shared";
import { hubApi } from "../api.js";
import {
  canPlayerLaunchTitle,
  featuredTitle,
  filterCatalogTitles,
  selectPreferredChannel,
} from "../catalog-helpers.js";
import { CabinetArt } from "./CabinetArt.js";
import { Icon } from "./Icon.js";

function Status({ title }: { title: Title }) {
  return (
    <span className={`pill status-${title.effectiveAvailability.toLowerCase()}`}>
      {title.effectiveAvailability}
    </span>
  );
}

function Channels({ title }: { title: Title }) {
  return (
    <div className="channels" aria-label="Delivery Channels">
      {title.deliveryChannels.map((channel) => (
        <span key={channel}>
          <Icon name={channel} size={15} />
          {channel}
        </span>
      ))}
    </div>
  );
}

interface LaunchProps {
  title: Title;
  player: PlayerPublic | null;
  busy: boolean;
  compact?: boolean;
  launch: (title: Title, channel: DeliveryChannel) => void;
}

function LaunchControls({ title, player, busy, launch, compact }: LaunchProps) {
  const channel = selectPreferredChannel(title);
  if (!canPlayerLaunchTitle(title, player?.role)) {
    const reason =
      title.wave === "deferred"
        ? "Deferred · Tier 3"
        : !title.deliveryChannels.length
          ? "No Delivery Channel"
          : title.desiredAvailability === "Maintenance"
            ? "Under maintenance"
            : "Title offline";
    return <button disabled>{reason}</button>;
  }
  return (
    <>
      <button className="primary-btn launch" disabled={busy} onClick={() => launch(title, channel)}>
        <Icon name={channel === "Web" ? "play" : channel} size={16} />
        {channel === "Web" ? (compact ? "Play" : "Play on Web") : `Launch ${channel}`}
      </button>
      {channel === "Web" && title.deliveryChannels.includes("Desktop") && (
        <button disabled={busy} onClick={() => launch(title, "Desktop")}>
          <Icon name="Desktop" />
          Desktop
        </button>
      )}
    </>
  );
}

// Only transform the illustrated layers. Pointer movement never updates React state.
function trackDepth(event: PointerEvent<HTMLDivElement>) {
  if (event.pointerType !== "mouse" || window.matchMedia("(prefers-reduced-motion: reduce)").matches)
    return;
  const { currentTarget: stage, clientX, clientY } = event;
  const bounds = stage.getBoundingClientRect();
  stage.style.setProperty("--dx", `${Math.round(12 * ((clientX - bounds.left) / bounds.width - 0.5))}px`);
  stage.style.setProperty("--dy", `${Math.round(8 * ((clientY - bounds.top) / bounds.height - 0.5))}px`);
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
  const [feedback, setFeedback] = useState<{ message: string; origin?: string; error?: boolean } | null>(
    null,
  );
  const stage = useRef<HTMLElement>(null);
  const confirmation = useRef<HTMLDialogElement>(null);
  const swipe = useRef<{ x: number; y: number } | null>(null);

  const visible = filterCatalogTitles(titles, channel, query);
  const featured = featuredTitle(titles, selectedSlug);
  if (!featured) return <main className="panel">No Titles in the catalog.</main>;
  const index = titles.indexOf(featured);

  function cycle(direction: 1 | -1) {
    if (!busy) inspect(titles[(index + direction + titles.length) % titles.length], false);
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
        message: `${result.channel} Launch Ticket issued for ${title.name}. ${channel === "Desktop" ? "Allow your browser to open the Flash Arcade Desktop Launcher. If nothing happens, check that it’s installed." : "Allow pop-ups for this site if the Title doesn't open."}`,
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
  return (
    <main className="floor">
      <section
        className="spotlight"
        ref={stage}
        data-title={featured.slug}
        aria-label="Featured Title"
        tabIndex={-1}
        onKeyDown={(e) => {
          if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
          if (e.key === "ArrowLeft") cycle(-1);
          if (e.key === "ArrowRight") cycle(1);
        }}
      >
        <div
          className="stage-art"
          key={featured.slug}
          onPointerMove={trackDepth}
          onPointerDown={(e) => {
            if (e.isPrimary && e.pointerType !== "mouse") swipe.current = { x: e.clientX, y: e.clientY };
          }}
          onPointerCancel={() => {
            swipe.current = null;
          }}
          onPointerUp={finishSwipe}
          onPointerLeave={(e) => {
            e.currentTarget.style.removeProperty("--dx");
            e.currentTarget.style.removeProperty("--dy");
          }}
        >
          <CabinetArt slug={featured.slug} />
        </div>
        <div className="spotlight-info">
          <div className="row">
            <span className="plate">
              <Icon name="star" size={16} /> Featured Title
            </span>
            <Status title={featured} />
          </div>
          <div aria-live="polite" aria-atomic="true">
            <div className="title-copy" key={featured.slug}>
              <h1>{featured.name}</h1>
              <p>{featured.description}</p>
            </div>
          </div>
          <div className="specs">
            <Channels title={featured} />
            <span className="runtime" aria-label="Client Runtimes">
              {featured.clientRuntimes.join(" / ")}
            </span>
          </div>
          <div className="row hero-actions">
            <LaunchControls {...actions} title={featured} />
            {player && featured.integrated && featured.wave !== "deferred" && (
              <button
                className="ghost reset"
                disabled={busy}
                onClick={() => confirmation.current?.showModal()}
              >
                <Icon name="reset" size={16} />
                Reset Game Save
              </button>
            )}
          </div>
          {featured.deliveryChannels.length === 1 && featured.deliveryChannels.includes("Desktop") && (
            <p className="small muted">Requires the Flash Arcade Desktop Launcher.</p>
          )}
        </div>
        <div className="stage-switch">
          <button aria-label="Previous Title" disabled={busy} onClick={() => cycle(-1)}>
            <Icon name="previous" />
          </button>
          <span className="number">
            {String(index + 1).padStart(2, "0")} / {titles.length}
          </span>
          <button aria-label="Next Title" disabled={busy} onClick={() => cycle(1)}>
            <Icon name="next" />
          </button>
        </div>
      </section>
      {feedback && (
        <div
          className={`banner feedback ${feedback.error ? "err" : busy ? "" : "ok"}`}
          role={feedback.error ? "alert" : "status"}
        >
          {feedback.origin && (
            <svg className="ticket" aria-hidden="true" width="48" height="36" viewBox="0 0 48 36">
              <path fill="currentColor" d="M2 5h44v9h-4v8h4v9H2v-9h4v-8H2z" />
              <path
                fill="var(--ink)"
                d="M33 5h2v4h-2zm0 7h2v4h-2zm0 8h2v4h-2zm0 7h2v4h-2zM19 9h8l-6 7h6L14 28l4-9h-6z"
              />
            </svg>
          )}
          <div>
            {feedback.message}
            {feedback.origin && (
              <div className="small">
                Title origin <code>{feedback.origin}</code>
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
          This will erase all progress in <strong>{featured.name}</strong> for{" "}
          <strong>{player?.username}</strong>, including any character slots. You can’t undo this.
        </p>
        <div className="row">
          <button onClick={() => confirmation.current?.close()}>Cancel</button>
          <button className="danger" onClick={() => resetGameSave(featured)}>
            Reset Game Save
          </button>
        </div>
      </dialog>
      <section aria-labelledby="floor-heading" className="catalog">
        <div className="toolbar">
          <h2 id="floor-heading">
            <Icon name="floor" size={28} />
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
            <Icon name="search" size={20} />
            <input
              aria-label="Search Titles"
              type="search"
              placeholder="Search Titles…"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </label>
          <div className="filters" role="group" aria-label="Delivery Channel">
            {(["All", "Web", "Desktop", "Android"] as const).map((c) => (
              <button key={c} aria-pressed={channel === c} onClick={() => setChannel(c)}>
                {c !== "All" && <Icon name={c} size={16} />}
                {c}
              </button>
            ))}
          </div>
        </div>
        <div className="grid">
          {visible.map((title) => (
            <article key={title.slug} data-title={title.slug} className="cabinet">
              <button
                className="marquee"
                aria-label={`Inspect ${title.name}`}
                disabled={busy}
                onClick={() => inspect(title)}
              >
                <CabinetArt slug={title.slug} />
                <span className="inspect-tag">
                  Inspect <Icon name="next" size={14} />
                </span>
              </button>
              <Status title={title} />
              <div className="console">
                <h3>{title.name}</h3>
                <div className="cabinet-data">
                  <Channels title={title} />
                  <span className="small muted">Tier {title.tier}</span>
                </div>
                <div className="cabinet-actions">
                  <LaunchControls {...actions} compact title={title} />
                  <button
                    className="inspect"
                    aria-label={`Inspect ${title.name} details`}
                    title="Inspect"
                    disabled={busy}
                    onClick={() => inspect(title)}
                  >
                    <Icon name="inspect" />
                  </button>
                </div>
              </div>
            </article>
          ))}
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
