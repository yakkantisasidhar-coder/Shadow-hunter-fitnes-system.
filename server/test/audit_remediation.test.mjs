import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import http from 'node:http';

const { leaderboardsRouter } = await import('../dist/routes/leaderboards.js');
const { dbStore } = await import('../dist/db/store.js');
const { buildOtpEmailTemplate, isEmailProviderConfigured, sendMail } = await import('../dist/utils/email.js');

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

test('AUDIT-LB-1: Leaderboards return honest stored metrics with no fabricated offsets or gym-apex-1 fallback', async () => {
  const data = dbStore.getData();
  const ts = Date.now();
  const testUserId = `lb-audit-user-${ts}`;
  const testGymId = `lb-audit-gym-${ts}`;

  data.gyms.push({
    id: testGymId,
    name: `Honest Gym ${ts}`,
    ownerId: 'owner-x',
    joinCode: `HG${ts % 999}`,
    status: 'approved',
    city: 'TestCity',
    state: 'TestState',
    capacity: 50,
    memberCount: 0,
    facilities: [],
    createdAt: new Date().toISOString()
  });
  dbStore.setUserProfile(testUserId, {
    id: testUserId,
    email: `${testUserId}@t.local`,
    fullName: `Honest Athlete ${ts}`,
    role: 'individual',
    subscriptionTier: 'free',
    publicProfileEnabled: true,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString()
  });

  const app = express();
  app.use('/api/leaderboards', leaderboardsRouter);

  try {
    await withServer(app, async (base) => {
      const mRes = await (await fetch(`${base}/api/leaderboards/members`)).json();
      const me = mRes.rankings.find((r) => r.userId === testUserId);
      assert.ok(me, 'Test user should appear in member leaderboard');
      assert.equal(me.workoutsCount, 0);
      assert.equal(me.volumeKg, 0);
      assert.equal(me.trainingMinutes, 0);
      assert.equal(me.verifiedAchievementsCount, 0);
      assert.equal(me.gymId, '');
      assert.equal(me.gymRank, 0);

      const gRes = await (await fetch(`${base}/api/leaderboards/gyms`)).json();
      const gym = gRes.rankings.find((r) => r.gymId === testGymId);
      assert.ok(gym, 'Test gym should appear in gym leaderboard');
      assert.equal(gym.activeAthletes, 0);
      assert.equal(gym.totalVolumeKg, 0);
      assert.equal(gym.avgWorkoutMinutes, 0);
      assert.equal(gym.complianceRate, '0%');
      assert.equal(gym.verifiedAchievements, 0);
    });
  } finally {
    data.gyms = data.gyms.filter((g) => g.id !== testGymId);
    delete data.userProfiles[testUserId];
  }
});

test('AUDIT-EMAIL-1: OTP template, Resend primary path, and fail-closed production check', async () => {
  const prevNodeEnv = process.env.NODE_ENV;
  const prevResend = process.env.RESEND_API_KEY;
  const prevSmtpHost = process.env.SMTP_HOST;
  const prevSmtpUser = process.env.SMTP_USER;
  const prevSmtpPass = process.env.SMTP_PASS;
  const prevFetch = globalThis.fetch;

  try {
    const tpl = buildOtpEmailTemplate('482913', false);
    assert.match(tpl.subject, /6-Digit Verification Code/);
    assert.match(tpl.text, /482913/);
    assert.match(tpl.text, /10 minutes/i);

    delete process.env.RESEND_API_KEY;
    delete process.env.SMTP_HOST;
    delete process.env.SMTP_USER;
    delete process.env.SMTP_PASS;
    assert.equal(isEmailProviderConfigured(), false);

    // Production without email provider must fail closed (return false)
    process.env.NODE_ENV = 'production';
    assert.equal(await sendMail('u@example.com', tpl.subject, tpl.text, tpl.html), false);

    // Resend HTTPS API takes priority when configured
    process.env.RESEND_API_KEY = 're_test_mock_key';
    let calledUrl = '';
    globalThis.fetch = async (url) => {
      calledUrl = String(url);
      return { ok: true, status: 200, text: async () => '{}' };
    };
    assert.equal(isEmailProviderConfigured(), true);
    assert.equal(await sendMail('u@example.com', tpl.subject, tpl.text, tpl.html), true);
    assert.equal(calledUrl, 'https://api.resend.com/emails');
  } finally {
    globalThis.fetch = prevFetch;
    if (prevNodeEnv === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = prevNodeEnv;
    if (prevResend === undefined) delete process.env.RESEND_API_KEY; else process.env.RESEND_API_KEY = prevResend;
    if (prevSmtpHost === undefined) delete process.env.SMTP_HOST; else process.env.SMTP_HOST = prevSmtpHost;
    if (prevSmtpUser === undefined) delete process.env.SMTP_USER; else process.env.SMTP_USER = prevSmtpUser;
    if (prevSmtpPass === undefined) delete process.env.SMTP_PASS; else process.env.SMTP_PASS = prevSmtpPass;
  }
});

test('AUDIT-HARDENING-1 (STATIC): x-user-id removed, CORS fails closed in prod, trust proxy & error sanitization enabled', () => {
  const indexSrc = fs.readFileSync(path.resolve('server/src/index.ts'), 'utf8');
  const apiSrc = fs.readFileSync(path.resolve('client/src/services/api.ts'), 'utf8');
  assert.equal(indexSrc.includes('x-user-id'), false);
  assert.equal(apiSrc.includes('x-user-id'), false);
  assert.match(indexSrc, /app\.set\('trust proxy', 1\)/);
  assert.match(indexSrc, /allowedOrigins\.length === 0 && process\.env\.NODE_ENV !== 'production'/);
  assert.match(indexSrc, /status >= 500 && process\.env\.NODE_ENV === 'production'/);
});

test('AUDIT-REG-1: /api/auth/register validates email, fails fast in prod without email provider, and distinguishes non-email conflicts', async () => {
  const { authRouter } = await import('../dist/routes/auth.js');
  const app = express();
  app.use(express.json());
  app.use('/api/auth', authRouter);

  const prevEnv = process.env.NODE_ENV;
  const prevResend = process.env.RESEND_API_KEY;
  const prevSmtpHost = process.env.SMTP_HOST;
  const prevSmtpUser = process.env.SMTP_USER;
  const prevSmtpPass = process.env.SMTP_PASS;

  try {
    await withServer(app, async (base) => {
      // Invalid email rejected with 400
      const badEmail = await fetch(`${base}/api/auth/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ fullName: 'Test User', email: 'not-an-email', password: 'StrongPassword123!' })
      });
      assert.equal(badEmail.status, 400);

      // In production without email provider, register fails fast with 503 BEFORE creating an orphaned user
      process.env.NODE_ENV = 'production';
      delete process.env.RESEND_API_KEY;
      delete process.env.SMTP_HOST;
      delete process.env.SMTP_USER;
      delete process.env.SMTP_PASS;

      const noProviderEmail = `noprovider-${Date.now()}@example.invalid`;
      const noProvRes = await fetch(`${base}/api/auth/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ fullName: 'No Provider', email: noProviderEmail, password: 'StrongPassword123!' })
      });
      assert.equal(noProvRes.status, 503);
      const noProvBody = await noProvRes.json();
      assert.equal(noProvBody.emailProviderUnavailable, true);
      assert.equal(dbStore.findUserByEmail(noProviderEmail), undefined);
    });

    // Static check: non-email RepositoryConflictError must not falsely blame email
    const authSrc = fs.readFileSync(path.resolve('server/src/routes/auth.ts'), 'utf8');
    assert.match(authSrc, /isEmailConflict = msg\.includes\('email'\) \|\| msg\.includes\('uq_users_email_lower'\)/);
    assert.match(authSrc, /code:\s*'REGISTRATION_CONFLICT'/);
  } finally {
    if (prevEnv === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = prevEnv;
    if (prevResend === undefined) delete process.env.RESEND_API_KEY; else process.env.RESEND_API_KEY = prevResend;
    if (prevSmtpHost === undefined) delete process.env.SMTP_HOST; else process.env.SMTP_HOST = prevSmtpHost;
    if (prevSmtpUser === undefined) delete process.env.SMTP_USER; else process.env.SMTP_USER = prevSmtpUser;
    if (prevSmtpPass === undefined) delete process.env.SMTP_PASS; else process.env.SMTP_PASS = prevSmtpPass;
  }
});
