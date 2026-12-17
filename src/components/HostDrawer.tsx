import { useCallback, useEffect, useRef, useState } from 'react';
import type { DarknessLevel, PrintMode, PrinterSettings, ThemeId } from '../../shared/types';
import type { PrinterState } from '../printer';
import type { KioskStoreState, PartyStore } from '../sync';
import {
  getOfflineUnlockRetryAfterSeconds,
  hasDrawerVerifier,
  saveDrawerVerifier,
  verifyDrawerPinOffline,
} from '../sync/drawer-verifier';
import { QrCode } from './QrCode';

export interface LastPrintedSlip {
  directiveNum: number;
  missionText: string;
  theme?: ThemeId;
}

export interface SimulatorPreview extends LastPrintedSlip {
  previewDataUrl: string | null;
}

export interface HostDrawerProps {
  open: boolean;
  onClose: () => void;
  store: PartyStore;
  storeState: KioskStoreState;
  printerState: PrinterState;
  settings: PrinterSettings;
  onUpdateSettings: (patch: Partial<PrinterSettings>) => void;
  onConnectPrinter: () => Promise<void>;
  onDisconnectPrinter: () => Promise<void>;
  onTestPrint: () => Promise<void>;
  onReprintLast: () => Promise<void>;
  lastPrintedSlip: LastPrintedSlip | null;
  simulatorPreview: SimulatorPreview | null;
  offlineCooldown: number;
  onOfflineCooldownChange: (seconds: number) => void;
  updateAvailable?: boolean;
  onCheckAppUpdate?: () => void;
  idleLockMs?: number;
}

type DrawerTab = 'printer' | 'remote' | 'local';
type UnlockMode = 'locked' | 'online' | 'offline' | 'local-dev';

const DEFAULT_IDLE_LOCK_MS = 120_000;

export function HostDrawer({
  open,
  onClose,
  store,
  storeState,
  printerState,
  settings,
  onUpdateSettings,
  onConnectPrinter,
  onDisconnectPrinter,
  onTestPrint,
  onReprintLast,
  lastPrintedSlip,
  simulatorPreview,
  offlineCooldown,
  onOfflineCooldownChange,
  updateAvailable = false,
  onCheckAppUpdate,
  idleLockMs = DEFAULT_IDLE_LOCK_MS,
}: HostDrawerProps) {
  const [unlockMode, setUnlockMode] = useState<UnlockMode>('locked');
  const [tab, setTab] = useState<DrawerTab>('printer');
  const [pin, setPin] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [actionMsg, setActionMsg] = useState<string | null>(null);
  const [showLogs, setShowLogs] = useState(false);
  const [copiedUrl, setCopiedUrl] = useState(false);
  const idleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lockGenRef = useRef(0);

  const lockNow = useCallback(() => {
    lockGenRef.current += 1;
    setUnlockMode('locked');
    setSubmitting(false);
    setPin('');
    setAuthError(null);
    setActionMsg(null);
    setShowLogs(false);
    setTab('printer');
  }, []);

  const resetIdleTimer = useCallback(() => {
    if (idleTimerRef.current !== null) clearTimeout(idleTimerRef.current);
    if (!open || unlockMode === 'locked' || unlockMode === 'local-dev') return;
    idleTimerRef.current = setTimeout(() => {
      lockNow();
    }, idleLockMs);
  }, [open, unlockMode, idleLockMs, lockNow]);

  useEffect(() => {
    if (!open) {
      lockNow();
      return;
    }
    if (storeState.mode === 'local-dev') {
      setUnlockMode('local-dev');
    } else {
      lockNow();
    }
  }, [open, storeState.mode, lockNow]);

  useEffect(() => {
    resetIdleTimer();
    return () => {
      if (idleTimerRef.current !== null) clearTimeout(idleTimerRef.current);
    };
  }, [resetIdleTimer]);

  if (!open) return null;

  const isUnlocked = unlockMode !== 'locked';
  const isOfflineOnly = unlockMode === 'offline';
  const hostUrl =
    typeof window !== 'undefined' ? `${window.location.origin}/host` : '/host';

  async function handleUnlock(e: React.FormEvent) {
    e.preventDefault();
    if (!pin.trim() || submitting) return;
    const gen = lockGenRef.current;
    setSubmitting(true);
    setAuthError(null);

    const submitted = pin;
    try {
      const result = await store.enrollKiosk(submitted);
      if (gen !== lockGenRef.current) return;
      if (result.ok) {
        await saveDrawerVerifier(submitted);
        if (gen !== lockGenRef.current) return;
        setPin('');
        setUnlockMode('online');
        return;
      }

      if (result.kind === 'http') {
        // Any HTTP error (401/429/503/5xx) keeps the drawer locked and never touches verifier.
        if (result.status === 429) {
          const wait = result.retryAfterSeconds ?? 60;
          setAuthError(`Too many failed attempts. Retry in ${wait}s.`);
        } else if (result.status === 503) {
          setAuthError('Server misconfigured or unavailable (503).');
        } else {
          setAuthError(result.message || 'Invalid Handler PIN.');
        }
        return;
      }

      // Network transport loss only: allow local offline recovery on an already-enrolled device.
      if (!hasDrawerVerifier()) {
        setAuthError('Offline: terminal must be enrolled online at least once before offline unlock.');
        return;
      }
      const retryAfter = getOfflineUnlockRetryAfterSeconds();
      if (retryAfter > 0) {
        setAuthError(`Too many offline attempts. Retry in ${retryAfter}s.`);
        return;
      }
      const validOffline = await verifyDrawerPinOffline(submitted);
      if (gen !== lockGenRef.current) return;
      if (validOffline) {
        setPin('');
        setUnlockMode('offline');
        setTab('local');
      } else {
        const nextRetry = getOfflineUnlockRetryAfterSeconds();
        setAuthError(
          nextRetry > 0
            ? `Too many offline attempts. Retry in ${nextRetry}s.`
            : 'Invalid Handler PIN (offline verification).',
        );
      }
    } finally {
      if (gen === lockGenRef.current) setSubmitting(false);
    }
  }

  async function runAction(label: string, fn: () => Promise<void>) {
    setActionMsg(null);
    try {
      await fn();
      setActionMsg(label);
    } catch (err) {
      setActionMsg(err instanceof Error ? err.message : 'Action failed');
    }
  }

  async function handleCopyUrl() {
    try {
      await navigator.clipboard?.writeText(hostUrl);
      setCopiedUrl(true);
      setTimeout(() => setCopiedUrl(false), 2000);
    } catch {
      setCopiedUrl(false);
    }
  }

  return (
    <div
      className="drawer-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="Handler Drawer"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className="drawer-panel"
        onPointerDown={resetIdleTimer}
        onKeyDown={resetIdleTimer}
      >
        <div className="drawer-header">
          <h2 className="drawer-title">
            {isUnlocked ? 'HANDLER CONSOLE // UNLOCKED' : 'HANDLER CONSOLE // LOCKED'}
          </h2>
          <div className="row">
            {isUnlocked && unlockMode !== 'local-dev' && (
              <button type="button" className="btn btn--ghost btn--sm" onClick={lockNow}>
                LOCK
              </button>
            )}
            <button type="button" className="btn btn--ghost btn--sm" onClick={onClose}>
              CLOSE
            </button>
          </div>
        </div>

        {!isUnlocked ? (
          <div className="drawer-body">
            <form className="drawer-section" onSubmit={handleUnlock}>
              <h3>Verify Handler PIN</h3>
              <p className="readout-sub">
                Unlocks tablet printer controls and authorizes this kiosk terminal (kiosk scope
                only).
              </p>
              <input
                type="password"
                inputMode="numeric"
                autoComplete="off"
                className="input"
                aria-label="Handler PIN"
                placeholder="Enter Handler PIN"
                value={pin}
                onChange={(e) => setPin(e.target.value)}
              />
              {authError && (
                <p className="error-text" role="alert">
                  {authError}
                </p>
              )}
              <button
                type="submit"
                className="btn btn--primary"
                disabled={submitting || !pin.trim()}
              >
                {submitting ? 'VERIFYING...' : 'UNLOCK & AUTHORIZE KIOSK'}
              </button>
            </form>
          </div>
        ) : (
          <>
            <div className="drawer-tabs" role="tablist">
              <button
                type="button"
                role="tab"
                aria-selected={tab === 'printer'}
                className={`drawer-tab ${tab === 'printer' ? 'drawer-tab--active' : ''}`}
                onClick={() => setTab('printer')}
              >
                PRINTER
              </button>
              {!isOfflineOnly && (
                <button
                  type="button"
                  role="tab"
                  aria-selected={tab === 'remote'}
                  className={`drawer-tab ${tab === 'remote' ? 'drawer-tab--active' : ''}`}
                  onClick={() => setTab('remote')}
                >
                  REMOTE HOST
                </button>
              )}
              <button
                type="button"
                role="tab"
                aria-selected={tab === 'local'}
                className={`drawer-tab ${tab === 'local' ? 'drawer-tab--active' : ''}`}
                onClick={() => setTab('local')}
              >
                RECOVERY
              </button>
            </div>

            <div className="drawer-body">
              {isOfflineOnly && (
                <div className="kiosk-banner">
                  OFFLINE RECOVERY MODE — LOCAL CONTROLS ONLY
                </div>
              )}
              {unlockMode === 'local-dev' && (
                <div className="kiosk-banner">LOCAL DEV MODE — NO PIN REQUIRED</div>
              )}
              {actionMsg && <p className="readout-sub">{actionMsg}</p>}

              {tab === 'printer' && (
                <>
                  <div className="drawer-section">
                    <h3>PeriPage BLE Connection</h3>
                    <div className="row">
                      <span className="readout-sub">
                        {printerState.connected
                          ? `${printerState.name ?? 'PeriPage'} · ${printerState.battery ?? '--'}% · ${printerState.mode}`
                          : 'Disconnected'}
                      </span>
                      {printerState.connected ? (
                        <button
                          type="button"
                          className="btn btn--danger btn--sm"
                          onClick={() => runAction('Printer disconnected', onDisconnectPrinter)}
                        >
                          DISCONNECT
                        </button>
                      ) : (
                        <button
                          type="button"
                          className="btn btn--primary btn--sm"
                          onClick={() => runAction('Printer connected', onConnectPrinter)}
                        >
                          CONNECT BLE
                        </button>
                      )}
                    </div>
                    {printerState.firmware && (
                      <span className="readout-sub">
                        FW: {printerState.firmware} · SN: {printerState.serial ?? '—'}
                      </span>
                    )}
                    <label className="checkbox-label">
                      <input
                        type="checkbox"
                        checked={settings.scanAllDevices}
                        onChange={(e) => onUpdateSettings({ scanAllDevices: e.target.checked })}
                      />
                      Scan all Bluetooth devices (fallback)
                    </label>
                  </div>

                  <div className="drawer-section">
                    <h3>Print Tuning</h3>
                    <span className="readout-sub">Darkness</span>
                    <div className="seg-group">
                      {(['light', 'normal', 'dark'] as DarknessLevel[]).map((level) => (
                        <button
                          key={level}
                          type="button"
                          className={`seg-btn ${settings.darkness === level ? 'seg-btn--active' : ''}`}
                          onClick={() => onUpdateSettings({ darkness: level })}
                        >
                          {level.toUpperCase()}
                        </button>
                      ))}
                    </div>

                    <label className="row">
                      <span className="readout-sub">Tear-bar feed: {settings.feedDots} dots</span>
                      <input
                        type="range"
                        min={40}
                        max={180}
                        step={4}
                        value={settings.feedDots}
                        onChange={(e) => onUpdateSettings({ feedDots: Number(e.target.value) })}
                      />
                    </label>

                    <span className="readout-sub">Print Mode</span>
                    <div className="seg-group">
                      {(['graphic', 'text'] as PrintMode[]).map((mode) => (
                        <button
                          key={mode}
                          type="button"
                          className={`seg-btn ${settings.printMode === mode ? 'seg-btn--active' : ''}`}
                          onClick={() => onUpdateSettings({ printMode: mode })}
                        >
                          {mode === 'graphic' ? 'DOSSIER GRAPHIC' : 'PLAIN TEXT'}
                        </button>
                      ))}
                    </div>

                    <button
                      type="button"
                      className="btn"
                      onClick={() => runAction('Test slip printed (#000)', onTestPrint)}
                    >
                      TEST PRINT (#000)
                    </button>
                  </div>

                  <div className="drawer-section">
                    <h3>Simulator / Preview Mode</h3>
                    <label className="checkbox-label">
                      <input
                        type="checkbox"
                        checked={settings.simulatorMode}
                        onChange={(e) => onUpdateSettings({ simulatorMode: e.target.checked })}
                      />
                      Simulator mode (local preview only — does not consume live deck)
                    </label>
                    {simulatorPreview && (
                      <div className="slip-preview-frame" data-testid="slip-preview">
                        {simulatorPreview.previewDataUrl ? (
                          <img
                            src={simulatorPreview.previewDataUrl}
                            alt={`Rendered slip preview for Directive #${String(simulatorPreview.directiveNum).padStart(3, '0')}`}
                            className="slip-preview-img"
                          />
                        ) : (
                          <div>
                            <strong>
                              DIRECTIVE #{String(simulatorPreview.directiveNum).padStart(3, '0')}
                            </strong>
                            <p>{simulatorPreview.missionText}</p>
                          </div>
                        )}
                      </div>
                    )}
                  </div>

                  <div className="drawer-section">
                    <div className="row">
                      <h3>BLE Diagnostics ({printerState.logs.length})</h3>
                      <button
                        type="button"
                        className="btn btn--ghost btn--sm"
                        onClick={() => setShowLogs((v) => !v)}
                      >
                        {showLogs ? 'HIDE' : 'SHOW'}
                      </button>
                    </div>
                    {showLogs && (
                      <div className="log-box" data-testid="ble-logs">
                        {printerState.logs.length === 0 ? (
                          <span>No BLE events yet.</span>
                        ) : (
                          printerState.logs.map((entry, idx) => (
                            <div key={`${entry.timestamp}-${idx}`}>
                              {entry.timestamp.slice(11, 19)} · {entry.message}
                            </div>
                          ))
                        )}
                      </div>
                    )}
                  </div>
                </>
              )}

              {tab === 'remote' && !isOfflineOnly && (
                <>
                  <div className="drawer-section">
                    <h3>Remote Host Phone Access</h3>
                    <p className="readout-sub">
                      Scan on your phone to add, queue, edit, or remove missions live. PIN is
                      never embedded in the QR code.
                    </p>
                    <div className="qr-frame">
                      <QrCode value={hostUrl} size={172} label="Remote Host Dashboard QR Code" />
                    </div>
                    <div className="row">
                      <span className="readout-sub">{hostUrl}</span>
                      <button type="button" className="btn btn--sm" onClick={handleCopyUrl}>
                        {copiedUrl ? 'COPIED' : 'COPY URL'}
                      </button>
                    </div>
                  </div>

                  <div className="drawer-section">
                    <h3>Sync & App Status</h3>
                    <span className="readout-sub">
                      Mode: {storeState.mode === 'local-dev' ? 'Local Dev' : 'Live Cloud Sync'} ·
                      Health: {storeState.syncHealth.toUpperCase()}
                    </span>
                    <span className="readout-sub">
                      Pending offline deals: {storeState.pendingDeals.length}
                    </span>
                    {onCheckAppUpdate && (
                      <button type="button" className="btn btn--sm" onClick={onCheckAppUpdate}>
                        {updateAvailable ? 'APPLY APP UPDATE NOW' : 'CHECK FOR APP UPDATE'}
                      </button>
                    )}
                  </div>
                </>
              )}

              {tab === 'local' && (
                <>
                  <div className="drawer-section">
                    <h3>Paper-Jam Recovery</h3>
                    <p className="readout-sub">
                      {lastPrintedSlip
                        ? `Last printed slip ready: Directive #${String(lastPrintedSlip.directiveNum).padStart(3, '0')}`
                        : 'No slip printed in this session yet.'}
                    </p>
                    <button
                      type="button"
                      className="btn btn--primary"
                      disabled={!lastPrintedSlip}
                      onClick={() => runAction('Last slip reprinted', onReprintLast)}
                    >
                      REPRINT LAST SLIP
                    </button>
                  </div>

                  <div className="drawer-section">
                    <h3>Offline Cooldown Override</h3>
                    <div className="seg-group">
                      {[0, 3, 5, 10].map((sec) => (
                        <button
                          key={sec}
                          type="button"
                          className={`seg-btn ${offlineCooldown === sec ? 'seg-btn--active' : ''}`}
                          onClick={() => onOfflineCooldownChange(sec)}
                        >
                          {sec}s
                        </button>
                      ))}
                    </div>
                  </div>
                </>
              )}
            </div>
          </>
        )}
      </div>
    </div>
  );
}
