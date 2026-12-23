import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import jwt from 'jsonwebtoken';

const TEST_JWT_SECRET = 'test_jwt_secret_for_gym_messages_auth_regression_2026_key';
process.env.JWT_SECRET = TEST_JWT_SECRET;
process.env.NODE_ENV = 'test';

const { initPgPool, closePgPool } = await import('../dist/db/pg.js');
const { dbStore } = await import('../dist/db/store.js');
const { gymsRouter } = await import('../dist/routes/gyms.js');
const { communicationRepository } = await import('../dist/db/repositories/communicationRepository.js');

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

test('SEC-6B-005 PostgreSQL mode: enforces gym membership and role authorization on GET/POST messages before repository access', async () => {
  await closePgPool();
  const prevBackend = process.env.DB_BACKEND;
  const prevRuntimeUrl = process.env.RUNTIME_DATABASE_URL;
  process.env.DB_BACKEND = 'postgres';
  process.env.RUNTIME_DATABASE_URL = 'postgresql://shadow_app_runtime:test@localhost:5432/testdb';

  const usersById = {
    'pg-owner-a': { id: 'pg-owner-a', email: 'ownerA@test.local', role: 'gym_owner', is_active: true, is_suspended: false, token_version: 1 },
    'pg-staff-a': { id: 'pg-staff-a', email: 'staffA@test.local', role: 'trainer', is_active: true, is_suspended: false, token_version: 1 },
    'pg-staff-noperm-a': { id: 'pg-staff-noperm-a', email: 'billingA@test.local', role: 'trainer', is_active: true, is_suspended: false, token_version: 1 },
    'pg-member-a': { id: 'pg-member-a', email: 'memberA@test.local', role: 'individual', is_active: true, is_suspended: false, token_version: 1 },
    'pg-owner-b': { id: 'pg-owner-b', email: 'ownerB@test.local', role: 'gym_owner', is_active: true, is_suspended: false, token_version: 1 },
    'pg-unaffiliated': { id: 'pg-unaffiliated', email: 'solo@test.local', role: 'individual', is_active: true, is_suspended: false, token_version: 1 },
    'pg-super-admin': { id: 'pg-super-admin', email: 'admin@test.local', role: 'super_admin', is_active: true, is_suspended: false, token_version: 1 }
  };

  const gymAccess = {
    'pg-owner-a:gym-a': { role: 'gym_owner', status: 'active', permissions: ['manage_gym_announcements'] },
    'pg-staff-a:gym-a': { role: 'trainer', status: 'active', permissions: ['manage_personal_training'] },
    'pg-staff-noperm-a:gym-a': { role: 'manager', status: 'active', permissions: ['view_financial_reports'] },
    'pg-owner-b:gym-b': { role: 'gym_owner', status: 'active', permissions: ['manage_gym_announcements'] }
  };

  const gymMembers = {
    'pg-member-a:gym-a': { id: 'gm-1', status: 'active' }
  };

  let listCalls = 0;
  let appendCalls = 0;
  const origList = communicationRepository.listGymMessages;
  const origAppend = communicationRepository.appendGymMessage;
  communicationRepository.listGymMessages = async (...args) => {
    listCalls += 1;
    return origList.apply(communicationRepository, args);
  };
  communicationRepository.appendGymMessage = async (...args) => {
    appendCalls += 1;
    return origAppend.apply(communicationRepository, args);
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
    if (sql.includes('FROM public.gym_messages')) {
      return {
        rows: [{ id: 'msg-1', gym_id: params[0], content: 'Welcome to Gym A', channel: 'community' }],
        rowCount: 1
      };
    }
    if (sql.includes('INSERT INTO public.gym_messages')) {
      return {
        rows: [{
          id: params[0],
          gym_id: params[1],
          sender_id: params[2],
          sender_name: params[3],
          sender_role: params[4],
          channel: params[5],
          content: params[8],
          created_at: new Date().toISOString()
        }],
        rowCount: 1
      };
    }
    return { rows: [], rowCount: 0 };
  });

  initPgPool({ createPool: () => mockPool });

  try {
    const app = createTestApp();
    await withServer(app, async (baseUrl) => {
      // 1. Unauthenticated -> 401, zero repo calls
      assert.equal((await fetch(`${baseUrl}/api/gyms/gym-a/messages`)).status, 401);
      assert.equal(
        (await fetch(`${baseUrl}/api/gyms/gym-a/messages`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ content: 'Blocked' })
        })).status,
        401
      );
      assert.equal(listCalls, 0);
      assert.equal(appendCalls, 0);

      // 2. Gym B user accessing Gym A -> 403, zero repo calls
      const gymBToken = makeToken(usersById['pg-owner-b']);
      assert.equal(
        (await fetch(`${baseUrl}/api/gyms/gym-a/messages`, {
          headers: { Authorization: `Bearer ${gymBToken}` }
        })).status,
        403
      );
      assert.equal(
        (await fetch(`${baseUrl}/api/gyms/gym-a/messages`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${gymBToken}` },
          body: JSON.stringify({ content: 'Cross-gym blocked' })
        })).status,
        403
      );
      assert.equal(listCalls, 0);
      assert.equal(appendCalls, 0);

      // 3. Unaffiliated user -> 403, zero repo calls
      const soloToken = makeToken(usersById['pg-unaffiliated']);
      assert.equal(
        (await fetch(`${baseUrl}/api/gyms/gym-a/messages`, {
          headers: { Authorization: `Bearer ${soloToken}` }
        })).status,
        403
      );
      assert.equal(
        (await fetch(`${baseUrl}/api/gyms/gym-a/messages`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${soloToken}` },
          body: JSON.stringify({ content: 'Unaffiliated blocked' })
        })).status,
        403
      );
      assert.equal(listCalls, 0);
      assert.equal(appendCalls, 0);

      // 4. Staff without messaging permission -> 403, zero repo calls
      const noPermToken = makeToken(usersById['pg-staff-noperm-a']);
      assert.equal(
        (await fetch(`${baseUrl}/api/gyms/gym-a/messages`, {
          headers: { Authorization: `Bearer ${noPermToken}` }
        })).status,
        403
      );
      assert.equal(
        (await fetch(`${baseUrl}/api/gyms/gym-a/messages`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${noPermToken}` },
          body: JSON.stringify({ content: 'No perm blocked' })
        })).status,
        403
      );
      assert.equal(listCalls, 0);
      assert.equal(appendCalls, 0);

      // 5. Ordinary active member -> allowed (200 / 201)
      const memberToken = makeToken(usersById['pg-member-a']);
      assert.equal(
        (await fetch(`${baseUrl}/api/gyms/gym-a/messages`, {
          headers: { Authorization: `Bearer ${memberToken}` }
        })).status,
        200
      );
      assert.equal(
        (await fetch(`${baseUrl}/api/gyms/gym-a/messages`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${memberToken}` },
          body: JSON.stringify({ content: 'Hello gym!' })
        })).status,
        201
      );

      // 6. Gym owner -> allowed (200 / 201)
      const ownerToken = makeToken(usersById['pg-owner-a']);
      assert.equal(
        (await fetch(`${baseUrl}/api/gyms/gym-a/messages`, {
          headers: { Authorization: `Bearer ${ownerToken}` }
        })).status,
        200
      );
      assert.equal(
        (await fetch(`${baseUrl}/api/gyms/gym-a/messages`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${ownerToken}` },
          body: JSON.stringify({ content: 'Owner update' })
        })).status,
        201
      );

      // 7. Authorized staff -> allowed (200 / 201)
      const staffToken = makeToken(usersById['pg-staff-a']);
      assert.equal(
        (await fetch(`${baseUrl}/api/gyms/gym-a/messages`, {
          headers: { Authorization: `Bearer ${staffToken}` }
        })).status,
        200
      );
      assert.equal(
        (await fetch(`${baseUrl}/api/gyms/gym-a/messages`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${staffToken}` },
          body: JSON.stringify({ content: 'Coach Q&A reply', channel: 'trainer_qa' })
        })).status,
        201
      );

      // 8. Super Admin -> allowed (200 / 201)
      const adminToken = makeToken(usersById['pg-super-admin']);
      assert.equal(
        (await fetch(`${baseUrl}/api/gyms/gym-a/messages`, {
          headers: { Authorization: `Bearer ${adminToken}` }
        })).status,
        200
      );
      assert.equal(
        (await fetch(`${baseUrl}/api/gyms/gym-a/messages`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
          body: JSON.stringify({ content: 'Admin notice' })
        })).status,
        201
      );

      assert.equal(listCalls, 4);
      assert.equal(appendCalls, 4);
    });
  } finally {
    communicationRepository.listGymMessages = origList;
    communicationRepository.appendGymMessage = origAppend;
    await closePgPool();
    if (prevBackend === undefined) delete process.env.DB_BACKEND;
    else process.env.DB_BACKEND = prevBackend;
    if (prevRuntimeUrl === undefined) delete process.env.RUNTIME_DATABASE_URL;
    else process.env.RUNTIME_DATABASE_URL = prevRuntimeUrl;
  }
});

test('SEC-6B-005 JSON mode: enforces equivalent gym membership and role authorization on GET/POST messages', async () => {
  await closePgPool();
  const prevBackend = process.env.DB_BACKEND;
  process.env.DB_BACKEND = 'json';

  const data = dbStore.getData();
  const origSave = dbStore.save.bind(dbStore);
  const origGyms = [...data.gyms];
  const origUsers = [...data.users];
  const origProfiles = { ...data.userProfiles };
  const origMembers = [...data.gymMembers];
  const origMessages = [...(data.gymMessages || [])];

  dbStore.save = () => {};
  data.gyms.push({ id: 'msg-gym-a', name: 'Msg Gym A', ownerId: 'json-msg-owner-a' });
  data.users.push(
    { id: 'json-msg-owner-a', email: 'ownerA@test.local', role: 'gym_owner' },
    { id: 'json-msg-staff-a', email: 'staffA@test.local', role: 'trainer' },
    { id: 'json-msg-member-a', email: 'memberA@test.local', role: 'individual' },
    { id: 'json-msg-owner-b', email: 'ownerB@test.local', role: 'gym_owner' },
    { id: 'json-msg-solo', email: 'solo@test.local', role: 'individual' },
    { id: 'json-msg-admin', email: 'admin@test.local', role: 'super_admin' }
  );
  Object.assign(data.userProfiles, {
    'json-msg-owner-a': {
      userId: 'json-msg-owner-a',
      fullName: 'Owner A',
      role: 'gym_owner',
      gymId: 'msg-gym-a',
      gymStatus: 'approved',
      tokenVersion: 1
    },
    'json-msg-staff-a': {
      userId: 'json-msg-staff-a',
      fullName: 'Staff A',
      role: 'trainer',
      tokenVersion: 1,
      gymAccess: {
        'msg-gym-a': {
          gymId: 'msg-gym-a',
          role: 'gym_trainer',
          status: 'active',
          permissions: ['manage_personal_training'],
          assignedAt: new Date().toISOString(),
          assignedBy: 'json-msg-owner-a'
        }
      }
    },
    'json-msg-member-a': {
      userId: 'json-msg-member-a',
      fullName: 'Member A',
      role: 'individual',
      tokenVersion: 1
    },
    'json-msg-owner-b': {
      userId: 'json-msg-owner-b',
      fullName: 'Owner B',
      role: 'gym_owner',
      gymId: 'msg-gym-b',
      gymStatus: 'approved',
      tokenVersion: 1
    },
    'json-msg-solo': {
      userId: 'json-msg-solo',
      fullName: 'Solo',
      role: 'individual',
      tokenVersion: 1
    },
    'json-msg-admin': {
      userId: 'json-msg-admin',
      fullName: 'Admin',
      role: 'super_admin',
      tokenVersion: 1
    }
  });
  data.gymMembers.push({
    id: 'gm-json-1',
    gymId: 'msg-gym-a',
    userId: 'json-msg-member-a',
    status: 'active'
  });

  try {
    const app = createTestApp();
    await withServer(app, async (baseUrl) => {
      // Unauthenticated -> 401
      assert.equal((await fetch(`${baseUrl}/api/gyms/msg-gym-a/messages`)).status, 401);
      assert.equal(
        (await fetch(`${baseUrl}/api/gyms/msg-gym-a/messages`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ content: 'Blocked' })
        })).status,
        401
      );

      // Gym B user -> 403
      const gymBToken = makeToken({ id: 'json-msg-owner-b', email: 'ownerB@test.local', role: 'gym_owner' });
      assert.equal(
        (await fetch(`${baseUrl}/api/gyms/msg-gym-a/messages`, {
          headers: { Authorization: `Bearer ${gymBToken}` }
        })).status,
        403
      );
      assert.equal(
        (await fetch(`${baseUrl}/api/gyms/msg-gym-a/messages`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${gymBToken}` },
          body: JSON.stringify({ content: 'Blocked' })
        })).status,
        403
      );

      // Unaffiliated -> 403
      const soloToken = makeToken({ id: 'json-msg-solo', email: 'solo@test.local', role: 'individual' });
      assert.equal(
        (await fetch(`${baseUrl}/api/gyms/msg-gym-a/messages`, {
          headers: { Authorization: `Bearer ${soloToken}` }
        })).status,
        403
      );
      assert.equal(
        (await fetch(`${baseUrl}/api/gyms/msg-gym-a/messages`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${soloToken}` },
          body: JSON.stringify({ content: 'Blocked' })
        })).status,
        403
      );

      // Active member -> 200 / 201
      const memberToken = makeToken({ id: 'json-msg-member-a', email: 'memberA@test.local', role: 'individual' });
      assert.equal(
        (await fetch(`${baseUrl}/api/gyms/msg-gym-a/messages`, {
          headers: { Authorization: `Bearer ${memberToken}` }
        })).status,
        200
      );
      assert.equal(
        (await fetch(`${baseUrl}/api/gyms/msg-gym-a/messages`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${memberToken}` },
          body: JSON.stringify({ content: 'Member message' })
        })).status,
        201
      );

      // Gym owner -> 200 / 201
      const ownerToken = makeToken({ id: 'json-msg-owner-a', email: 'ownerA@test.local', role: 'gym_owner' });
      assert.equal(
        (await fetch(`${baseUrl}/api/gyms/msg-gym-a/messages`, {
          headers: { Authorization: `Bearer ${ownerToken}` }
        })).status,
        200
      );
      assert.equal(
        (await fetch(`${baseUrl}/api/gyms/msg-gym-a/messages`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${ownerToken}` },
          body: JSON.stringify({ content: 'Owner message' })
        })).status,
        201
      );

      // Authorized staff -> 200 / 201
      const staffToken = makeToken({ id: 'json-msg-staff-a', email: 'staffA@test.local', role: 'trainer' });
      assert.equal(
        (await fetch(`${baseUrl}/api/gyms/msg-gym-a/messages`, {
          headers: { Authorization: `Bearer ${staffToken}` }
        })).status,
        200
      );
      assert.equal(
        (await fetch(`${baseUrl}/api/gyms/msg-gym-a/messages`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${staffToken}` },
          body: JSON.stringify({ content: 'Staff message' })
        })).status,
        201
      );

      // Super Admin -> 200 / 201
      const adminToken = makeToken({ id: 'json-msg-admin', email: 'admin@test.local', role: 'super_admin' });
      assert.equal(
        (await fetch(`${baseUrl}/api/gyms/msg-gym-a/messages`, {
          headers: { Authorization: `Bearer ${adminToken}` }
        })).status,
        200
      );
      assert.equal(
        (await fetch(`${baseUrl}/api/gyms/msg-gym-a/messages`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
          body: JSON.stringify({ content: 'Admin message' })
        })).status,
        201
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
    data.gymMessages = origMessages;
    if (prevBackend === undefined) delete process.env.DB_BACKEND;
    else process.env.DB_BACKEND = prevBackend;
  }
});
