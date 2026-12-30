import type {
  AdminGrantAuditRecord,
  CatalogTitleSummary,
  PlayerPublic,
  TitleAvailability,
  TitleGrantResource,
} from "@flash-arcade/shared";
import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { hubApi, type TitleGrantCapabilitiesResponse } from "../api.js";

import { Icon } from "./Icon.js";
import { Segmented } from "./Segmented.js";

function Balance({ grant }: { grant: AdminGrantAuditRecord }) {
  if (grant.beforeBalance === null || grant.afterBalance === null) return <>—</>;
  return (
    <span className="balance number">
      <span>{grant.beforeBalance.toLocaleString()}</span> →{" "}
      <strong>{grant.afterBalance.toLocaleString()}</strong>
    </span>
  );
}

interface AdminPanelProps {
  titles: CatalogTitleSummary[];
  onTitlesChanged: () => Promise<void>;
  onStatus: (msg: string | null) => void;
  onError: (msg: string | null) => void;
}

export function AdminPanel({ titles, onTitlesChanged, onStatus, onError }: AdminPanelProps) {
  const integratedTitles = useMemo(() => titles.filter((t) => t.integrated), [titles]);

  // Player search state
  const [playerQuery, setPlayerQuery] = useState("");
  const [playerResults, setPlayerResults] = useState<PlayerPublic[]>([]);
  const [selectedPlayer, setSelectedPlayer] = useState<PlayerPublic | null>(null);
  const playerRequest = useRef(0);
  const [searchingPlayers, setSearchingPlayers] = useState(false);

  // Title grant capabilities state
  const [selectedSlug, setSelectedSlug] = useState<string>(
    integratedTitles[0]?.slug ?? titles[0]?.slug ?? "",
  );
  const [capabilities, setCapabilities] = useState<TitleGrantCapabilitiesResponse | null>(null);
  const [loadingCaps, setLoadingCaps] = useState(false);

  // Grant form state
  const [selectedResourceKey, setSelectedResourceKey] = useState("");
  const [amount, setAmount] = useState("100");
  const [itemId, setItemId] = useState("");
  const [characterId, setCharacterId] = useState("");
  const [reason, setReason] = useState("");
  const receiptRef = useRef<HTMLDivElement>(null);
  const [receipt, setReceipt] = useState<{
    grant: AdminGrantAuditRecord;
    title: string;
    resource: string;
  } | null>(null);
  useEffect(() => {
    if (receipt) receiptRef.current?.scrollIntoView({ block: "nearest" });
  }, [receipt]);
  const [submittingGrant, setSubmittingGrant] = useState(false);

  // Audit log state
  const [auditFilterSlug, setAuditFilterSlug] = useState("");
  const [loadingHistory, setLoadingHistory] = useState(false);
  const [auditRows, setAuditRows] = useState<AdminGrantAuditRecord[]>([]);
  const auditRequest = useRef(0);
  const selectedAuditFilter = useRef("");
  const [updating, setUpdating] = useState(false);

  const selectedResource: TitleGrantResource | null = useMemo(() => {
    if (!capabilities) return null;
    return capabilities.adminGrants.resources.find((r) => r.key === selectedResourceKey) ?? null;
  }, [capabilities, selectedResourceKey]);

  async function loadPlayers(q: string) {
    const current = ++playerRequest.current;
    setSearchingPlayers(true);
    try {
      const res = await hubApi.searchAdminPlayers(q);
      if (current === playerRequest.current) setPlayerResults(res.players);
    } catch (err) {
      if (current === playerRequest.current)
        onError(err instanceof Error ? err.message : "Failed to search Players.");
    } finally {
      if (current === playerRequest.current) setSearchingPlayers(false);
    }
  }

  async function loadAuditHistory(slugFilter = selectedAuditFilter.current) {
    selectedAuditFilter.current = slugFilter;
    const current = ++auditRequest.current;
    setLoadingHistory(true);
    try {
      const res = await hubApi.listAdminGrants({
        ...(slugFilter ? { titleSlug: slugFilter } : {}),
        limit: 50,
      });
      if (current === auditRequest.current) setAuditRows(res.grants);
    } catch (err) {
      if (current !== auditRequest.current) return;
      onError(err instanceof Error ? err.message : "Failed to load Admin Grant audit history.");
    } finally {
      if (current === auditRequest.current) setLoadingHistory(false);
    }
  }

  useEffect(() => {
    if (!selectedSlug) return;
    let current = true;
    setCapabilities(null);
    setLoadingCaps(true);
    hubApi
      .getTitleGrantCapabilities(selectedSlug)
      .then((caps) => {
        if (!current) return;
        setCapabilities(caps);
        const first = caps.adminGrants.resources[0] ?? null;
        setSelectedResourceKey(first?.key ?? "");
        setAmount(first ? String(first.minAmount) : "1");
        setItemId(first?.allowedItemIds?.[0] ?? "");
        setCharacterId("");
      })
      .catch((err) => {
        if (!current) return;
        onError(err instanceof Error ? err.message : "Failed to load Title grant capabilities.");
      })
      .finally(() => {
        if (current) setLoadingCaps(false);
      });
    return () => {
      current = false;
    };
  }, [selectedSlug]);

  useEffect(() => {
    void loadPlayers("");
    void loadAuditHistory("");
  }, []);

  useEffect(() => {
    if (!selectedSlug && integratedTitles.length > 0) {
      setSelectedSlug(integratedTitles[0]!.slug);
    }
  }, [integratedTitles, selectedSlug]);

  async function handleAvailabilityChange(slug: string, availability: TitleAvailability) {
    setUpdating(true);
    onError(null);
    onStatus(null);
    try {
      const res = await hubApi.setTitleAvailability(slug, availability);
      onStatus(`${res.title.name} availability set to ${res.title.desiredAvailability}.`);
      await onTitlesChanged();
    } catch (err) {
      onError(err instanceof Error ? err.message : "Could not update Title availability.");
    } finally {
      setUpdating(false);
    }
  }

  async function handlePlayerSearchSubmit(e: FormEvent) {
    e.preventDefault();
    onError(null);
    await loadPlayers(playerQuery);
  }

  function handleResourceChange(key: string) {
    setSelectedResourceKey(key);
    const res = capabilities?.adminGrants.resources.find((r) => r.key === key) ?? null;
    if (res) {
      setAmount(String(Math.min(Math.max(res.minAmount, 100), res.maxAmount)));
      setItemId(res.allowedItemIds?.[0] ?? "");
    }
  }

  async function handleGrantSubmit(e: FormEvent) {
    e.preventDefault();
    onError(null);
    onStatus(null);

    if (!selectedPlayer) {
      onError("Select a target Player before submitting an Admin Grant.");
      return;
    }
    if (!selectedSlug || !selectedResource || capabilities?.titleSlug !== selectedSlug) {
      onError("Select a Title and a declared safe grantable resource.");
      return;
    }

    const parsedAmount = Number(amount);
    if (
      !Number.isInteger(parsedAmount) ||
      parsedAmount < selectedResource.minAmount ||
      parsedAmount > selectedResource.maxAmount
    ) {
      onError("Enter a whole number within the declared bounds.");
      return;
    }
    if (reason.trim().length < 3) {
      onError("Enter an audit reason of at least three characters.");
      return;
    }

    setReceipt(null);
    setSubmittingGrant(true);
    try {
      const res = await hubApi.submitAdminGrant({
        targetPlayerId: selectedPlayer.id,
        titleSlug: selectedSlug,
        resourceKey: selectedResource.key,
        amount: parsedAmount,
        itemId: selectedResource.requiresItemId ? itemId.trim() || null : null,
        characterId:
          capabilities?.adminGrants.requiresCharacterId || selectedResource.requiresCharacterId
            ? characterId.trim() || null
            : null,
        reason: reason.trim(),
      });
      setReceipt({ grant: res.grant, title: capabilities.titleName, resource: selectedResource.label });
      setReason("");
    } catch (err) {
      onError(err instanceof Error ? err.message : "Admin Grant failed.");
    } finally {
      await loadAuditHistory();
      setSubmittingGrant(false);
    }
  }

  const needsCharacter = Boolean(
    capabilities?.adminGrants.requiresCharacterId || selectedResource?.requiresCharacterId,
  );

  const policy = capabilities?.titleSlug === selectedSlug ? capabilities.adminGrants : null;
  return (
    <main className="admin-view">
      <div className="toolbar operator-heading">
        <h1>Admin operations</h1>
        <div className="jump-links">
          <a href="#grant-history">Grant history</a>
          <a href="#availability">Title availability</a>
        </div>
      </div>
      <section className="admin-section" aria-label="Progress-Safe Admin Grants">
        <h2>Progress-safe Admin Grants</h2>
        <p className="muted">
          Each Admin Grant adds a declared resource to a Game Save and records the change in the audit
          history.
        </p>
        <div className="admin-grid">
          <div className="roster">
            <h3>Target Player</h3>
            <form className="inline-form" onSubmit={handlePlayerSearchSubmit}>
              <label className="search">
                <Icon name="search" />
                <input
                  aria-label="Search Players"
                  value={playerQuery}
                  onChange={(e) => setPlayerQuery(e.target.value)}
                  placeholder="Username, email or UUID"
                />
              </label>
              <button type="submit" disabled={searchingPlayers}>
                Search
              </button>
            </form>
            <ul className="player-list" aria-busy={searchingPlayers}>
              {playerResults.map((p) => (
                <li key={p.id} className="player-row">
                  <div>
                    <strong>{p.username}</strong>
                    <div className="small muted">{p.email}</div>
                    <div className="small muted">
                      {p.role}
                      {p.banned ? " · Banned" : ""}
                    </div>
                  </div>
                  <button
                    type="button"
                    aria-pressed={selectedPlayer?.id === p.id}
                    disabled={submittingGrant}
                    onClick={() => setSelectedPlayer(p)}
                  >
                    {selectedPlayer?.id === p.id ? (
                      <>
                        <Icon name="check" />
                        Selected
                      </>
                    ) : (
                      "Select"
                    )}
                  </button>
                </li>
              ))}
              {!playerResults.length && (
                <li className="muted small">{searchingPlayers ? "Searching…" : "No matching Players"}</li>
              )}
            </ul>
            {selectedPlayer && (
              <div className="selected-target">
                <span className="small muted">Player ID · {selectedPlayer.username}</span>
                <code>{selectedPlayer.id}</code>
              </div>
            )}
          </div>
          <div className="grant">
            <h3>Grant details</h3>
            <form onSubmit={handleGrantSubmit}>
              <fieldset disabled={submittingGrant}>
                <label>
                  Title
                  <select
                    aria-label="Grant Title"
                    value={selectedSlug}
                    onChange={(e) => setSelectedSlug(e.target.value)}
                  >
                    {titles.map((t) => (
                      <option key={t.slug} value={t.slug}>
                        {t.name} · {t.adminGrantsSupported ? "Declared" : "Not declared"}
                      </option>
                    ))}
                  </select>
                </label>
                {loadingCaps && (
                  <p role="status" className="small muted">
                    Loading grant limits…
                  </p>
                )}
                {policy && !policy.supported && (
                  <div className="banner err">
                    {capabilities?.titleName} hasn’t declared any safe resources for Admin Grants.
                  </div>
                )}
                {policy?.supported && (
                  <>
                    <div className="grant-fields">
                      <label>
                        Safe resource
                        <select
                          aria-label="Safe Resource"
                          value={selectedResourceKey}
                          onChange={(e) => handleResourceChange(e.target.value)}
                        >
                          {policy.resources.map((r) => (
                            <option key={r.key} value={r.key}>
                              {r.label} · {r.kind}
                            </option>
                          ))}
                        </select>
                      </label>
                      <label>
                        Amount
                        <input
                          aria-label="Grant Amount"
                          type="number"
                          min={selectedResource?.minAmount ?? 1}
                          max={selectedResource?.maxAmount ?? 1000000}
                          value={amount}
                          onChange={(e) => setAmount(e.target.value)}
                          aria-describedby="grant-limits"
                          required
                        />
                      </label>
                    </div>
                    {selectedResource && (
                      <div id="grant-limits" className="small muted">
                        <div className="limits">
                          <span>
                            Min <b className="number">{selectedResource.minAmount.toLocaleString()}</b>
                          </span>
                          <span>
                            Max <b className="number">{selectedResource.maxAmount.toLocaleString()}</b>
                          </span>
                          <span>
                            Balance cap{" "}
                            <b className="number">
                              {selectedResource.maxTotalBalance?.toLocaleString() ?? "Undeclared"}
                            </b>
                          </span>
                        </div>
                        {selectedResource.description}
                      </div>
                    )}
                    {selectedResource?.requiresItemId && (
                      <label>
                        Item ID
                        {selectedResource.allowedItemIds && selectedResource.allowedItemIds.length > 0 ? (
                          <select
                            aria-label="Grant Item ID"
                            value={itemId}
                            onChange={(e) => setItemId(e.target.value)}
                          >
                            {selectedResource.allowedItemIds.map((id) => (
                              <option key={id} value={id}>
                                {id}
                              </option>
                            ))}
                          </select>
                        ) : (
                          <input
                            aria-label="Grant Item ID"
                            value={itemId}
                            onChange={(e) => setItemId(e.target.value)}
                            placeholder="Allowlisted item identifier"
                            required
                          />
                        )}
                      </label>
                    )}

                    {needsCharacter && (
                      <label>
                        Character ID
                        <input
                          aria-label="Character ID"
                          value={characterId}
                          onChange={(e) => setCharacterId(e.target.value)}
                          placeholder="Target character ID"
                          required
                        />
                      </label>
                    )}

                    <label>
                      Audit reason
                      <input
                        aria-label="Grant Reason"
                        value={reason}
                        onChange={(e) => setReason(e.target.value)}
                        placeholder="Why are you issuing this Admin Grant?"
                        minLength={3}
                        maxLength={280}
                        required
                      />
                    </label>

                    <aside className="safety small muted">
                      <strong>Safety invariants</strong>
                      {policy.safetyNotes && <p>{policy.safetyNotes}</p>}
                      <p>
                        Title Session policy · <code>{policy.activeSessionPolicy}</code>
                      </p>
                      {policy.excludedFields.length > 0 && (
                        <details key={selectedSlug}>
                          <summary>
                            Intentionally excluded{" "}
                            <span className="number">{policy.excludedFields.length}</span>
                          </summary>
                          <p>{policy.excludedFields.join(", ")}</p>
                        </details>
                      )}
                    </aside>
                    <div className="submit-line">
                      <div aria-live="polite">
                        {selectedPlayer ? (
                          <>
                            <strong>{selectedPlayer.username}</strong>
                            <div className="small muted">
                              {capabilities?.titleName} · {selectedResource?.label} +{amount}
                            </div>
                          </>
                        ) : (
                          <span className="muted small">Select a target Player</span>
                        )}
                      </div>
                      <button
                        type="submit"
                        className="primary-btn"
                        disabled={submittingGrant || !selectedPlayer || !selectedResource || loadingCaps}
                      >
                        {submittingGrant ? "Submitting…" : "Submit Admin Grant"}
                      </button>
                    </div>
                  </>
                )}
              </fieldset>
            </form>
          </div>
        </div>
        {receipt && (
          <div className="receipt grant-receipt" role="status" ref={receiptRef}>
            <div className="toolbar">
              <h3>Admin Grant · {receipt.grant.outcome}</h3>
              <button className="ghost" aria-label="Dismiss grant receipt" onClick={() => setReceipt(null)}>
                <Icon name="close" />
              </button>
            </div>
            <div>
              {receipt.grant.targetUsername} · {receipt.title} · {receipt.resource} +
              {receipt.grant.amount.toLocaleString()}
            </div>
            <div className="stub">
              <div>
                <span className="small muted">Balance</span>
                <Balance grant={receipt.grant} />
              </div>
              <p className="small muted">
                {receipt.grant.activeSessionRevoked
                  ? "Active Title Session revoked before the write."
                  : "No Title Session was revoked."}
              </p>
            </div>
          </div>
        )}
      </section>

      <section className="admin-section" id="grant-history" aria-label="Admin Grant Audit History">
        <div className="toolbar">
          <h2>Admin Grant audit history</h2>
          <div className="audit-controls">
            <select
              aria-label="Filter Audit by Title"
              value={auditFilterSlug}
              onChange={(e) => {
                setAuditFilterSlug(e.target.value);
                setAuditRows([]);
                void loadAuditHistory(e.target.value);
              }}
            >
              <option value="">All Titles</option>
              {titles.map((t) => (
                <option key={t.slug} value={t.slug}>
                  {t.name}
                </option>
              ))}
            </select>
            <button
              type="button"
              disabled={loadingHistory}
              onClick={() => void loadAuditHistory(auditFilterSlug)}
            >
              <Icon name="reset" />
              Refresh
            </button>
          </div>
        </div>

        <div className="table-wrap">
          <table className="audit-table" aria-busy={loadingHistory}>
            <thead>
              <tr>
                <th>Time</th>
                <th>Admin</th>
                <th>Target Player</th>
                <th>Title</th>
                <th>Grant</th>
                <th>Balance</th>
                <th>Reason</th>
                <th>Outcome</th>
              </tr>
            </thead>
            <tbody>
              {auditRows.map((row) => (
                <tr key={row.id}>
                  <td data-label="Time">
                    <time>{new Date(row.createdAt).toLocaleString()}</time>
                  </td>
                  <td data-label="Admin">{row.adminUsername}</td>
                  <td data-label="Target Player">{row.targetUsername}</td>
                  <td data-label="Title">
                    {titles.find((t) => t.slug === row.titleSlug)?.name ?? row.titleSlug}
                  </td>
                  <td data-label="Grant">
                    <div>
                      <code>
                        {row.resourceKey} +{row.amount.toLocaleString()}
                      </code>
                      {row.itemId ? ` (${row.itemId})` : ""}
                      {row.characterId ? ` [char ${row.characterId}]` : ""}
                    </div>
                  </td>
                  <td data-label="Balance">
                    <Balance grant={row} />
                  </td>
                  <td data-label="Reason">{row.reason}</td>
                  <td data-label="Outcome">
                    <div>
                      <span
                        className={`pill ${
                          row.outcome === "succeeded"
                            ? "status-online"
                            : row.outcome === "rejected"
                              ? "status-maintenance"
                              : "status-offline"
                        }`}
                      >
                        {row.outcome}
                      </span>
                      {row.outcomeMessage && <div className="muted small">{row.outcomeMessage}</div>}
                      {row.activeSessionRevoked && <div className="small">Title Session revoked</div>}
                    </div>
                  </td>
                </tr>
              ))}
              {auditRows.length === 0 && (
                <tr>
                  <td colSpan={8} className="muted">
                    {loadingHistory ? "Loading audit history…" : "No Admin Grant records yet."}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>

      <section className="admin-section" id="availability" aria-label="Title Availability Controls">
        <div className="toolbar">
          <h2>Title availability</h2>
          <button type="button" onClick={onTitlesChanged}>
            <Icon name="reset" /> Refresh status
          </button>
        </div>
        <div className="table-wrap">
          <table className="audit-table switchboard">
            <thead>
              <tr>
                <th>Title</th>
                <th>Tier / wave</th>
                <th>Health probe</th>
                <th>Effective</th>
                <th>Desired availability</th>
              </tr>
            </thead>
            <tbody>
              {titles.map((t) => (
                <tr key={t.slug}>
                  <td data-label="Title">
                    <strong>{t.name}</strong>
                    <div className="muted small">{t.slug}</div>
                  </td>
                  <td data-label="Tier / wave">
                    Tier {t.tier} · {t.wave}
                  </td>
                  <td data-label="Health probe">
                    <span
                      className={`led status-${t.healthStatus === "ok" ? "online" : t.healthStatus === "degraded" ? "offline" : "maintenance"}`}
                    >
                      {t.healthStatus}
                    </span>
                    <time className="small muted">
                      {t.lastHealthCheckAt
                        ? new Date(t.lastHealthCheckAt).toLocaleString()
                        : "No probe yet"}
                    </time>
                  </td>
                  <td data-label="Effective">
                    <span className={`pill status-${t.effectiveAvailability.toLowerCase()}`}>
                      {t.effectiveAvailability}
                    </span>
                    {t.desiredAvailability !== t.effectiveAvailability && (
                      <span className="muted small">Requested {t.desiredAvailability}</span>
                    )}
                  </td>
                  <td data-label="Desired availability">
                    <Segmented
                      label={`Desired availability for ${t.name}`}
                      value={t.desiredAvailability}
                      options={["Online", "Maintenance", "Offline"] as const}
                      disabled={updating}
                      onChange={(state) => void handleAvailabilityChange(t.slug, state)}
                    />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </main>
  );
}
