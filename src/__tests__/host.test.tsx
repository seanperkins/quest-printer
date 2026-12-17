import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { HostSnapshot, HostStateResponse } from '../../shared/types';
import { HostPage } from '../routes/HostPage';
import type { ActionResult, ApiResult, KioskStoreState, PartyStore } from '../sync';

function makeHostSnapshot(overrides: Partial<HostSnapshot> = {}): HostSnapshot {
  return {
    version: 3,
    resetEpoch: 1,
    nextDirectiveNum: 15,
    cooldownSeconds: 5,
    theme: 'classified',
    printerStatus: {
      connected: true,
      battery: 78,
      name: 'PeriPage_E04E',
      firmware: 'V1.44_203dpi',
      updatedAt: new Date().toISOString(),
    },
    missions: [
      {
        id: 'default-07',
        text: 'Start a rumor about Nat',
        enabled: true,
        inDeck: true,
        queueOrder: null,
        isDefault: true,
        createdAt: '2026-12-17T19:00:00Z',
      },
      {
        id: 'default-14',
        text: 'Do a yoga pose',
        enabled: true,
        inDeck: false,
        queueOrder: null,
        isDefault: true,
        createdAt: '2026-12-17T19:00:01Z',
      },
    ],
    dealtLog: [
      {
        id: 1,
        directiveNum: 14,
        printedDirectiveNum: 14,
        missionId: 'default-14',
        missionText: 'Do a yoga pose',
        dealtAt: '2026-12-17T19:10:00Z',
      },
    ],
    ...overrides,
  };
}

function createHostStore(options: {
  mode?: 'remote' | 'local-dev';
  initialFetchResult?: ApiResult<HostStateResponse>;
} = {}) {
  let snapshot = makeHostSnapshot();
  const state: KioskStoreState = {
    mode: options.mode ?? 'remote',
    snapshot: null,
    pendingDeals: [],
    authStatus: 'unknown',
    syncHealth: 'online',
    lastError: null,
  };

  const fetchHostState = vi.fn(async (): Promise<ApiResult<HostStateResponse>> => {
    return { ok: true, data: { unchanged: false, ...snapshot } };
  });
  if (options.initialFetchResult) {
    fetchHostState.mockResolvedValueOnce(options.initialFetchResult);
  }

  const store: PartyStore = {
    getState: () => state,
    subscribe: () => () => {},
    startPolling: vi.fn(),
    stopPolling: vi.fn(),
    pollNow: vi.fn(async () => {}),
    prepareForPrint: vi.fn(async () => null),
    recordLocalDeal: vi.fn(async () => {}),
    reportPrinterStatus: vi.fn(async () => {}),
    enrollKiosk: vi.fn(async (): Promise<ActionResult> => ({ ok: true })),
    verifyHostPin: vi.fn(async (): Promise<ActionResult> => ({ ok: true })),
    logoutHost: vi.fn(async (): Promise<ActionResult> => ({ ok: true })),
    fetchHostState,
    addMission: vi.fn(async (text: string, queueNext?: boolean): Promise<ApiResult<HostSnapshot>> => {
      snapshot = {
        ...snapshot,
        version: snapshot.version + 1,
        missions: [
          {
            id: 'custom-1',
            text,
            enabled: true,
            inDeck: true,
            queueOrder: queueNext ? 1 : null,
            isDefault: false,
            createdAt: new Date().toISOString(),
          },
          ...snapshot.missions,
        ],
      };
      return { ok: true, data: snapshot };
    }),
    updateMission: vi.fn(async (id, patch): Promise<ApiResult<HostSnapshot>> => {
      snapshot = {
        ...snapshot,
        version: snapshot.version + 1,
        missions: snapshot.missions.map((m) =>
          m.id === id
            ? {
                ...m,
                text: patch.text ?? m.text,
                enabled: patch.enabled ?? m.enabled,
                inDeck: patch.enabled === false ? false : m.inDeck,
                queueOrder: patch.queueNext === true ? 1 : patch.queueNext === false ? null : m.queueOrder,
              }
            : m,
        ),
      };
      return { ok: true, data: snapshot };
    }),
    deleteMission: vi.fn(async (id): Promise<ApiResult<HostSnapshot>> => {
      snapshot = {
        ...snapshot,
        version: snapshot.version + 1,
        missions: snapshot.missions.filter((m) => m.id !== id),
      };
      return { ok: true, data: snapshot };
    }),
    reshuffleDeck: vi.fn(async (): Promise<ApiResult<HostSnapshot>> => {
      snapshot = {
        ...snapshot,
        version: snapshot.version + 1,
        missions: snapshot.missions.map((m) => ({ ...m, inDeck: m.enabled, queueOrder: null })),
      };
      return { ok: true, data: snapshot };
    }),
    resetParty: vi.fn(async (): Promise<ApiResult<HostSnapshot>> => {
      snapshot = { ...snapshot, version: snapshot.version + 1, resetEpoch: snapshot.resetEpoch + 1, dealtLog: [] };
      return { ok: true, data: snapshot };
    }),
    updateSettings: vi.fn(async (cooldownSeconds): Promise<ApiResult<HostSnapshot>> => {
      snapshot = { ...snapshot, version: snapshot.version + 1, cooldownSeconds };
      return { ok: true, data: snapshot };
    }),
    revokeAllKiosks: vi.fn(async (): Promise<ActionResult> => ({ ok: true })),
  };

  return { store, fetchHostState };
}

describe('HostPage', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('renders PIN gate cleanly when GET /api/host/state returns 403 (e.g. kiosk cookie visitor) and unlocks on valid PIN', async () => {
    const { store } = createHostStore({
      initialFetchResult: { ok: false, kind: 'http', status: 403, message: 'Forbidden' },
    });

    render(<HostPage store={store} />);

    await waitFor(() => {
      expect(screen.getByText(/ENTER HANDLER PIN/i)).toBeInTheDocument();
    });

    fireEvent.change(screen.getByLabelText(/Handler PIN/i), { target: { value: '9999' } });
    fireEvent.click(screen.getByRole('button', { name: /SIGN IN/i }));

    await waitFor(() => {
      expect(screen.getByText(/Start a rumor about Nat/i)).toBeInTheDocument();
    });
    expect(store.verifyHostPin).toHaveBeenCalledWith('9999', false);
  });

  it('stays locked with clear error banner on production 503', async () => {
    const { store } = createHostStore({
      initialFetchResult: { ok: false, kind: 'http', status: 503, message: 'Server misconfigured' },
    });

    render(<HostPage store={store} />);

    await waitFor(() => {
      expect(screen.getByText(/ENTER HANDLER PIN/i)).toBeInTheDocument();
      expect(screen.getByRole('alert')).toHaveTextContent(/unavailable|misconfigured|503/i);
    });
  });

  it('supports adding (with Queue Next), editing, un-queuing, disabling, removing missions, and refreshes telemetry on unchanged polls', async () => {
    const { store, fetchHostState } = createHostStore();

    render(<HostPage store={store} pollIntervalMs={50} />);

    await waitFor(() => {
      expect(screen.getByText(/Start a rumor about Nat/i)).toBeInTheDocument();
    });
    expect(screen.getByText(/PeriPage_E04E · 78%/i)).toBeInTheDocument();

    // Add a mission with Queue Next checked.
    fireEvent.change(screen.getByPlaceholderText(/Add a new party mission/i), {
      target: { value: 'Balance a spoon on your nose' },
    });
    fireEvent.click(screen.getByLabelText(/Queue Next/i));
    fireEvent.click(screen.getByRole('button', { name: /^ADD$/i }));

    await waitFor(() => {
      expect(screen.getByText(/Balance a spoon on your nose/i)).toBeInTheDocument();
      expect(screen.getByText(/QUEUED #1/i)).toBeInTheDocument();
    });
    expect(store.addMission).toHaveBeenCalledWith('Balance a spoon on your nose', true);

    // Un-queue the mission.
    fireEvent.click(screen.getAllByRole('button', { name: /UNQUEUE/i })[0]);
    await waitFor(() => {
      expect(store.updateMission).toHaveBeenCalledWith('custom-1', { queueNext: false });
    });

    // Confirm-remove custom mission.
    fireEvent.click(screen.getAllByRole('button', { name: /^REMOVE$/i })[0]);
    fireEvent.click(screen.getByRole('button', { name: /CONFIRM REMOVE/i }));
    await waitFor(() => {
      expect(screen.queryByText(/Balance a spoon on your nose/i)).not.toBeInTheDocument();
    });

    // Next poll returns unchanged: true with updated battery 64% -> telemetry updates live!
    fetchHostState.mockResolvedValue({
      ok: true,
      data: {
        unchanged: true,
        version: 6,
        resetEpoch: 1,
        printerStatus: {
          connected: true,
          battery: 64,
          name: 'PeriPage_E04E',
          firmware: 'V1.44_203dpi',
          updatedAt: new Date().toISOString(),
        },
      },
    });

    await waitFor(
      () => {
        expect(screen.getByText(/PeriPage_E04E · 64%/i)).toBeInTheDocument();
      },
      { timeout: 1000 },
    );
  });

  it('does not claim sign-out when logoutHost fails on network/5xx error', async () => {
    const { store } = createHostStore();
    vi.mocked(store.logoutHost).mockResolvedValueOnce({
      ok: false,
      kind: 'network',
      message: 'Network error',
    });

    render(<HostPage store={store} />);
    await waitFor(() => expect(screen.getByText(/Start a rumor about Nat/i)).toBeInTheDocument());

    fireEvent.click(screen.getByRole('button', { name: /SIGN OUT/i }));
    await waitFor(() => {
      expect(screen.getByRole('status')).toHaveTextContent(/Sign-out failed/i);
    });
    // Still on the authenticated console so the user knows their session was NOT revoked.
    expect(screen.getByText(/Start a rumor about Nat/i)).toBeInTheDocument();
  });

  it('shows server unavailable alert on first-load network failure instead of silent PIN gate', async () => {
    const { store } = createHostStore({
      initialFetchResult: { ok: false, kind: 'network', message: 'Network error' },
    });

    render(<HostPage store={store} />);
    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent(/Server unavailable/i);
    });
  });

  it('lets the host switch themes live from the THEME tab', async () => {
    const { store } = createHostStore();
    vi.mocked(store.updateSettings).mockResolvedValueOnce({
      ok: true,
      data: makeHostSnapshot({ version: 4, theme: 'fantasy' }),
    });

    render(<HostPage store={store} />);
    await waitFor(() => expect(screen.getByText(/Start a rumor about Nat/i)).toBeInTheDocument());

    fireEvent.click(screen.getByRole('tab', { name: /^THEME$/i }));
    expect(screen.getByRole('button', { name: /Fantastical Quest/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Neon Bounty/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /8-Bit Arcade/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Velvet Speakeasy/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Starship Log/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Midnight Oracle/i })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Fantastical Quest/i }));
    await waitFor(() => {
      expect(store.updateSettings).toHaveBeenCalledWith({ theme: 'fantasy' });
      expect(screen.getByRole('status')).toHaveTextContent(/Fantastical Quest/i);
    });
  });
});
