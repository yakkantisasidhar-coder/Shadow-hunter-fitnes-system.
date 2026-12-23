// server/test/whatsapp_dispatcher_outbox.test.mjs
// Phase 6A Task 3: Per-Gym Encrypted Dispatcher, No Global Fallback, No Fake Delivery, Real Outbox Consumer Tests
import test from 'node:test';
import assert from 'node:assert/strict';
import { initPgPool, closePgPool } from '../dist/db/pg.js';
import { encryptToken } from '../dist/utils/tokenCrypto.js';
import { dispatchMetaWhatsAppMessage } from '../dist/routes/whatsapp.js';
import { dispatchEvent } from '../dist/outbox/outboxConsumers.js';

const TEST_WA_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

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

test('WA-DISP-1. Never falls back to global META_WA_* env vars and never fakes delivered when disabled', async () => {
  const prevBackend = process.env.DB_BACKEND;
  const prevLive = process.env.META_WA_LIVE_ENABLED;
  const prevGlobalPhone = process.env.META_WA_PHONE_NUMBER_ID;
  const prevGlobalToken = process.env.META_WA_ACCESS_TOKEN;

  delete process.env.DB_BACKEND;
  process.env.META_WA_PHONE_NUMBER_ID = 'global-pnid';
  process.env.META_WA_ACCESS_TOKEN = 'global-secret-token';

  try {
    // 1. Live disabled -> must fail closed (never fake 'delivered')
    process.env.META_WA_LIVE_ENABLED = 'false';
    const disabledRes = await dispatchMetaWhatsAppMessage('gym-unconfigured', '+919876543210', {
      type: 'text',
      text: 'Hello'
    });
    assert.equal(disabledRes.success, false);
    assert.equal(disabledRes.status, 'failed');
    assert.equal(disabledRes.isSimulation, false);
    assert.equal(disabledRes.permanent, true);

    // 2. Live enabled, gym not connected -> must NOT fall back to global META_WA_*
    process.env.META_WA_LIVE_ENABLED = 'true';
    const noFallbackRes = await dispatchMetaWhatsAppMessage('gym-unconfigured', '+919876543210', {
      type: 'text',
      text: 'Hello'
    });
    assert.equal(noFallbackRes.success, false);
    assert.equal(noFallbackRes.status, 'failed');
    assert.equal(noFallbackRes.permanent, true);
  } finally {
    if (prevBackend === undefined) delete process.env.DB_BACKEND; else process.env.DB_BACKEND = prevBackend;
    if (prevLive === undefined) delete process.env.META_WA_LIVE_ENABLED; else process.env.META_WA_LIVE_ENABLED = prevLive;
    if (prevGlobalPhone === undefined) delete process.env.META_WA_PHONE_NUMBER_ID; else process.env.META_WA_PHONE_NUMBER_ID = prevGlobalPhone;
    if (prevGlobalToken === undefined) delete process.env.META_WA_ACCESS_TOKEN; else process.env.META_WA_ACCESS_TOKEN = prevGlobalToken;
  }
});

test('WA-DISP-2 (PG MOCKED). Uses each gym own decrypted PostgreSQL credentials and isolates Gym A vs Gym B', async () => {
  await closePgPool();
  const prevBackend = process.env.DB_BACKEND;
  const prevUrl = process.env.RUNTIME_DATABASE_URL;
  const prevKey = process.env.WA_TOKEN_ENCRYPTION_KEY;
  const prevLive = process.env.META_WA_LIVE_ENABLED;
  const origFetch = globalThis.fetch;

  process.env.DB_BACKEND = 'postgres';
  process.env.RUNTIME_DATABASE_URL = 'postgresql://shadow_app_runtime:pass@localhost:5432/testdb';
  process.env.WA_TOKEN_ENCRYPTION_KEY = TEST_WA_KEY;
  process.env.META_WA_LIVE_ENABLED = 'true';

  const encA = encryptToken('token-gym-A', TEST_WA_KEY);
  const encB = encryptToken('token-gym-B', TEST_WA_KEY);
  const sentCalls = [];

  globalThis.fetch = async (url, init) => {
    sentCalls.push({ url, auth: init.headers.Authorization });
    return {
      ok: true,
      status: 200,
      async json() {
        return { messages: [{ id: `wamid.${sentCalls.length}` }] };
      }
    };
  };

  const pool = createMockPool((sql, params) => {
    if (sql.includes('FROM public.whatsapp_integrations')) {
      if (params[0] === 'gym-a') {
        return { rows: [{ gym_id: 'gym-a', status: 'connected', phone_number_id: 'pn-a', access_token_encrypted: encA }], rowCount: 1 };
      }
      if (params[0] === 'gym-b') {
        return { rows: [{ gym_id: 'gym-b', status: 'connected', phone_number_id: 'pn-b', access_token_encrypted: encB }], rowCount: 1 };
      }
      return { rows: [], rowCount: 0 };
    }
    return { rows: [], rowCount: 0 };
  });
  initPgPool({ createPool: () => pool });

  try {
    const resA = await dispatchMetaWhatsAppMessage('gym-a', '+919876543210', { type: 'text', text: 'Hi A' });
    const resB = await dispatchMetaWhatsAppMessage('gym-b', '+919876543211', { type: 'text', text: 'Hi B' });
    assert.equal(resA.success, true);
    assert.equal(resA.status, 'submitted');
    assert.equal(resB.success, true);
    assert.equal(resB.status, 'submitted');

    assert.equal(sentCalls[0].url, 'https://graph.facebook.com/v19.0/pn-a/messages');
    assert.equal(sentCalls[0].auth, 'Bearer token-gym-A');
    assert.equal(sentCalls[1].url, 'https://graph.facebook.com/v19.0/pn-b/messages');
    assert.equal(sentCalls[1].auth, 'Bearer token-gym-B');
  } finally {
    globalThis.fetch = origFetch;
    await closePgPool();
    if (prevBackend === undefined) delete process.env.DB_BACKEND; else process.env.DB_BACKEND = prevBackend;
    if (prevUrl === undefined) delete process.env.RUNTIME_DATABASE_URL; else process.env.RUNTIME_DATABASE_URL = prevUrl;
    if (prevKey === undefined) delete process.env.WA_TOKEN_ENCRYPTION_KEY; else process.env.WA_TOKEN_ENCRYPTION_KEY = prevKey;
    if (prevLive === undefined) delete process.env.META_WA_LIVE_ENABLED; else process.env.META_WA_LIVE_ENABLED = prevLive;
  }
});

test('WA-DISP-3 (PG MOCKED). Outbox WhatsApp consumer enforces gym match, receipt dedupe, and transient vs permanent failure', async () => {
  await closePgPool();
  const prevBackend = process.env.DB_BACKEND;
  const prevUrl = process.env.RUNTIME_DATABASE_URL;
  const prevKey = process.env.WA_TOKEN_ENCRYPTION_KEY;
  const prevLive = process.env.META_WA_LIVE_ENABLED;
  const origFetch = globalThis.fetch;

  process.env.DB_BACKEND = 'postgres';
  process.env.RUNTIME_DATABASE_URL = 'postgresql://shadow_app_runtime:pass@localhost:5432/testdb';
  process.env.WA_TOKEN_ENCRYPTION_KEY = TEST_WA_KEY;
  process.env.META_WA_LIVE_ENABLED = 'true';

  const encA = encryptToken('token-gym-A', TEST_WA_KEY);
  let receiptRecorded = false;
  let receiptClaimedCount = 0;
  const logUpdates = [];
  let metaMode = 'ok';
  let capturedSignal = null;

  globalThis.fetch = async (_url, init) => {
    capturedSignal = init?.signal ?? null;
    if (metaMode === '401') {
      return { ok: false, status: 401, async json() { return { error: { message: 'Invalid OAuth access token' } }; } };
    }
    if (metaMode === '503') {
      return { ok: false, status: 503, async json() { return { error: { message: 'Upstream unavailable' } }; } };
    }
    return { ok: true, status: 200, async json() { return { messages: [{ id: 'wamid.live.999' }] }; } };
  };

  const pool = createMockPool((sql, params) => {
    if (sql.includes('FROM public.outbox_consumer_receipts')) {
      return { rows: receiptRecorded ? [{ '?column?': 1 }] : [], rowCount: receiptRecorded ? 1 : 0 };
    }
    if (sql.includes('app.claim_consumer_receipt')) {
      receiptClaimedCount++;
      receiptRecorded = true;
      return { rows: [{ claimed: true }], rowCount: 1 };
    }
    if (sql.includes('FROM public.gym_members m') && sql.includes('LEFT JOIN public.whatsapp_consent_records c')) {
      return { rows: [{ has_consent: true, opted_out: false, m_consent: true, m_opt_out: false }], rowCount: 1 };
    }
    if (sql.includes('FROM public.whatsapp_integrations')) {
      return { rows: [{ gym_id: 'gym-a', status: 'connected', phone_number_id: 'pn-a', access_token_encrypted: encA }], rowCount: 1 };
    }
    if (sql.includes('UPDATE public.whatsapp_message_logs')) {
      logUpdates.push({ id: params[0], gymId: params[1], status: params[2], wamid: params[3], reason: params[4] });
      return { rows: [{ id: params[0], status: params[2] }], rowCount: 1 };
    }
    return { rows: [], rowCount: 0 };
  });
  initPgPool({ createPool: () => pool });

  const baseEvent = {
    id: 'evt-wa-100',
    idempotency_key: 'k-100',
    event_type: 'whatsapp.send_message',
    aggregate_type: 'whatsapp_message_log',
    aggregate_id: 'log-100',
    payload: {
      messageId: 'log-100',
      gymId: 'gym-a',
      memberId: 'mem-1',
      recipientPhone: '+919876543210',
      messageText: 'Hello'
    },
    gym_id: 'gym-a',
    user_id: 'u-1',
    status: 'processing',
    attempt_count: 1,
    max_attempts: 5,
    next_retry_at: new Date().toISOString(),
    locked_by: 'w-1',
    lease_expires_at: new Date(Date.now() + 60000).toISOString(),
    last_error: null,
    created_at: new Date().toISOString(),
    completed_at: null
  };

  try {
    // 1. Mismatched gymId -> throws
    await assert.rejects(
      () => dispatchEvent({ ...baseEvent, payload: { ...baseEvent.payload, gymId: 'gym-b' } }, { workerId: 'w-1', attempt: 1 }),
      /mismatched gym_id/
    );

    // 2. Transient 503 BEFORE receipt -> NO receipt recorded, throws for retry
    metaMode = '503';
    await assert.rejects(
      () => dispatchEvent(baseEvent, { workerId: 'w-1', attempt: 1 }),
      /Upstream unavailable/
    );
    assert.equal(receiptRecorded, false);
    assert.equal(receiptClaimedCount, 0);
    assert.ok(capturedSignal instanceof AbortSignal, 'fetch must include AbortSignal timeout');

    // 3. Subsequent retry succeeds (Meta 200) -> updates log to submitted and records receipt AFTER send
    metaMode = 'ok';
    await dispatchEvent(baseEvent, { workerId: 'w-1', attempt: 2 });
    assert.equal(logUpdates[0].status, 'submitted');
    assert.equal(logUpdates[0].wamid, 'wamid.live.999');
    assert.equal(receiptRecorded, true);
    assert.equal(receiptClaimedCount, 1);

    // 4. Duplicate redelivery after receipt recorded -> skips Meta call & log update
    await dispatchEvent(baseEvent, { workerId: 'w-1', attempt: 3 });
    assert.equal(logUpdates.length, 1);

    // 5. Permanent 401 -> marks log failed and records terminal receipt
    receiptRecorded = false;
    metaMode = '401';
    await dispatchEvent(baseEvent, { workerId: 'w-1', attempt: 1 });
    assert.equal(logUpdates[1].status, 'failed');
    assert.match(logUpdates[1].reason, /Invalid OAuth access token/);
    assert.equal(receiptRecorded, true);
  } finally {
    globalThis.fetch = origFetch;
    await closePgPool();
    if (prevBackend === undefined) delete process.env.DB_BACKEND; else process.env.DB_BACKEND = prevBackend;
    if (prevUrl === undefined) delete process.env.RUNTIME_DATABASE_URL; else process.env.RUNTIME_DATABASE_URL = prevUrl;
    if (prevKey === undefined) delete process.env.WA_TOKEN_ENCRYPTION_KEY; else process.env.WA_TOKEN_ENCRYPTION_KEY = prevKey;
    if (prevLive === undefined) delete process.env.META_WA_LIVE_ENABLED; else process.env.META_WA_LIVE_ENABLED = prevLive;
  }
});
