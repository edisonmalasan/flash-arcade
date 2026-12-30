import type {
  AdminGrantAuditRecord,
  CatalogTitleSummary,
  PlayerPublic,
  TitleAvailability,
  TitleGrantResource,
} from "@flash-arcade/shared";
import { useEffect, useMemo, useState, type FormEvent } from "react";
import { hubApi, type TitleGrantCapabilitiesResponse } from "../api.js";

interface AdminPanelProps {
  titles: CatalogTitleSummary[];
  onTitlesChanged: () => Promise<void>;
  onStatus: (msg: string | null) => void;
  onError: (msg: string | null) => void;
}

export function AdminPanel({
  titles,
  onTitlesChanged,
  onStatus,
  onError,
}: AdminPanelProps) {
  const integratedTitles = useMemo(
    () => titles.filter((t) => t.integrated),
    [titles],
  );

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

  // Audit log state
  const [auditFilterSlug, setAuditFilterSlug] = useState("");
  const [auditRows, setAuditRows] = useState<AdminGrantAuditRecord[]>([]);

  const selectedResource: TitleGrantResource | null = useMemo(() => {
    if (!capabilities) return null;
    return (
      capabilities.adminGrants.resources.find((r) => r.key === selectedResourceKey) ??
      null
    );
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

  async function loadAuditHistory(slugFilter = auditFilterSlug) {
    try {
      const res = await hubApi.listAdminGrants({
        ...(slugFilter ? { titleSlug: slugFilter } : {}),
        limit: 50,
      });
      setAuditRows(res.grants);
    } catch (err) {
      onError(err instanceof Error ? err.message : "Failed to load Admin Grant audit history.");
    }
  }

  async function loadCapabilities(slug: string) {
    if (!slug) {
      setCapabilities(null);
      return;
    }
    setLoadingCaps(true);
    try {
      const caps = await hubApi.getTitleGrantCapabilities(slug);
      setCapabilities(caps);
      const first = caps.adminGrants.resources[0] ?? null;
      setSelectedResourceKey(first?.key ?? "");
      setAmount(first ? String(first.minAmount) : "1");
      setItemId(first?.allowedItemIds?.[0] ?? "");
      setCharacterId("");
    } catch (err) {
      setCapabilities(null);
      onError(err instanceof Error ? err.message : "Failed to load Title grant capabilities.");
    } finally {
      setLoadingCaps(false);
    }
  }

  useEffect(() => {
    void loadPlayers("");
    void loadAuditHistory("");
  }, []);

  useEffect(() => {
    if (!selectedSlug && integratedTitles.length > 0) {
      setSelectedSlug(integratedTitles[0]!.slug);
    }
  }, [integratedTitles, selectedSlug]);

  useEffect(() => {
    if (selectedSlug) {
      void loadCapabilities(selectedSlug);
    }
  }, [selectedSlug]);

  async function handleAvailabilityChange(slug: string, availability: TitleAvailability) {
    onError(null);
    onStatus(null);
    try {
      const res = await hubApi.setTitleAvailability(slug, availability);
      onStatus(`${res.title.name} availability set to ${res.title.desiredAvailability}.`);
      await onTitlesChanged();
    } catch (err) {
      onError(err instanceof Error ? err.message : "Could not update Title availability.");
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
    if (!selectedSlug || !selectedResource) {
      onError("Select a Title and a declared safe grantable resource.");
      return;
    }

    const parsedAmount = Number.parseInt(amount, 10);
    if (!Number.isInteger(parsedAmount)) {
      onError("Amount must be a whole number.");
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
          capabilities?.adminGrants.requiresCharacterId ||
          selectedResource.requiresCharacterId
            ? characterId.trim() || null
            : null,
        reason: reason.trim(),
      });
      const balanceNote =
        res.grant.beforeBalance !== null && res.grant.afterBalance !== null
          ? ` (${res.grant.beforeBalance} -> ${res.grant.afterBalance})`
          : "";
      const sessionNote = res.grant.activeSessionRevoked
        ? " Active Title Session was safely revoked before write."
        : "";
      onStatus(
        `Granted ${res.grant.amount} ${selectedResource.label} to ${res.grant.targetUsername} in ${capabilities?.titleName ?? selectedSlug}${balanceNote}.${sessionNote}`,
      );
      setReason("");
      await loadAuditHistory(auditFilterSlug);
    } catch (err) {
      onError(err instanceof Error ? err.message : "Admin Grant failed.");
      await loadAuditHistory(auditFilterSlug);
    } finally {
      setSubmittingGrant(false);
    }
  }

  const needsCharacter = Boolean(
    capabilities?.adminGrants.requiresCharacterId ||
      selectedResource?.requiresCharacterId,
  );

  return (
    <main className="content admin-view">
      <h1>Admin Operations</h1>

      <section className="admin-section" aria-label="Progress-Safe Admin Grants">
        <h2>Progress-Safe Admin Grants</h2>
        <p className="muted">
          Grant only Title-declared safe resources to a specific Player&apos;s Game Save. Every
          request is HMAC-signed, bounds-checked, session-safe, and written to the audit ledger.
        </p>

        <div className="admin-grid">
          <div className="admin-card">
            <h3>1. Select Target Player</h3>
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
                <strong>Target: {selectedPlayer.username}</strong>
                <span className="muted small">
                  {selectedPlayer.email} · {selectedPlayer.role} · {selectedPlayer.id}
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
                    className={selectedPlayer?.id === p.id ? "primary-btn" : "secondary-btn"}
                    onClick={() => setSelectedPlayer(p)}
                  >
                    {selectedPlayer?.id === p.id ? "Selected" : "Select"}
                  </button>
                </li>
              ))}
              {playerResults.length === 0 && (
                <li className="muted small">No matching Players found.</li>
              )}
            </ul>
          </div>

          <div className="admin-card">
            <h3>2. Configure Safe Grant</h3>
            <form className="auth-form" onSubmit={handleGrantSubmit}>
              <label>
                Title
                <select
                  aria-label="Grant Title"
                  value={selectedSlug}
                  onChange={(e) => setSelectedSlug(e.target.value)}
                >
                  {titles.map((t) => (
                    <option key={t.slug} value={t.slug}>
                      {t.name} ({t.adminGrantsSupported ? "Safe Grants Ready" : "Not Declared"})
                    </option>
                  ))}
                </select>
              </label>

              {loadingCaps && <p className="muted small">Loading Title grant capabilities...</p>}

              {capabilities && !capabilities.adminGrants.supported && (
                <div className="banner err">
                  {capabilities.titleName} has not declared progress-safe Admin Grant capabilities
                  yet.
                </div>
              )}

              {capabilities && capabilities.adminGrants.supported && (
                <>
                  {capabilities.adminGrants.safetyNotes && (
                    <p className="muted small">
                      <strong>Safety invariant:</strong> {capabilities.adminGrants.safetyNotes}{" "}
                      (Policy: <code>{capabilities.adminGrants.activeSessionPolicy}</code>)
                    </p>
                  )}

                  {capabilities.adminGrants.excludedFields.length > 0 && (
                    <p className="muted small">
                      <strong>Intentionally excluded:</strong>{" "}
                      {capabilities.adminGrants.excludedFields.join(", ")}
                    </p>
                  )}

                  <label>
                    Safe Resource / Item
                    <select
                      aria-label="Safe Resource"
                      value={selectedResourceKey}
                      onChange={(e) => handleResourceChange(e.target.value)}
                    >
                      {capabilities.adminGrants.resources.map((r) => (
                        <option key={r.key} value={r.key}>
                          {r.label} [{r.kind}] ({r.minAmount}–{r.maxAmount})
                        </option>
                      ))}
                    </select>
                  </label>

                  {selectedResource && (
                    <p className="muted small">
                      {selectedResource.description}
                      {selectedResource.maxTotalBalance
                        ? ` Max balance cap: ${selectedResource.maxTotalBalance.toLocaleString()}.`
                        : ""}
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
                      {selectedResource.allowedItemIds &&
                      selectedResource.allowedItemIds.length > 0 ? (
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
                      placeholder="e.g., Tournament reward or rollback compensation"
                      minLength={3}
                      maxLength={280}
                      required
                    />
                  </label>

                  <button
                    type="submit"
                    className="primary-btn"
                    disabled={submittingGrant || !selectedPlayer}
                  >
                    {submittingGrant ? "Submitting Grant..." : "Submit Admin Grant"}
                  </button>
                </>
              )}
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
                  <td className="small">{new Date(row.createdAt).toLocaleString()}</td>
                  <td>{row.adminUsername}</td>
                  <td>{row.targetUsername}</td>
                  <td>{row.titleSlug}</td>
                  <td>
                    <code>{row.resourceKey}</code> +{row.amount}
                    {row.itemId ? ` (${row.itemId})` : ""}
                    {row.characterId ? ` [char:${row.characterId}]` : ""}
                  </td>
                  <td className="small">
                    {row.beforeBalance !== null && row.afterBalance !== null
                      ? `${row.beforeBalance} -> ${row.afterBalance}`
                      : "—"}
                  </td>
                  <td className="small">{row.reason}</td>
                  <td>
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
                    {row.outcomeMessage && (
                      <div className="muted small">{row.outcomeMessage}</div>
                    )}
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
        <h2>Title Availability Controls</h2>
        <div className="table-wrap">
          <table className="audit-table">
            <thead>
              <tr>
                <th>Title</th>
                <th>Tier / Wave</th>
                <th>Health</th>
                <th>Desired / Effective</th>
                <th>Controls</th>
              </tr>
            </thead>
            <tbody>
              {titles.map((t) => (
                <tr key={t.slug}>
                  <td>
                    <strong>{t.name}</strong>
                    <div className="muted small">{t.slug}</div>
                  </td>
                  <td className="small">
                    Tier {t.tier} · {t.wave}
                  </td>
                  <td className="small">{t.healthStatus}</td>
                  <td>
                    <span className={`pill status-${t.effectiveAvailability.toLowerCase()}`}>
                      {t.effectiveAvailability}
                    </span>
                    {t.desiredAvailability !== t.effectiveAvailability && (
                      <span className="muted small"> (desired: {t.desiredAvailability})</span>
                    )}
                  </td>
                  <td>
                    <div className="row-btns">
                      {(["Online", "Maintenance", "Offline"] as const).map((state) => (
                        <button
                          key={state}
                          type="button"
                          className={
                            t.desiredAvailability === state ? "primary-btn" : "secondary-btn"
                          }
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
