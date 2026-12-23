// server/test/phase6b_isolation_privacy.test.mjs
// Phase 6B Priority 1-4: Public Gym/Trainer/Member Privacy, Migration 015 Static SQL, and Cross-Gym Isolation
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import { fileURLToPath } from 'node:url';
import { initPgPool, closePgPool } from '../dist/db/pg.js';
import { dbStore } from '../dist/db/store.js';
import { signUserToken } from '../dist/middleware/auth.js';
import { publicProfilesRouter } from '../dist/routes/publicProfiles.js';
import { gymsRouter } from '../dist/routes/gyms.js';
import { whatsappRouter } from '../dist/routes/whatsapp.js';
import { leaderboardsRouter } from '../dist/routes/leaderboards.js';
import { trainerRepository } from '../dist/db/repositories/trainerRepository.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '../..');

function withServer(routerMountPath, router, fn) {
  const app = express();
  app.use(express.json());
  app.use(routerMountPath, router);
  app.use((err, _req, res, _next) => {
    res.status(err?.statusCode || 500).json({ error: err?.message || 'Internal error' });
  });
  return new Promise((resolve, reject) => {
    const server = app.listen(0, '127.0.0.1', async () => {
      const addr = server.address();
      try {
        await fn(`http://127.0.0.1:${addr.port}`);
        server.close(resolve);
      } catch (e) {
        server.close(() => reject(e));
      }
    });
  });
}

test('P1-P4 (STATIC): Migration 015 hardens public_gym_directory, trainer_public_profiles, gym_members RLS, and book_group_class', () => {
  const sql015 = fs.readFileSync(path.join(repoRoot, 'server/src/db/sql/015_phase6b_rls_and_views_hardening.sql'), 'utf8');

  // P1-A: public_gym_directory security_invoker + read-only grants
  assert.match(sql015, /CREATE VIEW public\.public_gym_directory\s+WITH \(security_invoker = true\)/);
  assert.match(sql015, /REVOKE ALL ON TABLE public\.public_gym_directory FROM PUBLIC, anon, authenticated, service_role;/);
  assert.match(sql015, /GRANT SELECT ON TABLE public\.public_gym_directory TO shadow_app_user;/);

  // P2-C: trainer_public_profiles safe JSONB check (no ::boolean cast in SQL) + suspension filter
  const viewSqlSection = sql015.slice(
    sql015.indexOf('CREATE VIEW public.trainer_public_profiles'),
    sql015.indexOf('ALTER VIEW public.trainer_public_profiles')
  );
  assert.doesNotMatch(viewSqlSection, /::boolean/i);
  assert.match(sql015, /pg_catalog\.jsonb_typeof\(t\.public_contact\) = 'object'/);
  assert.match(sql015, /COALESCE\(up\.is_suspended, FALSE\) = FALSE/);

  // P2-D: app.get_public_member_profile SECURITY DEFINER
  assert.match(sql015, /CREATE OR REPLACE FUNCTION app\.get_public_member_profile/);
  assert.match(sql015, /ALTER FUNCTION app\.get_public_member_profile\(VARCHAR\) OWNER TO postgres;/);
  assert.match(sql015, /GRANT EXECUTE ON FUNCTION app\.get_public_member_profile\(VARCHAR\) TO shadow_app_user;/);

  // P3-F: gym_members RLS split + protected columns trigger
  assert.match(sql015, /DROP POLICY IF EXISTS policy_gym_members_iso ON public\.gym_members;/);
  assert.match(sql015, /CREATE POLICY policy_gym_members_select ON public\.gym_members/);
  assert.match(sql015, /CREATE POLICY policy_gym_members_insert ON public\.gym_members/);
  assert.match(sql015, /CREATE POLICY policy_gym_members_update ON public\.gym_members/);
  assert.match(sql015, /CREATE POLICY policy_gym_members_delete ON public\.gym_members/);
  assert.match(sql015, /CREATE TRIGGER trg_gym_members_protect_fields/);

  // P4-G: book_group_class active membership + p_member_id validation
  assert.match(sql015, /Active gym membership required to book group class/);
  assert.match(sql015, /Invalid member_id for authenticated user/);
});

test('P1-B & P2-C/D (JSON): public gym/member endpoints sanitize private fields, check approval/suspension, and scope achievements', async () => {
  await closePgPool();
  const prevBackend = process.env.DB_BACKEND;
  delete process.env.DB_BACKEND;

  const origSave = dbStore.save.bind(dbStore);
  dbStore.save = () => {};
  const data = dbStore.getData();
  const snapGyms = [...data.gyms];
  const snapProfiles = { ...data.userProfiles };
  const snapAchievements = [...(data.achievements || [])];

  data.gyms.push(
    {
      id: 'gym-pub-ok',
      name: 'Approved Public Gym',
      ownerId: 'u-own-1',
      ownerEmail: 'secret-owner@gym.test',
      ownerName: 'Secret Owner',
      address: '100 Main St',
      city: 'Hyderabad',
      phone: '+91-9999900000',
      joinCode: 'SECRET-JOIN-99',
      capacity: 150,
      memberCount: 40,
      facilities: ['Squat Racks'],
      status: 'approved',
      claimStatus: 'verified',
      verificationStatus: 'verified',
      ownershipHistory: [{ ownerId: 'u-own-1' }]
    },
    {
      id: 'gym-pub-pend',
      name: 'Pending Hidden Gym',
      ownerId: 'u-own-2',
      ownerEmail: 'pending@gym.test',
      ownerName: 'Pending Owner',
      address: '200 Side St',
      city: 'Hyderabad',
      phone: '+91-8888800000',
      joinCode: 'PEND-JOIN-11',
      capacity: 50,
      memberCount: 1,
      facilities: [],
      status: 'pending',
      claimStatus: 'pending_review',
      verificationStatus: 'under_review'
    }
  );

  data.userProfiles['mem-pub-1'] = {
    id: 'mem-pub-1',
    userId: 'mem-pub-1',
    email: 'private-member@test.local',
    fullName: 'Public Athlete',
    role: 'gym_member',
    publicProfileEnabled: true,
    isSuspended: false,
    privacySettings: { showBio: true, showBadges: true, showChallenges: true, showConsistency: true, showRankings: true }
  };
  data.userProfiles['mem-susp-1'] = {
    id: 'mem-susp-1',
    userId: 'mem-susp-1',
    email: 'suspended@test.local',
    fullName: 'Suspended Athlete',
    role: 'gym_member',
    publicProfileEnabled: true,
    isSuspended: true
  };
  data.achievements = [
    { id: 'ach-own', userId: 'mem-pub-1', title: 'Own Badge', description: 'Mine', icon: 'trophy', category: 'strength', isUnlocked: true },
    { id: 'ach-other', userId: 'mem-other-99', title: 'Other User Badge', description: 'Leak', icon: 'star', category: 'streak', isUnlocked: true }
  ];

  try {
    await withServer('/api/public', publicProfilesRouter, async (baseUrl) => {
      const gymRes = await fetch(`${baseUrl}/api/public/gyms/gym-pub-ok`);
      assert.equal(gymRes.status, 200);
      const gymJson = await gymRes.json();
      assert.equal(gymJson.gym.ownerId, undefined);
      assert.equal(gymJson.gym.ownerEmail, undefined);
      assert.equal(gymJson.gym.ownerName, undefined);
      assert.equal(gymJson.gym.phone, undefined);
      assert.equal(gymJson.gym.joinCode, undefined);

      const pendRes = await fetch(`${baseUrl}/api/public/gyms/gym-pub-pend`);
      assert.equal(pendRes.status, 404);

      const memRes = await fetch(`${baseUrl}/api/public/members/mem-pub-1`);
      assert.equal(memRes.status, 200);
      const memBody = await memRes.json();
      assert.equal(memBody.member.email, undefined);
      assert.equal(memBody.member.badges.length, 1);
      assert.equal(memBody.member.badges[0].id, 'ach-own');

      const suspRes = await fetch(`${baseUrl}/api/public/members/mem-susp-1`);
      assert.equal(suspRes.status, 404);
    });

    await withServer('/api/gyms', gymsRouter, async (baseUrl) => {
      const gRes = await fetch(`${baseUrl}/api/gyms/gym-pub-ok`);
      assert.equal(gRes.status, 200);
      const gBody = await gRes.json();
      assert.equal(gBody.gym.ownerId, undefined);
      assert.equal(gBody.gym.ownerEmail, undefined);
      assert.equal(gBody.gym.ownerName, undefined);
      assert.equal(gBody.gym.phone, undefined);
      assert.equal(gBody.gym.joinCode, undefined);
      assert.equal(gBody.gym.ownershipHistory, undefined);

      const pRes = await fetch(`${baseUrl}/api/gyms/gym-pub-pend`);
      assert.equal(pRes.status, 404);
    });
  } finally {
    data.gyms = snapGyms;
    data.userProfiles = snapProfiles;
    data.achievements = snapAchievements;
    dbStore.save = origSave;
    if (prevBackend !== undefined) process.env.DB_BACKEND = prevBackend;
  }
});

test('P6B-NEW (JSON & MOCKED PG): WhatsApp consent IDOR rejected and leaderboards exclude suspended/inactive users & cross-user achievements', async () => {
  await closePgPool();
  const prevBackend = process.env.DB_BACKEND;
  delete process.env.DB_BACKEND;

  const origSave = dbStore.save.bind(dbStore);
  dbStore.save = () => {};
  const data = dbStore.getData();
  const snapUsers = [...data.users];
  const snapProfiles = { ...data.userProfiles };
  const snapMembers = [...(data.gymMembers || [])];
  const snapTrainers = [...(data.gymTrainers || [])];
  const snapConsent = [...(data.whatsappConsentRecords || [])];
  const snapAch = [...(data.achievements || [])];

  data.users.push(
    { id: 'wa-staff-a', email: 'staffa@test.local', role: 'gym_owner', passwordHash: 'x', isVerified: true, isActive: true },
    { id: 'wa-mem-b1', email: 'memb1@test.local', role: 'gym_member', passwordHash: 'x', isVerified: true, isActive: true },
    { id: 'wa-mem-b2', email: 'memb2@test.local', role: 'gym_member', passwordHash: 'x', isVerified: true, isActive: true }
  );
  data.userProfiles['wa-staff-a'] = { id: 'wa-staff-a', userId: 'wa-staff-a', email: 'staffa@test.local', fullName: 'Staff A', role: 'gym_owner', gymId: 'gym-a', tokenVersion: 1, publicProfileEnabled: false };
  data.userProfiles['wa-mem-b1'] = { id: 'wa-mem-b1', userId: 'wa-mem-b1', email: 'memb1@test.local', fullName: 'Mem B1', role: 'gym_member', gymId: 'gym-b', tokenVersion: 1, publicProfileEnabled: true, isSuspended: false };
  data.userProfiles['wa-mem-b2'] = { id: 'wa-mem-b2', userId: 'wa-mem-b2', email: 'memb2@test.local', fullName: 'Mem B2', role: 'gym_member', gymId: 'gym-b', tokenVersion: 1, publicProfileEnabled: true, isSuspended: true };
  data.gymMembers.push({ id: 'gm-b1', gymId: 'gym-b', userId: 'wa-mem-b1', userName: 'Mem B1', userEmail: 'memb1@test.local', status: 'active' });
  data.whatsappConsentRecords.push({ id: 'wc-1', gymId: 'gym-b', memberId: 'gm-b1', phone: '9999999999', whatsappConsent: true });
  data.achievements = [
    { id: 'a1', userId: 'wa-mem-b1', title: 'B1', isUnlocked: true },
    { id: 'a2', userId: 'someone-else', title: 'Other', isUnlocked: true }
  ];
  data.gymTrainers.push(
    { id: 'tr-susp', gymId: 'gym-b', userId: 'wa-mem-b2', name: 'Suspended Trainer', specialty: 'Yoga', isActive: true },
    { id: 'tr-inact', gymId: 'gym-b', name: 'Inactive Trainer', specialty: 'Yoga', isActive: false }
  );

  const staffAToken = signUserToken({ id: 'wa-staff-a', email: 'staffa@test.local', role: 'gym_owner', tokenVersion: 1 });
  const memB1Token = signUserToken({ id: 'wa-mem-b1', email: 'memb1@test.local', role: 'gym_member', tokenVersion: 1 });
  const memB2Token = signUserToken({ id: 'wa-mem-b2', email: 'memb2@test.local', role: 'gym_member', tokenVersion: 1 });

  try {
    await withServer('/api/whatsapp', whatsappRouter, async (baseUrl) => {
      // Cross-gym staff A -> Gym B member consent: 403
      const r1 = await fetch(`${baseUrl}/api/whatsapp/gym-b/consent/gm-b1`, {
        headers: { Authorization: `Bearer ${staffAToken}` }
      });
      assert.equal(r1.status, 403);

      // Same-gym unrelated member B2 -> B1 consent: 403
      const r2 = await fetch(`${baseUrl}/api/whatsapp/gym-b/consent/gm-b1`, {
        headers: { Authorization: `Bearer ${memB2Token}` }
      });
      assert.equal(r2.status, 403);

      // Member B1 -> own consent: 200
      const r3 = await fetch(`${baseUrl}/api/whatsapp/gym-b/consent/gm-b1`, {
        headers: { Authorization: `Bearer ${memB1Token}` }
      });
      assert.equal(r3.status, 200);
    });

    await withServer('/api/leaderboards', leaderboardsRouter, async (baseUrl) => {
      const mRes = await fetch(`${baseUrl}/api/leaderboards/members`);
      assert.equal(mRes.status, 200);
      const mBody = await mRes.json();
      assert.equal(mBody.rankings.some(r => r.userId === 'wa-mem-b2'), false);
      const b1Row = mBody.rankings.find(r => r.userId === 'wa-mem-b1');
      assert.equal(b1Row.verifiedAchievementsCount, 1);

      const tRes = await fetch(`${baseUrl}/api/leaderboards/trainers`);
      assert.equal(tRes.status, 200);
      const tBody = await tRes.json();
      assert.equal(tBody.rankings.some(r => r.trainerId === 'tr-susp' || r.trainerId === 'tr-inact'), false);
    });
  } finally {
    data.users = snapUsers;
    data.userProfiles = snapProfiles;
    data.gymMembers = snapMembers;
    data.gymTrainers = snapTrainers;
    data.whatsappConsentRecords = snapConsent;
    data.achievements = snapAch;
    dbStore.save = origSave;
    if (prevBackend !== undefined) process.env.DB_BACKEND = prevBackend;
  }
});

test('P1-B & P2-C/D (MOCKED PG): public gym/trainer/member queries sanitize data and handle malformed showContact safely', async () => {
  await closePgPool();
  const prevBackend = process.env.DB_BACKEND;
  const prevRuntimeUrl = process.env.RUNTIME_DATABASE_URL;
  process.env.DB_BACKEND = 'postgres';
  process.env.RUNTIME_DATABASE_URL = 'postgresql://shadow_app_runtime:test@localhost:5432/testdb';

  const mockPool = {
    on() {},
    async connect() {
      return {
        async query(sql, params) {
          if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK' || sql.includes('set_config')) {
            return { rows: [], rowCount: 0 };
          }
          if (sql.includes('FROM public.public_gym_directory')) {
            if (params[0] === 'gym-pg-ok') {
              return {
                rows: [{
                  id: 'gym-pg-ok',
                  name: 'PG Public Gym',
                  address: '123 Road',
                  city: 'Hyderabad',
                  capacity: 100,
                  member_count: 25,
                  facilities: ['Turf'],
                  status: 'approved',
                  claim_status: 'verified',
                  verification_status: 'verified'
                }],
                rowCount: 1
              };
            }
            return { rows: [], rowCount: 0 };
          }
          if (sql.includes('FROM public.trainer_public_profiles')) {
            return {
              rows: [{
                id: 'tr-malformed',
                name: 'Trainer Safe',
                specialty: 'Strength',
                experience_years: 5,
                bio: 'Coach',
                public_contact: { showContact: 'not-a-boolean', email: 'secret@tr.test', phone: '999' },
                qualifications: 'invalid-non-array',
                certifications: [],
                specializations: ['Strength'],
                associated_gyms: null,
                rating_breakdown: 'invalid',
                achievements: [],
                approved_reviews: [],
                gym_id: 'gym-pg-ok',
                gym_name: 'PG Public Gym'
              }],
              rowCount: 1
            };
          }
          if (sql.includes('app.get_public_member_profile')) {
            if (params[0] === 'mem-pg-priv') {
              return { rows: [{ result: { status: 'private' } }], rowCount: 1 };
            }
            if (params[0] === 'mem-pg-ok') {
              return {
                rows: [{
                  result: {
                    status: 'found',
                    member: { id: 'mem-pg-ok', displayName: 'PG Athlete', badges: [], privacy: { isPublic: true, hiddenFieldsConcealed: true } }
                  }
                }],
                rowCount: 1
              };
            }
            return { rows: [{ result: { status: 'not_found' } }], rowCount: 1 };
          }
          return { rows: [], rowCount: 0 };
        },
        release() {}
      };
    },
    async end() {}
  };

  initPgPool({ createPool: () => mockPool });

  try {
    const tr = await trainerRepository.getPublicTrainerById('tr-malformed');
    assert.equal(tr.publicContact, null);
    assert.deepEqual(tr.qualifications, []);
    assert.deepEqual(tr.ratingBreakdown, {});

    await withServer('/api/public', publicProfilesRouter, async (baseUrl) => {
      const gRes = await fetch(`${baseUrl}/api/public/gyms/gym-pg-ok`);
      assert.equal(gRes.status, 200);
      const gBody = await gRes.json();
      assert.equal(gBody.gym.owner_id, undefined);
      assert.equal(gBody.gym.join_code, undefined);

      const mPriv = await fetch(`${baseUrl}/api/public/members/mem-pg-priv`);
      assert.equal(mPriv.status, 403);

      const mOk = await fetch(`${baseUrl}/api/public/members/mem-pg-ok`);
      assert.equal(mOk.status, 200);
      const mBody = await mOk.json();
      assert.equal(mBody.member.email, undefined);
    });
  } finally {
    await closePgPool();
    if (prevBackend === undefined) delete process.env.DB_BACKEND;
    else process.env.DB_BACKEND = prevBackend;
    if (prevRuntimeUrl === undefined) delete process.env.RUNTIME_DATABASE_URL;
    else process.env.RUNTIME_DATABASE_URL = prevRuntimeUrl;
  }
});

test('P3-E & P4-G (JSON): cross-gym Gym A vs Gym B isolation across enrollment, members, and PT sessions', async () => {
  await closePgPool();
  const prevBackend = process.env.DB_BACKEND;
  delete process.env.DB_BACKEND;

  const origSave = dbStore.save.bind(dbStore);
  dbStore.save = () => {};
  const data = dbStore.getData();
  const snapUsers = [...data.users];
  const snapProfiles = { ...data.userProfiles };
  const snapClasses = [...(data.gymGroupClasses || [])];
  const snapMembers = [...(data.gymMembers || [])];

  data.users.push(
    { id: 'owner-a', email: 'ownera@test.local', role: 'gym_owner', passwordHash: 'x', isVerified: true, isActive: true },
    { id: 'member-a', email: 'mema@test.local', role: 'gym_member', passwordHash: 'x', isVerified: true, isActive: true }
  );
  data.userProfiles['owner-a'] = { id: 'owner-a', userId: 'owner-a', email: 'ownera@test.local', fullName: 'Owner A', role: 'gym_owner', gymId: 'gym-a', tokenVersion: 1 };
  data.userProfiles['member-a'] = { id: 'member-a', userId: 'member-a', email: 'mema@test.local', fullName: 'Member A', role: 'gym_member', gymId: 'gym-a', tokenVersion: 1 };
  data.gymMembers.push({ id: 'gm-a1', gymId: 'gym-a', userId: 'member-a', userName: 'Member A', userEmail: 'mema@test.local', status: 'active' });
  data.gymGroupClasses.push(
    { id: 'cls-a', gymId: 'gym-a', name: 'Gym A HIIT', dayOfWeek: 'Mon', startTime: '07:00', capacity: 10, bookedCount: 0, enrolledMemberIds: [], isActive: true },
    { id: 'cls-b', gymId: 'gym-b', name: 'Gym B HIIT', dayOfWeek: 'Mon', startTime: '07:00', capacity: 10, bookedCount: 0, enrolledMemberIds: [], isActive: true }
  );

  const ownerAToken = signUserToken({ id: 'owner-a', email: 'ownera@test.local', role: 'gym_owner', tokenVersion: 1 });
  const memberAToken = signUserToken({ id: 'member-a', email: 'mema@test.local', role: 'gym_member', tokenVersion: 1 });

  try {
    await withServer('/api/gyms', gymsRouter, async (baseUrl) => {
      // Member A cannot enroll in Gym B class -> 403
      const crossEnroll = await fetch(`${baseUrl}/api/gyms/gym-b/classes/cls-b/enroll`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${memberAToken}` }
      });
      assert.equal(crossEnroll.status, 403);

      // Member A can enroll in Gym A class -> 200
      const okEnroll = await fetch(`${baseUrl}/api/gyms/gym-a/classes/cls-a/enroll`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${memberAToken}` }
      });
      assert.equal(okEnroll.status, 200);

      // Owner A cannot read Gym B members or PT sessions -> 403
      const crossMembers = await fetch(`${baseUrl}/api/gyms/gym-b/members`, {
        headers: { Authorization: `Bearer ${ownerAToken}` }
      });
      assert.equal(crossMembers.status, 403);

      const crossPt = await fetch(`${baseUrl}/api/gyms/gym-b/pt/sessions`, {
        headers: { Authorization: `Bearer ${ownerAToken}` }
      });
      assert.equal(crossPt.status, 403);
    });
  } finally {
    data.users = snapUsers;
    data.userProfiles = snapProfiles;
    data.gymGroupClasses = snapClasses;
    data.gymMembers = snapMembers;
    dbStore.save = origSave;
    if (prevBackend !== undefined) process.env.DB_BACKEND = prevBackend;
  }
});

test('P6B-NEW (JSON & MOCKED PG): WhatsApp consent IDOR rejected and leaderboards exclude suspended/inactive users & cross-user achievements', async () => {
  await closePgPool();
  const prevBackend = process.env.DB_BACKEND;
  delete process.env.DB_BACKEND;

  const origSave = dbStore.save.bind(dbStore);
  dbStore.save = () => {};
  const data = dbStore.getData();
  const snapUsers = [...data.users];
  const snapProfiles = { ...data.userProfiles };
  const snapMembers = [...(data.gymMembers || [])];
  const snapTrainers = [...(data.gymTrainers || [])];
  const snapConsent = [...(data.whatsappConsentRecords || [])];
  const snapAch = [...(data.achievements || [])];

  data.users.push(
    { id: 'wa-staff-a', email: 'staffa@test.local', role: 'gym_owner', passwordHash: 'x', isVerified: true, isActive: true },
    { id: 'wa-mem-b1', email: 'memb1@test.local', role: 'gym_member', passwordHash: 'x', isVerified: true, isActive: true },
    { id: 'wa-mem-b2', email: 'memb2@test.local', role: 'gym_member', passwordHash: 'x', isVerified: true, isActive: true }
  );
  data.userProfiles['wa-staff-a'] = { id: 'wa-staff-a', userId: 'wa-staff-a', email: 'staffa@test.local', fullName: 'Staff A', role: 'gym_owner', gymId: 'gym-a', tokenVersion: 1, publicProfileEnabled: false };
  data.userProfiles['wa-mem-b1'] = { id: 'wa-mem-b1', userId: 'wa-mem-b1', email: 'memb1@test.local', fullName: 'Mem B1', role: 'gym_member', gymId: 'gym-b', tokenVersion: 1, publicProfileEnabled: true, isSuspended: false };
  data.userProfiles['wa-mem-b2'] = { id: 'wa-mem-b2', userId: 'wa-mem-b2', email: 'memb2@test.local', fullName: 'Mem B2', role: 'gym_member', gymId: 'gym-b', tokenVersion: 1, publicProfileEnabled: true, isSuspended: true };
  data.gymMembers.push({ id: 'gm-b1', gymId: 'gym-b', userId: 'wa-mem-b1', userName: 'Mem B1', userEmail: 'memb1@test.local', status: 'active' });
  data.whatsappConsentRecords.push({ id: 'wc-1', gymId: 'gym-b', memberId: 'gm-b1', phone: '9999999999', whatsappConsent: true });
  data.achievements = [
    { id: 'a1', userId: 'wa-mem-b1', title: 'B1', isUnlocked: true },
    { id: 'a2', userId: 'someone-else', title: 'Other', isUnlocked: true }
  ];
  data.gymTrainers.push(
    { id: 'tr-susp', gymId: 'gym-b', userId: 'wa-mem-b2', name: 'Suspended Trainer', specialty: 'Yoga', isActive: true },
    { id: 'tr-inact', gymId: 'gym-b', name: 'Inactive Trainer', specialty: 'Yoga', isActive: false }
  );

  const staffAToken = signUserToken({ id: 'wa-staff-a', email: 'staffa@test.local', role: 'gym_owner', tokenVersion: 1 });
  const memB1Token = signUserToken({ id: 'wa-mem-b1', email: 'memb1@test.local', role: 'gym_member', tokenVersion: 1 });
  const memB2Token = signUserToken({ id: 'wa-mem-b2', email: 'memb2@test.local', role: 'gym_member', tokenVersion: 1 });

  try {
    await withServer('/api/whatsapp', whatsappRouter, async (baseUrl) => {
      // Cross-gym staff A -> Gym B member consent: 403
      const r1 = await fetch(`${baseUrl}/api/whatsapp/gym-b/consent/gm-b1`, {
        headers: { Authorization: `Bearer ${staffAToken}` }
      });
      assert.equal(r1.status, 403);

      // Same-gym unrelated member B2 -> B1 consent: 403
      const r2 = await fetch(`${baseUrl}/api/whatsapp/gym-b/consent/gm-b1`, {
        headers: { Authorization: `Bearer ${memB2Token}` }
      });
      assert.equal(r2.status, 403);

      // Member B1 -> own consent: 200
      const r3 = await fetch(`${baseUrl}/api/whatsapp/gym-b/consent/gm-b1`, {
        headers: { Authorization: `Bearer ${memB1Token}` }
      });
      assert.equal(r3.status, 200);
    });

    await withServer('/api/leaderboards', leaderboardsRouter, async (baseUrl) => {
      const mRes = await fetch(`${baseUrl}/api/leaderboards/members`);
      assert.equal(mRes.status, 200);
      const mBody = await mRes.json();
      assert.equal(mBody.rankings.some(r => r.userId === 'wa-mem-b2'), false);
      const b1Row = mBody.rankings.find(r => r.userId === 'wa-mem-b1');
      assert.equal(b1Row.verifiedAchievementsCount, 1);

      const tRes = await fetch(`${baseUrl}/api/leaderboards/trainers`);
      assert.equal(tRes.status, 200);
      const tBody = await tRes.json();
      assert.equal(tBody.rankings.some(r => r.trainerId === 'tr-susp' || r.trainerId === 'tr-inact'), false);
    });
  } finally {
    data.users = snapUsers;
    data.userProfiles = snapProfiles;
    data.gymMembers = snapMembers;
    data.gymTrainers = snapTrainers;
    data.whatsappConsentRecords = snapConsent;
    data.achievements = snapAch;
    dbStore.save = origSave;
    if (prevBackend !== undefined) process.env.DB_BACKEND = prevBackend;
  }
});
