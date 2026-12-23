// server/test/whatsapp_webhook_isolation.test.mjs
// Phase 6A Task 1: JSON Backend WhatsApp Webhook Tenant Isolation Tests
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import express from 'express';
import { whatsappRouter } from '../dist/routes/whatsapp.js';
import { dbStore } from '../dist/db/store.js';

function createSignedWebhookApp() {
  const app = express();
  app.use(
    express.json({
      verify: (req, _res, buf) => {
        req.rawBody = buf;
      }
    })
  );
  app.use('/api/whatsapp', whatsappRouter);
  return app;
}

async function sendSignedWebhook(port, secret, payload) {
  const raw = JSON.stringify(payload);
  const sig = 'sha256=' + crypto.createHmac('sha256', secret).update(raw).digest('hex');
  return fetch(`http://127.0.0.1:${port}/api/whatsapp/webhook`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-hub-signature-256': sig
    },
    body: raw
  });
}

function setupIsolatedStoreFixture() {
  const origSave = dbStore.save.bind(dbStore);
  const data = dbStore.getData();
  const snapshot = {
    whatsappIntegrations: data.whatsappIntegrations,
    whatsappMessageLogs: data.whatsappMessageLogs,
    gymMembers: data.gymMembers,
    whatsappConsentRecords: data.whatsappConsentRecords,
    auditLogs: data.auditLogs
  };

  dbStore.save = () => {};
  data.whatsappIntegrations = {
    'gym-a': {
      gymId: 'gym-a',
      status: 'connected',
      phoneNumberId: 'pnid-gym-a',
      wabaId: 'waba-a',
      monthlyMessageAllowance: 5000,
      monthlyMessagesSent: 0,
      providerChargesInr: 0,
      webhookVerified: true
    },
    'gym-b': {
      gymId: 'gym-b',
      status: 'connected',
      phoneNumberId: 'pnid-gym-b',
      wabaId: 'waba-b',
      monthlyMessageAllowance: 5000,
      monthlyMessagesSent: 0,
      providerChargesInr: 0,
      webhookVerified: true
    }
  };
  data.whatsappMessageLogs = [
    {
      id: 'log-a',
      gymId: 'gym-a',
      memberId: 'mem-a',
      providerMessageId: 'wamid.shared-123',
      status: 'sent'
    },
    {
      id: 'log-b',
      gymId: 'gym-b',
      memberId: 'mem-b',
      providerMessageId: 'wamid.shared-123',
      status: 'sent'
    }
  ];
  data.gymMembers = [
    {
      id: 'mem-a',
      gymId: 'gym-a',
      userId: 'u-a',
      userName: 'Alice A',
      userEmail: 'a@test.com',
      phone: '9876543210',
      whatsappNumber: '919876543210',
      whatsappConsent: true,
      whatsappOptOut: false,
      status: 'active',
      memberCategory: 'general',
      activeServices: ['general_membership'],
      monthlyFee: 1000,
      appliedAt: new Date().toISOString()
    },
    {
      id: 'mem-b',
      gymId: 'gym-b',
      userId: 'u-b',
      userName: 'Alice B',
      userEmail: 'b@test.com',
      phone: '9876543210',
      whatsappNumber: '919876543210',
      whatsappConsent: true,
      whatsappOptOut: false,
      status: 'active',
      memberCategory: 'general',
      activeServices: ['general_membership'],
      monthlyFee: 1000,
      appliedAt: new Date().toISOString()
    }
  ];
  data.whatsappConsentRecords = [
    {
      id: 'c-a',
      gymId: 'gym-a',
      memberId: 'mem-a',
      hasConsent: true,
      optedOut: false,
      updatedAt: new Date().toISOString()
    },
    {
      id: 'c-b',
      gymId: 'gym-b',
      memberId: 'mem-b',
      hasConsent: true,
      optedOut: false,
      updatedAt: new Date().toISOString()
    }
  ];
  data.auditLogs = [];

  return () => {
    data.whatsappIntegrations = snapshot.whatsappIntegrations;
    data.whatsappMessageLogs = snapshot.whatsappMessageLogs;
    data.gymMembers = snapshot.gymMembers;
    data.whatsappConsentRecords = snapshot.whatsappConsentRecords;
    data.auditLogs = snapshot.auditLogs;
    dbStore.save = origSave;
  };
}

test('WA-JSON-ISO-1. Status update scopes strictly by resolved gymId + providerMessageId and skips unregistered phone_number_id', async () => {
  const prevBackend = process.env.DB_BACKEND;
  const prevSecret = process.env.META_WA_APP_SECRET;
  delete process.env.DB_BACKEND;
  process.env.META_WA_APP_SECRET = 'test_meta_secret_123';
  const restore = setupIsolatedStoreFixture();
  const app = createSignedWebhookApp();
  const server = app.listen(0);
  const port = server.address().port;

  try {
    // 1. Unregistered phone_number_id must not mutate any log
    const resUnreg = await sendSignedWebhook(port, 'test_meta_secret_123', {
      object: 'whatsapp_business_account',
      entry: [{ changes: [{ value: { metadata: { phone_number_id: 'pnid-unknown' }, statuses: [{ id: 'wamid.shared-123', status: 'delivered' }] } }] }]
    });
    assert.equal(resUnreg.status, 200);
    assert.equal(dbStore.getData().whatsappMessageLogs.find(l => l.id === 'log-a').status, 'sent');
    assert.equal(dbStore.getData().whatsappMessageLogs.find(l => l.id === 'log-b').status, 'sent');

    // 2. Gym A phone_number_id updates ONLY Gym A's log even when Gym B has same wamid
    const resGymA = await sendSignedWebhook(port, 'test_meta_secret_123', {
      object: 'whatsapp_business_account',
      entry: [{ changes: [{ value: { metadata: { phone_number_id: 'pnid-gym-a' }, statuses: [{ id: 'wamid.shared-123', status: 'delivered' }] } }] }]
    });
    assert.equal(resGymA.status, 200);
    assert.equal(dbStore.getData().whatsappMessageLogs.find(l => l.id === 'log-a').status, 'delivered');
    assert.equal(dbStore.getData().whatsappMessageLogs.find(l => l.id === 'log-b').status, 'sent');
  } finally {
    server.close();
    restore();
    if (prevBackend === undefined) delete process.env.DB_BACKEND; else process.env.DB_BACKEND = prevBackend;
    if (prevSecret === undefined) delete process.env.META_WA_APP_SECRET; else process.env.META_WA_APP_SECRET = prevSecret;
  }
});

test('WA-JSON-ISO-2. STOP opt-out scopes strictly to resolved gymId and START/YES never auto re-consents', async () => {
  const prevBackend = process.env.DB_BACKEND;
  const prevSecret = process.env.META_WA_APP_SECRET;
  delete process.env.DB_BACKEND;
  process.env.META_WA_APP_SECRET = 'test_meta_secret_123';
  const restore = setupIsolatedStoreFixture();
  const app = createSignedWebhookApp();
  const server = app.listen(0);
  const port = server.address().port;

  try {
    // 1. STOP sent to Gym A's phone_number_id opts out ONLY Gym A member + consent record
    const resStop = await sendSignedWebhook(port, 'test_meta_secret_123', {
      object: 'whatsapp_business_account',
      entry: [{ changes: [{ value: { metadata: { phone_number_id: 'pnid-gym-a' }, messages: [{ from: '919876543210', text: { body: 'STOP' } }] } }] }]
    });
    assert.equal(resStop.status, 200);

    const data = dbStore.getData();
    assert.equal(data.gymMembers.find(m => m.id === 'mem-a').whatsappOptOut, true);
    assert.equal(data.gymMembers.find(m => m.id === 'mem-b').whatsappOptOut, false);
    assert.equal(data.whatsappConsentRecords.find(c => c.id === 'c-a').optedOut, true);
    assert.equal(data.whatsappConsentRecords.find(c => c.id === 'c-b').optedOut, false);
    assert.match(data.auditLogs[0].details, /gymId=gym-a/);

    // 2. START / YES sent via webhook MUST NOT re-enable consent
    const resStart = await sendSignedWebhook(port, 'test_meta_secret_123', {
      object: 'whatsapp_business_account',
      entry: [{ changes: [{ value: { metadata: { phone_number_id: 'pnid-gym-a' }, messages: [{ from: '919876543210', text: { body: 'START' } }] } }] }]
    });
    assert.equal(resStart.status, 200);
    assert.equal(data.gymMembers.find(m => m.id === 'mem-a').whatsappOptOut, true);
    assert.equal(data.whatsappConsentRecords.find(c => c.id === 'c-a').optedOut, true);
  } finally {
    server.close();
    restore();
    if (prevBackend === undefined) delete process.env.DB_BACKEND; else process.env.DB_BACKEND = prevBackend;
    if (prevSecret === undefined) delete process.env.META_WA_APP_SECRET; else process.env.META_WA_APP_SECRET = prevSecret;
  }
});

test('WA-JSON-ISO-3. Ambiguous connected phoneNumberId skips without cross-gym mutation', async () => {
  const prevBackend = process.env.DB_BACKEND;
  const prevSecret = process.env.META_WA_APP_SECRET;
  delete process.env.DB_BACKEND;
  process.env.META_WA_APP_SECRET = 'test_meta_secret_123';
  const restore = setupIsolatedStoreFixture();
  const data = dbStore.getData();
  data.whatsappIntegrations['gym-b'].phoneNumberId = 'pnid-gym-a';

  const app = createSignedWebhookApp();
  const server = app.listen(0);
  const port = server.address().port;

  try {
    const res = await sendSignedWebhook(port, 'test_meta_secret_123', {
      object: 'whatsapp_business_account',
      entry: [{ changes: [{ value: { metadata: { phone_number_id: 'pnid-gym-a' }, statuses: [{ id: 'wamid.shared-123', status: 'delivered' }] } }] }]
    });
    assert.equal(res.status, 200);
    assert.equal(data.whatsappMessageLogs.find(l => l.id === 'log-a').status, 'sent');
    assert.equal(data.whatsappMessageLogs.find(l => l.id === 'log-b').status, 'sent');
  } finally {
    server.close();
    restore();
    if (prevBackend === undefined) delete process.env.DB_BACKEND; else process.env.DB_BACKEND = prevBackend;
    if (prevSecret === undefined) delete process.env.META_WA_APP_SECRET; else process.env.META_WA_APP_SECRET = prevSecret;
  }
});
