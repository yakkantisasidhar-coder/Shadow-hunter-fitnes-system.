// server/test/gym_owner_access_grant_revoke.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import http from 'node:http';
import { initPgPool, closePgPool } from '../dist/db/pg.js';
import { userProfileRepository } from '../dist/db/repositories/userProfileRepository.js';
import { adminRepository } from '../dist/db/repositories/adminRepository.js';
import { adminRouter } from '../dist/routes/admin.js';
import { signUserToken, requireGymPermission } from '../dist/middleware/auth.js';

process.env.NODE_ENV = 'test';
process.env.ALLOW_MOCK_FIREBASE = 'true';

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
    async connect() {
      return mockClient;
    },
    async query(sql, params) {
      queries.push({ sql, params });
      return handler(sql, params);
    },
    async end() {},
    _queries: () => queries
  };
}

function withEnv(vars, fn) {
  const prev = {};
  for (const [k, v] of Object.entries(vars)) {
    prev[k] = process.env[k];
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  return Promise.resolve()
    .then(fn)
    .finally(async () => {
      await closePgPool();
      for (const [k, v] of Object.entries(prev)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    });
}

function startApp(app) {
  return new Promise((resolve) => {
    const server = http.createServer(app);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({
        baseUrl: `http://127.0.0.1:${addr.port}`,
        close: () => new Promise((r) => server.close(r))
      });
    });
  });
}

test('getOwnProfile() populates active gymAccess, gymId, gymName, gymStatus while preserving shId, email, and role', async () => {
  await withEnv(
    { DB_BACKEND: 'postgres', RUNTIME_DATABASE_URL: 'postgresql://user:pass@localhost:5432/testdb' },
    async () => {
      const mockPool = createMockPool((sql, params) => {
        if (sql.includes('FROM public.user_profiles')) {
          assert.equal(params[0], 'user-ind-1');
          return {
            rows: [{
              id: 'user-ind-1',
              user_id: 'user-ind-1',
              sh_id: '1234567890',
              email: 'athlete@shadowhunter.test',
              full_name: 'Test Athlete',
              role: 'individual',
              sub_roles: [],
              subscription_tier: 'free',
              created_at: '2026-01-01T00:00:00Z',
              updated_at: '2026-01-01T00:00:00Z'
            }],
            rowCount: 1
          };
        }
        if (sql.includes('FROM public.user_gym_access')) {
          assert.equal(params[0], 'user-ind-1');
          return {
            rows: [{
              gym_id: 'gym-alpha',
              gym_name: 'Alpha Iron Gym',
              role: 'gym_owner',
              status: 'active',
              permissions: ['manage_members', 'manage_trainers'],
              granted_by: 'user-admin-1',
              created_at: '2026-02-01T00:00:00Z'
            }],
            rowCount: 1
          };
        }
        return { rows: [], rowCount: 0 };
      });
      initPgPool({ createPool: () => mockPool });

      const profile = await userProfileRepository.getOwnProfile({ userId: 'user-ind-1', gymId: null });
      assert.ok(profile);
      assert.equal(profile.role, 'individual');
      assert.equal(profile.shId, '1234567890');
      assert.equal(profile.email, 'athlete@shadowhunter.test');
      assert.equal(profile.gymId, 'gym-alpha');
      assert.equal(profile.gymName, 'Alpha Iron Gym');
      assert.equal(profile.gymStatus, 'approved');
      assert.equal(profile.gymAccess['gym-alpha'].status, 'active');
      assert.equal(profile.gymAccess['gym-alpha'].role, 'gym_owner');
      assert.deepEqual(profile.gymAccess['gym-alpha'].permissions, ['manage_members', 'manage_trainers']);
    }
  );
});

test('getOwnProfile() omits gymId and gymStatus when all user_gym_access records are revoked', async () => {
  await withEnv(
    { DB_BACKEND: 'postgres', RUNTIME_DATABASE_URL: 'postgresql://user:pass@localhost:5432/testdb' },
    async () => {
      const mockPool = createMockPool((sql) => {
        if (sql.includes('FROM public.user_profiles')) {
          return {
            rows: [{
              id: 'user-ind-2',
              user_id: 'user-ind-2',
              sh_id: '9876543210',
              email: 'revoked@shadowhunter.test',
              full_name: 'Revoked User',
              role: 'individual',
              sub_roles: [],
              subscription_tier: 'free',
              created_at: '2026-01-01T00:00:00Z',
              updated_at: '2026-01-01T00:00:00Z'
            }],
            rowCount: 1
          };
        }
        if (sql.includes('FROM public.user_gym_access')) {
          return {
            rows: [{
              gym_id: 'gym-alpha',
              gym_name: 'Alpha Iron Gym',
              role: 'gym_owner',
              status: 'revoked',
              permissions: ['manage_members'],
              granted_by: 'user-admin-1',
              created_at: '2026-02-01T00:00:00Z'
            }],
            rowCount: 1
          };
        }
        return { rows: [], rowCount: 0 };
      });
      initPgPool({ createPool: () => mockPool });

      const profile = await userProfileRepository.getOwnProfile({ userId: 'user-ind-2', gymId: null });
      assert.ok(profile);
      assert.equal(profile.role, 'individual');
      assert.equal(profile.gymId, undefined);
      assert.equal(profile.gymStatus, undefined);
      assert.equal(profile.gymAccess['gym-alpha'].status, 'revoked');
    }
  );
});

test('getOwnProfile() never overwrites super_admin role when gym access exists', async () => {
  await withEnv(
    { DB_BACKEND: 'postgres', RUNTIME_DATABASE_URL: 'postgresql://user:pass@localhost:5432/testdb' },
    async () => {
      const mockPool = createMockPool((sql) => {
        if (sql.includes('FROM public.user_profiles')) {
          return {
            rows: [{
              id: 'user-admin-1',
              user_id: 'user-admin-1',
              sh_id: '6408808486',
              email: 'admin@shadowhunter.test',
              full_name: 'Super Admin',
              role: 'super_admin',
              sub_roles: [],
              subscription_tier: 'annual',
              created_at: '2026-01-01T00:00:00Z',
              updated_at: '2026-01-01T00:00:00Z'
            }],
            rowCount: 1
          };
        }
        if (sql.includes('FROM public.user_gym_access')) {
          return {
            rows: [{
              gym_id: 'gym-alpha',
              gym_name: 'Alpha Iron Gym',
              role: 'gym_owner',
              status: 'active',
              permissions: ['manage_members'],
              granted_by: 'user-admin-1',
              created_at: '2026-02-01T00:00:00Z'
            }],
            rowCount: 1
          };
        }
        return { rows: [], rowCount: 0 };
      });
      initPgPool({ createPool: () => mockPool });

      const profile = await userProfileRepository.getOwnProfile({ userId: 'user-admin-1', gymId: null });
      assert.ok(profile);
      assert.equal(profile.role, 'super_admin');
      assert.equal(profile.shId, '6408808486');
    }
  );
});

test('adminRepository.grantGymAccess & revokeGymAccess generate unique audit_logs IDs across multi-gym grants', async () => {
  await withEnv(
    { DB_BACKEND: 'postgres', RUNTIME_DATABASE_URL: 'postgresql://user:pass@localhost:5432/testdb' },
    async () => {
      const auditIds = new Set();
      const accessRows = new Map();

      const mockPool = createMockPool((sql, params) => {
        if (sql.includes('FROM public.user_profiles') && sql.includes('role')) {
          return { rows: [{ id: 'user-admin-1', role: 'super_admin' }], rowCount: 1 };
        }
        if (sql.includes('INSERT INTO public.user_gym_access')) {
          const [targetUserId, gymId, role, permissions] = params;
          const row = { user_id: targetUserId, gym_id: gymId, role, status: 'active', permissions: JSON.parse(permissions) };
          accessRows.set(`${targetUserId}:${gymId}`, row);
          return { rows: [{ ...row }], rowCount: 1 };
        }
        if (sql.includes('UPDATE public.user_gym_access SET status = \'revoked\'')) {
          const [targetUserId, gymId] = params;
          const existing = accessRows.get(`${targetUserId}:${gymId}`);
          if (existing) existing.status = 'revoked';
          return { rows: existing ? [{ ...existing }] : [], rowCount: existing ? 1 : 0 };
        }
        if (sql.includes('INSERT INTO public.audit_logs')) {
          const id = params[0];
          assert.ok(!auditIds.has(id), `Duplicate audit_logs ID detected: ${id}`);
          auditIds.add(id);
          return { rows: [{ id }], rowCount: 1 };
        }
        return { rows: [], rowCount: 0 };
      });
      initPgPool({ createPool: () => mockPool });

      const r1 = await adminRepository.grantGymAccess({ userId: 'user-admin-1' }, {
        targetUserId: 'user-ind-1',
        gymId: 'gym-alpha',
        role: 'gym_owner',
        permissions: ['manage_members'],
        actorEmail: 'admin@shadowhunter.test'
      });
      const r2 = await adminRepository.grantGymAccess({ userId: 'user-admin-1' }, {
        targetUserId: 'user-ind-1',
        gymId: 'gym-beta',
        role: 'gym_owner',
        permissions: ['manage_members'],
        actorEmail: 'admin@shadowhunter.test'
      });
      const rev = await adminRepository.revokeGymAccess(
        { userId: 'user-admin-1' },
        'user-ind-1',
        'gym-alpha',
        'admin@shadowhunter.test'
      );

      assert.equal(r1.status, 'active');
      assert.equal(r2.status, 'active');
      assert.equal(rev.status, 'revoked');
      assert.equal(auditIds.size, 3);
    }
  );
});

test('POST /api/admin/gym-access/grant denies non-super-admin self-grant with 403 and allows super_admin grant/revoke', async () => {
  await withEnv(
    { DB_BACKEND: 'postgres', RUNTIME_DATABASE_URL: 'postgresql://user:pass@localhost:5432/testdb' },
    async () => {
      const accessStore = new Map();
      const mockPool = createMockPool((sql, params) => {
        if (sql.includes('app.resolve_auth_by_jwt_user') || sql.includes('app.resolve_auth_by_id')) {
          const id = params[0];
          if (id === 'user-admin-1') {
            return {
              rows: [{ id, email: 'admin@shadowhunter.test', db_role: 'admin', profile_role: 'super_admin', is_active: true, is_verified: true }],
              rowCount: 1
            };
          }
          return {
            rows: [{ id, email: 'athlete@shadowhunter.test', db_role: 'user', profile_role: 'individual', is_active: true, is_verified: true }],
            rowCount: 1
          };
        }
        if (sql.includes('FROM public.user_profiles') && sql.includes('role')) {
          const id = params[0];
          return {
            rows: [{ id, role: id === 'user-admin-1' ? 'super_admin' : 'individual' }],
            rowCount: 1
          };
        }
        if (sql.includes('INSERT INTO public.user_gym_access')) {
          const [targetUserId, gymId, role, permissions] = params;
          const row = { user_id: targetUserId, gym_id: gymId, role, status: 'active', permissions: JSON.parse(permissions) };
          accessStore.set(`${targetUserId}:${gymId}`, row);
          return { rows: [{ ...row }], rowCount: 1 };
        }
        if (sql.includes('UPDATE public.user_gym_access SET status = \'revoked\'')) {
          const [targetUserId, gymId] = params;
          const existing = accessStore.get(`${targetUserId}:${gymId}`);
          if (existing) existing.status = 'revoked';
          return { rows: existing ? [{ ...existing }] : [], rowCount: existing ? 1 : 0 };
        }
        if (sql.includes('INSERT INTO public.audit_logs')) {
          return { rows: [{ id: params[0] }], rowCount: 1 };
        }
        return { rows: [], rowCount: 0 };
      });
      initPgPool({ createPool: () => mockPool });

      const app = express();
      app.use(express.json());
      app.use('/api/admin', adminRouter);
      const srv = await startApp(app);

      try {
        const individualToken = signUserToken({ id: 'user-ind-1', email: 'athlete@shadowhunter.test', role: 'individual' });
        const adminToken = signUserToken({ id: 'user-admin-1', email: 'admin@shadowhunter.test', role: 'super_admin' });

        // Unauthorized self-grant must fail with 403
        const deniedRes = await fetch(`${srv.baseUrl}/api/admin/gym-access/grant`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${individualToken}` },
          body: JSON.stringify({ userId: 'user-ind-1', gymIds: ['gym-alpha'], role: 'gym_owner', permissions: ['manage_members'] })
        });
        assert.equal(deniedRes.status, 403);

        // Super Admin multi-gym grant succeeds
        const grantRes = await fetch(`${srv.baseUrl}/api/admin/gym-access/grant`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
          body: JSON.stringify({ userId: 'user-ind-1', gymIds: ['gym-alpha', 'gym-beta'], role: 'gym_owner', permissions: ['manage_members'] })
        });
        assert.equal(grantRes.status, 200);
        const grantJson = await grantRes.json();
        assert.equal(grantJson.success, true);
        assert.equal(grantJson.granted.length, 2);

        // Super Admin revoke succeeds
        const revokeRes = await fetch(`${srv.baseUrl}/api/admin/gym-access/revoke`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
          body: JSON.stringify({ userId: 'user-ind-1', gymId: 'gym-alpha' })
        });
        assert.equal(revokeRes.status, 200);
        assert.equal(accessStore.get('user-ind-1:gym-alpha').status, 'revoked');
        assert.equal(accessStore.get('user-ind-1:gym-beta').status, 'active');
      } finally {
        await srv.close();
      }
    }
  );
});

test('Cross-gym isolation: gym-alpha owner is denied access to gym-beta via requireGymPermission', async () => {
  await withEnv(
    { DB_BACKEND: 'postgres', RUNTIME_DATABASE_URL: 'postgresql://user:pass@localhost:5432/testdb' },
    async () => {
      const mockPool = createMockPool((sql, params) => {
        if (sql.includes('app.check_gym_access')) {
          // Only grant access to gym-alpha, never gym-beta
          return { rows: [{ allowed: params[1] === 'gym-alpha' }], rowCount: 1 };
        }
        if (sql.includes('FROM public.user_gym_access')) {
          const [userId, gymId] = params;
          if (userId === 'user-owner-a' && gymId === 'gym-alpha') {
            return {
              rows: [{ user_id: userId, gym_id: gymId, role: 'gym_owner', status: 'active', permissions: ['manage_members'] }],
              rowCount: 1
            };
          }
          return { rows: [], rowCount: 0 };
        }
        if (sql.includes('FROM public.gyms')) {
          return { rows: [{ id: 'gym-beta', owner_id: 'user-owner-b' }], rowCount: 1 };
        }
        return { rows: [], rowCount: 0 };
      });
      initPgPool({ createPool: () => mockPool });

      const req = {
        user: { id: 'user-owner-a', email: 'ownera@shadowhunter.test', role: 'individual' },
        params: { id: 'gym-beta' },
        body: {},
        query: {}
      };
      const res = {
        statusCode: 200,
        body: null,
        status(code) { this.statusCode = code; return this; },
        json(payload) { this.body = payload; return this; }
      };
      let nextCalled = false;

      await requireGymPermission('manage_members')(req, res, () => { nextCalled = true; });
      assert.equal(nextCalled, false);
      assert.equal(res.statusCode, 403);
    }
  );
});
