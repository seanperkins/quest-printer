import {
  DRAWER_VERIFIER_KEY,
  clearDrawerVerifier,
  getOfflineUnlockRetryAfterSeconds,
  hasDrawerVerifier,
  saveDrawerVerifier,
  verifyDrawerPinOffline,
} from '../drawer-verifier';
import { memoryStorage } from './memory-storage';

describe('drawer verifier', () => {
  it('round-trips the PIN without storing it', async () => {
    const storage = memoryStorage();
    await saveDrawerVerifier('secret-4711', storage);

    const raw = storage.getItem(DRAWER_VERIFIER_KEY)!;
    expect(raw).not.toContain('secret-4711');
    expect(Object.keys(JSON.parse(raw)).sort()).toEqual(['hash', 'salt']);
    expect(atob(JSON.parse(raw).salt)).toHaveLength(16);
    expect(atob(JSON.parse(raw).hash)).toHaveLength(32);

    expect(hasDrawerVerifier(storage)).toBe(true);
    await expect(verifyDrawerPinOffline('secret-4711', storage)).resolves.toBe(true);
    await expect(verifyDrawerPinOffline('secret-4712', storage)).resolves.toBe(false);
  });

  it('salts each save differently', async () => {
    const storage = memoryStorage();
    await saveDrawerVerifier('1234', storage);
    const first = storage.getItem(DRAWER_VERIFIER_KEY);
    await saveDrawerVerifier('1234', storage);
    expect(storage.getItem(DRAWER_VERIFIER_KEY)).not.toBe(first);
  });

  it('defaults to localStorage and clears', async () => {
    await saveDrawerVerifier('1234');
    await expect(verifyDrawerPinOffline('1234')).resolves.toBe(true);
    clearDrawerVerifier();
    expect(hasDrawerVerifier()).toBe(false);
    await expect(verifyDrawerPinOffline('1234')).resolves.toBe(false);
  });

  it.each(['not json', '{"salt":1}', '{"salt":"%%%","hash":"%%%"}', 'null'])(
    'rejects a corrupt record: %s',
    async (raw) => {
      const storage = memoryStorage({ [DRAWER_VERIFIER_KEY]: raw });
      await expect(verifyDrawerPinOffline('1234', storage)).resolves.toBe(false);
    },
  );

  it('locks offline PIN checks after 5 wrong attempts and resets after lockout + success', async () => {
    const storage = memoryStorage();
    await saveDrawerVerifier('1234', storage);
    const t0 = 1_000_000;

    for (let i = 0; i < 5; i++) {
      await expect(verifyDrawerPinOffline('0000', storage, t0 + i * 100)).resolves.toBe(false);
    }
    expect(getOfflineUnlockRetryAfterSeconds(storage, t0 + 500)).toBeGreaterThan(0);
    // Even the right PIN is blocked during the lockout window.
    await expect(verifyDrawerPinOffline('1234', storage, t0 + 500)).resolves.toBe(false);
    // After the 60s lockout expires, the right PIN succeeds and clears backoff.
    await expect(verifyDrawerPinOffline('1234', storage, t0 + 61_000)).resolves.toBe(true);
    expect(getOfflineUnlockRetryAfterSeconds(storage, t0 + 61_000)).toBe(0);
  });
});
