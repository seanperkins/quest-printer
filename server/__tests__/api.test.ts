// @vitest-environment node
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest';
import { createApiHandler } from '../api-handler';
import { ensureBootstrapped } from '../db';
import { PartyService } from '../party-service';
import { createTestDatabase } from './pglite-adapter';

const db = createTestDatabase();
const handler = createApiHandler({ db, hostPin: '1234' });

beforeAll(() => ensureBootstrapped(db));
beforeEach(async () => {
  await db.query('DELETE FROM auth_attempts');
  await new PartyService(db).resetParty();
});
afterAll(() => db.close());

function call(
  method: string, path: string, body?: unknown, headers?: HeadersInit, ip = '192.0.2.10',
  handle = handler,
) {
  return handle(new Request('https://party.test/api' + path, {
    method, body: body === undefined ? undefined : JSON.stringify(body), headers,
  }), ip);
}

function session(response: Response, role: 'host' | 'kiosk'): string {
  const cookie = response.headers.getSetCookie().find((value) => value.startsWith(`qp_${role}_session=`));
  if (!cookie) throw new Error(`Missing ${role} cookie`);
  return cookie.split(';')[0];
}

test('gated routes reject missing sessions and kiosk cannot use any host route', async () => {
  const kioskRoutes = [
    ['GET', '/state'], ['POST', '/deck/deal'], ['POST', '/printer-status'],
  ];
  for (const [method, path] of kioskRoutes) {
    expect((await call(method, path)).status).toBe(401);
  }
  const enrolled = await call('POST', '/kiosk/enroll', { pin: '1234' });
  expect(enrolled.status).toBe(200);
  expect(enrolled.headers.getSetCookie()).toHaveLength(1);
  const cookie = session(enrolled, 'kiosk');
  expect((await call('GET', '/state', undefined, { cookie })).status).toBe(200);

  for (const [method, path] of [
    ['GET', '/host/state'], ['POST', '/auth/logout'], ['POST', '/kiosk/revoke-all'],
    ['POST', '/missions'], ['PATCH', '/missions/default-01'], ['DELETE', '/missions/default-01'],
    ['POST', '/deck/reshuffle'], ['POST', '/deck/reset'], ['PATCH', '/settings'],
  ]) {
    expect((await call(method, path, undefined, { cookie })).status).toBe(403);
  }
});

test('kiosk enrollment checks the PIN even with a host session, then clears and revokes it', async () => {
  const verified = await call('POST', '/auth/verify', { pin: '1234', remember: true });
  expect(verified.headers.getSetCookie()[0]).toMatch(
    /^qp_host_session=.+; Max-Age=604800; Path=\/api; HttpOnly; SameSite=Strict; Secure$/,
  );
  const hostCookie = session(verified, 'host');
  const denied = await call('POST', '/kiosk/enroll', {}, { cookie: hostCookie });
  expect(denied.status).toBe(401);
  expect(denied.headers.getSetCookie()).toEqual([]);
  expect((await call('GET', '/host/state', undefined, { cookie: hostCookie })).status).toBe(200);

  const enrolled = await call('POST', '/kiosk/enroll', { pin: '1234' }, { cookie: hostCookie });
  const kioskCookie = session(enrolled, 'kiosk');
  expect(enrolled.headers.getSetCookie()).toContain('qp_host_session=; Max-Age=0; Path=/api; HttpOnly; SameSite=Strict; Secure');
  expect((await call('GET', '/host/state', undefined, { cookie: hostCookie })).status).toBe(401);
  expect((await call('GET', '/host/state', undefined, { cookie: hostCookie + '; ' + kioskCookie })).status).toBe(403);
});

test('the sixth PIN attempt shares the two endpoints’ IP budget and issues zero cookies', async () => {
  for (let index = 0; index < 5; index++) {
    const path = index % 2 === 0 ? '/auth/verify' : '/kiosk/enroll';
    expect((await call('POST', path, { pin: 'wrong' })).status).toBe(401);
  }
  const blocked = await call('POST', '/kiosk/enroll', { pin: '1234' });
  expect(blocked.status).toBe(429);
  expect(Number(blocked.headers.get('Retry-After'))).toBeGreaterThan(0);
  expect(blocked.headers.getSetCookie()).toEqual([]);
});

test('the global PIN backoff allows an already enrolled kiosk to submit its PIN', async () => {
  const kiosk = await call('POST', '/kiosk/enroll', { pin: '1234' });
  for (let index = 0; index < 20; index++) {
    expect((await call('POST', '/auth/verify', { pin: 'wrong' }, undefined, `192.0.2.${index + 30}`)).status).toBe(401);
  }
  expect((await call('POST', '/auth/verify', { pin: '1234' })).status).toBe(429);
  expect((await call('POST', '/kiosk/enroll', { pin: '1234' }, { cookie: session(kiosk, 'kiosk') })).status).toBe(200);
});

test('missing HOST_PIN fails closed on public PIN and protected routes', async () => {
  const misconfigured = createApiHandler({ db, hostPin: undefined });
  for (const [method, path] of [['GET', '/state'], ['POST', '/auth/verify'], ['POST', '/kiosk/enroll']]) {
    const result = await call(method, path, undefined, undefined, '192.0.2.10', misconfigured);
    expect(result.status).toBe(503);
    expect(await result.json()).toEqual({ error: 'server_misconfigured' });
  }
});

test('cross-site mutations are rejected before a PIN can issue a session', async () => {
  const crossSiteHeaders: HeadersInit[] = [{ origin: 'https://other.test' }, { 'sec-fetch-site': 'cross-site' }];
  for (const headers of crossSiteHeaders) {
    const blocked = await call('POST', '/kiosk/enroll', { pin: '1234' }, headers);
    expect(blocked.status).toBe(403);
    expect(blocked.headers.getSetCookie()).toEqual([]);
  }
  expect((await call('POST', '/kiosk/enroll', { pin: '1234' }, { origin: 'https://party.test' })).status).toBe(200);
});

test('body cap uses actual bytes and errors have uncached JSON headers', async () => {
  const response = await call('POST', '/auth/verify', { pin: 'é'.repeat(4096) }, { 'content-length': '1' });
  expect(response.status).toBe(413);
  expect(response.headers.get('cache-control')).toBe('no-store');
  expect(response.headers.get('content-type')).toBe('application/json');
});

test('duplicate deals retain the exact kiosk snapshot shape', async () => {
  const kiosk = await call('POST', '/kiosk/enroll', { pin: '1234' });
  const headers = { cookie: session(kiosk, 'kiosk') };
  const state = await (await call('GET', '/state', undefined, headers)).json();
  const request = { missionId: 'default-01', idempotencyKey: randomUUID(), resetEpoch: state.resetEpoch };
  expect((await call('POST', '/deck/deal', request, headers)).status).toBe(200);
  const duplicate = await call('POST', '/deck/deal', request, headers);
  expect(duplicate.status).toBe(200);
  const body = await duplicate.json();
  expect(body).toEqual({ duplicate: true, directiveNum: 1, state: {
    version: state.version + 1, resetEpoch: state.resetEpoch, nextDirectiveNum: 2, cooldownSeconds: 5,
    theme: 'classified',
    missions: expect.any(Array),
  } });
  for (const mission of body.state.missions) {
    expect(Object.keys(mission).sort()).toEqual(['id', 'inDeck', 'queueOrder', 'text']);
  }
});

test('host can edit the deck and revoke kiosk access before logging out', async () => {
  const host = await call('POST', '/auth/verify', { pin: '1234' });
  const headers = { cookie: session(host, 'host') };
  const kiosk = await call('POST', '/kiosk/enroll', { pin: '1234' });
  const added = await call('POST', '/missions', { text: 'New mission', queueNext: true }, headers);
  expect(added.status).toBe(200);
  const { id } = (await added.json()).missions[0];
  const edited = await call('PATCH', '/missions/' + id, { text: 'Edited mission' }, headers);
  expect((await edited.json()).missions[0].text).toBe('Edited mission');
  expect((await call('DELETE', '/missions/' + id, undefined, headers)).status).toBe(200);
  expect((await call('PATCH', '/settings', { cooldownSeconds: 1 }, headers)).status).toBe(200);
  expect((await call('PATCH', '/settings', { cooldownSeconds: 31 }, headers)).status).toBe(400);
  const themed = await call('PATCH', '/settings', { theme: 'fantasy' }, headers);
  expect(themed.status).toBe(200);
  expect((await themed.json()).theme).toBe('fantasy');
  expect((await call('PATCH', '/settings', { theme: 'nope' }, headers)).status).toBe(400);
  expect((await call('PATCH', '/settings', {}, headers)).status).toBe(400);
  expect((await call('PATCH', '/settings', { theme: 'classified' }, headers)).status).toBe(200);
  expect((await call('POST', '/deck/reshuffle', undefined, headers)).status).toBe(200);
  expect((await call('POST', '/deck/reset', undefined, headers)).status).toBe(200);
  const kioskHeaders = { cookie: session(kiosk, 'kiosk') };
  expect((await call('POST', '/printer-status', { connected: true, battery: 80 }, kioskHeaders)).status).toBe(200);
  expect((await call('POST', '/kiosk/revoke-all', undefined, headers)).status).toBe(200);
  expect((await call('GET', '/state', undefined, kioskHeaders)).status).toBe(401);
  const logout = await call('POST', '/auth/logout', undefined, headers);
  expect(logout.headers.getSetCookie()[0]).toContain('Max-Age=0');
  expect((await call('GET', '/host/state', undefined, headers)).status).toBe(401);
});

test('verify without remember sets 12h Max-Age=43200 cookie and ~12h session expiry', async () => {
  const before = Date.now();
  const host = await call('POST', '/auth/verify', { pin: '1234' });
  expect(host.status).toBe(200);
  const cookie = host.headers.getSetCookie().find((c) => c.startsWith('qp_host_session='))!;
  expect(cookie).toContain('Max-Age=43200');
  const { rows } = await db.query<{ expires_at: Date }>(
    "SELECT expires_at FROM sessions WHERE role = 'host' ORDER BY created_at DESC LIMIT 1",
  );
  const ttlHours = (new Date(rows[0].expires_at).getTime() - before) / 3_600_000;
  expect(ttlHours).toBeGreaterThan(11.5);
  expect(ttlHours).toBeLessThan(12.5);
});

test('per-session endpoint quotas return 429 with Retry-After (kiosk GET at 181, host mutation at 61)', async () => {
  const kiosk = await call('POST', '/kiosk/enroll', { pin: '1234' });
  const kioskHeaders = { cookie: session(kiosk, 'kiosk') };
  for (let i = 0; i < 180; i++) {
    expect((await call('GET', '/state?since=1', undefined, kioskHeaders)).status).toBe(200);
  }
  const blockedRead = await call('GET', '/state?since=1', undefined, kioskHeaders);
  expect(blockedRead.status).toBe(429);
  expect(Number(blockedRead.headers.get('Retry-After'))).toBeGreaterThan(0);

  const host = await call('POST', '/auth/verify', { pin: '1234' });
  const hostHeaders = { cookie: session(host, 'host') };
  for (let i = 0; i < 60; i++) {
    expect((await call('PATCH', '/settings', { cooldownSeconds: 5 }, hostHeaders)).status).toBe(200);
  }
  const blockedMutation = await call('PATCH', '/settings', { cooldownSeconds: 5 }, hostHeaders);
  expect(blockedMutation.status).toBe(429);
  expect(Number(blockedMutation.headers.get('Retry-After'))).toBeGreaterThan(0);
});
