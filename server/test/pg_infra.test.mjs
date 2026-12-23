// server/test/pg_infra.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import * as pgModule from '../dist/db/pg.js';
import { withDbContext } from '../dist/db/context.js';
import { asyncHandler } from '../dist/utils/asyncHandler.js';

const {
  getActiveBackend,
  buildPgSslConfig,
  buildPgPoolConfig,
  initPgPool,
  isPgPoolInitialized,
  checkPgHealth,
  closePgPool
} = pgModule;

function createMockPool({ failQuery = false } = {}) {
  const queries = [];
  let releasedCount = 0;
  let ended = false;
  let connectCount = 0;

  const mockClient = {
    async query(sql, params) {
      queries.push({ sql, params });
      if (failQuery && sql !== 'BEGIN' && sql !== 'ROLLBACK' && !sql.includes('set_config')) {
        throw new Error('Simulated query error');
      }
      return { rows: [{ ok: 1 }], rowCount: 1 };
    },
    release() {
      releasedCount++;
    }
  };

  const mockPool = {
    on() {},
    async connect() {
      connectCount++;
      return mockClient;
    },
    async query(sql, params) {
      queries.push({ sql, params });
      if (failQuery) throw new Error('Simulated pool query error');
      return { rows: [{ ok: 1 }], rowCount: 1 };
    },
    async end() {
      ended = true;
    },
    _state: () => ({ queries, releasedCount, ended, connectCount })
  };

  return mockPool;
}

test('unscoped pgQuery and raw withPgTransaction are NOT exported from pg.ts', () => {
  assert.equal('pgQuery' in pgModule, false);
  assert.equal('withPgTransaction' in pgModule, false);
});

test('getActiveBackend defaults strictly to json', () => {
  const prev = process.env.DB_BACKEND;
  delete process.env.DB_BACKEND;
  assert.equal(getActiveBackend(), 'json');
  process.env.DB_BACKEND = 'postgres';
  assert.equal(getActiveBackend(), 'postgres');
  if (prev === undefined) delete process.env.DB_BACKEND;
  else process.env.DB_BACKEND = prev;
});

test('buildPgSslConfig enforces rejectUnauthorized: true in production', () => {
  const prevEnv = process.env.NODE_ENV;
  const prevReject = process.env.PG_SSL_REJECT_UNAUTHORIZED;
  const prevMode = process.env.PG_SSL_MODE;

  process.env.NODE_ENV = 'production';
  process.env.PG_SSL_REJECT_UNAUTHORIZED = 'false';
  process.env.PG_SSL_MODE = 'disable';
  assert.deepEqual(buildPgSslConfig(), { rejectUnauthorized: true });

  process.env.NODE_ENV = 'development';
  delete process.env.PG_SSL_MODE;
  process.env.PG_SSL_REJECT_UNAUTHORIZED = 'true';
  assert.deepEqual(buildPgSslConfig(), { rejectUnauthorized: true });

  if (prevEnv === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = prevEnv;
  if (prevReject === undefined) delete process.env.PG_SSL_REJECT_UNAUTHORIZED; else process.env.PG_SSL_REJECT_UNAUTHORIZED = prevReject;
  if (prevMode === undefined) delete process.env.PG_SSL_MODE; else process.env.PG_SSL_MODE = prevMode;
});

test('initPgPool requires RUNTIME_DATABASE_URL (no DATABASE_URL fallback) and prevents duplicate initialization', async () => {
  await closePgPool();
  const prevRuntimeUrl = process.env.RUNTIME_DATABASE_URL;
  const prevAdminUrl = process.env.DATABASE_URL;
  delete process.env.RUNTIME_DATABASE_URL;
  process.env.DATABASE_URL = 'postgresql://postgres:admin@localhost:5432/admindb';

  try {
    assert.throws(() => buildPgPoolConfig(), /RUNTIME_DATABASE_URL environment variable is required/);
    assert.throws(() => initPgPool({ createPool: () => createMockPool() }), /RUNTIME_DATABASE_URL/);
    assert.equal(isPgPoolInitialized(), false);

    process.env.RUNTIME_DATABASE_URL = 'postgresql://shadow_app_runtime:pass@localhost:5432/testdb';
    const cfg = buildPgPoolConfig();
    assert.equal(cfg.connectionString, process.env.RUNTIME_DATABASE_URL);
    assert.equal(cfg.max, 10);
    assert.equal(cfg.idleTimeoutMillis, 30_000);
    assert.equal(cfg.connectionTimeoutMillis, 5_000);

    let factoryCalls = 0;
    const mockPool = createMockPool();
    const p1 = initPgPool({ createPool: () => { factoryCalls++; return mockPool; } });
    const p2 = initPgPool({ createPool: () => { factoryCalls++; return createMockPool(); } });
    assert.equal(p1, p2);
    assert.equal(factoryCalls, 1);
    assert.equal(isPgPoolInitialized(), true);

    await closePgPool();
    assert.equal(mockPool._state().ended, true);
    assert.equal(isPgPoolInitialized(), false);
  } finally {
    if (prevRuntimeUrl === undefined) delete process.env.RUNTIME_DATABASE_URL; else process.env.RUNTIME_DATABASE_URL = prevRuntimeUrl;
    if (prevAdminUrl === undefined) delete process.env.DATABASE_URL; else process.env.DATABASE_URL = prevAdminUrl;
  }
});

test('checkPgHealth executes only SELECT 1 when initialized and returns ok: true when JSON is active', async () => {
  await closePgPool();
  const prevBackend = process.env.DB_BACKEND;
  delete process.env.DB_BACKEND;
  const uninitHealth = await checkPgHealth();
  assert.equal(uninitHealth.ok, true);
  assert.equal(uninitHealth.backend, 'json');
  assert.equal(uninitHealth.initialized, false);

  const prevUrl = process.env.RUNTIME_DATABASE_URL;
  process.env.RUNTIME_DATABASE_URL = 'postgresql://shadow_app_runtime:pass@localhost:5432/testdb';
  const mockPool = createMockPool();
  initPgPool({ createPool: () => mockPool });
  const initHealth = await checkPgHealth();
  assert.equal(initHealth.ok, true);
  assert.equal(initHealth.initialized, true);
  assert.deepEqual(mockPool._state().queries.map(q => q.sql), ['SELECT 1']);

  await closePgPool();
  if (prevUrl === undefined) delete process.env.RUNTIME_DATABASE_URL; else process.env.RUNTIME_DATABASE_URL = prevUrl;
  if (prevBackend !== undefined) process.env.DB_BACKEND = prevBackend;
});

test('withDbContext requires context object and pool initialization', async () => {
  await closePgPool();
  await assert.rejects(() => withDbContext(null, async () => {}), /VerifiedDbContext is required/);
  await assert.rejects(() => withDbContext({ userId: 'u1' }, async () => {}), /PostgreSQL pool has not been initialized/);
});

test('withDbContext sets transaction-local RLS context, commits on success, and releases client', async () => {
  await closePgPool();
  const prevUrl = process.env.RUNTIME_DATABASE_URL;
  process.env.RUNTIME_DATABASE_URL = 'postgresql://shadow_app_runtime:pass@localhost:5432/testdb';
  const mockPool = createMockPool();
  initPgPool({ createPool: () => mockPool });

  const res = await withDbContext({ userId: 'user-123', gymId: 'gym-apex-1' }, async (db) => {
    assert.equal('release' in db, false);
    await db.query('SELECT * FROM gym_members WHERE gym_id = $1', ['gym-apex-1']);
    return 'ok';
  });

  assert.equal(res, 'ok');
  const state = mockPool._state();
  assert.equal(state.queries[0].sql, 'BEGIN');
  assert.match(state.queries[1].sql, /set_config\('app\.current_user_id', \$1, true\)/);
  assert.deepEqual(state.queries[1].params, ['user-123', 'gym-apex-1']);
  assert.equal(state.queries[2].sql, 'SELECT * FROM gym_members WHERE gym_id = $1');
  assert.equal(state.queries[3].sql, 'COMMIT');
  assert.equal(state.releasedCount, 1);

  await closePgPool();
  if (prevUrl === undefined) delete process.env.RUNTIME_DATABASE_URL; else process.env.RUNTIME_DATABASE_URL = prevUrl;
});

test('withDbContext rolls back on error and always releases client (no context leakage)', async () => {
  await closePgPool();
  const prevUrl = process.env.RUNTIME_DATABASE_URL;
  process.env.RUNTIME_DATABASE_URL = 'postgresql://shadow_app_runtime:pass@localhost:5432/testdb';
  const mockPoolFail = createMockPool({ failQuery: true });
  initPgPool({ createPool: () => mockPoolFail });

  await assert.rejects(
    () => withDbContext({ userId: 'user-123', gymId: 'gym-apex-1' }, async (db) => {
      await db.query('SELECT * FROM gym_members');
    }),
    /Simulated query error/
  );

  const failState = mockPoolFail._state();
  assert.equal(failState.queries[0].sql, 'BEGIN');
  assert.match(failState.queries[1].sql, /set_config\('app\.current_user_id', \$1, true\)/);
  assert.equal(failState.queries[failState.queries.length - 1].sql, 'ROLLBACK');
  assert.equal(failState.releasedCount, 1);

  await closePgPool();
  if (prevUrl === undefined) delete process.env.RUNTIME_DATABASE_URL; else process.env.RUNTIME_DATABASE_URL = prevUrl;
});

test('asyncHandler forwards rejected promises to Express next(err)', async () => {
  const err = new Error('Async route failure');
  const handler = asyncHandler(async () => {
    throw err;
  });

  let capturedErr = null;
  await new Promise((resolve) => {
    handler({}, {}, (e) => {
      capturedErr = e;
      resolve();
    });
  });

  assert.equal(capturedErr, err);
});
