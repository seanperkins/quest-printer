export const DRAWER_VERIFIER_KEY = 'qp_drawer_verifier';

const ITERATIONS = 100_000;

async function deriveKey(pin: string, salt: Uint8Array<ArrayBuffer>): Promise<Uint8Array> {
  const { subtle } = globalThis.crypto;
  const material = await subtle.importKey('raw', new TextEncoder().encode(pin), 'PBKDF2', false, [
    'deriveBits',
  ]);
  const bits = await subtle.deriveBits(
    { name: 'PBKDF2', hash: 'SHA-256', salt, iterations: ITERATIONS },
    material,
    256,
  );
  return new Uint8Array(bits);
}

const toBase64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));
const fromBase64 = (text: string) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));

function readRecord(storage: Storage): { salt: string; hash: string } | null {
  try {
    const record = JSON.parse(storage.getItem(DRAWER_VERIFIER_KEY) ?? 'null');
    return typeof record?.salt === 'string' && typeof record.hash === 'string' ? record : null;
  } catch {
    return null;
  }
}

export async function saveDrawerVerifier(
  pin: string,
  storage: Storage = localStorage,
): Promise<void> {
  const salt = globalThis.crypto.getRandomValues(new Uint8Array(16));
  const hash = await deriveKey(pin, salt);
  storage.setItem(
    DRAWER_VERIFIER_KEY,
    JSON.stringify({ salt: toBase64(salt), hash: toBase64(hash) }),
  );
}

export async function verifyDrawerPinOffline(
  pin: string,
  storage: Storage = localStorage,
): Promise<boolean> {
  const record = readRecord(storage);
  if (!record) return false;
  try {
    const expected = fromBase64(record.hash);
    const actual = await deriveKey(pin, fromBase64(record.salt));
    let diff = expected.length ^ actual.length;
    for (let i = 0; i < actual.length; i++) diff |= actual[i] ^ expected[i];
    return diff === 0;
  } catch {
    return false;
  }
}

export function hasDrawerVerifier(storage: Storage = localStorage): boolean {
  return readRecord(storage) !== null;
}

export function clearDrawerVerifier(storage: Storage = localStorage): void {
  storage.removeItem(DRAWER_VERIFIER_KEY);
}
