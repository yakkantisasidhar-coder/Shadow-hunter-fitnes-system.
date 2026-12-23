// server/test/crash_recovery.test.mjs
// Task 4 Step 5: Durable Consumer Idempotency & Crash Recovery Tests (ALL MOCKED)
//
// Verifies 8 critical crash-recovery scenarios:
// 1. Worker crash immediately after receipt claiming before business mutation (transaction rolled back, no receipt left)
// 2. Worker crash during PostgreSQL side effect (transaction rolled back, neither receipt nor mutation committed)
// 3. Transaction rollback removes uncommitted receipt
// 4. Worker restarts and successfully retries the event (receipt claimed and side effect committed together)
// 5. Duplicate event delivery does not repeat a committed side effect (duplicate: true, executed: false)
// 6. Two workers process the same event concurrently (only one claims receipt and commits side effect)
// 7. External delivery retries use the exact same stable idempotency key (ext-${consumerName}-${event.id})
// 8. Failed external delivery leaves event retryable without permanent receipt

import test from 'node:test';
import assert from 'node:assert/strict';
import { outboxReceipts } from '../dist/outbox/outboxReceipts.js';

/**
 * Creates a mock database pool/cluster where clients share committed records,
 * but maintain separate transaction contexts.
 */
function createMockDbCluster() {
  const inFlightClaims = new Set();
  const committedReceipts = new Set();
  const committedMutations = [];

  function createClient() {
    let inTransaction = false;
    const uncommittedReceipts = new Set();
    const uncommittedMutations = [];
    const log = [];

    return {
      async query(sql, params = []) {
        log.push({ sql, params });

        if (sql === 'BEGIN') {
          inTransaction = true;
          uncommittedReceipts.clear();
          uncommittedMutations.length = 0;
          return { rows: [], rowCount: 0 };
        }

        if (sql === 'COMMIT') {
          inTransaction = false;
          for (const r of uncommittedReceipts) {
            committedReceipts.add(r);
            inFlightClaims.delete(r);
          }
          for (const m of uncommittedMutations) committedMutations.push(m);
          uncommittedReceipts.clear();
          uncommittedMutations.length = 0;
          return { rows: [], rowCount: 0 };
        }

        if (sql === 'ROLLBACK') {
          inTransaction = false;
          for (const r of uncommittedReceipts) {
            inFlightClaims.delete(r);
          }
          uncommittedReceipts.clear();
          uncommittedMutations.length = 0;
          return { rows: [], rowCount: 0 };
        }

        // claim_consumer_receipt simulation
        if (sql.includes('claim_consumer_receipt')) {
          const consumerName = params[1];
          const eventId = params[2];
          const key = `${consumerName}::${eventId}`;

          // If already committed or currently in-flight by an active tx
          if (committedReceipts.has(key) || inFlightClaims.has(key)) {
            return { rows: [{ claimed: false }], rowCount: 1 };
          }

          if (inTransaction) {
            uncommittedReceipts.add(key);
            inFlightClaims.add(key);
          } else {
            committedReceipts.add(key);
          }
          return { rows: [{ claimed: true }], rowCount: 1 };
        }

        // release_consumer_receipt simulation
        if (sql.includes('release_consumer_receipt')) {
          const consumerName = params[0];
          const eventId = params[1];
          const key = `${consumerName}::${eventId}`;
          committedReceipts.delete(key);
          inFlightClaims.delete(key);
          uncommittedReceipts.delete(key);
          return { rows: [], rowCount: 1 };
        }

        // Check receipt exists query
        if (sql.includes('outbox_consumer_receipts') && sql.includes('WHERE consumer_name = $1 AND event_id = $2')) {
          const consumerName = params[0];
          const eventId = params[1];
          const key = `${consumerName}::${eventId}`;
          const exists = committedReceipts.has(key);
          return { rows: exists ? [{ '?column?': 1 }] : [], rowCount: exists ? 1 : 0 };
        }

        // Generic business mutation simulation (e.g., INSERT or UPDATE)
        if (sql.includes('INSERT') || sql.includes('UPDATE')) {
          if (inTransaction) {
            uncommittedMutations.push({ sql, params });
          } else {
            committedMutations.push({ sql, params });
          }
          return { rows: [{ id: params[0] || 'row-1' }], rowCount: 1 };
        }

        return { rows: [], rowCount: 0 };
      },
      _getCommittedReceipts: () => Array.from(committedReceipts),
      _getCommittedMutations: () => [...committedMutations],
      _getLog: () => [...log],
      _isInTransaction: () => inTransaction
    };
  }

  return {
    createClient,
    getCommittedReceipts: () => Array.from(committedReceipts),
    getCommittedMutations: () => [...committedMutations]
  };
}

function createTransactionalMockDb() {
  return createMockDbCluster().createClient();
}

function makeEvent(overrides = {}) {
  return {
    id: 'evt-crash-101',
    idempotency_key: 'idem-crash-101',
    event_type: 'gym.join_request_submitted',
    aggregate_type: 'gym_member',
    aggregate_id: 'gm-crash-1',
    payload: { memberId: 'gm-crash-1', gymId: 'gym-crash-1' },
    gym_id: 'gym-crash-1',
    user_id: 'u-crash-1',
    status: 'processing',
    created_at: new Date().toISOString(),
    processing_started_at: null,
    completed_at: null,
    next_retry_at: null,
    attempt_count: 1,
    max_attempts: 5,
    last_error: null,
    lease_owner: 'worker-crash-1',
    lease_expires_at: null,
    is_dead_letter: false,
    ...overrides
  };
}

// ============================================================
// 8 CRASH-RECOVERY & DURABLE IDEMPOTENCY SCENARIOS
// ============================================================

test('CRASH-1: Worker crash immediately after receipt claiming before business mutation rolls back transaction and leaves no receipt', async () => {
  const db = createTransactionalMockDb();
  const event = makeEvent();
  const consumer = 'consumer_join_welcome';
  let sideEffectInvoked = false;

  await assert.rejects(
    async () => {
      await outboxReceipts.executeTransactional(db, consumer, event, 'worker-1', async (_tx) => {
        // Simulate immediate worker crash / process kill after claim but before mutation
        throw new Error('WORKER_CRASH: SIGKILL simulated immediately after receipt claim');
        sideEffectInvoked = true;
      });
    },
    /WORKER_CRASH: SIGKILL/
  );

  assert.strictEqual(sideEffectInvoked, false, 'Side effect body should not have finished');
  assert.strictEqual(db._isInTransaction(), false, 'Transaction must be closed via ROLLBACK');
  assert.strictEqual(db._getCommittedReceipts().length, 0, 'No receipt should be committed');
  assert.strictEqual(db._getCommittedMutations().length, 0, 'No mutations should be committed');

  const isRecorded = await outboxReceipts.isReceiptRecorded(db, consumer, event.id);
  assert.strictEqual(isRecorded, false, 'isReceiptRecorded must return false after crash');
});

test('CRASH-2: Worker crash during PostgreSQL side effect rolls back both receipt and mutation', async () => {
  const db = createTransactionalMockDb();
  const event = makeEvent();
  const consumer = 'consumer_member_sync';

  await assert.rejects(
    async () => {
      await outboxReceipts.executeTransactional(db, consumer, event, 'worker-1', async (tx) => {
        // Step 1 of side effect succeeds in tx
        await tx.query('INSERT INTO public.gym_members (id) VALUES ($1)', ['gm-crash-1']);
        // Step 2 crashes (e.g. host disconnect, OOM)
        throw new Error('DATABASE_CRASH: Fatal connection reset during side effect');
      });
    },
    /DATABASE_CRASH/
  );

  assert.strictEqual(db._getCommittedReceipts().length, 0, 'Receipt must NOT be committed');
  assert.strictEqual(db._getCommittedMutations().length, 0, 'Partial mutation must NOT be committed');
  assert.strictEqual(db._isInTransaction(), false, 'Transaction must be aborted');

  const isRecorded = await outboxReceipts.isReceiptRecorded(db, consumer, event.id);
  assert.strictEqual(isRecorded, false, 'Receipt must not exist in database');
});

test('CRASH-3: Transaction rollback removes uncommitted receipt from database visibility', async () => {
  const db = createTransactionalMockDb();
  const event = makeEvent();
  const consumer = 'consumer_class_booking';

  try {
    await outboxReceipts.executeTransactional(db, consumer, event, 'worker-1', async (_tx) => {
      throw new Error('Business logic validation error triggering rollback');
    });
  } catch {
    // Expected error
  }

  const queries = db._getLog().map((q) => q.sql);
  assert.ok(queries.includes('BEGIN'), 'Must have executed BEGIN');
  assert.ok(queries.some((q) => q.includes('claim_consumer_receipt')), 'Must have claimed receipt');
  assert.ok(queries.includes('ROLLBACK'), 'Must have executed ROLLBACK on error');
  assert.ok(!queries.includes('COMMIT'), 'Must NOT have executed COMMIT');
  assert.strictEqual(db._getCommittedReceipts().length, 0, 'Committed receipts must be empty');
});

test('CRASH-4: Worker restarts and successfully retries the event after prior crash', async () => {
  const db = createTransactionalMockDb();
  const event = makeEvent();
  const consumer = 'consumer_join_welcome';

  // 1st attempt: Worker crashes
  await assert.rejects(
    async () => {
      await outboxReceipts.executeTransactional(db, consumer, event, 'worker-died', async (_tx) => {
        throw new Error('Worker died unexpectedly');
      });
    },
    /Worker died unexpectedly/
  );

  assert.strictEqual(db._getCommittedReceipts().length, 0, 'No receipt before restart');

  // 2nd attempt: Worker restarts and retries the exact same event
  const outcome = await outboxReceipts.executeTransactional(db, consumer, event, 'worker-restarted', async (tx) => {
    await tx.query('UPDATE public.gym_members SET status = $1 WHERE id = $2', ['active', 'gm-crash-1']);
    return { status: 'active', synced: true };
  });

  assert.strictEqual(outcome.executed, true, 'Retry must execute side effect');
  assert.strictEqual(outcome.duplicate, false, 'Must not be considered duplicate on restart');
  assert.deepStrictEqual(outcome.result, { status: 'active', synced: true });

  // Both receipt and side effect are committed together
  assert.strictEqual(db._getCommittedReceipts().length, 1, 'Exactly one receipt committed');
  assert.strictEqual(db._getCommittedMutations().length, 1, 'Mutation committed successfully');
  assert.strictEqual(
    db._getCommittedReceipts()[0],
    `${consumer}::${event.id}`,
    'Receipt must match consumer and event ID'
  );
});

test('CRASH-5: Duplicate event redelivery does not repeat a committed side effect', async () => {
  const db = createTransactionalMockDb();
  const event = makeEvent();
  const consumer = 'consumer_billing_sync';
  let sideEffectExecutionCount = 0;

  // 1st delivery: Successfully executed and committed
  const first = await outboxReceipts.executeTransactional(db, consumer, event, 'worker-1', async (tx) => {
    sideEffectExecutionCount++;
    await tx.query('INSERT INTO public.audit_logs (action) VALUES ($1)', ['billing_synced']);
    return { ok: true };
  });

  assert.strictEqual(first.executed, true);
  assert.strictEqual(first.duplicate, false);
  assert.strictEqual(sideEffectExecutionCount, 1);

  // 2nd delivery: Same event delivered again (e.g. lease expired during slow network ack)
  const second = await outboxReceipts.executeTransactional(db, consumer, event, 'worker-2', async (_tx) => {
    sideEffectExecutionCount++;
    return { ok: true };
  });

  assert.strictEqual(second.executed, false, 'Duplicate delivery must NOT execute side effect');
  assert.strictEqual(second.duplicate, true, 'Must identify as duplicate');
  assert.strictEqual(sideEffectExecutionCount, 1, 'Side effect must not be repeated');
  assert.strictEqual(db._getCommittedMutations().length, 1, 'No duplicate mutations committed');
});

test('CRASH-6: Two workers processing the same event concurrently: exactly one succeeds, one aborted as duplicate', async () => {
  const cluster = createMockDbCluster();
  const clientA = cluster.createClient();
  const clientB = cluster.createClient();
  const event = makeEvent();
  const consumer = 'consumer_concurrent_processor';
  let executionCount = 0;

  // Worker A starts transaction and claims receipt
  const promiseA = outboxReceipts.executeTransactional(clientA, consumer, event, 'worker-A', async (tx) => {
    executionCount++;
    await tx.query('INSERT INTO public.results (worker) VALUES ($1)', ['worker-A']);
    return 'worker-A-win';
  });

  // Concurrently Worker B attempts to process the exact same event
  // Because Worker A already claimed the receipt in cluster, Worker B claim returns false
  const promiseB = outboxReceipts.executeTransactional(clientB, consumer, event, 'worker-B', async (tx) => {
    executionCount++;
    await tx.query('INSERT INTO public.results (worker) VALUES ($1)', ['worker-B']);
    return 'worker-B-win';
  });

  const [resA, resB] = await Promise.all([promiseA, promiseB]);

  // One of them must have executed, the other marked duplicate
  const results = [resA, resB];
  const executedCount = results.filter((r) => r.executed).length;
  const duplicateCount = results.filter((r) => r.duplicate).length;

  assert.strictEqual(executedCount, 1, 'Exactly one worker must execute the side effect');
  assert.strictEqual(duplicateCount, 1, 'The losing concurrent worker must be marked duplicate');
  assert.strictEqual(executionCount, 1, 'Business side effect must only run once across both workers');
  assert.strictEqual(cluster.getCommittedMutations().length, 1, 'Exactly one mutation committed');
});

test('CRASH-7: External delivery retries use the exact same stable idempotency key', async () => {
  const db = createTransactionalMockDb();
  const event = makeEvent({ id: 'evt-ext-whatsapp-777' });
  const consumer = 'whatsapp_notification_consumer';

  const expectedKey = outboxReceipts.getStableIdempotencyKey(consumer, event.id);
  assert.strictEqual(expectedKey, 'ext-whatsapp_notification_consumer-evt-ext-whatsapp-777');

  const capturedKeys = [];

  // Attempt 1: External gateway transient 504 Gateway Timeout
  await assert.rejects(
    async () => {
      await outboxReceipts.executeExternalDelivery(db, consumer, event, 'worker-1', async ({ idempotencyKey }) => {
        capturedKeys.push(idempotencyKey);
        throw new Error('504_GATEWAY_TIMEOUT: Provider temporarily unavailable');
      });
    },
    /504_GATEWAY_TIMEOUT/
  );

  // Attempt 2: Worker retry after backoff
  const result = await outboxReceipts.executeExternalDelivery(db, consumer, event, 'worker-1', async ({ idempotencyKey }) => {
    capturedKeys.push(idempotencyKey);
    return { providerMessageId: 'wam-msg-999', status: 'sent' };
  });

  assert.strictEqual(capturedKeys.length, 2, 'Provider called twice');
  assert.strictEqual(capturedKeys[0], expectedKey, 'Attempt 1 must use deterministic idempotency key');
  assert.strictEqual(capturedKeys[1], expectedKey, 'Attempt 2 must use the EXACT SAME idempotency key');
  assert.strictEqual(capturedKeys[0], capturedKeys[1], 'Idempotency key must be stable across retries');

  assert.strictEqual(result.executed, true);
  assert.strictEqual(result.duplicate, false);
  assert.deepStrictEqual(result.result, { providerMessageId: 'wam-msg-999', status: 'sent' });

  // Now receipt should be durably recorded
  const isRecorded = await outboxReceipts.isReceiptRecorded(db, consumer, event.id);
  assert.strictEqual(isRecorded, true, 'Receipt recorded after external success');
});

test('CRASH-8: Failed external delivery leaves event retryable without permanent receipt', async () => {
  const db = createTransactionalMockDb();
  const event = makeEvent({ id: 'evt-ext-fail-888' });
  const consumer = 'email_invoice_consumer';

  // External call fails
  await assert.rejects(
    async () => {
      await outboxReceipts.executeExternalDelivery(db, consumer, event, 'worker-1', async () => {
        throw new Error('SMTP_CONNECTION_REFUSED');
      });
    },
    /SMTP_CONNECTION_REFUSED/
  );

  // Receipt must NOT be recorded
  const isRecordedBefore = await outboxReceipts.isReceiptRecorded(db, consumer, event.id);
  assert.strictEqual(isRecordedBefore, false, 'No receipt recorded when provider fails');
  assert.strictEqual(db._getCommittedReceipts().length, 0, 'No receipt in committed receipts');

  // Next delivery attempt can proceed without being rejected as duplicate
  let retried = false;
  const retryOutcome = await outboxReceipts.executeExternalDelivery(db, consumer, event, 'worker-1', async () => {
    retried = true;
    return { emailSent: true };
  });

  assert.strictEqual(retried, true, 'Retry must execute external delivery');
  assert.strictEqual(retryOutcome.executed, true);
  assert.strictEqual(retryOutcome.duplicate, false);

  const isRecordedAfter = await outboxReceipts.isReceiptRecorded(db, consumer, event.id);
  assert.strictEqual(isRecordedAfter, true, 'Receipt recorded after retry succeeds');
});
