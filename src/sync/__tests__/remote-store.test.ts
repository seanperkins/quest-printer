import type { KioskSnapshot, PendingDeal } from '../../../shared/types';
import { createPartyStore, detectStoreMode } from '../index';
import { LocalPartyStore } from '../local-store';
import { RemotePartyStore, type RemoteStoreOptions } from '../remote-store';
import { memoryStorage } from './memory-storage';

const snapshot = (version: number, extra: Partial<KioskSnapshot> = {}): KioskSnapshot => ({
  version,
  resetEpoch: 1,
  nextDirectiveNum: 1,
  cooldownSeconds: 5,
  theme: 'classified',
  missions: [{ id: 'a', text: 'text a', inDeck: true, queueOrder: null }],
  ...extra,
});

const deal = (key: string): PendingDeal => ({
  idempotencyKey: key,
  missionId: 'a',
  resetEpoch: 1,
  printedDirectiveNum: 1,
  missionText: 'text a',
  dealtAt: '2026-12-17T00:00:00.000Z',
});

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });
const html = (status = 200) =>
  new Response('<html></html>', { status, headers: { 'content-type': 'text/html' } });
const state = (version: number, extra: Partial<KioskSnapshot> = {}) =>
  json({ unchanged: false, ...snapshot(version, extra) });
const dealt = (version: number) => json({ directiveNum: 1, state: snapshot(version) });
const hang = () => new Promise<Response>(() => {});
const offline = () => Promise.reject(new TypeError('Failed to fetch'));

type Handler = (path: string, init: RequestInit) => Response | Promise<Response>;

function setup(
  handler: Handler,
  { cached, pending }: { cached?: KioskSnapshot; pending?: PendingDeal[] } = {},
  options: RemoteStoreOptions = {},
) {
  const storage = memoryStorage({
    ...(cached && { qp_kiosk_snapshot: JSON.stringify(cached) }),
    ...(pending && { qp_pending_deals: JSON.stringify(pending) }),
  });
  const fetchFn = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) =>
    handler(String(input), init),
  );
  const store = new RemotePartyStore({ fetchFn, storage, ...options });
  const paths = () => fetchFn.mock.calls.map(([path]) => String(path));
  const dealKeys = () =>
    fetchFn.mock.calls
      .filter(([path]) => path === '/api/deck/deal')
      .map(([, init]) => JSON.parse(String(init?.body)).idempotencyKey as string);
  const pendingKeys = () => store.getState().pendingDeals.map((d) => d.idempotencyKey);
  return { store, storage, fetchFn, paths, dealKeys, pendingKeys };
}

const tick = (ms = 0) => vi.advanceTimersByTimeAsync(ms);

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('snapshot sync', () => {
  it('loads the cache and ignores corrupt storage', () => {
    const { store } = setup(hang, { cached: snapshot(3), pending: [deal('k1')] });
    expect(store.getState()).toMatchObject({
      mode: 'remote',
      snapshot: { version: 3 },
      pendingDeals: [{ idempotencyKey: 'k1' }],
      authStatus: 'unknown',
    });

    const storage = memoryStorage({ qp_kiosk_snapshot: '{', qp_pending_deals: '{}' });
    const fresh = new RemotePartyStore({ fetchFn: hang, storage });
    expect(fresh.getState()).toMatchObject({ snapshot: null, pendingDeals: [] });
  });

  it('applies newer snapshots, persists them and notifies subscribers', async () => {
    const { store, storage, paths } = setup(() => state(4), { cached: snapshot(3) });
    const listener = vi.fn();
    store.subscribe(listener);
    await store.pollNow();
    expect(paths()).toEqual(['/api/state?since=3']);
    expect(store.getState()).toMatchObject({
      snapshot: { version: 4 },
      authStatus: 'authorized',
      syncHealth: 'online',
    });
    expect(JSON.parse(storage.getItem('qp_kiosk_snapshot')!)).toEqual(snapshot(4));
    expect(listener).toHaveBeenCalled();
  });

  it('rejects a late older snapshot but accepts a newer reset epoch', async () => {
    const replies = [state(4), state(2, { resetEpoch: 2 })];
    const { store } = setup(() => replies.shift()!, { cached: snapshot(5) });
    await store.pollNow();
    expect(store.getState().snapshot!.version).toBe(5);
    await store.pollNow();
    expect(store.getState().snapshot).toMatchObject({ version: 2, resetEpoch: 2 });
  });

  it('does not parse a non-JSON reply', async () => {
    const { store } = setup(() => html(), { cached: snapshot(3) });
    await store.pollNow();
    expect(store.getState()).toMatchObject({ snapshot: { version: 3 }, syncHealth: 'error' });
  });

  it('times out a hung poll and releases the queue', async () => {
    let calls = 0;
    const { store } = setup(() => (calls++ ? state(4) : hang()), { cached: snapshot(3) });
    void store.pollNow();
    void store.pollNow();
    await tick(4999);
    expect(calls).toBe(1);
    await tick(1);
    expect(calls).toBe(2);
    expect(store.getState().snapshot!.version).toBe(4);
  });

  it('marks a timed out poll offline', async () => {
    const { store } = setup(hang, { cached: snapshot(3) });
    void store.pollNow();
    await tick(5000);
    expect(store.getState().syncHealth).toBe('offline');
  });

  it('polls on an interval until stopped', async () => {
    const { store, fetchFn } = setup(() => state(1));
    store.startPolling();
    store.startPolling();
    await tick();
    expect(fetchFn).toHaveBeenCalledTimes(1);
    await tick(2500);
    expect(fetchFn).toHaveBeenCalledTimes(2);
    store.stopPolling();
    await tick(10_000);
    expect(fetchFn).toHaveBeenCalledTimes(2);
  });
});

describe('prepareForPrint', () => {
  it('aborts a hung background poll, resolves from cache in 1200ms and flushes later', async () => {
    let online = false;
    let pollSignal: AbortSignal | undefined;
    const { store, pendingKeys } = setup(
      (path, init) => {
        if (online) return path === '/api/deck/deal' ? dealt(4) : state(4);
        pollSignal ??= init.signal!;
        return hang();
      },
      { cached: snapshot(3) },
    );
    void store.pollNow();
    await tick();

    let result: KioskSnapshot | null | undefined;
    void store.prepareForPrint().then((s) => (result = s));
    await tick();
    expect(pollSignal!.aborted).toBe(true);
    await tick(1199);
    expect(result).toBeUndefined();
    await tick(1);
    expect(result).toMatchObject({ version: 3 });

    online = true;
    await store.recordLocalDeal(deal('k1'));
    await tick();
    expect(pendingKeys()).toEqual([]);
    expect(store.getState().snapshot!.version).toBe(4);
  });

  it('counts queue wait against the budget', async () => {
    const { store, pendingKeys } = setup(hang, { cached: snapshot(3) });
    await store.recordLocalDeal(deal('k1'));
    await tick();
    let resolved = false;
    void store.prepareForPrint().then(() => (resolved = true));
    await tick(1200);
    expect(resolved).toBe(true);
    expect(pendingKeys()).toEqual(['k1']);
  });

  it('flushes the outbox then pulls fresh state', async () => {
    const { store, paths, pendingKeys } = setup(
      (path) => (path === '/api/deck/deal' ? dealt(4) : state(5)),
      { cached: snapshot(3), pending: [deal('k1')] },
    );
    await expect(store.prepareForPrint()).resolves.toMatchObject({ version: 5 });
    expect(paths()).toEqual(['/api/deck/deal', '/api/state?since=4']);
    expect(pendingKeys()).toEqual([]);
  });

  it('resolves with the cache when offline', async () => {
    const { store } = setup(offline, { cached: snapshot(3), pending: [deal('k1')] });
    await expect(store.prepareForPrint()).resolves.toMatchObject({ version: 3 });
    expect(store.getState().syncHealth).toBe('offline');
  });
});

describe('outbox', () => {
  it('persists a deal immediately and sends the deal request', async () => {
    const { store, storage, fetchFn } = setup(hang, { cached: snapshot(3) });
    await store.recordLocalDeal(deal('k1'));
    expect(JSON.parse(storage.getItem('qp_pending_deals')!)).toEqual([deal('k1')]);
    await tick();
    const [path, init] = fetchFn.mock.calls[0];
    expect(path).toBe('/api/deck/deal');
    expect(init!.method).toBe('POST');
    expect(JSON.parse(String(init!.body))).toEqual({
      missionId: 'a',
      idempotencyKey: 'k1',
      resetEpoch: 1,
      printedDirectiveNum: 1,
    });
  });

  it('sends deals one at a time in FIFO order', async () => {
    let release!: (r: Response) => void;
    const replies = [new Promise<Response>((r) => (release = r)), dealt(5)];
    const { store, dealKeys, pendingKeys } = setup(() => replies.shift()!, {
      cached: snapshot(3),
    });
    await store.recordLocalDeal(deal('k1'));
    await store.recordLocalDeal(deal('k2'));
    await tick();
    expect(dealKeys()).toEqual(['k1']);
    release(dealt(4));
    await tick();
    expect(dealKeys()).toEqual(['k1', 'k2']);
    expect(pendingKeys()).toEqual([]);
  });

  it.each([
    json({ discarded: true, reason: 'stale_epoch', state: snapshot(4) }),
    json({ duplicate: true, directiveNum: 1, state: snapshot(4) }),
  ])('removes a discarded or duplicate deal', async (reply) => {
    const { store, pendingKeys } = setup(
      (path) => (path === '/api/deck/deal' ? reply : json({ unchanged: true, version: 4 })),
      { cached: snapshot(3), pending: [deal('k1')] },
    );
    await store.pollNow();
    expect(pendingKeys()).toEqual([]);
    expect(store.getState().snapshot!.version).toBe(4);
  });

  it.each([400, 403, 404, 413, 422])('drops a %i and flushes the next deal', async (status) => {
    const replies = [json({ error: 'no' }, status), dealt(4), state(4)];
    const { store, dealKeys, pendingKeys } = setup(() => replies.shift()!, {
      cached: snapshot(3),
      pending: [deal('k1'), deal('k2')],
    });
    await store.pollNow();
    expect(dealKeys()).toEqual(['k1', 'k2']);
    expect(pendingKeys()).toEqual([]);
  });

  it('keeps deals and the cached deck on 401, then pauses flushing', async () => {
    const { store, dealKeys, pendingKeys } = setup(() => json({ error: 'unauthorized' }, 401), {
      cached: snapshot(3),
      pending: [deal('k1'), deal('k2')],
    });
    await store.pollNow();
    await store.pollNow();
    expect(dealKeys()).toEqual(['k1']);
    expect(pendingKeys()).toEqual(['k1', 'k2']);
    expect(store.getState()).toMatchObject({
      authStatus: 'reauth_required',
      snapshot: { version: 3 },
    });
  });

  it('reports unauthorized on 401 with no cached deck', async () => {
    const { store } = setup(() => json({ error: 'unauthorized' }, 401));
    await store.pollNow();
    expect(store.getState().authStatus).toBe('unauthorized');
  });

  it.each([
    ['500', () => json({}, 500)],
    ['503', () => html(503)],
    ['429', () => json({}, 429)],
    ['a network error', offline],
    ['a captive portal 200', () => html()],
  ])('keeps the deal and goes offline on %s', async (_name, reply) => {
    const { store, pendingKeys } = setup(reply, { cached: snapshot(3) });
    await store.recordLocalDeal(deal('k1'));
    await tick();
    expect(pendingKeys()).toEqual(['k1']);
    expect(store.getState().syncHealth).toBe('offline');
  });

  it('backs off exponentially up to 30s', async () => {
    const { store, dealKeys } = setup(() => json({}, 500), { cached: snapshot(3) });
    await store.recordLocalDeal(deal('k1'));
    await tick();
    let sent = 1;
    for (const delay of [2000, 4000, 8000, 16000, 30000, 30000]) {
      await tick(delay - 1);
      expect(dealKeys()).toHaveLength(sent);
      await tick(1);
      expect(dealKeys()).toHaveLength(++sent);
    }
    store.stopPolling();
  });

  it('times out a hung deal after 8s and retries', async () => {
    const { store, dealKeys } = setup(hang, { cached: snapshot(3) });
    await store.recordLocalDeal(deal('k1'));
    await tick(8000);
    expect(store.getState().syncHealth).toBe('offline');
    await tick(2000);
    expect(dealKeys()).toHaveLength(2);
    store.stopPolling();
  });
});

describe('enrollKiosk', () => {
  it('authorizes, refreshes state and resumes the outbox', async () => {
    let enrolled = false;
    const { store, fetchFn, pendingKeys } = setup(
      (path) => {
        if (path === '/api/kiosk/enroll') {
          enrolled = true;
          return json({ ok: true });
        }
        if (!enrolled) return json({}, 401);
        return path === '/api/deck/deal' ? dealt(4) : state(5);
      },
      { cached: snapshot(3), pending: [deal('k1')] },
    );
    await store.pollNow();
    await expect(store.enrollKiosk('1234')).resolves.toEqual({ ok: true });
    await tick();
    const enroll = fetchFn.mock.calls.find(([path]) => path === '/api/kiosk/enroll')!;
    expect(JSON.parse(String(enroll[1]!.body))).toEqual({ pin: '1234' });
    expect(pendingKeys()).toEqual([]);
    expect(store.getState()).toMatchObject({
      authStatus: 'authorized',
      snapshot: { version: 5 },
    });
  });

  it('resolves without waiting for the outbox', async () => {
    const { store } = setup((path) => (path === '/api/kiosk/enroll' ? json({ ok: true }) : hang()), {
      cached: snapshot(3),
      pending: [deal('k1')],
    });
    await expect(store.enrollKiosk('1234')).resolves.toEqual({ ok: true });
    expect(store.getState().authStatus).toBe('authorized');
  });

  it.each([401, 429, 503, 500])('returns an http failure for %i', async (status) => {
    const { store } = setup(() => json({ error: 'nope' }, status, { 'retry-after': '30' }));
    await expect(store.enrollKiosk('1')).resolves.toMatchObject({
      ok: false,
      kind: 'http',
      status,
      retryAfterSeconds: 30,
      message: 'nope',
    });
  });

  it('treats an HTML 200 as an http failure', async () => {
    const { store } = setup(() => html());
    await expect(store.enrollKiosk('1')).resolves.toMatchObject({ kind: 'http', status: 200 });
  });

  it('returns a network failure only when the transport rejects', async () => {
    const { store } = setup(offline);
    await expect(store.enrollKiosk('1')).resolves.toMatchObject({ ok: false, kind: 'network' });
  });
});

describe('telemetry and host API', () => {
  const telemetry = { connected: true, battery: 80, name: 'PeriPage', firmware: 'V1' };

  it('reports printer status without waiting on the sync queue and swallows errors', async () => {
    const { store, fetchFn } = setup((path) => (path === '/api/state' ? hang() : offline()));
    void store.pollNow();
    await expect(store.reportPrinterStatus(telemetry)).resolves.toBeUndefined();
    const [, init] = fetchFn.mock.calls.find(([path]) => path === '/api/printer-status')!;
    expect(JSON.parse(String(init!.body))).toEqual(telemetry);
  });

  it('calls each host route', async () => {
    const { store, fetchFn } = setup(() => json({ ok: true }));
    await store.verifyHostPin('1234', true);
    await store.logoutHost();
    await store.fetchHostState(7);
    await store.addMission('new', true);
    await store.updateMission('m 1', { enabled: false });
    await store.deleteMission('m1');
    await store.reshuffleDeck();
    await store.resetParty();
    await store.updateSettings({ cooldownSeconds: 3, theme: 'fantasy' });
    await store.revokeAllKiosks();
    const sent = fetchFn.mock.calls.map(([path, init]) => [
      init!.method ?? 'GET',
      path,
      init!.body ? JSON.parse(String(init!.body)) : undefined,
    ]);
    expect(sent).toEqual([
      ['POST', '/api/auth/verify', { pin: '1234', remember: true }],
      ['POST', '/api/auth/logout', {}],
      ['GET', '/api/host/state?since=7', undefined],
      ['POST', '/api/missions', { text: 'new', queueNext: true }],
      ['PATCH', '/api/missions/m%201', { enabled: false }],
      ['DELETE', '/api/missions/m1', {}],
      ['POST', '/api/deck/reshuffle', {}],
      ['POST', '/api/deck/reset', {}],
      ['PATCH', '/api/settings', { cooldownSeconds: 3, theme: 'fantasy' }],
      ['POST', '/api/kiosk/revoke-all', {}],
    ]);
  });

  it('surfaces host failures without touching kiosk auth', async () => {
    const { store } = setup(() => json({ error: 'forbidden' }, 403));
    await expect(store.fetchHostState()).resolves.toMatchObject({ ok: false, status: 403 });
    expect(store.getState().authStatus).toBe('unknown');
  });
});

describe('store mode', () => {
  const probes: [string, Handler][] = [
    ['503', () => json({}, 503)],
    ['html', () => html()],
    ['404', () => html(404)],
    ['network error', offline],
  ];
  const probe = (handler: Handler) => vi.fn(async () => handler('/api/state', {}));

  it.each(probes)('stays remote in production on %s', async (_name, handler) => {
    const fetchFn = probe(handler);
    const options = { isDev: false, forceLocalOnly: true, fetchFn };
    await expect(detectStoreMode(options)).resolves.toBe('remote');
    expect(fetchFn).not.toHaveBeenCalled();
    await expect(createPartyStore(options)).resolves.toBeInstanceOf(RemotePartyStore);
  });

  it.each([
    ['404', () => json({}, 404), 'local-dev'],
    ['text/html', () => html(), 'local-dev'],
    ['503', () => json({}, 503), 'remote'],
    ['401', () => json({}, 401), 'remote'],
    ['network error', offline, 'remote'],
  ])('in dev maps a %s probe', async (_name, handler, mode) => {
    await expect(detectStoreMode({ isDev: true, fetchFn: probe(handler) })).resolves.toBe(mode);
  });

  it('creates the local store in dev when forced', async () => {
    const store = await createPartyStore({
      isDev: true,
      forceLocalOnly: true,
      storage: memoryStorage(),
    });
    expect(store).toBeInstanceOf(LocalPartyStore);
  });
});
