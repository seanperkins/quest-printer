// @vitest-environment node
import { createHash } from 'node:crypto';
import { afterAll, beforeAll, expect, test } from 'vitest';
import {
  authenticateRequest, buildSessionCookie, createSession, revokeAllKioskSessions, revokeSession,
  verifyHostPinWithRateLimit,
} from '../auth';
import { ensureBootstrapped } from '../db';
import { createTestDatabase } from './pglite-adapter';

const db = createTestDatabase();
const hash = (value: string) => createHash('sha256').update(value).digest('hex');

beforeAll(() => ensureBootstrapped(db));
afterAll(() => db.close());

test('PIN verification does not record successes and prunes old failures', async () => {
  await db.query("INSERT INTO auth_attempts (ip_hash, attempted_at) VALUES ('old', now() - interval '11 minutes')");
  const input = { configuredPin: '0123', clientIp: '192.0.2.1', hasValidSession: false };
  expect(await verifyHostPinWithRateLimit(db, { ...input, submittedPin: '123' })).toMatchObject({ ok: false, status: 401 });
  expect(await verifyHostPinWithRateLimit(db, { ...input, submittedPin: '0123' })).toEqual({ ok: true });
  expect((await db.query('SELECT ip_hash FROM auth_attempts')).rows).toEqual([{ ip_hash: hash(input.clientIp) }]);
});

test('session authentication checks the token hash, role, expiration, and revocation', async () => {
  const host = await createSession(db, 'host', 3600);
  const kiosk = await createSession(db, 'kiosk', 60);
  const expired = await createSession(db, 'host', -1);
  const request = (cookie: string) => new Request('https://party.test/api/state', { headers: { cookie } });
  expect(await authenticateRequest(db, request(`qp_host_session=${host}; qp_kiosk_session=${kiosk}`))).toEqual({
    hostTokenHash: hash(host), kioskTokenHash: hash(kiosk), role: 'host',
  });
  expect((await authenticateRequest(db, request(`qp_host_session=${kiosk}; qp_kiosk_session=${host}`))).role).toBeNull();
  expect((await authenticateRequest(db, request(`qp_host_session=${expired}`))).role).toBeNull();

  await revokeSession(db, hash(host));
  expect((await authenticateRequest(db, request(`qp_host_session=${host}; qp_kiosk_session=${kiosk}`))).role).toBe('kiosk');
  const anotherHost = await createSession(db, 'host', 3600);
  await revokeAllKioskSessions(db);
  expect((await authenticateRequest(db, request(`qp_kiosk_session=${kiosk}`))).role).toBeNull();
  expect((await authenticateRequest(db, request(`qp_host_session=${anotherHost}`))).role).toBe('host');
});

test('cookie construction supports secure session cookies and local expiration', () => {
  expect(buildSessionCookie('qp_host_session', 'token', { maxAge: 43200, secure: true })).toBe(
    'qp_host_session=token; Max-Age=43200; Path=/api; HttpOnly; SameSite=Strict; Secure',
  );
  expect(buildSessionCookie('qp_host_session', '', { maxAge: 0, secure: false })).toBe(
    'qp_host_session=; Max-Age=0; Path=/api; HttpOnly; SameSite=Strict',
  );
});
