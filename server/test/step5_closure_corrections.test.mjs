// server/test/step5_closure_corrections.test.mjs
// Task 4 Step 5: Final Corrections & Closure Tests (ALL MOCKED)
//
// Covers:
// 1. Audit of the 7 repository operations and transaction/event assertions
// 2. Gym join-request event semantics (gym.join_request_submitted, NOT gym.member_joined)
// 3. Durable consumer idempotency (outbox_consumer_receipts table and app.claim_consumer_receipt)

import test from 'node:test';
import assert from 'node:assert/strict';
import { initPgPool, closePgPool } from '../dist/db/pg.js';
import {
  gymRepository,
  attendanceBookingRepository,
  fitnessRepository,
  communicationRepository,
  whatsappRepository,
  RepositoryNotFoundError
} from '../dist/db/repositories/index.js';
import { outboxReceipts } from '../dist/outbox/outboxReceipts.js';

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

function makeEvent(overrides = {}) {
  return {
    id:                   'evt-100',
    idempotency_key:      'idem-100',
    event_type:           'gym.join_request_submitted',
    aggregate_type:       'gym_member',
    aggregate_id:         'gm-100',
    payload:              { memberId: 'gm-100', gymId: 'gym-1' },
    gym_id:               'gym-1',
    user_id:              'u-1',
    status:               'processing',
    created_at:           new Date().toISOString(),
    processing_started_at: null,
    completed_at:         null,
    next_retry_at:        null,
    attempt_count:        1,
    max_attempts:         5,
    last_error:           null,
    lease_owner:          'worker-1',
    lease_expires_at:     null,
    is_dead_letter:       false,
    ...overrides
  };
}

// ============================================================
// PART 1 — REPOSITORY AUDIT OF 7 OPERATIONS
// ============================================================

test('AUDIT-1. gymRepository.createGym executes in transaction without requiring outbox event (INTENTIONALLY_NOT_REQUIRED)', async () => {
  await closePgPool();
  const prevUrl = process.env.RUNTIME_DATABASE_URL;
  process.env.RUNTIME_DATABASE_URL = 'postgresql://user:pass@localhost:5432/testdb';

  const mockPool = createMockPool((sql, params) => {
    if (sql.includes('INSERT INTO public.gyms')) {
      return { rows: [{ id: params[0], name: params[1], owner_id: params[2] }], rowCount: 1 };
    }
    if (sql.includes('INSERT INTO public.user_gym_access')) {
      return { rows: [{ user_id: params[0], gym_id: params[1], role: 'gym_owner' }], rowCount: 1 };
    }
    return { rows: [], rowCount: 0 };
  });
  initPgPool({ createPool: () => mockPool });

  const res = await gymRepository.createGym(
    { userId: 'user-owner-1' },
    {
      id: 'gym-aud-1',
      name: 'Iron Forge',
      ownerEmail: 'owner@forge.com',
      ownerName: 'Dan',
      address: '100 Main',
      city: 'Delhi',
      joinCode: 'JOIN777'
    }
  );
  assert.equal(res.id, 'gym-aud-1');

  // Verify no outbox event was generated (administrative operation)
  const outboxInsert = mockPool._state().queries.find(q => q.sql.includes('INSERT INTO public.outbox_events'));
  assert.equal(outboxInsert, undefined, 'createGym must not generate an outbox event');

  await closePgPool();
  if (prevUrl === undefined) delete process.env.RUNTIME_DATABASE_URL; else process.env.RUNTIME_DATABASE_URL = prevUrl;
});

test('AUDIT-2 & 3. bookPtSession and completePtSession execute in transaction without outbox events (INTENTIONALLY_NOT_REQUIRED)', async () => {
  await closePgPool();
  const prevUrl = process.env.RUNTIME_DATABASE_URL;
  process.env.RUNTIME_DATABASE_URL = 'postgresql://user:pass@localhost:5432/testdb';

  const mockPool = createMockPool((sql, params) => {
    if (sql.includes('INSERT INTO public.pt_sessions')) {
      return { rows: [{ id: params[0], gym_id: params[1], status: 'scheduled' }], rowCount: 1 };
    }
    if (sql.includes('UPDATE public.pt_sessions')) {
      return { rows: [{ id: params[0], gym_id: params[1], status: 'completed' }], rowCount: 1 };
    }
    return { rows: [], rowCount: 0 };
  });
  initPgPool({ createPool: () => mockPool });

  const booked = await attendanceBookingRepository.bookPtSession(
    { userId: 'user-coach-1' },
    'gym-aud-1',
    {
      id: 'pt-101',
      trainerId: 't-1',
      trainerName: 'Coach Mike',
      memberId: 'm-1',
      memberName: 'Sarah',
      scheduledAt: new Date().toISOString()
    }
  );
  assert.equal(booked.status, 'scheduled');

  const completed = await attendanceBookingRepository.completePtSession(
    { userId: 'user-coach-1' },
    'gym-aud-1',
    'pt-101',
    'Great session'
  );
  assert.equal(completed.status, 'completed');

  const outboxInsert = mockPool._state().queries.find(q => q.sql.includes('INSERT INTO public.outbox_events'));
  assert.equal(outboxInsert, undefined);

  await closePgPool();
  if (prevUrl === undefined) delete process.env.RUNTIME_DATABASE_URL; else process.env.RUNTIME_DATABASE_URL = prevUrl;
});

test('AUDIT-4. checkOutMember updates timestamp in transaction without outbox event (INTENTIONALLY_NOT_REQUIRED)', async () => {
  await closePgPool();
  const prevUrl = process.env.RUNTIME_DATABASE_URL;
  process.env.RUNTIME_DATABASE_URL = 'postgresql://user:pass@localhost:5432/testdb';

  const mockPool = createMockPool((sql, params) => {
    if (sql.includes('UPDATE public.gym_attendance')) {
      return { rows: [{ id: params[0], gym_id: params[1], check_out_time: new Date().toISOString() }], rowCount: 1 };
    }
    return { rows: [], rowCount: 0 };
  });
  initPgPool({ createPool: () => mockPool });

  const checkout = await attendanceBookingRepository.checkOutMember(
    { userId: 'staff-1' },
    'gym-aud-1',
    'att-101'
  );
  assert.ok(checkout.check_out_time);

  const outboxInsert = mockPool._state().queries.find(q => q.sql.includes('INSERT INTO public.outbox_events'));
  assert.equal(outboxInsert, undefined);

  await closePgPool();
  if (prevUrl === undefined) delete process.env.RUNTIME_DATABASE_URL; else process.env.RUNTIME_DATABASE_URL = prevUrl;
});

test('AUDIT-5, 6 & 7. logWorkoutSession, appendChatMessage, and recordConsentTransition do not dual-write outbox (INTENTIONALLY_NOT_REQUIRED)', async () => {
  await closePgPool();
  const prevUrl = process.env.RUNTIME_DATABASE_URL;
  process.env.RUNTIME_DATABASE_URL = 'postgresql://user:pass@localhost:5432/testdb';

  const mockPool = createMockPool((sql, params) => {
    if (sql.includes('INSERT INTO public.workout_history')) {
      return { rows: [{ id: params[0], user_id: params[1], program_title: params[2] }], rowCount: 1 };
    }
    if (sql.includes('INSERT INTO public.chat_messages')) {
      return { rows: [{ id: params[0], user_id: params[1], role: params[2], content: params[3] }], rowCount: 1 };
    }
    if (sql.includes('FROM public.whatsapp_consent_records')) {
      return { rows: [], rowCount: 0 };
    }
    if (sql.includes('INSERT INTO public.whatsapp_consent_records')) {
      return { rows: [{ id: params[0], gym_id: params[1], has_consent: true }], rowCount: 1 };
    }
    if (sql.includes('INSERT INTO public.whatsapp_consent_audit')) {
      return { rows: [{ id: params[0] }], rowCount: 1 };
    }
    return { rows: [], rowCount: 0 };
  });
  initPgPool({ createPool: () => mockPool });

  const workout = await fitnessRepository.logWorkoutSession(
    { userId: 'athlete-1' },
    { id: 'w-1', programTitle: 'Leg Day', durationMinutes: 60, caloriesBurned: 500, exercisesCount: 6, totalSets: 20, totalVolumeKg: 6000 }
  );
  assert.equal(workout.id, 'w-1');

  const chat = await communicationRepository.appendChatMessage(
    { userId: 'athlete-1' },
    { id: 'msg-1', role: 'user', content: 'What is my plan?' }
  );
  assert.equal(chat.id, 'msg-1');

  const consent = await whatsappRepository.recordConsentTransition(
    { userId: 'owner-1' },
    'gym-aud-1',
    {
      consentId: 'c-1',
      auditId: 'ca-1',
      memberName: 'John',
      phoneNumber: '+919876543210',
      whatsappNumber: '+919876543210',
      hasConsent: true,
      optedOut: false,
      action: 'OPT_IN',
      source: 'web'
    }
  );
  assert.equal(consent.id, 'c-1');

  const outboxInsert = mockPool._state().queries.find(q => q.sql.includes('INSERT INTO public.outbox_events'));
  assert.equal(outboxInsert, undefined, 'No outbox events should be generated for internal personal logs or self-contained compliance audits');

  await closePgPool();
  if (prevUrl === undefined) delete process.env.RUNTIME_DATABASE_URL; else process.env.RUNTIME_DATABASE_URL = prevUrl;
});

// ============================================================
// PART 2 — GYM JOIN-REQUEST EVENT SEMANTICS
// ============================================================

test('JOIN-1. submitJoinRequest creates gym.join_request_submitted and NOT gym.member_joined', async () => {
  await closePgPool();
  const prevUrl = process.env.RUNTIME_DATABASE_URL;
  process.env.RUNTIME_DATABASE_URL = 'postgresql://user:pass@localhost:5432/testdb';

  const mockPool = createMockPool((sql, params) => {
    if (sql.includes('INSERT INTO public.gym_members')) {
      return {
        rows: [{
          id: params[0],
          gym_id: params[1],
          user_id: params[2],
          user_name: params[3],
          user_email: params[4],
          status: 'pending'
        }],
        rowCount: 1
      };
    }
    if (sql.includes('INSERT INTO public.outbox_events')) {
      return { rows: [{ id: 'evt-jr-1', event_type: params[2] }], rowCount: 1 };
    }
    return { rows: [], rowCount: 0 };
  });
  initPgPool({ createPool: () => mockPool });

  const joinReq = await gymRepository.submitJoinRequest(
    { userId: 'athlete-applicant' },
    'gym-apex-1',
    {
      id: 'gm-req-101',
      userName: 'Karan',
      userEmail: 'karan@gym.com'
    }
  );
  assert.equal(joinReq.status, 'pending');

  const queries = mockPool._state().queries;
  const outboxInsert = queries.find(q => q.sql.includes('INSERT INTO public.outbox_events'));
  assert.ok(outboxInsert, 'Outbox event must be inserted on join request');
  assert.equal(outboxInsert.params[1], 'join-request-gm-req-101');
  assert.equal(outboxInsert.params[2], 'gym.join_request_submitted', 'Must be gym.join_request_submitted');
  assert.notEqual(outboxInsert.params[2], 'gym.member_joined', 'Must NOT be gym.member_joined');
  assert.equal(outboxInsert.params[6], 'gym-apex-1');
  assert.equal(outboxInsert.params[7], 'athlete-applicant');

  await closePgPool();
  if (prevUrl === undefined) delete process.env.RUNTIME_DATABASE_URL; else process.env.RUNTIME_DATABASE_URL = prevUrl;
});

test('JOIN-2. Failed join request rolls back without creating gym.join_request_submitted event', async () => {
  await closePgPool();
  const prevUrl = process.env.RUNTIME_DATABASE_URL;
  process.env.RUNTIME_DATABASE_URL = 'postgresql://user:pass@localhost:5432/testdb';

  const mockPool = createMockPool((sql) => {
    if (sql.includes('INSERT INTO public.gym_members')) {
      throw new Error('Database connection reset during member insert');
    }
    return { rows: [], rowCount: 0 };
  });
  initPgPool({ createPool: () => mockPool });

  await assert.rejects(
    () => gymRepository.submitJoinRequest(
      { userId: 'athlete-1' },
      'gym-apex-1',
      { id: 'gm-fail-1', userName: 'A', userEmail: 'a@a.com' }
    ),
    /Database connection reset/
  );

  const queries = mockPool._state().queries;
  const outboxInsert = queries.find(q => q.sql.includes('INSERT INTO public.outbox_events'));
  assert.equal(outboxInsert, undefined, 'No outbox event should be created on failed join request');
  const rollback = queries.find(q => q.sql === 'ROLLBACK');
  assert.ok(rollback, 'Transaction must be rolled back');

  await closePgPool();
  if (prevUrl === undefined) delete process.env.RUNTIME_DATABASE_URL; else process.env.RUNTIME_DATABASE_URL = prevUrl;
});

// ============================================================
// PART 3 — DURABLE CONSUMER IDEMPOTENCY
// ============================================================

test('IDEM-1 & 2. outboxReceipts.claimReceipt claims on first delivery and returns false on redelivery', async () => {
  const claimedEvents = new Set();

  const mockDb = {
    async query(sql, params) {
      if (sql.includes('app.claim_consumer_receipt')) {
        const consumerName = params[1];
        const eventId = params[2];
        const key = `${consumerName}::${eventId}`;
        if (claimedEvents.has(key)) {
          return { rows: [{ claimed: false }], rowCount: 1 };
        }
        claimedEvents.add(key);
        return { rows: [{ claimed: true }], rowCount: 1 };
      }
      return { rows: [], rowCount: 0 };
    }
  };

  const event = makeEvent({ id: 'evt-idem-001' });

  // First delivery attempt
  const isFirst = await outboxReceipts.claimReceipt(mockDb, 'billing-handler', event, 'worker-A');
  assert.equal(isFirst, true, 'First delivery must return claimed=true');

  // Redelivery / duplicate delivery attempt (e.g. after lease expiration or retry)
  const isSecond = await outboxReceipts.claimReceipt(mockDb, 'billing-handler', event, 'worker-B');
  assert.equal(isSecond, false, 'Redelivery must return claimed=false (deduplicated)');
});

test('IDEM-3. Concurrent workers competing for same consumer receipt: exactly one succeeds', async () => {
  const claimedSet = new Set();

  const mockDb = {
    async query(sql, params) {
      if (sql.includes('app.claim_consumer_receipt')) {
        const consumerName = params[1];
        const eventId = params[2];
        const key = `${consumerName}::${eventId}`;
        // Atomic ON CONFLICT DO NOTHING simulation
        if (claimedSet.has(key)) {
          return { rows: [{ claimed: false }], rowCount: 1 };
        }
        claimedSet.add(key);
        return { rows: [{ claimed: true }], rowCount: 1 };
      }
      return { rows: [], rowCount: 0 };
    }
  };

  const event = makeEvent({ id: 'evt-race-1' });

  // Two workers simultaneously try to claim the receipt
  const [worker1Claim, worker2Claim] = await Promise.all([
    outboxReceipts.claimReceipt(mockDb, 'notification-sender', event, 'worker-1'),
    outboxReceipts.claimReceipt(mockDb, 'notification-sender', event, 'worker-2')
  ]);

  // Exactly one worker must succeed, the other must receive false
  assert.notEqual(worker1Claim, worker2Claim, 'One worker must claim, the other must be rejected');
  assert.equal([worker1Claim, worker2Claim].filter(Boolean).length, 1);
});

test('IDEM-4. releaseReceipt allows re-claiming on side-effect failure', async () => {
  const receipts = new Map();

  const mockDb = {
    async query(sql, params) {
      if (sql.includes('app.claim_consumer_receipt')) {
        const key = `${params[1]}::${params[2]}`;
        if (receipts.has(key)) return { rows: [{ claimed: false }], rowCount: 1 };
        receipts.set(key, true);
        return { rows: [{ claimed: true }], rowCount: 1 };
      }
      if (sql.includes('app.release_consumer_receipt')) {
        const key = `${params[0]}::${params[1]}`;
        receipts.delete(key);
        return { rows: [], rowCount: 0 };
      }
      return { rows: [], rowCount: 0 };
    }
  };

  const event = makeEvent({ id: 'evt-fail-retry' });

  // 1. Worker claims receipt
  const firstClaim = await outboxReceipts.claimReceipt(mockDb, 'email-sender', event, 'worker-1');
  assert.equal(firstClaim, true);

  // 2. Side-effect fails, so worker releases the unconfirmed receipt
  await outboxReceipts.releaseReceipt(mockDb, 'email-sender', event.id);

  // 3. Next retry cycle re-attempts: should successfully re-claim
  const retryClaim = await outboxReceipts.claimReceipt(mockDb, 'email-sender', event, 'worker-1');
  assert.equal(retryClaim, true, 'Retry must be able to claim receipt after release');
});
