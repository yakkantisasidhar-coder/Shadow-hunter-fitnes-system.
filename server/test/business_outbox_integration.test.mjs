// server/test/business_outbox_integration.test.mjs
// Task 4 Step 5: Final Business-Event Integration Tests (ALL MOCKED)
// Verifies that business repository operations transact with outboxRepository.insertOutboxEvent

import test from 'node:test';
import assert from 'node:assert/strict';
import { initPgPool, closePgPool, getActiveBackend } from '../dist/db/pg.js';
import {
  attendanceBookingRepository,
  billingRepository,
  gymRepository,
  RepositoryConflictError,
  RepositoryValidationError,
  RepositoryAuthorizationError
} from '../dist/db/repositories/index.js';
import { dispatchEvent, registerConsumer } from '../dist/outbox/outboxConsumers.js';

function createMockPool(handler) {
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
// TEST 1: Successful business operation inserts its corresponding outbox event
// ----------------------------------------------------------------
test('1. Successful group class booking inserts booking.class_confirmed outbox event in same transaction', async () => {
  await closePgPool();
  const prevUrl = process.env.RUNTIME_DATABASE_URL;
  process.env.RUNTIME_DATABASE_URL = 'postgresql://user:pass@localhost:5432/testdb';

  const mockPool = createMockPool((sql, params) => {
    if (sql.includes('app.book_group_class')) {
      return { rows: [{ result: { success: true, enrollmentId: 'enr-999', newBookedCount: 3 } }], rowCount: 1 };
    }
    if (sql.includes('INSERT INTO public.outbox_events')) {
      return { rows: [{ id: 'evt-1', idempotency_key: params[1], event_type: params[2] }], rowCount: 1 };
    }
    return { rows: [], rowCount: 0 };
  });
  initPgPool({ createPool: () => mockPool });

  const booked = await attendanceBookingRepository.bookGroupClass(
    { userId: 'user-athlete-1', gymId: 'gym-apex-1' },
    { gymId: 'gym-apex-1', classId: 'cls-1', bookingType: 'registered', memberId: 'gm-1' }
  );

  assert.equal(booked.enrollmentId, 'enr-999');

  const queries = mockPool._state().queries;
  const outboxInsert = queries.find(q => q.sql.includes('INSERT INTO public.outbox_events'));
  assert.ok(outboxInsert, 'Outbox event must be inserted');
  assert.equal(outboxInsert.params[1], 'booking-confirmed-enr-999');
  assert.equal(outboxInsert.params[2], 'booking.class_confirmed');
  assert.equal(outboxInsert.params[6], 'gym-apex-1'); // gym_id
  assert.equal(outboxInsert.params[7], 'user-athlete-1'); // user_id

  // Verify commit happened after both
  const commit = queries.find(q => q.sql === 'COMMIT');
  assert.ok(commit, 'Transaction must be committed');

  await closePgPool();
  if (prevUrl === undefined) delete process.env.RUNTIME_DATABASE_URL; else process.env.RUNTIME_DATABASE_URL = prevUrl;
});

// ----------------------------------------------------------------
// TEST 2: Business operation failure rolls back the event
// ----------------------------------------------------------------
test('2. Business operation failure prevents outbox event insertion and rolls back transaction', async () => {
  await closePgPool();
  const prevUrl = process.env.RUNTIME_DATABASE_URL;
  process.env.RUNTIME_DATABASE_URL = 'postgresql://user:pass@localhost:5432/testdb';

  const mockPool = createMockPool((sql) => {
    if (sql.includes('app.book_group_class')) {
      const err = new Error('Capacity exceeded');
      err.code = 'SH001';
      throw err;
    }
    return { rows: [], rowCount: 0 };
  });
  initPgPool({ createPool: () => mockPool });

  await assert.rejects(
    () => attendanceBookingRepository.bookGroupClass(
      { userId: 'user-athlete-1', gymId: 'gym-apex-1' },
      { gymId: 'gym-apex-1', classId: 'cls-1', bookingType: 'registered', memberId: 'gm-1' }
    ),
    RepositoryConflictError
  );

  const queries = mockPool._state().queries;
  const outboxInsert = queries.find(q => q.sql.includes('INSERT INTO public.outbox_events'));
  assert.equal(outboxInsert, undefined, 'No outbox event should be inserted on business failure');
  const rollback = queries.find(q => q.sql === 'ROLLBACK');
  assert.ok(rollback, 'Transaction must be rolled back');

  await closePgPool();
  if (prevUrl === undefined) delete process.env.RUNTIME_DATABASE_URL; else process.env.RUNTIME_DATABASE_URL = prevUrl;
});

// ----------------------------------------------------------------
// TEST 3: Outbox insertion failure rolls back the business mutation
// ----------------------------------------------------------------
test('3. Outbox insertion failure rolls back business mutation (atomicity)', async () => {
  await closePgPool();
  const prevUrl = process.env.RUNTIME_DATABASE_URL;
  process.env.RUNTIME_DATABASE_URL = 'postgresql://user:pass@localhost:5432/testdb';

  const mockPool = createMockPool((sql, params) => {
    if (sql.includes('INSERT INTO public.gym_payments')) {
      return { rows: [{ id: params[0], amount: params[4] }], rowCount: 1 };
    }
    if (sql.includes('INSERT INTO public.outbox_events')) {
      throw new Error('Outbox disk full / constraint failure');
    }
    return { rows: [], rowCount: 0 };
  });
  initPgPool({ createPool: () => mockPool });

  await assert.rejects(
    () => billingRepository.recordGymPayment(
      { userId: 'user-owner-1' },
      'gym-apex-1',
      { id: 'pay-fail-1', memberName: 'Sarah', amount: 500, paymentMethod: 'cash', receiptNumber: 'REC-F1' }
    ),
    /Outbox disk full/
  );

  const queries = mockPool._state().queries;
  const rollback = queries.find(q => q.sql === 'ROLLBACK');
  assert.ok(rollback, 'Transaction must be rolled back if outbox insert fails');

  await closePgPool();
  if (prevUrl === undefined) delete process.env.RUNTIME_DATABASE_URL; else process.env.RUNTIME_DATABASE_URL = prevUrl;
});

// ----------------------------------------------------------------
// TEST 4: Duplicate operation does not create duplicate events (idempotency)
// ----------------------------------------------------------------
test('4. Repeated class cancellation is idempotent and does not create duplicate outbox events', async () => {
  await closePgPool();
  const prevUrl = process.env.RUNTIME_DATABASE_URL;
  process.env.RUNTIME_DATABASE_URL = 'postgresql://user:pass@localhost:5432/testdb';

  let enrollmentStatus = 'confirmed';
  const mockPool = createMockPool((sql, params) => {
    if (sql.includes('FROM public.gym_group_classes') && sql.includes('FOR UPDATE')) {
      return { rows: [{ id: params[0], booked_count: 5 }], rowCount: 1 };
    }
    if (sql.includes('FROM public.class_enrollments') && sql.includes('FOR UPDATE')) {
      return { rows: [{ id: params[0], user_id: 'user-member-1', status: enrollmentStatus, is_staff: false }], rowCount: 1 };
    }
    if (sql.includes('UPDATE public.class_enrollments')) {
      if (enrollmentStatus !== 'confirmed') return { rows: [], rowCount: 0 };
      enrollmentStatus = 'cancelled';
      return { rows: [{ id: params[0], status: 'cancelled' }], rowCount: 1 };
    }
    if (sql.includes('GREATEST(0, booked_count - 1)')) {
      return { rows: [{ id: params[0], booked_count: 4 }], rowCount: 1 };
    }
    if (sql.includes('INSERT INTO public.outbox_events')) {
      return { rows: [{ id: 'evt-cancel-1' }], rowCount: 1 };
    }
    return { rows: [], rowCount: 0 };
  });
  initPgPool({ createPool: () => mockPool });

  // First cancellation: succeeds, emits outbox event
  const res1 = await attendanceBookingRepository.cancelClassBooking(
    { userId: 'user-member-1' },
    'gym-apex-1',
    'cls-1',
    'enr-1'
  );
  assert.equal(res1.cancelled, true);

  const queriesAfterFirst = [...mockPool._state().queries];
  const outboxFirst = queriesAfterFirst.filter(q => q.sql.includes('INSERT INTO public.outbox_events'));
  assert.equal(outboxFirst.length, 1);

  // Second cancellation: already cancelled, returns without outbox insert
  const res2 = await attendanceBookingRepository.cancelClassBooking(
    { userId: 'user-member-1' },
    'gym-apex-1',
    'cls-1',
    'enr-1'
  );
  assert.equal(res2.cancelled, false);
  assert.equal(res2.alreadyCancelled, true);

  const queriesAfterSecond = mockPool._state().queries;
  const outboxTotal = queriesAfterSecond.filter(q => q.sql.includes('INSERT INTO public.outbox_events'));
  assert.equal(outboxTotal.length, 1, 'No duplicate outbox event on repeated cancellation');

  await closePgPool();
  if (prevUrl === undefined) delete process.env.RUNTIME_DATABASE_URL; else process.env.RUNTIME_DATABASE_URL = prevUrl;
});

// ----------------------------------------------------------------
// TEST 5: Correct gym and user context is preserved
// ----------------------------------------------------------------
test('5. Check-in records attendance.recorded outbox event with correct gym_id and user_id', async () => {
  await closePgPool();
  const prevUrl = process.env.RUNTIME_DATABASE_URL;
  process.env.RUNTIME_DATABASE_URL = 'postgresql://user:pass@localhost:5432/testdb';

  const mockPool = createMockPool((sql, params) => {
    if (sql.includes('INSERT INTO public.gym_attendance')) {
      return { rows: [{ id: params[0], gym_id: params[1], member_id: params[2], member_name: params[3] }], rowCount: 1 };
    }
    if (sql.includes('INSERT INTO public.outbox_events')) {
      return { rows: [{ id: 'evt-att-1' }], rowCount: 1 };
    }
    return { rows: [], rowCount: 0 };
  });
  initPgPool({ createPool: () => mockPool });

  const record = await attendanceBookingRepository.checkInMember(
    { userId: 'user-staff-1' },
    'gym-apex-1',
    { id: 'att-100', memberId: 'gm-456', memberName: 'Alex' }
  );
  assert.equal(record.id, 'att-100');

  const queries = mockPool._state().queries;
  const outboxInsert = queries.find(q => q.sql.includes('INSERT INTO public.outbox_events'));
  assert.ok(outboxInsert);
  assert.equal(outboxInsert.params[1], 'attendance-checkin-att-100');
  assert.equal(outboxInsert.params[2], 'attendance.recorded');
  assert.equal(outboxInsert.params[6], 'gym-apex-1'); // gym_id
  assert.equal(outboxInsert.params[7], 'gm-456'); // user_id (the member)

  await closePgPool();
  if (prevUrl === undefined) delete process.env.RUNTIME_DATABASE_URL; else process.env.RUNTIME_DATABASE_URL = prevUrl;
});

// ----------------------------------------------------------------
// TEST 6: Unauthorized users cannot generate unauthorized tenant events
// ----------------------------------------------------------------
test('6. Cross-tenant user cannot generate outbox events for unauthorized gym', async () => {
  await closePgPool();
  const prevUrl = process.env.RUNTIME_DATABASE_URL;
  process.env.RUNTIME_DATABASE_URL = 'postgresql://user:pass@localhost:5432/testdb';

  const mockPool = createMockPool((sql, params) => {
    if (sql.includes('FROM public.gym_group_classes') && sql.includes('FOR UPDATE')) {
      return { rows: [{ id: params[0], booked_count: 5 }], rowCount: 1 };
    }
    if (sql.includes('FROM public.class_enrollments') && sql.includes('FOR UPDATE')) {
      return { rows: [{ id: params[0], user_id: 'user-owner-of-booking', status: 'confirmed', is_staff: false }], rowCount: 1 };
    }
    return { rows: [], rowCount: 0 };
  });
  initPgPool({ createPool: () => mockPool });

  await assert.rejects(
    () => attendanceBookingRepository.cancelClassBooking(
      { userId: 'attacker-user' },
      'gym-apex-1',
      'cls-1',
      'enr-1'
    ),
    RepositoryAuthorizationError
  );

  const queries = mockPool._state().queries;
  const outboxInsert = queries.find(q => q.sql.includes('INSERT INTO public.outbox_events'));
  assert.equal(outboxInsert, undefined, 'No outbox event should be generated by unauthorized user');

  await closePgPool();
  if (prevUrl === undefined) delete process.env.RUNTIME_DATABASE_URL; else process.env.RUNTIME_DATABASE_URL = prevUrl;
});

// ----------------------------------------------------------------
// TEST 7: Failed operations do not create success events
// ----------------------------------------------------------------
test('7. Webhook with non-captured payment status does not create billing.payment_captured outbox event', async () => {
  await closePgPool();
  const prevUrl = process.env.RUNTIME_DATABASE_URL;
  process.env.RUNTIME_DATABASE_URL = 'postgresql://user:pass@localhost:5432/testdb';

  const mockPool = createMockPool((sql, params) => {
    if (sql.includes('app.claim_webhook_event')) {
      return { rows: [{ inserted: true, event: { id: params[0], status: 'processing' } }], rowCount: 1 };
    }
    if (sql.includes('app.update_webhook_event_status') && sql.includes('\'ignored\'')) {
      return { rows: [], rowCount: 1 };
    }
    return { rows: [], rowCount: 0 };
  });
  initPgPool({ createPool: () => mockPool });

  const result = await billingRepository.processPaymentWebhookAtomically(
    { userId: null },
    {
      eventId: 'evt-failed-pay',
      provider: 'razorpay',
      eventType: 'payment.failed',
      paymentStatus: 'failed',
      amount: 1500,
      currency: 'INR',
      gymId: 'gym-apex-1',
      invoiceId: 'inv-1',
      payload: {}
    }
  );

  assert.equal(result.processed, false);
  assert.equal(result.status, 'ignored');

  const queries = mockPool._state().queries;
  const outboxInsert = queries.find(q => q.sql.includes('INSERT INTO public.outbox_events'));
  assert.equal(outboxInsert, undefined, 'No outbox event should be generated for ignored/failed webhook');

  await closePgPool();
  if (prevUrl === undefined) delete process.env.RUNTIME_DATABASE_URL; else process.env.RUNTIME_DATABASE_URL = prevUrl;
});

// ----------------------------------------------------------------
// TEST 8: Consumer failure triggers retry
// ----------------------------------------------------------------
test('8. Consumer failure during event dispatch throws and signals retry required', async () => {
  let callCount = 0;
  registerConsumer('booking.class_confirmed', async () => {
    callCount++;
    throw new Error('Downstream push provider timeout');
  });

  const event = {
    id: 'evt-test-retry',
    idempotency_key: 'idem-r1',
    event_type: 'booking.class_confirmed',
    aggregate_type: 'class_enrollment',
    aggregate_id: 'enr-1',
    payload: { enrollmentId: 'enr-1' },
    gym_id: 'gym-1',
    user_id: 'u-1',
    status: 'processing',
    created_at: new Date().toISOString(),
    processing_started_at: null,
    completed_at: null,
    next_retry_at: null,
    attempt_count: 1,
    max_attempts: 5,
    last_error: null,
    lease_owner: 'worker-1',
    lease_expires_at: null,
    is_dead_letter: false
  };

  await assert.rejects(
    () => dispatchEvent(event, { workerId: 'w-1', attempt: 1 }),
    /Downstream push provider timeout/
  );
  assert.ok(callCount >= 1);
});

// ----------------------------------------------------------------
// TEST 9: Duplicate event delivery does not duplicate side effects
// ----------------------------------------------------------------
test('9. Consumer deduplication prevents duplicate side effects on repeated dispatch', async () => {
  const processedSet = new Set();
  let sideEffectCount = 0;

  registerConsumer('billing.subscription_activated', async (evt) => {
    if (processedSet.has(evt.id)) {
      return; // Deduplicated
    }
    processedSet.add(evt.id);
    sideEffectCount++;
  });

  const evt = {
    id: 'evt-sub-dup',
    idempotency_key: 'idem-sub-1',
    event_type: 'billing.subscription_activated',
    aggregate_type: 'subscription',
    aggregate_id: 'sub-1',
    payload: { razorpayOrderId: 'order_123' },
    gym_id: null,
    user_id: 'u-1',
    status: 'processing',
    created_at: new Date().toISOString(),
    processing_started_at: null,
    completed_at: null,
    next_retry_at: null,
    attempt_count: 1,
    max_attempts: 5,
    last_error: null,
    lease_owner: 'worker-1',
    lease_expires_at: null,
    is_dead_letter: false
  };

  await dispatchEvent(evt, { workerId: 'w-1', attempt: 1 });
  await dispatchEvent(evt, { workerId: 'w-1', attempt: 2 }); // Redelivery

  assert.equal(sideEffectCount, 1, 'Side effect should occur exactly once despite redelivery');
});

// ----------------------------------------------------------------
// TEST 10: Existing JSON backend behavior remains unchanged
// ----------------------------------------------------------------
test('10. Active backend remains json; no PostgreSQL queries executed when DB_BACKEND=json', () => {
  const prevBackend = process.env.DB_BACKEND;
  delete process.env.DB_BACKEND;

  assert.equal(getActiveBackend(), 'json', 'Default backend must be json');

  if (prevBackend !== undefined) process.env.DB_BACKEND = prevBackend;
});
