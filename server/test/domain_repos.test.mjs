// server/test/domain_repos.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { initPgPool, closePgPool, getActiveBackend } from '../dist/db/pg.js';
import {
  gymRepository,
  trainerRepository,
  fitnessRepository,
  billingRepository,
  attendanceBookingRepository,
  communicationRepository,
  RepositoryConflictError,
  RepositoryValidationError,
  RepositoryAuthorizationError
} from '../dist/db/repositories/index.js';

function createDomainMockPool(handler) {
  const queries = [];
  let releasedCount = 0;

  const mockClient = {
    async query(sql, params) {
      queries.push({ sql, params });
      if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK' || sql.includes('set_config')) {
        return { rows: [], rowCount: 0 };
      }
      return handler(sql, params);
    },
    release() {
      releasedCount++;
    }
  };

  const mockPool = {
    on() {},
    async connect() {
      return mockClient;
    },
    async query(sql, params) {
      return handler(sql, params);
    },
    async end() {},
    _state: () => ({ queries, releasedCount })
  };

  return mockPool;
}

test('1 & 4. Public gym directory uses sanitized view and gym CRUD uses transaction-local gym context', async () => {
  await closePgPool();
  const prevUrl = process.env.RUNTIME_DATABASE_URL;
  process.env.RUNTIME_DATABASE_URL = 'postgresql://user:pass@localhost:5432/testdb';

  const mockPool = createDomainMockPool((sql, params) => {
    if (sql.includes('FROM public.public_gym_directory')) {
      return {
        rows: [{
          id: 'gym-apex-1',
          name: 'Apex Performance',
          address: '100 Main St',
          city: 'Mumbai',
          capacity: 200,
          member_count: 50,
          facilities: ['Squat Racks'],
          status: 'active',
          claim_status: 'verified',
          verification_status: 'verified'
        }],
        rowCount: 1
      };
    }
    if (sql.includes('INSERT INTO public.gyms')) {
      return { rows: [{ id: params[0], name: params[1], owner_id: params[2] }], rowCount: 1 };
    }
    return { rows: [], rowCount: 0 };
  });
  initPgPool({ createPool: () => mockPool });

  const pubs = await gymRepository.listPublicDirectory({ limit: 10, offset: 0 });
  assert.equal(pubs.length, 1);
  assert.equal('ownerEmail' in pubs[0], false);
  assert.equal('joinCode' in pubs[0], false);

  const created = await gymRepository.createGym(
    { userId: 'user-owner-1' },
    {
      id: 'gym-new-1',
      name: 'Iron Vault',
      ownerEmail: 'owner@iron.com',
      ownerName: 'Owner',
      address: 'Addr',
      city: 'Delhi',
      joinCode: 'JOIN123'
    }
  );
  assert.equal(created.id, 'gym-new-1');

  const state = mockPool._state();
  const gymSetConfig = state.queries.filter(q => q.sql.includes('set_config'))[1];
  assert.deepEqual(gymSetConfig.params, ['user-owner-1', 'gym-new-1']);
  assert.equal(state.releasedCount, 2);

  await closePgPool();
  if (prevUrl === undefined) delete process.env.RUNTIME_DATABASE_URL; else process.env.RUNTIME_DATABASE_URL = prevUrl;
});

test('2 & 6. Trainer repository enforces parameterized SQL, trainer-student join, and claim_trainer_profile RPC', async () => {
  await closePgPool();
  const prevUrl = process.env.RUNTIME_DATABASE_URL;
  process.env.RUNTIME_DATABASE_URL = 'postgresql://user:pass@localhost:5432/testdb';

  const mockPool = createDomainMockPool((sql, params) => {
    if (sql.includes('app.claim_trainer_profile($1)')) {
      return { rows: [{ result: { success: true, effectiveRole: 'trainer', trainerId: 'trainer-1' } }], rowCount: 1 };
    }
    if (sql.includes('FROM public.gym_members m')) {
      return { rows: [{ id: 'gm-1', user_name: 'Sarah Jenkins', assigned_trainer_id: params[1] }], rowCount: 1 };
    }
    return { rows: [], rowCount: 0 };
  });
  initPgPool({ createPool: () => mockPool });

  const claimRes = await trainerRepository.claimTrainerProfile({ userId: 'user-coach-1' }, 'trainer-1');
  assert.equal(claimRes.effectiveRole, 'trainer');

  const clients = await trainerRepository.listAssignedClients({ userId: 'user-coach-1' }, 'gym-apex-1', 'trainer-1');
  assert.equal(clients.length, 1);
  assert.equal(clients[0].id, 'gm-1');

  const state = mockPool._state();
  const clientQuery = state.queries.find(q => q.sql.includes('FROM public.gym_members m'));
  assert.deepEqual(clientQuery.params, ['gym-apex-1', 'trainer-1', 'user-coach-1']);

  await closePgPool();
  if (prevUrl === undefined) delete process.env.RUNTIME_DATABASE_URL; else process.env.RUNTIME_DATABASE_URL = prevUrl;
});

test('5. User-level isolation in fitnessRepository & communicationRepository binds ctx.userId', async () => {
  await closePgPool();
  const prevUrl = process.env.RUNTIME_DATABASE_URL;
  process.env.RUNTIME_DATABASE_URL = 'postgresql://user:pass@localhost:5432/testdb';

  const mockPool = createDomainMockPool((sql, params) => {
    if (sql.includes('INSERT INTO public.workout_history')) {
      return { rows: [{ id: params[0], user_id: params[1], program_title: params[2] }], rowCount: 1 };
    }
    if (sql.includes('FROM public.notifications')) {
      return { rows: [{ id: 'n1', user_id: params[0] }], rowCount: 1 };
    }
    return { rows: [], rowCount: 0 };
  });
  initPgPool({ createPool: () => mockPool });

  const logged = await fitnessRepository.logWorkoutSession(
    { userId: 'user-athlete-1' },
    { id: 'wh-1', programTitle: 'Push Day', durationMinutes: 45, caloriesBurned: 350, exercisesCount: 5, totalSets: 18, totalVolumeKg: 4500 }
  );
  assert.equal(logged.user_id, 'user-athlete-1');

  const notifs = await communicationRepository.listOwnNotifications({ userId: 'user-athlete-1' });
  assert.equal(notifs[0].user_id, 'user-athlete-1');

  await assert.rejects(
    () => fitnessRepository.listOwnWorkoutHistory({ userId: null }),
    RepositoryAuthorizationError
  );

  await closePgPool();
  if (prevUrl === undefined) delete process.env.RUNTIME_DATABASE_URL; else process.env.RUNTIME_DATABASE_URL = prevUrl;
});

test('3 & 9. Group class booking uses app.book_group_class, maps capacity conflict (SH001), and cancelClassBooking decrements safely', async () => {
  await closePgPool();
  const prevUrl = process.env.RUNTIME_DATABASE_URL;
  process.env.RUNTIME_DATABASE_URL = 'postgresql://user:pass@localhost:5432/testdb';

  let simulateFull = false;
  const mockPool = createDomainMockPool((sql, params) => {
    if (sql.includes('app.book_group_class')) {
      if (simulateFull) {
        const err = new Error('Class is fully booked');
        err.code = 'SH001';
        throw err;
      }
      return { rows: [{ result: { success: true, enrollmentId: 'enr-1', newBookedCount: 5 } }], rowCount: 1 };
    }
    if (sql.includes('FROM public.gym_group_classes') && sql.includes('FOR UPDATE')) {
      return { rows: [{ id: params[0], booked_count: 5 }], rowCount: 1 };
    }
    // Lock enrollment row (SELECT ... FOR UPDATE on class_enrollments)
    if (sql.includes('FROM public.class_enrollments') && sql.includes('FOR UPDATE')) {
      return { rows: [{ id: 'enr-1', user_id: 'user-member-1', status: 'confirmed', is_staff: false }], rowCount: 1 };
    }
    if (sql.includes('UPDATE public.class_enrollments')) {
      return { rows: [{ id: 'enr-1', status: 'cancelled' }], rowCount: 1 };
    }
    return { rows: [], rowCount: 0 };
  });
  initPgPool({ createPool: () => mockPool });

  const booked = await attendanceBookingRepository.bookGroupClass(
    { userId: 'user-member-1', gymId: 'gym-apex-1' },
    { gymId: 'gym-apex-1', classId: 'cls-1', bookingType: 'registered', memberId: 'gm-1' }
  );
  assert.equal(booked.enrollmentId, 'enr-1');

  simulateFull = true;
  await assert.rejects(
    () => attendanceBookingRepository.bookGroupClass(
      { userId: 'user-member-2', gymId: 'gym-apex-1' },
      { gymId: 'gym-apex-1', classId: 'cls-1', bookingType: 'registered', memberId: 'gm-2' }
    ),
    RepositoryConflictError
  );

  const cancelled = await attendanceBookingRepository.cancelClassBooking(
    { userId: 'user-member-1' },
    'gym-apex-1',
    'cls-1',
    'enr-1'
  );
  assert.equal(cancelled.cancelled, true);
  assert.equal(cancelled.alreadyCancelled, false);
  const decQuery = mockPool._state().queries.find(q => q.sql.includes('GREATEST(0, booked_count - 1)'));
  assert.ok(decQuery);

  await closePgPool();
  if (prevUrl === undefined) delete process.env.RUNTIME_DATABASE_URL; else process.env.RUNTIME_DATABASE_URL = prevUrl;
});

test('3, 8, 10 & 11. Billing invoice lock + rollback, FK cross-gym rejection (23503), and payment/webhook idempotency', async () => {
  await closePgPool();
  const prevUrl = process.env.RUNTIME_DATABASE_URL;
  process.env.RUNTIME_DATABASE_URL = 'postgresql://user:pass@localhost:5432/testdb';

  let failPaymentInsert = false;
  let simulateCrossGymFk = false;
  const mockPool = createDomainMockPool((sql, params) => {
    if (sql.includes('FROM public.gym_invoices') && sql.includes('FOR UPDATE')) {
      return { rows: [{ amount: '2500.00', paid_amount: '1000.00' }], rowCount: 1 };
    }
    if (sql.includes('INSERT INTO public.gym_payments')) {
      if (failPaymentInsert) {
        const err = new Error('Simulated payment write error');
        throw err;
      }
      if (simulateCrossGymFk) {
        const err = new Error('violates foreign key constraint');
        err.code = '23503';
        throw err;
      }
      return { rows: [{ id: params[0], amount: params[4] }], rowCount: 1 };
    }
    if (sql.includes('app.claim_webhook_event')) {
      // Simulate duplicate webhook on second call
      if (params[0] === 'evt_dup') return { rows: [{ inserted: false, event: null }], rowCount: 1 };
      return { rows: [{ inserted: true, event: { id: params[0], status: 'created' } }], rowCount: 1 };
    }
    return { rows: [], rowCount: 0 };
  });
  initPgPool({ createPool: () => mockPool });

  // Successful partial/full invoice payment
  const paid = await billingRepository.recordGymPayment(
    { userId: 'user-owner-1' },
    'gym-apex-1',
    { id: 'pay-g1', memberName: 'Sarah', amount: 1500, paymentMethod: 'upi', receiptNumber: 'REC-1', invoiceId: 'inv-1' }
  );
  assert.equal(paid.id, 'pay-g1');
  const invUpdate = mockPool._state().queries.find(q => q.sql.includes('UPDATE public.gym_invoices'));
  assert.equal(invUpdate.params[2], 2500);
  assert.equal(invUpdate.params[3], 'paid');

  // Rollback on payment insert failure
  failPaymentInsert = true;
  await assert.rejects(
    () => billingRepository.recordGymPayment(
      { userId: 'user-owner-1' },
      'gym-apex-1',
      { id: 'pay-g2', memberName: 'Sarah', amount: 500, paymentMethod: 'cash', receiptNumber: 'REC-2', invoiceId: 'inv-1' }
    ),
    /Simulated payment write error/
  );
  const queries = mockPool._state().queries;
  assert.equal(queries[queries.length - 1].sql, 'ROLLBACK');
  failPaymentInsert = false;

  // Cross-gym FK error mapped cleanly
  simulateCrossGymFk = true;
  await assert.rejects(
    () => billingRepository.recordGymPayment(
      { userId: 'user-owner-1' },
      'gym-apex-1',
      { id: 'pay-g3', memberName: 'Cross', amount: 500, paymentMethod: 'cash', receiptNumber: 'REC-3' }
    ),
    RepositoryValidationError
  );
  simulateCrossGymFk = false;

  // Webhook idempotency
  const wh1 = await billingRepository.recordWebhookEventIdempotent(
    { userId: null },
    { id: 'evt_1', provider: 'razorpay', eventType: 'payment.captured', payload: {} }
  );
  assert.equal(wh1.inserted, true);

  const whDup = await billingRepository.recordWebhookEventIdempotent(
    { userId: null },
    { id: 'evt_dup', provider: 'razorpay', eventType: 'payment.captured', payload: {} }
  );
  assert.equal(whDup.inserted, false);

  await closePgPool();
  if (prevUrl === undefined) delete process.env.RUNTIME_DATABASE_URL; else process.env.RUNTIME_DATABASE_URL = prevUrl;
});

test('12. Default backend remains json', () => {
  const prev = process.env.DB_BACKEND;
  delete process.env.DB_BACKEND;
  assert.equal(getActiveBackend(), 'json');
  if (prev !== undefined) process.env.DB_BACKEND = prev;
});
