import type { HostSnapshot } from '../../../shared/types';
import { LocalPartyStore } from '../local-store';
import { memoryStorage } from './memory-storage';

const host = async (store: LocalPartyStore): Promise<HostSnapshot> => {
  const result = await store.fetchHostState();
  if (!result.ok || result.data.unchanged) throw new Error('no host state');
  return result.data;
};

const deal = (missionId: string, resetEpoch = 1) => ({
  idempotencyKey: missionId,
  missionId,
  resetEpoch,
  printedDirectiveNum: 1,
  missionText: 'printed text',
  dealtAt: '2026-12-17T00:00:00.000Z',
});

const setup = () => new LocalPartyStore({ storage: memoryStorage() });

describe('LocalPartyStore', () => {
  it('seeds the 39 default missions', () => {
    const store = setup();
    expect(store.getState()).toMatchObject({ mode: 'local-dev', authStatus: 'authorized' });
    expect(store.getState().snapshot!.missions).toHaveLength(39);
  });

  it('records deals, discards stale epochs and refills an empty deck', async () => {
    const store = setup();
    await store.recordLocalDeal(deal('default-01'));
    await store.recordLocalDeal(deal('default-02', 0));
    expect(await host(store)).toMatchObject({
      nextDirectiveNum: 2,
      dealtLog: [{ directiveNum: 1, missionId: 'default-01' }],
    });
    expect(store.getState().snapshot!.missions.filter((m) => m.inDeck)).toHaveLength(38);

    for (let i = 2; i <= 39; i++) {
      await store.recordLocalDeal(deal(`default-${String(i).padStart(2, '0')}`));
    }
    expect(store.getState().snapshot!.missions.filter((m) => m.inDeck)).toHaveLength(39);
  });

  it('adds, queues, disables and deletes missions', async () => {
    const store = setup();
    await store.addMission('  Bow\u0007 deeply  ', true);
    const added = (await host(store)).missions.at(-1)!;
    expect(added).toMatchObject({ text: 'Bow deeply', queueOrder: 1, isDefault: false });
    expect(store.getState().snapshot!.missions[0].id).toBe(added.id);

    await store.updateMission(added.id, { enabled: false });
    expect(store.getState().snapshot!.missions).toHaveLength(39);
    await store.updateMission(added.id, { queueNext: true, text: 'Curtsy' });
    expect(store.getState().snapshot!.missions[0]).toMatchObject({ text: 'Curtsy', inDeck: true });
    await store.updateMission(added.id, { queueNext: false });
    expect((await host(store)).missions.at(-1)!.queueOrder).toBeNull();

    await store.deleteMission(added.id);
    expect((await host(store)).missions).toHaveLength(39);
    await expect(store.deleteMission(added.id)).resolves.toMatchObject({ status: 404 });
    await expect(store.updateMission('nope', {})).resolves.toMatchObject({ status: 404 });
    await expect(store.addMission('   ')).resolves.toMatchObject({ status: 400 });
  });

  it('reshuffles, resets and validates settings', async () => {
    const store = setup();
    await store.recordLocalDeal(deal('default-01'));
    await store.reshuffleDeck();
    expect((await host(store)).missions.every((m) => m.inDeck)).toBe(true);
    await store.updateSettings({ cooldownSeconds: 10 });
    await store.updateSettings({ theme: 'fantasy' });
    await expect(store.updateSettings({ cooldownSeconds: 31 })).resolves.toMatchObject({ status: 400 });
    await expect(store.updateSettings({ theme: 'bogus' as never })).resolves.toMatchObject({ status: 400 });
    await expect(store.updateSettings({})).resolves.toMatchObject({ status: 400 });
    await store.resetParty();
    expect(await host(store)).toMatchObject({
      resetEpoch: 2,
      nextDirectiveNum: 1,
      cooldownSeconds: 10,
      theme: 'fantasy',
      dealtLog: [],
    });
    expect(store.getState().snapshot!.theme).toBe('fantasy');
  });

  it('keeps telemetry out of the deck version', async () => {
    const store = setup();
    const { version } = await host(store);
    await store.reportPrinterStatus({
      connected: true,
      battery: 50,
      name: 'PeriPage',
      firmware: null,
    });
    await expect(store.fetchHostState(version)).resolves.toMatchObject({
      data: { unchanged: true, printerStatus: { battery: 50 } },
    });
  });

  it('syncs another tab through BroadcastChannel', async () => {
    const storage = memoryStorage();
    const kiosk = new LocalPartyStore({ storage });
    const hostTab = new LocalPartyStore({ storage });
    const changed = new Promise<void>((resolve) => kiosk.subscribe(resolve));
    await hostTab.addMission('from the other tab');
    await changed;
    expect(kiosk.getState().snapshot!.missions).toHaveLength(40);
  });
});
