import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import jwt from 'jsonwebtoken';

const TEST_JWT_SECRET = 'test_jwt_secret_for_pt_sessions_auth_regression_2026_key';
process.env.JWT_SECRET = TEST_JWT_SECRET;
process.env.NODE_ENV = 'test';

const { initPgPool, closePgPool } = await import('../dist/db/pg.js');
const { dbStore } = await import('../dist/db/store.js');
const { gymsRouter } = await import('../dist/routes/gyms.js');
const { attendanceBookingRepository } = await import('../dist/db/repositories/attendanceBookingRepository.js');

function makeToken(user) {
  return jwt.sign(
    { id: user.id, email: user.email, role: user.role, tokenVersion: 1 },
    TEST_JWT_SECRET,
    { expiresIn: '1h' }
  );
}

function createMockPool(handler) {
  const mockClient = {
    async query(sql, params) {
      if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK' || sql.includes('set_config')) {
        return { rows: [], rowCount: 0 };
      }
      return handler(sql, params);
    },
    release() {}
  };
  return {
    on() {},
    async connect() { return mockClient; },
    async query(sql, params) { return handler(sql, params); },
    async end() {}
  };
}

function createTestApp() {
  const app = express();
  app.use(express.json());
  app.use('/api/gyms', gymsRouter);
  return app;
}

async function withServer(app, fn) {
  const server = await new Promise((resolve) => {
    const s = app.listen(0, () => resolve(s));
  });
  const port = server.address().port;
  try {
    return await fn(`http://127.0.0.1:${port}`);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

test('SEC-6B-006 PostgreSQL mode: enforces gym and role authorization on GET /api/gyms/:id/pt/sessions before repository access', async () => {
  await closePgPool();
  const prevBackend = process.env.DB_BACKEND;
  const prevRuntimeUrl = process.env.RUNTIME_DATABASE_URL;
  process.env.DB_BACKEND = 'postgres';
  process.env.RUNTIME_DATABASE_URL = 'postgresql://shadow_app_runtime:test@localhost:5432/testdb';

  const usersById = {
    'pg-owner-a': { id: 'pg-owner-a', email: 'ownerA@test.local', role: 'gym_owner', is_active: true, is_suspended: false, token_version: 1 },
    'pg-trainer-a': { id: 'pg-trainer-a', email: 'trainerA@test.local', role: 'trainer', is_active: true, is_suspended: false, token_version: 1 },
    'pg-member-a': { id: 'pg-member-a', email: 'memberA@test.local', role: 'individual', is_active: true, is_suspended: false, token_version: 1 },
    'pg-owner-b': { id: 'pg-owner-b', email: 'ownerB@test.local', role: 'gym_owner', is_active: true, is_suspended: false, token_version: 1 },
    'pg-unaffiliated': { id: 'pg-unaffiliated', email: 'solo@test.local', role: 'individual', is_active: true, is_suspended: false, token_version: 1 },
    'pg-super-admin': { id: 'pg-super-admin', email: 'admin@test.local', role: 'super_admin', is_active: true, is_suspended: false, token_version: 1 }
  };

  const gymAccess = {
    'pg-owner-a:gym-a': { role: 'gym_owner', status: 'active', permissions: ['manage_personal_training'] },
    'pg-trainer-a:gym-a': { role: 'trainer', status: 'active', permissions: ['manage_personal_training'] },
    'pg-owner-b:gym-b': { role: 'gym_owner', status: 'active', permissions: ['manage_personal_training'] }
  };

  const gymMembers = {
    'pg-member-a:gym-a': { id: 'gm-a-1', status: 'active' }
  };

  const ptSessionsData = [
    { id: 'pts-1', gym_id: 'gym-a', trainer_id: 'pg-trainer-a', member_id: 'gm-a-1', status: 'scheduled' },
    { id: 'pts-2', gym_id: 'gym-a', trainer_id: 'pg-trainer-other', member_id: 'gm-a-2', status: 'scheduled' },
    { id: 'pts-3', gym_id: 'gym-b', trainer_id: 'pg-trainer-b', member_id: 'gm-b-1', status: 'scheduled' }
  ];

  let listCalls = 0;
  const origList = attendanceBookingRepository.listPtSessions;
  attendanceBookingRepository.listPtSessions = async (...args) => {
    listCalls += 1;
    return origList.apply(attendanceBookingRepository, args);
  };

  const mockPool = createMockPool((sql, params) => {
    if (sql.includes('app.resolve_auth_by_jwt_user')) {
      const user = usersById[params[0]];
      if (!user) return { rows: [], rowCount: 0 };
      return {
        rows: [{
          id: user.id,
          email: user.email,
          db_role: user.role,
          profile_role: user.role,
          firebase_uid: null,
          is_active: user.is_active,
          is_verified: true,
          is_suspended: user.is_suspended,
          token_version: user.token_version,
          sessions_revoked_at: null
        }],
        rowCount: 1
      };
    }
    if (sql.includes('SELECT role, is_active FROM public.users WHERE id = $1')) {
      const user = usersById[params[0]];
      return user ? { rows: [{ role: user.role, is_active: user.is_active }], rowCount: 1 } : { rows: [], rowCount: 0 };
    }
    if (sql.includes('FROM public.user_gym_access')) {
      const access = gymAccess[`${params[0]}:${params[1]}`];
      return access ? { rows: [access], rowCount: 1 } : { rows: [], rowCount: 0 };
    }
    if (sql.includes('FROM public.gym_members')) {
      const mem = gymMembers[`${params[0]}:${params[1]}`];
      return mem ? { rows: [mem], rowCount: 1 } : { rows: [], rowCount: 0 };
    }
    if (sql.includes('FROM public.pt_sessions')) {
      let rows = ptSessionsData.filter(s => s.gym_id === params[0]);
      if (sql.includes('trainer_id =')) {
        const trainerIdx = sql.includes('trainer_id = $2') ? 1 : -1;
        if (trainerIdx >= 0) rows = rows.filter(s => s.trainer_id === params[trainerIdx]);
      }
      if (sql.includes('member_id =')) {
        const memberIdx = sql.includes('member_id = $2') ? 1 : (sql.includes('member_id = $3') ? 2 : -1);
        if (memberIdx >= 0) rows = rows.filter(s => s.member_id === params[memberIdx]);
      }
      return { rows, rowCount: rows.length };
    }
    return { rows: [], rowCount: 0 };
  });

  initPgPool({ createPool: () => mockPool });

  try {
    const app = createTestApp();
    await withServer(app, async (baseUrl) => {
      // 1. Unauthenticated -> 401, zero repo calls
      assert.equal((await fetch(`${baseUrl}/api/gyms/gym-a/pt/sessions`)).status, 401);
      assert.equal(listCalls, 0);

      // 2. Unaffiliated user -> 403, zero repo calls
      const soloToken = makeToken(usersById['pg-unaffiliated']);
      assert.equal(
        (await fetch(`${baseUrl}/api/gyms/gym-a/pt/sessions`, {
          headers: { Authorization: `Bearer ${soloToken}` }
        })).status,
        403
      );
      assert.equal(listCalls, 0);

      // 3. Gym A owner accessing Gym B -> 403, zero repo calls
      const ownerAToken = makeToken(usersById['pg-owner-a']);
      assert.equal(
        (await fetch(`${baseUrl}/api/gyms/gym-b/pt/sessions`, {
          headers: { Authorization: `Bearer ${ownerAToken}` }
        })).status,
        403
      );
      assert.equal(listCalls, 0);

      // 4. Gym B owner accessing Gym A -> 403, zero repo calls
      const ownerBToken = makeToken(usersById['pg-owner-b']);
      assert.equal(
        (await fetch(`${baseUrl}/api/gyms/gym-a/pt/sessions`, {
          headers: { Authorization: `Bearer ${ownerBToken}` }
        })).status,
        403
      );
      assert.equal(listCalls, 0);

      // 5. Authorized Gym A member accessing Gym A -> 200 (only own session)
      const memberAToken = makeToken(usersById['pg-member-a']);
      const memberRes = await fetch(`${baseUrl}/api/gyms/gym-a/pt/sessions`, {
        headers: { Authorization: `Bearer ${memberAToken}` }
      });
      assert.equal(memberRes.status, 200);
      const memberBody = await memberRes.json();
      assert.equal(memberBody.sessions.length, 1);
      assert.equal(memberBody.sessions[0].member_id, 'gm-a-1');

      // 6. Gym owner accessing own gym -> 200 (all Gym A sessions)
      const ownerRes = await fetch(`${baseUrl}/api/gyms/gym-a/pt/sessions`, {
        headers: { Authorization: `Bearer ${ownerAToken}` }
      });
      assert.equal(ownerRes.status, 200);
      const ownerBody = await ownerRes.json();
      assert.equal(ownerBody.sessions.length, 2);

      // 7. Authorized trainer accessing own gym -> 200 (only trainer's own sessions)
      const trainerAToken = makeToken(usersById['pg-trainer-a']);
      const trainerRes = await fetch(`${baseUrl}/api/gyms/gym-a/pt/sessions`, {
        headers: { Authorization: `Bearer ${trainerAToken}` }
      });
      assert.equal(trainerRes.status, 200);
      const trainerBody = await trainerRes.json();
      assert.equal(trainerBody.sessions.length, 1);
      assert.equal(trainerBody.sessions[0].trainer_id, 'pg-trainer-a');

      // 8. Super Admin -> 200 on all gyms
      const adminToken = makeToken(usersById['pg-super-admin']);
      assert.equal(
        (await fetch(`${baseUrl}/api/gyms/gym-a/pt/sessions`, {
          headers: { Authorization: `Bearer ${adminToken}` }
        })).status,
        200
      );
      assert.equal(
        (await fetch(`${baseUrl}/api/gyms/gym-b/pt/sessions`, {
          headers: { Authorization: `Bearer ${adminToken}` }
        })).status,
        200
      );

      assert.equal(listCalls, 5);
    });
  } finally {
    attendanceBookingRepository.listPtSessions = origList;
    await closePgPool();
    if (prevBackend === undefined) delete process.env.DB_BACKEND;
    else process.env.DB_BACKEND = prevBackend;
    if (prevRuntimeUrl === undefined) delete process.env.RUNTIME_DATABASE_URL;
    else process.env.RUNTIME_DATABASE_URL = prevRuntimeUrl;
  }
});

test('SEC-6B-006 JSON mode: enforces equivalent gym and role authorization on GET /api/gyms/:id/pt/sessions', async () => {
  await closePgPool();
  const prevBackend = process.env.DB_BACKEND;
  process.env.DB_BACKEND = 'json';

  const data = dbStore.getData();
  const origSave = dbStore.save.bind(dbStore);
  const origGyms = [...data.gyms];
  const origUsers = [...data.users];
  const origProfiles = { ...data.userProfiles };
  const origMembers = [...data.gymMembers];
  const origTrainers = [...(data.gymTrainers || [])];
  const origSessions = [...(data.ptSessions || [])];

  dbStore.save = () => {};
  data.gyms.push(
    { id: 'pt-gym-a', name: 'PT Gym A', ownerId: 'json-pt-owner-a' },
    { id: 'pt-gym-b', name: 'PT Gym B', ownerId: 'json-pt-owner-b' }
  );
  data.users.push(
    { id: 'json-pt-owner-a', email: 'ownerA@test.local', role: 'gym_owner' },
    { id: 'json-pt-trainer-a', email: 'trainerA@test.local', role: 'trainer' },
    { id: 'json-pt-member-a', email: 'memberA@test.local', role: 'individual' },
    { id: 'json-pt-owner-b', email: 'ownerB@test.local', role: 'gym_owner' },
    { id: 'json-pt-solo', email: 'solo@test.local', role: 'individual' },
    { id: 'json-pt-admin', email: 'admin@test.local', role: 'super_admin' }
  );
  Object.assign(data.userProfiles, {
    'json-pt-owner-a': {
      userId: 'json-pt-owner-a',
      fullName: 'Owner A',
      role: 'gym_owner',
      gymId: 'pt-gym-a',
      gymStatus: 'approved',
      tokenVersion: 1
    },
    'json-pt-trainer-a': {
      userId: 'json-pt-trainer-a',
      fullName: 'Trainer A',
      role: 'trainer',
      tokenVersion: 1,
      gymAccess: {
        'pt-gym-a': {
          gymId: 'pt-gym-a',
          role: 'gym_trainer',
          status: 'active',
          permissions: ['manage_personal_training'],
          assignedAt: new Date().toISOString(),
          assignedBy: 'json-pt-owner-a'
        }
      }
    },
    'json-pt-member-a': {
      userId: 'json-pt-member-a',
      fullName: 'Member A',
      role: 'individual',
      tokenVersion: 1
    },
    'json-pt-owner-b': {
      userId: 'json-pt-owner-b',
      fullName: 'Owner B',
      role: 'gym_owner',
      gymId: 'pt-gym-b',
      gymStatus: 'approved',
      tokenVersion: 1
    },
    'json-pt-solo': {
      userId: 'json-pt-solo',
      fullName: 'Solo User',
      role: 'individual',
      tokenVersion: 1
    },
    'json-pt-admin': {
      userId: 'json-pt-admin',
      fullName: 'Super Admin',
      role: 'super_admin',
      tokenVersion: 1
    }
  });
  data.gymMembers.push({
    id: 'gm-json-pt-1',
    gymId: 'pt-gym-a',
    userId: 'json-pt-member-a',
    status: 'active'
  });
  data.ptSessions = [
    { id: 'jpts-1', gymId: 'pt-gym-a', trainerId: 'json-pt-trainer-a', trainerName: 'Trainer A', memberId: 'gm-json-pt-1', status: 'scheduled' },
    { id: 'jpts-2', gymId: 'pt-gym-a', trainerId: 'other-trainer', trainerName: 'Other Trainer', memberId: 'other-member', status: 'scheduled' },
    { id: 'jpts-3', gymId: 'pt-gym-b', trainerId: 'trainer-b', trainerName: 'Trainer B', memberId: 'member-b', status: 'scheduled' }
  ];

  try {
    const app = createTestApp();
    await withServer(app, async (baseUrl) => {
      // 1. Unauthenticated -> 401
      assert.equal((await fetch(`${baseUrl}/api/gyms/pt-gym-a/pt/sessions`)).status, 401);

      // 2. Unaffiliated user -> 403
      const soloToken = makeToken({ id: 'json-pt-solo', email: 'solo@test.local', role: 'individual' });
      assert.equal(
        (await fetch(`${baseUrl}/api/gyms/pt-gym-a/pt/sessions`, {
          headers: { Authorization: `Bearer ${soloToken}` }
        })).status,
        403
      );

      // 3. Gym A user accessing Gym B -> 403
      const ownerAToken = makeToken({ id: 'json-pt-owner-a', email: 'ownerA@test.local', role: 'gym_owner' });
      assert.equal(
        (await fetch(`${baseUrl}/api/gyms/pt-gym-b/pt/sessions`, {
          headers: { Authorization: `Bearer ${ownerAToken}` }
        })).status,
        403
      );

      // 4. Gym B user accessing Gym A -> 403
      const ownerBToken = makeToken({ id: 'json-pt-owner-b', email: 'ownerB@test.local', role: 'gym_owner' });
      assert.equal(
        (await fetch(`${baseUrl}/api/gyms/pt-gym-a/pt/sessions`, {
          headers: { Authorization: `Bearer ${ownerBToken}` }
        })).status,
        403
      );

      // 5. Authorized Gym A member -> 200 (only own session)
      const memberAToken = makeToken({ id: 'json-pt-member-a', email: 'memberA@test.local', role: 'individual' });
      const memberRes = await fetch(`${baseUrl}/api/gyms/pt-gym-a/pt/sessions`, {
        headers: { Authorization: `Bearer ${memberAToken}` }
      });
      assert.equal(memberRes.status, 200);
      const memberBody = await memberRes.json();
      assert.equal(memberBody.sessions.length, 1);
      assert.equal(memberBody.sessions[0].id, 'jpts-1');

      // 6. Gym owner -> 200 (all Gym A sessions)
      const ownerRes = await fetch(`${baseUrl}/api/gyms/pt-gym-a/pt/sessions`, {
        headers: { Authorization: `Bearer ${ownerAToken}` }
      });
      assert.equal(ownerRes.status, 200);
      const ownerBody = await ownerRes.json();
      assert.equal(ownerBody.sessions.length, 2);

      // 7. Authorized trainer -> 200 (only trainer's own sessions)
      const trainerToken = makeToken({ id: 'json-pt-trainer-a', email: 'trainerA@test.local', role: 'trainer' });
      const trainerRes = await fetch(`${baseUrl}/api/gyms/pt-gym-a/pt/sessions`, {
        headers: { Authorization: `Bearer ${trainerToken}` }
      });
      assert.equal(trainerRes.status, 200);
      const trainerBody = await trainerRes.json();
      assert.equal(trainerBody.sessions.length, 1);
      assert.equal(trainerBody.sessions[0].id, 'jpts-1');

      // 8. Super Admin -> 200 on all gyms
      const adminToken = makeToken({ id: 'json-pt-admin', email: 'admin@test.local', role: 'super_admin' });
      assert.equal(
        (await fetch(`${baseUrl}/api/gyms/pt-gym-a/pt/sessions`, {
          headers: { Authorization: `Bearer ${adminToken}` }
        })).status,
        200
      );
      assert.equal(
        (await fetch(`${baseUrl}/api/gyms/pt-gym-b/pt/sessions`, {
          headers: { Authorization: `Bearer ${adminToken}` }
        })).status,
        200
      );
    });
  } finally {
    dbStore.save = origSave;
    data.gyms.length = 0;
    data.gyms.push(...origGyms);
    data.users.length = 0;
    data.users.push(...origUsers);
    data.userProfiles = origProfiles;
    data.gymMembers.length = 0;
    data.gymMembers.push(...origMembers);
    data.gymTrainers = origTrainers;
    data.ptSessions = origSessions;
    if (prevBackend === undefined) delete process.env.DB_BACKEND;
    else process.env.DB_BACKEND = prevBackend;
  }
});
