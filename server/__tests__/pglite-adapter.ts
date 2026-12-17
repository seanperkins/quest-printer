import { PGlite } from '@electric-sql/pglite';
import type { Database, QueryExecutor, QueryResult } from '../db';

export function createTestDatabase(): Database & { close(): Promise<void> } {
  const pg = new PGlite();

  return {
    async query<T>(text: string, params?: unknown[]): Promise<QueryResult<T>> {
      const { rows, affectedRows } = await pg.query<T>(text, params);
      return { rows, rowCount: affectedRows || rows.length };
    },
    withTransaction(fn) {
      return pg.transaction((transaction) => {
        const tx: QueryExecutor = {
          async query<T>(text: string, params?: unknown[]): Promise<QueryResult<T>> {
            const { rows, affectedRows } = await transaction.query<T>(text, params);
            return { rows, rowCount: affectedRows || rows.length };
          },
        };
        return fn(tx);
      });
    },
    close: () => pg.close(),
  };
}
