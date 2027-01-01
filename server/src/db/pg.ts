// server/src/db/pg.ts
import { Pool, PoolClient, PoolConfig, QueryResult, QueryResultRow } from 'pg';

export type DatabaseBackend = 'json' | 'postgres';

export interface PgHealthStatus {
  ok: boolean;
  backend: DatabaseBackend;
  initialized: boolean;
  latencyMs?: number;
  error?: string;
}

export interface PgPoolDependencies {
  createPool?: (config: PoolConfig) => Pool;
}

/**
 * Verified backend authentication context.
 * Must be populated strictly from server-verified auth (Firebase ID token / verified JWT),
 * NEVER from untrusted client-supplied headers or body fields.
 */
export interface VerifiedDbContext {
  userId?: string | null;
  gymId?: string | null;
}

/**
 * Narrowly scoped query interface passed into `withDbContext` callbacks.
 * Never exposes raw `Pool` or `PoolClient` (such as `release()` or unscoped connection state).
 */
export interface ScopedDbClient {
  query: <T extends QueryResultRow = QueryResultRow>(
    text: string,
    params?: unknown[]
  ) => Promise<QueryResult<T>>;
}

let poolInstance: Pool | null = null;
let poolInitializing = false;

/**
 * Returns the configured database backend.
 * Defaults strictly to 'json' so existing JSON persistence remains active until explicitly switched.
 */
export function getActiveBackend(): DatabaseBackend {
  const raw = (process.env.DB_BACKEND || 'json').trim().toLowerCase();
  return raw === 'postgres' ? 'postgres' : 'json';
}

/**
 * Builds SSL configuration for PostgreSQL connections.
 * In production, certificate validation (rejectUnauthorized: true) is strictly enforced.
 */
export function buildPgSslConfig(): boolean | { rejectUnauthorized: boolean; ca?: string } {
  const isProd = process.env.NODE_ENV === 'production';
  const sslMode = (process.env.PG_SSL_MODE || '').trim().toLowerCase();

  if (!isProd && sslMode === 'disable') {
    return false;
  }

  // Never allow rejectUnauthorized: false in production
  const rejectUnauthorized = isProd ? true : process.env.PG_SSL_REJECT_UNAUTHORIZED !== 'false';
  const ca = process.env.PG_SSL_CA?.trim() || undefined;

  return ca ? { rejectUnauthorized, ca } : { rejectUnauthorized };
}

/**
 * Validates and builds the pg.PoolConfig from backend environment variables.
 * Uses RUNTIME_DATABASE_URL strictly and never falls back to DATABASE_URL.
 * Never logs or exposes credentials or connection strings.
 */
export function buildPgPoolConfig(): PoolConfig {
  const connectionString = process.env.RUNTIME_DATABASE_URL?.trim();
  if (!connectionString) {
    throw new Error('PostgreSQL configuration error: RUNTIME_DATABASE_URL environment variable is required.');
  }

  const max = Number(process.env.PG_POOL_MAX) || 10;
  const idleTimeoutMillis = Number(process.env.PG_IDLE_TIMEOUT_MS) || 30_000;
  const connectionTimeoutMillis = Number(process.env.PG_CONNECTION_TIMEOUT_MS) || 5_000;
  const statementTimeoutMs = Number(process.env.PG_STATEMENT_TIMEOUT_MS) || 15_000;

  return {
    connectionString,
    max: Math.max(1, max),
    idleTimeoutMillis: Math.max(1_000, idleTimeoutMillis),
    connectionTimeoutMillis: Math.max(500, connectionTimeoutMillis),
    statement_timeout: Math.max(1_000, statementTimeoutMs),
    allowExitOnIdle: process.env.NODE_ENV === 'test',
    ssl: buildPgSslConfig()
  };
}

/**
 * Explicitly initializes the singleton pg.Pool.
 * Prevents duplicate pool initialization and does not auto-connect while JSON is active.
 */
export function initPgPool(deps?: PgPoolDependencies): Pool {
  if (poolInstance) {
    return poolInstance;
  }
  if (poolInitializing) {
    throw new Error('PostgreSQL pool initialization is already in progress.');
  }

  poolInitializing = true;
  try {
    const config = buildPgPoolConfig();
    const factory = deps?.createPool ?? ((cfg: PoolConfig) => new Pool(cfg));
    const pool = factory(config);

    pool.on('error', (err: Error) => {
      // Log only sanitized error message; never log connection strings or credentials
      console.error('[PG POOL] Unexpected idle client error:', err?.message || 'Unknown error');
    });

    poolInstance = pool;
    return poolInstance;
  } finally {
    poolInitializing = false;
  }
}

export function isPgPoolInitialized(): boolean {
  return poolInstance !== null;
}

function requirePgPool(): Pool {
  if (!poolInstance) {
    throw new Error('PostgreSQL pool has not been initialized. Call initPgPool() first.');
  }
  return poolInstance;
}

/**
 * Executes a repository operation inside an explicit PostgreSQL transaction
 * (`BEGIN` / `COMMIT` / `ROLLBACK`) with transaction-local RLS context
 * (`set_config(..., true)`).
 *
 * Security & Pooler Guarantees:
 * - Unscoped arbitrary `pgQuery` and raw `PoolClient` are NOT exported.
 * - Uses `set_config(..., true)` (transaction-local), NEVER session-level `SET`.
 * - Context is applied on the exact same transaction client as the subsequent queries.
 * - Automatic rollback on failure and guaranteed `client.release()` in `finally`.
 */
export async function withDbContext<T>(
  context: VerifiedDbContext,
  fn: (db: ScopedDbClient) => Promise<T>
): Promise<T> {
  if (!context || typeof context !== 'object') {
    throw new Error('VerifiedDbContext is required for PostgreSQL query execution.');
  }

  const pool = requirePgPool();
  const client: PoolClient = await pool.connect();
  const userId = context.userId ?? '';
  const gymId = context.gymId ?? '';

  try {
    await client.query('BEGIN');
    await client.query(
      "SELECT set_config('app.current_user_id', $1, true), set_config('app.current_gym_id', $2, true)",
      [userId, gymId]
    );

    const scopedClient: ScopedDbClient = {
      query: <R extends QueryResultRow = QueryResultRow>(text: string, params?: unknown[]) =>
        client.query<R>(text, params)
    };

    const result = await fn(scopedClient);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    try {
      await client.query('ROLLBACK');
    } catch (rollbackErr: any) {
      console.error('[PG TX] Rollback failed:', rollbackErr?.message || 'Unknown error');
    }
    throw err;
  } finally {
    client.release();
  }
}

/**
 * Performs a safe, hardcoded connectivity check (`SELECT 1`) against PostgreSQL
 * without exposing secrets or arbitrary query execution.
 */
export async function checkPgHealth(): Promise<PgHealthStatus> {
  const backend = getActiveBackend();
  if (!poolInstance) {
    return {
      ok: backend === 'json',
      backend,
      initialized: false
    };
  }

  const start = Date.now();
  try {
    await poolInstance.query('SELECT 1');
    return {
      ok: true,
      backend,
      initialized: true,
      latencyMs: Date.now() - start
    };
  } catch (err: any) {
    return {
      ok: false,
      backend,
      initialized: true,
      latencyMs: Date.now() - start,
      error: err?.message || 'PostgreSQL health check failed'
    };
  }
}

/**
 * Returns the internal pool instance for use by the outbox worker ONLY.
 * This export is intentionally narrow — do not use it in repositories.
 * Repositories must use withDbContext() exclusively.
 */
export function _getPoolForWorker(): Pool | null {
  return poolInstance;
}

/**
 * Gracefully shuts down the PostgreSQL pool if initialized. Safe no-op when JSON is active.
 */
export async function closePgPool(): Promise<void> {
  if (!poolInstance) {
    return;
  }
  const pool = poolInstance;
  poolInstance = null;
  await pool.end();
}
