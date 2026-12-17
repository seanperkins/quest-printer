import { useCallback, useEffect, useRef, useState } from 'react';
import { getTheme } from '../../shared/themes';
import type { PrinterSettings } from '../../shared/types';
import { HostDrawer, type LastPrintedSlip, type SimulatorPreview } from '../components/HostDrawer';
import { ThemeBackdrop } from '../components/ThemeBackdrop';
import {
  computeLocalNextDirectiveNum,
  countRemainingInDeck,
  selectNextMission,
} from '../missions/deck';
import type { PeriPageClient, PrinterState } from '../printer';
import { renderDossierSlip } from '../slip';
import type { KioskStoreState, PartyStore } from '../sync';

const SETTINGS_KEY = 'qp_printer_settings';
const TELEMETRY_INTERVAL_MS = 30_000;
const LONG_PRESS_MS = 2000;
const TAP_WINDOW_MS = 2500;
const TAP_COUNT_REQUIRED = 5;

const DEFAULT_SETTINGS: PrinterSettings = {
  darkness: 'normal',
  feedDots: 96,
  printMode: 'graphic',
  simulatorMode: false,
  scanAllDevices: false,
};

function loadSettings(overrides?: Partial<PrinterSettings>): PrinterSettings {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<PrinterSettings>;
      return { ...DEFAULT_SETTINGS, ...parsed, ...overrides };
    }
  } catch {
  }
  return { ...DEFAULT_SETTINGS, ...overrides };
}

type DispatchPhase =
  | { kind: 'idle' }
  | { kind: 'connecting' }
  | { kind: 'printing'; directiveNum: number }
  | { kind: 'complete'; directiveNum: number; simulated: boolean; remainingSec: number; totalSec: number }
  | { kind: 'error'; message: string };

export interface KioskPageProps {
  store: PartyStore;
  printerClient: PeriPageClient;
  initialSettings?: Partial<PrinterSettings>;
  drawerIdleLockMs?: number;
  updateAvailable?: boolean;
  onCheckAppUpdate?: () => void;
}

export function KioskPage({
  store,
  printerClient,
  initialSettings,
  drawerIdleLockMs,
  updateAvailable,
  onCheckAppUpdate,
}: KioskPageProps) {
  const [storeState, setStoreState] = useState<KioskStoreState>(() => store.getState());
  const [printerState, setPrinterState] = useState<PrinterState>(() => printerClient.getState());
  const [settings, setSettings] = useState<PrinterSettings>(() => loadSettings(initialSettings));
  const [phase, setPhase] = useState<DispatchPhase>({ kind: 'idle' });
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [lastPrintedSlip, setLastPrintedSlip] = useState<LastPrintedSlip | null>(null);
  const [simulatorPreview, setSimulatorPreview] = useState<SimulatorPreview | null>(null);
  const [offlineCooldown, setOfflineCooldown] = useState<number>(5);

  const hasEverPairedRef = useRef<boolean>(printerClient.getState().connected);
  const inFlightPressRef = useRef<boolean>(false);
  const tapTimesRef = useRef<number[]>([]);
  const longPressTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const wakeLockRef = useRef<{ release: () => Promise<void> } | null>(null);

  useEffect(() => {
    const unsubStore = store.subscribe(() => setStoreState(store.getState()));
    store.startPolling();
    return () => {
      unsubStore();
      store.stopPolling();
    };
  }, [store]);

  useEffect(() => {
    const unsubPrinter = printerClient.subscribe((next) => {
      if (next.connected) hasEverPairedRef.current = true;
      setPrinterState(next);
    });
    return () => {
      unsubPrinter();
      printerClient.stopKeepalive();
    };
  }, [printerClient]);

  // Only report printer telemetry from a tablet that has actually paired/connected a printer.
  useEffect(() => {
    if (!hasEverPairedRef.current) return;
    const sendStatus = () => {
      const current = printerClient.getState();
      void store.reportPrinterStatus({
        connected: current.connected,
        battery: current.battery,
        name: current.name,
        firmware: current.firmware,
      });
    };
    sendStatus();
    const timer = setInterval(sendStatus, TELEMETRY_INTERVAL_MS);
    return () => clearInterval(timer);
  }, [printerState.connected, printerState.battery, printerState.name, printerState.firmware, printerClient, store]);

  useEffect(() => {
    if (phase.kind !== 'complete') return;
    if (phase.remainingSec <= 0) {
      setPhase({ kind: 'idle' });
      return;
    }
    const timer = setTimeout(() => {
      setPhase((prev) => {
        if (prev.kind !== 'complete') return prev;
        const next = prev.remainingSec - 1;
        return next <= 0 ? { kind: 'idle' } : { ...prev, remainingSec: next };
      });
    }, 1000);
    return () => clearTimeout(timer);
  }, [phase]);

  const requestWakeLock = useCallback(async () => {
    const wl = (navigator as Navigator & {
      wakeLock?: { request: (type: 'screen') => Promise<{ release: () => Promise<void> }> };
    }).wakeLock;
    if (!wl) return;
    try {
      wakeLockRef.current = await wl.request('screen');
    } catch {
      // Wake Lock is best-effort (unsupported or battery saver).
    }
  }, []);

  useEffect(() => {
    const onVisibility = () => {
      if (document.visibilityState === 'visible' && wakeLockRef.current) {
        void requestWakeLock();
      }
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      void wakeLockRef.current?.release().catch(() => {});
    };
  }, [requestWakeLock]);

  function updateSettings(patch: Partial<PrinterSettings>) {
    setSettings((prev) => {
      const next = { ...prev, ...patch };
      try {
        localStorage.setItem(SETTINGS_KEY, JSON.stringify(next));
      } catch {
      }
      return next;
    });
  }

  async function handleConnectPrinter() {
    await printerClient.connect({ scanAllDevices: settings.scanAllDevices });
    hasEverPairedRef.current = true;
    await printerClient.queryInfo();
    printerClient.startKeepalive();
  }

  async function handleDisconnectPrinter() {
    printerClient.stopKeepalive();
    await printerClient.disconnect();
  }

  async function handleTestPrint() {
    const theme = getTheme(store.getState().snapshot?.theme).id;
    const text = 'CALIBRATION SLIP — PERIPAGE THERMAL LINK NOMINAL. TEAR ALONG DOTTED LINE.';
    if (settings.simulatorMode) {
      const rendered = renderDossierSlip({ directiveNum: 0, missionText: text, isTestPrint: true, theme });
      setSimulatorPreview({ directiveNum: 0, missionText: text, theme, previewDataUrl: rendered.previewDataUrl });
      return;
    }
    if (settings.printMode === 'text') {
      await printerClient.printTextSlip(0, text, {
        darkness: settings.darkness,
        feedDots: settings.feedDots,
        theme,
      });
      return;
    }
    const rendered = renderDossierSlip({ directiveNum: 0, missionText: text, isTestPrint: true, theme });
    await printerClient.printGraphicSlip(rendered.imageData, {
      darkness: settings.darkness,
      feedDots: settings.feedDots,
    });
  }

  async function handleReprintLast() {
    if (!lastPrintedSlip) return;
    const theme = lastPrintedSlip.theme ?? getTheme(store.getState().snapshot?.theme).id;
    if (settings.simulatorMode) {
      const rendered = renderDossierSlip({
        directiveNum: lastPrintedSlip.directiveNum,
        missionText: lastPrintedSlip.missionText,
        theme,
      });
      setSimulatorPreview({
        directiveNum: lastPrintedSlip.directiveNum,
        missionText: lastPrintedSlip.missionText,
        theme,
        previewDataUrl: rendered.previewDataUrl,
      });
      return;
    }
    if (settings.printMode === 'text') {
      await printerClient.printTextSlip(lastPrintedSlip.directiveNum, lastPrintedSlip.missionText, {
        darkness: settings.darkness,
        feedDots: settings.feedDots,
        theme,
      });
      return;
    }
    const rendered = renderDossierSlip({
      directiveNum: lastPrintedSlip.directiveNum,
      missionText: lastPrintedSlip.missionText,
      theme,
    });
    await printerClient.printGraphicSlip(rendered.imageData, {
      darkness: settings.darkness,
      feedDots: settings.feedDots,
    });
  }

  function handleEmblemClick() {
    const now = Date.now();
    const recent = tapTimesRef.current.filter((t) => now - t <= TAP_WINDOW_MS);
    recent.push(now);
    tapTimesRef.current = recent;
    if (recent.length >= TAP_COUNT_REQUIRED) {
      tapTimesRef.current = [];
      setDrawerOpen(true);
    }
  }

  function handleEmblemPointerDown() {
    if (longPressTimerRef.current !== null) clearTimeout(longPressTimerRef.current);
    longPressTimerRef.current = setTimeout(() => {
      longPressTimerRef.current = null;
      setDrawerOpen(true);
    }, LONG_PRESS_MS);
  }

  function clearLongPress() {
    if (longPressTimerRef.current !== null) {
      clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    }
  }

  async function handlePrintPress() {
    if (inFlightPressRef.current) return;
    if (phase.kind === 'connecting' || phase.kind === 'printing' || phase.kind === 'complete') {
      return;
    }
    inFlightPressRef.current = true;
    void requestWakeLock();

    try {
      if (!settings.simulatorMode && !printerClient.getState().connected) {
        setPhase({ kind: 'connecting' });
        try {
          if (hasEverPairedRef.current) {
            await printerClient.reconnect();
            await printerClient.queryInfo();
            printerClient.startKeepalive();
          } else {
            await handleConnectPrinter();
          }
        } catch {
          try {
            await handleConnectPrinter();
          } catch {
            setPhase({
              kind: 'error',
              message: 'PRINTER CONNECTION LOST — TAP TO RECONNECT & RETRY',
            });
            return;
          }
        }
      }

      const snapshot = settings.simulatorMode
        ? store.getState().snapshot
        : (await store.prepareForPrint()) ?? store.getState().snapshot;
      if (!snapshot || snapshot.missions.length === 0) {
        setPhase({
          kind: 'error',
          message: 'NO ACTIVE DIRECTIVES — CONTACT HANDLER',
        });
        return;
      }

      const currentPending = store.getState().pendingDeals;
      const selection = selectNextMission(snapshot.missions, currentPending, snapshot.resetEpoch);
      if (!selection) {
        setPhase({
          kind: 'error',
          message: 'NO ACTIVE DIRECTIVES — CONTACT HANDLER',
        });
        return;
      }

      const directiveNum = computeLocalNextDirectiveNum(snapshot, currentPending);
      const slipTheme = getTheme(snapshot.theme).id;
      setPhase({ kind: 'printing', directiveNum });

      const cooldown =
        storeState.syncHealth === 'offline' ? offlineCooldown : snapshot.cooldownSeconds;

      if (settings.simulatorMode) {
        try {
          const rendered = renderDossierSlip({
            directiveNum,
            missionText: selection.mission.text,
            theme: slipTheme,
          });
          setSimulatorPreview({
            directiveNum,
            missionText: selection.mission.text,
            theme: slipTheme,
            previewDataUrl: rendered.previewDataUrl,
          });
          setPhase({
            kind: 'complete',
            directiveNum,
            simulated: true,
            remainingSec: Math.max(1, cooldown),
            totalSec: Math.max(1, cooldown),
          });
        } catch {
          setPhase({
            kind: 'error',
            message: 'RENDER FAILED — SWITCH TO PLAIN TEXT MODE IN DRAWER',
          });
        }
        return;
      }

      try {
        if (settings.printMode === 'text') {
          await printerClient.printTextSlip(directiveNum, selection.mission.text, {
            darkness: settings.darkness,
            feedDots: settings.feedDots,
            theme: slipTheme,
          });
        } else {
          const rendered = renderDossierSlip({
            directiveNum,
            missionText: selection.mission.text,
            theme: slipTheme,
          });
          await printerClient.printGraphicSlip(rendered.imageData, {
            darkness: settings.darkness,
            feedDots: settings.feedDots,
          });
        }
      } catch (err) {
        const detail = err instanceof Error && err.message ? ` (${err.message})` : '';
        setPhase({
          kind: 'error',
          message: `PRINTER CONNECTION LOST${detail} — TAP TO RECONNECT & RETRY`,
        });
        return;
      }

      // Only mark dealt after BLE transfer and credit drain succeed.
      setLastPrintedSlip({
        directiveNum,
        missionText: selection.mission.text,
        theme: slipTheme,
      });

      try {
        await store.recordLocalDeal({
          idempotencyKey: crypto.randomUUID(),
          missionId: selection.mission.id,
          resetEpoch: snapshot.resetEpoch,
          printedDirectiveNum: directiveNum,
          missionText: selection.mission.text,
          dealtAt: new Date().toISOString(),
        });
      } catch {
        // Slip is physically printed; never wedge the kiosk button in printing state.
      }

      if (cooldown <= 0) {
        setPhase({ kind: 'idle' });
      } else {
        setPhase({
          kind: 'complete',
          directiveNum,
          simulated: false,
          remainingSec: cooldown,
          totalSec: cooldown,
        });
      }
    } finally {
      inFlightPressRef.current = false;
    }
  }

  const snapshot = storeState.snapshot;
  const activeTheme = getTheme(snapshot?.theme);
  const activeCount = snapshot?.missions.length ?? 0;
  const remainingCount = snapshot
    ? countRemainingInDeck(snapshot.missions, storeState.pendingDeals, snapshot.resetEpoch)
    : 0;

  const isUnauthorizedFresh = storeState.authStatus === 'unauthorized' && !snapshot;
  const isEmptyDeck = !isUnauthorizedFresh && snapshot !== null && activeCount === 0;
  const isBusy =
    phase.kind === 'connecting' || phase.kind === 'printing' || phase.kind === 'complete';

  const padNum = (n: number) => String(n).padStart(3, '0');

  return (
    <main className="kiosk-shell" data-theme={activeTheme.id}>
      <ThemeBackdrop theme={activeTheme.id} />
      <header className="kiosk-topbar">
        <button
          type="button"
          className="emblem-btn"
          onClick={handleEmblemClick}
          onPointerDown={handleEmblemPointerDown}
          onPointerUp={clearLongPress}
          onPointerCancel={clearLongPress}
          onPointerLeave={clearLongPress}
        >
          <span className="emblem-dot" aria-hidden="true" />
          <span>{activeTheme.kiosk.emblem}</span>
        </button>

        <div className="status-cluster">
          {storeState.syncHealth === 'offline' && (
            <span className="status-pill status-pill--warn">OFFLINE CACHED</span>
          )}
          {settings.simulatorMode ? (
            <span className="status-pill status-pill--sim">SIMULATOR</span>
          ) : printerState.connected ? (
            <span className="status-pill">
              <span className="status-dot status-dot--ok" aria-hidden="true" />
              <span>
                {printerState.name ?? 'PeriPage'}
                {printerState.battery !== null ? ` · ${printerState.battery}%` : ''}
              </span>
            </span>
          ) : (
            <button
              type="button"
              className="status-pill status-pill--connect"
              onClick={() => void handleConnectPrinter().catch(() => setPhase({ kind: 'error', message: 'PRINTER CONNECTION LOST — TAP TO RECONNECT & RETRY' }))}
            >
              CONNECT PRINTER
            </button>
          )}
        </div>
      </header>

      {storeState.authStatus === 'reauth_required' && (
        <div className="kiosk-banner" role="status">
          SYNC PAUSED — RE-AUTHORIZE IN DRAWER
        </div>
      )}

      <section className="kiosk-center">
        {isUnauthorizedFresh ? (
          <div className="unauth-card">
            <span className="kiosk-stamp">RESTRICTED</span>
            <h1 className="kiosk-title">TERMINAL UNAUTHORIZED</h1>
            <p className="kiosk-subtitle">
              HANDLER SETUP REQUIRED BEFORE GUEST DISPATCH
            </p>
            <button
              type="button"
              className="btn btn--primary"
              onClick={() => setDrawerOpen(true)}
            >
              OPEN HANDLER SETUP
            </button>
          </div>
        ) : (
          <>
            <div className="kiosk-heading">
              <span className="kiosk-stamp">{activeTheme.kiosk.stamp}</span>
              <h1 className="kiosk-title">{activeTheme.kiosk.title}</h1>
              <p className="kiosk-subtitle">
                {activeCount > 0
                  ? `${remainingCount} OF ${activeCount} ${activeTheme.kiosk.activeUnit}`
                  : 'NO ACTIVE DIRECTIVES — CONTACT HANDLER'}
              </p>
            </div>

            <div className="dispatch-stage">
              <div className="dispatch-orbit dispatch-orbit--outer" aria-hidden="true" />
              <div className="dispatch-orbit dispatch-orbit--inner" aria-hidden="true" />
              <button
                type="button"
                disabled={isBusy || isEmptyDeck}
                className={`dispatch-btn ${
                  phase.kind === 'printing' || phase.kind === 'connecting'
                    ? 'dispatch-btn--printing'
                    : phase.kind === 'complete'
                      ? 'dispatch-btn--complete'
                      : phase.kind === 'error'
                        ? 'dispatch-btn--error'
                        : ''
                }`}
                onClick={() => void handlePrintPress()}
              >
                <span className="dispatch-btn__eyebrow">
                  {phase.kind === 'printing'
                    ? activeTheme.kiosk.printingVerb
                    : phase.kind === 'complete'
                      ? 'DISPATCHED'
                      : phase.kind === 'connecting'
                        ? 'LINKING BLE'
                        : activeTheme.kiosk.buttonEyebrow}
                </span>
                <span className="dispatch-btn__label">
                  {phase.kind === 'printing'
                    ? `${activeTheme.kiosk.printedUnit} #${padNum(phase.directiveNum)}`
                    : phase.kind === 'complete'
                      ? 'TEAR & CONCEAL'
                      : phase.kind === 'connecting'
                        ? 'CONNECTING...'
                        : activeTheme.kiosk.buttonLabel}
                </span>
                <span className="dispatch-btn__sub">
                  {phase.kind === 'complete'
                    ? `NEXT AGENT IN ${phase.remainingSec}s`
                    : isEmptyDeck
                      ? 'DECK EMPTY'
                      : settings.simulatorMode
                        ? 'LOCAL PREVIEW ONLY'
                        : activeTheme.kiosk.buttonSub}
                </span>
              </button>
            </div>

            <div className="dispatch-readout" aria-live="polite">
              {phase.kind === 'printing' && (
                <>
                  <span className="readout-main">
                    {activeTheme.kiosk.printingVerb} {activeTheme.kiosk.printedUnit} #{padNum(phase.directiveNum)}...
                  </span>
                  <span className="readout-sub">DO NOT PULL PAPER UNTIL PRINT COMPLETES</span>
                </>
              )}
              {phase.kind === 'complete' && (
                <>
                  <span className="readout-main">
                    {phase.simulated
                      ? `SIMULATED ${activeTheme.kiosk.printedUnit} #${padNum(phase.directiveNum)}`
                      : `${activeTheme.kiosk.printedUnit} #${padNum(phase.directiveNum)} ${activeTheme.kiosk.printedDone}`}
                  </span>
                  <span className="readout-sub">
                    {phase.simulated
                      ? 'PREVIEW AVAILABLE IN HANDLER DRAWER'
                      : activeTheme.kiosk.printedSub}
                  </span>
                  <div className="cooldown-track">
                    <div
                      className="cooldown-fill"
                      style={{
                        width: `${Math.max(0, Math.min(100, (phase.remainingSec / phase.totalSec) * 100))}%`,
                      }}
                    />
                  </div>
                </>
              )}
              {phase.kind === 'error' && (
                <span className="readout-main readout-error" role="alert">
                  {phase.message}
                </span>
              )}
              {phase.kind === 'idle' && (
                <span className="readout-sub">
                  MISSIONS PRINT DIRECTLY TO THERMAL PAPER — NEVER SHOWN ON SCREEN
                </span>
              )}
            </div>
          </>
        )}
      </section>

      <footer className="kiosk-footer">
        <span>{activeTheme.kiosk.footerLeft}</span>
        <span>
          {storeState.pendingDeals.length > 0
            ? `${storeState.pendingDeals.length} QUEUED FOR SYNC`
            : 'CHANNEL SECURE'}
        </span>
      </footer>

      <HostDrawer
        open={drawerOpen}
        onClose={() => setDrawerOpen(false)}
        store={store}
        storeState={storeState}
        printerState={printerState}
        settings={settings}
        onUpdateSettings={updateSettings}
        onConnectPrinter={handleConnectPrinter}
        onDisconnectPrinter={handleDisconnectPrinter}
        onTestPrint={handleTestPrint}
        onReprintLast={handleReprintLast}
        lastPrintedSlip={lastPrintedSlip}
        simulatorPreview={simulatorPreview}
        offlineCooldown={offlineCooldown}
        onOfflineCooldownChange={setOfflineCooldown}
        updateAvailable={updateAvailable}
        onCheckAppUpdate={onCheckAppUpdate}
        idleLockMs={drawerIdleLockMs}
      />
    </main>
  );
}
