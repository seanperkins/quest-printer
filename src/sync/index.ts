import type {
  HostSnapshot,
  HostStateResponse,
  KioskSnapshot,
  MissionPatch,
  PendingDeal,
  PrinterTelemetry,
  SettingsPatch,
} from '../../shared/types';
import {
  RemotePartyStore,
  type ActionResult,
  type ApiResult,
  type KioskStoreState,
  type RemoteStoreOptions,
  type SyncMode,
} from './remote-store';

export type {
  ActionResult,
  ApiFailure,
  ApiResult,
  AuthStatus,
  KioskStoreState,
  SyncHealth,
  SyncMode,
} from './remote-store';

export interface PartyStore {
  getState(): KioskStoreState;
  subscribe(listener: () => void): () => void;
  startPolling(): void;
  stopPolling(): void;
  pollNow(): Promise<void>;
  prepareForPrint(): Promise<KioskSnapshot | null>;
  recordLocalDeal(deal: PendingDeal): Promise<void>;
  reportPrinterStatus(telemetry: Omit<PrinterTelemetry, 'updatedAt'>): Promise<void>;
  enrollKiosk(pin: string): Promise<ActionResult>;
  verifyHostPin(pin: string, remember?: boolean): Promise<ActionResult>;
  logoutHost(): Promise<ActionResult>;
  fetchHostState(since?: number): Promise<ApiResult<HostStateResponse>>;
  addMission(text: string, queueNext?: boolean): Promise<ApiResult<HostSnapshot>>;
  updateMission(id: string, patch: MissionPatch): Promise<ApiResult<HostSnapshot>>;
  deleteMission(id: string): Promise<ApiResult<HostSnapshot>>;
  reshuffleDeck(): Promise<ApiResult<HostSnapshot>>;
  resetParty(): Promise<ApiResult<HostSnapshot>>;
  updateSettings(patch: SettingsPatch): Promise<ApiResult<HostSnapshot>>;
  revokeAllKiosks(): Promise<ActionResult>;
}

export interface StoreModeOptions {
  isDev?: boolean;
  forceLocalOnly?: boolean;
  fetchFn?: typeof fetch;
}

export async function detectStoreMode({
  isDev = import.meta.env.DEV,
  forceLocalOnly = import.meta.env.VITE_LOCAL_ONLY === '1',
  fetchFn = (input, init) => fetch(input, init),
}: StoreModeOptions = {}): Promise<SyncMode> {
  if (!isDev) return 'remote';
  if (forceLocalOnly) return 'local-dev';
  try {
    const response = await fetchFn('/api/state', { signal: AbortSignal.timeout(5000) });
    const isHtml = response.headers.get('content-type')?.includes('text/html');
    return response.status === 404 || isHtml ? 'local-dev' : 'remote';
  } catch {
    return 'remote';
  }
}

export async function createPartyStore(
  options: StoreModeOptions & RemoteStoreOptions = {},
): Promise<PartyStore> {
  const mode = await detectStoreMode(options);
  // The literal DEV check lets the production build drop the local store entirely.
  if (import.meta.env.DEV && mode === 'local-dev') {
    const { LocalPartyStore } = await import('./local-store');
    return new LocalPartyStore({ storage: options.storage });
  }
  return new RemotePartyStore(options);
}
