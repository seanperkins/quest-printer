import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type { Database, QueryExecutor } from './db';

export const HOST_COOKIE = 'qp_host_session';
export const KIOSK_COOKIE = 'qp_kiosk_session';

const PIN_ATTEMPTS_LOCK_KEY = 718293402;
type Role = 'host' | 'kiosk';

function hash(value: string): Buffer {
  return createHash('sha256').update(value).digest();
}

type PinResult =
  | { ok: true }
  | { ok: false; status: 401 }
  | { ok: false; status: 429; retryAfterSeconds: number }
  | { ok: false; status: 503; error: 'server_misconfigured' };

export async function verifyHostPinWithRateLimit(db: Database, input: {
  submittedPin: unknown;
  configuredPin: string | undefined;
  clientIp: string;
  hasValidSession: boolean;
}): Promise<PinResult> {
  const { submittedPin, configuredPin, clientIp, hasValidSession } = input;
  if (!configuredPin) return { ok: false, status: 503, error: 'server_misconfigured' };

  const ipHash = hash(clientIp).toString('hex');
  return db.withTransaction(async (tx) => {
    await tx.query('SELECT pg_advisory_xact_lock($1::bigint)', [PIN_ATTEMPTS_LOCK_KEY]);
    await tx.query("DELETE FROM auth_attempts WHERE attempted_at < statement_timestamp() - interval '10 minutes'");
    const { rows: [{ retry_ip, retry_global }] } = await tx.query<{ retry_ip: number | null; retry_global: number | null }>(
      `WITH recent AS (
         SELECT ip_hash, attempted_at FROM auth_attempts WHERE attempted_at > statement_timestamp() - interval '60 seconds'
       )
       SELECT
         (SELECT ceil(extract(epoch FROM attempted_at + interval '60 seconds' - statement_timestamp()))::int
          FROM recent WHERE ip_hash = $1 ORDER BY attempted_at DESC LIMIT 1 OFFSET 4) AS retry_ip,
         (SELECT ceil(extract(epoch FROM attempted_at + interval '60 seconds' - statement_timestamp()))::int
          FROM recent ORDER BY attempted_at DESC LIMIT 1 OFFSET 19) AS retry_global`,
      [ipHash],
    );
    const retryAfterSeconds = Math.max(retry_ip ?? 0, hasValidSession ? 0 : (retry_global ?? 0));
    if (retryAfterSeconds) return { ok: false, status: 429, retryAfterSeconds };

    const pin = typeof submittedPin === 'string' ? submittedPin : '';
    if (timingSafeEqual(hash(pin), hash(configuredPin))) return { ok: true };
    await tx.query('INSERT INTO auth_attempts (ip_hash, attempted_at) VALUES ($1, statement_timestamp())', [ipHash]);
    return { ok: false, status: 401 };
  });
}

export async function createSession(db: QueryExecutor, role: Role, ttlSeconds: number): Promise<string> {
  const token = randomBytes(32).toString('base64url');
  await db.query(
    "INSERT INTO sessions (token_hash, role, expires_at) VALUES ($1, $2, now() + $3 * interval '1 second')",
    [hash(token).toString('hex'), role, ttlSeconds],
  );
  return token;
}

export function readSessionCookie(req: Request, name: string): string | undefined {
  const prefix = name + '=';
  const cookie = req.headers.get('cookie')?.split(';').map((part) => part.trim()).find((part) => part.startsWith(prefix));
  return cookie?.slice(prefix.length);
}

function tokenHash(token: string | undefined): string | null {
  return token && /^[\w-]{43}$/.test(token) ? hash(token).toString('hex') : null;
}

export async function authenticateRequest(db: QueryExecutor, req: Request): Promise<{
  hostTokenHash: string | null;
  kioskTokenHash: string | null;
  role: Role | null;
}> {
  const hostHash = tokenHash(readSessionCookie(req, HOST_COOKIE));
  const kioskHash = tokenHash(readSessionCookie(req, KIOSK_COOKIE));
  if (!hostHash && !kioskHash) return { hostTokenHash: null, kioskTokenHash: null, role: null };

  const { rows } = await db.query<{ role: Role }>(
    `SELECT role FROM sessions WHERE revoked_at IS NULL AND expires_at > now()
     AND ((role = 'host' AND token_hash = $1) OR (role = 'kiosk' AND token_hash = $2))`,
    [hostHash, kioskHash],
  );
  const hostTokenHash = rows.some(({ role }) => role === 'host') ? hostHash : null;
  const kioskTokenHash = rows.some(({ role }) => role === 'kiosk') ? kioskHash : null;
  return { hostTokenHash, kioskTokenHash, role: hostTokenHash ? 'host' : kioskTokenHash ? 'kiosk' : null };
}

export async function revokeSession(db: QueryExecutor, hash: string): Promise<void> {
  await db.query('UPDATE sessions SET revoked_at = now() WHERE token_hash = $1 AND revoked_at IS NULL', [hash]);
}

export async function revokeAllKioskSessions(db: QueryExecutor): Promise<void> {
  await db.query("UPDATE sessions SET revoked_at = now() WHERE role = 'kiosk' AND revoked_at IS NULL AND expires_at > now()");
}

export function buildSessionCookie(name: string, value: string, options: { maxAge: number; secure: boolean }): string {
  return `${name}=${value}; Max-Age=${options.maxAge}; Path=/api; HttpOnly; SameSite=Strict${options.secure ? '; Secure' : ''}`;
}

export function assertSameOrigin(req: Request): boolean {
  if (!['POST', 'PATCH', 'DELETE'].includes(req.method)) return true;
  const origin = req.headers.get('origin');
  return req.headers.get('sec-fetch-site') !== 'cross-site' && (origin === null || origin === new URL(req.url).origin);
}
