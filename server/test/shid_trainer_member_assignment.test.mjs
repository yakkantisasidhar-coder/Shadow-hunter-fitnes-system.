// server/test/shid_trainer_member_assignment.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import http from 'node:http';
import { initPgPool, closePgPool } from '../dist/db/pg.js';
import { gymsRouter } from '../dist/routes/gyms.js';
import { signUserToken } from '../dist/middleware/auth.js';

process.env.NODE_ENV = 'test';
process.env.ALLOW_MOCK_FIREBASE = 'true';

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
    async connect() {
      return mockClient;
    },
    async query(sql, params) {
      return handler(sql, params);
    },
    async end() {}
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

test('SH ID lookup, trainer assignment, multi-gym member assignment, removal, and cross-gym isolation (PG mode)', async () => {
  await withEnv(
    { DB_BACKEND: 'postgres', RUNTIME_DATABASE_URL: 'postgresql://user:pass@localhost:5432/testdb' },
    async () => {
      const users = new Map([
        ['owner-a', { id: 'owner-a', sh_id: '1111111111', email: 'ownera@test.local', full_name: 'Owner A', role: 'gym_owner', is_active: true, is_verified: true, avatar: null }],
        ['owner-b', { id: 'owner-b', sh_id: '2222222222', email: 'ownerb@test.local', full_name: 'Owner B', role: 'gym_owner', is_active: true, is_verified: true, avatar: null }],
        ['athlete-1', { id: 'athlete-1', sh_id: '5555555555', email: 'athlete1@test.local', full_name: 'Alex Athlete', role: 'individual', is_active: true, is_verified: true, avatar: 'https://example.com/alex.png' }],
        ['super-1', { id: 'super-1', sh_id: '6408808486', email: 'admin@test.local', full_name: 'Super Admin', role: 'super_admin', is_active: true, is_verified: true, avatar: null }]
      ]);
      const gyms = new Map([
        ['gym-a', { id: 'gym-a', owner_id: 'owner-a', name: 'Gym A' }],
        ['gym-b', { id: 'gym-b', owner_id: 'owner-b', name: 'Gym B' }]
      ]);
      const gymAccess = new Map([
        ['owner-a:gym-a', { user_id: 'owner-a', gym_id: 'gym-a', role: 'gym_owner', status: 'active', permissions: ['manage_gym_staff', 'manage_gym_members', 'view_member_profiles'] }],
        ['owner-b:gym-b', { user_id: 'owner-b', gym_id: 'gym-b', role: 'gym_owner', status: 'active', permissions: ['manage_gym_staff', 'manage_gym_members', 'view_member_profiles'] }]
      ]);
      const trainers = [];
      const members = [];

      const mockPool = createMockPool((sql, params) => {
        if (sql.includes('app.resolve_auth_by_jwt_user') || sql.includes('app.resolve_auth_by_id')) {
          const u = users.get(params[0]);
          if (!u) return { rows: [], rowCount: 0 };
          return { rows: [{ id: u.id, email: u.email, db_role: 'user', profile_role: u.role, is_active: u.is_active, is_verified: u.is_verified }], rowCount: 1 };
        }
        if (sql.includes('SELECT role, is_active FROM public.users')) {
          const u = users.get(params[0]);
          return { rows: u ? [{ role: u.role, is_active: u.is_active }] : [], rowCount: u ? 1 : 0 };
        }
        if (sql.includes('app.auth_lookup_by_sh_id')) {
          const shId = params[0];
          const found = [...users.values()].find(u => u.sh_id === shId);
          return { rows: found ? [{ id: found.id, sh_id: found.sh_id, email: found.email, full_name: found.full_name, role: found.role, is_verified: found.is_verified, is_active: found.is_active }] : [], rowCount: found ? 1 : 0 };
        }
        if (sql.includes('SELECT custom_avatar_url FROM public.user_profiles')) {
          const u = users.get(params[0]);
          return { rows: u ? [{ custom_avatar_url: u.avatar }] : [], rowCount: u ? 1 : 0 };
        }
        if (sql.includes('FROM public.user_gym_access') && sql.includes('WHERE user_id = $1 AND gym_id = $2')) {
          const rec = gymAccess.get(`${params[0]}:${params[1]}`);
          return { rows: rec ? [{ ...rec }] : [], rowCount: rec ? 1 : 0 };
        }
        if (sql.includes('FROM public.gyms')) {
          const g = gyms.get(params[0]);
          return { rows: g ? [{ ...g }] : [], rowCount: g ? 1 : 0 };
        }
        if (sql.includes('SELECT id, is_active FROM public.gym_trainers')) {
          const [gymId, userId] = params;
          const t = trainers.find(r => r.gym_id === gymId && r.user_id === userId);
          return { rows: t ? [{ id: t.id, is_active: t.is_active }] : [], rowCount: t ? 1 : 0 };
        }
        if (sql.includes('INSERT INTO public.gym_trainers')) {
          const [id, gym_id, user_id, name, email, specialty, experience_years, bio] = params;
          const row = { id, gym_id, user_id, name, email, specialty, experience_years, bio, assigned_clients_count: 0, is_active: true };
          trainers.push(row);
          return { rows: [{ ...row }], rowCount: 1 };
        }
        if (sql.includes('UPDATE public.gym_trainers') && sql.includes('is_active = FALSE')) {
          const [id, gym_id] = params;
          const t = trainers.find(r => r.id === id && r.gym_id === gym_id);
          if (!t) return { rows: [], rowCount: 0 };
          t.is_active = false;
          return { rows: [{ ...t }], rowCount: 1 };
        }
        if (sql.includes('INSERT INTO public.user_gym_access')) {
          const [user_id, gym_id, permissions] = params;
          const key = `${user_id}:${gym_id}`;
          const existing = gymAccess.get(key);
          if (!existing || !['gym_owner', 'manager'].includes(existing.role)) {
            gymAccess.set(key, {
              user_id,
              gym_id,
              role: 'trainer',
              status: 'active',
              permissions: typeof permissions === 'string' ? JSON.parse(permissions) : []
            });
          }
          return { rows: [{ ...gymAccess.get(key) }], rowCount: 1 };
        }
        if (sql.includes('UPDATE public.user_gym_access') && sql.includes('status = \'revoked\'')) {
          const [user_id, gym_id] = params;
          const key = `${user_id}:${gym_id}`;
          const existing = gymAccess.get(key);
          if (existing && existing.role === 'trainer') existing.status = 'revoked';
          return { rows: [], rowCount: 1 };
        }
        if (sql.includes('SELECT id FROM public.gym_members')) {
          const [gym_id, user_id] = params;
          const m = members.find(r => r.gym_id === gym_id && r.user_id === user_id && r.status === 'active');
          return { rows: m ? [{ id: m.id }] : [], rowCount: m ? 1 : 0 };
        }
        if (sql.includes('INSERT INTO public.gym_members')) {
          const [id, gym_id, user_id, user_name, user_email] = params;
          const row = { id, gym_id, user_id, user_name, user_email, status: 'active' };
          members.push(row);
          return { rows: [{ ...row }], rowCount: 1 };
        }
        if (sql.includes('UPDATE public.gym_members') && sql.includes('status = \'inactive\'')) {
          const [id, gym_id] = params;
          const m = members.find(r => r.id === id && r.gym_id === gym_id);
          if (!m) return { rows: [], rowCount: 0 };
          m.status = 'inactive';
          return { rows: [{ ...m }], rowCount: 1 };
        }
        if (sql.includes('INSERT INTO public.audit_logs')) {
          return { rows: [{ id: params[0] }], rowCount: 1 };
        }
        return { rows: [], rowCount: 0 };
      });
      initPgPool({ createPool: () => mockPool });

      const app = express();
      app.use(express.json());
      app.use('/api/gyms', gymsRouter);
      const srv = await startApp(app);

      try {
        const ownerAToken = signUserToken({ id: 'owner-a', email: 'ownera@test.local', role: 'gym_owner' });
        const ownerBToken = signUserToken({ id: 'owner-b', email: 'ownerb@test.local', role: 'gym_owner' });

        // 1. Invalid SH ID -> 400
        const badLookup = await fetch(`${srv.baseUrl}/api/gyms/gym-a/users/lookup?shId=123`, {
          headers: { Authorization: `Bearer ${ownerAToken}` }
        });
        assert.equal(badLookup.status, 400);

        // 2. Nonexistent SH ID -> 404
        const missLookup = await fetch(`${srv.baseUrl}/api/gyms/gym-a/users/lookup?shId=9999999999`, {
          headers: { Authorization: `Bearer ${ownerAToken}` }
        });
        assert.equal(missLookup.status, 404);

        // 3. Valid SH ID lookup -> returns name, shId, avatarUrl
        const okLookup = await fetch(`${srv.baseUrl}/api/gyms/gym-a/users/lookup?shId=5555555555`, {
          headers: { Authorization: `Bearer ${ownerAToken}` }
        });
        assert.equal(okLookup.status, 200);
        const okJson = await okLookup.json();
        assert.equal(okJson.user.shId, '5555555555');
        assert.equal(okJson.user.fullName, 'Alex Athlete');
        assert.equal(okJson.user.avatarUrl, 'https://example.com/alex.png');

        // 4. Cross-gym lookup denied -> 403
        const crossLookup = await fetch(`${srv.baseUrl}/api/gyms/gym-b/users/lookup?shId=5555555555`, {
          headers: { Authorization: `Bearer ${ownerAToken}` }
        });
        assert.equal(crossLookup.status, 403);

        // 5. Assign athlete-1 as Trainer in Gym A -> 201, primary role stays 'individual'
        const assignTr = await fetch(`${srv.baseUrl}/api/gyms/gym-a/trainers/assign-by-shid`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${ownerAToken}` },
          body: JSON.stringify({ shId: '5555555555', specialty: 'Strength', experienceYears: 4 })
        });
        assert.equal(assignTr.status, 201);
        const trJson = await assignTr.json();
        assert.equal(users.get('athlete-1').role, 'individual');
        assert.equal(gymAccess.get('athlete-1:gym-a').role, 'trainer');
        assert.equal(gymAccess.get('athlete-1:gym-a').status, 'active');

        // 6. Duplicate Trainer assignment in Gym A -> 409
        const dupTr = await fetch(`${srv.baseUrl}/api/gyms/gym-a/trainers/assign-by-shid`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${ownerAToken}` },
          body: JSON.stringify({ shId: '5555555555', specialty: 'Strength' })
        });
        assert.equal(dupTr.status, 409);

        // 7. Assign SAME user as Member in Gym B -> 201 (multi-gym support!)
        const assignMem = await fetch(`${srv.baseUrl}/api/gyms/gym-b/members/assign-by-shid`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${ownerBToken}` },
          body: JSON.stringify({ shId: '5555555555' })
        });
        assert.equal(assignMem.status, 201);
        const memJson = await assignMem.json();
        assert.equal(users.get('athlete-1').role, 'individual');

        // 8. Duplicate Member assignment in Gym B -> 409
        const dupMem = await fetch(`${srv.baseUrl}/api/gyms/gym-b/members/assign-by-shid`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${ownerBToken}` },
          body: JSON.stringify({ shId: '5555555555' })
        });
        assert.equal(dupMem.status, 409);

        // 9. Cross-gym trainer removal denied -> 403
        const crossDelTr = await fetch(`${srv.baseUrl}/api/gyms/gym-a/trainers/${trJson.trainer.id}`, {
          method: 'DELETE',
          headers: { Authorization: `Bearer ${ownerBToken}` }
        });
        assert.equal(crossDelTr.status, 403);

        // 10. Remove trainer from Gym A -> soft-deactivates & revokes gym-a access, Gym B member stays active
        const delTr = await fetch(`${srv.baseUrl}/api/gyms/gym-a/trainers/${trJson.trainer.id}`, {
          method: 'DELETE',
          headers: { Authorization: `Bearer ${ownerAToken}` }
        });
        assert.equal(delTr.status, 200);
        assert.equal(trainers[0].is_active, false);
        assert.equal(gymAccess.get('athlete-1:gym-a').status, 'revoked');
        assert.equal(members[0].status, 'active');

        // 11. Remove member from Gym B -> soft-deactivates, user account still exists
        const delMem = await fetch(`${srv.baseUrl}/api/gyms/gym-b/members/${memJson.member.id}`, {
          method: 'DELETE',
          headers: { Authorization: `Bearer ${ownerBToken}` }
        });
        assert.equal(delMem.status, 200);
        assert.equal(members[0].status, 'inactive');
        assert.ok(users.has('athlete-1'));

        // 12. Invalid/missing gym ID (gym-apex-1) even for Super Admin returns clean 404 (not raw FK error)
        const superToken = signUserToken({ id: 'super-1', email: 'admin@test.local', role: 'super_admin' });
        const missingGymTr = await fetch(`${srv.baseUrl}/api/gyms/gym-apex-1/trainers/assign-by-shid`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${superToken}` },
          body: JSON.stringify({ shId: '5555555555', specialty: 'Strength' })
        });
        assert.equal(missingGymTr.status, 404);

        const missingGymMem = await fetch(`${srv.baseUrl}/api/gyms/gym-apex-1/members/assign-by-shid`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${superToken}` },
          body: JSON.stringify({ shId: '5555555555' })
        });
        assert.equal(missingGymMem.status, 404);

        // 13. Super Admin account cannot be assigned as ordinary trainer or member -> 403
        const assignSuperTr = await fetch(`${srv.baseUrl}/api/gyms/gym-a/trainers/assign-by-shid`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${ownerAToken}` },
          body: JSON.stringify({ shId: '6408808486', specialty: 'Strength' })
        });
        assert.equal(assignSuperTr.status, 403);

        const assignSuperMem = await fetch(`${srv.baseUrl}/api/gyms/gym-a/members/assign-by-shid`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${ownerAToken}` },
          body: JSON.stringify({ shId: '6408808486' })
        });
        assert.equal(assignSuperMem.status, 403);
      } finally {
        await srv.close();
      }
    }
  );
});
