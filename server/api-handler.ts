import { isThemeId } from '../shared/themes';
import type { MissionPatch, PrinterTelemetry, SettingsPatch } from '../shared/types';
import {
  assertSameOrigin, authenticateRequest, buildSessionCookie, createSession, HOST_COOKIE, KIOSK_COOKIE,
  readSessionCookie, revokeAllKioskSessions, revokeSession, verifyHostPinWithRateLimit,
} from './auth';
import { ensureBootstrapped, type Database } from './db';
import { PartyInputError, PartyService } from './party-service';

const BODY_LIMIT = 8192;
const WEEK_SECONDS = 7 * 24 * 60 * 60;

const roles = {
  'POST /api/auth/verify': 'public',
  'POST /api/auth/logout': 'host',
  'POST /api/kiosk/enroll': 'public',
  'POST /api/kiosk/revoke-all': 'host',
  'GET /api/state': 'kiosk',
  'GET /api/host/state': 'host',
  'POST /api/missions': 'host',
  'PATCH /api/missions/:id': 'host',
  'DELETE /api/missions/:id': 'host',
  'POST /api/deck/deal': 'kiosk',
  'POST /api/deck/reshuffle': 'host',
  'POST /api/deck/reset': 'host',
  'PATCH /api/settings': 'host',
  'POST /api/printer-status': 'kiosk',
} as const;

type Route = keyof typeof roles;

export function jsonResponse(body: unknown, status = 200, headers?: HeadersInit): Response {
  const responseHeaders = new Headers(headers);
  responseHeaders.set('Cache-Control', 'no-store');
  responseHeaders.set('Content-Type', 'application/json');
  return new Response(JSON.stringify(body), { status, headers: responseHeaders });
}

class BodyLimitError extends Error {}

async function readBody(req: Request): Promise<Record<string, unknown>> {
  if (Number(req.headers.get('content-length')) > BODY_LIMIT) throw new BodyLimitError();
  if (!req.body) return {};

  const reader = req.body.getReader();
  const bytes = new Uint8Array(BODY_LIMIT);
  let length = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      if (length + value.byteLength > BODY_LIMIT) throw new BodyLimitError();
      bytes.set(value, length);
      length += value.byteLength;
    }
    if (length === 0) return {};
    const body: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, length)));
    if (body === null || typeof body !== 'object' || Array.isArray(body)) throw new Error('invalid_json');
    return body as Record<string, unknown>;
  } catch (error) {
    void reader.cancel().catch(() => {});
    if (error instanceof BodyLimitError) throw error;
    throw new PartyInputError('invalid_json');
  } finally {
    reader.releaseLock();
  }
}

function validateMissionPatch(body: Record<string, unknown>): MissionPatch {
  const { text, enabled, queueNext } = body;
  if ((text !== undefined && typeof text !== 'string')
    || (enabled !== undefined && typeof enabled !== 'boolean')
    || (queueNext !== undefined && typeof queueNext !== 'boolean')) {
    throw new PartyInputError('invalid_mission');
  }
  return { text, enabled, queueNext };
}

function validateSettingsPatch(body: Record<string, unknown>): SettingsPatch {
  const { cooldownSeconds, theme } = body;
  if (cooldownSeconds === undefined && theme === undefined) {
    throw new PartyInputError('invalid_settings');
  }
  if (cooldownSeconds !== undefined && typeof cooldownSeconds !== 'number') {
    throw new PartyInputError('invalid_cooldown');
  }
  if (theme !== undefined && !isThemeId(theme)) {
    throw new PartyInputError('invalid_theme');
  }
  return { cooldownSeconds, theme };
}

function validateTelemetry(body: Record<string, unknown>): Partial<PrinterTelemetry> {
  const { connected, battery, name, firmware } = body;
  if ((connected !== undefined && typeof connected !== 'boolean')
    || (battery != null && typeof battery !== 'number')
    || (name != null && typeof name !== 'string')
    || (firmware != null && typeof firmware !== 'string')) {
    throw new PartyInputError('invalid_printer_status');
  }
  if (typeof battery === 'number' && !Number.isFinite(battery)) throw new PartyInputError('invalid_printer_status');
  return { connected, battery, name, firmware };
}

export function createApiHandler({ db, hostPin, isHttps }: {
  db: Database;
  hostPin: string | undefined;
  isHttps?: (req: Request) => boolean;
}): (req: Request, clientIp: string) => Promise<Response> {
  const party = new PartyService(db);
  const requestCounts = new Map<string, number>();
  let quotaMinute = 0;

  function allowSessionRequest(token: string, role: 'host' | 'kiosk', route: Route): boolean {
    const minute = Math.floor(Date.now() / 60000);
    if (minute !== quotaMinute) {
      requestCounts.clear();
      quotaMinute = minute;
    }
    const key = `${role}:${token}:${route}`;
    const count = requestCounts.get(key) ?? 0;
    if (count >= (route.startsWith('GET ') || roles[route] === 'kiosk' ? 180 : 60)) return false;
    requestCounts.set(key, count + 1);
    return true;
  }

  return async (req, clientIp) => {
    try {
      const url = new URL(req.url);
      const missionMatch = /^\/api\/missions\/([^/]+)$/.exec(url.pathname);
      const route = `${req.method} ${missionMatch ? '/api/missions/:id' : url.pathname}` as Route;
      if (!Object.hasOwn(roles, route)) return jsonResponse({ error: 'not_found' }, 404);
      if (!assertSameOrigin(req)) return jsonResponse({ error: 'cross_origin' }, 403);
      if (!hostPin) return jsonResponse({ error: 'server_misconfigured' }, 503);
      const body = req.method === 'GET' ? {} : await readBody(req);

      await ensureBootstrapped(db);
      const auth = await authenticateRequest(db, req);
      const requiredRole = roles[route];
      if (requiredRole !== 'public') {
        if (!auth.role) return jsonResponse({ error: 'unauthorized' }, 401);
        if (requiredRole === 'host' && auth.role !== 'host') return jsonResponse({ error: 'forbidden' }, 403);
        const token = auth.hostTokenHash ?? auth.kioskTokenHash!;
        if (!allowSessionRequest(token, auth.role, route)) {
          const retryAfter = 60 - Math.floor(Date.now() / 1000) % 60;
          return jsonResponse({ error: 'rate_limited' }, 429, { 'Retry-After': String(retryAfter) });
        }
      }

      const secure = isHttps?.(req) ?? !(url.protocol === 'http:' && url.hostname === 'localhost');
      const since = url.searchParams.has('since') ? Number(url.searchParams.get('since')) : undefined;

      switch (route) {
        case 'POST /api/auth/verify':
        case 'POST /api/kiosk/enroll': {
          const result = await verifyHostPinWithRateLimit(db, {
            submittedPin: body.pin, configuredPin: hostPin, clientIp, hasValidSession: auth.role !== null,
          });
          if (!result.ok) {
            if (result.status === 429) {
              return jsonResponse({ error: 'rate_limited' }, 429, { 'Retry-After': String(result.retryAfterSeconds) });
            }
            const error = result.status === 503 ? result.error : 'invalid_pin';
            return jsonResponse({ error }, result.status);
          }

          const kiosk = route === 'POST /api/kiosk/enroll';
          const maxAge = kiosk || body.remember === true ? WEEK_SECONDS : 12 * 60 * 60;
          const token = await db.withTransaction(async (tx) => {
            if (kiosk && auth.hostTokenHash) await revokeSession(tx, auth.hostTokenHash);
            return createSession(tx, kiosk ? 'kiosk' : 'host', maxAge);
          });
          const headers = new Headers();
          headers.append('Set-Cookie', buildSessionCookie(kiosk ? KIOSK_COOKIE : HOST_COOKIE, token, { maxAge, secure }));
          if (kiosk && readSessionCookie(req, HOST_COOKIE) !== undefined) {
            headers.append('Set-Cookie', buildSessionCookie(HOST_COOKIE, '', { maxAge: 0, secure }));
          }
          return jsonResponse({ ok: true }, 200, headers);
        }
        case 'POST /api/auth/logout':
          await revokeSession(db, auth.hostTokenHash!);
          return jsonResponse({ ok: true }, 200, {
            'Set-Cookie': buildSessionCookie(HOST_COOKIE, '', { maxAge: 0, secure }),
          });
        case 'POST /api/kiosk/revoke-all':
          await revokeAllKioskSessions(db);
          return jsonResponse({ ok: true });
        case 'GET /api/state':
          return jsonResponse(await party.getKioskState(since));
        case 'GET /api/host/state':
          return jsonResponse(await party.getHostState(since));
        case 'POST /api/missions': {
          const { text, queueNext } = validateMissionPatch(body);
          if (text === undefined) throw new PartyInputError('invalid_text');
          return jsonResponse(await party.addMission(text, queueNext));
        }
        case 'PATCH /api/missions/:id':
        case 'DELETE /api/missions/:id': {
          const id = decodeURIComponent(missionMatch![1]);
          if (id.includes('\x00')) throw new PartyInputError('invalid_mission_id');
          const state = req.method === 'PATCH'
            ? await party.updateMission(id, validateMissionPatch(body))
            : await party.deleteMission(id);
          return state ? jsonResponse(state) : jsonResponse({ error: 'mission_not_found' }, 404);
        }
        case 'POST /api/deck/deal': {
          const { missionId, idempotencyKey, resetEpoch, printedDirectiveNum } = body;
          if (typeof missionId !== 'string' || typeof idempotencyKey !== 'string' || typeof resetEpoch !== 'number'
            || (printedDirectiveNum !== undefined && typeof printedDirectiveNum !== 'number')) {
            throw new PartyInputError('invalid_deal');
          }
          const result = await party.dealMission({ missionId, idempotencyKey, resetEpoch, printedDirectiveNum });
          return result.status === 200 ? jsonResponse(result.body) : jsonResponse({ error: result.error }, result.status);
        }
        case 'POST /api/deck/reshuffle':
          return jsonResponse(await party.reshuffleDeck());
        case 'POST /api/deck/reset':
          return jsonResponse(await party.resetParty());
        case 'PATCH /api/settings':
          return jsonResponse(await party.updateSettings(validateSettingsPatch(body)));
        case 'POST /api/printer-status':
          return jsonResponse(await party.updatePrinterStatus(validateTelemetry(body)));
      }
    } catch (error) {
      if (error instanceof BodyLimitError) return jsonResponse({ error: 'body_too_large' }, 413);
      if (error instanceof PartyInputError) return jsonResponse({ error: error.message }, 400);
      if (error instanceof URIError) return jsonResponse({ error: 'invalid_mission_id' }, 400);
      return jsonResponse({ error: 'internal_error' }, 500);
    }
  };
}
