// @vitest-environment node
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, expect, test, vi } from 'vitest';
import { DEFAULT_MISSIONS } from '../../shared/default-missions';
import { ensureBootstrapped, resetBootstrapCacheForTests } from '../db';
import { PartyService } from '../party-service';
import { createTestDatabase } from './pglite-adapter';

const db = createTestDatabase();
const service = new PartyService(db);

beforeAll(() => ensureBootstrapped(db));
beforeEach(async () => {
  await service.resetParty();
  await service.updateSettings({ cooldownSeconds: 5, theme: 'classified' });
});
afterAll(() => db.close());

test('bootstrap seeds the canonical missions once and retries after failure', async () => {
  const fresh = createTestDatabase();
  const withTransaction = vi.spyOn(fresh, 'withTransaction');
  withTransaction.mockRejectedValueOnce(new Error('connection lost'));
  resetBootstrapCacheForTests();
  try {
    await expect(ensureBootstrapped(fresh)).rejects.toThrow('connection lost');
    await Promise.all([ensureBootstrapped(fresh), ensureBootstrapped(fresh)]);
    expect(withTransaction).toHaveBeenCalledTimes(2);
    await fresh.query("UPDATE missions SET text = 'Edited' WHERE id = 'default-01'");
    resetBootstrapCacheForTests();
    await ensureBootstrapped(fresh);
    const { rows } = await fresh.query('SELECT id, text FROM missions ORDER BY id');
    expect(rows).toEqual([{ id: 'default-01', text: 'Edited' }, ...DEFAULT_MISSIONS.slice(1)]);
    expect(rows).toHaveLength(39);
  } finally {
    await fresh.close();
    resetBootstrapCacheForTests();
  }
});

test('kiosk filters disabled and deleted missions and returns only public fields', async () => {
  await service.updateMission('default-02', { enabled: false });
  await service.deleteMission('default-03');
  const kiosk = await service.getKioskState();
  expect(kiosk).toMatchObject({ unchanged: false, cooldownSeconds: 5 });
  if (kiosk.unchanged) throw new Error('Missing kiosk snapshot');
  expect(kiosk).not.toHaveProperty('dealtLog');
  expect(kiosk.missions).toHaveLength(37);
  expect(kiosk.missions[0]).toEqual({
    id: 'default-01', text: 'Pickpocket or reverse pickpocket someone', inDeck: true, queueOrder: null,
  });
  await expect(service.getKioskState(kiosk.version)).resolves.toEqual({
    unchanged: true, version: kiosk.version, resetEpoch: kiosk.resetEpoch,
  });
});

test('host sees disabled missions and fresh telemetry at the same deck version', async () => {
  const host = await service.updateMission('default-01', { enabled: false });
  expect(host?.missions[0]).toMatchObject({ id: 'default-01', enabled: false, inDeck: false });
  const status = await service.updatePrinterStatus({
    connected: true, battery: 130, name: 'A\u0000' + 'B'.repeat(65), firmware: '1\u007f.0',
  });
  expect(status).toEqual({
    connected: true, battery: 100, name: 'A' + 'B'.repeat(63), firmware: '1.0', updatedAt: expect.any(String),
  });
  expect(await service.updatePrinterStatus({ battery: -2 })).toMatchObject({ battery: 0, connected: true });
  const unchanged = await service.getHostState(host?.version);
  expect(unchanged).toMatchObject({ unchanged: true, printerStatus: { battery: 0, connected: true } });
  expect(unchanged).not.toHaveProperty('missions');
});

test('mission edits advance the version and apply queue and soft-delete flags', async () => {
  const added = await service.addMission('  Print\u0000 this  ', true);
  expect(added.missions[0]).toMatchObject({ text: 'Print this', queueOrder: 1, enabled: true, inDeck: true });
  const { id } = added.missions[0];
  const queued = await service.updateMission('default-03', { queueNext: true });
  expect(queued?.missions.slice(0, 2).map((mission) => [mission.id, mission.queueOrder])).toEqual([
    [id, 1], ['default-03', 2],
  ]);
  expect(queued?.version).toBe(added.version + 1);
  const edited = await service.updateMission(id, { text: 'Edited', enabled: false });
  expect(edited?.version).toBe(added.version + 2);
  expect(edited?.missions.find((mission) => mission.id === id)).toMatchObject({
    text: 'Edited', inDeck: false, enabled: false, queueOrder: null,
  });
  const requeued = await service.updateMission(id, { enabled: false, queueNext: true });
  expect(requeued?.missions[1]).toMatchObject({ id, enabled: true, inDeck: true, queueOrder: 3 });
  const unqueued = await service.updateMission(id, { queueNext: false });
  expect(unqueued?.missions.find((mission) => mission.id === id)).toMatchObject({ queueOrder: null, inDeck: true });
  const deleted = await service.deleteMission(id);
  expect(deleted?.version).toBe(added.version + 5);
  expect(deleted?.missions.some((mission) => mission.id === id)).toBe(false);
  expect(await service.updateMission(id, { enabled: true })).toBeNull();
  expect(await service.deleteMission(id)).toBeNull();
  const { rows } = await db.query('SELECT deleted_at FROM missions WHERE id = $1', [id]);
  expect(rows[0].deleted_at).toBeInstanceOf(Date);
});

test('orders tied missions by creation time then id, with queued missions first', async () => {
  await db.query(`INSERT INTO missions (id, text, created_at)
    VALUES ('tie-b', 'Second', '2020-01-01'), ('tie-a', 'First', '2020-01-01')`);
  await service.updateMission('default-10', { queueNext: true });
  const host = await service.getHostState();
  if (host.unchanged) throw new Error('Missing host snapshot');
  expect(host.missions.slice(0, 4).map(({ id }) => id)).toEqual([
    'default-10', 'tie-a', 'tie-b', 'default-01',
  ]);
});

test('a soft-deleted offline mission logs canonical text and retries without advancing the counter', async () => {
  const deleted = await service.deleteMission('default-01');
  const req = { missionId: 'default-01', resetEpoch: deleted!.resetEpoch, idempotencyKey: randomUUID(), printedDirectiveNum: 72 };
  const start = Date.now();
  const first = await service.dealMission(req);
  expect(first).toMatchObject({ status: 200, body: { directiveNum: 1, state: { nextDirectiveNum: 2 } } });
  if (first.status !== 200) throw new Error('Missing deal result');
  expect(await service.dealMission({ ...req, idempotencyKey: req.idempotencyKey.toUpperCase() })).toEqual({
    status: 200, body: { duplicate: true, directiveNum: 1, state: first.body.state },
  });
  const host = await service.getHostState();
  if (host.unchanged) throw new Error('Missing host snapshot');
  expect(host.dealtLog).toHaveLength(1);
  expect(host.dealtLog[0]).toMatchObject({
    directiveNum: 1, printedDirectiveNum: 72, missionId: 'default-01',
    missionText: 'Pickpocket or reverse pickpocket someone',
  });
  expect(Date.parse(host.dealtLog[0].dealtAt)).toBeGreaterThanOrEqual(start);
  expect(await service.dealMission({ ...req, missionId: 'unknown', idempotencyKey: randomUUID() }))
    .toMatchObject({ status: 404 });
});

test('dealing the last active mission auto-reshuffles without re-enabling disabled missions', async () => {
  await db.query("UPDATE missions SET enabled = false, in_deck = false WHERE id <> 'default-01'");
  const queued = await service.updateMission('default-01', { queueNext: true });
  const deal = await service.dealMission({
    missionId: 'default-01', idempotencyKey: randomUUID(), resetEpoch: queued!.resetEpoch,
  });
  expect(deal).toMatchObject({ status: 200, body: { state: {
    missions: [{ id: 'default-01', inDeck: true, queueOrder: null }],
  } } });
  const reshuffled = await service.reshuffleDeck();
  expect(reshuffled.dealtLog).toHaveLength(1);
  expect(reshuffled.missions[1]).toMatchObject({ enabled: false, inDeck: false });
});

test('reset restores canonical defaults, clears history, and discards pre-reset deals', async () => {
  await service.deleteMission('default-03');
  await service.updateMission('default-02', { text: 'Changed', queueNext: true });
  const custom = await service.addMission('Custom', true);
  const req = { missionId: custom.missions[1].id, idempotencyKey: randomUUID(), resetEpoch: custom.resetEpoch };
  await service.dealMission(req);
  const reset = await service.resetParty();
  expect(reset).toMatchObject({ resetEpoch: custom.resetEpoch + 1, nextDirectiveNum: 1, dealtLog: [] });
  expect(reset.missions.map(({ id, text }) => ({ id, text }))).toEqual(DEFAULT_MISSIONS);
  expect(reset.missions.every((mission) => mission.enabled && mission.inDeck && mission.isDefault && mission.queueOrder === null)).toBe(true);
  expect(await service.dealMission(req)).toMatchObject({
    status: 200, body: { discarded: true, reason: 'stale_epoch', state: { version: reset.version } },
  });
});

test('settings accept the bounds and invalid mutations leave the version intact', async () => {
  expect(await service.updateSettings({ cooldownSeconds: 0 })).toMatchObject({ cooldownSeconds: 0, theme: 'classified' });
  const themed = await service.updateSettings({ theme: 'fantasy' });
  expect(themed).toMatchObject({ cooldownSeconds: 0, theme: 'fantasy' });
  const host = await service.updateSettings({ cooldownSeconds: 30 });
  expect(host).toMatchObject({ cooldownSeconds: 30, theme: 'fantasy' });
  await expect(service.updateSettings({})).rejects.toThrow();
  await expect(service.updateSettings({ cooldownSeconds: 31 })).rejects.toThrow();
  await expect(service.updateSettings({ cooldownSeconds: 0.5 })).rejects.toThrow();
  await expect(service.updateSettings({ theme: 'bogus' as never })).rejects.toThrow();
  await expect(service.addMission(' \u0000 ')).rejects.toThrow();
  await expect(service.addMission('x'.repeat(501))).rejects.toThrow();
  const deal = { missionId: 'default-01', idempotencyKey: randomUUID(), resetEpoch: host.resetEpoch };
  await expect(service.dealMission({ ...deal, printedDirectiveNum: 0 })).rejects.toThrow();
  await expect(service.dealMission({ ...deal, printedDirectiveNum: 100001 })).rejects.toThrow();
  await expect(service.dealMission({ ...deal, idempotencyKey: 'bad' })).rejects.toThrow();
  await expect(service.dealMission({ ...deal, resetEpoch: 0 })).rejects.toThrow();
  expect(await service.getHostState(host.version)).toMatchObject({ unchanged: true, version: host.version });
  const afterReset = await service.resetParty();
  expect(afterReset.theme).toBe('fantasy');
});

test('host history is limited to the latest 100 deals in descending timestamp order', async () => {
  await db.query(`INSERT INTO dealt_log (idempotency_key, reset_epoch, directive_num, mission_text, dealt_at)
    SELECT 'history-' || num, 1, num, 'Test mission', now() + num * interval '1 second'
    FROM generate_series(1, 103) AS num`);
  const host = await service.getHostState();
  if (host.unchanged) throw new Error('Missing host snapshot');
  expect(host.dealtLog.map(({ directiveNum }) => directiveNum))
    .toEqual(Array.from({ length: 100 }, (_, index) => 103 - index));
});

test('dealing an active mission marks only that mission inDeck=false while keeping the other 38 in deck', async () => {
  const initial = await service.getKioskState();
  if (initial.unchanged) throw new Error('Missing kiosk snapshot');
  const deal = await service.dealMission({
    missionId: 'default-07',
    idempotencyKey: randomUUID(),
    resetEpoch: initial.resetEpoch,
  });
  expect(deal.status).toBe(200);
  if (deal.status !== 200) throw new Error('Expected 200');
  const dealtMission = deal.body.state.missions.find((m) => m.id === 'default-07');
  expect(dealtMission).toMatchObject({ id: 'default-07', inDeck: false, queueOrder: null });
  const remainingInDeck = deal.body.state.missions.filter((m) => m.inDeck);
  expect(remainingInDeck).toHaveLength(38);
  expect(remainingInDeck.some((m) => m.id === 'default-07')).toBe(false);
});
