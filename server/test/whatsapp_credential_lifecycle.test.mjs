// server/test/whatsapp_credential_lifecycle.test.mjs
// Phase 6A Task 5: WhatsApp Credential Lifecycle & Secret Sanitization Tests
import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { whatsappRouter } from '../dist/routes/whatsapp.js';
import { signUserToken } from '../dist/middleware/auth.js';
import { dbStore } from '../dist/db/store.js';
import { initPgPool, closePgPool } from '../dist/db/pg.js';
import { whatsappRepository } from '../dist/db/repositories/whatsappRepository.js';

const TEST_WA_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

test('WA-LIFE-1. JSON connect/status strip accessTokenEncrypted, verify Meta creds when live, and reset webhookVerified on disconnect', async () => {
  const prevBackend = process.env.DB_BACKEND;
  const prevKey = process.env.WA_TOKEN_ENCRYPTION_KEY;
  const prevLive = process.env.META_WA_LIVE_ENABLED;
  const origFetch = globalThis.fetch;

  delete process.env.DB_BACKEND;
  process.env.WA_TOKEN_ENCRYPTION_KEY = TEST_WA_KEY;
  process.env.META_WA_LIVE_ENABLED = 'true';

  const origSave = dbStore.save.bind(dbStore);
  dbStore.save = () => {};
  const data = dbStore.getData();
  const snap = {
    userProfiles: data.userProfiles,
    whatsappIntegrations: data.whatsappIntegrations
  };
  data.userProfiles['owner-life-1'] = {
    id: 'owner-life-1',
    email: 'owner-life@test.com',
    fullName: 'Owner',
    role: 'gym_owner',
    gymId: 'gym-life-1',
    gymStatus: 'approved',
    gymAccess: { 'gym-life-1': { status: 'active', permissions: ['manage_whatsapp'] } },
    subscriptionTier: 'pro',
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString()
  };
  data.whatsappIntegrations = {};

  let metaOk = false;
  globalThis.fetch = async (url, init) => {
    if (String(url).startsWith('https://graph.facebook.com/')) {
      if (!metaOk) {
        return { ok: false, status: 401, async json() { return { error: { message: 'Invalid Meta token' } }; } };
      }
      return {
        ok: true,
        status: 200,
        async json() {
          return { verified_name: 'Apex Fitness', display_phone_number: '+91 98765 00001', quality_rating: 'GREEN' };
        }
      };
    }
    return origFetch(url, init);
  };

  const app = express();
  app.use(express.json());
  app.use('/api/whatsapp', whatsappRouter);
  const server = app.listen(0);
  const port = server.address().port;
  const token = signUserToken({ id: 'owner-life-1', email: 'owner-life@test.com', role: 'gym_owner', tokenVersion: 1 });

  try {
    // 1. Invalid Meta token rejected with 401 and NOT persisted
    const badConn = await fetch(`http://127.0.0.1:${port}/api/whatsapp/gym-life-1/connect`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ phoneNumberId: 'pn-1', wabaId: 'waba-1', accessToken: 'BAD_TOKEN' })
    });
    assert.equal(badConn.status, 401);
    assert.equal(data.whatsappIntegrations['gym-life-1'], undefined);

    // 2. Valid Meta token connects and omits accessTokenEncrypted from response
    metaOk = true;
    const goodConn = await fetch(`http://127.0.0.1:${port}/api/whatsapp/gym-life-1/connect`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ phoneNumberId: 'pn-1', wabaId: 'waba-1', accessToken: 'GOOD_TOKEN' })
    });
    const connData = await goodConn.json();
    assert.equal(goodConn.status, 200);
    assert.equal(connData.integration.accessTokenEncrypted, undefined);
    assert.equal(connData.integration.hasAccessToken, true);
    assert.equal(connData.integration.webhookVerified, false);

    // 3. Status endpoint also omits accessTokenEncrypted
    data.whatsappIntegrations['gym-life-1'].webhookVerified = true;
    const statusRes = await fetch(`http://127.0.0.1:${port}/api/whatsapp/gym-life-1/status`, {
      headers: { Authorization: `Bearer ${token}` }
    });
    const statusData = await statusRes.json();
    assert.equal(statusRes.status, 200);
    assert.equal(statusData.integration.accessTokenEncrypted, undefined);
    assert.equal(statusData.integration.hasAccessToken, true);

    // 4. Disconnect clears accessTokenEncrypted and resets webhookVerified = false
    const discRes = await fetch(`http://127.0.0.1:${port}/api/whatsapp/gym-life-1/disconnect`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` }
    });
    assert.equal(discRes.status, 200);
    assert.equal(data.whatsappIntegrations['gym-life-1'].status, 'disconnected');
    assert.equal(data.whatsappIntegrations['gym-life-1'].accessTokenEncrypted, undefined);
    assert.equal(data.whatsappIntegrations['gym-life-1'].webhookVerified, false);
  } finally {
    globalThis.fetch = origFetch;
    server.close();
    data.userProfiles = snap.userProfiles;
    data.whatsappIntegrations = snap.whatsappIntegrations;
    dbStore.save = origSave;
    if (prevBackend === undefined) delete process.env.DB_BACKEND; else process.env.DB_BACKEND = prevBackend;
    if (prevKey === undefined) delete process.env.WA_TOKEN_ENCRYPTION_KEY; else process.env.WA_TOKEN_ENCRYPTION_KEY = prevKey;
    if (prevLive === undefined) delete process.env.META_WA_LIVE_ENABLED; else process.env.META_WA_LIVE_ENABLED = prevLive;
  }
});

test('WA-LIFE-2 (PG MOCKED). disconnectIntegration resets webhook_verified = FALSE and clears encrypted token', async () => {
  await closePgPool();
  const prevBackend = process.env.DB_BACKEND;
  const prevUrl = process.env.RUNTIME_DATABASE_URL;
  process.env.DB_BACKEND = 'postgres';
  process.env.RUNTIME_DATABASE_URL = 'postgresql://shadow_app_runtime:pass@localhost:5432/testdb';

  let executedSql = '';
  const mockClient = {
    async query(sql) {
      if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK' || sql.includes('set_config')) {
        return { rows: [], rowCount: 0 };
      }
      executedSql = sql;
      return { rows: [{ gym_id: 'gym-pg-1', status: 'disconnected', webhook_verified: false }], rowCount: 1 };
    },
    release() {}
  };
  initPgPool({
    createPool: () => ({
      on() {},
      async connect() { return mockClient; },
      async query() { return { rows: [], rowCount: 0 }; },
      async end() {}
    })
  });

  try {
    const res = await whatsappRepository.disconnectIntegration({ userId: 'u-1' }, 'gym-pg-1');
    assert.match(executedSql, /access_token_encrypted = NULL/);
    assert.match(executedSql, /webhook_verified = FALSE/);
    assert.equal(res.webhook_verified, false);
  } finally {
    await closePgPool();
    if (prevBackend === undefined) delete process.env.DB_BACKEND; else process.env.DB_BACKEND = prevBackend;
    if (prevUrl === undefined) delete process.env.RUNTIME_DATABASE_URL; else process.env.RUNTIME_DATABASE_URL = prevUrl;
  }
});
