// server/test/role_badge_identity.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { initPgPool, closePgPool } from '../dist/db/pg.js';
import { userProfileRepository } from '../dist/db/repositories/userProfileRepository.js';

process.env.NODE_ENV = 'test';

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

async function resolveWithMock({ role, subRoles = [], accessRows = [], ownedGymRows = [] }) {
  const prevBackend = process.env.DB_BACKEND;
  const prevUrl = process.env.RUNTIME_DATABASE_URL;
  process.env.DB_BACKEND = 'postgres';
  process.env.RUNTIME_DATABASE_URL = 'postgresql://user:pass@localhost:5432/testdb';

  const mockPool = createMockPool((sql) => {
    if (sql.includes('FROM public.user_profiles')) {
      return {
        rows: [{
          id: 'u-test',
          user_id: 'u-test',
          sh_id: '1234567890',
          email: 'test@shadowhunter.local',
          full_name: 'Test User',
          role,
          sub_roles: subRoles,
          subscription_tier: 'free',
          created_at: '2026-01-01T00:00:00Z',
          updated_at: '2026-01-01T00:00:00Z'
        }],
        rowCount: 1
      };
    }
    if (sql.includes('FROM public.user_gym_access')) {
      return { rows: accessRows, rowCount: accessRows.length };
    }
    if (sql.includes('FROM public.gyms')) {
      return { rows: ownedGymRows, rowCount: ownedGymRows.length };
    }
    return { rows: [], rowCount: 0 };
  });

  initPgPool({ createPool: () => mockPool });
  try {
    return await userProfileRepository.getOwnProfile({ userId: 'u-test', gymId: null });
  } finally {
    await closePgPool();
    if (prevBackend === undefined) delete process.env.DB_BACKEND; else process.env.DB_BACKEND = prevBackend;
    if (prevUrl === undefined) delete process.env.RUNTIME_DATABASE_URL; else process.env.RUNTIME_DATABASE_URL = prevUrl;
  }
}

test('verifiedBadgeRole resolves all 5 roles strictly from server-side DB records', async () => {
  // 1. Super Admin
  const admin = await resolveWithMock({ role: 'super_admin' });
  assert.equal(admin.verifiedBadgeRole, 'super_admin');

  // 2. Verified Gym Owner (via user_gym_access) includes gym logo, location, and verification status
  const ownerViaAccess = await resolveWithMock({
    role: 'individual',
    accessRows: [{
      gym_id: 'gym-real-1',
      gym_name: 'Iron Temple',
      gym_logo_url: 'https://cdn.example.com/logo.png',
      gym_city: 'Hyderabad',
      gym_address: 'Banjara Hills',
      gym_status: 'approved',
      role: 'gym_owner',
      status: 'active',
      permissions: ['manage_gym_members'],
      granted_by: 'user-admin-1',
      created_at: '2026-02-01T00:00:00Z'
    }]
  });
  assert.equal(ownerViaAccess.verifiedBadgeRole, 'gym_owner');
  assert.equal(ownerViaAccess.role, 'individual'); // Primary role preserved
  assert.equal(ownerViaAccess.gymLogoUrl, 'https://cdn.example.com/logo.png');
  assert.equal(ownerViaAccess.gymLocation, 'Hyderabad • Banjara Hills');
  assert.equal(ownerViaAccess.gymVerificationStatus, 'approved');

  // 3. Verified Gym Owner (via public.gyms.owner_id fallback)
  const ownerViaTable = await resolveWithMock({
    role: 'gym_owner',
    ownedGymRows: [{
      id: 'gym-real-2',
      name: 'Titan Gym',
      status: 'approved',
      logo_url: 'https://cdn.example.com/titan.png',
      city: 'Bengaluru',
      address: 'Indiranagar'
    }]
  });
  assert.equal(ownerViaTable.verifiedBadgeRole, 'gym_owner');
  assert.equal(ownerViaTable.gymId, 'gym-real-2');
  assert.equal(ownerViaTable.gymName, 'Titan Gym');

  // 4. Revoked Gym Owner CANNOT keep the gym_owner badge
  const revokedOwner = await resolveWithMock({
    role: 'individual',
    accessRows: [{
      gym_id: 'gym-real-1',
      gym_name: 'Iron Temple',
      role: 'gym_owner',
      status: 'revoked',
      permissions: [],
      granted_by: 'user-admin-1',
      created_at: '2026-02-01T00:00:00Z'
    }]
  });
  assert.equal(revokedOwner.verifiedBadgeRole, 'individual');

  // 5. Trainer (via active gym access)
  const trainer = await resolveWithMock({
    role: 'individual',
    accessRows: [{
      gym_id: 'gym-real-1',
      gym_name: 'Iron Temple',
      role: 'trainer',
      status: 'active',
      permissions: ['view_member_profiles'],
      granted_by: 'owner-1',
      created_at: '2026-02-01T00:00:00Z'
    }]
  });
  assert.equal(trainer.verifiedBadgeRole, 'trainer');

  // 6. Gym Member
  const member = await resolveWithMock({ role: 'gym_member' });
  assert.equal(member.verifiedBadgeRole, 'gym_member');

  // 7. Individual
  const individual = await resolveWithMock({ role: 'individual' });
  assert.equal(individual.verifiedBadgeRole, 'individual');
});
