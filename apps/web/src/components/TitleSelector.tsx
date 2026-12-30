import { useLayoutEffect, useRef, useState, type PointerEvent } from "react";
import type { CatalogTitleSummary as Title } from "@flash-arcade/shared";
import { ROSTER_SIZE, cabinetNumber, rosterPosition, stageDirection, swipeStep } from "../catalog-helpers.js";
import { TitleImage } from "./TitleImage.js";

type Swipe = {
  id: number;
  x: number;
  y: number;
  offset: number;
  lastX: number;
  time: number;
  velocity: number;
};

export function TitleSelector({
  titles,
  index,
  busy,
  select,
}: {
  titles: Title[];
  index: number;
  busy: boolean;
  select: (title: Title) => void;
}) {
  const { start, end, column, row } = rosterPosition(index, titles.length);
  const roster = useRef<HTMLDivElement>(null);
  const swipe = useRef<Swipe | null>(null);
  const plate = useRef<HTMLDivElement>(null);
  const previous = useRef(index);
  const [outgoing, setOutgoing] = useState<number>();

  useLayoutEffect(() => {
    const grid = roster.current;
    if (index !== previous.current) {
      // Scrubbing should follow the pointer exactly, even when the next change reverses it.
      const scrubbing = grid?.closest(".spotlight")?.querySelector(".title-rail input:active");
      setOutgoing(scrubbing || swipe.current ? undefined : previous.current);
      previous.current = index;
    }
    if (grid?.contains(document.activeElement)) {
      grid.querySelector<HTMLButtonElement>('[aria-pressed="true"]')?.focus({ preventScroll: true });
    }
  }, [index]);

  function beginSwipe(e: PointerEvent<HTMLDivElement>) {
    if (!e.isPrimary || e.button !== 0 || busy || swipe.current || !plate.current) return;
    const element = plate.current;
    setOutgoing(undefined);
    const offset = new DOMMatrixReadOnly(getComputedStyle(element).transform).m41;
    swipe.current = {
      id: e.pointerId,
      x: e.clientX,
      y: e.clientY,
      offset,
      lastX: e.clientX,
      time: e.timeStamp,
      velocity: 0,
    };
    e.currentTarget.setPointerCapture(e.pointerId);
    element.style.transition = "none";
    element.style.transform = `translateX(${offset}px)`;
  }

  function trackSwipe(e: PointerEvent<HTMLDivElement>) {
    const drag = swipe.current;
    if (!drag || drag.id !== e.pointerId || !plate.current) return;
    const dt = Math.max(8, e.timeStamp - drag.time);
    drag.velocity = (e.clientX - drag.lastX) / dt;
    drag.lastX = e.clientX;
    drag.time = e.timeStamp;
    plate.current.style.transform = `translateX(${drag.offset + e.clientX - drag.x}px)`;
  }

  function endSwipe(e: PointerEvent<HTMLDivElement>) {
    const drag = swipe.current;
    if (!drag || drag.id !== e.pointerId || !plate.current) return;
    swipe.current = null;
    plate.current.style.removeProperty("transition");
    plate.current.style.removeProperty("transform");
    if (busy || e.type !== "pointerup") return;
    const velocity = e.timeStamp - drag.time > 50 ? 0 : drag.velocity;
    const step = swipeStep(e.clientX - drag.x, e.clientY - drag.y, velocity);
    if (step) select(titles[(index + step + titles.length) % titles.length]);
  }

  return (
    <div
      className="arena-pattern arena"
      data-dir={outgoing === undefined ? undefined : stageDirection(outgoing, index, titles.length)}
    >
      <div className="shell">
        <div className="selection-heading">
          <h1>Select Title</h1>
          {titles.length > ROSTER_SIZE && (
            <div className="banks" role="group" aria-label="Roster pages">
              {Array.from({ length: Math.ceil(titles.length / ROSTER_SIZE) }, (_, page) => {
                const first = page * ROSTER_SIZE;
                const last = Math.min(first + ROSTER_SIZE, titles.length);
                const range = `${cabinetNumber(first)}–${cabinetNumber(last - 1)}`;
                return (
                  <button
                    key={first}
                    aria-label={`Titles ${range}`}
                    aria-pressed={first === start}
                    disabled={busy}
                    onClick={() => {
                      if (first !== start) select(titles[first]);
                    }}
                  >
                    {range}
                  </button>
                );
              })}
            </div>
          )}
          <span aria-hidden="true">1P</span>
        </div>
        <div className="versus">
          <div className="portraits" role="group" tabIndex={-1} aria-label="Select Title" ref={roster}>
            {titles.slice(start, end).map((title, slot) => (
              <button
                key={slot}
                data-title={title.slug}
                className="portrait"
                aria-pressed={start + slot === index}
                aria-label={`Select ${cabinetNumber(start + slot)} ${title.name}`}
                title={title.name}
                tabIndex={start + slot === index ? 0 : -1}
                disabled={busy}
                onClick={() => select(title)}
              >
                <span className="portrait-number">{cabinetNumber(start + slot)} </span>
                <span className="portrait-art">
                  <TitleImage slug={title.slug} fallback={<strong>{title.name}</strong>} />
                </span>
              </button>
            ))}
            <span
              className="cursor"
              aria-hidden="true"
              style={{ transform: `translate(${column * 100}%, ${row * 100}%)` }}
            >
              <b>1P</b>
            </span>
          </div>
          <div className="showcase">
            <div
              className="stage-art"
              onPointerDown={beginSwipe}
              onPointerMove={trackSwipe}
              onPointerUp={endSwipe}
              onPointerCancel={endSwipe}
              onLostPointerCapture={endSwipe}
              aria-hidden="true"
            >
              {titles.map((title, i) => (
                <div
                  key={title.slug}
                  data-title={title.slug}
                  className="stage-slide"
                  data-active={i === index}
                  data-outgoing={i === outgoing}
                >
                  <TitleImage
                    slug={title.slug}
                    large
                    priority={i === index}
                    fallback={
                      <div className="title-stats">
                        <strong>{title.name}</strong>
                        Tier {title.tier} · {title.wave}
                      </div>
                    }
                  />
                </div>
              ))}
            </div>
            <div className="nameplate" ref={plate}>
              <h2 aria-live="polite" aria-atomic="true">
                {titles.map((title, i) => (
                  <span key={title.slug} aria-hidden={i !== index}>
                    {title.name}
                  </span>
                ))}
              </h2>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
