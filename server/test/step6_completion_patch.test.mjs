// server/test/step6_completion_patch.test.mjs
// Task 4 Step 6 Completion Patch Tests (ALL MOCKED â€” NOT LIVE POSTGRESQL)
import { signUserToken } from '../dist/middleware/auth.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import jwt from 'jsonwebtoken';
import { initPgPool, closePgPool } from '../dist/db/pg.js';
import { encryptToken, decryptToken, isEncryptedTokenEnvelope } from '../dist/utils/tokenCrypto.js';
import { adminRouter } from '../dist/routes/admin.js';
import { gymsRouter } from '../dist/routes/gyms.js';
import { publicProfilesRouter } from '../dist/routes/publicProfiles.js';
import { leaderboardsRouter } from '../dist/routes/leaderboards.js';
import { notificationsRouter } from '../dist/routes/notifications.js';
import { aiRouter } from '../dist/routes/ai.js';
import { whatsappRouter } from '../dist/routes/whatsapp.js';

const JWT_SECRET = process.env.JWT_SECRET || 'shadow_hunter_fitness_super_secure_jwt_secret_2025_prod_key';
const TEST_WA_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

function makeAuthToken(user) {
  return jwt.sign(
    { id: user.id, email: user.email, role: user.role, tokenVersion: 1 },
    JWT_SECRET,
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
  app.use('/api/admin', adminRouter);
  app.use('/api/gyms', gymsRouter);
  app.use('/api/public', publicProfilesRouter);
  app.use('/api/leaderboards', leaderboardsRouter);
  app.use('/api/notifications', notificationsRouter);
  app.use('/api/ai', aiRouter);
  app.use('/api/whatsapp', whatsappRouter);
  return app;
}

// 1. AES-256-GCM Token Encryption
test('PATCH-1. AES-256-GCM encryptToken/decryptToken roundtrip and rejects Base64 or tampered payloads', () => {
  const secret = 'EAAGm0PX4ZCpsBA_test_whatsapp_token_12345';
  const encrypted = encryptToken(secret, TEST_WA_KEY);
  assert.ok(isEncryptedTokenEnvelope(encrypted), 'Must produce v1 AES-256-GCM envelope');
  assert.ok(!encrypted.includes(secret), 'Must not expose plaintext');
  assert.strictEqual(decryptToken(encrypted, TEST_WA_KEY), secret);

  const base64Only = Buffer.from(secret).toString('base64');
  assert.strictEqual(isEncryptedTokenEnvelope(base64Only), false);
  assert.throws(() => decryptToken(base64Only, TEST_WA_KEY));

  // Tamper ciphertext
  const parts = encrypted.split(':');
  parts[3] = parts[3].slice(0, -2) + 'AA';
  assert.throws(() => decryptToken(parts.join(':'), TEST_WA_KEY));
});

// 2. Super Admin routes & RBAC
test('PATCH-2. Super Admin: GET /api/admin/metrics queries PostgreSQL and non-admin receives 403', async () => {
  await closePgPool();
  process.env.DB_BACKEND = 'postgres';
  process.env.RUNTIME_DATABASE_URL = 'postgresql://user:pass@localhost:5432/testdb';

  const mockPool = createMockPool((sql) => {
    if (sql.includes('app.resolve_auth_by_jwt_user')) {
      return { rows: [{ id: 'admin-1', email: 'admin@shadowhunter.com', db_role: 'super_admin', profile_role: 'super_admin', is_active: true }], rowCount: 1 };
    }
    if (sql.includes('FROM public.user_profiles')) return { rows: [{ count: '42' }], rowCount: 1 };
    if (sql.includes('FROM public.gyms')) return { rows: [{ total: '5', approved: '4', pending: '1' }], rowCount: 1 };
    if (sql.includes('FROM public.payments')) return { rows: [{ count: '10', revenue: '25000' }], rowCount: 1 };
    if (sql.includes('FROM public.workout_history')) return { rows: [{ count: '120' }], rowCount: 1 };
    return { rows: [], rowCount: 0 };
  });
  initPgPool({ createPool: () => mockPool });

  const app = createTestApp();
  const server = app.listen(0);
  const port = server.address().port;

  try {
    const adminToken = signUserToken({ id: 'admin-1', email: 'admin@shadowhunter.com', role: 'super_admin' });
    const res = await fetch(`http://127.0.0.1:${port}/api/admin/metrics`, {
      headers: { Authorization: `Bearer ${adminToken}` }
    });
    const data = await res.json();
    assert.strictEqual(res.status, 200);
    assert.strictEqual(data.totalUsers, 42);
    assert.strictEqual(data.activeGyms, 4);
    assert.strictEqual(data.totalRevenueInr, 25000);

    // Non-admin check
    const userMockPool = createMockPool((sql) => {
      if (sql.includes('app.resolve_auth_by_jwt_user')) {
        return { rows: [{ id: 'u-1', email: 'user@test.com', db_role: 'user', profile_role: 'individual', is_active: true }], rowCount: 1 };
      }
      return { rows: [], rowCount: 0 };
    });
    await closePgPool();
    initPgPool({ createPool: () => userMockPool });
    const userToken = signUserToken({ id: 'u-1', email: 'user@test.com', role: 'user' });
    const resDenied = await fetch(`http://127.0.0.1:${port}/api/admin/metrics`, {
      headers: { Authorization: `Bearer ${userToken}` }
    });
    assert.strictEqual(resDenied.status, 403);

    // JSON-only backup guard
    await closePgPool();
    initPgPool({ createPool: () => mockPool });
    const resBackup = await fetch(`http://127.0.0.1:${port}/api/admin/backups`, {
      headers: { Authorization: `Bearer ${adminToken}` }
    });
    assert.strictEqual(resBackup.status, 400);
  } finally {
    if (server.closeAllConnections) server.closeAllConnections();
    server.close();
    process.env.DB_BACKEND = 'json';
    await closePgPool();
  }
});

// 3. Trainer & PT routes
test('PATCH-3. Trainer & PT: GET /api/gyms/:id returns trainers, public trainer & leaderboard use PostgreSQL, PT session booking works', async () => {
  await closePgPool();
  process.env.DB_BACKEND = 'postgres';
  process.env.RUNTIME_DATABASE_URL = 'postgresql://user:pass@localhost:5432/testdb';

  let ptSessionBooked = false;
  const mockPool = createMockPool((sql, params) => {
    if (sql.includes('app.resolve_auth_by_jwt_user')) {
      return { rows: [{ id: 'owner-1', email: 'owner@apex.com', role: 'gym_owner', is_active: true }], rowCount: 1 };
    }
    if (sql.includes('FROM public.users WHERE id = $1')) {
      return { rows: [{ role: 'gym_owner', is_active: true }], rowCount: 1 };
    }
    if (sql.includes('FROM public.user_gym_access')) {
      return { rows: [{ role: 'gym_owner', status: 'active', permissions: ['manage_personal_training'] }], rowCount: 1 };
    }
    if ((sql.includes('FROM public.gyms') || sql.includes('FROM public.public_gym_directory')) && sql.includes('WHERE id = $1')) {
      return { rows: [{ id: 'gym-1', name: 'Apex Club', status: 'approved', address: '123', city: 'Hyd', capacity: 100, member_count: 10, facilities: [], claim_status: 'verified', verification_status: 'verified' }], rowCount: 1 };
    }
    if ((sql.includes('FROM public.gym_trainers') || sql.includes('FROM public.trainer_public_profiles')) && (sql.includes('WHERE gym_id = $1') || sql.includes('WHERE t.gym_id = $1'))) {
      return { rows: [{ id: 'tr-1', gym_id: 'gym-1', name: 'Coach Vikram', specialty: 'Strength' }], rowCount: 1 };
    }
    if (sql.includes('FROM public.gym_announcements')) {
      return { rows: [{ id: 'ann-1', gym_id: 'gym-1', title: 'New Rack' }], rowCount: 1 };
    }
    if ((sql.includes('FROM public.gym_trainers t') || sql.includes('FROM public.trainer_public_profiles t')) && sql.includes('WHERE t.id = $1')) {
      return { rows: [{ id: 'tr-1', name: 'Coach Vikram', gym_name: 'Apex Club' }], rowCount: 1 };
    }
    if ((sql.includes('FROM public.gym_trainers t') || sql.includes('FROM public.trainer_public_profiles t')) && sql.includes('ORDER BY')) {
      return { rows: [{ id: 'tr-1', gym_id: 'gym-1', name: 'Coach Vikram', specialty: 'Strength', average_rating: 4.9 }], rowCount: 1 };
    }
    if (sql.includes('INSERT INTO public.pt_sessions')) {
      ptSessionBooked = true;
      return { rows: [{ id: params[0], gym_id: params[1], trainer_id: params[2], status: 'scheduled' }], rowCount: 1 };
    }
    return { rows: [], rowCount: 0 };
  });
  initPgPool({ createPool: () => mockPool });

  const app = createTestApp();
  const server = app.listen(0);
  const port = server.address().port;
  const token = signUserToken({id: 'admin-1',email: 'admin@shadowhunter.com',role: 'super_admin'});

  try {
    const gymRes = await fetch(`http://127.0.0.1:${port}/api/gyms/gym-1`);
    const gymData = await gymRes.json();
    assert.strictEqual(gymRes.status, 200);
    assert.strictEqual(gymData.trainers.length, 1);
    assert.strictEqual(gymData.trainers[0].name, 'Coach Vikram');
    assert.strictEqual(gymData.announcements.length, 1);

    const pubTrRes = await fetch(`http://127.0.0.1:${port}/api/public/trainers/tr-1`);
    const pubTrData = await pubTrRes.json();
    assert.strictEqual(pubTrRes.status, 200);
    assert.strictEqual(pubTrData.trainer.name, 'Coach Vikram');

    const lbRes = await fetch(`http://127.0.0.1:${port}/api/leaderboards/trainers`);
    const lbData = await lbRes.json();
    assert.strictEqual(lbRes.status, 200);
    assert.strictEqual(lbData.rankings.length, 1);

    const ptRes = await fetch(`http://127.0.0.1:${port}/api/gyms/gym-1/pt/sessions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ trainerId: 'tr-1', memberId: 'mem-1', scheduledAt: new Date().toISOString() })
    });
    assert.strictEqual(ptRes.status, 201);
    assert.ok(ptSessionBooked);
  } finally {
    if (server.closeAllConnections) server.closeAllConnections();
    server.close();
    process.env.DB_BACKEND = 'json';
    await closePgPool();
  }
});

// 4. Communication routes (AI Chat, Gym Messages, Notifications mark-all-read)
test('PATCH-4. Communication: AI chat, gym messages, and notifications mark-all-read use PostgreSQL communicationRepository', async () => {
  await closePgPool();
  process.env.DB_BACKEND = 'postgres';
  process.env.RUNTIME_DATABASE_URL = 'postgresql://user:pass@localhost:5432/testdb';

  let chatInserted = 0;
  let allReadMarked = false;
  let gymMsgInserted = false;

  const mockPool = createMockPool((sql, params) => {
    if (sql.includes('app.resolve_auth_by_jwt_user')) {
      return { rows: [{ id: 'u-comm-1', email: 'athlete@apex.com', role: 'super_admin', is_active: true }], rowCount: 1 };
    }
    if (sql.includes('FROM public.users WHERE id = $1')) {
      return { rows: [{ role: 'super_admin', is_active: true }], rowCount: 1 };
    }
    if (sql.includes('FROM public.user_gym_access')) {
      return { rows: [{ role: 'gym_owner', status: 'active', permissions: ['manage_gym_members'] }], rowCount: 1 };
    }
    if (sql.includes('INSERT INTO public.chat_messages')) {
      chatInserted++;
      return { rows: [{ id: params[0], role: params[2], content: params[3] }], rowCount: 1 };
    }
    if (sql.includes('UPDATE public.notifications SET read = TRUE WHERE user_id = $1 AND read = FALSE')) {
      allReadMarked = true;
      return { rows: [], rowCount: 3 };
    }
    if (sql.includes('INSERT INTO public.gym_messages')) {
      gymMsgInserted = true;
      return { rows: [{ id: params[0], gym_id: params[1], content: params[8] }], rowCount: 1 };
    }
    return { rows: [], rowCount: 0 };
  });
  initPgPool({ createPool: () => mockPool });

  const app = createTestApp();
  const server = app.listen(0);
  const port = server.address().port;
  const token = signUserToken({id: 'admin-1',email: 'admin@shadowhunter.com',role: 'super_admin'});

  try {
    const chatRes = await fetch(`http://127.0.0.1:${port}/api/ai/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ message: 'How should I structure leg day?' })
    });
    assert.strictEqual(chatRes.status, 200);
    assert.strictEqual(chatInserted, 2);

    const notifRes = await fetch(`http://127.0.0.1:${port}/api/notifications/mark-all-read`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` }
    });
    const notifData = await notifRes.json();
    assert.strictEqual(notifRes.status, 200);
    assert.ok(allReadMarked);
    assert.strictEqual(notifData.updatedCount, 3);

    const msgRes = await fetch(`http://127.0.0.1:${port}/api/gyms/gym-1/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ content: 'Great morning session!', channel: 'community' })
    });
    assert.strictEqual(msgRes.status, 201);
    assert.ok(gymMsgInserted);
  } finally {
    if (server.closeAllConnections) server.closeAllConnections();
    server.close();
    process.env.DB_BACKEND = 'json';
    await closePgPool();
  }
});

// 5. WhatsApp routes (AES-256-GCM connect, Entitlement middleware, Outbox campaign dispatch, Consent, Cross-gym isolation)
test('PATCH-5. WhatsApp & Entitlement: connect encrypts with AES-256-GCM, dispatch enqueues outbox, entitlement enforces PostgreSQL, cross-gym denied', async () => {
  await closePgPool();
  process.env.DB_BACKEND = 'postgres';
  process.env.RUNTIME_DATABASE_URL = 'postgresql://user:pass@localhost:5432/testdb';
  process.env.WA_TOKEN_ENCRYPTION_KEY = TEST_WA_KEY;

  let storedCiphertext = '';
  let outboxQueued = 0;

  const mockPool = createMockPool((sql, params) => {
    if (sql.includes('app.resolve_auth_by_jwt_user')) {
      return { rows: [{ id: 'owner-wa-1', email: 'owner@apex.com', db_role: 'gym_owner', profile_role: 'gym_owner', is_active: true }], rowCount: 1 };
    }
    if (sql.includes('FROM public.users WHERE id = $1')) {
      return { rows: [{ role: 'gym_owner', is_active: true }], rowCount: 1 };
    }
    if (sql.includes('FROM public.user_gym_access')) {
      if (params[1] !== 'gym-wa-1') return { rows: [], rowCount: 0 };
      return { rows: [{ role: 'gym_owner', status: 'active', permissions: ['manage_whatsapp', 'manage_gym_members'] }], rowCount: 1 };
    }
    if (sql.includes('FROM public.gym_entitlements')) {
      return { rows: [{ gym_id: 'gym-wa-1', status: 'active', enabled_features: ['ai_whatsapp_suite'], expiry_date: new Date(Date.now() + 86400000).toISOString() }], rowCount: 1 };
    }
    if (sql.includes('INSERT INTO public.whatsapp_integrations')) {
      storedCiphertext = params[3];
      return { rows: [{ gym_id: 'gym-wa-1', status: 'connected', has_access_token: true }], rowCount: 1 };
    }
    if (sql.includes('FROM public.whatsapp_integrations')) {
      return { rows: [{ gym_id: 'gym-wa-1', status: 'connected', has_access_token: true }], rowCount: 1 };
    }
    if (sql.includes('FROM public.gym_members')) {
      return { rows: [{ id: 'm-1', user_name: 'Aarav', whatsapp_consent: true, whatsapp_opt_out: false, whatsapp_number: '+919999988888' }], rowCount: 1 };
    }
    if (sql.includes('INSERT INTO public.whatsapp_campaigns')) {
      return { rows: [{ id: params[0], status: 'queued' }], rowCount: 1 };
    }
    if (sql.includes('INSERT INTO public.whatsapp_message_logs')) {
      return { rows: [{ id: params[0], status: 'queued' }], rowCount: 1 };
    }
    if (sql.includes('INSERT INTO public.outbox_events')) {
      outboxQueued++;
      return { rows: [{ id: 'evt-wa-1', event_type: params[2], status: 'pending' }], rowCount: 1 };
    }
    return { rows: [], rowCount: 0 };
  });
  initPgPool({ createPool: () => mockPool });

  const app = createTestApp();
  const server = app.listen(0);
  const port = server.address().port;
  const token = signUserToken({ id: 'owner-wa-1', email: 'owner@apex.com', role: 'gym_owner' });

  try {
    const connRes = await fetch(`http://127.0.0.1:${port}/api/whatsapp/gym-wa-1/connect`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ phoneNumberId: '123456', wabaId: '654321', accessToken: 'EAAG_SECRET_TOKEN' })
    });
    const connData = await connRes.json();
    assert.strictEqual(connRes.status, 200);
    assert.ok(isEncryptedTokenEnvelope(storedCiphertext), 'Stored token must be AES-256-GCM encrypted');
    assert.strictEqual(decryptToken(storedCiphertext, TEST_WA_KEY), 'EAAG_SECRET_TOKEN');
    assert.strictEqual(connData.integration.access_token_encrypted, undefined, 'Never leak encrypted token in response');

    const dispRes = await fetch(`http://127.0.0.1:${port}/api/whatsapp/gym-wa-1/campaigns/dispatch`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ name: 'Summer Promo', messageBody: 'Join now!' })
    });
    assert.strictEqual(dispRes.status, 201);
    assert.strictEqual(outboxQueued, 1, 'Must enqueue to durable outbox without live Meta API dispatch');

    // Cross-gym isolation check
    const crossRes = await fetch(`http://127.0.0.1:${port}/api/whatsapp/gym-other/status`, {
      headers: { Authorization: `Bearer ${token}` }
    });
    assert.strictEqual(crossRes.status, 403);
  } finally {
    if (server.closeAllConnections) server.closeAllConnections();
    server.close();
    process.env.DB_BACKEND = 'json';
    delete process.env.WA_TOKEN_ENCRYPTION_KEY;
    await closePgPool();
  }
});

// 99. Gym status input validation regression test
test('PATCH-99. Admin gym status rejects invalid and missing status values', async () => {
  await closePgPool();
  process.env.DB_BACKEND = 'postgres';
  process.env.RUNTIME_DATABASE_URL = 'postgresql://user:pass@localhost:5432/testdb';

  const mockPool = createMockPool((sql) => {
    if (sql.includes('app.resolve_auth_by_jwt_user')) {
      return {
        rows: [{
          id: 'admin-1',
          email: 'admin@shadowhunter.com',
          db_role: 'super_admin',
          profile_role: 'super_admin',
          is_active: true
        }],
        rowCount: 1
      };
    }
    return { rows: [], rowCount: 0 };
  });

  initPgPool({ createPool: () => mockPool });

  const app = createTestApp();
  const server = app.listen(0);
  const port = server.address().port;

  try {
    const token = signUserToken({
      id: 'admin-1',
      email: 'admin@shadowhunter.com',
      role: 'super_admin'
    });

    const invalidPayloads = [
      { status: 'deleted' },
      { status: 123 },
      {}
    ];

    for (const payload of invalidPayloads) {
      const response = await fetch(
        `http://127.0.0.1:${port}/api/admin/gyms/gym-test/status`,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify(payload)
        }
      );

      const data = await response.json();

      assert.strictEqual(response.status, 400);
      assert.match(data.error, /Invalid gym status/);
    }
  } finally {
    if (server.closeAllConnections) server.closeAllConnections();
    server.close();
    process.env.DB_BACKEND = 'json';
    await closePgPool();
  }
});

// 100. Valid gym status regression test
test('PATCH-100. Admin gym status accepts all allowed statuses and writes audit log', async () => {
  await closePgPool();
  process.env.DB_BACKEND = 'postgres';
  process.env.RUNTIME_DATABASE_URL = 'postgresql://user:pass@localhost:5432/testdb';

  const mockPool = createMockPool((sql, params) => {
    if (sql.includes('app.resolve_auth_by_jwt_user')) {
      return {
        rows: [{
          id: 'admin-1',
          email: 'admin@shadowhunter.com',
          db_role: 'super_admin',
          profile_role: 'super_admin',
          is_active: true
        }],
        rowCount: 1
      };
    }

    if (sql.includes('UPDATE public.gyms SET status')) {
      return {
        rows: [{ id: 'gym-test', status: params[1] }],
        rowCount: 1
      };
    }

    return { rows: [], rowCount: 0 };
  });

  initPgPool({ createPool: () => mockPool });

  const app = createTestApp();
  const server = app.listen(0);
  const port = server.address().port;

  try {
    const token = signUserToken({
      id: 'admin-1',
      email: 'admin@shadowhunter.com',
      role: 'super_admin'
    });

    for (const status of ['pending', 'approved', 'suspended']) {
      const response = await fetch(
        `http://127.0.0.1:${port}/api/admin/gyms/gym-test/status`,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({ status })
        }
      );

      const data = await response.json();

      assert.strictEqual(response.status, 200, `Status ${status} should be accepted`);
      assert.strictEqual(data.gym.status, status);
    }

    const queries = mockPool._queries();

    assert.strictEqual(
      queries.filter(q => q.sql.includes('UPDATE public.gyms SET status')).length,
      3
    );

    assert.strictEqual(
      queries.filter(q => q.sql.includes('INSERT INTO public.audit_logs')).length,
      3
    );
  } finally {
    if (server.closeAllConnections) server.closeAllConnections();
    server.close();
    process.env.DB_BACKEND = 'json';
    await closePgPool();
  }
});
