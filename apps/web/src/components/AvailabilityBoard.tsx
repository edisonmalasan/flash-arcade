import type { CatalogTitleSummary, TitleAvailability } from "@flash-arcade/shared";
import { useState } from "react";
import { cabinetNumber } from "../catalog-helpers.js";
import { Icon } from "./Icon.js";
import { Segmented } from "./Segmented.js";
import { TitleImage } from "./TitleImage.js";

interface BoardProps {
  titles: CatalogTitleSummary[];
  updating: boolean;
  onChange: (slug: string, value: TitleAvailability) => void;
  onRefresh: () => void;
  onHistory: (slug: string) => void;
}

export function AvailabilityBoard({ titles, updating, onChange, onRefresh, onHistory }: BoardProps) {
  const [selected, setSelected] = useState(titles[0]?.slug);
  // Read the current row from the live catalog so refreshes update the open panel, too.
  const title = titles.find((entry) => entry.slug === selected) ?? titles[0];
  const online = titles.filter((entry) => entry.effectiveAvailability === "Online").length;
  return (
    <section className="admin-section" id="availability" aria-label="Title Availability Controls">
      <div className="toolbar board-heading">
        <h2>Title availability</h2>
        <span>
          <b className="plate">
            {online} / {titles.length}
          </b>{" "}
          Online
        </span>
        <button type="button" onClick={onRefresh} disabled={updating}>
          <Icon name="reset" /> Refresh status
        </button>
      </div>
      {title && (
        <div className="switchboard">
          <div className="title-list">
            <div className="toolbar">
              <span>Title</span>
              <span>Effective</span>
            </div>
            <div role="group" aria-label="Title roster">
              {titles.map((entry, index) => (
                <button
                  type="button"
                  key={entry.slug}
                  aria-pressed={entry === title}
                  onClick={() => setSelected(entry.slug)}
                >
                  <span className="number">{cabinetNumber(index)}</span>
                  <TitleImage slug={entry.slug} large />
                  <strong>{entry.name}</strong>
                  <span className={`led status-${entry.effectiveAvailability.toLowerCase()}`}>
                    {entry.effectiveAvailability}
                  </span>
                </button>
              ))}
            </div>
          </div>
          <div className="panel operator-controls">
            <div className="toolbar">
              <span className="plate">Cabinet {cabinetNumber(titles.indexOf(title))}</span>
              <span className="small muted">
                Tier {title.tier} · {title.wave}
              </span>
            </div>
            <h3 aria-live="polite">{title.name}</h3>
            <code className="small muted">{title.slug}</code>
            <dl>
              <div className="toolbar">
                <dt>Health probe</dt>
                <dd>
                  <span
                    className={`led status-${title.healthStatus === "ok" ? "online" : title.healthStatus === "degraded" ? "offline" : "maintenance"}`}
                  >
                    {title.healthStatus}
                  </span>
                  <time className="small muted">
                    {title.lastHealthCheckAt
                      ? new Date(title.lastHealthCheckAt).toLocaleString()
                      : "No probe yet"}
                  </time>
                </dd>
              </div>
              <div className="toolbar">
                <dt>Effective</dt>
                <dd>
                  <span className={`pill status-${title.effectiveAvailability.toLowerCase()}`}>
                    {title.effectiveAvailability}
                  </span>
                  {title.desiredAvailability !== title.effectiveAvailability && (
                    <div className="muted small">Requested {title.desiredAvailability}</div>
                  )}
                </dd>
              </div>
            </dl>
            <p>Desired availability</p>
            <Segmented
              label={`Desired availability for ${title.name}`}
              value={title.desiredAvailability}
              options={["Online", "Maintenance", "Offline"] as const}
              disabled={updating}
              onChange={(state) => onChange(title.slug, state)}
            />
            <div className="stub">
              <a href="#grant-history" onClick={() => onHistory(title.slug)}>
                Admin Grant history <Icon name="next" size={16} />
              </a>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
