import type {
  AdminGrantAuditRecord,
  CatalogTitleSummary,
  PlayerPublic,
  TitleAvailability,
  TitleGrantResource,
} from "@flash-arcade/shared";
import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import type { TitleGrantCapabilitiesResponse } from "../api.js";
import { useHub } from "../HubContext.js";

import { Icon } from "./Icon.js";
import { AvailabilityBoard } from "./AvailabilityBoard.js";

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
  const { api: hubApi } = useHub();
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
    mode: "add" | "set";
  } | null>(null);
  useEffect(() => {
    if (receipt) receiptRef.current?.scrollIntoView({ block: "nearest" });
  }, [receipt]);
  const [submittingGrant, setSubmittingGrant] = useState(false);
  const [clearingSession, setClearingSession] = useState(false);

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

  function filterHistory(slug: string) {
    setAuditFilterSlug(slug);
    setAuditRows([]);
    void loadAuditHistory(slug);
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
        setAmount(
          first
            ? String(
                first.mode === "set"
                  ? Math.min(Math.max(first.minAmount, 10), first.maxAmount)
                  : first.minAmount,
              )
            : "1",
        );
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
      const defaultValue = res.mode === "set" ? 10 : 100;
      setAmount(String(Math.min(Math.max(res.minAmount, defaultValue), res.maxAmount)));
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
      setReceipt({
        grant: res.grant,
        title: capabilities.titleName,
        resource: selectedResource.label,
        mode: selectedResource.mode,
      });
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
  const isSetResource = selectedResource?.mode === "set";

  const policy = capabilities?.titleSlug === selectedSlug ? capabilities.adminGrants : null;

  async function clearStaleSession() {
    if (!selectedPlayer || policy?.activeSessionPolicy !== "reject_if_active" || clearingSession || submittingGrant) return;
    const subject = `${selectedPlayer.username} in ${capabilities?.titleName ?? selectedSlug}`;
    setClearingSession(true);
    onStatus(null);
    try {
      const { revoked } = await hubApi.revokePlayerTitleSession(selectedPlayer.id, selectedSlug);
      onStatus(revoked ? `Cleared the stale Title Session for ${subject}.` : `No active Title Session for ${subject}.`);
    } catch (err) {
      onError(err instanceof Error ? err.message : "Couldn’t clear the Title Session.");
    } finally {
      setClearingSession(false);
    }
  }
  return (
    <main className="admin-view">
      <section className="admin-section" aria-label="Progress-Safe Admin Grants">
        <div className="toolbar operator-heading">
          <h2>Progress-safe Admin Grants</h2>
          <div className="jump-links">
            <a href="#grant-history">Grant history</a>
            <a href="#availability">Title availability</a>
          </div>
        </div>
        <p className="muted">
          Each Admin action updates a declared safe resource or player level on a Game Save and records
          the change in the audit history.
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
                    disabled={submittingGrant || clearingSession}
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
              <fieldset disabled={submittingGrant || clearingSession}>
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
                {policy?.activeSessionPolicy === "reject_if_active" && selectedPlayer && (
                  <div className="session-action">
                    <p className="small muted">If <strong>{selectedPlayer.username}</strong> has closed {capabilities?.titleName} and the grant is still blocked, clear the stale Title Session.</p>
                    <button type="button" onClick={clearStaleSession}>
                      {clearingSession ? "Clearing Title Session…" : "Clear Stale Title Session"}
                    </button>
                  </div>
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
                              {r.mode === "set"
                                ? `${r.label} · set (${r.minAmount}–${r.maxAmount})`
                                : `${r.label} · ${r.kind}`}
                            </option>
                          ))}
                        </select>
                      </label>
                      <label>
                        {isSetResource ? "Target level" : "Amount"}
                        <input
                          aria-label={isSetResource ? "Target Level" : "Grant Amount"}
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
                          {isSetResource ? (
                            <>
                              <span>
                                Mode <b>Set exact value</b>
                              </span>
                              <span>
                                Range{" "}
                                <b className="number">
                                  {selectedResource.minAmount.toLocaleString()}–
                                  {selectedResource.maxAmount.toLocaleString()}
                                </b>
                              </span>
                            </>
                          ) : (
                            <>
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
                            </>
                          )}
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
                        placeholder={isSetResource ? "Reason for this level change" : "Reason for this grant"}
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
                              {capabilities?.titleName} · {selectedResource?.label}{" "}
                              {isSetResource ? `→ ${amount}` : `+${amount}`}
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
                        {submittingGrant
                          ? "Submitting…"
                          : isSetResource && selectedResource
                            ? `Set ${selectedResource.label}`
                            : "Submit Admin Grant"}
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
              <h3>
                {receipt.mode === "set" ? "Admin Level Config" : "Admin Grant"} · {receipt.grant.outcome}
              </h3>
              <button className="ghost" aria-label="Dismiss grant receipt" onClick={() => setReceipt(null)}>
                <Icon name="close" />
              </button>
            </div>
            <div>
              {receipt.grant.targetUsername} · {receipt.title} · {receipt.resource}{" "}
              {receipt.mode === "set"
                ? `→ ${receipt.grant.amount.toLocaleString()}`
                : `+${receipt.grant.amount.toLocaleString()}`}
            </div>
            <div className="stub">
              <div>
                <span className="small muted">{receipt.mode === "set" ? "Level" : "Balance"}</span>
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
              onChange={(e) => filterHistory(e.target.value)}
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
                        {row.resourceKey === "level"
                          ? `${row.resourceKey} → ${row.amount.toLocaleString()}`
                          : `${row.resourceKey} +${row.amount.toLocaleString()}`}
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

      <AvailabilityBoard
        titles={titles}
        updating={updating}
        onChange={handleAvailabilityChange}
        onRefresh={onTitlesChanged}
        onHistory={filterHistory}
      />
    </main>
  );
}
