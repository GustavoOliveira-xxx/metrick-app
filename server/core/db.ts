import pg from 'pg';
import { config } from './config.js';
import { ApiError } from './errors.js';

// NUMERIC como string (precisão decimal preservada); BIGINT como número (ids pequenos)
pg.types.setTypeParser(20, (v) => Number(v));
pg.types.setTypeParser(1082, (v) => v); // DATE como 'AAAA-MM-DD'

let pool: pg.Pool | null = null;

export function db(): pg.Pool {
  if (!config.databaseUrl) throw ApiError.unavailable('DATABASE_NOT_CONFIGURED', 'Banco de dados não configurado.');
  if (!pool) {
    const local = /localhost|127\.0\.0\.1/.test(config.databaseUrl);
    pool = new pg.Pool({
      connectionString: config.databaseUrl,
      max: 4,
      idleTimeoutMillis: 10_000,
      connectionTimeoutMillis: 10_000,
      ssl: local ? undefined : { rejectUnauthorized: true },
    });
    pool.on('error', (e) => console.error('Falha no pool do banco', e.message));
  }
  return pool;
}

export function hasDb() {
  return !!config.databaseUrl;
}

export async function q<T = any>(sql: string, params: unknown[] = []): Promise<T[]> {
  const r = await db().query(sql, params as any[]);
  return r.rows as T[];
}

export async function one<T = any>(sql: string, params: unknown[] = []): Promise<T | undefined> {
  return (await q<T>(sql, params))[0];
}

export async function tx<T>(fn: (c: pg.PoolClient) => Promise<T>): Promise<T> {
  const c = await db().connect();
  try {
    await c.query('BEGIN');
    const r = await fn(c);
    await c.query('COMMIT');
    return r;
  } catch (e) {
    await c.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    c.release();
  }
}
