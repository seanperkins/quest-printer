import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { getTheme, THEME_LIST, type ThemeId } from '../../shared/themes';
import type { HostMission, HostSnapshot, PrinterTelemetry } from '../../shared/types';
import type { PartyStore } from '../sync';

type HostTab = 'missions' | 'theme' | 'history';
type MissionFilter = 'all' | 'queued' | 'indeck' | 'dealt' | 'disabled';

const STALE_TELEMETRY_MS = 3 * 60 * 1000;

export interface HostPageProps {
  store: PartyStore;
  pollIntervalMs?: number;
}

function formatTelemetry(status: PrinterTelemetry): string {
  if (!status.updatedAt) return 'Printer Offline';
  const ageMs = Date.now() - Date.parse(status.updatedAt);
  if (!status.connected || Number.isNaN(ageMs) || ageMs > STALE_TELEMETRY_MS) {
    return `${status.name ?? 'PeriPage'} · Stale / Offline`;
  }
  const bat = status.battery !== null ? `${status.battery}%` : '--%';
  return `${status.name ?? 'PeriPage'} · ${bat} · Online`;
}

export function HostPage({ store, pollIntervalMs = 3000 }: HostPageProps) {
  const isLocalDev = store.getState().mode === 'local-dev';
  const [snapshot, setSnapshot] = useState<HostSnapshot | null>(null);
  const [authLocked, setAuthLocked] = useState<boolean>(!isLocalDev);
  const [loading, setLoading] = useState<boolean>(true);
  const [pin, setPin] = useState('');
  const [remember, setRemember] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [submittingPin, setSubmittingPin] = useState(false);

  const [tab, setTab] = useState<HostTab>('missions');
  const [filter, setFilter] = useState<MissionFilter>('all');
  const [search, setSearch] = useState('');
  const [newText, setNewText] = useState('');
  const [newQueueNext, setNewQueueNext] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingText, setEditingText] = useState('');
  const [confirmRemoveId, setConfirmRemoveId] = useState<string | null>(null);
  const [confirmReset, setConfirmReset] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  const versionRef = useRef<number | undefined>(undefined);

  const refreshHostState = useCallback(
    async (incremental: boolean) => {
      const since = incremental ? versionRef.current : undefined;
      const result = await store.fetchHostState(since);
      if (result.ok) {
        setAuthLocked(false);
        setAuthError(null);
        if (result.data.unchanged) {
          setSnapshot((prev) =>
            prev
              ? {
                  ...prev,
                  version: result.data.version,
                  resetEpoch: result.data.resetEpoch,
                  printerStatus: result.data.printerStatus,
                }
              : prev,
          );
          versionRef.current = result.data.version;
        } else {
          const { unchanged: _u, ...full } = result.data;
          setSnapshot(full);
          versionRef.current = full.version;
        }
        return;
      }

      if (result.kind === 'http' && (result.status === 401 || result.status === 403)) {
        setAuthLocked(true);
        setSnapshot(null);
        versionRef.current = undefined;
        return;
      }

      if (result.kind === 'http' && result.status === 503) {
        setAuthLocked(true);
        setAuthError('Server misconfigured or unavailable (503). Check HOST_PIN and DATABASE_URL.');
        return;
      }

      const errMsg =
        result.kind === 'network'
          ? 'Server unavailable (network error). Check Wi-Fi and retry.'
          : result.message || 'Unable to reach handler console.';
      if (!incremental || !versionRef.current) {
        setAuthError(errMsg);
      }
      setStatusMessage(errMsg);
    },
    [store],
  );

  useEffect(() => {
    let active = true;
    void refreshHostState(false).finally(() => {
      if (active) setLoading(false);
    });
    return () => {
      active = false;
    };
  }, [refreshHostState]);

  useEffect(() => {
    if (authLocked || loading) return;
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') {
        void refreshHostState(true);
      }
    }, pollIntervalMs);
    return () => clearInterval(timer);
  }, [authLocked, loading, pollIntervalMs, refreshHostState]);

  async function handlePinSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!pin.trim() || submittingPin) return;
    setSubmittingPin(true);
    setAuthError(null);
    try {
      const res = await store.verifyHostPin(pin, remember);
      if (res.ok) {
        setPin('');
        await refreshHostState(false);
      } else if (res.kind === 'http' && res.status === 429) {
        setAuthError(`Too many failed attempts. Retry in ${res.retryAfterSeconds ?? 60}s.`);
      } else if (res.kind === 'http' && res.status === 503) {
        setAuthError('Server misconfigured or unavailable (503).');
      } else {
        setAuthError(res.message || 'Invalid Handler PIN.');
      }
    } finally {
      setSubmittingPin(false);
    }
  }

  async function handleLogout() {
    const res = await store.logoutHost();
    if (res.ok || (res.kind === 'http' && res.status === 401)) {
      setAuthLocked(true);
      setSnapshot(null);
      versionRef.current = undefined;
      setStatusMessage(null);
      return;
    }
    setStatusMessage(
      'Sign-out failed — your session may still be active on this device. Retry when online.',
    );
  }

  async function handleAddMission(e: React.FormEvent) {
    e.preventDefault();
    const trimmed = newText.trim();
    if (!trimmed) return;
    const res = await store.addMission(trimmed, newQueueNext);
    if (res.ok) {
      setSnapshot(res.data);
      versionRef.current = res.data.version;
      setNewText('');
      setNewQueueNext(false);
      setStatusMessage('Mission added to live deck.');
    } else {
      setStatusMessage(res.message);
    }
  }

  async function handlePatch(id: string, patch: { text?: string; enabled?: boolean; queueNext?: boolean }) {
    const res = await store.updateMission(id, patch);
    if (res.ok) {
      setSnapshot(res.data);
      versionRef.current = res.data.version;
      setEditingId(null);
      setStatusMessage(null);
    } else {
      setStatusMessage(res.message);
    }
  }

  async function handleRemove(id: string) {
    const res = await store.deleteMission(id);
    if (res.ok) {
      setSnapshot(res.data);
      versionRef.current = res.data.version;
      setConfirmRemoveId(null);
      setStatusMessage('Mission removed from live deck.');
    } else {
      setStatusMessage(res.message);
    }
  }

  async function handleReshuffle() {
    const res = await store.reshuffleDeck();
    if (res.ok) {
      setSnapshot(res.data);
      versionRef.current = res.data.version;
      setStatusMessage('Deck reshuffled.');
    } else {
      setStatusMessage(res.message);
    }
  }

  async function handleReset() {
    const res = await store.resetParty();
    if (res.ok) {
      setSnapshot(res.data);
      versionRef.current = res.data.version;
      setConfirmReset(false);
      setStatusMessage('Party reset to default 39 directives.');
    } else {
      setStatusMessage(res.message);
    }
  }

  async function handleCooldown(seconds: number) {
    const res = await store.updateSettings({ cooldownSeconds: seconds });
    if (res.ok) {
      setSnapshot(res.data);
      versionRef.current = res.data.version;
      setStatusMessage(`Cooldown set to ${seconds}s.`);
    } else {
      setStatusMessage(res.message);
    }
  }

  async function handleTheme(themeId: ThemeId) {
    const res = await store.updateSettings({ theme: themeId });
    if (res.ok) {
      setSnapshot(res.data);
      versionRef.current = res.data.version;
      setStatusMessage(`Theme switched to ${getTheme(themeId).name}.`);
    } else {
      setStatusMessage(res.message);
    }
  }

  async function handleRevokeKiosks() {
    const res = await store.revokeAllKiosks();
    setStatusMessage(res.ok ? 'All kiosk sessions revoked.' : res.message);
  }

  const filteredMissions = useMemo(() => {
    if (!snapshot) return [];
    const q = search.trim().toLowerCase();
    return snapshot.missions.filter((m) => {
      if (q && !m.text.toLowerCase().includes(q)) return false;
      if (filter === 'queued') return m.queueOrder !== null && m.enabled;
      if (filter === 'indeck') return m.enabled && m.inDeck;
      if (filter === 'dealt') return m.enabled && !m.inDeck;
      if (filter === 'disabled') return !m.enabled;
      return true;
    });
  }, [snapshot, search, filter]);

  const queueRanks = useMemo(() => {
    const map = new Map<string, number>();
    if (!snapshot) return map;
    const queued = snapshot.missions
      .filter((m) => m.enabled && m.queueOrder !== null)
      .sort((a, b) => a.queueOrder! - b.queueOrder! || a.id.localeCompare(b.id));
    queued.forEach((m, idx) => map.set(m.id, idx + 1));
    return map;
  }, [snapshot]);

  function renderBadge(m: HostMission) {
    if (!m.enabled) return <span className="badge badge--disabled">DISABLED</span>;
    const rank = queueRanks.get(m.id);
    if (rank !== undefined) return <span className="badge badge--queued">QUEUED #{rank}</span>;
    if (m.inDeck) return <span className="badge badge--indeck">IN DECK</span>;
    return <span className="badge badge--dealt">DEALT</span>;
  }

  if (loading) {
    return (
      <main className="host-shell">
        <div className="auth-gate">
          <span className="kiosk-stamp">HANDLER LINK</span>
          <p className="readout-sub">ESTABLISHING SECURE CHANNEL...</p>
        </div>
      </main>
    );
  }

  if (authLocked || !snapshot) {
    return (
      <main className="host-shell">
        <form className="auth-gate" onSubmit={handlePinSubmit}>
          <span className="kiosk-stamp">REMOTE HANDLER</span>
          <h1 className="kiosk-title">ENTER HANDLER PIN</h1>
          <p className="readout-sub">
            Sign in once to manage party missions in real time.
          </p>
          <input
            type="password"
            inputMode="numeric"
            autoComplete="current-password"
            className="input"
            aria-label="Handler PIN"
            placeholder="Handler PIN"
            value={pin}
            onChange={(e) => setPin(e.target.value)}
          />
          <label className="checkbox-label">
            <input
              type="checkbox"
              checked={remember}
              onChange={(e) => setRemember(e.target.checked)}
            />
            Keep signed in on this phone (7 days)
          </label>
          {authError && (
            <p className="error-text" role="alert">
              {authError}
            </p>
          )}
          <button
            type="submit"
            className="btn btn--primary"
            disabled={submittingPin || !pin.trim()}
          >
            {submittingPin ? 'VERIFYING...' : 'SIGN IN'}
          </button>
        </form>
      </main>
    );
  }

  const enabledCount = snapshot.missions.filter((m) => m.enabled).length;
  const remainingCount = snapshot.missions.filter((m) => m.enabled && m.inDeck).length;
  const activeTheme = getTheme(snapshot.theme);
  const missionIds = new Set(snapshot.missions.map((m) => m.id));

  return (
    <main className="host-shell">
      <header className="host-header">
        <div className="host-brand">
          <h1>HANDLER CONSOLE</h1>
          <span>
            {isLocalDev ? 'LOCAL DEV MODE — NO PIN REQUIRED' : `LIVE SYNC · REV v${snapshot.version}`}
          </span>
        </div>
        {!isLocalDev && (
          <button type="button" className="btn btn--ghost btn--sm" onClick={() => void handleLogout()}>
            SIGN OUT
          </button>
        )}
      </header>

      <section className="telemetry-strip">
        <div className="metric-card">
          <span className="metric-label">Deck Remaining</span>
          <span className="metric-value">
            {remainingCount} / {enabledCount}
          </span>
        </div>
        <div className="metric-card">
          <span className="metric-label">Dealt Total</span>
          <span className="metric-value">{snapshot.dealtLog.length}</span>
        </div>
        <div className="metric-card">
          <span className="metric-label">Printer</span>
          <span className="metric-value">{formatTelemetry(snapshot.printerStatus)}</span>
        </div>
        <div className="metric-card">
          <span className="metric-label">Theme</span>
          <span className="metric-value">{activeTheme.name}</span>
        </div>
      </section>

      <form className="quick-add-card" onSubmit={handleAddMission}>
        <div className="row">
          <input
            type="text"
            className="input"
            maxLength={500}
            placeholder="Add a new party mission..."
            value={newText}
            onChange={(e) => setNewText(e.target.value)}
          />
        </div>
        <div className="row">
          <label className="checkbox-label">
            <input
              type="checkbox"
              checked={newQueueNext}
              onChange={(e) => setNewQueueNext(e.target.checked)}
            />
            Queue Next (very next guest gets this)
          </label>
          <button type="submit" className="btn btn--primary" disabled={!newText.trim()}>
            ADD
          </button>
        </div>
      </form>

      {statusMessage && (
        <p className="readout-sub" role="status">
          {statusMessage}
        </p>
      )}

      <div className="drawer-tabs" role="tablist">
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'missions'}
          className={`drawer-tab ${tab === 'missions' ? 'drawer-tab--active' : ''}`}
          onClick={() => setTab('missions')}
        >
          MISSIONS ({snapshot.missions.length})
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'theme'}
          className={`drawer-tab ${tab === 'theme' ? 'drawer-tab--active' : ''}`}
          onClick={() => setTab('theme')}
        >
          THEME
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'history'}
          className={`drawer-tab ${tab === 'history' ? 'drawer-tab--active' : ''}`}
          onClick={() => setTab('history')}
        >
          HISTORY & CONTROLS
        </button>
      </div>

      {tab === 'theme' ? (
        <section className="drawer-section">
          <h3>Live Kiosk & Slip Theme</h3>
          <p className="readout-sub">
            Changes the tablet kiosk appearance and every printed thermal slip in real time.
          </p>
          <div className="theme-grid">
            {THEME_LIST.map((theme) => {
              const isSelected = activeTheme.id === theme.id;
              return (
                <button
                  key={theme.id}
                  type="button"
                  aria-pressed={isSelected}
                  className={`theme-card ${isSelected ? 'theme-card--active' : ''}`}
                  onClick={() => void handleTheme(theme.id)}
                >
                  <div className="theme-swatches" aria-hidden="true">
                    {theme.swatches.map((hex, i) => (
                      <span key={i} className="theme-swatch" style={{ backgroundColor: hex }} />
                    ))}
                  </div>
                  <div className="row">
                    <span className="theme-card__name">{theme.name}</span>
                    {isSelected && <span className="badge badge--queued">ACTIVE</span>}
                  </div>
                  <p className="theme-card__tagline">{theme.tagline}</p>
                  <span className="theme-card__meta">
                    SLIP: {theme.slip.bannerText} · {theme.slip.unitPrefix} #001
                  </span>
                </button>
              );
            })}
          </div>
        </section>
      ) : tab === 'missions' ? (
        <>
          <div className="row">
            <input
              type="search"
              className="input"
              placeholder="Filter missions..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>
          <div className="filter-pills">
            {(
              [
                ['all', 'ALL'],
                ['queued', 'QUEUED'],
                ['indeck', 'IN DECK'],
                ['dealt', 'DEALT'],
                ['disabled', 'DISABLED'],
              ] as [MissionFilter, string][]
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                className={`seg-btn ${filter === key ? 'seg-btn--active' : ''}`}
                onClick={() => setFilter(key)}
              >
                {label}
              </button>
            ))}
          </div>

          <section className="mission-list">
            {filteredMissions.length === 0 ? (
              <p className="readout-sub">No missions match this filter.</p>
            ) : (
              filteredMissions.map((m) => {
                const isEditing = editingId === m.id;
                const isConfirmingRemove = confirmRemoveId === m.id;
                return (
                  <article
                    key={m.id}
                    className={`mission-card ${!m.enabled ? 'mission-card--disabled' : ''} ${m.queueOrder !== null && m.enabled ? 'mission-card--queued' : ''}`}
                  >
                    <div className="row">
                      {renderBadge(m)}
                      <div className="row">
                        {m.queueOrder !== null && m.enabled ? (
                          <button
                            type="button"
                            className="btn btn--ghost btn--sm"
                            onClick={() => void handlePatch(m.id, { queueNext: false })}
                          >
                            UNQUEUE
                          </button>
                        ) : (
                          <button
                            type="button"
                            className="btn btn--ghost btn--sm"
                            onClick={() => void handlePatch(m.id, { queueNext: true })}
                          >
                            QUEUE NEXT
                          </button>
                        )}
                        <button
                          type="button"
                          className="btn btn--ghost btn--sm"
                          onClick={() => void handlePatch(m.id, { enabled: !m.enabled })}
                        >
                          {m.enabled ? 'DISABLE' : 'ENABLE'}
                        </button>
                        <button
                          type="button"
                          className="btn btn--ghost btn--sm"
                          onClick={() => {
                            setEditingId(m.id);
                            setEditingText(m.text);
                          }}
                        >
                          EDIT
                        </button>
                        {isConfirmingRemove ? (
                          <button
                            type="button"
                            className="btn btn--danger btn--sm"
                            onClick={() => void handleRemove(m.id)}
                          >
                            CONFIRM REMOVE
                          </button>
                        ) : (
                          <button
                            type="button"
                            className="btn btn--danger btn--sm"
                            onClick={() => setConfirmRemoveId(m.id)}
                          >
                            REMOVE
                          </button>
                        )}
                      </div>
                    </div>

                    {isEditing ? (
                      <div className="row">
                        <input
                          type="text"
                          className="input"
                          maxLength={500}
                          value={editingText}
                          onChange={(e) => setEditingText(e.target.value)}
                        />
                        <button
                          type="button"
                          className="btn btn--primary btn--sm"
                          onClick={() => void handlePatch(m.id, { text: editingText })}
                        >
                          SAVE
                        </button>
                        <button
                          type="button"
                          className="btn btn--ghost btn--sm"
                          onClick={() => setEditingId(null)}
                        >
                          CANCEL
                        </button>
                      </div>
                    ) : (
                      <p className="mission-text">{m.text}</p>
                    )}
                  </article>
                );
              })
            )}
          </section>
        </>
      ) : (
        <>
          <section className="drawer-section">
            <h3>Kiosk Cooldown</h3>
            <div className="seg-group">
              {[0, 3, 5, 10].map((sec) => (
                <button
                  key={sec}
                  type="button"
                  className={`seg-btn ${snapshot.cooldownSeconds === sec ? 'seg-btn--active' : ''}`}
                  onClick={() => void handleCooldown(sec)}
                >
                  {sec}s
                </button>
              ))}
            </div>
          </section>

          <section className="drawer-section">
            <h3>Deck Controls</h3>
            <div className="row">
              <button type="button" className="btn" onClick={() => void handleReshuffle()}>
                RESHUFFLE DECK
              </button>
              {!confirmReset ? (
                <button
                  type="button"
                  className="btn btn--danger"
                  onClick={() => setConfirmReset(true)}
                >
                  RESET TO DEFAULT 39
                </button>
              ) : (
                <div className="row">
                  <button
                    type="button"
                    className="btn btn--danger"
                    onClick={() => void handleReset()}
                  >
                    CONFIRM FULL RESET
                  </button>
                  <button
                    type="button"
                    className="btn btn--ghost btn--sm"
                    onClick={() => setConfirmReset(false)}
                  >
                    CANCEL
                  </button>
                </div>
              )}
              {!isLocalDev && (
                <button
                  type="button"
                  className="btn btn--ghost"
                  onClick={() => void handleRevokeKiosks()}
                >
                  REVOKE KIOSK DEVICES
                </button>
              )}
            </div>
          </section>

          <section className="mission-list">
            <h3 className="metric-label">Dealt History ({snapshot.dealtLog.length})</h3>
            {snapshot.dealtLog.length === 0 ? (
              <p className="readout-sub">No missions dealt yet.</p>
            ) : (
              snapshot.dealtLog.map((entry) => (
                <article key={entry.id} className="history-item">
                  <div className="row">
                    <span className="badge badge--dealt">
                      DIRECTIVE #{String(entry.directiveNum).padStart(3, '0')}
                    </span>
                    <span className="readout-sub">
                      {new Date(entry.dealtAt).toLocaleTimeString([], {
                        hour: 'numeric',
                        minute: '2-digit',
                      })}
                    </span>
                    {entry.missionId && missionIds.has(entry.missionId) && (
                      <button
                        type="button"
                        className="btn btn--ghost btn--sm"
                        onClick={() => void handlePatch(entry.missionId!, { queueNext: true })}
                      >
                        QUEUE AGAIN
                      </button>
                    )}
                  </div>
                  <p className="mission-text">{entry.missionText}</p>
                </article>
              ))
            )}
          </section>
        </>
      )}
    </main>
  );
}
