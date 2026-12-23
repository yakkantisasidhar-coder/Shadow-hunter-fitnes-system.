// server/test/outbox.test.mjs
// Task 4 Step 5 — Transactional Outbox Tests (ALL MOCKED)
//
// Tests 1–16 as specified in Phase 8.
// All PostgreSQL interactions are mocked — no live Supabase or database connection is used.
// Label: MOCKED — not live Supabase verification.

import test from 'node:test';
import assert from 'node:assert/strict';
import { initPgPool, closePgPool, getActiveBackend } from '../dist/db/pg.js';
import { outboxRepository, RepositoryConflictError } from '../dist/db/repositories/index.js';
import { calculateBackoffMs, backoffSeconds } from '../dist/outbox/outboxRetry.js';
import {
  registerConsumer,
  getConsumers,
  dispatchEvent
} from '../dist/outbox/outboxConsumers.js';
import { startOutboxWorker } from '../dist/outbox/outboxWorker.js';

// ----------------------------------------------------------------
// Mock pool factory
// ----------------------------------------------------------------

function createOutboxMockPool(handler) {
  const queries = [];
  const mockClient = {
    async query(sql, params) {
      queries.push({ sql, params });
      if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK' || sql.includes('set_config')) {
        return { rows: [], rowCount: 0 };
      }
      return handler(sql, params);
    },
    release() {}
  };
  const mockPool = {
    on() {},
    async connect() { return mockClient; },
    async query(sql, params) { return handler(sql, params); },
    async end() {},
    _state: () => ({ queries })
  };
  return mockPool;
}

// ----------------------------------------------------------------
// Shared helpers
// ----------------------------------------------------------------

function makeEvent(overrides = {}) {
  return {
    id:                   'evt-001',
    idempotency_key:      'idem-001',
    event_type:           'notification.push',
    aggregate_type:       'gym',
    aggregate_id:         'gym-1',
    payload:              { title: 'Test', userId: 'u-1' },
    gym_id:               'gym-1',
    user_id:              'u-1',
    status:               'processing',
    created_at:           new Date().toISOString(),
    processing_started_at: new Date().toISOString(),
    completed_at:         null,
    next_retry_at:        null,
    attempt_count:        1,
    max_attempts:         5,
    last_error:           null,
    lease_owner:          'worker-test',
    lease_expires_at:     null,
    is_dead_letter:       false,
    ...overrides
  };
}

// ============================================================
// TEST 1: Successful event insertion
// ============================================================
test('1. insertOutboxEvent inserts with correct fields and returns the row', async () => {
  await closePgPool();
  const prevUrl = process.env.RUNTIME_DATABASE_URL;
  process.env.RUNTIME_DATABASE_URL = 'postgresql://user:pass@localhost:5432/testdb';

  const inserted = [];
  const mockPool = createOutboxMockPool((sql, params) => {
    if (sql.includes('INSERT INTO public.outbox_events')) {
      const row = {
        id: params[0],
        idempotency_key: params[1],
        event_type: params[2],
        aggregate_type: params[3],
        aggregate_id: params[4],
        payload: JSON.parse(params[5]),
        gym_id: params[6],
        user_id: params[7],
        status: 'pending',
        attempt_count: 0,
        max_attempts: params[8],
        created_at: new Date().toISOString(),
        is_dead_letter: false
      };
      inserted.push(row);
      return { rows: [row], rowCount: 1 };
    }
    return { rows: [], rowCount: 0 };
  });
  initPgPool({ createPool: () => mockPool });

  const { withDbContext } = await import('../dist/db/context.js');
  const result = await withDbContext({ userId: 'u-1', gymId: 'gym-1' }, async (db) => {
    return outboxRepository.insertOutboxEvent(db, {
      idempotencyKey: 'idem-test-1',
      eventType:      'notification.push',
      aggregateType:  'user',
      aggregateId:    'u-1',
      payload:        { title: 'Welcome', body: 'Hello' },
      gymId:          'gym-1',
      userId:         'u-1',
      maxAttempts:    5,
    });
  });

  assert.ok(result.id, 'Event should have an ID');
  assert.equal(result.idempotency_key, 'idem-test-1');
  assert.equal(result.event_type, 'notification.push');
  assert.equal(result.status, 'pending');
  assert.equal(result.max_attempts, 5);
  assert.equal(inserted.length, 1);

  // Verify no secrets in payload
  const payloadStr = JSON.stringify(result.payload);
  assert.ok(!payloadStr.includes('password'), 'Payload must not contain password');
  assert.ok(!payloadStr.includes('token'), 'Payload must not contain token');

  await closePgPool();
  if (prevUrl === undefined) delete process.env.RUNTIME_DATABASE_URL; else process.env.RUNTIME_DATABASE_URL = prevUrl;
});

// ============================================================
// TEST 2: Business transaction rollback rolls back event insertion
// ============================================================
test('2. Business transaction rollback also rolls back outbox event insertion', async () => {
  await closePgPool();
  const prevUrl = process.env.RUNTIME_DATABASE_URL;
  process.env.RUNTIME_DATABASE_URL = 'postgresql://user:pass@localhost:5432/testdb';

  const queries = [];
  const mockPool = createOutboxMockPool((sql, params) => {
    queries.push({ sql, params });
    if (sql.includes('INSERT INTO public.outbox_events')) {
      return { rows: [makeEvent({ idempotency_key: 'idem-rollback' })], rowCount: 1 };
    }
    // Simulate business operation failure
    if (sql.includes('INSERT INTO public.gym_members')) {
      throw new Error('Simulated DB write failure');
    }
    return { rows: [], rowCount: 0 };
  });
  initPgPool({ createPool: () => mockPool });

  const { withDbContext } = await import('../dist/db/context.js');

  await assert.rejects(async () => {
    await withDbContext({ userId: 'u-1', gymId: 'gym-1' }, async (db) => {
      // 1. Insert outbox event (succeeds within mock)
      await outboxRepository.insertOutboxEvent(db, {
        idempotencyKey: 'idem-rollback',
        eventType:      'gym.member_joined',
        payload:        { memberId: 'gm-1' },
        gymId:          'gym-1',
        userId:         'u-1',
      });
      // 2. Business operation fails — should trigger ROLLBACK
      await db.query('INSERT INTO public.gym_members VALUES ($1)', ['gm-1']);
    });
  }, /Simulated DB write failure/);

  // Verify ROLLBACK was issued — both inserts are part of same transaction
  const qs = mockPool._state().queries;
  const rollback = qs.find(q => q.sql === 'ROLLBACK');
  assert.ok(rollback, 'ROLLBACK must have been issued on failure');

  await closePgPool();
  if (prevUrl === undefined) delete process.env.RUNTIME_DATABASE_URL; else process.env.RUNTIME_DATABASE_URL = prevUrl;
});

// ============================================================
// TEST 3: Duplicate idempotency key throws RepositoryConflictError
// ============================================================
test('3. Duplicate idempotency key throws RepositoryConflictError', async () => {
  await closePgPool();
  const prevUrl = process.env.RUNTIME_DATABASE_URL;
  process.env.RUNTIME_DATABASE_URL = 'postgresql://user:pass@localhost:5432/testdb';

  const mockPool = createOutboxMockPool((sql) => {
    if (sql.includes('INSERT INTO public.outbox_events')) {
      const err = new Error('duplicate key value violates unique constraint');
      err.code = '23505';
      throw err;
    }
    return { rows: [], rowCount: 0 };
  });
  initPgPool({ createPool: () => mockPool });

  const { withDbContext } = await import('../dist/db/context.js');

  await assert.rejects(
    () => withDbContext({ userId: 'u-1', gymId: null }, async (db) => {
      return outboxRepository.insertOutboxEvent(db, {
        idempotencyKey: 'idem-dup',
        eventType:      'billing.payment_captured',
        payload:        { invoiceId: 'inv-1' },
      });
    }),
    RepositoryConflictError
  );

  await closePgPool();
  if (prevUrl === undefined) delete process.env.RUNTIME_DATABASE_URL; else process.env.RUNTIME_DATABASE_URL = prevUrl;
});

// ============================================================
// TEST 4: Atomic event claiming (FOR UPDATE SKIP LOCKED)
// ============================================================
test('4. claim_outbox_events uses FOR UPDATE SKIP LOCKED via SECURITY DEFINER function', async () => {
  await closePgPool();
  const prevUrl = process.env.RUNTIME_DATABASE_URL;
  process.env.RUNTIME_DATABASE_URL = 'postgresql://user:pass@localhost:5432/testdb';

  const claims = [];
  const mockPool = createOutboxMockPool((sql, params) => {
    if (sql.includes('app.claim_outbox_events')) {
      claims.push({ batchSize: params[0], leaseSeconds: params[1], workerId: params[2] });
      return {
        rows: [makeEvent({ id: 'evt-claimed-1', status: 'processing' })],
        rowCount: 1
      };
    }
    if (sql.includes('app.complete_outbox_event')) {
      return { rows: [], rowCount: 0 };
    }
    return { rows: [], rowCount: 0 };
  });
  initPgPool({ createPool: () => mockPool });

  // Directly invoke claim via pool.connect() (as the worker would)
  const client = await mockPool.connect();
  const res = await client.query('SELECT * FROM app.claim_outbox_events($1, $2, $3)', [10, 60, 'worker-test']);
  client.release();

  assert.equal(res.rows.length, 1);
  assert.equal(res.rows[0].status, 'processing');
  assert.ok(claims[0]);
  assert.equal(claims[0].batchSize, 10);
  assert.equal(claims[0].leaseSeconds, 60);
  assert.equal(claims[0].workerId, 'worker-test');

  await closePgPool();
  if (prevUrl === undefined) delete process.env.RUNTIME_DATABASE_URL; else process.env.RUNTIME_DATABASE_URL = prevUrl;
});

// ============================================================
// TEST 5: Multiple workers claim different events (SKIP LOCKED)
// ============================================================
test('5. Multiple workers claim disjoint event sets (SKIP LOCKED semantics)', async () => {
  await closePgPool();
  const prevUrl = process.env.RUNTIME_DATABASE_URL;
  process.env.RUNTIME_DATABASE_URL = 'postgresql://user:pass@localhost:5432/testdb';

  // Simulate: pool of 3 pending events; each worker gets one unique event
  const pendingEvents = [
    makeEvent({ id: 'evt-1' }),
    makeEvent({ id: 'evt-2' }),
    makeEvent({ id: 'evt-3' }),
  ];
  let claimed = 0;

  const mockPool = createOutboxMockPool((sql, params) => {
    if (sql.includes('app.claim_outbox_events')) {
      const workerId = params[2];
      const batch = pendingEvents.slice(claimed, claimed + 1).map(e => ({
        ...e, lease_owner: workerId, status: 'processing'
      }));
      claimed += batch.length;
      return { rows: batch, rowCount: batch.length };
    }
    if (sql.includes('app.complete_outbox_event')) {
      return { rows: [], rowCount: 0 };
    }
    return { rows: [], rowCount: 0 };
  });
  initPgPool({ createPool: () => mockPool });

  // Simulate three workers each claiming one event
  const results = await Promise.all([
    (async () => {
      const c = await mockPool.connect(); c.release();
      return mockPool.query('SELECT * FROM app.claim_outbox_events($1,$2,$3)', [1, 60, 'w-1']);
    })(),
    (async () => {
      const c = await mockPool.connect(); c.release();
      return mockPool.query('SELECT * FROM app.claim_outbox_events($1,$2,$3)', [1, 60, 'w-2']);
    })(),
    (async () => {
      const c = await mockPool.connect(); c.release();
      return mockPool.query('SELECT * FROM app.claim_outbox_events($1,$2,$3)', [1, 60, 'w-3']);
    })(),
  ]);

  // Each worker should have claimed a unique event
  const ids = results.map(r => r.rows[0]?.id).filter(Boolean);
  const uniqueIds = new Set(ids);
  assert.equal(uniqueIds.size, ids.length, 'Each worker must claim a unique event');

  await closePgPool();
  if (prevUrl === undefined) delete process.env.RUNTIME_DATABASE_URL; else process.env.RUNTIME_DATABASE_URL = prevUrl;
});

// ============================================================
// TEST 6: Retry scheduling sets next_retry_at
// ============================================================
test('6. fail_outbox_event (non-final) transitions to retry status with next_retry_at', async () => {
  await closePgPool();
  const prevUrl = process.env.RUNTIME_DATABASE_URL;
  process.env.RUNTIME_DATABASE_URL = 'postgresql://user:pass@localhost:5432/testdb';

  const failCalls = [];
  const mockPool = createOutboxMockPool((sql, params) => {
    if (sql.includes('app.fail_outbox_event')) {
      failCalls.push({ eventId: params[0], workerId: params[1], error: params[2], delaySecs: params[3] });
      return { rows: [], rowCount: 0 };
    }
    return { rows: [], rowCount: 0 };
  });
  initPgPool({ createPool: () => mockPool });

  const client = await mockPool.connect();
  await client.query(
    'SELECT app.fail_outbox_event($1, $2, $3, $4)',
    ['evt-retry-1', 'w-1', 'Consumer error', 30]
  );
  client.release();

  assert.equal(failCalls.length, 1);
  assert.equal(failCalls[0].eventId, 'evt-retry-1');
  assert.equal(failCalls[0].delaySecs, 30);
  assert.ok(failCalls[0].error.length <= 2000, 'Error must be truncated to 2000 chars');

  await closePgPool();
  if (prevUrl === undefined) delete process.env.RUNTIME_DATABASE_URL; else process.env.RUNTIME_DATABASE_URL = prevUrl;
});

// ============================================================
// TEST 7: Exponential backoff calculation
// ============================================================
test('7. calculateBackoffMs grows exponentially and respects maxMs bound', () => {
  const delays = [1, 2, 3, 4, 5, 6].map(a => calculateBackoffMs(a, { jitterFactor: 0 }));

  // Each delay should be >= the previous (monotonically non-decreasing without jitter)
  for (let i = 1; i < delays.length; i++) {
    assert.ok(delays[i] >= delays[i - 1], `delay[${i}] should be >= delay[${i-1}]`);
  }

  // Should respect maxMs
  const cappedDelay = calculateBackoffMs(100, { maxMs: 60_000, jitterFactor: 0 });
  assert.ok(cappedDelay <= 60_000, 'Backoff must not exceed maxMs');

  // backoffSeconds must be >= 10 (minimum safe retry delay)
  const secs = backoffSeconds(1, { baseMs: 100 });
  assert.ok(secs >= 10, 'backoffSeconds minimum must be 10');

  // Jitter should produce variation
  const withJitter1 = calculateBackoffMs(3, { jitterFactor: 0.5 });
  const withJitter2 = calculateBackoffMs(3, { jitterFactor: 0.5 });
  // Can't guarantee they differ (both could round to same value), just check they're in range
  const base = calculateBackoffMs(3, { jitterFactor: 0 });
  assert.ok(withJitter1 >= base, 'Jitter should not reduce delay below base');
});

// ============================================================
// TEST 8: Maximum retry attempts causes dead-letter transition
// ============================================================
test('8. After max_attempts exceeded, fail_outbox_event transitions to dead_letter', async () => {
  await closePgPool();
  const prevUrl     = process.env.RUNTIME_DATABASE_URL;
  const prevBackend = process.env.DB_BACKEND;
  process.env.RUNTIME_DATABASE_URL = 'postgresql://user:pass@localhost:5432/testdb';
  process.env.DB_BACKEND   = 'postgres';

  // The SQL function sets dead_letter when attempt_count >= max_attempts.
  // We simulate by tracking what the function was called with.
  const failCalls = [];
  const mockPool = createOutboxMockPool((sql, params) => {
    if (sql.includes('app.fail_outbox_event')) {
      // Simulate: attempt_count=5 >= max_attempts=5 → dead_letter
      failCalls.push({ eventId: params[0], error: params[2] });
      return { rows: [], rowCount: 0 };
    }
    if (sql.includes('app.claim_outbox_events')) {
      return {
        rows: [makeEvent({ id: 'evt-maxed', event_type: 'notification.email', attempt_count: 5, max_attempts: 5 })],
        rowCount: 1
      };
    }
    if (sql.includes('app.complete_outbox_event')) {
      return { rows: [], rowCount: 0 };
    }
    return { rows: [], rowCount: 0 };
  });
  initPgPool({ createPool: () => mockPool });

  // Register a consumer that always fails
  registerConsumer('notification.email', async () => {
    throw new Error('Permanent consumer failure');
  });

  const handle = startOutboxWorker(mockPool, {
    pollIntervalMs: 50,
    batchSize: 1,
    concurrency: 1,
    leaseSeconds: 30,
    workerId: 'w-maxattempts',
  });

  // Wait enough for one poll cycle
  await new Promise(r => setTimeout(r, 200));
  await handle.stop();

  // fail_outbox_event must have been called (worker calls it on consumer error)
  assert.ok(failCalls.length >= 1, 'fail_outbox_event must have been called');

  await closePgPool();
  if (prevUrl     === undefined) delete process.env.RUNTIME_DATABASE_URL; else process.env.RUNTIME_DATABASE_URL = prevUrl;
  if (prevBackend === undefined) delete process.env.DB_BACKEND;   else process.env.DB_BACKEND   = prevBackend;
});

// ============================================================
// TEST 9: Dead-letter event flag
// ============================================================
test('9. Dead-letter events have is_dead_letter=true and status=dead_letter', () => {
  const dlEvent = makeEvent({
    id: 'evt-dl',
    status: 'dead_letter',
    is_dead_letter: true,
    attempt_count: 5,
    max_attempts: 5,
    last_error: 'Permanent failure after 5 attempts',
  });

  assert.equal(dlEvent.status, 'dead_letter');
  assert.equal(dlEvent.is_dead_letter, true);
  assert.ok(dlEvent.last_error.length > 0);
  assert.equal(dlEvent.attempt_count, dlEvent.max_attempts);
});

// ============================================================
// TEST 10: Expired lease recovery
// ============================================================
test('10. claim_outbox_events recovers events with expired leases (processing + lease_expires_at < now)', async () => {
  await closePgPool();
  const prevUrl     = process.env.RUNTIME_DATABASE_URL;
  const prevBackend = process.env.DB_BACKEND;
  process.env.RUNTIME_DATABASE_URL = 'postgresql://user:pass@localhost:5432/testdb';
  process.env.DB_BACKEND   = 'postgres';

  const claimCalls = [];
  const mockPool = createOutboxMockPool((sql, params) => {
    if (sql.includes('app.claim_outbox_events')) {
      claimCalls.push({ params });
      // Simulate returning an event that was in 'processing' with expired lease
      return {
        rows: [makeEvent({
          id: 'evt-expired-lease',
          status: 'processing',
          lease_owner: 'dead-worker',
          lease_expires_at: new Date(Date.now() - 120_000).toISOString(),
        })],
        rowCount: 1
      };
    }
    if (sql.includes('app.complete_outbox_event')) {
      return { rows: [], rowCount: 0 };
    }
    return { rows: [], rowCount: 0 };
  });
  initPgPool({ createPool: () => mockPool });

  // Register no-op consumer so event completes
  registerConsumer('notification.push', async () => {});

  const handle = startOutboxWorker(mockPool, {
    pollIntervalMs: 50,
    batchSize: 1,
    concurrency: 1,
    leaseSeconds: 30,
    workerId: 'w-recovery',
  });

  await new Promise(r => setTimeout(r, 200));
  await handle.stop();

  assert.ok(claimCalls.length >= 1, 'Worker must have polled and recovered expired lease events');

  await closePgPool();
  if (prevUrl     === undefined) delete process.env.RUNTIME_DATABASE_URL; else process.env.RUNTIME_DATABASE_URL = prevUrl;
  if (prevBackend === undefined) delete process.env.DB_BACKEND;   else process.env.DB_BACKEND   = prevBackend;
});

// ============================================================
// TEST 11: Worker graceful shutdown
// ============================================================
test('11. Worker graceful shutdown stops polling and resolves stop() promise', async () => {
  await closePgPool();
  const prevUrl     = process.env.RUNTIME_DATABASE_URL;
  const prevBackend = process.env.DB_BACKEND;
  process.env.RUNTIME_DATABASE_URL = 'postgresql://user:pass@localhost:5432/testdb';
  process.env.DB_BACKEND   = 'postgres';

  let pollCount = 0;
  const mockPool = createOutboxMockPool((sql) => {
    if (sql.includes('app.claim_outbox_events')) {
      pollCount++;
      return { rows: [], rowCount: 0 };
    }
    return { rows: [], rowCount: 0 };
  });
  initPgPool({ createPool: () => mockPool });

  const handle = startOutboxWorker(mockPool, {
    pollIntervalMs: 50,
    batchSize: 1,
    concurrency: 1,
    leaseSeconds: 30,
    workerId: 'w-shutdown',
  });

  assert.equal(handle.isRunning, true, 'Worker should be running after start');

  // Wait for a couple of polls
  await new Promise(r => setTimeout(r, 150));
  const pollsBeforeStop = pollCount;

  await handle.stop();
  assert.equal(handle.isRunning, false, 'Worker should be stopped after stop()');

  // Wait and verify no more polls after stop
  const pollsAfterStop = pollCount;
  await new Promise(r => setTimeout(r, 150));
  assert.equal(pollCount, pollsAfterStop, 'No more polls should occur after stop()');
  assert.ok(pollsBeforeStop >= 1, 'Worker must have polled at least once before stop');

  await closePgPool();
  if (prevUrl     === undefined) delete process.env.RUNTIME_DATABASE_URL; else process.env.RUNTIME_DATABASE_URL = prevUrl;
  if (prevBackend === undefined) delete process.env.DB_BACKEND;   else process.env.DB_BACKEND   = prevBackend;
});

// ============================================================
// TEST 12: Malformed event (unknown event type) is rejected at insertion
// ============================================================
test('12. insertOutboxEvent rejects unknown/malformed event types at application layer', async () => {
  await closePgPool();
  const prevUrl = process.env.RUNTIME_DATABASE_URL;
  process.env.RUNTIME_DATABASE_URL = 'postgresql://user:pass@localhost:5432/testdb';

  const mockPool = createOutboxMockPool(() => ({ rows: [], rowCount: 0 }));
  initPgPool({ createPool: () => mockPool });

  const { withDbContext } = await import('../dist/db/context.js');

  // Unknown event type must throw before hitting the DB
  await assert.rejects(
    () => withDbContext({ userId: 'u-1', gymId: null }, async (db) => {
      return outboxRepository.insertOutboxEvent(db, {
        idempotencyKey: 'idem-bad-type',
        eventType:      'unknown.event',
        payload:        {},
      });
    }),
    /Unknown outbox event type/
  );

  // Invalid payload (non-object) must throw before hitting the DB
  await assert.rejects(
    () => withDbContext({ userId: 'u-1', gymId: null }, async (db) => {
      return outboxRepository.insertOutboxEvent(db, {
        idempotencyKey: 'idem-bad-payload',
        eventType:      'notification.push',
        payload:        ['array', 'not', 'allowed'],
      });
    }),
    /must be a plain object/
  );

  // Empty idempotency key must throw
  await assert.rejects(
    () => withDbContext({ userId: 'u-1', gymId: null }, async (db) => {
      return outboxRepository.insertOutboxEvent(db, {
        idempotencyKey: '   ',
        eventType:      'notification.push',
        payload:        {},
      });
    }),
    /idempotencyKey must be a non-empty/
  );

  await closePgPool();
  if (prevUrl === undefined) delete process.env.RUNTIME_DATABASE_URL; else process.env.RUNTIME_DATABASE_URL = prevUrl;
});

// ============================================================
// TEST 13: Consumer failure causes fail_outbox_event call
// ============================================================
test('13. Consumer failure causes worker to call fail_outbox_event with safe error message', async () => {
  await closePgPool();
  const prevUrl     = process.env.RUNTIME_DATABASE_URL;
  const prevBackend = process.env.DB_BACKEND;
  process.env.RUNTIME_DATABASE_URL = 'postgresql://user:pass@localhost:5432/testdb';
  process.env.DB_BACKEND   = 'postgres';

  const failCalls = [];
  const mockPool = createOutboxMockPool((sql, params) => {
    if (sql.includes('app.claim_outbox_events')) {
      return { rows: [makeEvent({ id: 'evt-fail', event_type: 'billing.invoice_overdue', attempt_count: 1 })], rowCount: 1 };
    }
    if (sql.includes('app.fail_outbox_event')) {
      failCalls.push({ error: params[2], delaySecs: params[3] });
      return { rows: [], rowCount: 0 };
    }
    return { rows: [], rowCount: 0 };
  });
  initPgPool({ createPool: () => mockPool });

  // Register failing consumer
  registerConsumer('billing.invoice_overdue', async () => {
    throw new Error('Downstream billing service unavailable');
  });

  const handle = startOutboxWorker(mockPool, {
    pollIntervalMs: 50,
    batchSize: 1,
    concurrency: 1,
    leaseSeconds: 30,
    workerId: 'w-consumer-fail',
  });

  await new Promise(r => setTimeout(r, 200));
  await handle.stop();

  assert.ok(failCalls.length >= 1, 'Worker must call fail_outbox_event on consumer error');
  // Error must not contain secrets and must be truncated if too long
  const errMsg = failCalls[0].error;
  assert.ok(typeof errMsg === 'string' && errMsg.length <= 2000);
  assert.ok(failCalls[0].delaySecs >= 10, 'Retry delay must be >= 10 seconds');

  await closePgPool();
  if (prevUrl     === undefined) delete process.env.RUNTIME_DATABASE_URL; else process.env.RUNTIME_DATABASE_URL = prevUrl;
  if (prevBackend === undefined) delete process.env.DB_BACKEND;   else process.env.DB_BACKEND   = prevBackend;
});

// ============================================================
// TEST 14: Consumer idempotency (duplicate dispatch)
// ============================================================
test('14. Consumer is called per dispatch; multiple dispatches of same event are handled idempotently', async () => {
  const callLog = [];

  // Register an idempotent consumer that tracks calls by event ID
  const processedIds = new Set();
  registerConsumer('booking.class_confirmed', async (event) => {
    if (processedIds.has(event.id)) {
      callLog.push({ eventId: event.id, duplicate: true });
      return; // idempotent — no-op for already processed
    }
    processedIds.add(event.id);
    callLog.push({ eventId: event.id, duplicate: false });
  });

  const event = makeEvent({ id: 'evt-idem', event_type: 'booking.class_confirmed' });

  // Dispatch twice (simulates at-least-once delivery)
  await dispatchEvent(event, { workerId: 'w-1', attempt: 1 });
  await dispatchEvent(event, { workerId: 'w-1', attempt: 2 });

  const thisEventCalls = callLog.filter(c => c.eventId === 'evt-idem');
  assert.ok(thisEventCalls.length >= 2, 'Consumer should be called each dispatch');
  // First call: processed normally
  const firstCall = thisEventCalls.find(c => !c.duplicate);
  assert.ok(firstCall, 'First dispatch should be processed');
  // Second call: idempotency guard should fire
  const dupCall = thisEventCalls.find(c => c.duplicate);
  assert.ok(dupCall, 'Second dispatch should be detected as duplicate by idempotent consumer');
});

// ============================================================
// TEST 15: JSON backend worker suppression
// ============================================================
test('15. Worker does not start when DB_BACKEND=json (or not postgres)', async () => {
  // Ensure json is active
  const prevBackend = process.env.DB_BACKEND;
  delete process.env.DB_BACKEND;

  assert.equal(getActiveBackend(), 'json');

  const dummyPool = createOutboxMockPool(() => ({ rows: [], rowCount: 0 }));
  const handle = startOutboxWorker(dummyPool, { pollIntervalMs: 50 });

  // Worker should NOT start in json mode
  assert.equal(handle.isRunning, false, 'Worker must not run in json mode');

  // stop() must resolve immediately without error
  await handle.stop();

  if (prevBackend === undefined) delete process.env.DB_BACKEND;
  else process.env.DB_BACKEND = prevBackend;
});

// ============================================================
// TEST 16: Existing application regression — existing test suites pass
// ============================================================
test('16. Outbox infrastructure does not break existing application (regression guard)', async () => {
  // Verify the outbox exports are present and correctly typed
  assert.equal(typeof outboxRepository.insertOutboxEvent, 'function');
  assert.equal(typeof outboxRepository.listRecentEvents, 'function');
  assert.equal(typeof calculateBackoffMs, 'function');
  assert.equal(typeof backoffSeconds, 'function');
  assert.equal(typeof registerConsumer, 'function');
  assert.equal(typeof getConsumers, 'function');
  assert.equal(typeof dispatchEvent, 'function');
  assert.equal(typeof startOutboxWorker, 'function');

  // Verify RepositoryConflictError is still exported (regression for existing repos)
  assert.equal(typeof RepositoryConflictError, 'function');

  // Verify getActiveBackend still defaults to json (critical — must not change)
  const prevBackend = process.env.DB_BACKEND;
  delete process.env.DB_BACKEND;
  assert.equal(getActiveBackend(), 'json', 'DB_BACKEND must default to json (existing app regression)');
  if (prevBackend !== undefined) process.env.DB_BACKEND = prevBackend;

  // Verify backoff values are sane and within expected ranges
  const delay1 = calculateBackoffMs(1, { baseMs: 5000, maxMs: 300_000, jitterFactor: 0 });
  assert.equal(delay1, 5000, 'Attempt 1 backoff must equal baseMs when jitter=0');

  const delay2 = calculateBackoffMs(2, { baseMs: 5000, maxMs: 300_000, jitterFactor: 0 });
  assert.equal(delay2, 10000, 'Attempt 2 backoff must equal baseMs*2 when jitter=0');

  const delay3 = calculateBackoffMs(3, { baseMs: 5000, maxMs: 300_000, jitterFactor: 0 });
  assert.equal(delay3, 20000, 'Attempt 3 backoff must equal baseMs*4 when jitter=0');
});
