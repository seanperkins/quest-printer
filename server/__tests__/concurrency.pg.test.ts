// @vitest-environment node
import { randomUUID } from 'node:crypto';
import { describe, expect, test } from 'vitest';
import { createNeonDatabase, ensureBootstrapped, resetBootstrapCacheForTests } from '../db';
import type { Database } from '../db';
import { PartyService } from '../party-service';

describe.skipIf(!process.env.TEST_DATABASE_URL)('Neon concurrency', () => {
  test('concurrent cold starts seed once and simultaneous deals get distinct directive numbers', async () => {
    const url = process.env.TEST_DATABASE_URL!;
    const first = createNeonDatabase(url);
    const second = createNeonDatabase(url);
    const schema = 'qp_test_' + randomUUID().replaceAll('-', '');
    const scoped = (db: Database): Database => ({
      query: (text, params) => db.withTransaction(async (tx) => {
        await tx.query(`SET LOCAL search_path TO ${schema}`);
        return tx.query(text, params);
      }),
      withTransaction: (fn) => db.withTransaction(async (tx) => {
        await tx.query(`SET LOCAL search_path TO ${schema}`);
        return fn(tx);
      }),
    });

    await first.query(`CREATE SCHEMA ${schema}`);
    try {
      resetBootstrapCacheForTests();
      const bootstrapFirst = ensureBootstrapped(scoped(first));
      resetBootstrapCacheForTests();
      await Promise.all([bootstrapFirst, ensureBootstrapped(scoped(second))]);

      const firstParty = new PartyService(scoped(first));
      const secondParty = new PartyService(scoped(second));
      const initial = await firstParty.getKioskState();
      if (initial.unchanged) throw new Error('Missing kiosk snapshot');
      expect(initial.missions).toHaveLength(39);
      const deal = (party: PartyService, missionId: string) => party.dealMission({
        missionId, idempotencyKey: randomUUID(), resetEpoch: initial.resetEpoch,
      });
      const results = await Promise.all([deal(firstParty, 'default-01'), deal(secondParty, 'default-02')]);
      const numbers = results.map((result) => {
        if (result.status !== 200 || !('directiveNum' in result.body)) throw new Error('Missing directive number');
        return result.body.directiveNum;
      });
      expect(numbers.sort()).toEqual([1, 2]);
      const host = await firstParty.getHostState();
      expect(host).toMatchObject({ version: initial.version + 2, nextDirectiveNum: 3 });
      if (host.unchanged) throw new Error('Missing host snapshot');
      expect(host.dealtLog.map(({ directiveNum }) => directiveNum).sort()).toEqual([1, 2]);
    } finally {
      resetBootstrapCacheForTests();
      await first.query(`DROP SCHEMA ${schema} CASCADE`);
    }
  }, 30000);
});
