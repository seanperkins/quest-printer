import { afterEach, describe, expect, it } from 'vitest';
import {
  createNeonDatabase,
  ensureBootstrapped,
  resetBootstrapCacheForTests,
} from '../db';

describe('createNeonDatabase & ensureBootstrapped', () => {
  afterEach(() => {
    resetBootstrapCacheForTests();
  });

  it('rejects promptly without hanging and clears bootstrap cache when connect fails', async () => {
    const db = createNeonDatabase('postgres://u:p@127.0.0.1:1/db');
    await expect(ensureBootstrapped(db)).rejects.toThrow();
    // Second call must also reject promptly rather than hanging on a poisoned promise.
    await expect(ensureBootstrapped(db)).rejects.toThrow();
  }, 5000);
});
