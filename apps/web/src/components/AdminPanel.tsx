import type {
  AdminGrantAuditRecord,
  CatalogTitleSummary,
  PlayerPublic,
  TitleAvailability,
  TitleGrantResource,
} from "@flash-arcade/shared";
import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { hubApi, type TitleGrantCapabilitiesResponse } from "../api.js";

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
  const [submittingGrant, setSubmittingGrant] = useState(false);
  const [revokingSession, setRevokingSession] = useState(false);

  // Audit log state
  const [auditFilterSlug, setAuditFilterSlug] = useState("");
  const [auditRows, setAuditRows] = useState<AdminGrantAuditRecord[]>([]);
  const auditRequest = useRef(0);
  const selectedAuditFilter = useRef("");
  const [updating, setUpdating] = useState(false);

  const selectedResource: TitleGrantResource | null = useMemo(() => {
    if (!capabilities) return null;
    return capabilities.adminGrants.resources.find((r) => r.key === selectedResourceKey) ?? null;
  }, [capabilities, selectedResourceKey]);

  async function loadPlayers(q: string) {
    setSearchingPlayers(true);
    try {
      const res = await hubApi.searchAdminPlayers(q);
      setPlayerResults(res.players);
    } catch (err) {
      onError(err instanceof Error ? err.message : "Failed to search Players.");
    } finally {
      setSearchingPlayers(false);
    }
  }

  async function loadAuditHistory(slugFilter = selectedAuditFilter.current) {
    selectedAuditFilter.current = slugFilter;
    const current = ++auditRequest.current;
    try {
      const res = await hubApi.listAdminGrants({
        ...(slugFilter ? { titleSlug: slugFilter } : {}),
        limit: 50,
      });
      if (current === auditRequest.current) setAuditRows(res.grants);
    } catch (err) {
      if (current !== auditRequest.current) return;
      onError(err instanceof Error ? err.message : "Failed to load Admin Grant audit history.");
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

  async function handleRevokeTitleSession() {
    if (!selectedPlayer || !selectedSlug) return;
    setRevokingSession(true);
    onError(null);
    onStatus(null);
    try {
      const res = await hubApi.revokeAdminTitleSession(selectedPlayer.id, selectedSlug);
      onStatus(
        res.revoked
          ? `Revoked stale Title Session for ${selectedPlayer.username} in ${capabilities?.titleName ?? selectedSlug}.`
          : `No active core Title Session was recorded for ${selectedPlayer.username} in ${capabilities?.titleName ?? selectedSlug}.`,
      );
    } catch (err) {
      onError(err instanceof Error ? err.message : "Could not revoke Title Session.");
    } finally {
      setRevokingSession(false);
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
      const balanceNote =
        res.grant.beforeBalance !== null && res.grant.afterBalance !== null
          ? ` (balance ${res.grant.beforeBalance.toLocaleString()} → ${res.grant.afterBalance.toLocaleString()})`
          : "";
      const sessionNote = res.grant.activeSessionRevoked
        ? " Active Title Session was safely revoked before write."
        : " No Title Session was revoked.";
      onStatus(
        `Granted ${res.grant.amount} ${selectedResource.label} to ${res.grant.targetUsername} in ${capabilities?.titleName ?? selectedSlug}${balanceNote}.${sessionNote}`,
      );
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

  return (
    <main className="admin-view">
      <h1>Admin Operations</h1>

      <section className="admin-section" aria-label="Progress-Safe Admin Grants">
        <h2>Progress-Safe Admin Grants</h2>
        <p className="muted">
          Add only declared resources to a Player’s Game Save. Each request is checked against the Title’s
          limits and recorded in the audit history.
        </p>

        <div className="admin-grid">
          <div className="panel admin-card">
            <h3>
              <span className="plate">01</span> Select Target Player
            </h3>
            <form className="inline-form" onSubmit={handlePlayerSearchSubmit}>
              <input
                aria-label="Search Players"
                value={playerQuery}
                onChange={(e) => setPlayerQuery(e.target.value)}
                placeholder="Search username, email, or UUID"
              />
              <button type="submit" className="secondary-btn" disabled={searchingPlayers}>
                {searchingPlayers ? "Searching..." : "Search"}
              </button>
            </form>

            {selectedPlayer && (
              <div className="selected-target">
                <strong>Target Player · {selectedPlayer.username}</strong>
                <span className="muted small">
                  {selectedPlayer.email} · {selectedPlayer.role} <code>{selectedPlayer.id}</code>
                </span>
              </div>
            )}

            <ul className="player-list">
              {playerResults.map((p) => (
                <li
                  key={p.id}
                  className={selectedPlayer?.id === p.id ? "player-row selected" : "player-row"}
                >
                  <div>
                    <strong>{p.username}</strong>
                    <span className="muted small">
                      {p.email} · {p.role}
                      {p.banned ? " · BANNED" : ""}
                    </span>
                  </div>
                  <button
                    type="button"
                    aria-pressed={selectedPlayer?.id === p.id}
                    disabled={submittingGrant}
                    className={selectedPlayer?.id === p.id ? "primary-btn" : "secondary-btn"}
                    onClick={() => setSelectedPlayer(p)}
                  >
                    {selectedPlayer?.id === p.id ? "Selected" : "Select"}
                  </button>
                </li>
              ))}
              {playerResults.length === 0 && <li className="muted small">No matching Players found.</li>}
            </ul>
          </div>

          <div className="panel admin-card">
            <h3>
              <span className="plate">02</span> Configure Safe Grant
            </h3>
            <form className="auth-form" onSubmit={handleGrantSubmit}>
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

                {loadingCaps && <p className="muted small">Loading Title grant capabilities...</p>}

                {capabilities && !capabilities.adminGrants.supported && (
                  <div className="banner err">
                    {capabilities.titleName} has not declared progress-safe Admin Grant capabilities yet.
                  </div>
                )}

                {capabilities && capabilities.adminGrants.supported && (
                  <>
                    <aside className="inset safety muted small">
                      <strong>Safety invariants</strong>
                      {capabilities.adminGrants.safetyNotes && (
                        <p>{capabilities.adminGrants.safetyNotes}</p>
                      )}
                      <p>
                        Title Session policy · <code>{capabilities.adminGrants.activeSessionPolicy}</code>
                      </p>
                      {capabilities.adminGrants.activeSessionPolicy === "reject_if_active" &&
                        selectedPlayer && (
                          <p>
                            <button
                              type="button"
                              className="secondary-btn"
                              disabled={revokingSession}
                              onClick={() => void handleRevokeTitleSession()}
                            >
                              {revokingSession
                                ? "Clearing Title Session…"
                                : `Clear Stale Title Session for ${selectedPlayer.username}`}
                            </button>
                          </p>
                        )}
                      {capabilities.adminGrants.excludedFields.length > 0 && (
                        <p>
                          <strong>Intentionally excluded</strong>{" "}
                          {capabilities.adminGrants.excludedFields.join(", ")}
                        </p>
                      )}
                    </aside>

                    <label>
                      Safe Resource / Item
                      <select
                        aria-label="Safe Resource"
                        value={selectedResourceKey}
                        onChange={(e) => handleResourceChange(e.target.value)}
                      >
                        {capabilities.adminGrants.resources.map((r) => (
                          <option key={r.key} value={r.key}>
                            {r.label} · {r.kind}
                          </option>
                        ))}
                      </select>
                    </label>

                    {selectedResource && (
                      <p className="muted small">
                        {selectedResource.description}
                        <span className="limits">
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
                        </span>
                      </p>
                    )}

                    <label>
                      Amount
                      <input
                        aria-label="Grant Amount"
                        type="number"
                        min={selectedResource?.minAmount ?? 1}
                        max={selectedResource?.maxAmount ?? 1000000}
                        value={amount}
                        onChange={(e) => setAmount(e.target.value)}
                        required
                      />
                    </label>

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
                        Character Slot / ID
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
                      Audit Reason (required)
                      <input
                        aria-label="Grant Reason"
                        value={reason}
                        onChange={(e) => setReason(e.target.value)}
                        placeholder="e.g., Tournament reward"
                        minLength={3}
                        maxLength={280}
                        required
                      />
                    </label>

                    <button
                      type="submit"
                      className="primary-btn"
                      disabled={submittingGrant || !selectedPlayer || !selectedResource || loadingCaps}
                    >
                      {submittingGrant ? "Submitting Grant…" : "Submit Admin Grant"}
                    </button>
                    {selectedPlayer && (
                      <p className="muted small">
                        Target Player · <strong>{selectedPlayer.username}</strong> ·{" "}
                        {capabilities.titleName}
                      </p>
                    )}
                  </>
                )}
              </fieldset>
            </form>
          </div>
        </div>
      </section>

      <section className="admin-section" aria-label="Admin Grant Audit History">
        <div className="toolbar">
          <h2>Admin Grant Audit History</h2>
          <div className="filters">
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
              className="secondary-btn"
              onClick={() => void loadAuditHistory(auditFilterSlug)}
            >
              Refresh
            </button>
          </div>
        </div>

        <div className="table-wrap">
          <table className="audit-table">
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
                    <code>
                      {row.resourceKey} +{row.amount.toLocaleString()}
                    </code>
                    {row.itemId ? ` (${row.itemId})` : ""}
                    {row.characterId ? ` [char:${row.characterId}]` : ""}
                  </td>
                  <td data-label="Balance" className="number">
                    {row.beforeBalance !== null && row.afterBalance !== null
                      ? `${row.beforeBalance.toLocaleString()} → ${row.afterBalance.toLocaleString()}`
                      : "—"}
                  </td>
                  <td data-label="Reason">{row.reason}</td>
                  <td data-label="Outcome">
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
                  </td>
                </tr>
              ))}
              {auditRows.length === 0 && (
                <tr>
                  <td colSpan={8} className="muted">
                    No Admin Grant records yet.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>

      <section className="admin-section" aria-label="Title Availability Controls">
        <div className="toolbar">
          <h2>Title Availability Controls</h2>
          <button type="button" onClick={onTitlesChanged}>
            Refresh status
          </button>
        </div>
        <div className="table-wrap">
          <table className="audit-table switchboard">
            <thead>
              <tr>
                <th>Title</th>
                <th>Tier / Wave</th>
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
                  <td data-label="Tier / Wave">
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
                      <span className="muted small"> (desired: {t.desiredAvailability})</span>
                    )}
                  </td>
                  <td data-label="Desired availability">
                    <div
                      className="row-btns"
                      role="group"
                      aria-label={`Desired availability for ${t.name}`}
                    >
                      {(["Online", "Maintenance", "Offline"] as const).map((state) => (
                        <button
                          key={state}
                          type="button"
                          disabled={updating}
                          aria-pressed={t.desiredAvailability === state}
                          className={t.desiredAvailability === state ? "primary-btn" : "secondary-btn"}
                          onClick={() => void handleAvailabilityChange(t.slug, state)}
                        >
                          {state}
                        </button>
                      ))}
                    </div>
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
