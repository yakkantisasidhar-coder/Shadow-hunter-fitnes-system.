// server/test/auth_core_repos.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import jwt from 'jsonwebtoken';
import { initPgPool, closePgPool } from '../dist/db/pg.js';
import { resolveFirebaseIdentity, resolveVerifiedJwtIdentity } from '../dist/db/repositories/authResolver.js';
import { userRepository, DuplicateUserEmailError } from '../dist/db/repositories/userRepository.js';
import { userProfileRepository } from '../dist/db/repositories/userProfileRepository.js';
import { authorizationRepository } from '../dist/db/repositories/authorizationRepository.js';
import { requireAuth, requireGymPermission, signUserToken } from '../dist/middleware/auth.js';

process.env.NODE_ENV = 'test';
process.env.ALLOW_MOCK_FIREBASE = 'true';

function createStatefulMockPool(handler) {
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

function createMockRes() {
  return {
    statusCode: 200,
    body: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.body = payload;
      return this;
    }
  };
}

test('1 & 4. Valid Firebase token resolves internal user ID; request body/query cannot override UID', async () => {
  await closePgPool();
  const prevBackend = process.env.DB_BACKEND;
  const prevUrl = process.env.RUNTIME_DATABASE_URL;
  process.env.DB_BACKEND = 'postgres';
  process.env.RUNTIME_DATABASE_URL = 'postgresql://user:pass@localhost:5432/testdb';

  const mockPool = createStatefulMockPool((sql, params) => {
    if (sql.includes('app.resolve_auth_by_firebase_uid($1, $2)') && params[0] === 'fb-uid-real') {
      return {
        rows: [{
          id: 'user-internal-1',
          email: 'real@shadowhunter.com',
          db_role: 'user',
          profile_role: 'gym_member',
          firebase_uid: 'fb-uid-real',
          is_active: true,
          is_verified: true
        }],
        rowCount: 1
      };
    }
    return { rows: [], rowCount: 0 };
  });
  initPgPool({ createPool: () => mockPool });

  const req = {
    headers: { authorization: 'Bearer mock_fb_token_fb-uid-real:::real@shadowhunter.com' },
    body: { userId: 'user-admin-1', firebaseUid: 'fb-uid-spoofed', role: 'super_admin' },
    query: { userId: 'user-admin-1' }
  };
  const res = createMockRes();
  let nextCalled = false;

  await requireAuth(req, res, () => { nextCalled = true; });

  assert.equal(nextCalled, true);
  assert.equal(req.user.id, 'user-internal-1');
  assert.equal(req.user.email, 'real@shadowhunter.com');
  assert.equal(req.user.role, 'gym_member');

  await closePgPool();
  if (prevBackend === undefined) delete process.env.DB_BACKEND; else process.env.DB_BACKEND = prevBackend;
  if (prevUrl === undefined) delete process.env.RUNTIME_DATABASE_URL; else process.env.RUNTIME_DATABASE_URL = prevUrl;
});

test('2 & 3. Invalid and expired tokens are rejected with 401', async () => {
  const prevBackend = process.env.DB_BACKEND;
  process.env.DB_BACKEND = 'postgres';

  // Invalid token
  const reqInvalid = { headers: { authorization: 'Bearer invalid.jwt.token' } };
  const resInvalid = createMockRes();
  let next1 = false;
  await requireAuth(reqInvalid, resInvalid, () => { next1 = true; });
  assert.equal(next1, false);
  assert.equal(resInvalid.statusCode, 401);

  // Expired custom JWT
  const secret = process.env.JWT_SECRET || 'shadow_hunter_fitness_super_secure_jwt_secret_2025_prod_key';
  const expiredToken = jwt.sign({ id: 'user-1', email: 'a@b.com', role: 'individual' }, secret, { expiresIn: -10 });
  const reqExpired = { headers: { authorization: `Bearer ${expiredToken}` } };
  const resExpired = createMockRes();
  let next2 = false;
  await requireAuth(reqExpired, resExpired, () => { next2 = true; });
  assert.equal(next2, false);
  assert.equal(resExpired.statusCode, 401);

  if (prevBackend === undefined) delete process.env.DB_BACKEND; else process.env.DB_BACKEND = prevBackend;
});

test('5. Unknown Firebase UID returns null from resolver and 401 from requireAuth', async () => {
  await closePgPool();
  const prevBackend = process.env.DB_BACKEND;
  const prevUrl = process.env.RUNTIME_DATABASE_URL;
  process.env.DB_BACKEND = 'postgres';
  process.env.RUNTIME_DATABASE_URL = 'postgresql://user:pass@localhost:5432/testdb';

  const mockPool = createStatefulMockPool(() => ({ rows: [], rowCount: 0 }));
  initPgPool({ createPool: () => mockPool });

  const resolved = await resolveFirebaseIdentity('unknown-uid', 'none@example.com', true);
  assert.equal(resolved, null);

  // Verify resolveFirebaseIdentity never returns password_hash or tokens and uses SECURITY DEFINER RPC
  const state = mockPool._state();
  const rpcCall = state.queries.find(q => q.sql.includes('app.resolve_auth_by_firebase_uid'));
  assert.ok(rpcCall);
  assert.equal(rpcCall.sql.includes('password_hash'), false);
  assert.equal(state.queries.some(q => q.sql.includes('FROM public.users')), false);

  const req = { headers: { authorization: 'Bearer mock_fb_token_unknown-uid:::none@example.com' } };
  const res = createMockRes();
  let nextCalled = false;
  await requireAuth(req, res, () => { nextCalled = true; });
  assert.equal(nextCalled, false);
  assert.equal(res.statusCode, 401);

  await closePgPool();
  if (prevBackend === undefined) delete process.env.DB_BACKEND; else process.env.DB_BACKEND = prevBackend;
  if (prevUrl === undefined) delete process.env.RUNTIME_DATABASE_URL; else process.env.RUNTIME_DATABASE_URL = prevUrl;
});

test('6 & 9. Duplicate registration throws DuplicateUserEmailError and role escalation to super_admin is prevented', async () => {
  await closePgPool();
  const prevUrl = process.env.RUNTIME_DATABASE_URL;
  process.env.RUNTIME_DATABASE_URL = 'postgresql://user:pass@localhost:5432/testdb';

  let insertedRole = null;
  const mockPool = createStatefulMockPool((sql, params) => {
    if (sql.includes('INSERT INTO public.users')) {
      insertedRole = params[3];
      if (params[1] === 'dup@shadowhunter.com') {
        const err = new Error('duplicate key value violates unique constraint');
        err.code = '23505';
        throw err;
      }
      return {
        rows: [{
          id: params[0], email: params[1], role: params[3],
          is_verified: false, firebase_uid: null, is_active: true,
          created_at: new Date(), updated_at: new Date()
        }],
        rowCount: 1
      };
    }
    return { rows: [], rowCount: 0 };
  });
  initPgPool({ createPool: () => mockPool });

  // Attempt role escalation via createUser
  const created = await userRepository.createUser({
    id: 'user-new-1',
    email: 'new@shadowhunter.com',
    passwordHash: 'hash',
    appRole: 'super_admin'
  });
  assert.equal(insertedRole, 'user');
  assert.equal(created.role, 'user');

  // Duplicate email check
  await assert.rejects(
    () => userRepository.createUser({ id: 'user-dup', email: 'dup@shadowhunter.com', passwordHash: 'hash' }),
    DuplicateUserEmailError
  );

  await closePgPool();
  if (prevUrl === undefined) delete process.env.RUNTIME_DATABASE_URL; else process.env.RUNTIME_DATABASE_URL = prevUrl;
});

test('7, 8 & 13. Profile isolation and RLS context use verified internal userId', async () => {
  await closePgPool();
  const prevUrl = process.env.RUNTIME_DATABASE_URL;
  process.env.RUNTIME_DATABASE_URL = 'postgresql://user:pass@localhost:5432/testdb';

  const mockPool = createStatefulMockPool((sql, params) => {
    if (sql.includes('FROM public.user_profiles')) {
      return {
        rows: [{
          id: params[0], user_id: params[0], email: 'athlete@shadowhunter.com',
          full_name: 'Alex', role: 'individual', sub_roles: [],
          subscription_tier: 'free', created_at: new Date(), updated_at: new Date()
        }],
        rowCount: 1
      };
    }
    return { rows: [], rowCount: 0 };
  });
  initPgPool({ createPool: () => mockPool });

  const profile = await userProfileRepository.getOwnProfile({ userId: 'user-athlete-1' });
  assert.equal(profile.id, 'user-athlete-1');

  const state = mockPool._state();
  const setConfigQuery = state.queries.find(q => q.sql.includes('set_config'));
  assert.deepEqual(setConfigQuery.params, ['user-athlete-1', '']);
  assert.equal(state.releasedCount, 1);

  await closePgPool();
  if (prevUrl === undefined) delete process.env.RUNTIME_DATABASE_URL; else process.env.RUNTIME_DATABASE_URL = prevUrl;
});

test('10, 11 & 12. Gym membership authorization, cross-gym denial, and Super Host override', async () => {
  await closePgPool();
  const prevBackend = process.env.DB_BACKEND;
  const prevUrl = process.env.RUNTIME_DATABASE_URL;
  process.env.DB_BACKEND = 'postgres';
  process.env.RUNTIME_DATABASE_URL = 'postgresql://user:pass@localhost:5432/testdb';

  const mockPool = createStatefulMockPool((sql, params) => {
    if (sql.includes('FROM public.users')) {
      if (params[0] === 'user-admin-1') {
        return { rows: [{ role: 'super_admin', is_active: true }], rowCount: 1 };
      }
      return { rows: [{ role: 'user', is_active: true }], rowCount: 1 };
    }
    if (sql.includes('FROM public.user_gym_access')) {
  if (params[0] === 'user-owner-1' && params[1] === 'gym-apex-1') {
    return {
      rows: [{
        role: 'gym_owner',
        status: 'active',
        permissions: ['manage_members', 'manage_gym_staff']
      }],
      rowCount: 1
    };
  }

  if (params[0] === 'user-limited-1' && params[1] === 'gym-apex-1') {
    return {
      rows: [{
        role: 'gym_owner',
        status: 'active',
        permissions: ['manage_members']
      }],
      rowCount: 1
    };
  }

  return { rows: [], rowCount: 0 };
}
    if (sql.includes('FROM public.gym_members')) {
      if (params[0] === 'user-member-1' && params[1] === 'gym-apex-1') {
        return { rows: [{ id: 'gm-1', status: 'active' }], rowCount: 1 };
      }
      return { rows: [], rowCount: 0 };
    }
    return { rows: [], rowCount: 0 };
  });
  initPgPool({ createPool: () => mockPool });

  // Active membership check
  const memOk = await authorizationRepository.verifyGymMembership({ userId: 'user-member-1' }, 'gym-apex-1');
  assert.equal(memOk.isMember, true);
  const memDeny = await authorizationRepository.verifyGymMembership({ userId: 'user-member-1' }, 'gym-titan-2');
  assert.equal(memDeny.isMember, false);

  // Cross-gym denial via middleware
    const staffMw = requireGymPermission('manage_gym_staff', 'id');

  // Authorized owner with manage_gym_staff
  const reqAllowed = {
    user: { id: 'user-owner-1', email: 'o@g.com', role: 'gym_owner' },
    params: { id: 'gym-apex-1' }
  };
  const resAllowed = createMockRes();
  let nextAllowed = false;

  await staffMw(reqAllowed, resAllowed, () => { nextAllowed = true; });

  assert.equal(nextAllowed, true, 'Owner with staff permission should be allowed');

  // Owner without manage_gym_staff
  const reqLimited = {
    user: { id: 'user-limited-1', email: 'limited@g.com', role: 'gym_owner' },
    params: { id: 'gym-apex-1' }
  };
  const resLimited = createMockRes();
  let nextLimited = false;

  await staffMw(reqLimited, resLimited, () => { nextLimited = true; });

  assert.equal(nextLimited, false, 'Owner without staff permission must be denied');
  assert.equal(resLimited.statusCode, 403);

  // Cross-gym denial
  const reqCross = {
    user: { id: 'user-owner-1', email: 'o@g.com', role: 'gym_owner' },
    params: { id: 'gym-titan-2' }
  };
  const resCross = createMockRes();
  let nextCross = false;

  await staffMw(reqCross, resCross, () => { nextCross = true; });

  assert.equal(nextCross, false);
  assert.equal(resCross.statusCode, 403);

  // Super Admin override
  const reqSuper = {
    user: { id: 'user-admin-1', email: 'admin@g.com', role: 'super_admin' },
    params: { id: 'gym-titan-2' }
  };
  const resSuper = createMockRes();
  let nextSuper = false;

  await staffMw(reqSuper, resSuper, () => { nextSuper = true; });

  assert.equal(nextSuper, true, 'Super Admin should be allowed');

  await closePgPool();
  if (prevBackend === undefined) delete process.env.DB_BACKEND; else process.env.DB_BACKEND = prevBackend;
  if (prevUrl === undefined) delete process.env.RUNTIME_DATABASE_URL; else process.env.RUNTIME_DATABASE_URL = prevUrl;
});

test('14 & 15. Transaction rolls back on repository error and always releases client', async () => {
  await closePgPool();
  const prevUrl = process.env.RUNTIME_DATABASE_URL;
  process.env.RUNTIME_DATABASE_URL = 'postgresql://user:pass@localhost:5432/testdb';

  const mockPool = createStatefulMockPool((sql) => {
    if (sql.includes('UPDATE public.user_profiles')) {
      throw new Error('DB constraint error');
    }
    return { rows: [], rowCount: 0 };
  });
  initPgPool({ createPool: () => mockPool });

  await assert.rejects(
    () => userProfileRepository.updateOwnProfile({ userId: 'user-1' }, { fullName: 'New Name' }),
    /DB constraint error/
  );

  const state = mockPool._state();
  assert.equal(state.queries[state.queries.length - 1].sql, 'ROLLBACK');
  assert.equal(state.releasedCount, 1);

  await closePgPool();
  if (prevUrl === undefined) delete process.env.RUNTIME_DATABASE_URL; else process.env.RUNTIME_DATABASE_URL = prevUrl;
});

test('16. JSON backend authentication remains functional when DB_BACKEND=json', async () => {
  const prevBackend = process.env.DB_BACKEND;
  process.env.DB_BACKEND = 'json';

  const token = signUserToken({ id: 'user-athlete-1', email: 'alex@shadowhunter.com', role: 'individual' });
  const req = { headers: { authorization: `Bearer ${token}` } };
  const res = createMockRes();
  let nextCalled = false;

  await requireAuth(req, res, () => { nextCalled = true; });
  assert.equal(nextCalled, true);
  assert.equal(req.user.id, 'user-athlete-1');

  if (prevBackend === undefined) delete process.env.DB_BACKEND; else process.env.DB_BACKEND = prevBackend;
});

test('17. Static SQL audit of 004_pre_auth_resolver.sql verifies RLS, SECURITY DEFINER, search_path, and PUBLIC revoke', () => {
  const sqlPath = path.resolve(import.meta.dirname, '../src/db/sql/004_pre_auth_resolver.sql');
  const rawSql = fs.readFileSync(sqlPath, 'utf-8');
  const sql = rawSql.split('\n').filter(l => !l.trim().startsWith('--')).join('\n');

  assert.match(sql, /REVOKE CREATE ON SCHEMA public, app FROM PUBLIC;/);
  assert.match(sql, /REVOKE CREATE ON SCHEMA public, app FROM shadow_app_user;/);
  assert.match(sql, /ALTER TABLE public\.users ENABLE ROW LEVEL SECURITY;/);
  assert.match(sql, /ALTER TABLE public\.user_profiles ENABLE ROW LEVEL SECURITY;/);
  assert.match(sql, /CREATE OR REPLACE FUNCTION app\.resolve_auth_by_firebase_uid/);
  assert.match(sql, /SECURITY DEFINER/);
  assert.match(sql, /SET search_path = pg_catalog, app, public, pg_temp/);
  assert.match(sql, /pg_catalog\.btrim/);
  assert.match(sql, /pg_catalog\.lower/);
  assert.match(sql, /REVOKE ALL ON FUNCTION app\.resolve_auth_by_firebase_uid\(VARCHAR, VARCHAR\) FROM PUBLIC;/);
  assert.match(sql, /GRANT EXECUTE ON FUNCTION app\.resolve_auth_by_firebase_uid\(VARCHAR, VARCHAR\) TO shadow_app_user;/);
  assert.match(sql, /REVOKE ALL ON FUNCTION app\.resolve_auth_by_jwt_user\(VARCHAR\) FROM PUBLIC;/);
  assert.match(sql, /GRANT EXECUTE ON FUNCTION app\.resolve_auth_by_jwt_user\(VARCHAR\) TO shadow_app_user;/);
  assert.equal(sql.includes('password_hash'), false);
  assert.equal(sql.includes('reset_token'), false);
  assert.equal(sql.includes('verification_token'), false);
});

test('19. Unverified Firebase email cannot trigger email-based account linking; verified email can', async () => {
  await closePgPool();
  const prevUrl = process.env.RUNTIME_DATABASE_URL;
  process.env.RUNTIME_DATABASE_URL = 'postgresql://user:pass@localhost:5432/testdb';

  const mockPool = createStatefulMockPool((sql, params) => {
    if (sql.includes('app.resolve_auth_by_firebase_uid($1, $2)')) {
      // Simulate DB function: only links if $2 (verified email) is non-null
      if (params[0] === 'fb-new-uid' && params[1] === 'alex@shadowhunter.com') {
        return {
          rows: [{
            id: 'user-athlete-1',
            email: 'alex@shadowhunter.com',
            db_role: 'user',
            profile_role: 'individual',
            firebase_uid: null,
            is_active: true,
            is_verified: true
          }],
          rowCount: 1
        };
      }
      return { rows: [], rowCount: 0 };
    }
    return { rows: [], rowCount: 0 };
  });
  initPgPool({ createPool: () => mockPool });

  // Unverified email: resolveFirebaseIdentity MUST pass null for $2
  const unverified = await resolveFirebaseIdentity('fb-new-uid', 'alex@shadowhunter.com', false);
  assert.equal(unverified, null);
  const firstCall = mockPool._state().queries.find(q => q.sql.includes('app.resolve_auth_by_firebase_uid'));
  assert.deepEqual(firstCall.params, ['fb-new-uid', null]);

  // Verified email: resolveFirebaseIdentity passes normalized email for $2
  const verified = await resolveFirebaseIdentity('fb-new-uid', 'alex@shadowhunter.com', true);
  assert.equal(verified.id, 'user-athlete-1');

  await closePgPool();
  if (prevUrl === undefined) delete process.env.RUNTIME_DATABASE_URL; else process.env.RUNTIME_DATABASE_URL = prevUrl;
});

test('18. resolveVerifiedJwtIdentity calls app.resolve_auth_by_jwt_user($1) inside transaction', async () => {
  await closePgPool();
  const prevUrl = process.env.RUNTIME_DATABASE_URL;
  process.env.RUNTIME_DATABASE_URL = 'postgresql://user:pass@localhost:5432/testdb';

  const mockPool = createStatefulMockPool((sql, params) => {
    if (sql.includes('app.resolve_auth_by_jwt_user($1)') && params[0] === 'user-jwt-1') {
      return {
        rows: [{
          id: 'user-jwt-1',
          email: 'jwt@shadowhunter.com',
          db_role: 'gym_owner',
          profile_role: 'gym_owner',
          firebase_uid: null,
          is_active: true,
          is_verified: true
        }],
        rowCount: 1
      };
    }
    return { rows: [], rowCount: 0 };
  });
  initPgPool({ createPool: () => mockPool });

  const resolved = await resolveVerifiedJwtIdentity('user-jwt-1');
  assert.equal(resolved.id, 'user-jwt-1');
  assert.equal(resolved.role, 'gym_owner');
  assert.equal(mockPool._state().releasedCount, 1);

  await closePgPool();
  if (prevUrl === undefined) delete process.env.RUNTIME_DATABASE_URL; else process.env.RUNTIME_DATABASE_URL = prevUrl;
});
