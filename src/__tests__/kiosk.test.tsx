import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { KioskSnapshot, PendingDeal } from '../../shared/types';
import { MockPeriPageTransport, PeriPageClient } from '../printer';
import { KioskPage } from '../routes/KioskPage';
import type { ActionResult, KioskStoreState, PartyStore } from '../sync';
import { clearDrawerVerifier, hasDrawerVerifier, saveDrawerVerifier } from '../sync/drawer-verifier';

function makeSnapshot(overrides: Partial<KioskSnapshot> = {}): KioskSnapshot {
  return {
    version: 1,
    resetEpoch: 1,
    nextDirectiveNum: 1,
    cooldownSeconds: 5,
    theme: 'classified',
    missions: [
      { id: 'm-1', text: 'Secret pineapple handshake with Nat', inDeck: true, queueOrder: null },
      { id: 'm-2', text: 'Start a conga line in the kitchen', inDeck: true, queueOrder: null },
    ],
    ...overrides,
  };
}

function createFakeStore(initial: Partial<KioskStoreState> = {}) {
  let state: KioskStoreState = {
    mode: 'remote',
    snapshot: makeSnapshot(),
    pendingDeals: [],
    authStatus: 'authorized',
    syncHealth: 'online',
    lastError: null,
    ...initial,
  };
  const listeners = new Set<() => void>();
  const emit = () => {
    for (const fn of listeners) fn();
  };

  const recordedDeals: PendingDeal[] = [];
  const reportedStatuses: unknown[] = [];

  const store: PartyStore = {
    getState: () => state,
    subscribe: (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    startPolling: vi.fn(),
    stopPolling: vi.fn(),
    pollNow: vi.fn(async () => {}),
    prepareForPrint: vi.fn(async () => state.snapshot),
    recordLocalDeal: vi.fn(async (deal: PendingDeal) => {
      recordedDeals.push(deal);
      state = {
        ...state,
        pendingDeals: [...state.pendingDeals, deal],
      };
      emit();
    }),
    reportPrinterStatus: vi.fn(async (telemetry) => {
      reportedStatuses.push(telemetry);
    }),
    enrollKiosk: vi.fn(async (): Promise<ActionResult> => ({ ok: true })),
    verifyHostPin: vi.fn(async (): Promise<ActionResult> => ({ ok: true })),
    logoutHost: vi.fn(async (): Promise<ActionResult> => ({ ok: true })),
    fetchHostState: vi.fn(),
    addMission: vi.fn(),
    updateMission: vi.fn(),
    deleteMission: vi.fn(),
    reshuffleDeck: vi.fn(),
    resetParty: vi.fn(),
    updateSettings: vi.fn(),
    revokeAllKiosks: vi.fn(),
  };

  return {
    store,
    recordedDeals,
    reportedStatuses,
    setState(patch: Partial<KioskStoreState>) {
      state = { ...state, ...patch };
      emit();
    },
  };
}

describe('KioskPage', () => {
  beforeEach(() => {
    localStorage.clear();
    clearDrawerVerifier();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('prints via transport, keeps mission eyes-only on screen, enforces cooldown, and blocks concurrent taps', async () => {
    const transport = new MockPeriPageTransport();
    const client = new PeriPageClient(transport);
    await client.connect();
    const { store, recordedDeals } = createFakeStore();

    render(<KioskPage store={store} printerClient={client} />);

    const printBtn = screen.getByRole('button', { name: /PRINT MISSION/i });
    fireEvent.click(printBtn);

    await waitFor(() => {
      expect(screen.getByText(/DIRECTIVE #001 PRINTED/i)).toBeInTheDocument();
    });
    expect(screen.getByText(/TEAR & CONCEAL — EYES ONLY/i)).toBeInTheDocument();

    // Eyes-only invariant: mission text must NEVER appear anywhere on the kiosk DOM.
    expect(screen.queryByText(/Secret pineapple handshake/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/Start a conga line/i)).not.toBeInTheDocument();

    expect(recordedDeals).toHaveLength(1);
    expect(recordedDeals[0].printedDirectiveNum).toBe(1);

    // During cooldown the button is disabled so guests cannot spam-print.
    const lockedBtn = screen.getByRole('button', { name: /DIRECTIVE #001|COOLDOWN|TEAR/i });
    expect(lockedBtn).toBeDisabled();
    fireEvent.click(lockedBtn);
    expect(recordedDeals).toHaveLength(1);
  });

  it('preserves mission undealt when the printer throws mid-job', async () => {
    const transport = new MockPeriPageTransport();
    const client = new PeriPageClient(transport);
    await client.connect();
    transport.failNext('write', new Error('Bluetooth link dropped'));
    const { store, recordedDeals } = createFakeStore();

    render(<KioskPage store={store} printerClient={client} />);

    fireEvent.click(screen.getByRole('button', { name: /PRINT MISSION/i }));

    await waitFor(() => {
      expect(screen.getByText(/PRINTER CONNECTION LOST/i)).toBeInTheDocument();
    });
    expect(recordedDeals).toHaveLength(0);
    expect(store.recordLocalDeal).not.toHaveBeenCalled();
  });

  it('does not emit { connected: false } telemetry from an unpaired kiosk tab', async () => {
    const transport = new MockPeriPageTransport();
    const client = new PeriPageClient(transport);
    const { store, reportedStatuses } = createFakeStore();

    render(<KioskPage store={store} printerClient={client} />);
    await act(async () => {
      await Promise.resolve();
    });

    expect(reportedStatuses).toHaveLength(0);
    expect(store.reportPrinterStatus).not.toHaveBeenCalled();
  });

  it('keeps Simulator mode local preview-only without calling prepareForPrint or consuming live deck', async () => {
    const transport = new MockPeriPageTransport();
    const client = new PeriPageClient(transport);
    const { store, recordedDeals } = createFakeStore({
      pendingDeals: [
        {
          idempotencyKey: '11111111-1111-4111-8111-111111111111',
          missionId: 'm-1',
          resetEpoch: 1,
          printedDirectiveNum: 1,
          missionText: 'Secret pineapple handshake with Nat',
          dealtAt: '2026-12-17T19:00:00Z',
        },
      ],
    });

    render(<KioskPage store={store} printerClient={client} initialSettings={{ simulatorMode: true }} />);

    fireEvent.click(screen.getByRole('button', { name: /PRINT MISSION/i }));

    await waitFor(() => {
      expect(screen.getByText(/SIMULATED DIRECTIVE/i)).toBeInTheDocument();
    });
    expect(store.prepareForPrint).not.toHaveBeenCalled();
    expect(recordedDeals).toHaveLength(0);
    expect(store.recordLocalDeal).not.toHaveBeenCalled();
    expect(screen.queryByText(/Secret pineapple handshake/i)).not.toBeInTheDocument();
  });

  it('prints Plain Text fallback even when canvas 2D context is unavailable, and recovers cleanly on graphic canvas failure', async () => {
    const origGetContext = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = (() => null) as typeof HTMLCanvasElement.prototype.getContext;
    try {
      const transport = new MockPeriPageTransport();
      const client = new PeriPageClient(transport);
      await client.connect();

      const textStore = createFakeStore();
      const { unmount } = render(
        <KioskPage store={textStore.store} printerClient={client} initialSettings={{ printMode: 'text' }} />,
      );
      fireEvent.click(screen.getByRole('button', { name: /PRINT MISSION/i }));
      await waitFor(() => expect(screen.getByText(/DIRECTIVE #001 PRINTED/i)).toBeInTheDocument());
      unmount();

      const graphicStore = createFakeStore();
      render(
        <KioskPage store={graphicStore.store} printerClient={client} initialSettings={{ printMode: 'graphic' }} />,
      );
      fireEvent.click(screen.getByRole('button', { name: /PRINT MISSION/i }));
      await waitFor(() => expect(screen.getByText(/PRINTER CONNECTION LOST/i)).toBeInTheDocument());
      expect(graphicStore.recordedDeals).toHaveLength(0);
    } finally {
      HTMLCanvasElement.prototype.getContext = origGetContext;
    }
  });

  it('stays LOCKED on reopen if drawer closed while online or offline PIN unlock was still in flight', async () => {
    const transport = new MockPeriPageTransport();
    const client = new PeriPageClient(transport);
    const { store } = createFakeStore();
    await saveDrawerVerifier('1234');

    let resolveOnline!: (value: ActionResult) => void;
    vi.mocked(store.enrollKiosk).mockImplementationOnce(
      () => new Promise<ActionResult>((resolve) => { resolveOnline = resolve; }),
    );

    render(<KioskPage store={store} printerClient={client} />);
    const emblem = screen.getByRole('button', { name: /FIELD TERMINAL/i });

    // Online race: submit, close before response arrives, resolve ok, reopen -> MUST be LOCKED.
    for (let i = 0; i < 5; i++) fireEvent.click(emblem);
    fireEvent.change(screen.getByLabelText(/Handler PIN/i), { target: { value: '1234' } });
    fireEvent.click(screen.getByRole('button', { name: /UNLOCK & AUTHORIZE KIOSK/i }));
    fireEvent.click(screen.getByRole('button', { name: /CLOSE/i }));

    await act(async () => {
      resolveOnline({ ok: true });
      await Promise.resolve();
      await Promise.resolve();
    });

    for (let i = 0; i < 5; i++) fireEvent.click(emblem);
    expect(screen.getByText(/HANDLER CONSOLE \/\/ LOCKED/i)).toBeInTheDocument();

    // Offline race: submit, close before network failure arrives, reject/network -> reopen MUST be LOCKED.
    let resolveOffline!: (value: ActionResult) => void;
    vi.mocked(store.enrollKiosk).mockImplementationOnce(
      () => new Promise<ActionResult>((resolve) => { resolveOffline = resolve; }),
    );
    fireEvent.change(screen.getByLabelText(/Handler PIN/i), { target: { value: '1234' } });
    fireEvent.click(screen.getByRole('button', { name: /UNLOCK & AUTHORIZE KIOSK/i }));
    fireEvent.click(screen.getByRole('button', { name: /CLOSE/i }));

    await act(async () => {
      resolveOffline({ ok: false, kind: 'network', message: 'Offline' });
      await new Promise((r) => setTimeout(r, 80));
    });

    for (let i = 0; i < 5; i++) fireEvent.click(emblem);
    expect(screen.getByText(/HANDLER CONSOLE \/\/ LOCKED/i)).toBeInTheDocument();
  });

  it('opens locked Host Drawer on 5 rapid emblem taps, unlocks via /api/kiosk/enroll only, and handles 401/429/503 vs offline recovery', async () => {
    const transport = new MockPeriPageTransport();
    const client = new PeriPageClient(transport);
    await client.connect();
    const { store } = createFakeStore();

    render(<KioskPage store={store} printerClient={client} />);

    // Print once so Reprint Last Slip is available later.
    fireEvent.click(screen.getByRole('button', { name: /PRINT MISSION/i }));
    await waitFor(() => expect(screen.getByText(/DIRECTIVE #001 PRINTED/i)).toBeInTheDocument());

    // 5 rapid taps on the corner agency emblem open the locked drawer.
    const emblem = screen.getByRole('button', { name: /FIELD TERMINAL/i });
    for (let i = 0; i < 5; i++) fireEvent.click(emblem);

    expect(screen.getByText(/HANDLER CONSOLE \/\/ LOCKED/i)).toBeInTheDocument();

    // HTTP 401 keeps drawer locked and never creates qp_drawer_verifier.
    vi.mocked(store.enrollKiosk).mockResolvedValueOnce({
      ok: false,
      kind: 'http',
      status: 401,
      message: 'Invalid PIN',
    });
    fireEvent.change(screen.getByLabelText(/Handler PIN/i), { target: { value: '0000' } });
    fireEvent.click(screen.getByRole('button', { name: /UNLOCK & AUTHORIZE KIOSK/i }));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(/Invalid PIN/i));
    expect(hasDrawerVerifier()).toBe(false);
    expect(store.verifyHostPin).not.toHaveBeenCalled();

    // HTTP 429 and 503 also keep drawer locked even if a local verifier exists.
    await saveDrawerVerifier('1234');
    vi.mocked(store.enrollKiosk).mockResolvedValueOnce({
      ok: false,
      kind: 'http',
      status: 429,
      retryAfterSeconds: 45,
      message: 'Rate limited',
    });
    fireEvent.change(screen.getByLabelText(/Handler PIN/i), { target: { value: '1234' } });
    fireEvent.click(screen.getByRole('button', { name: /UNLOCK & AUTHORIZE KIOSK/i }));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(/45s/i));
    expect(screen.getByText(/HANDLER CONSOLE \/\/ LOCKED/i)).toBeInTheDocument();

    vi.mocked(store.enrollKiosk).mockResolvedValueOnce({
      ok: false,
      kind: 'http',
      status: 503,
      message: 'Misconfigured',
    });
    fireEvent.click(screen.getByRole('button', { name: /UNLOCK & AUTHORIZE KIOSK/i }));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(/503/i));
    expect(screen.getByText(/HANDLER CONSOLE \/\/ LOCKED/i)).toBeInTheDocument();

    // Network transport loss unlocks LOCAL controls only (Reprint Last Slip) via saved PBKDF2 verifier.
    vi.mocked(store.enrollKiosk).mockResolvedValueOnce({
      ok: false,
      kind: 'network',
      message: 'Network error',
    });
    fireEvent.click(screen.getByRole('button', { name: /UNLOCK & AUTHORIZE KIOSK/i }));
    await waitFor(() => {
      expect(screen.getByText(/OFFLINE RECOVERY MODE/i)).toBeInTheDocument();
    });
    expect(screen.queryByRole('tab', { name: /REMOTE HOST/i })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /REPRINT LAST SLIP/i })).toBeEnabled();

    // Closing drawer relocks it immediately and clears sensitive DOM.
    fireEvent.click(screen.getByRole('button', { name: /CLOSE/i }));
    for (let i = 0; i < 5; i++) fireEvent.click(emblem);
    expect(screen.getByText(/HANDLER CONSOLE \/\/ LOCKED/i)).toBeInTheDocument();
    expect(screen.queryByTestId('slip-preview')).not.toBeInTheDocument();
  });

  it('auto-relocks Host Drawer after idle timeout and clears sensitive views', async () => {
    const transport = new MockPeriPageTransport();
    const client = new PeriPageClient(transport);
    const { store } = createFakeStore();

    render(<KioskPage store={store} printerClient={client} drawerIdleLockMs={120} />);

    const emblem = screen.getByRole('button', { name: /FIELD TERMINAL/i });
    for (let i = 0; i < 5; i++) fireEvent.click(emblem);

    fireEvent.change(screen.getByLabelText(/Handler PIN/i), { target: { value: '1234' } });
    fireEvent.click(screen.getByRole('button', { name: /UNLOCK & AUTHORIZE KIOSK/i }));

    await waitFor(() => {
      expect(screen.getByText(/HANDLER CONSOLE \/\/ UNLOCKED/i)).toBeInTheDocument();
    });

    await waitFor(
      () => {
        expect(screen.getByText(/HANDLER CONSOLE \/\/ LOCKED/i)).toBeInTheDocument();
      },
      { timeout: 1000 },
    );
  });

  it('shows full-screen setup block on 401 with no cache, but keeps printing with banner on 401 with cache', () => {
    const transport = new MockPeriPageTransport();
    const client = new PeriPageClient(transport);
    const { store } = createFakeStore({
      snapshot: null,
      authStatus: 'unauthorized',
    });

    const { unmount } = render(<KioskPage store={store} printerClient={client} />);
    expect(screen.getByText(/TERMINAL UNAUTHORIZED/i)).toBeInTheDocument();
    unmount();

    const cached = createFakeStore({
      snapshot: makeSnapshot(),
      authStatus: 'reauth_required',
    });
    render(<KioskPage store={cached.store} printerClient={client} />);
    expect(screen.getByText(/SYNC PAUSED — RE-AUTHORIZE IN DRAWER/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /PRINT MISSION/i })).toBeInTheDocument();
  });

  it('applies the active theme to the kiosk shell and copy while staying eyes-only', () => {
    const transport = new MockPeriPageTransport();
    const client = new PeriPageClient(transport);
    const { store } = createFakeStore({
      snapshot: makeSnapshot({ theme: 'fantasy' }),
    });

    const { container } = render(<KioskPage store={store} printerClient={client} />);
    expect(container.querySelector('.kiosk-shell')).toHaveAttribute('data-theme', 'fantasy');
    expect(screen.getByText('TAVERN QUEST BOARD')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /ACCEPT QUEST/i })).toBeInTheDocument();
    expect(screen.queryByText(/pineapple handshake/i)).not.toBeInTheDocument();
  });
});
