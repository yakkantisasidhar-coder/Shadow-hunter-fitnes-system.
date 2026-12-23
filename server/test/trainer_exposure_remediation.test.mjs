import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import jwt from 'jsonwebtoken';

const TEST_JWT_SECRET = 'test_jwt_secret_for_trainer_exposure_remediation_2026_key';
process.env.JWT_SECRET = TEST_JWT_SECRET;
process.env.NODE_ENV = 'test';

const { initPgPool, closePgPool } = await import('../dist/db/pg.js');
const { dbStore } = await import('../dist/db/store.js');
const { gymsRouter } = await import('../dist/routes/gyms.js');
const { trainerRepository } = await import('../dist/db/repositories/trainerRepository.js');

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

const APPROVED_PUBLIC_TRAINER_KEYS = [
  'id',
  'name',
  'specialty',
  'experienceYears',
  'bio',
  'profilePhotoUrl',
  'averageRating',
  'reviewCount',
  'districtRank'
].sort();

test('TDE-01 & TDE-02 PostgreSQL mode: sanitizes public gym trainers and enforces gym-scoped PT trainer auth', async () => {
  await closePgPool();
  const prevBackend = process.env.DB_BACKEND;
  const prevRuntimeUrl = process.env.RUNTIME_DATABASE_URL;
  process.env.DB_BACKEND = 'postgres';
  process.env.RUNTIME_DATABASE_URL = 'postgresql://shadow_app_runtime:test@localhost:5432/testdb';

  const usersById = {
    'pg-owner-a': { id: 'pg-owner-a', email: 'ownerA@test.local', role: 'gym_owner', is_active: true, is_suspended: false, token_version: 1 },
    'pg-staff-a': { id: 'pg-staff-a', email: 'staffA@test.local', role: 'trainer', is_active: true, is_suspended: false, token_version: 1 },
    'pg-staff-suspended-a': { id: 'pg-staff-suspended-a', email: 'suspA@test.local', role: 'trainer', is_active: true, is_suspended: false, token_version: 1 },
    'pg-staff-revoked-a': { id: 'pg-staff-revoked-a', email: 'revA@test.local', role: 'trainer', is_active: true, is_suspended: false, token_version: 1 },
    'pg-staff-noperm-a': { id: 'pg-staff-noperm-a', email: 'nopermA@test.local', role: 'trainer', is_active: true, is_suspended: false, token_version: 1 },
    'pg-member-a': { id: 'pg-member-a', email: 'memberA@test.local', role: 'individual', is_active: true, is_suspended: false, token_version: 1 },
    'pg-owner-b': { id: 'pg-owner-b', email: 'ownerB@test.local', role: 'gym_owner', is_active: true, is_suspended: false, token_version: 1 },
    'pg-solo': { id: 'pg-solo', email: 'solo@test.local', role: 'individual', is_active: true, is_suspended: false, token_version: 1 },
    'pg-super-admin': { id: 'pg-super-admin', email: 'admin@test.local', role: 'super_admin', is_active: true, is_suspended: false, token_version: 1 }
  };

  const gymAccess = {
    'pg-owner-a:gym-a': { role: 'gym_owner', status: 'active', permissions: ['manage_personal_training'] },
    'pg-staff-a:gym-a': { role: 'trainer', status: 'active', permissions: ['manage_personal_training'] },
    'pg-staff-suspended-a:gym-a': { role: 'trainer', status: 'suspended', permissions: ['manage_personal_training'] },
    'pg-staff-revoked-a:gym-a': { role: 'trainer', status: 'revoked', permissions: ['manage_personal_training'] },
    'pg-staff-noperm-a:gym-a': { role: 'manager', status: 'active', permissions: ['view_financial_reports'] },
    'pg-owner-b:gym-b': { role: 'gym_owner', status: 'active', permissions: ['manage_personal_training'] }
  };

  const gymMembers = {
    'pg-member-a:gym-a': { id: 'gm-a-1', status: 'active' },
    'pg-staff-suspended-a:gym-a': { id: 'gm-a-susp', status: 'active' },
    'pg-staff-revoked-a:gym-a': { id: 'gm-a-rev', status: 'active' }
  };

  let listGymTrainersCalls = 0;
  let listPublicGymTrainersCalls = 0;
  const origListGym = trainerRepository.listGymTrainers;
  const origListPublic = trainerRepository.listPublicGymTrainers;
  trainerRepository.listGymTrainers = async (...args) => {
    listGymTrainersCalls += 1;
    return origListGym.apply(trainerRepository, args);
  };
  trainerRepository.listPublicGymTrainers = async (...args) => {
    listPublicGymTrainersCalls += 1;
    return origListPublic.apply(trainerRepository, args);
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
    if (sql.includes('FROM public.gyms') || sql.includes('FROM public.public_gym_directory')) {
      return { rows: [{ id: params[0], name: 'Gym A', status: 'approved' }], rowCount: 1 };
    }
    if (sql.includes('FROM public.gym_announcements')) {
      return { rows: [], rowCount: 0 };
    }
    if (sql.includes('SELECT * FROM public.gym_trainers')) {
      return {
        rows: [
          {
            id: 'tr-1',
            gym_id: params[0],
            user_id: 'secret-user-1',
            name: 'Coach Arjun',
            email: 'arjun-private@example.com',
            specialty: 'Strength',
            experience_years: 6,
            bio: 'Strength coach',
            profile_photo_url: 'https://cdn.example/arjun.jpg',
            average_rating: 4.9,
            review_count: 15,
            district_rank: 2,
            is_active: true,
            public_contact: { showContact: false, phone: '+919999999999', email: 'hidden@example.com' }
          },
          {
            id: 'tr-inactive',
            gym_id: params[0],
            user_id: 'secret-user-2',
            name: 'Inactive Coach',
            email: 'inactive@example.com',
            specialty: 'Yoga',
            experience_years: 2,
            bio: 'Inactive',
            profile_photo_url: null,
            average_rating: 4.0,
            review_count: 1,
            district_rank: 10,
            is_active: false
          }
        ].filter(r => !sql.includes('is_active = TRUE') || r.is_active === true),
        rowCount: 1
      };
    }
    if (sql.includes('FROM public.trainer_public_profiles t')) {
      return {
        rows: [
          {
            id: 'tr-1',
            name: 'Coach Arjun',
            specialty: 'Strength',
            experience_years: 6,
            bio: 'Strength coach',
            profile_photo_url: 'https://cdn.example/arjun.jpg',
            verification_status: 'verified',
            average_rating: 4.9,
            review_count: 15,
            district_rank: 2,
            is_active: true
          },
          {
            id: 'tr-inactive',
            name: 'Inactive Coach',
            specialty: 'Yoga',
            experience_years: 2,
            bio: 'Inactive',
            profile_photo_url: null,
            verification_status: 'unverified',
            average_rating: 4.0,
            review_count: 1,
            district_rank: 10,
            is_active: false
          }
        ].filter(r => !(sql.includes('t.is_active = TRUE') || sql.includes('trainer_public_profiles')) || r.is_active === true),
        rowCount: 1
      };
    }
    return { rows: [], rowCount: 0 };
  });

  initPgPool({ createPool: () => mockPool });

  try {
    const app = createTestApp();
    await withServer(app, async (baseUrl) => {
      // TDE-01: Public GET /api/gyms/:id returns ONLY approved public trainer fields
      const pubRes = await fetch(`${baseUrl}/api/gyms/gym-a`);
      assert.equal(pubRes.status, 200);
      const pubBody = await pubRes.json();
      assert.equal(pubBody.trainers.length, 1);
      assert.deepEqual(Object.keys(pubBody.trainers[0]).sort(), APPROVED_PUBLIC_TRAINER_KEYS);
      assert.equal(pubBody.trainers[0].email, undefined);
      assert.equal(pubBody.trainers[0].user_id, undefined);
      assert.equal(pubBody.trainers[0].userId, undefined);
      assert.equal(pubBody.trainers[0].public_contact, undefined);
      assert.equal(pubBody.trainers[0].publicContact, undefined);
      assert.equal(listGymTrainersCalls, 0);
      assert.equal(listPublicGymTrainersCalls, 1);

      // TDE-02: Unauthenticated -> 401, zero repo calls
      assert.equal((await fetch(`${baseUrl}/api/gyms/gym-a/pt/trainers`)).status, 401);
      assert.equal(listGymTrainersCalls, 0);
      assert.equal(listPublicGymTrainersCalls, 1);

      // TDE-02: Cross-gym user (Gym B -> Gym A) -> 403, zero repo calls
      const gymBToken = makeToken(usersById['pg-owner-b']);
      assert.equal(
        (await fetch(`${baseUrl}/api/gyms/gym-a/pt/trainers`, {
          headers: { Authorization: `Bearer ${gymBToken}` }
        })).status,
        403
      );
      assert.equal(listGymTrainersCalls, 0);
      assert.equal(listPublicGymTrainersCalls, 1);

      // TDE-02: Unaffiliated user -> 403, zero repo calls
      const soloToken = makeToken(usersById['pg-solo']);
      assert.equal(
        (await fetch(`${baseUrl}/api/gyms/gym-a/pt/trainers`, {
          headers: { Authorization: `Bearer ${soloToken}` }
        })).status,
        403
      );
      assert.equal(listGymTrainersCalls, 0);
      assert.equal(listPublicGymTrainersCalls, 1);

      // REV-01: Suspended staff WITH active gym_members record -> 403, zero repo calls
      const suspToken = makeToken(usersById['pg-staff-suspended-a']);
      assert.equal(
        (await fetch(`${baseUrl}/api/gyms/gym-a/pt/trainers`, {
          headers: { Authorization: `Bearer ${suspToken}` }
        })).status,
        403
      );
      assert.equal(listGymTrainersCalls, 0);
      assert.equal(listPublicGymTrainersCalls, 1);

      // REV-01: Revoked staff WITH active gym_members record -> 403, zero repo calls
      const revToken = makeToken(usersById['pg-staff-revoked-a']);
      assert.equal(
        (await fetch(`${baseUrl}/api/gyms/gym-a/pt/trainers`, {
          headers: { Authorization: `Bearer ${revToken}` }
        })).status,
        403
      );
      assert.equal(listGymTrainersCalls, 0);
      assert.equal(listPublicGymTrainersCalls, 1);

      // Staff without required PT permissions -> 403, zero repo calls
      const noPermToken = makeToken(usersById['pg-staff-noperm-a']);
      assert.equal(
        (await fetch(`${baseUrl}/api/gyms/gym-a/pt/trainers`, {
          headers: { Authorization: `Bearer ${noPermToken}` }
        })).status,
        403
      );
      assert.equal(listGymTrainersCalls, 0);
      assert.equal(listPublicGymTrainersCalls, 1);

      // TDE-02: Active Gym A member -> 200 (sanitized public trainer fields, no email/user_id)
      const memberToken = makeToken(usersById['pg-member-a']);
      const memberRes = await fetch(`${baseUrl}/api/gyms/gym-a/pt/trainers`, {
        headers: { Authorization: `Bearer ${memberToken}` }
      });
      assert.equal(memberRes.status, 200);
      const memberBody = await memberRes.json();
      assert.equal(memberBody.trainers.length, 1);
      assert.deepEqual(Object.keys(memberBody.trainers[0]).sort(), APPROVED_PUBLIC_TRAINER_KEYS);
      assert.equal(listGymTrainersCalls, 0);
      assert.equal(listPublicGymTrainersCalls, 2);

      // TDE-02: Gym owner -> 200
      const ownerToken = makeToken(usersById['pg-owner-a']);
      assert.equal(
        (await fetch(`${baseUrl}/api/gyms/gym-a/pt/trainers`, {
          headers: { Authorization: `Bearer ${ownerToken}` }
        })).status,
        200
      );

      // TDE-02: Authorized staff -> 200
      const staffToken = makeToken(usersById['pg-staff-a']);
      assert.equal(
        (await fetch(`${baseUrl}/api/gyms/gym-a/pt/trainers`, {
          headers: { Authorization: `Bearer ${staffToken}` }
        })).status,
        200
      );

      // TDE-02: Super Admin -> 200
      const adminToken = makeToken(usersById['pg-super-admin']);
      assert.equal(
        (await fetch(`${baseUrl}/api/gyms/gym-a/pt/trainers`, {
          headers: { Authorization: `Bearer ${adminToken}` }
        })).status,
        200
      );
      assert.equal(listGymTrainersCalls, 3);
    });
  } finally {
    trainerRepository.listGymTrainers = origListGym;
    trainerRepository.listPublicGymTrainers = origListPublic;
    await closePgPool();
    if (prevBackend === undefined) delete process.env.DB_BACKEND;
    else process.env.DB_BACKEND = prevBackend;
    if (prevRuntimeUrl === undefined) delete process.env.RUNTIME_DATABASE_URL;
    else process.env.RUNTIME_DATABASE_URL = prevRuntimeUrl;
  }
});

test('TDE-01 & TDE-02 JSON mode: sanitizes public gym trainers and enforces equivalent PT trainer auth', async () => {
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

  dbStore.save = () => {};
  data.gyms.push(
    { id: 'tde-gym-a', name: 'TDE Gym A', ownerId: 'json-tde-owner-a', status: 'approved' },
    { id: 'tde-gym-b', name: 'TDE Gym B', ownerId: 'json-tde-owner-b', status: 'approved' }
  );
  data.gymTrainers.push(
    {
      id: 'json-tr-1',
      gymId: 'tde-gym-a',
      userId: 'secret-json-user-1',
      name: 'Coach Vikram',
      email: 'vikram-private@example.com',
      specialty: 'Hypertrophy',
      experienceYears: 5,
      bio: 'Hypertrophy specialist',
      profilePhotoUrl: 'https://cdn.example/vikram.jpg',
      averageRating: 4.8,
      reviewCount: 22,
      districtRank: 1,
      isActive: true,
      publicContact: { showContact: false, phone: '+918888888888', email: 'hidden-json@example.com' }
    },
    {
      id: 'json-tr-inactive',
      gymId: 'tde-gym-a',
      userId: 'secret-json-user-2',
      name: 'Inactive JSON Coach',
      email: 'inactive-json@example.com',
      specialty: 'Mobility',
      experienceYears: 3,
      bio: 'Inactive coach',
      averageRating: 4.1,
      reviewCount: 2,
      districtRank: 9,
      isActive: false
    }
  );
  data.users.push(
    { id: 'json-tde-owner-a', email: 'ownerA@test.local', role: 'gym_owner' },
    { id: 'json-tde-staff-a', email: 'staffA@test.local', role: 'trainer' },
    { id: 'json-tde-staff-susp-a', email: 'suspA@test.local', role: 'trainer' },
    { id: 'json-tde-staff-rev-a', email: 'revA@test.local', role: 'trainer' },
    { id: 'json-tde-staff-noperm-a', email: 'nopermA@test.local', role: 'trainer' },
    { id: 'json-tde-name-impostor', email: 'impostor@test.local', role: 'individual' },
    { id: 'json-tde-member-a', email: 'memberA@test.local', role: 'individual' },
    { id: 'json-tde-owner-b', email: 'ownerB@test.local', role: 'gym_owner' },
    { id: 'json-tde-solo', email: 'solo@test.local', role: 'individual' },
    { id: 'json-tde-admin', email: 'admin@test.local', role: 'super_admin' }
  );
  Object.assign(data.userProfiles, {
    'json-tde-owner-a': {
      userId: 'json-tde-owner-a',
      fullName: 'Owner A',
      role: 'gym_owner',
      gymId: 'tde-gym-a',
      gymStatus: 'approved',
      tokenVersion: 1
    },
    'json-tde-staff-a': {
      userId: 'json-tde-staff-a',
      fullName: 'Staff A',
      role: 'trainer',
      tokenVersion: 1,
      gymAccess: {
        'tde-gym-a': {
          gymId: 'tde-gym-a',
          role: 'gym_trainer',
          status: 'active',
          permissions: ['manage_personal_training'],
          assignedAt: new Date().toISOString(),
          assignedBy: 'json-tde-owner-a'
        }
      }
    },
    'json-tde-staff-susp-a': {
      userId: 'json-tde-staff-susp-a',
      fullName: 'Suspended Staff A',
      role: 'trainer',
      tokenVersion: 1,
      gymAccess: {
        'tde-gym-a': {
          gymId: 'tde-gym-a',
          role: 'gym_trainer',
          status: 'suspended',
          permissions: ['manage_personal_training'],
          assignedAt: new Date().toISOString(),
          assignedBy: 'json-tde-owner-a'
        }
      }
    },
    'json-tde-staff-rev-a': {
      userId: 'json-tde-staff-rev-a',
      fullName: 'Revoked Staff A',
      role: 'trainer',
      tokenVersion: 1,
      gymAccess: {
        'tde-gym-a': {
          gymId: 'tde-gym-a',
          role: 'gym_trainer',
          status: 'revoked',
          permissions: ['manage_personal_training'],
          assignedAt: new Date().toISOString(),
          assignedBy: 'json-tde-owner-a'
        }
      }
    },
    'json-tde-staff-noperm-a': {
      userId: 'json-tde-staff-noperm-a',
      fullName: 'No Perm Staff A',
      role: 'trainer',
      tokenVersion: 1,
      gymAccess: {
        'tde-gym-a': {
          gymId: 'tde-gym-a',
          role: 'gym_staff',
          status: 'active',
          permissions: ['view_financial_reports'],
          assignedAt: new Date().toISOString(),
          assignedBy: 'json-tde-owner-a'
        }
      }
    },
    'json-tde-name-impostor': {
      userId: 'json-tde-name-impostor',
      fullName: 'Coach Vikram',
      role: 'individual',
      tokenVersion: 1
    },
    'json-tde-member-a': {
      userId: 'json-tde-member-a',
      fullName: 'Member A',
      role: 'individual',
      tokenVersion: 1
    },
    'json-tde-owner-b': {
      userId: 'json-tde-owner-b',
      fullName: 'Owner B',
      role: 'gym_owner',
      gymId: 'tde-gym-b',
      gymStatus: 'approved',
      tokenVersion: 1
    },
    'json-tde-solo': {
      userId: 'json-tde-solo',
      fullName: 'Solo',
      role: 'individual',
      tokenVersion: 1
    },
    'json-tde-admin': {
      userId: 'json-tde-admin',
      fullName: 'Admin',
      role: 'super_admin',
      tokenVersion: 1
    }
  });
  data.gymMembers.push({
    id: 'gm-json-tde-1',
    gymId: 'tde-gym-a',
    userId: 'json-tde-member-a',
    status: 'active'
  });

  try {
    const app = createTestApp();
    await withServer(app, async (baseUrl) => {
      // TDE-01: Public GET /api/gyms/:id returns ONLY approved public fields
      const pubRes = await fetch(`${baseUrl}/api/gyms/tde-gym-a`);
      assert.equal(pubRes.status, 200);
      const pubBody = await pubRes.json();
      assert.equal(pubBody.trainers.length, 1);
      assert.deepEqual(Object.keys(pubBody.trainers[0]).sort(), APPROVED_PUBLIC_TRAINER_KEYS);
      assert.equal(pubBody.trainers[0].email, undefined);
      assert.equal(pubBody.trainers[0].userId, undefined);
      assert.equal(pubBody.trainers[0].publicContact, undefined);

      // TDE-02: Unauthenticated -> 401
      assert.equal((await fetch(`${baseUrl}/api/gyms/tde-gym-a/pt/trainers`)).status, 401);

      // TDE-02: Cross-gym -> 403
      const gymBToken = makeToken({ id: 'json-tde-owner-b', email: 'ownerB@test.local', role: 'gym_owner' });
      assert.equal(
        (await fetch(`${baseUrl}/api/gyms/tde-gym-a/pt/trainers`, {
          headers: { Authorization: `Bearer ${gymBToken}` }
        })).status,
        403
      );

      // TDE-02: Unaffiliated -> 403
      const soloToken = makeToken({ id: 'json-tde-solo', email: 'solo@test.local', role: 'individual' });
      assert.equal(
        (await fetch(`${baseUrl}/api/gyms/tde-gym-a/pt/trainers`, {
          headers: { Authorization: `Bearer ${soloToken}` }
        })).status,
        403
      );

      // REV-02: Unaffiliated user with matching trainer fullName -> 403
      const impostorToken = makeToken({ id: 'json-tde-name-impostor', email: 'impostor@test.local', role: 'individual' });
      assert.equal(
        (await fetch(`${baseUrl}/api/gyms/tde-gym-a/pt/trainers`, {
          headers: { Authorization: `Bearer ${impostorToken}` }
        })).status,
        403
      );

      // REV-01: JSON suspended staff -> 403
      const suspToken = makeToken({ id: 'json-tde-staff-susp-a', email: 'suspA@test.local', role: 'trainer' });
      assert.equal(
        (await fetch(`${baseUrl}/api/gyms/tde-gym-a/pt/trainers`, {
          headers: { Authorization: `Bearer ${suspToken}` }
        })).status,
        403
      );

      // REV-01: JSON revoked staff -> 403
      const revToken = makeToken({ id: 'json-tde-staff-rev-a', email: 'revA@test.local', role: 'trainer' });
      assert.equal(
        (await fetch(`${baseUrl}/api/gyms/tde-gym-a/pt/trainers`, {
          headers: { Authorization: `Bearer ${revToken}` }
        })).status,
        403
      );

      // Staff without required PT permissions -> 403
      const noPermToken = makeToken({ id: 'json-tde-staff-noperm-a', email: 'nopermA@test.local', role: 'trainer' });
      assert.equal(
        (await fetch(`${baseUrl}/api/gyms/tde-gym-a/pt/trainers`, {
          headers: { Authorization: `Bearer ${noPermToken}` }
        })).status,
        403
      );

      // TDE-02: Active member -> 200 (omits email, userId, publicContact, excludes inactive trainers)
      const memberToken = makeToken({ id: 'json-tde-member-a', email: 'memberA@test.local', role: 'individual' });
      const memberRes = await fetch(`${baseUrl}/api/gyms/tde-gym-a/pt/trainers`, {
        headers: { Authorization: `Bearer ${memberToken}` }
      });
      assert.equal(memberRes.status, 200);
      const memberBody = await memberRes.json();
      assert.equal(memberBody.trainers.length, 1);
      assert.equal(memberBody.trainers[0].email, undefined);
      assert.equal(memberBody.trainers[0].userId, undefined);
      assert.equal(memberBody.trainers[0].publicContact, undefined);

      // TDE-02: Gym owner -> 200 (REV-03: excludes inactive trainers)
      const ownerToken = makeToken({ id: 'json-tde-owner-a', email: 'ownerA@test.local', role: 'gym_owner' });
      const ownerRes = await fetch(`${baseUrl}/api/gyms/tde-gym-a/pt/trainers`, {
        headers: { Authorization: `Bearer ${ownerToken}` }
      });
      assert.equal(ownerRes.status, 200);
      const ownerBody = await ownerRes.json();
      assert.equal(ownerBody.trainers.length, 1);
      assert.equal(ownerBody.trainers[0].id, 'json-tr-1');

      // TDE-02: Authorized staff -> 200
      const staffToken = makeToken({ id: 'json-tde-staff-a', email: 'staffA@test.local', role: 'trainer' });
      assert.equal(
        (await fetch(`${baseUrl}/api/gyms/tde-gym-a/pt/trainers`, {
          headers: { Authorization: `Bearer ${staffToken}` }
        })).status,
        200
      );

      // TDE-02: Super Admin -> 200
      const adminToken = makeToken({ id: 'json-tde-admin', email: 'admin@test.local', role: 'super_admin' });
      assert.equal(
        (await fetch(`${baseUrl}/api/gyms/tde-gym-a/pt/trainers`, {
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
    if (prevBackend === undefined) delete process.env.DB_BACKEND;
    else process.env.DB_BACKEND = prevBackend;
  }
});
