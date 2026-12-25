import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import http from 'node:http';
import jwt from 'jsonwebtoken';

const TEST_JWT_SECRET = 'test_jwt_secret_for_workouts_branding_avatar_2026_key';
process.env.JWT_SECRET = TEST_JWT_SECRET;
process.env.NODE_ENV = 'test';

const { closePgPool } = await import('../dist/db/pg.js');
const { dbStore } = await import('../dist/db/store.js');
const { workoutsRouter } = await import('../dist/routes/workouts.js');
const { challengesRouter } = await import('../dist/routes/challenges.js');
const { gymsRouter } = await import('../dist/routes/gyms.js');
const { authRouter } = await import('../dist/routes/auth.js');

async function withServer(app, fn) {
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  try {
    return await fn(`http://127.0.0.1:${port}`);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

test('WAB-1 (JSON): Workouts, verified Achievements, Activities feed, Gym Branding upload/isolation, and Profile Avatar upload/removal', async () => {
  await closePgPool();
  process.env.DB_BACKEND = 'json';

  const data = dbStore.getData();
  const ts = Date.now();
  const athleteId = `ath-${ts}`;
  const ownerId = `own-${ts}`;

  data.users.push(
    { id: athleteId, shId: '7777000011', email: `${athleteId}@test.local`, passwordHash: 'x', role: 'individual', isVerified: true, createdAt: new Date().toISOString() },
    { id: ownerId, shId: '7777000022', email: `${ownerId}@test.local`, passwordHash: 'x', role: 'gym_owner', isVerified: true, createdAt: new Date().toISOString() }
  );
  dbStore.setUserProfile(athleteId, {
    id: athleteId,
    shId: '7777000011',
    email: `${athleteId}@test.local`,
    fullName: 'Athlete Test',
    role: 'individual',
    subscriptionTier: 'free',
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString()
  });
  dbStore.setUserProfile(ownerId, {
    id: ownerId,
    shId: '7777000022',
    email: `${ownerId}@test.local`,
    fullName: 'Gym Owner Test',
    role: 'gym_owner',
    gymId: 'gym-apex-1',
    gymStatus: 'approved',
    subscriptionTier: 'free',
    gymAccess: {
      'gym-apex-1': {
        gymId: 'gym-apex-1',
        role: 'gym_owner',
        status: 'active',
        permissions: ['manage_branding', 'manage_members', 'view_financial_reports'],
        grantedAt: new Date().toISOString()
      }
    },
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString()
  });

  const athleteToken = jwt.sign({ id: athleteId, email: `${athleteId}@test.local`, role: 'individual', tokenVersion: 1 }, TEST_JWT_SECRET);
  const ownerToken = jwt.sign({ id: ownerId, email: `${ownerId}@test.local`, role: 'gym_owner', tokenVersion: 1 }, TEST_JWT_SECRET);

  const app = express();
  app.use(express.json({ limit: '5mb' }));
  app.use('/api/workouts', workoutsRouter);
  app.use('/api/challenges', challengesRouter);
  app.use('/api/gyms', gymsRouter);
  app.use('/api/auth', authRouter);

  const samplePng = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';

  await withServer(app, async (baseUrl) => {
    // 1. Fresh athlete has 0 workouts, 0 unlocked achievements, 0 activities
    const achBefore = await (await fetch(`${baseUrl}/api/challenges/achievements`, {
      headers: { Authorization: `Bearer ${athleteToken}` }
    })).json();
    assert.equal(achBefore.achievements.filter((a) => a.isUnlocked).length, 0);

    // 2. Log a workout -> achievement unlocks & activity feed populates
    const logRes = await fetch(`${baseUrl}/api/workouts/history`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${athleteToken}` },
      body: JSON.stringify({ programTitle: 'Strength Test Session', durationMinutes: 45, caloriesBurned: 380, exercisesCount: 5, totalSets: 15, totalVolumeKg: 1200 })
    });
    assert.equal(logRes.status, 201);

    const achAfter = await (await fetch(`${baseUrl}/api/challenges/achievements`, {
      headers: { Authorization: `Bearer ${athleteToken}` }
    })).json();
    const unlockedIds = achAfter.achievements.filter((a) => a.isUnlocked).map((a) => a.id);
    assert.ok(unlockedIds.includes('ach-first-workout'));
    assert.ok(unlockedIds.includes('ach-1000-kg'));
    assert.ok(achAfter.xpSummary.totalXp >= 550);

    const actRes = await (await fetch(`${baseUrl}/api/workouts/activities`, {
      headers: { Authorization: `Bearer ${athleteToken}` }
    })).json();
    assert.ok(actRes.activities.length >= 3);

    // 3. Profile avatar upload, reject invalid MIME, and remove
    const badAvatar = await fetch(`${baseUrl}/api/auth/profile/avatar`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${athleteToken}` },
      body: JSON.stringify({ imageData: 'data:text/html;base64,PHNjcmlwdD4=' })
    });
    assert.equal(badAvatar.status, 400);

    const okAvatar = await fetch(`${baseUrl}/api/auth/profile/avatar`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${athleteToken}` },
      body: JSON.stringify({ imageData: samplePng })
    });
    assert.equal(okAvatar.status, 200);
    const avData = await okAvatar.json();
    assert.equal(avData.user.avatarUrl, samplePng);

    const delAvatar = await fetch(`${baseUrl}/api/auth/profile/avatar`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${athleteToken}` }
    });
    assert.equal(delAvatar.status, 200);
    assert.equal((await delAvatar.json()).avatarUrl, null);

    // 4. Gym Branding update (name + logo) & cross-gym isolation
    const badLogo = await fetch(`${baseUrl}/api/gyms/gym-apex-1/branding`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${ownerToken}` },
      body: JSON.stringify({ gymName: 'Apex Elite Club', logoUrl: 'data:application/javascript;base64,YWxlcnQoMSk=' })
    });
    assert.equal(badLogo.status, 400);

    const okBrand = await fetch(`${baseUrl}/api/gyms/gym-apex-1/branding`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${ownerToken}` },
      body: JSON.stringify({ gymName: 'Apex Elite Club', logoUrl: samplePng })
    });
    assert.equal(okBrand.status, 200);
    const brandData = await okBrand.json();
    assert.equal(brandData.branding.gymName, 'Apex Elite Club');
    assert.equal(brandData.branding.logoUrl, samplePng);

    // Unauthorized athlete cannot modify gym branding -> 403
    const unauthBrand = await fetch(`${baseUrl}/api/gyms/gym-apex-1/branding`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${athleteToken}` },
      body: JSON.stringify({ gymName: 'Hacked Gym' })
    });
    assert.equal(unauthBrand.status, 403);

    // Cross-gym owner cannot read another gym's private activities -> 403
    const crossAct = await fetch(`${baseUrl}/api/gyms/gym-other-999/activities`, {
      headers: { Authorization: `Bearer ${ownerToken}` }
    });
    assert.equal(crossAct.status, 403);

    // Own gym activities succeed -> 200
    const ownAct = await fetch(`${baseUrl}/api/gyms/gym-apex-1/activities`, {
      headers: { Authorization: `Bearer ${ownerToken}` }
    });
    assert.equal(ownAct.status, 200);
  });
});
