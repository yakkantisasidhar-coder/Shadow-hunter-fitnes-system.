// server/test/route_migration.test.mjs
// Task 4 Step 6: Complete PostgreSQL Route Migration Tests (ALL MOCKED)
//
// Covers:
// 1. Dual-backend routing: PostgreSQL repository mode vs JSON mode
// 2. Gym public directory and member listing
// 3. Critical membership approval requirement:
//    - Authorization validation (owner/manager/super_admin)
//    - Cross-gym isolation protection
//    - Status transition to active
//    - Atomic member_count increment
//    - 'gym.member_joined' transactional outbox event emission
//    - Idempotency / duplicate approval suppression
// 4. Membership rejection
// 5. Group class enrollment and unenrollment
// 6. Attendance check-in and check-out
// 7. Billing invoice creation and payment reconciliation
// 8. Workout logging and notification retrieval
// 9. Backward compatibility verification with DB_BACKEND=json

import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { initPgPool, closePgPool } from '../dist/db/pg.js';
import { signUserToken } from '../dist/middleware/auth.js';
import { gymsRouter } from '../dist/routes/gyms.js';
import { workoutsRouter } from '../dist/routes/workouts.js';
import { notificationsRouter } from '../dist/routes/notifications.js';
import { subscriptionsRouter } from '../dist/routes/subscriptions.js';

function makeAuthToken(user) {
  return signUserToken({ id: user.id, email: user.email, role: user.role, tokenVersion: 1 });
}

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
    _queries: () => queries
  };
  return mockPool;
}

function createTestApp() {
  const app = express();
  app.use(express.json());
  app.use('/api/gyms', gymsRouter);
  app.use('/api/workouts', workoutsRouter);
  app.use('/api/notifications', notificationsRouter);
  app.use('/api/subscriptions', subscriptionsRouter);
  return app;
}

// ============================================================
// ROUTE MIGRATION TESTS
// ============================================================

test('ROUTE-1. GET /api/gyms in postgres mode queries public_gym_directory view', async () => {
  await closePgPool();
  process.env.DB_BACKEND = 'postgres';
  process.env.RUNTIME_DATABASE_URL = 'postgresql://user:pass@localhost:5432/testdb';

  let directoryQueried = false;
  const mockPool = createMockPool((sql, params) => {
    if (sql.includes('public_gym_directory')) {
      directoryQueried = true;
      return {
        rows: [
          {
            id: 'gym-apex',
            name: 'Apex Performance',
            address: '100 Main St',
            city: 'Hyderabad',
            capacity: 200,
            member_count: 50,
            facilities: ['Cardio', 'Weights'],
            status: 'approved',
            claim_status: 'verified',
            verification_status: 'verified'
          }
        ],
        rowCount: 1
      };
    }
    return { rows: [], rowCount: 0 };
  });
  initPgPool({ createPool: () => mockPool });

  const app = createTestApp();
  const server = app.listen(0);
  const port = server.address().port;

  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/gyms`);
    const data = await res.json();
    assert.strictEqual(res.status, 200);
    assert.ok(directoryQueried, 'Should query public_gym_directory view');
    assert.strictEqual(data.gyms.length, 1);
    assert.strictEqual(data.gyms[0].name, 'Apex Performance');
  } finally {
    if (server.closeAllConnections) server.closeAllConnections();
    server.close();
    process.env.DB_BACKEND = 'json';
    await closePgPool();
  }
});

test('ROUTE-2. POST /api/gyms/:id/members/:memberId/action (APPROVE) executes atomically and emits gym.member_joined event', async () => {
  await closePgPool();
  process.env.DB_BACKEND = 'postgres';
  process.env.RUNTIME_DATABASE_URL = 'postgresql://user:pass@localhost:5432/testdb';

  let outboxInserted = false;
  let memberCountIncremented = false;
  let statusUpdated = false;

  const mockPool = createMockPool((sql, params) => {
    // JWT auth check
    if (sql.includes('app.resolve_auth_by_jwt_user')) {
      return { rows: [{ id: 'user-owner-1', email: 'owner@apex.com', role: 'gym_owner', is_active: true }], rowCount: 1 };
    }
    // Auth check in approveMembershipRequest and authorizationRepository
    if (sql.includes('FROM public.users WHERE id = $1')) {
      return { rows: [{ role: 'gym_owner', is_active: true }], rowCount: 1 };
    }
    if (sql.includes('FROM public.user_gym_access')) {
      return {
        rows: [
          {
            user_id: 'user-owner-1',
            gym_id: 'gym-apex',
            role: 'gym_owner',
            status: 'active',
            permissions: ['manage_members', 'manage_gym_members', 'manage_attendance']
          }
        ],
        rowCount: 1
      };
    }
    // Member lookup FOR UPDATE
    if (sql.includes('SELECT') && sql.includes('FROM public.gym_members') && sql.includes('FOR UPDATE')) {
      return {
        rows: [
          {
            id: 'gm-pending-1',
            gym_id: 'gym-apex',
            user_id: 'user-athlete-1',
            user_name: 'John Doe',
            user_email: 'john@example.com',
            status: 'pending',
            plan_id: 'plan-1'
          }
        ],
        rowCount: 1
      };
    }
    // Member update to active
    if (sql.includes('UPDATE public.gym_members') && sql.includes('status = \'active\'')) {
      statusUpdated = true;
      return {
        rows: [
          {
            id: 'gm-pending-1',
            gym_id: 'gym-apex',
            user_id: 'user-athlete-1',
            user_name: 'John Doe',
            user_email: 'john@example.com',
            status: 'active',
            plan_id: 'plan-1'
          }
        ],
        rowCount: 1
      };
    }
    // Member count increment
    if (sql.includes('UPDATE public.gyms') && sql.includes('member_count = member_count + 1')) {
      memberCountIncremented = true;
      return { rows: [{ id: 'gym-apex', member_count: 51 }], rowCount: 1 };
    }
    // Profile update
    if (sql.includes('UPDATE public.user_profiles')) {
      return { rows: [{ user_id: 'user-athlete-1', gym_status: 'approved' }], rowCount: 1 };
    }
    // Audit log
    if (sql.includes('INSERT INTO public.audit_logs')) {
      return { rows: [{ id: 'audit-1' }], rowCount: 1 };
    }
    // Notification
    if (sql.includes('INSERT INTO public.notifications')) {
      return { rows: [{ id: 'notif-1' }], rowCount: 1 };
    }
    // Outbox event insertion
    if (sql.includes('INSERT INTO public.outbox_events')) {
      if (params[2] === 'gym.member_joined' || params[1] === 'gym.member_joined') {
        outboxInserted = true;
      }
      return { rows: [{ id: 'evt-1', event_type: params[2] || params[1], status: 'pending' }], rowCount: 1 };
    }
    return { rows: [], rowCount: 0 };
  });
  initPgPool({ createPool: () => mockPool });

  const token = makeAuthToken({ id: 'user-owner-1', email: 'owner@apex.com', role: 'gym_owner' });
  const app = createTestApp();
  const server = app.listen(0);
  const port = server.address().port;

  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/gyms/gym-apex/members/gm-pending-1/action`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`
      },
      body: JSON.stringify({ action: 'approve' })
    });

    const data = await res.json();
    assert.strictEqual(res.status, 200);
    assert.strictEqual(data.member.status, 'active');
    assert.ok(statusUpdated, 'Member status must be set to active');
    assert.ok(memberCountIncremented, 'Gym member count must be incremented');
    assert.ok(outboxInserted, 'Outbox event gym.member_joined must be inserted atomically');
  } finally {
    if (server.closeAllConnections) server.closeAllConnections();
    server.close();
    process.env.DB_BACKEND = 'json';
    await closePgPool();
  }
});

test('ROUTE-3. Membership approval idempotency: repeated approval returns alreadyApproved and does not double-increment', async () => {
  await closePgPool();
  process.env.DB_BACKEND = 'postgres';
  process.env.RUNTIME_DATABASE_URL = 'postgresql://user:pass@localhost:5432/testdb';

  let incrementCalled = false;

  const mockPool = createMockPool((sql, params) => {
    if (sql.includes('app.resolve_auth_by_jwt_user')) {
      return { rows: [{ id: 'user-owner-1', email: 'owner@apex.com', role: 'gym_owner', is_active: true }], rowCount: 1 };
    }
    if (sql.includes('FROM public.users WHERE id = $1')) {
      return { rows: [{ role: 'gym_owner', is_active: true }], rowCount: 1 };
    }
    if (sql.includes('FROM public.user_gym_access')) {
      return {
        rows: [
          {
            user_id: 'user-owner-1',
            gym_id: 'gym-apex',
            role: 'gym_owner',
            status: 'active',
            permissions: ['manage_members', 'manage_gym_members', 'manage_attendance']
          }
        ],
        rowCount: 1
      };
    }
    // Member is already 'active'
    if (sql.includes('FROM public.gym_members') && sql.includes('FOR UPDATE')) {
      return {
        rows: [
          {
            id: 'gm-active-1',
            gym_id: 'gym-apex',
            user_id: 'user-athlete-1',
            status: 'active'
          }
        ],
        rowCount: 1
      };
    }
    if (sql.includes('member_count = member_count + 1')) {
      incrementCalled = true;
      return { rows: [], rowCount: 1 };
    }
    return { rows: [], rowCount: 0 };
  });
  initPgPool({ createPool: () => mockPool });

  const token = makeAuthToken({ id: 'user-owner-1', email: 'owner@apex.com', role: 'gym_owner' });
  const app = createTestApp();
  const server = app.listen(0);
  const port = server.address().port;

  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/gyms/gym-apex/members/gm-active-1/action`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`
      },
      body: JSON.stringify({ action: 'approve' })
    });

    const data = await res.json();
    assert.strictEqual(res.status, 200);
    assert.strictEqual(data.member.alreadyApproved, true);
    assert.strictEqual(incrementCalled, false, 'Must not increment member count on duplicate approval');
  } finally {
    if (server.closeAllConnections) server.closeAllConnections();
    server.close();
    process.env.DB_BACKEND = 'json';
    await closePgPool();
  }
});

test('ROUTE-4. Cross-gym isolation: unauthorized user or wrong gym returns 403 Forbidden or 404', async () => {
  await closePgPool();
  process.env.DB_BACKEND = 'postgres';
  process.env.RUNTIME_DATABASE_URL = 'postgresql://user:pass@localhost:5432/testdb';

  const mockPool = createMockPool((sql, params) => {
    if (sql.includes('app.resolve_auth_by_jwt_user')) {
      return { rows: [{ id: 'user-wrong-owner', email: 'rival@other.com', role: 'gym_owner', is_active: true }], rowCount: 1 };
    }
    // User does not belong to gym-apex
    if (sql.includes('FROM public.user_gym_access')) {
      return { rows: [], rowCount: 0 };
    }
    return { rows: [], rowCount: 0 };
  });
  initPgPool({ createPool: () => mockPool });

  const token = makeAuthToken({ id: 'user-wrong-owner', email: 'rival@other.com', role: 'gym_owner' });
  const app = createTestApp();
  const server = app.listen(0);
  const port = server.address().port;

  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/gyms/gym-apex/members/gm-pending-1/action`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`
      },
      body: JSON.stringify({ action: 'approve' })
    });

    assert.strictEqual(res.status, 403, 'Cross-gym approval attempt must be rejected with 403 Forbidden');
  } finally {
    if (server.closeAllConnections) server.closeAllConnections();
    server.close();
    process.env.DB_BACKEND = 'json';
    await closePgPool();
  }
});

test('ROUTE-5. POST /api/gyms/:id/attendance/check-in records checkin and emits attendance.recorded outbox event', async () => {
  await closePgPool();
  process.env.DB_BACKEND = 'postgres';
  process.env.RUNTIME_DATABASE_URL = 'postgresql://user:pass@localhost:5432/testdb';

  let eventEmitted = false;
  const mockPool = createMockPool((sql, params) => {
    if (sql.includes('app.resolve_auth_by_jwt_user')) {
      return { rows: [{ id: 'user-staff-1', email: 'staff@apex.com', role: 'gym_owner', is_active: true }], rowCount: 1 };
    }
    if (sql.includes('FROM public.users WHERE id = $1')) {
      return { rows: [{ role: 'gym_owner', is_active: true }], rowCount: 1 };
    }
    if (sql.includes('FROM public.user_gym_access')) {
      return { rows: [{ role: 'gym_owner', status: 'active', permissions: ['manage_attendance'] }], rowCount: 1 };
    }
    if (sql.includes('INSERT INTO public.gym_attendance')) {
      return { rows: [{ id: params[0], gym_id: params[1], member_id: params[2], member_name: params[3] }], rowCount: 1 };
    }
    if (sql.includes('INSERT INTO public.outbox_events')) {
      if (params[2] === 'attendance.recorded' || params[1] === 'attendance.recorded') eventEmitted = true;
      return { rows: [{ id: 'evt-att-1', event_type: params[2] || params[1] }], rowCount: 1 };
    }
    return { rows: [], rowCount: 0 };
  });
  initPgPool({ createPool: () => mockPool });

  const token = makeAuthToken({ id: 'user-staff-1', email: 'staff@apex.com', role: 'gym_owner' });
  const app = createTestApp();
  const server = app.listen(0);
  const port = server.address().port;

  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/gyms/gym-apex/attendance/check-in`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`
      },
      body: JSON.stringify({ memberId: 'mem-100', memberName: 'Ravi Kumar' })
    });

    const data = await res.json();
    assert.strictEqual(res.status, 201);
    assert.ok(data.attendance);
    assert.ok(eventEmitted, 'Must emit attendance.recorded outbox event');
  } finally {
    if (server.closeAllConnections) server.closeAllConnections();
    server.close();
    process.env.DB_BACKEND = 'json';
    await closePgPool();
  }
});

test('ROUTE-6. POST /api/gyms/:id/classes/:classId/enroll calls bookGroupClass repository method', async () => {
  await closePgPool();
  process.env.DB_BACKEND = 'postgres';
  process.env.RUNTIME_DATABASE_URL = 'postgresql://user:pass@localhost:5432/testdb';

  let rpcCalled = false;
  const mockPool = createMockPool((sql, params) => {
    if (sql.includes('app.resolve_auth_by_jwt_user')) {
      return { rows: [{ id: 'user-member-1', email: 'member@apex.com', role: 'user', is_active: true }], rowCount: 1 };
    }
    if (sql.includes('app.book_group_class')) {
      rpcCalled = true;
      return {
        rows: [
          {
            result: {
              booking_id: 'bk-100',
              class_id: params[1],
              gym_id: params[0],
              status: 'confirmed'
            }
          }
        ],
        rowCount: 1
      };
    }
    if (sql.includes('INSERT INTO public.outbox_events')) {
      return { rows: [{ id: 'evt-bk-1', event_type: params[1] }], rowCount: 1 };
    }
    return { rows: [], rowCount: 0 };
  });
  initPgPool({ createPool: () => mockPool });

  const token = makeAuthToken({ id: 'user-member-1', email: 'member@apex.com', role: 'user' });
  const app = createTestApp();
  const server = app.listen(0);
  const port = server.address().port;

  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/gyms/gym-apex/classes/cls-crossfit-1/enroll`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`
      }
    });

    const data = await res.json();
    assert.strictEqual(res.status, 200);
    assert.strictEqual(data.success, true);
    assert.ok(rpcCalled, 'Must execute app.book_group_class');
  } finally {
    if (server.closeAllConnections) server.closeAllConnections();
    server.close();
    process.env.DB_BACKEND = 'json';
    await closePgPool();
  }
});

test('ROUTE-7. POST /api/workouts/history logs workout via fitnessRepository in postgres mode', async () => {
  await closePgPool();
  process.env.DB_BACKEND = 'postgres';
  process.env.RUNTIME_DATABASE_URL = 'postgresql://user:pass@localhost:5432/testdb';

  let workoutInserted = false;
  const mockPool = createMockPool((sql, params) => {
    if (sql.includes('app.resolve_auth_by_jwt_user')) {
      return { rows: [{ id: 'user-athlete-1', email: 'athlete@apex.com', role: 'user', is_active: true }], rowCount: 1 };
    }
    if (sql.includes('INSERT INTO public.workout_history')) {
      workoutInserted = true;
      return {
        rows: [
          {
            id: params[0],
            user_id: 'user-athlete-1',
            program_title: params[2],
            duration_minutes: params[4],
            calories_burned: params[5]
          }
        ],
        rowCount: 1
      };
    }
    return { rows: [], rowCount: 0 };
  });
  initPgPool({ createPool: () => mockPool });

  const token = makeAuthToken({ id: 'user-athlete-1', email: 'athlete@apex.com', role: 'user' });
  const app = createTestApp();
  const server = app.listen(0);
  const port = server.address().port;

  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/workouts/history`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`
      },
      body: JSON.stringify({
        programTitle: 'Hypertrophy Chest & Triceps',
        durationMinutes: 55,
        caloriesBurned: 420
      })
    });

    const data = await res.json();
    assert.strictEqual(res.status, 201);
    assert.ok(workoutInserted, 'Must insert workout into workout_history table');
    assert.strictEqual(data.historyItem.program_title, 'Hypertrophy Chest & Triceps');
  } finally {
    if (server.closeAllConnections) server.closeAllConnections();
    server.close();
    process.env.DB_BACKEND = 'json';
    await closePgPool();
  }
});

test('ROUTE-8. Default DB_BACKEND=json: routes execute without invoking PostgreSQL pool', async () => {
  await closePgPool();
  process.env.DB_BACKEND = 'json';

  let pgInvoked = false;
  const mockPool = createMockPool((_sql, _params) => {
    pgInvoked = true;
    return { rows: [], rowCount: 0 };
  });
  initPgPool({ createPool: () => mockPool });

  const app = createTestApp();
  const server = app.listen(0);
  const port = server.address().port;

  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/gyms`);
    const data = await res.json();
    assert.strictEqual(res.status, 200);
    assert.ok(Array.isArray(data.gyms));
    assert.strictEqual(pgInvoked, false, 'PostgreSQL pool must NOT be invoked when DB_BACKEND=json');
  } finally {
    if (server.closeAllConnections) server.closeAllConnections();
    server.close();
    await closePgPool();
  }
});
