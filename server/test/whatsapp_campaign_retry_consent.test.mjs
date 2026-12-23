// server/test/whatsapp_campaign_retry_consent.test.mjs
// Phase 6A Task 2: Campaign & Retry Consent Enforcement Tests (PG Mocked + JSON Route/Trigger)
import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { initPgPool, closePgPool } from '../dist/db/pg.js';
import { signUserToken } from '../dist/middleware/auth.js';
import { whatsappRepository } from '../dist/db/repositories/whatsappRepository.js';
import {
  whatsappRouter,
  triggerWhatsAppAttendanceNotification,
  triggerWhatsAppClassBookingNotification
} from '../dist/routes/whatsapp.js';
import { dbStore } from '../dist/db/store.js';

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
      return handler(sql, params);
    },
    async end() {},
    _queries: () => queries
  };
}

test('WA-CR-1 (PG MOCKED). retryMessageLogWithOutbox enforces current consent/opt-out and idempotency', async () => {
  await closePgPool();
  const prevBackend = process.env.DB_BACKEND;
  const prevUrl = process.env.RUNTIME_DATABASE_URL;
  process.env.DB_BACKEND = 'postgres';
  process.env.RUNTIME_DATABASE_URL = 'postgresql://shadow_app_runtime:pass@localhost:5432/testdb';

  let consentState = { has_consent: true, opted_out: true, m_consent: true, m_opt_out: false };
  let logStatus = 'failed';
  let outboxPayloads = [];

  const pool = createMockPool((sql, params) => {
    if (sql.includes('SELECT id, gym_id, member_id, recipient_phone, template_name, status')) {
      return {
        rows: [{
          id: params[0],
          gym_id: params[1],
          member_id: 'mem-1',
          recipient_phone: '+919876543210',
          template_name: 'promo_v1',
          status: logStatus
        }],
        rowCount: 1
      };
    }
    if (sql.includes('FROM public.gym_members m') && sql.includes('LEFT JOIN public.whatsapp_consent_records c')) {
      return { rows: [consentState], rowCount: 1 };
    }
    if (sql.includes('UPDATE public.whatsapp_message_logs')) {
      return { rows: [{ id: params[0], status: 'queued', submitted_at: new Date('2026-12-16T06:00:00Z') }], rowCount: 1 };
    }
    if (sql.includes('INSERT INTO public.outbox_events')) {
      outboxPayloads.push(JSON.parse(params[5]));
      return { rows: [{ id: 'evt-1' }], rowCount: 1 };
    }
    return { rows: [], rowCount: 0 };
  });
  initPgPool({ createPool: () => pool });

  try {
    // 1. Opted out in whatsapp_consent_records -> rejected even if gym_members.whatsapp_opt_out is false
    await assert.rejects(
      () => whatsappRepository.retryMessageLogWithOutbox({ userId: 'u-owner' }, 'gym-1', 'log-1'),
      /opted out or lacks explicit WhatsApp consent/
    );
    assert.equal(outboxPayloads.length, 0);

    // 2. Missing consent (has_consent = false) -> rejected
    consentState = { has_consent: false, opted_out: false, m_consent: false, m_opt_out: false };
    await assert.rejects(
      () => whatsappRepository.retryMessageLogWithOutbox({ userId: 'u-owner' }, 'gym-1', 'log-1'),
      /opted out or lacks explicit WhatsApp consent/
    );

    // 3. Valid explicit consent -> queued with full payload
    consentState = { has_consent: true, opted_out: false, m_consent: true, m_opt_out: false };
    const retried = await whatsappRepository.retryMessageLogWithOutbox({ userId: 'u-owner' }, 'gym-1', 'log-1');
    assert.equal(retried.status, 'queued');
    assert.equal(outboxPayloads.length, 1);
    assert.equal(outboxPayloads[0].memberId, 'mem-1');
    assert.equal(outboxPayloads[0].recipientPhone, '+919876543210');
    assert.equal(outboxPayloads[0].templateName, 'promo_v1');

    // 4. Already queued -> idempotent return without duplicate outbox event
    logStatus = 'queued';
    await whatsappRepository.retryMessageLogWithOutbox({ userId: 'u-owner' }, 'gym-1', 'log-1');
    assert.equal(outboxPayloads.length, 1);
  } finally {
    await closePgPool();
    if (prevBackend === undefined) delete process.env.DB_BACKEND; else process.env.DB_BACKEND = prevBackend;
    if (prevUrl === undefined) delete process.env.RUNTIME_DATABASE_URL; else process.env.RUNTIME_DATABASE_URL = prevUrl;
  }
});

test('WA-CR-2 (PG MOCKED). dispatchCampaignWithOutbox re-verifies consent inside transaction and includes phone/text in outbox', async () => {
  await closePgPool();
  const prevBackend = process.env.DB_BACKEND;
  const prevUrl = process.env.RUNTIME_DATABASE_URL;
  process.env.DB_BACKEND = 'postgres';
  process.env.RUNTIME_DATABASE_URL = 'postgresql://shadow_app_runtime:pass@localhost:5432/testdb';

  const queuedMembers = [];
  const outboxPayloads = [];
  let campaignInserted = false;

  const pool = createMockPool((sql, params) => {
    if (sql.includes('FROM public.gym_members m') && sql.includes('LEFT JOIN public.whatsapp_consent_records c')) {
      return {
        rows: [
          {
            id: 'mem-ok',
            user_name: 'Consented',
            whatsapp_number: '+919876543210',
            phone: null,
            whatsapp_consent: true,
            whatsapp_opt_out: false,
            rec_has_consent: true,
            rec_opted_out: false
          },
          {
            id: 'mem-stopped',
            user_name: 'StoppedInRecords',
            whatsapp_number: '+919876543211',
            phone: null,
            whatsapp_consent: true,
            whatsapp_opt_out: false,
            rec_has_consent: true,
            rec_opted_out: true
          }
        ],
        rowCount: 2
      };
    }
    if (sql.includes('INSERT INTO public.whatsapp_campaigns')) {
      if (campaignInserted) return { rows: [], rowCount: 0 };
      campaignInserted = true;
      return { rows: [{ id: params[0], total_recipients: params[4], status: 'queued' }], rowCount: 1 };
    }
    if (sql.includes('SELECT * FROM public.whatsapp_campaigns WHERE id = $1')) {
      return { rows: [{ id: params[0], status: 'queued' }], rowCount: 1 };
    }
    if (sql.includes('INSERT INTO public.whatsapp_message_logs')) {
      queuedMembers.push(params[3]);
      return { rows: [{ id: params[0], member_id: params[3], status: 'queued' }], rowCount: 1 };
    }
    if (sql.includes('INSERT INTO public.outbox_events')) {
      outboxPayloads.push(JSON.parse(params[5]));
      return { rows: [{ id: 'evt-c1' }], rowCount: 1 };
    }
    return { rows: [], rowCount: 0 };
  });
  initPgPool({ createPool: () => pool });

  try {
    const res = await whatsappRepository.dispatchCampaignWithOutbox({ userId: 'u-owner' }, 'gym-1', {
      campaignId: 'camp-idem-1',
      name: 'Promo',
      messageText: 'Hello!',
      idempotencyKey: 'idem-1',
      recipients: [
        { memberId: 'mem-ok', memberName: 'Consented', phone: '+919876543210' },
        { memberId: 'mem-stopped', memberName: 'StoppedInRecords', phone: '+919876543211' }
      ]
    });

    assert.equal(res.queuedCount, 1);
    assert.deepEqual(queuedMembers, ['mem-ok']);
    assert.equal(outboxPayloads[0].recipientPhone, '+919876543210');
    assert.equal(outboxPayloads[0].messageText, 'Hello!');

    // Duplicate campaignId is idempotent
    const dup = await whatsappRepository.dispatchCampaignWithOutbox({ userId: 'u-owner' }, 'gym-1', {
      campaignId: 'camp-idem-1',
      name: 'Promo',
      messageText: 'Hello!',
      idempotencyKey: 'idem-1',
      recipients: [{ memberId: 'mem-ok', memberName: 'Consented', phone: '+919876543210' }]
    });
    assert.equal(dup.duplicate, true);
    assert.equal(dup.queuedCount, 0);
  } finally {
    await closePgPool();
    if (prevBackend === undefined) delete process.env.DB_BACKEND; else process.env.DB_BACKEND = prevBackend;
    if (prevUrl === undefined) delete process.env.RUNTIME_DATABASE_URL; else process.env.RUNTIME_DATABASE_URL = prevUrl;
  }
});

test('WA-CR-3 (JSON ROUTE). Rejects unsupported audience filter, empty customMemberIds, and unconsented retry', async () => {
  const prevBackend = process.env.DB_BACKEND;
  delete process.env.DB_BACKEND;

  const origSave = dbStore.save.bind(dbStore);
  dbStore.save = () => {};
  const data = dbStore.getData();
  const snap = {
    userProfiles: data.userProfiles,
    whatsappIntegrations: data.whatsappIntegrations,
    gymMembers: data.gymMembers,
    whatsappConsentRecords: data.whatsappConsentRecords,
    whatsappMessageLogs: data.whatsappMessageLogs
  };

  data.userProfiles['owner-wa-test'] = {
    id: 'owner-wa-test',
    email: 'owner-wa@test.com',
    fullName: 'Owner',
    role: 'gym_owner',
    gymId: 'gym-wa-json',
    gymStatus: 'approved',
    gymAccess: {
      'gym-wa-json': { status: 'active', permissions: ['manage_whatsapp'] }
    },
    subscriptionTier: 'pro',
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString()
  };
  data.whatsappIntegrations['gym-wa-json'] = {
    gymId: 'gym-wa-json',
    status: 'connected',
    phoneNumberId: 'pnid-json',
    wabaId: 'waba-json',
    monthlyMessageAllowance: 5000,
    monthlyMessagesSent: 0,
    providerChargesInr: 0,
    webhookVerified: true
  };
  data.gymMembers = [
    {
      id: 'mem-missing-consent',
      gymId: 'gym-wa-json',
      userId: 'u-mc',
      userName: 'No Consent',
      userEmail: 'nc@test.com',
      phone: '9876543210',
      whatsappOptOut: false,
      status: 'active',
      memberCategory: 'general',
      activeServices: ['general_membership'],
      monthlyFee: 1000,
      appliedAt: new Date().toISOString()
    }
  ];
  data.whatsappConsentRecords = [];
  data.whatsappMessageLogs = [
    {
      id: 'log-missing-consent',
      gymId: 'gym-wa-json',
      memberId: 'mem-missing-consent',
      status: 'failed',
      messageContentSnippet: 'Hi'
    }
  ];

  const app = express();
  app.use(express.json());
  app.use('/api/whatsapp', whatsappRouter);
  const server = app.listen(0);
  const port = server.address().port;
  const token = signUserToken({ id: 'owner-wa-test', email: 'owner-wa@test.com', role: 'gym_owner', tokenVersion: 1 });

  try {
    // 1. Unsupported targetAudience -> 400
    const badFilter = await fetch(`http://127.0.0.1:${port}/api/whatsapp/gym-wa-json/campaigns/preview`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ messageBody: 'Hi', targetAudience: 'unknown_segment' })
    });
    assert.equal(badFilter.status, 400);

    // 2. Empty customMemberIds -> 400
    const badCustom = await fetch(`http://127.0.0.1:${port}/api/whatsapp/gym-wa-json/campaigns/dispatch`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ name: 'Test', messageBody: 'Hi', targetAudience: 'custom', customMemberIds: [] })
    });
    assert.equal(badCustom.status, 400);

    // 3. Retry on member with missing whatsappConsent -> 400
    const badRetry = await fetch(`http://127.0.0.1:${port}/api/whatsapp/gym-wa-json/history/log-missing-consent/retry`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` }
    });
    assert.equal(badRetry.status, 400);
  } finally {
    server.close();
    data.userProfiles = snap.userProfiles;
    data.whatsappIntegrations = snap.whatsappIntegrations;
    data.gymMembers = snap.gymMembers;
    data.whatsappConsentRecords = snap.whatsappConsentRecords;
    data.whatsappMessageLogs = snap.whatsappMessageLogs;
    dbStore.save = origSave;
    if (prevBackend === undefined) delete process.env.DB_BACKEND; else process.env.DB_BACKEND = prevBackend;
  }
});

test('WA-CR-4 (JSON TRIGGERS). Missing whatsappConsent is treated as no consent in automated triggers', async () => {
  const origSave = dbStore.save.bind(dbStore);
  dbStore.save = () => {};
  const data = dbStore.getData();
  const prevMembers = data.gymMembers;
  data.gymMembers = [
    {
      id: 'mem-undef-consent',
      gymId: 'gym-trig',
      userId: 'u-trig',
      userName: 'Undef',
      userEmail: 'u@t.com',
      phone: '9876543210',
      whatsappOptOut: false,
      status: 'active',
      memberCategory: 'general',
      activeServices: ['general_membership'],
      monthlyFee: 1000,
      appliedAt: new Date().toISOString()
    }
  ];

  try {
    const attSent = await triggerWhatsAppAttendanceNotification('gym-trig', 'mem-undef-consent', {
      id: 'att-1',
      gymId: 'gym-trig',
      memberId: 'mem-undef-consent',
      memberName: 'Undef',
      date: '2026-12-16',
      checkInTime: new Date().toISOString()
    });
    assert.equal(attSent, false);

    const clsSent = await triggerWhatsAppClassBookingNotification('gym-trig', 'u-trig', {
      id: 'cls-1',
      name: 'HIIT',
      dayOfWeek: 'Monday',
      startTime: '07:00'
    });
    assert.equal(clsSent, false);
  } finally {
    data.gymMembers = prevMembers;
    dbStore.save = origSave;
  }
});
