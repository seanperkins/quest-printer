import { Client, neonConfig } from '@neondatabase/serverless';
import WebSocket from 'ws';
import { DEFAULT_MISSIONS } from '../shared/default-missions';
import { BOOTSTRAP_LOCK_KEY, SCHEMA_DDL } from './schema';

export type QueryResult<T = Record<string, unknown>> = { rows: T[]; rowCount: number };

export interface QueryExecutor {
  query<T = Record<string, unknown>>(text: string, params?: unknown[]): Promise<QueryResult<T>>;
}

export interface Database extends QueryExecutor {
  withTransaction<T>(fn: (tx: QueryExecutor) => Promise<T>): Promise<T>;
}

export function createNeonDatabase(connectionString: string): Database {
  if (typeof globalThis.WebSocket === 'undefined') neonConfig.webSocketConstructor = WebSocket;

  async function withClient<T>(fn: (client: Client) => Promise<T>): Promise<T> {
    const client = new Client(connectionString);
    await client.connect();
    try {
      return await fn(client);
    } finally {
      await Promise.race([
        client.end().catch(() => {}),
        new Promise<void>((resolve) => setTimeout(resolve, 2000)),
      ]);
    }
  }

  function executor(client: Client): QueryExecutor {
    return {
      async query<T>(text: string, params?: unknown[]): Promise<QueryResult<T>> {
        const { rows, rowCount } = await client.query(text, params);
        return { rows: rows as T[], rowCount: rowCount ?? rows.length };
      },
    };
  }

  return {
    query: (text, params) => withClient((client) => executor(client).query(text, params)),
    withTransaction: (fn) => withClient(async (client) => {
      await client.query('BEGIN');
      try {
        const result = await fn(executor(client));
        await client.query('COMMIT');
        return result;
      } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        throw error;
      }
    }),
  };
}

export async function restoreDefaultMissions(tx: QueryExecutor): Promise<void> {
  await tx.query(
    `INSERT INTO missions (id, text, is_default)
     SELECT id, text, true FROM unnest($1::text[], $2::text[]) AS seed(id, text)
     ON CONFLICT (id) DO UPDATE SET text = excluded.text, is_default = true,
       enabled = true, in_deck = true, queue_order = NULL, deleted_at = NULL`,
    [DEFAULT_MISSIONS.map(({ id }) => id), DEFAULT_MISSIONS.map(({ text }) => text)],
  );
}

let bootstrapPromise: Promise<void> | null = null;

export function ensureBootstrapped(db: Database): Promise<void> {
  bootstrapPromise ??= db.withTransaction(async (tx) => {
    await tx.query('SELECT pg_advisory_xact_lock($1::bigint)', [BOOTSTRAP_LOCK_KEY]);
    for (const statement of SCHEMA_DDL.split(';').map((part) => part.trim()).filter(Boolean)) {
      await tx.query(statement);
    }
    const { rows } = await tx.query("INSERT INTO party_state (id) VALUES ('default') ON CONFLICT (id) DO NOTHING RETURNING id");
    if (rows.length) await restoreDefaultMissions(tx);
  }).catch((error: unknown) => {
    bootstrapPromise = null;
    throw error;
  });
  return bootstrapPromise;
}

export function resetBootstrapCacheForTests(): void {
  bootstrapPromise = null;
}
