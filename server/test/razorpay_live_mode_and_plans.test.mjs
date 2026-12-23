import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import express from 'express';
import http from 'node:http';
import jwt from 'jsonwebtoken';

const TEST_JWT_SECRET = 'test_jwt_secret_for_razorpay_live_mode_2026_key';
process.env.JWT_SECRET = TEST_JWT_SECRET;
process.env.NODE_ENV = 'test';

const { initPgPool, closePgPool } = await import('../dist/db/pg.js');
const { subscriptionsRouter } = await import('../dist/routes/subscriptions.js');

function createMockPool(queryHandler) {
  const client = {
    async query(sql, params) {
      return queryHandler(sql, params || []);
    },
    release() {}
  };
  return {
    on() {},
    async connect() {
      return client;
    },
    async end() {}
  };
}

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

test('RAZORPAY-LIVE-1 (PG MOCKED): /plans maps camelCase type/priceInr/billingCycle and /config detects live vs test vs unconfigured without leaking secrets', async () => {
  await closePgPool();
  const prevUrl = process.env.RUNTIME_DATABASE_URL;
  const prevBackend = process.env.DB_BACKEND;
  const prevKeyId = process.env.RAZORPAY_KEY_ID;
  const prevKeySec = process.env.RAZORPAY_KEY_SECRET;
  const prevWhSec = process.env.RAZORPAY_WEBHOOK_SECRET;

  process.env.RUNTIME_DATABASE_URL = 'postgresql://shadow_app_runtime:pass@localhost:5432/testdb';
  process.env.DB_BACKEND = 'postgres';

  const mockPool = createMockPool((sql, params) => {
    if (sql.includes('app.resolve_auth_by_jwt_user')) {
      return {
        rows: [{
          id: params[0],
          email: 'hunter@test.local',
          db_role: 'user',
          profile_role: 'individual',
          firebase_uid: null,
          is_active: true,
          is_verified: true,
          is_suspended: false,
          token_version: 1,
          sessions_revoked_at: null
        }],
        rowCount: 1
      };
    }
    if (sql.includes('FROM public.subscription_plans')) {
      return {
        rows: [
          { id: 'plan-monthly', name: 'Monthly Premium Athlete', price_inr: '999.00', billing_cycle: 'monthly', features: ['F1'], is_active: true, created_at: new Date().toISOString() },
          { id: 'plan-gym-standard', name: 'Gym Partnership Standard', price_inr: '4999.00', billing_cycle: 'monthly', features: ['F2'], is_active: true, created_at: new Date().toISOString() }
        ],
        rowCount: 2
      };
    }
    if (sql.includes('FROM public.payments')) {
      return {
        rows: [{
          id: 'pay-1',
          user_id: 'u-1',
          gym_id: null,
          user_email: 'hunter@test.local',
          razorpay_order_id: 'order_live_123',
          razorpay_payment_id: 'pay_live_456',
          amount_inr: '999.00',
          currency: 'INR',
          plan_id: 'plan-monthly',
          plan_name: 'Monthly Premium Athlete',
          status: 'success',
          discount_applied: false,
          created_at: '2026-12-23T05:00:00.000Z',
          updated_at: '2026-12-23T05:00:00.000Z'
        }],
        rowCount: 1
      };
    }
    return { rows: [], rowCount: 0 };
  });
  initPgPool({ createPool: () => mockPool });

  const app = express();
  app.use(express.json({
    verify: (req, _res, buf) => { req.rawBody = buf; }
  }));
  app.use('/api/subscriptions', subscriptionsRouter);

  try {
    await withServer(app, async (baseUrl) => {
      // 1. Live mode verified only when both rzp_live_ key and secret are present
      process.env.RAZORPAY_KEY_ID = 'rzp_live_mocked_public_id';
      process.env.RAZORPAY_KEY_SECRET = 'mocked_live_secret_do_not_expose';
      process.env.RAZORPAY_WEBHOOK_SECRET = 'mocked_wh_secret_do_not_expose';

      const cfgRes = await fetch(`${baseUrl}/api/subscriptions/config`);
      assert.equal(cfgRes.status, 200);
      const cfg = await cfgRes.json();
      assert.deepEqual(cfg, { mode: 'live', configured: true, webhookConfigured: true });
      assert.equal(JSON.stringify(cfg).includes('mocked_live_secret'), false);
      assert.equal(JSON.stringify(cfg).includes('mocked_wh_secret'), false);
      assert.equal(JSON.stringify(cfg).includes('rzp_live_'), false);

      // 2. Plans response includes camelCase individual & gym_collaboration plans + razorpay.mode === 'live'
      const plansRes = await fetch(`${baseUrl}/api/subscriptions/plans`);
      assert.equal(plansRes.status, 200);
      const plansData = await plansRes.json();
      assert.equal(plansData.razorpay?.mode, 'live');
      assert.equal(plansData.plans.length, 2);
      assert.equal(plansData.plans[0].type, 'individual');
      assert.equal(plansData.plans[0].priceInr, 999);
      assert.equal(plansData.plans[0].billingCycle, 'monthly');
      assert.equal(plansData.plans[1].type, 'gym_collaboration');
      assert.equal(plansData.plans[1].priceInr, 4999);

      // 3. Missing secret -> unconfigured (never falsely claims live)
      delete process.env.RAZORPAY_KEY_SECRET;
      const uncfgRes = await fetch(`${baseUrl}/api/subscriptions/config`);
      const uncfg = await uncfgRes.json();
      assert.equal(uncfg.mode, 'unconfigured');
      assert.equal(uncfg.configured, false);

      // 4. Test mode key + secret -> test
      process.env.RAZORPAY_KEY_ID = 'rzp_test_mocked_public_id';
      process.env.RAZORPAY_KEY_SECRET = 'mocked_test_secret';
      const testCfg = await (await fetch(`${baseUrl}/api/subscriptions/config`)).json();
      assert.equal(testCfg.mode, 'test');
      assert.equal(testCfg.configured, true);

      // 5. Payment history returns date field
      const token = jwt.sign({ id: 'u-1', email: 'hunter@test.local', role: 'individual', tokenVersion: 1 }, TEST_JWT_SECRET, { expiresIn: '1h' });
      const histRes = await fetch(`${baseUrl}/api/subscriptions/payment-history`, {
        headers: { Authorization: `Bearer ${token}` }
      });
      assert.equal(histRes.status, 200);
      const hist = await histRes.json();
      assert.equal(hist.payments.length, 1);
      assert.equal(hist.payments[0].date, '2026-12-23T05:00:00.000Z');
      assert.equal(hist.payments[0].amountInr, 999);

      // 6. Webhook rejects invalid signature with 401
      const badWh = await fetch(`${baseUrl}/api/subscriptions/webhook`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-razorpay-signature': 'deadbeef' },
        body: JSON.stringify({ event: 'payment.captured', payload: { payment: { entity: { amount: 99900 } } } })
      });
      assert.equal(badWh.status, 401);
    });
  } finally {
    await closePgPool();
    if (prevUrl === undefined) delete process.env.RUNTIME_DATABASE_URL; else process.env.RUNTIME_DATABASE_URL = prevUrl;
    if (prevBackend === undefined) delete process.env.DB_BACKEND; else process.env.DB_BACKEND = prevBackend;
    if (prevKeyId === undefined) delete process.env.RAZORPAY_KEY_ID; else process.env.RAZORPAY_KEY_ID = prevKeyId;
    if (prevKeySec === undefined) delete process.env.RAZORPAY_KEY_SECRET; else process.env.RAZORPAY_KEY_SECRET = prevKeySec;
    if (prevWhSec === undefined) delete process.env.RAZORPAY_WEBHOOK_SECRET; else process.env.RAZORPAY_WEBHOOK_SECRET = prevWhSec;
  }
});
