import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import jwt from 'jsonwebtoken';

const TEST_JWT_SECRET = 'test_jwt_secret_for_announcements_auth_regression_2026_key';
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
  return {
    on() {},
    async connect() { return mockClient; },
    async query(sql, params) { return handler(sql, params); },
    async end() {},
    _queries: () => queries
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

test('SEC-6B-004 PostgreSQL mode: enforces manage_gym_announcements authorization before repository write', async () => {
  await closePgPool();
  const prevBackend = process.env.DB_BACKEND;
  const prevRuntimeUrl = process.env.RUNTIME_DATABASE_URL;
  process.env.DB_BACKEND = 'postgres';
  process.env.RUNTIME_DATABASE_URL = 'postgresql://shadow_app_runtime:test@localhost:5432/testdb';

  const usersById = {
    'owner-gym-a': { id: 'owner-gym-a', email: 'ownerA@test.local', role: 'gym_owner', is_active: true, is_suspended: false, token_version: 1 },
    'staff-gym-a': { id: 'staff-gym-a', email: 'staffA@test.local', role: 'trainer', is_active: true, is_suspended: false, token_version: 1 },
    'super-admin': { id: 'super-admin', email: 'admin@test.local', role: 'super_admin', is_active: true, is_suspended: false, token_version: 1 },
    'owner-gym-b': { id: 'owner-gym-b', email: 'ownerB@test.local', role: 'gym_owner', is_active: true, is_suspended: false, token_version: 1 },
    'member-gym-a': { id: 'member-gym-a', email: 'memberA@test.local', role: 'individual', is_active: true, is_suspended: false, token_version: 1 }
  };

  const gymAccess = {
    'owner-gym-a:gym-a': { role: 'gym_owner', status: 'active', permissions: ['manage_gym_announcements'] },
    'staff-gym-a:gym-a': { role: 'manager', status: 'active', permissions: ['manage_gym_announcements'] },
    'owner-gym-b:gym-b': { role: 'gym_owner', status: 'active', permissions: ['manage_gym_announcements'] },
    'member-gym-a:gym-a': { role: 'gym_member', status: 'active', permissions: ['view_member_profiles'] }
  };

  let repoCreateCalls = 0;
  const origCreate = communicationRepository.createGymAnnouncement;
  communicationRepository.createGymAnnouncement = async (...args) => {
    repoCreateCalls += 1;
    return origCreate.apply(communicationRepository, args);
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
    if (sql.includes('INSERT INTO public.gym_announcements')) {
      return {
        rows: [{
          id: params[0],
          gym_id: params[1],
          title: params[2],
          content: params[3],
          priority: params[4],
          author: params[5],
          created_at: new Date().toISOString()
        }],
        rowCount: 1
      };
    }
    if (sql.includes('UPDATE public.gyms SET announcements_count')) {
      return { rows: [], rowCount: 1 };
    }
    return { rows: [], rowCount: 0 };
  });

  initPgPool({ createPool: () => mockPool });

  try {
    const app = createTestApp();
    await withServer(app, async (baseUrl) => {
      // 1. Unauthenticated user rejected
      const unauthRes = await fetch(`${baseUrl}/api/gyms/gym-a/announcements`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: 'No Auth', content: 'Blocked' })
      });
      assert.equal(unauthRes.status, 401);
      assert.equal(repoCreateCalls, 0);

      // 2. User from another gym rejected + repo never called
      const otherGymToken = makeToken(usersById['owner-gym-b']);
      const otherGymRes = await fetch(`${baseUrl}/api/gyms/gym-a/announcements`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${otherGymToken}` },
        body: JSON.stringify({ title: 'Cross Gym', content: 'Blocked' })
      });
      assert.equal(otherGymRes.status, 403);
      assert.equal(repoCreateCalls, 0);

      // 3. Ordinary gym member rejected + repo never called
      const memberToken = makeToken(usersById['member-gym-a']);
      const memberRes = await fetch(`${baseUrl}/api/gyms/gym-a/announcements`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${memberToken}` },
        body: JSON.stringify({ title: 'Member Post', content: 'Blocked' })
      });
      assert.equal(memberRes.status, 403);
      assert.equal(repoCreateCalls, 0);

      // 4. Gym owner allowed
      const ownerToken = makeToken(usersById['owner-gym-a']);
      const ownerRes = await fetch(`${baseUrl}/api/gyms/gym-a/announcements`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${ownerToken}` },
        body: JSON.stringify({ title: 'Owner Notice', content: 'Gym A open', priority: 'high' })
      });
      assert.equal(ownerRes.status, 201);
      const ownerBody = await ownerRes.json();
      assert.equal(ownerBody.announcement.title, 'Owner Notice');
      assert.equal(repoCreateCalls, 1);

      // 5. Authorized staff with manage_gym_announcements allowed
      const staffToken = makeToken(usersById['staff-gym-a']);
      const staffRes = await fetch(`${baseUrl}/api/gyms/gym-a/announcements`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${staffToken}` },
        body: JSON.stringify({ title: 'Staff Notice', content: 'Class moved' })
      });
      assert.equal(staffRes.status, 201);
      const staffBody = await staffRes.json();
      assert.equal(staffBody.announcement.title, 'Staff Notice');
      assert.equal(repoCreateCalls, 2);

      // 6. Super Admin allowed
      const adminToken = makeToken(usersById['super-admin']);
      const adminRes = await fetch(`${baseUrl}/api/gyms/gym-a/announcements`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
        body: JSON.stringify({ title: 'Platform Notice', content: 'Maintenance' })
      });
      assert.equal(adminRes.status, 201);
      const adminBody = await adminRes.json();
      assert.equal(adminBody.announcement.title, 'Platform Notice');
      assert.equal(repoCreateCalls, 3);
    });
  } finally {
    communicationRepository.createGymAnnouncement = origCreate;
    await closePgPool();
    if (prevBackend === undefined) delete process.env.DB_BACKEND;
    else process.env.DB_BACKEND = prevBackend;
    if (prevRuntimeUrl === undefined) delete process.env.RUNTIME_DATABASE_URL;
    else process.env.RUNTIME_DATABASE_URL = prevRuntimeUrl;
  }
});

test('SEC-6B-004 JSON mode: enforces equivalent gym owner, authorized staff, and Super Admin authorization', async () => {
  await closePgPool();
  const prevBackend = process.env.DB_BACKEND;
  process.env.DB_BACKEND = 'json';

  const data = dbStore.getData();
  const origSave = dbStore.save.bind(dbStore);
  const origGyms = [...data.gyms];
  const origUsers = [...data.users];
  const origProfiles = { ...data.userProfiles };
  const origAnnouncements = [...data.gymAnnouncements];

  dbStore.save = () => {};
  data.gyms.push({
    id: 'test-gym-a',
    name: 'Test Gym A',
    ownerId: 'json-owner-a',
    announcementsCount: 0
  });
  data.users.push(
    { id: 'json-owner-a', email: 'jsonOwnerA@test.local', role: 'gym_owner' },
    { id: 'json-staff-a', email: 'jsonStaffA@test.local', role: 'trainer' },
    { id: 'json-admin', email: 'jsonAdmin@test.local', role: 'super_admin' },
    { id: 'json-owner-b', email: 'jsonOwnerB@test.local', role: 'gym_owner' },
    { id: 'json-member-a', email: 'jsonMemberA@test.local', role: 'individual' }
  );
  Object.assign(data.userProfiles, {
    'json-owner-a': {
      userId: 'json-owner-a',
      fullName: 'Owner A',
      role: 'gym_owner',
      gymId: 'test-gym-a',
      gymStatus: 'approved',
      tokenVersion: 1
    },
    'json-staff-a': {
      userId: 'json-staff-a',
      fullName: 'Staff A',
      role: 'trainer',
      tokenVersion: 1,
      gymAccess: {
        'test-gym-a': {
          gymId: 'test-gym-a',
          role: 'manager',
          status: 'active',
          permissions: ['manage_gym_announcements'],
          assignedAt: new Date().toISOString(),
          assignedBy: 'json-owner-a'
        }
      }
    },
    'json-admin': {
      userId: 'json-admin',
      fullName: 'Super Admin',
      role: 'super_admin',
      tokenVersion: 1
    },
    'json-owner-b': {
      userId: 'json-owner-b',
      fullName: 'Owner B',
      role: 'gym_owner',
      gymId: 'test-gym-b',
      gymStatus: 'approved',
      tokenVersion: 1
    },
    'json-member-a': {
      userId: 'json-member-a',
      fullName: 'Member A',
      role: 'individual',
      gymId: 'test-gym-a',
      tokenVersion: 1
    }
  });

  try {
    const app = createTestApp();
    await withServer(app, async (baseUrl) => {
      // Unauthenticated
      const unauthRes = await fetch(`${baseUrl}/api/gyms/test-gym-a/announcements`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: 'Unauth', content: 'Blocked' })
      });
      assert.equal(unauthRes.status, 401);

      // Cross-gym user
      const crossRes = await fetch(`${baseUrl}/api/gyms/test-gym-a/announcements`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${makeToken({ id: 'json-owner-b', email: 'jsonOwnerB@test.local', role: 'gym_owner' })}`
        },
        body: JSON.stringify({ title: 'Cross', content: 'Blocked' })
      });
      assert.equal(crossRes.status, 403);

      // Ordinary member
      const memberRes = await fetch(`${baseUrl}/api/gyms/test-gym-a/announcements`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${makeToken({ id: 'json-member-a', email: 'jsonMemberA@test.local', role: 'individual' })}`
        },
        body: JSON.stringify({ title: 'Member', content: 'Blocked' })
      });
      assert.equal(memberRes.status, 403);

      // Gym owner
      const ownerRes = await fetch(`${baseUrl}/api/gyms/test-gym-a/announcements`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${makeToken({ id: 'json-owner-a', email: 'jsonOwnerA@test.local', role: 'gym_owner' })}`
        },
        body: JSON.stringify({ title: 'Owner JSON', content: 'Allowed' })
      });
      assert.equal(ownerRes.status, 201);

      // Authorized staff
      const staffRes = await fetch(`${baseUrl}/api/gyms/test-gym-a/announcements`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${makeToken({ id: 'json-staff-a', email: 'jsonStaffA@test.local', role: 'trainer' })}`
        },
        body: JSON.stringify({ title: 'Staff JSON', content: 'Allowed' })
      });
      assert.equal(staffRes.status, 201);

      // Super Admin
      const adminRes = await fetch(`${baseUrl}/api/gyms/test-gym-a/announcements`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${makeToken({ id: 'json-admin', email: 'jsonAdmin@test.local', role: 'super_admin' })}`
        },
        body: JSON.stringify({ title: 'Admin JSON', content: 'Allowed' })
      });
      assert.equal(adminRes.status, 201);
    });
  } finally {
    dbStore.save = origSave;
    data.gyms.length = 0;
    data.gyms.push(...origGyms);
    data.users.length = 0;
    data.users.push(...origUsers);
    data.userProfiles = origProfiles;
    data.gymAnnouncements.length = 0;
    data.gymAnnouncements.push(...origAnnouncements);
    if (prevBackend === undefined) delete process.env.DB_BACKEND;
    else process.env.DB_BACKEND = prevBackend;
  }
});
