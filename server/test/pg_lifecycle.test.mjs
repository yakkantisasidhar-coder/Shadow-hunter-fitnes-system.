// server/test/pg_lifecycle.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createGracefulShutdown,
  getHealthHttpResponse,
  initializeBackendOnStartup,
  sanitizePgErrorMessage
} from '../dist/db/lifecycle.js';
import { closePgPool, isPgPoolInitialized } from '../dist/db/pg.js';

function createMockPool({ failSelect1 = false } = {}) {
  let ended = false;
  return {
    on() {},
    async connect() {
      throw new Error('Not expected in lifecycle test');
    },
    async query(sql) {
      if (failSelect1 && sql === 'SELECT 1') {
        throw new Error('connect ECONNREFUSED postgres://admin:supersecret@db.example.com:5432/postgres');
      }
      return { rows: [{ '?column?': 1 }], rowCount: 1 };
    },
    async end() {
      ended = true;
    },
    _ended: () => ended
  };
}

test('LIFECYCLE-1 (MOCKED). JSON backend startup preserves default behavior and does not initialize PG pool', async () => {
  await closePgPool();
  const prevBackend = process.env.DB_BACKEND;
  delete process.env.DB_BACKEND;

  let workerStarted = false;
  try {
    const res = await initializeBackendOnStartup({
      poolDeps: { createPool: () => createMockPool() },
      startWorker: () => {
        workerStarted = true;
        return { stop: async () => {} };
      }
    });
    assert.equal(res.backend, 'json');
    assert.equal(res.pgInitialized, false);
    assert.equal(res.outboxWorker, null);
    assert.equal(isPgPoolInitialized(), false);
    assert.equal(workerStarted, false);
  } finally {
    if (prevBackend === undefined) delete process.env.DB_BACKEND;
    else process.env.DB_BACKEND = prevBackend;
    await closePgPool();
  }
});

test('LIFECYCLE-2 (MOCKED). PostgreSQL startup initializes pool, verifies health, and starts outbox worker', async () => {
  await closePgPool();
  const prevBackend = process.env.DB_BACKEND;
  const prevUrl = process.env.RUNTIME_DATABASE_URL;
  process.env.DB_BACKEND = 'postgres';
  process.env.RUNTIME_DATABASE_URL = 'postgresql://shadow_app_runtime:secret@localhost:5432/postgres';

  const mockPool = createMockPool();
  let workerPool = null;
  const fakeWorker = { stop: async () => {} };

  try {
    const res = await initializeBackendOnStartup({
      poolDeps: { createPool: () => mockPool },
      startWorker: (pool) => {
        workerPool = pool;
        return fakeWorker;
      }
    });

    assert.equal(res.backend, 'postgres');
    assert.equal(res.pgInitialized, true);
    assert.equal(res.outboxWorker, fakeWorker);
    assert.equal(workerPool, mockPool);
    assert.equal(isPgPoolInitialized(), true);
  } finally {
    if (prevBackend === undefined) delete process.env.DB_BACKEND;
    else process.env.DB_BACKEND = prevBackend;
    if (prevUrl === undefined) delete process.env.RUNTIME_DATABASE_URL;
    else process.env.RUNTIME_DATABASE_URL = prevUrl;
    await closePgPool();
  }
});

test('LIFECYCLE-3 (MOCKED). PostgreSQL startup failure fails fast without JSON fallback and redacts credentials', async () => {
  await closePgPool();
  const prevBackend = process.env.DB_BACKEND;
  const prevUrl = process.env.RUNTIME_DATABASE_URL;
  process.env.DB_BACKEND = 'postgres';
  process.env.RUNTIME_DATABASE_URL = 'postgresql://shadow_app_runtime:topsecret@localhost:5432/postgres';

  const failingPool = createMockPool({ failSelect1: true });
  let workerStarted = false;

  try {
    await assert.rejects(
      () =>
        initializeBackendOnStartup({
          poolDeps: { createPool: () => failingPool },
          startWorker: () => {
            workerStarted = true;
            return { stop: async () => {} };
          }
        }),
      (err) => {
        assert.match(err.message, /PostgreSQL startup initialization failed/);
        assert.equal(err.message.includes('supersecret'), false);
        assert.equal(err.message.includes('topsecret'), false);
        return true;
      }
    );
    assert.equal(isPgPoolInitialized(), false);
    assert.equal(failingPool._ended(), true);
    assert.equal(workerStarted, false);
  } finally {
    if (prevBackend === undefined) delete process.env.DB_BACKEND;
    else process.env.DB_BACKEND = prevBackend;
    if (prevUrl === undefined) delete process.env.RUNTIME_DATABASE_URL;
    else process.env.RUNTIME_DATABASE_URL = prevUrl;
    await closePgPool();
  }
});

test('LIFECYCLE-4 (MOCKED). Health endpoint reports JSON operational, PG operational (200), and PG unhealthy (503)', async () => {
  await closePgPool();
  const prevBackend = process.env.DB_BACKEND;
  const prevUrl = process.env.RUNTIME_DATABASE_URL;

  try {
    delete process.env.DB_BACKEND;
    const jsonHealth = await getHealthHttpResponse();
    assert.equal(jsonHealth.statusCode, 200);
    assert.equal(jsonHealth.body.status, 'operational');
    assert.equal(jsonHealth.body.system, 'SHADOW HUNTER FITNESS SYSTEM API');
    assert.equal(jsonHealth.body.database.backend, 'json');
    assert.equal(jsonHealth.body.database.ok, true);
    assert.equal(jsonHealth.body.database.initialized, false);

    process.env.DB_BACKEND = 'postgres';
    process.env.RUNTIME_DATABASE_URL = 'postgresql://shadow_app_runtime:secret@localhost:5432/postgres';
    await initializeBackendOnStartup({
      poolDeps: { createPool: () => createMockPool() },
      startWorker: () => ({ stop: async () => {} })
    });
    const pgHealthy = await getHealthHttpResponse();
    assert.equal(pgHealthy.statusCode, 200);
    assert.equal(pgHealthy.body.status, 'operational');
    assert.equal(pgHealthy.body.database.backend, 'postgres');
    assert.equal(pgHealthy.body.database.ok, true);
    assert.equal(pgHealthy.body.database.initialized, true);

    await closePgPool();
    const pgUnhealthy = await getHealthHttpResponse();
    assert.equal(pgUnhealthy.statusCode, 503);
    assert.equal(pgUnhealthy.body.status, 'unhealthy');
    assert.equal(pgUnhealthy.body.database.backend, 'postgres');
    assert.equal(pgUnhealthy.body.database.ok, false);
    assert.equal(pgUnhealthy.body.database.error, 'PostgreSQL backend is unavailable');
  } finally {
    if (prevBackend === undefined) delete process.env.DB_BACKEND;
    else process.env.DB_BACKEND = prevBackend;
    if (prevUrl === undefined) delete process.env.RUNTIME_DATABASE_URL;
    else process.env.RUNTIME_DATABASE_URL = prevUrl;
    await closePgPool();
  }
});

test('LIFECYCLE-5 (MOCKED). Graceful shutdown stops worker, closes pool, closes server, and ignores duplicate signals', async () => {
  const order = [];
  let workerStopCount = 0;
  let poolCloseCount = 0;
  let serverCloseCount = 0;
  let exitCode = null;
  let worker = {
    stop: async () => {
      workerStopCount++;
      order.push('worker');
    }
  };

  const shutdown = createGracefulShutdown({
    getOutboxWorker: () => worker,
    clearOutboxWorker: () => {
      worker = null;
    },
    closePool: async () => {
      poolCloseCount++;
      order.push('pool');
    },
    closeServer: async () => {
      serverCloseCount++;
      order.push('server');
    },
    onExit: (code) => {
      exitCode = code;
    }
  });

  await Promise.all([shutdown('SIGTERM'), shutdown('SIGINT')]);
  await shutdown('SIGTERM');

  assert.deepEqual(order, ['worker', 'pool', 'server']);
  assert.equal(workerStopCount, 1);
  assert.equal(poolCloseCount, 1);
  assert.equal(serverCloseCount, 1);
  assert.equal(exitCode, 0);
  assert.equal(
    sanitizePgErrorMessage(new Error('failed postgresql://user:pass@host:5432/db')),
    'failed [REDACTED_DATABASE_URL]'
  );
});

test('LIFECYCLE-6 (MOCKED). DATABASE_URL alone is rejected when DB_BACKEND=postgres (no fallback)', async () => {
  await closePgPool();
  const prevBackend = process.env.DB_BACKEND;
  const prevRuntimeUrl = process.env.RUNTIME_DATABASE_URL;
  const prevAdminUrl = process.env.DATABASE_URL;
  process.env.DB_BACKEND = 'postgres';
  delete process.env.RUNTIME_DATABASE_URL;
  process.env.DATABASE_URL = 'postgresql://postgres:admin@localhost:5432/postgres';

  try {
    await assert.rejects(
      () => initializeBackendOnStartup({ poolDeps: { createPool: () => createMockPool() } }),
      /RUNTIME_DATABASE_URL environment variable is required/
    );
    assert.equal(isPgPoolInitialized(), false);
  } finally {
    if (prevBackend === undefined) delete process.env.DB_BACKEND;
    else process.env.DB_BACKEND = prevBackend;
    if (prevRuntimeUrl === undefined) delete process.env.RUNTIME_DATABASE_URL;
    else process.env.RUNTIME_DATABASE_URL = prevRuntimeUrl;
    if (prevAdminUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = prevAdminUrl;
    await closePgPool();
  }
});
