import { DEFAULT_MISSIONS } from '../../../shared/default-missions';
import type { KioskMission, KioskSnapshot, PendingDeal } from '../../../shared/types';
import { computeLocalNextDirectiveNum, countRemainingInDeck, selectNextMission } from '../deck';

const mission = (id: string, extra: Partial<KioskMission> = {}): KioskMission => ({
  id,
  text: `text ${id}`,
  inDeck: true,
  queueOrder: null,
  ...extra,
});

const deal = (missionId: string, extra: Partial<PendingDeal> = {}): PendingDeal => ({
  idempotencyKey: `key-${missionId}`,
  missionId,
  resetEpoch: 1,
  printedDirectiveNum: 1,
  missionText: `text ${missionId}`,
  dealtAt: '2026-12-17T00:00:00.000Z',
  ...extra,
});

const seeded = (seed: number) => () => {
  seed = (seed * 16807) % 2147483647;
  return (seed - 1) / 2147483646;
};

const thirtyNine = DEFAULT_MISSIONS.map((m) => mission(m.id));

describe('selectNextMission', () => {
  it('returns null when there are no missions', () => {
    expect(selectNextMission([], [deal('a')], 1)).toBeNull();
  });

  it('deals all 39 missions once before wrapping', () => {
    const rng = seeded(42);
    const pending: PendingDeal[] = [];
    for (let i = 0; i < 39; i++) {
      const pick = selectNextMission(thirtyNine, pending, 1, rng)!;
      expect(pick.wrappedLocally).toBe(false);
      pending.push(deal(pick.mission.id));
    }
    expect(new Set(pending.map((d) => d.missionId)).size).toBe(39);
    expect(selectNextMission(thirtyNine, pending, 1, rng)!.wrappedLocally).toBe(true);
  });

  it('deals every mission once in each later offline cycle', () => {
    const rng = seeded(7);
    const missions = [mission('a'), mission('b'), mission('c')];
    const pending: PendingDeal[] = [];
    for (let i = 0; i < 9; i++) {
      pending.push(deal(selectNextMission(missions, pending, 1, rng)!.mission.id));
    }
    for (const start of [0, 3, 6]) {
      const cycle = pending.slice(start, start + 3).map((d) => d.missionId);
      expect(cycle.sort()).toEqual(['a', 'b', 'c']);
    }
  });

  it('wraps when the snapshot itself has nothing left in the deck', () => {
    const pick = selectNextMission([mission('a', { inDeck: false })], [], 1);
    expect(pick).toMatchObject({ mission: { id: 'a' }, wrappedLocally: true });
  });

  it('draws uniformly from in-deck missions using rng', () => {
    const missions = [mission('a', { inDeck: false }), mission('b'), mission('c')];
    expect(selectNextMission(missions, [], 1, () => 0)!.mission.id).toBe('b');
    expect(selectNextMission(missions, [], 1, () => 0.999)!.mission.id).toBe('c');
  });

  it('serves queued missions first in queueOrder then id order', () => {
    const missions = [
      mission('a'),
      mission('z', { queueOrder: 2 }),
      mission('d', { queueOrder: 1 }),
      mission('c', { queueOrder: 1 }),
    ];
    const pending: PendingDeal[] = [];
    const order = [0, 1, 2].map(() => {
      const id = selectNextMission(missions, pending, 1, () => 0)!.mission.id;
      pending.push(deal(id));
      return id;
    });
    expect(order).toEqual(['c', 'd', 'z']);
  });

  it('never re-serves a dealt queued mission as queued after a wrap', () => {
    const missions = [mission('a'), mission('b', { queueOrder: 1 })];
    const pick = selectNextMission(missions, [deal('b'), deal('a')], 1, () => 0);
    expect(pick!.mission.id).toBe('a');
  });

  it('ignores pending deals from another reset epoch and unknown missions', () => {
    const missions = [mission('a'), mission('b')];
    const pending = [deal('a', { resetEpoch: 0 }), deal('gone')];
    expect(selectNextMission(missions, pending, 1, () => 0)).toMatchObject({
      mission: { id: 'a' },
      wrappedLocally: false,
    });
  });
});

describe('countRemainingInDeck', () => {
  it('masks pending deals and refills on wrap like the server', () => {
    const missions = [mission('a'), mission('b'), mission('c', { inDeck: false })];
    expect(countRemainingInDeck(missions, [], 1)).toBe(2);
    expect(countRemainingInDeck(missions, [deal('a')], 1)).toBe(1);
    expect(countRemainingInDeck(missions, [deal('a'), deal('b')], 1)).toBe(3);
    expect(countRemainingInDeck([], [], 1)).toBe(0);
  });
});

describe('computeLocalNextDirectiveNum', () => {
  const snapshot: KioskSnapshot = {
    version: 1,
    resetEpoch: 2,
    nextDirectiveNum: 5,
    cooldownSeconds: 5,
    theme: 'classified',
    missions: [],
  };

  it('uses the higher of the server counter and pending printed numbers', () => {
    expect(computeLocalNextDirectiveNum(snapshot, [])).toBe(5);
    expect(
      computeLocalNextDirectiveNum(snapshot, [
        deal('a', { resetEpoch: 2, printedDirectiveNum: 8 }),
        deal('b', { resetEpoch: 1, printedDirectiveNum: 40 }),
      ]),
    ).toBe(9);
  });
});
