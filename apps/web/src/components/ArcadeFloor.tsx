import { useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import type { CatalogTitleSummary as Title, DeliveryChannel, PlayerPublic } from "@flash-arcade/shared";
import { useHub } from "../HubContext.js";
import { appRuntime } from "../app-launch.js";
import type { AppTarget, ReturnTo } from "../routes.js";
import { TitleImage } from "./TitleImage.js";
import { TitleSelector } from "./TitleSelector.js";
import {
  cabinetNumber,
  canPlayerLaunchTitle,
  featuredTitle,
  filterCatalogTitles,
  selectPreferredChannel,
  verticalStep,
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
  "car-town": "Tune cars in your Torque Yard garage and hit the drag strip.",
  "tetris-battle": "Battle in the two-minute stack arena or race the clock in Sprint 40L.",
  "neon-nights-club": "Design an isometric nightclub and pack the dance floor with live DJ sets.",
};

function Status({ title }: { title: Title }) {
  return (
    <span className={`led status-${title.effectiveAvailability.toLowerCase()}`}>
      {title.effectiveAvailability}
    </span>
  );
}

// Pull back the cover to reveal the wide shot without moving the channel controls.
function CabinetScreen({ slug, number, selected }: { slug: string; number: string; selected: boolean }) {
  const layered = ["empires-and-allies", "social-empires", "social-wars", "backyard-monsters"].includes(slug);
  return (
    <span className="cabinet-screen" aria-hidden="true">
      <TitleImage slug={slug} large fill />
      {layered && (
        <span className="cover-cut">
          <TitleImage slug={slug} fill fallback={false} />
        </span>
      )}
      <span className="cabinet-index number">{number}</span>
      {selected && <span className="cabinet-player">1P</span>}
      <span className="inspect-hint">
        Inspect <Icon name="inspect" size={16} />
      </span>
    </span>
  );
}

function LaunchControls({
  title,
  player,
  busy,
  preferredChannel,
  launch,
  compact = false,
}: {
  title: Title;
  player: PlayerPublic | null;
  busy: boolean;
  preferredChannel: DeliveryChannel;
  compact?: boolean;
  launch: (title: Title, channel: DeliveryChannel) => void;
}) {
  if (title.wave === "deferred")
    return (
      <button className="locked" disabled>
        Deferred
      </button>
    );
  if (!title.deliveryChannels.length)
    return (
      <button className="locked" disabled>
        No Delivery Channel
      </button>
    );
  if (preferredChannel === "Android" && !title.deliveryChannels.includes("Android")) {
    return (
      <button className="locked" disabled>
        PC Desktop Only
      </button>
    );
  }
  const preferred = selectPreferredChannel(title, preferredChannel);
  const playable = canPlayerLaunchTitle(title, player?.role);
  const unavailable = title.desiredAvailability === "Maintenance" ? "Under maintenance" : "Title offline";
  const channels = [preferred, ...title.deliveryChannels.filter((c) => c !== preferred)].filter((c) => {
    // Visitors can still get the installers while a Title is offline or under maintenance.
    if (preferredChannel === "Web") return playable || c !== "Web";
    return playable && (preferredChannel === "Android" ? c === "Android" : c !== "Android");
  });
  return (
    <>
      {!channels.length || (!compact && !playable) ? (
        <button className="locked" disabled>
          {unavailable}
        </button>
      ) : !playable && title.deliveryChannels.includes("Web") ? (
        <button disabled title={unavailable}>
          <Icon name="Web" />
          Web
        </button>
      ) : null}
      {channels.map((channel) => (
        <button
          key={channel}
          className={!compact && playable && channel === preferred ? "primary-btn launch" : "launch"}
          disabled={busy}
          onClick={() => launch(title, channel)}
          title={
            channel !== "Web" && preferredChannel === "Web"
              ? `Download or open Flash Arcade for ${channel}`
              : undefined
          }
        >
          {!compact && playable && channel === preferred ? (
            <>
              <Icon name="play" />
              Start <span>{channel}</span>
            </>
          ) : (
            <>
              <Icon name={playable ? channel : "download"} />
              {channel}
            </>
          )}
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
  onSignIn: (message: string, returnTo?: ReturnTo) => void;
  onGetApp: (target: AppTarget) => void;
  onPlayWeb: (slug: string) => void;
}

export function ArcadeFloor({
  titles,
  player,
  selectedSlug,
  onSelect,
  onSignIn,
  onGetApp,
  onPlayWeb,
}: FloorProps) {
  const { api: hubApi, hostMode, bridge } = useHub();
  const preferredChannel: DeliveryChannel =
    hostMode === "android" ? "Android" : hostMode === "desktop" ? "Desktop" : "Web";
  const [channel, setChannel] = useState<"All" | DeliveryChannel>(hostMode === "android" ? "Android" : "All");
  const [query, setQuery] = useState("");
  const [entry, setEntry] = useState<"waiting" | "show" | "skip">("waiting");
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{
    message: ReactNode;
    origin?: string;
    error?: boolean;
    channel?: DeliveryChannel;
  } | null>(null);
  const stage = useRef<HTMLElement>(null);
  const confirmation = useRef<HTMLDialogElement>(null);
  const feedbackRef = useRef<HTMLDivElement>(null);
  const gallery = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (feedback) feedbackRef.current?.scrollIntoView({ block: "nearest" });
  }, [feedback]);

  const visible = filterCatalogTitles(titles, channel, query);
  // The gallery starts below the fold at most sizes. Run its entrance once, when it is seen.
  useLayoutEffect(() => {
    if (entry !== "waiting" || !gallery.current) return;
    if (!window.IntersectionObserver || !matchMedia("(prefers-reduced-motion: no-preference)").matches) {
      setEntry("skip");
      return;
    }
    const observer = new IntersectionObserver(([view]) => {
      if (view.isIntersecting) setEntry((value) => (value === "waiting" ? "show" : value));
    });
    observer.observe(gallery.current);
    return () => observer.disconnect();
  }, [entry, visible.length]);

  const featured = featuredTitle(titles, selectedSlug, preferredChannel);
  if (!featured) return <main className="panel">No Titles in the catalog.</main>;
  const index = titles.indexOf(featured);

  function cycle(direction: number) {
    if (!busy && !confirmation.current?.open)
      inspect(titles[(index + direction + titles.length) % titles.length], false);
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
    inspect(title, false);
    if (hostMode === "web" && channel !== "Web") {
      onGetApp({ slug: title.slug, channel });
      return;
    }
    if (hostMode === "web" && channel === "Web") {
      if (!player) {
        onSignIn(`Sign in to launch ${title.name} on Web.`, { tab: "play", slug: title.slug });
        return;
      }
      onPlayWeb(title.slug);
      return;
    }
    if (!player) {
      onSignIn(`Sign in to launch ${title.name} on ${channel}.`);
      return;
    }
    if (channel !== "Web" && !bridge) {
      setFeedback({ error: true, message: "The app can’t launch Titles on this device." });
      return;
    }
    setBusy(true);
    setFeedback({ message: `Requesting a ${channel} Launch Ticket for ${title.name}…` });
    try {
      const result = await hubApi.launchTitle(title.slug, channel);
      if (channel !== "Web" && bridge) {
        const message = await bridge.launch(title, result);
        setFeedback({ channel, message, origin: result.titleOrigin });
        return;
      }
      setFeedback({
        channel: result.channel,
        message: "If the Title didn’t open, allow pop-ups for this site.",
        origin: result.titleOrigin,
      });
      window.open(result.launchUrl, "_blank", "noopener,noreferrer");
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

  const actions = { player, busy, launch, preferredChannel };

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
          const portrait = e.target instanceof HTMLElement && e.target.closest(".portrait");
          let step = 0;
          if (e.key === "ArrowLeft") step = -1;
          if (e.key === "ArrowRight") step = 1;
          if (portrait && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
            step = verticalStep(index, titles.length, e.key === "ArrowDown");
          }
          if (step) {
            e.preventDefault();
            // Keep focus inside the roster when changing pages removes the old portrait.
            if (portrait) portrait.parentElement?.focus({ preventScroll: true });
            cycle(step);
          }
        }}
      >
        <TitleSelector titles={titles} index={index} busy={busy} select={(title) => inspect(title, false)} />
        <div className="match-bar">
          <div className="shell match-controls">
            <div className="stage-switch">
              <button aria-label="Previous Title" disabled={busy} onClick={() => cycle(-1)}>
                <Icon name="previous" size={24} />
              </button>
              <div className="position">
                <span className="number" aria-hidden="true">
                  <CabinetArt slug={featured.slug} index={index} /> / {titles.length}
                </span>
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
              </div>
              <button aria-label="Next Title" disabled={busy} onClick={() => cycle(1)}>
                <Icon name="next" size={24} />
              </button>
            </div>
            <div className="title-copy">
              <p>{introductions[featured.slug] ?? featured.description}</p>
              <div className="specs">
                <Status title={featured} />
                {!canPlayerLaunchTitle(featured, player?.role) && (
                  <span>{featured.deliveryChannels.join(" / ")}</span>
                )}
                <span>
                  {hostMode === "android" && featured.deliveryChannels.includes("Android")
                    ? appRuntime(featured, "Android")
                    : featured.clientRuntimes.join(" / ")}
                </span>
              </div>
              {desktopOnly && hostMode === "web" && (
                <p className="small muted requirement">Requires the Flash Arcade Desktop Launcher</p>
              )}
            </div>
            <div className="hero-actions">
              <div className="hero-channels">
                <LaunchControls {...actions} title={featured} />
              </div>
              {reset && (
                <button
                  className="ghost reset"
                  aria-label="Reset Game Save"
                  title="Reset Game Save"
                  disabled={busy}
                  onClick={() => confirmation.current?.showModal()}
                >
                  <Icon name="reset" />
                </button>
              )}
            </div>
          </div>
        </div>
      </section>

      {feedback && (
        <div
          key={feedback.origin ? "issued" : "notice"}
          ref={feedbackRef}
          className={`shell feedback ${feedback.origin ? "receipt" : "banner"} ${feedback.error ? "err" : ""}`}
          role={feedback.error ? "alert" : "status"}
        >
          <div>
            {feedback.channel && <h2>{feedback.channel} Launch Ticket issued</h2>}
            {typeof feedback.message === "string" ? <p>{feedback.message}</p> : feedback.message}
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
          This erases all progress in <strong>{featured.name}</strong> for <strong>{player?.username}</strong>
          , including character slots. You can’t undo this.
        </p>
        <div className="row">
          <button onClick={() => confirmation.current?.close()}>Cancel</button>
          <button className="danger" onClick={() => resetGameSave(featured)}>
            Reset Game Save
          </button>
        </div>
      </dialog>
      <section aria-labelledby="floor-heading" className="shell catalog">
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
              onChange={(e) => {
                setEntry("skip");
                setQuery(e.target.value);
              }}
            />
          </label>
          <div className="filters">
            <Segmented
              label="Delivery Channel"
              options={
                hostMode === "android"
                  ? ["All", "Android"]
                  : hostMode === "desktop"
                    ? ["All", "Web", "Desktop"]
                    : ["All", "Web", "Desktop", "Android"]
              }
              value={channel}
              onChange={(value) => {
                setEntry("skip");
                setChannel(value);
              }}
            />
          </div>
        </div>
        <div className="grid" ref={gallery} data-enter={entry}>
          {visible.map((title) => {
            const number = cabinetNumber(titles.indexOf(title));
            const selected = title === featured;
            return (
              <article key={title.slug} data-title={title.slug} className="cabinet" data-selected={selected}>
                <button
                  className="marquee"
                  aria-label={`Inspect ${number} ${title.name}`}
                  aria-pressed={selected}
                  disabled={busy}
                  onClick={() => inspect(title)}
                >
                  <CabinetScreen slug={title.slug} number={number} selected={selected} />
                  <span className="listing-title">{title.name}</span>
                </button>
                <div className="cabinet-data">
                  <Status title={title} />
                  {title.wave === "deferred" && (
                    <span>{title.deliveryChannels.join(" / ")}</span>
                  )}
                  <span className="number">Tier {title.tier}</span>
                </div>
                <div className="cabinet-actions" role="group" aria-label={`${title.name} Delivery Channels`}>
                  <LaunchControls {...actions} compact title={title} />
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
                setEntry("skip");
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
