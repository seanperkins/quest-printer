import { randomUUID } from 'node:crypto';
import { getTheme, isThemeId } from '../shared/themes';
import type {
  DealtEntry, DealRequest, DealResponse, HostMission, HostSnapshot, HostStateResponse,
  KioskMission, KioskSnapshot, KioskStateResponse, MissionPatch, PrinterTelemetry, SettingsPatch,
} from '../shared/types';
import { restoreDefaultMissions, type Database, type QueryExecutor } from './db';

interface PartyRow {
  version: string | number;
  reset_epoch: number;
  next_directive_num: number;
  cooldown_seconds: number;
  theme: string;
  printer_status: Partial<PrinterTelemetry>;
}

const emptyTelemetry: PrinterTelemetry = {
  connected: false, battery: null, name: null, firmware: null, updatedAt: null,
};

const activeMissions = 'deleted_at IS NULL AND enabled = true';
const missionOrder = 'ORDER BY queue_order ASC NULLS LAST, created_at ASC, id ASC';
const kioskColumns = 'id, text, in_deck AS "inDeck", queue_order AS "queueOrder"';

type DealResult = { status: 200; body: DealResponse } | { status: 404 | 409; error: string };

export class PartyInputError extends Error {}

function stripControls(text: string): string {
  return text.replace(/[\x00-\x1f\x7f]/g, '');
}

function missionText(text: string): string {
  const clean = stripControls(text).trim();
  if (!clean || [...clean].length > 500) throw new PartyInputError('invalid_text');
  return clean;
}

function baseSnapshot(row: PartyRow) {
  return {
    version: Number(row.version),
    resetEpoch: row.reset_epoch,
    nextDirectiveNum: row.next_directive_num,
    cooldownSeconds: row.cooldown_seconds,
    theme: getTheme(row.theme).id,
  };
}

async function kioskSnapshot(tx: QueryExecutor, row: PartyRow): Promise<KioskSnapshot> {
  const { rows: missions } = await tx.query<KioskMission>(
    `SELECT ${kioskColumns} FROM missions WHERE ${activeMissions} ${missionOrder}`,
  );
  return { ...baseSnapshot(row), missions };
}

async function hostSnapshot(tx: QueryExecutor, row: PartyRow): Promise<HostSnapshot> {
  const { rows: missions } = await tx.query<Omit<HostMission, 'createdAt'> & { createdAt: Date }>(
    `SELECT ${kioskColumns}, enabled, is_default AS "isDefault", created_at AS "createdAt"
     FROM missions WHERE deleted_at IS NULL ${missionOrder}`,
  );
  const { rows: deals } = await tx.query<Omit<DealtEntry, 'id' | 'dealtAt'> & { id: string | number; dealtAt: Date }>(
    `SELECT id, directive_num AS "directiveNum", printed_directive_num AS "printedDirectiveNum",
       mission_id AS "missionId", mission_text AS "missionText", dealt_at AS "dealtAt"
     FROM dealt_log ORDER BY dealt_at DESC, id DESC LIMIT 100`,
  );
  return {
    ...baseSnapshot(row),
    printerStatus: { ...emptyTelemetry, ...row.printer_status },
    missions: missions.map((mission) => ({ ...mission, createdAt: mission.createdAt.toISOString() })),
    dealtLog: deals.map((deal) => ({ ...deal, id: Number(deal.id), dealtAt: deal.dealtAt.toISOString() })),
  };
}

async function readParty(tx: QueryExecutor): Promise<PartyRow> {
  const { rows } = await tx.query<PartyRow>("SELECT * FROM party_state WHERE id = 'default' FOR SHARE");
  return rows[0];
}

async function bumpVersion(tx: QueryExecutor): Promise<PartyRow> {
  const { rows } = await tx.query<PartyRow>(
    "UPDATE party_state SET version = version + 1, updated_at = now() WHERE id = 'default' RETURNING *",
  );
  return rows[0];
}

async function nextQueueOrder(tx: QueryExecutor): Promise<number> {
  const { rows } = await tx.query<{ next: number }>('SELECT COALESCE(MAX(queue_order), 0) + 1 AS next FROM missions');
  return rows[0].next;
}

async function reshuffle(tx: QueryExecutor) {
  await tx.query(`UPDATE missions SET in_deck = true, queue_order = NULL WHERE ${activeMissions}`);
}

export class PartyService {
  constructor(private readonly db: Database) {}

  private mutate<T>(fn: (tx: QueryExecutor, row: PartyRow) => Promise<T>): Promise<T> {
    return this.db.withTransaction(async (tx) => {
      const { rows } = await tx.query<PartyRow>("SELECT * FROM party_state WHERE id = 'default' FOR UPDATE");
      return fn(tx, rows[0]);
    });
  }

  getKioskState(since?: number): Promise<KioskStateResponse> {
    return this.db.withTransaction(async (tx) => {
      const row = await readParty(tx);
      const version = Number(row.version);
      if (since === version) return { unchanged: true, version, resetEpoch: row.reset_epoch };
      return { unchanged: false, ...await kioskSnapshot(tx, row) };
    });
  }

  getHostState(since?: number): Promise<HostStateResponse> {
    return this.db.withTransaction(async (tx) => {
      const row = await readParty(tx);
      const version = Number(row.version);
      if (since === version) {
        return { unchanged: true, version, resetEpoch: row.reset_epoch, printerStatus: { ...emptyTelemetry, ...row.printer_status } };
      }
      return { unchanged: false, ...await hostSnapshot(tx, row) };
    });
  }

  async addMission(text: string, queueNext = false): Promise<HostSnapshot> {
    const clean = missionText(text);
    return this.mutate(async (tx) => {
      const queueOrder = queueNext ? await nextQueueOrder(tx) : null;
      await tx.query('INSERT INTO missions (id, text, queue_order) VALUES ($1, $2, $3)', [randomUUID(), clean, queueOrder]);
      return hostSnapshot(tx, await bumpVersion(tx));
    });
  }

  async updateMission(id: string, patch: MissionPatch): Promise<HostSnapshot | null> {
    const text = patch.text === undefined ? undefined : missionText(patch.text);
    return this.mutate(async (tx) => {
      const { rows: [mission] } = await tx.query<{ text: string; enabled: boolean; in_deck: boolean; queue_order: number | null }>(
        'SELECT text, enabled, in_deck, queue_order FROM missions WHERE id = $1 AND deleted_at IS NULL', [id],
      );
      if (!mission) return null;
      const enabled = patch.queueNext === true || (patch.enabled ?? mission.enabled);
      const inDeck = patch.queueNext === true || (patch.enabled ?? mission.in_deck);
      let queueOrder = mission.queue_order;
      if (patch.queueNext === true) queueOrder = await nextQueueOrder(tx);
      if (patch.queueNext === false || !enabled) queueOrder = null;
      await tx.query('UPDATE missions SET text = $2, enabled = $3, in_deck = $4, queue_order = $5 WHERE id = $1', [
        id, text ?? mission.text, enabled, inDeck, queueOrder,
      ]);
      return hostSnapshot(tx, await bumpVersion(tx));
    });
  }

  deleteMission(id: string): Promise<HostSnapshot | null> {
    return this.mutate(async (tx) => {
      const { rowCount } = await tx.query(
        `UPDATE missions SET deleted_at = now(), enabled = false, in_deck = false, queue_order = NULL
         WHERE id = $1 AND deleted_at IS NULL`, [id],
      );
      return rowCount ? hostSnapshot(tx, await bumpVersion(tx)) : null;
    });
  }

  async dealMission(req: DealRequest): Promise<DealResult> {
    const { missionId, resetEpoch, printedDirectiveNum } = req;
    if (typeof req.idempotencyKey !== 'string' || !/^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i.test(req.idempotencyKey)
      || !Number.isSafeInteger(resetEpoch) || resetEpoch < 1
      || typeof missionId !== 'string' || !missionId || missionId.includes('\x00')
      || (printedDirectiveNum !== undefined && (!Number.isInteger(printedDirectiveNum) || printedDirectiveNum < 1 || printedDirectiveNum > 100000))) {
      throw new PartyInputError('invalid_deal');
    }
    const idempotencyKey = req.idempotencyKey.toLowerCase();

    return this.mutate(async (tx, row) => {
      if (resetEpoch < row.reset_epoch) {
        return { status: 200, body: { discarded: true, reason: 'stale_epoch', state: await kioskSnapshot(tx, row) } };
      }
      if (resetEpoch > row.reset_epoch) return { status: 409, error: 'future_epoch' };

      const { rows: [existing] } = await tx.query<{ directive_num: number }>(
        'SELECT directive_num FROM dealt_log WHERE idempotency_key = $1', [idempotencyKey],
      );
      if (existing) {
        return { status: 200, body: { duplicate: true, directiveNum: existing.directive_num, state: await kioskSnapshot(tx, row) } };
      }
      const { rows: [mission] } = await tx.query<{ text: string }>('SELECT text FROM missions WHERE id = $1', [missionId]);
      if (!mission) return { status: 404, error: 'mission_not_found' };

      const directiveNum = row.next_directive_num;
      await tx.query(
        `INSERT INTO dealt_log (idempotency_key, reset_epoch, directive_num, printed_directive_num, mission_id, mission_text)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [idempotencyKey, row.reset_epoch, directiveNum, printedDirectiveNum ?? null, missionId, mission.text],
      );
      await tx.query(`UPDATE missions SET in_deck = false, queue_order = NULL WHERE id = $1 AND ${activeMissions}`, [missionId]);
      await tx.query(
        `UPDATE missions SET in_deck = true, queue_order = NULL WHERE ${activeMissions}
         AND NOT EXISTS (SELECT 1 FROM missions WHERE ${activeMissions} AND in_deck = true)`,
      );
      const { rows: [updated] } = await tx.query<PartyRow>(
        `UPDATE party_state SET next_directive_num = next_directive_num + 1, version = version + 1, updated_at = now()
         WHERE id = 'default' RETURNING *`,
      );
      return { status: 200, body: { directiveNum, state: await kioskSnapshot(tx, updated) } };
    });
  }

  reshuffleDeck(): Promise<HostSnapshot> {
    return this.mutate(async (tx) => {
      await reshuffle(tx);
      return hostSnapshot(tx, await bumpVersion(tx));
    });
  }

  resetParty(): Promise<HostSnapshot> {
    return this.mutate(async (tx) => {
      await restoreDefaultMissions(tx);
      await tx.query(
        `UPDATE missions SET deleted_at = now(), enabled = false, in_deck = false, queue_order = NULL
         WHERE NOT is_default AND deleted_at IS NULL`,
      );
      await tx.query('DELETE FROM dealt_log');
      await tx.query("UPDATE party_state SET reset_epoch = reset_epoch + 1, next_directive_num = 1 WHERE id = 'default'");
      return hostSnapshot(tx, await bumpVersion(tx));
    });
  }

  async updateSettings(patch: SettingsPatch): Promise<HostSnapshot> {
    const { cooldownSeconds, theme } = patch;
    if (cooldownSeconds === undefined && theme === undefined) {
      throw new PartyInputError('invalid_settings');
    }
    if (cooldownSeconds !== undefined && (!Number.isInteger(cooldownSeconds) || cooldownSeconds < 0 || cooldownSeconds > 30)) {
      throw new PartyInputError('invalid_cooldown');
    }
    if (theme !== undefined && !isThemeId(theme)) {
      throw new PartyInputError('invalid_theme');
    }
    return this.mutate(async (tx) => {
      await tx.query(
        `UPDATE party_state
         SET cooldown_seconds = COALESCE($1::int, cooldown_seconds),
             theme = COALESCE($2::text, theme)
         WHERE id = 'default'`,
        [cooldownSeconds ?? null, theme ?? null],
      );
      return hostSnapshot(tx, await bumpVersion(tx));
    });
  }

  updatePrinterStatus(input: Partial<PrinterTelemetry>): Promise<PrinterTelemetry> {
    return this.mutate(async (tx, row) => {
      const status: PrinterTelemetry = {
        ...emptyTelemetry, ...row.printer_status, updatedAt: new Date().toISOString(),
      };
      if (input.connected !== undefined) status.connected = input.connected;
      if (input.battery !== undefined) {
        status.battery = input.battery === null ? null : Math.max(0, Math.min(100, input.battery));
      }
      if (input.name !== undefined) status.name = input.name === null ? null : [...stripControls(input.name)].slice(0, 64).join('');
      if (input.firmware !== undefined) status.firmware = input.firmware === null ? null : [...stripControls(input.firmware)].slice(0, 64).join('');
      await tx.query("UPDATE party_state SET printer_status = $1, updated_at = now() WHERE id = 'default'", [JSON.stringify(status)]);
      return status;
    });
  }
}
