import { getTheme } from '../../shared/themes';
import type {
  HostSnapshot,
  HostStateResponse,
  KioskSnapshot,
  MissionPatch,
  PendingDeal,
  PrinterTelemetry,
  SettingsPatch,
} from '../../shared/types';
import type { PartyStore } from './index';

export type SyncMode = 'remote' | 'local-dev';
export type AuthStatus = 'unknown' | 'authorized' | 'reauth_required' | 'unauthorized';
export type SyncHealth = 'online' | 'offline' | 'error';

export interface KioskStoreState {
  mode: SyncMode;
  snapshot: KioskSnapshot | null;
  pendingDeals: PendingDeal[];
  authStatus: AuthStatus;
  syncHealth: SyncHealth;
  lastError: string | null;
}

export interface ApiFailure {
  ok: false;
  kind: 'http' | 'network';
  status?: number;
  retryAfterSeconds?: number;
  message: string;
}
export type ActionResult = { ok: true } | ApiFailure;
export type ApiResult<T> = { ok: true; data: T } | ApiFailure;

export interface RemoteStoreOptions {
  fetchFn?: typeof fetch;
  storage?: Storage;
  pollIntervalMs?: number;
  prePrintBudgetMs?: number;
  pollTimeoutMs?: number;
  flushTimeoutMs?: number;
  telemetryTimeoutMs?: number;
}

type Reply =
  | { sent: true; status: number; body: unknown; retryAfterSeconds?: number }
  | { sent: false; reason: 'network' | 'timeout' | 'cancelled' };

type PollLoop = { timer?: ReturnType<typeof setTimeout> };

const SNAPSHOT_KEY = 'qp_kiosk_snapshot';
const PENDING_KEY = 'qp_pending_deals';
const FIRST_RETRY_MS = 2000;
const MAX_RETRY_MS = 30_000;

const send = (method: string, body: unknown = {}): RequestInit => ({
  method,
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
});

function readJson(storage: Storage, key: string): unknown {
  try {
    return JSON.parse(storage.getItem(key) ?? 'null');
  } catch {
    return null;
  }
}

function isSnapshot(value: unknown): value is KioskSnapshot {
  const snap = value as Partial<KioskSnapshot> | null | undefined;
  return (
    typeof snap?.version === 'number' &&
    typeof snap.resetEpoch === 'number' &&
    Array.isArray(snap.missions)
  );
}

/** Monotonic guard: a late, older reply never overwrites a newer snapshot. */
function newest(current: KioskSnapshot | null, incoming: unknown): KioskSnapshot | null {
  if (!isSnapshot(incoming)) return current;
  const isNewer =
    !current ||
    incoming.resetEpoch > current.resetEpoch ||
    (incoming.resetEpoch === current.resetEpoch && incoming.version > current.version);
  if (!isNewer) return current;
  const { version, resetEpoch, nextDirectiveNum, cooldownSeconds, missions } = incoming;
  return { version, resetEpoch, nextDirectiveNum, cooldownSeconds, theme: getTheme(incoming.theme).id, missions };
}

function toResult<T>(reply: Reply): ApiResult<T> {
  if (!reply.sent) return { ok: false, kind: 'network', message: 'Network unreachable' };
  const { status, body, retryAfterSeconds } = reply;
  if (status >= 200 && status < 300 && body !== undefined) return { ok: true, data: body as T };
  const error = (body as { error?: unknown } | undefined)?.error;
  return {
    ok: false,
    kind: 'http',
    status,
    retryAfterSeconds,
    message: typeof error === 'string' ? error : `Request failed (${status})`,
  };
}

export class RemotePartyStore implements PartyStore {
  private readonly fetchFn: typeof fetch;
  private readonly storage: Storage;
  private readonly pollIntervalMs: number;
  private readonly prePrintBudgetMs: number;
  private readonly pollTimeoutMs: number;
  private readonly flushTimeoutMs: number;
  private readonly telemetryTimeoutMs: number;

  private state: KioskStoreState;
  private readonly listeners = new Set<() => void>();
  private queue: Promise<unknown> = Promise.resolve();
  private backgroundPoll: AbortController | null = null;
  private preparing = 0;
  private pollLoop: PollLoop | null = null;
  private retryTimer: ReturnType<typeof setTimeout> | undefined;
  private retryDelayMs = 0;

  constructor(options: RemoteStoreOptions = {}) {
    this.fetchFn = options.fetchFn ?? ((input, init) => fetch(input, init));
    this.storage = options.storage ?? localStorage;
    this.pollIntervalMs = options.pollIntervalMs ?? 2500;
    this.prePrintBudgetMs = options.prePrintBudgetMs ?? 1200;
    this.pollTimeoutMs = options.pollTimeoutMs ?? 5000;
    this.flushTimeoutMs = options.flushTimeoutMs ?? 8000;
    this.telemetryTimeoutMs = options.telemetryTimeoutMs ?? 5000;

    const pending = readJson(this.storage, PENDING_KEY);
    this.state = {
      mode: 'remote',
      snapshot: newest(null, readJson(this.storage, SNAPSHOT_KEY)),
      pendingDeals: Array.isArray(pending) ? pending : [],
      authStatus: 'unknown',
      syncHealth: 'online',
      lastError: null,
    };
  }

  getState = (): KioskStoreState => this.state;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  };

  startPolling(): void {
    if (this.pollLoop) return;
    const loop: PollLoop = {};
    this.pollLoop = loop;
    const run = async () => {
      if (document.visibilityState !== 'hidden') await this.pollNow();
      if (this.pollLoop === loop) loop.timer = setTimeout(run, this.pollIntervalMs);
    };
    void run();
  }

  stopPolling(): void {
    clearTimeout(this.pollLoop?.timer);
    this.pollLoop = null;
    this.clearRetry();
  }

  pollNow(): Promise<void> {
    return this.enqueue(async () => {
      if (this.preparing) return;
      await this.flushIfDue();
      if (this.preparing) return;
      await this.pollOnce();
    });
  }

  async prepareForPrint(): Promise<KioskSnapshot | null> {
    const budget = new AbortController();
    const expired = new Promise<void>((resolve) =>
      budget.signal.addEventListener('abort', () => resolve()),
    );
    const timer = setTimeout(() => budget.abort(), this.prePrintBudgetMs);
    this.preparing++;
    this.backgroundPoll?.abort();
    const sync = this.enqueue(async () => {
      await this.flushPendingDeals(budget.signal);
      await this.pollOnce(budget.signal);
    });
    try {
      await Promise.race([sync, expired]);
    } finally {
      clearTimeout(timer);
      this.preparing--;
    }
    return this.state.snapshot;
  }

  recordLocalDeal(deal: PendingDeal): Promise<void> {
    this.setState({ pendingDeals: [...this.state.pendingDeals, deal] });
    void this.enqueue(() => this.flushIfDue());
    return Promise.resolve();
  }

  async reportPrinterStatus(telemetry: Omit<PrinterTelemetry, 'updatedAt'>): Promise<void> {
    await this.request('/api/printer-status', send('POST', telemetry), this.telemetryTimeoutMs);
  }

  async enrollKiosk(pin: string): Promise<ActionResult> {
    const result = await this.call('/api/kiosk/enroll', send('POST', { pin }));
    if (!result.ok) return result;
    this.setState({ authStatus: 'authorized' });
    // Not awaited: a long outbox must not delay the drawer unlock.
    void this.enqueue(async () => {
      this.clearRetry();
      // Again, in case a request sent before the cookie existed returned 401 meanwhile.
      this.setState({ authStatus: 'authorized' });
      await this.flushPendingDeals();
      await this.pollOnce();
    });
    return { ok: true };
  }

  verifyHostPin(pin: string, remember = false): Promise<ActionResult> {
    return this.call('/api/auth/verify', send('POST', { pin, remember }));
  }

  logoutHost(): Promise<ActionResult> {
    return this.call('/api/auth/logout', send('POST'));
  }

  fetchHostState(since?: number): Promise<ApiResult<HostStateResponse>> {
    const query = since === undefined ? '' : `?since=${since}`;
    return this.call(`/api/host/state${query}`, {});
  }

  addMission(text: string, queueNext = false): Promise<ApiResult<HostSnapshot>> {
    return this.call('/api/missions', send('POST', { text, queueNext }));
  }

  updateMission(id: string, patch: MissionPatch): Promise<ApiResult<HostSnapshot>> {
    return this.call(`/api/missions/${encodeURIComponent(id)}`, send('PATCH', patch));
  }

  deleteMission(id: string): Promise<ApiResult<HostSnapshot>> {
    return this.call(`/api/missions/${encodeURIComponent(id)}`, send('DELETE'));
  }

  reshuffleDeck(): Promise<ApiResult<HostSnapshot>> {
    return this.call('/api/deck/reshuffle', send('POST'));
  }

  resetParty(): Promise<ApiResult<HostSnapshot>> {
    return this.call('/api/deck/reset', send('POST'));
  }

  updateSettings(patch: SettingsPatch): Promise<ApiResult<HostSnapshot>> {
    return this.call('/api/settings', send('PATCH', patch));
  }

  revokeAllKiosks(): Promise<ActionResult> {
    return this.call('/api/kiosk/revoke-all', send('POST'));
  }

  private async call<T>(path: string, init: RequestInit): Promise<ApiResult<T>> {
    return toResult<T>(await this.request(path, init, this.flushTimeoutMs));
  }

  private enqueue(task: () => Promise<void>): Promise<void> {
    const run = this.queue.then(task);
    this.queue = run.catch(() => {});
    return run;
  }

  /**
   * Races the fetch against its own abort signal so that a transport which
   * ignores the signal still cannot wedge the queue.
   */
  private async request(
    path: string,
    init: RequestInit,
    timeoutMs: number,
    cancel?: AbortSignal,
  ): Promise<Reply> {
    if (cancel?.aborted) return { sent: false, reason: 'cancelled' };
    const controller = new AbortController();
    const aborted = new Promise<never>((_, reject) =>
      controller.signal.addEventListener('abort', () => reject(controller.signal.reason)),
    );
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeoutMs);
    const onCancel = () => controller.abort();
    cancel?.addEventListener('abort', onCancel);
    try {
      return await Promise.race([this.exchange(path, init, controller.signal), aborted]);
    } catch {
      return {
        sent: false,
        reason: timedOut ? 'timeout' : controller.signal.aborted ? 'cancelled' : 'network',
      };
    } finally {
      clearTimeout(timer);
      cancel?.removeEventListener('abort', onCancel);
    }
  }

  private async exchange(path: string, init: RequestInit, signal: AbortSignal): Promise<Reply> {
    const response = await this.fetchFn(path, { ...init, signal });
    const isJson = response.headers.get('content-type')?.includes('application/json');
    const body: unknown = isJson ? await response.json().catch(() => undefined) : undefined;
    const retryAfter = Number(response.headers.get('retry-after'));
    return {
      sent: true,
      status: response.status,
      body,
      retryAfterSeconds: retryAfter > 0 ? retryAfter : undefined,
    };
  }

  private async pollOnce(budget?: AbortSignal): Promise<void> {
    let cancel = budget;
    if (!cancel) {
      this.backgroundPoll = new AbortController();
      cancel = this.backgroundPoll.signal;
    }
    const version = this.state.snapshot?.version;
    const query = version === undefined ? '' : `?since=${version}`;
    const reply = await this.request(`/api/state${query}`, {}, this.pollTimeoutMs, cancel);

    if (!reply.sent) {
      if (reply.reason !== 'cancelled') this.fail('offline', `State sync ${reply.reason} error`);
    } else if (reply.status === 401) {
      this.requireAuth();
    } else if (reply.status === 200 && reply.body !== undefined) {
      this.setState({
        snapshot: newest(this.state.snapshot, reply.body),
        authStatus: 'authorized',
        syncHealth: 'online',
        lastError: null,
      });
    } else {
      const unavailable = reply.status >= 500 || reply.status === 429;
      this.fail(unavailable ? 'offline' : 'error', `State sync failed (${reply.status})`);
    }
  }

  private async flushIfDue(): Promise<void> {
    if (this.retryTimer === undefined) await this.flushPendingDeals();
  }

  /** Strict FIFO: a deal leaves the outbox only once the server accepts or rejects it. */
  private async flushPendingDeals(budget?: AbortSignal): Promise<void> {
    while (this.state.authStatus !== 'reauth_required' && this.state.authStatus !== 'unauthorized') {
      const deal = this.state.pendingDeals[0];
      if (!deal) return;
      const { missionId, idempotencyKey, resetEpoch, printedDirectiveNum } = deal;
      const reply = await this.request(
        '/api/deck/deal',
        send('POST', { missionId, idempotencyKey, resetEpoch, printedDirectiveNum }),
        this.flushTimeoutMs,
        budget,
      );

      if (!reply.sent) {
        if (reply.reason !== 'cancelled') this.backOff(`Deal sync ${reply.reason} error`);
        return;
      }
      const { status, body } = reply;
      if (status === 401) return this.requireAuth();
      // A 2xx without JSON is a captive portal, not the server accepting the deal.
      const accepted = status >= 200 && status < 300 && body !== undefined;
      const rejected = status >= 400 && status < 500 && status !== 429;
      if (!accepted && !rejected) return this.backOff(`Deal sync failed (${status})`);

      this.clearRetry();
      this.retryDelayMs = 0;
      this.setState({
        pendingDeals: this.state.pendingDeals.filter((d) => d.idempotencyKey !== idempotencyKey),
        snapshot: newest(this.state.snapshot, (body as { state?: unknown } | undefined)?.state),
        syncHealth: 'online',
        lastError: accepted ? null : `Server rejected a queued deal (${status})`,
      });
    }
  }

  private backOff(message: string): void {
    this.clearRetry();
    this.retryDelayMs = Math.min(this.retryDelayMs * 2 || FIRST_RETRY_MS, MAX_RETRY_MS);
    this.retryTimer = setTimeout(() => {
      this.retryTimer = undefined;
      void this.enqueue(() => this.flushIfDue());
    }, this.retryDelayMs);
    this.fail('offline', message);
  }

  private clearRetry(): void {
    clearTimeout(this.retryTimer);
    this.retryTimer = undefined;
  }

  private requireAuth(): void {
    this.setState({
      authStatus: this.state.snapshot ? 'reauth_required' : 'unauthorized',
      syncHealth: 'online',
      lastError: 'Kiosk is not authorized',
    });
  }

  private fail(syncHealth: SyncHealth, lastError: string): void {
    this.setState({ syncHealth, lastError });
  }

  private setState(patch: Partial<KioskStoreState>): void {
    const previous = this.state;
    this.state = { ...previous, ...patch };
    try {
      if (this.state.snapshot !== previous.snapshot) {
        this.storage.setItem(SNAPSHOT_KEY, JSON.stringify(this.state.snapshot));
      }
      if (this.state.pendingDeals !== previous.pendingDeals) {
        this.storage.setItem(PENDING_KEY, JSON.stringify(this.state.pendingDeals));
      }
    } catch {
      // Never abort state notification or wedge printing if storage quota is full.
    }
    this.listeners.forEach((listener) => listener());
  }
}
