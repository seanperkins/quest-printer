import type { KioskMission, KioskSnapshot, PendingDeal } from '../../shared/types';

/**
 * Replays unflushed deals over the snapshot, refilling the deck whenever it
 * empties, which is what the server will do when the outbox flushes.
 */
function replayDeck(
  missions: readonly KioskMission[],
  pendingDeals: readonly PendingDeal[],
  resetEpoch: number,
) {
  const allIds = missions.map((m) => m.id);
  const eligible = new Set(missions.filter((m) => m.inDeck).map((m) => m.id));
  const dealt = new Set<string>();
  let wrapped = false;

  const refillIfEmpty = () => {
    if (eligible.size > 0 || allIds.length === 0) return;
    for (const id of allIds) eligible.add(id);
    wrapped = true;
  };

  refillIfEmpty();
  for (const deal of pendingDeals) {
    if (deal.resetEpoch !== resetEpoch) continue;
    dealt.add(deal.missionId);
    eligible.delete(deal.missionId);
    refillIfEmpty();
  }
  return { eligible, dealt, wrapped };
}

export function selectNextMission(
  missions: readonly KioskMission[],
  pendingDeals: readonly PendingDeal[],
  resetEpoch: number,
  rng: () => number = Math.random,
): { mission: KioskMission; wrappedLocally: boolean } | null {
  if (missions.length === 0) return null;
  const { eligible, dealt, wrapped } = replayDeck(missions, pendingDeals, resetEpoch);

  const queued = missions
    .filter((m) => m.queueOrder !== null && !dealt.has(m.id))
    .sort((a, b) => a.queueOrder! - b.queueOrder! || a.id.localeCompare(b.id));
  const pool = missions.filter((m) => eligible.has(m.id));
  const mission = queued[0] ?? pool[Math.floor(rng() * pool.length)];
  return { mission, wrappedLocally: wrapped };
}

export function countRemainingInDeck(
  missions: readonly KioskMission[],
  pendingDeals: readonly PendingDeal[],
  resetEpoch: number,
): number {
  return replayDeck(missions, pendingDeals, resetEpoch).eligible.size;
}

export function computeLocalNextDirectiveNum(
  snapshot: KioskSnapshot,
  pendingDeals: readonly PendingDeal[],
): number {
  return Math.max(
    snapshot.nextDirectiveNum,
    ...pendingDeals
      .filter((d) => d.resetEpoch === snapshot.resetEpoch)
      .map((d) => d.printedDirectiveNum + 1),
  );
}
