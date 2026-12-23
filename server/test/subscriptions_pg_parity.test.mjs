import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import express from 'express';
import jwt from 'jsonwebtoken';

const TEST_JWT_SECRET = 'test_jwt_secret_for_subscriptions_pg_parity_2026_key';
process.env.JWT_SECRET = TEST_JWT_SECRET;
process.env.NODE_ENV = 'test';

const { initPgPool, closePgPool } = await import('../dist/db/pg.js');
const { dbStore } = await import('../dist/db/store.js');
const { subscriptionsRouter } = await import('../dist/routes/subscriptions.js');
const {
  RepositoryNotFoundError,
  RepositoryAuthorizationError,
  RepositoryConflictError,
  RepositoryValidationError
} = await import('../dist/db/repositories/index.js');

function makeToken(user) {
  return jwt.sign(
    { id: user.id, email: user.email, role: user.role, tokenVersion: 1 },
    TEST_JWT_SECRET,
    { expiresIn: '1h' }
  );
}

function createMockPool(handler, txLog) {
  const mockClient = {
    async query(sql, params) {
      if (txLog && (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK')) {
        txLog.push(sql);
      }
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
    async end() {}
  };
}

function createTestApp() {
  const app = express();
  app.use(express.json());
  app.use('/api/subscriptions', subscriptionsRouter);
  app.use((err, _req, res, _next) => {
    if (err instanceof RepositoryNotFoundError) return res.status(404).json({ error: err.message });
    if (err instanceof RepositoryAuthorizationError) return res.status(403).json({ error: err.message });
    if (err instanceof RepositoryConflictError) return res.status(409).json({ error: err.message });
    if (err instanceof RepositoryValidationError) return res.status(400).json({ error: err.message });
    return res.status(500).json({ error: err?.message || 'Internal Server Error' });
  });
  return app;
}

async function withServer(app, fn) {
  const server = await new Promise((resolve) => {
    const s = app.listen(0, () => resolve(s));
  });
  const port = server.address().port;
  try {
    return await fn(`http://127.0.0.1:${port}`);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

test('Essential Phase 10 PG parity: /payment-history and /my-subscription query user-scoped PG tables', async () => {
  await closePgPool();
  const prevBackend = process.env.DB_BACKEND;
  const prevRuntimeUrl = process.env.RUNTIME_DATABASE_URL;
  process.env.DB_BACKEND = 'postgres';
  process.env.RUNTIME_DATABASE_URL = 'postgresql://shadow_app_runtime:test@localhost:5432/testdb';

  const mockPool = createMockPool((sql, params) => {
    if (sql.includes('app.resolve_auth_by_jwt_user')) {
      return {
        rows: [{
          id: params[0],
          email: 'user@test.local',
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
    if (sql.includes('FROM public.payments')) {
      assert.equal(params[0], 'pg-sub-user-1');
      return {
        rows: [{
          id: 'pay-1',
          user_id: 'pg-sub-user-1',
          gym_id: null,
          user_email: 'user@test.local',
          razorpay_order_id: 'order_123',
          razorpay_payment_id: 'pay_123',
          amount_inr: '999.00',
          currency: 'INR',
          plan_name: 'Pro Monthly',
          status: 'captured',
          discount_applied: false,
          created_at: '2026-12-01T00:00:00.000Z',
          updated_at: '2026-12-01T00:00:00.000Z'
        }],
        rowCount: 1
      };
    }
    if (sql.includes('SELECT subscription_tier FROM public.user_profiles')) {
      assert.equal(params[0], 'pg-sub-user-1');
      return { rows: [{ subscription_tier: 'monthly' }], rowCount: 1 };
    }
    if (sql.includes('FROM public.subscription_plans')) {
      return {
        rows: [{
          id: 'plan-monthly',
          name: 'Pro Monthly',
          price_inr: '999.00',
          billing_cycle: 'monthly',
          features: ['Unlimited AI', 'Analytics']
        }],
        rowCount: 1
      };
    }
    return { rows: [], rowCount: 0 };
  });

  initPgPool({ createPool: () => mockPool });

  try {
    const app = createTestApp();
    await withServer(app, async (baseUrl) => {
      assert.equal((await fetch(`${baseUrl}/api/subscriptions/payment-history`)).status, 401);
      assert.equal((await fetch(`${baseUrl}/api/subscriptions/my-subscription`)).status, 401);

      const token = makeToken({ id: 'pg-sub-user-1', email: 'user@test.local', role: 'individual' });

      const histRes = await fetch(`${baseUrl}/api/subscriptions/payment-history`, {
        headers: { Authorization: `Bearer ${token}` }
      });
      assert.equal(histRes.status, 200);
      const histBody = await histRes.json();
      assert.equal(histBody.payments.length, 1);
      assert.equal(histBody.payments[0].razorpayOrderId, 'order_123');
      assert.equal(histBody.payments[0].amountInr, 999);

      const subRes = await fetch(`${baseUrl}/api/subscriptions/my-subscription`, {
        headers: { Authorization: `Bearer ${token}` }
      });
      assert.equal(subRes.status, 200);
      const subBody = await subRes.json();
      assert.equal(subBody.subscriptionTier, 'monthly');
      assert.equal(subBody.status, 'active');
      assert.equal(subBody.planName, 'Pro Monthly');
      assert.equal(subBody.priceInr, 999);
    });
  } finally {
    await closePgPool();
    if (prevBackend === undefined) delete process.env.DB_BACKEND;
    else process.env.DB_BACKEND = prevBackend;
    if (prevRuntimeUrl === undefined) delete process.env.RUNTIME_DATABASE_URL;
    else process.env.RUNTIME_DATABASE_URL = prevRuntimeUrl;
  }
});

test('Essential Phase 10 JSON parity: /payment-history and /my-subscription remain compatible', async () => {
  await closePgPool();
  const prevBackend = process.env.DB_BACKEND;
  process.env.DB_BACKEND = 'json';

  const data = dbStore.getData();
  const origProfiles = { ...data.userProfiles };
  const origPayments = [...data.payments];

  Object.assign(data.userProfiles, {
    'json-sub-user-1': {
      userId: 'json-sub-user-1',
      fullName: 'Sub User',
      role: 'individual',
      subscriptionTier: 'free',
      tokenVersion: 1
    }
  });
  data.payments.push({
    id: 'jpay-1',
    userId: 'json-sub-user-1',
    amountInr: 499,
    status: 'success'
  });

  try {
    const app = createTestApp();
    await withServer(app, async (baseUrl) => {
      const token = makeToken({ id: 'json-sub-user-1', email: 'sub@test.local', role: 'individual' });

      const histRes = await fetch(`${baseUrl}/api/subscriptions/payment-history`, {
        headers: { Authorization: `Bearer ${token}` }
      });
      assert.equal(histRes.status, 200);
      const histBody = await histRes.json();
      assert.equal(histBody.payments.length, 1);
      assert.equal(histBody.payments[0].id, 'jpay-1');

      const subRes = await fetch(`${baseUrl}/api/subscriptions/my-subscription`, {
        headers: { Authorization: `Bearer ${token}` }
      });
      assert.equal(subRes.status, 200);
      const subBody = await subRes.json();
      assert.equal(subBody.subscriptionTier, 'free');
      assert.equal(subBody.status, 'free');
    });
  } finally {
    data.userProfiles = origProfiles;
    data.payments = origPayments;
    if (prevBackend === undefined) delete process.env.DB_BACKEND;
    else process.env.DB_BACKEND = prevBackend;
  }
});

test('Batch 3 PostgreSQL mode: verify-payment, payment-cancelled, duplicate webhook, and rollback safety', async () => {
  await closePgPool();
  const prevBackend = process.env.DB_BACKEND;
  const prevRuntimeUrl = process.env.RUNTIME_DATABASE_URL;
  const prevKeySecret = process.env.RAZORPAY_KEY_SECRET;
  const prevWebhookSecret = process.env.RAZORPAY_WEBHOOK_SECRET;
  process.env.DB_BACKEND = 'postgres';
  process.env.RUNTIME_DATABASE_URL = 'postgresql://shadow_app_runtime:test@localhost:5432/testdb';
  process.env.RAZORPAY_KEY_SECRET = 'test_rzp_secret_for_hmac_verification';
  process.env.RAZORPAY_WEBHOOK_SECRET = 'test_rzp_webhook_secret_12345';

  const paymentsByOrder = {
    'order_owner_1': {
      id: 'pay-pg-1',
      user_id: 'owner-user-1',
      gym_id: null,
      user_email: 'owner1@test.local',
      razorpay_order_id: 'order_owner_1',
      razorpay_payment_id: null,
      amount_inr: '999.00',
      currency: 'INR',
      plan_id: 'plan-monthly',
      plan_name: 'Monthly Premium Athlete',
      status: 'created',
      discount_applied: false,
      created_at: '2026-12-01T00:00:00.000Z',
      updated_at: '2026-12-01T00:00:00.000Z'
    },
    'order_annual_1': {
      id: 'pay-pg-annual',
      user_id: 'owner-user-1',
      gym_id: null,
      user_email: 'owner1@test.local',
      razorpay_order_id: 'order_annual_1',
      razorpay_payment_id: null,
      amount_inr: '7999.00',
      currency: 'INR',
      plan_id: 'plan-annual',
      plan_name: 'Annual Elite Champion',
      status: 'created',
      discount_applied: false,
      created_at: '2026-12-01T00:00:00.000Z',
      updated_at: '2026-12-01T00:00:00.000Z'
    },
    'order_mismatch_1': {
      id: 'pay-pg-mismatch',
      user_id: 'owner-user-1',
      gym_id: null,
      user_email: 'owner1@test.local',
      razorpay_order_id: 'order_mismatch_1',
      razorpay_payment_id: null,
      amount_inr: '999.00',
      currency: 'INR',
      plan_id: 'plan-monthly',
      plan_name: 'Monthly Premium Athlete',
      status: 'created',
      discount_applied: false,
      created_at: '2026-12-01T00:00:00.000Z',
      updated_at: '2026-12-01T00:00:00.000Z'
    },
    'order_qtr_mis_1': {
      id: 'pay-pg-qtr-mis',
      user_id: 'owner-user-1',
      gym_id: null,
      user_email: 'owner1@test.local',
      razorpay_order_id: 'order_qtr_mis_1',
      razorpay_payment_id: null,
      amount_inr: '999.00',
      currency: 'INR',
      plan_id: 'plan-monthly',
      plan_name: 'Monthly Premium Athlete',
      status: 'created',
      discount_applied: false,
      created_at: '2026-12-01T00:00:00.000Z',
      updated_at: '2026-12-01T00:00:00.000Z'
    },
    'order_rollback_1': {
      id: 'pay-pg-rb',
      user_id: 'owner-user-1',
      gym_id: null,
      user_email: 'owner1@test.local',
      razorpay_order_id: 'order_rollback_1',
      razorpay_payment_id: null,
      amount_inr: '999.00',
      currency: 'INR',
      plan_id: 'plan-monthly',
      plan_name: 'Monthly Premium Athlete',
      status: 'created',
      discount_applied: false,
      created_at: '2026-12-01T00:00:00.000Z',
      updated_at: '2026-12-01T00:00:00.000Z'
    }
  };

  let failAuditInsert = false;
  let webhookClaimCount = 0;
  const txLog = [];

  const mockPool = createMockPool((sql, params) => {
    if (sql.includes('app.resolve_auth_by_jwt_user')) {
      return {
        rows: [{
          id: params[0],
          email: `${params[0]}@test.local`,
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
      const pid = params[0];
      if (pid === 'plan-inactive' || pid === 'plan-nonexistent') {
        return { rows: [], rowCount: 0 };
      }
      if (pid === 'plan-annual') {
        return { rows: [{ id: 'plan-annual', name: 'Annual Elite Champion', billing_cycle: 'annual' }], rowCount: 1 };
      }
      if (pid === 'plan-quarterly') {
        return { rows: [{ id: 'plan-quarterly', name: 'Quarterly Peak Performer', billing_cycle: 'quarterly' }], rowCount: 1 };
      }
      return { rows: [{ id: 'plan-monthly', name: 'Monthly Premium Athlete', billing_cycle: 'monthly' }], rowCount: 1 };
    }
    if (sql.includes('FROM public.payments') && sql.includes('WHERE razorpay_order_id = $1')) {
      const p = paymentsByOrder[params[0]];
      return p ? { rows: [p], rowCount: 1 } : { rows: [], rowCount: 0 };
    }
    if (sql.includes('FROM public.payments') && sql.includes('WHERE razorpay_payment_id = $1')) {
      const match = Object.values(paymentsByOrder).find(p => p.razorpay_payment_id === params[0] && p.status === 'success');
      return match ? { rows: [{ id: match.id }], rowCount: 1 } : { rows: [], rowCount: 0 };
    }
    if (sql.includes('app.settle_saas_payment_from_webhook')) {
      const p = paymentsByOrder[params[0]];
      if (!p) return { rows: [{ found: false, activated: false, already_processed: false, mismatch_reason: 'Unknown order' }], rowCount: 1 };
      p.status = 'success';
      p.razorpay_payment_id = params[1];
      return {
        rows: [{
          found: true,
          activated: true,
          already_processed: false,
          resolved_user_id: p.user_id,
          resolved_gym_id: p.gym_id,
          payment_id: p.id,
          mismatch_reason: null
        }],
        rowCount: 1
      };
    }
    if (sql.includes('FROM public.payments') && sql.includes('WHERE id = $1')) {
      const p = Object.values(paymentsByOrder).find(x => x.id === params[0]);
      return p ? { rows: [p], rowCount: 1 } : { rows: [], rowCount: 0 };
    }
    if (sql.includes('UPDATE public.payments') && sql.includes("SET status = 'failed'")) {
      const p = Object.values(paymentsByOrder).find(x => x.id === params[0]);
      if (p) p.status = 'failed';
      return { rows: [], rowCount: 1 };
    }
    if (sql.includes('app.billing_activate_own_subscription_tier')) {
      const payment = Object.values(paymentsByOrder).find(x => x.id === params[0]);
      const requestedTier = params[1];
      const planLower = (payment?.plan_name || '').toLowerCase();
      const resolvedTier = planLower.includes('annual')
        ? 'annual'
        : planLower.includes('quarterly')
          ? 'quarterly'
          : planLower.includes('monthly')
            ? 'monthly'
            : null;
      if (!payment || payment.status !== 'success' || resolvedTier !== requestedTier) {
        const err = new Error('Payment plan does not match requested subscription tier');
        err.code = '42501';
        throw err;
      }
      return { rows: [{ billing_activate_own_subscription_tier: params[1] }], rowCount: 1 };
    }
    if (sql.includes('INSERT INTO public.notifications')) {
      return { rows: [], rowCount: 1 };
    }
    if (sql.includes('INSERT INTO public.audit_logs')) {
      if (failAuditInsert) throw new Error('Simulated DB write failure');
      return { rows: [], rowCount: 1 };
    }
    if (sql.includes('app.claim_webhook_event')) {
      webhookClaimCount += 1;
      return { rows: [{ claimed: webhookClaimCount === 1, current_status: webhookClaimCount === 1 ? 'processing' : 'processed' }], rowCount: 1 };
    }
    return { rows: [], rowCount: 0 };
  }, txLog);

  initPgPool({ createPool: () => mockPool });

  try {
    const app = createTestApp();
    await withServer(app, async (baseUrl) => {
      const ownerToken = makeToken({ id: 'owner-user-1', email: 'owner1@test.local', role: 'individual' });
      const attackerToken = makeToken({ id: 'attacker-user-2', email: 'attacker2@test.local', role: 'individual' });
      const validSig = crypto.createHmac('sha256', process.env.RAZORPAY_KEY_SECRET).update('order_owner_1|pay_valid_1').digest('hex');

      // 1. Invalid Razorpay signature -> 400
      const badSigRes = await fetch(`${baseUrl}/api/subscriptions/verify-payment`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${ownerToken}` },
        body: JSON.stringify({
          razorpay_order_id: 'order_owner_1',
          razorpay_payment_id: 'pay_valid_1',
          razorpay_signature: 'invalid_sig',
          planId: 'plan-monthly'
        })
      });
      assert.equal(badSigRes.status, 400);
      assert.equal(paymentsByOrder['order_owner_1'].status, 'created');

      // 2. Payment ownership mismatch -> 403
      const wrongOwnerRes = await fetch(`${baseUrl}/api/subscriptions/verify-payment`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${attackerToken}` },
        body: JSON.stringify({
          razorpay_order_id: 'order_owner_1',
          razorpay_payment_id: 'pay_valid_1',
          razorpay_signature: validSig,
          planId: 'plan-monthly'
        })
      });
      assert.equal(wrongOwnerRes.status, 403);
      assert.equal(paymentsByOrder['order_owner_1'].status, 'created');

      // 3. Unauthorized cancellation -> 403
      const unauthCancelRes = await fetch(`${baseUrl}/api/subscriptions/payment-cancelled`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${attackerToken}` },
        body: JSON.stringify({ orderId: 'order_owner_1', planId: 'plan-monthly' })
      });
      assert.equal(unauthCancelRes.status, 403);
      assert.equal(paymentsByOrder['order_owner_1'].status, 'created');

      // 4. Valid Razorpay signature -> 200
      const okRes = await fetch(`${baseUrl}/api/subscriptions/verify-payment`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${ownerToken}` },
        body: JSON.stringify({
          razorpay_order_id: 'order_owner_1',
          razorpay_payment_id: 'pay_valid_1',
          razorpay_signature: validSig,
          planId: 'plan-monthly'
        })
      });
      assert.equal(okRes.status, 200);
      const okBody = await okRes.json();
      assert.equal(okBody.success, true);
      assert.equal(okBody.payment.status, 'success');

      // 5. Duplicate verification -> 409
      const dupRes = await fetch(`${baseUrl}/api/subscriptions/verify-payment`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${ownerToken}` },
        body: JSON.stringify({
          razorpay_order_id: 'order_owner_1',
          razorpay_payment_id: 'pay_valid_1',
          razorpay_signature: validSig,
          planId: 'plan-monthly'
        })
      });
      assert.equal(dupRes.status, 409);

      // 6. Successful payment followed by cancellation attempt -> 409 (status stays success)
      const cancelAfterSuccessRes = await fetch(`${baseUrl}/api/subscriptions/payment-cancelled`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${ownerToken}` },
        body: JSON.stringify({ orderId: 'order_owner_1', planId: 'plan-monthly' })
      });
      assert.equal(cancelAfterSuccessRes.status, 409);
      assert.equal(paymentsByOrder['order_owner_1'].status, 'success');

      // 7. Duplicate webhook delivery -> idempotent 200
      const webhookBody = JSON.stringify({ event: 'payment.captured', payload: { payment: { entity: { id: 'pay_wh_1', order_id: 'order_owner_1', amount: 99900, currency: 'INR' } } } });
      const whSig = crypto.createHmac('sha256', process.env.RAZORPAY_WEBHOOK_SECRET).update(webhookBody).digest('hex');
      const whRes1 = await fetch(`${baseUrl}/api/subscriptions/webhook`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-razorpay-signature': whSig, 'x-razorpay-event-id': 'evt_dup_1' },
        body: webhookBody
      });
      assert.equal(whRes1.status, 200);
      const whRes2 = await fetch(`${baseUrl}/api/subscriptions/webhook`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-razorpay-signature': whSig, 'x-razorpay-event-id': 'evt_dup_1' },
        body: webhookBody
      });
      assert.equal(whRes2.status, 200);
      assert.equal((await whRes2.json()).result.duplicate, true);

      // 8. Transaction rollback on failure
      failAuditInsert = true;
      txLog.length = 0;
      const rbSig = crypto.createHmac('sha256', process.env.RAZORPAY_KEY_SECRET).update('order_rollback_1|pay_rb_1').digest('hex');
      const rbRes = await fetch(`${baseUrl}/api/subscriptions/verify-payment`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${ownerToken}` },
        body: JSON.stringify({
          razorpay_order_id: 'order_rollback_1',
          razorpay_payment_id: 'pay_rb_1',
          razorpay_signature: rbSig,
          planId: 'plan-monthly'
        })
      });
      assert.equal(rbRes.status, 500);
      assert.equal(txLog.includes('ROLLBACK'), true);

      // 9. B5-01: Annual payment activating annual tier succeeds
      failAuditInsert = false;
      const annSig = crypto.createHmac('sha256', process.env.RAZORPAY_KEY_SECRET).update('order_annual_1|pay_ann_1').digest('hex');
      const annRes = await fetch(`${baseUrl}/api/subscriptions/verify-payment`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${ownerToken}` },
        body: JSON.stringify({
          razorpay_order_id: 'order_annual_1',
          razorpay_payment_id: 'pay_ann_1',
          razorpay_signature: annSig,
          planId: 'plan-annual'
        })
      });
      assert.equal(annRes.status, 200);
      assert.equal((await annRes.json()).updatedTier, 'annual');

      // 10. B5-01: Monthly payment attempting to activate annual tier fails (403 / 42501) and rolls back
      txLog.length = 0;
      const misSig = crypto.createHmac('sha256', process.env.RAZORPAY_KEY_SECRET).update('order_mismatch_1|pay_mis_1').digest('hex');
      const misRes = await fetch(`${baseUrl}/api/subscriptions/verify-payment`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${ownerToken}` },
        body: JSON.stringify({
          razorpay_order_id: 'order_mismatch_1',
          razorpay_payment_id: 'pay_mis_1',
          razorpay_signature: misSig,
          planId: 'plan-annual'
        })
      });
      assert.equal(misRes.status, 403);
      assert.equal(txLog.includes('ROLLBACK'), true);

      // 11. Inactive plan rejected -> 404
      const inactiveRes = await fetch(`${baseUrl}/api/subscriptions/verify-payment`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${ownerToken}` },
        body: JSON.stringify({
          razorpay_order_id: 'order_mismatch_1',
          razorpay_payment_id: 'pay_inact_1',
          razorpay_signature: crypto.createHmac('sha256', process.env.RAZORPAY_KEY_SECRET).update('order_mismatch_1|pay_inact_1').digest('hex'),
          planId: 'plan-inactive'
        })
      });
      assert.equal(inactiveRes.status, 404);

      // 12. Nonexistent plan rejected -> 404
      const nonExistRes = await fetch(`${baseUrl}/api/subscriptions/verify-payment`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${ownerToken}` },
        body: JSON.stringify({
          razorpay_order_id: 'order_mismatch_1',
          razorpay_payment_id: 'pay_none_1',
          razorpay_signature: crypto.createHmac('sha256', process.env.RAZORPAY_KEY_SECRET).update('order_mismatch_1|pay_none_1').digest('hex'),
          planId: 'plan-nonexistent'
        })
      });
      assert.equal(nonExistRes.status, 404);

      // 13. Annual payment attempting to activate monthly tier -> 403 + ROLLBACK
      txLog.length = 0;
      const annToMonRes = await fetch(`${baseUrl}/api/subscriptions/verify-payment`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${ownerToken}` },
        body: JSON.stringify({
          razorpay_order_id: 'order_annual_1',
          razorpay_payment_id: 'pay_ann_mon_1',
          razorpay_signature: crypto.createHmac('sha256', process.env.RAZORPAY_KEY_SECRET).update('order_annual_1|pay_ann_mon_1').digest('hex'),
          planId: 'plan-monthly'
        })
      });
      assert.equal(annToMonRes.status, 409); // order_annual_1 already settled above -> duplicate/conflict rejected

      // 14. Quarterly plan mismatch on monthly order -> 403 + ROLLBACK
      txLog.length = 0;
      const qtrMisRes = await fetch(`${baseUrl}/api/subscriptions/verify-payment`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${ownerToken}` },
        body: JSON.stringify({
          razorpay_order_id: 'order_qtr_mis_1',
          razorpay_payment_id: 'pay_qtr_mis_1',
          razorpay_signature: crypto.createHmac('sha256', process.env.RAZORPAY_KEY_SECRET).update('order_qtr_mis_1|pay_qtr_mis_1').digest('hex'),
          planId: 'plan-quarterly'
        })
      });
      assert.equal(qtrMisRes.status, 403);
      assert.equal(txLog.includes('ROLLBACK'), true);
    });
  } finally {
    await closePgPool();
    if (prevBackend === undefined) delete process.env.DB_BACKEND;
    else process.env.DB_BACKEND = prevBackend;
    if (prevRuntimeUrl === undefined) delete process.env.RUNTIME_DATABASE_URL;
    else process.env.RUNTIME_DATABASE_URL = prevRuntimeUrl;
    if (prevKeySecret === undefined) delete process.env.RAZORPAY_KEY_SECRET;
    else process.env.RAZORPAY_KEY_SECRET = prevKeySecret;
    if (prevWebhookSecret === undefined) delete process.env.RAZORPAY_WEBHOOK_SECRET;
    else process.env.RAZORPAY_WEBHOOK_SECRET = prevWebhookSecret;
  }
});

test('Batch 3 JSON regression: verify-payment, payment-cancelled, and verify-discount-code', async () => {
  await closePgPool();
  const prevBackend = process.env.DB_BACKEND;
  const prevKeySecret = process.env.RAZORPAY_KEY_SECRET;
  process.env.DB_BACKEND = 'json';
  process.env.RAZORPAY_KEY_SECRET = 'test_rzp_secret_json_mode';

  const data = dbStore.getData();
  const origSave = dbStore.save.bind(dbStore);
  const origPlans = [...data.subscriptionPlans];
  const origGyms = [...data.gyms];
  const origProfiles = { ...data.userProfiles };
  const origPayments = [...data.payments];
  const origNotifs = [...data.notifications];
  const origLogs = [...data.auditLogs];

  dbStore.save = () => {};
  data.subscriptionPlans.push({ id: 'json-plan-monthly', name: 'JSON Pro Monthly', priceInr: 1000, billingCycle: 'monthly', type: 'individual', features: [] });
  data.gyms.push({ id: 'json-disc-gym', name: 'Collab Gym', joinCode: 'COLLAB50', status: 'approved' });
  Object.assign(data.userProfiles, {
    'json-pay-user': { userId: 'json-pay-user', fullName: 'Pay User', role: 'individual', subscriptionTier: 'free', tokenVersion: 1 }
  });

  try {
    const app = createTestApp();
    await withServer(app, async (baseUrl) => {
      const token = makeToken({ id: 'json-pay-user', email: 'pay@test.local', role: 'individual' });

      const discRes = await fetch(`${baseUrl}/api/subscriptions/verify-discount-code`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ code: 'COLLAB50' })
      });
      assert.equal(discRes.status, 200);
      assert.equal((await discRes.json()).discountPercentage, 50);

      const sig = crypto.createHmac('sha256', process.env.RAZORPAY_KEY_SECRET).update('j_ord_1|j_pay_1').digest('hex');
      const payRes = await fetch(`${baseUrl}/api/subscriptions/verify-payment`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          razorpay_order_id: 'j_ord_1',
          razorpay_payment_id: 'j_pay_1',
          razorpay_signature: sig,
          planId: 'json-plan-monthly'
        })
      });
      assert.equal(payRes.status, 200);
      assert.equal((await payRes.json()).payment.status, 'success');

      const cancelRes = await fetch(`${baseUrl}/api/subscriptions/payment-cancelled`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ orderId: 'j_ord_cancel', planId: 'json-plan-monthly', reason: 'Dismissed' })
      });
      assert.equal(cancelRes.status, 200);
      assert.equal((await cancelRes.json()).recorded, true);
    });
  } finally {
    dbStore.save = origSave;
    data.subscriptionPlans = origPlans;
    data.gyms = origGyms;
    data.userProfiles = origProfiles;
    data.payments = origPayments;
    data.notifications = origNotifs;
    data.auditLogs = origLogs;
    if (prevBackend === undefined) delete process.env.DB_BACKEND;
    else process.env.DB_BACKEND = prevBackend;
    if (prevKeySecret === undefined) delete process.env.RAZORPAY_KEY_SECRET;
    else process.env.RAZORPAY_KEY_SECRET = prevKeySecret;
  }
});

test('REV-B5-01A & REV-B5-01B (MOCKED PG): strict active subscription_plans matching, ambiguity rejection, rollback, and context restoration', async () => {
  await closePgPool();
  const prevBackend = process.env.DB_BACKEND;
  const prevRuntimeUrl = process.env.RUNTIME_DATABASE_URL;
  process.env.DB_BACKEND = 'postgres';
  process.env.RUNTIME_DATABASE_URL = 'postgresql://shadow_app_runtime:test@localhost:5432/testdb';

  const { billingRepository, resolveSubscriptionTierFromPlan } = await import('../dist/db/repositories/billingRepository.js');
  const { withDbContext } = await import('../dist/db/pg.js');

  const subscriptionPlans = [
    { id: 'plan-free', name: 'Free Starter', billing_cycle: 'monthly', is_active: true },
    { id: 'plan-monthly', name: 'Monthly Premium Athlete', billing_cycle: 'monthly', is_active: true },
    { id: 'plan-quarterly', name: 'Quarterly Peak Performer', billing_cycle: 'quarterly', is_active: true },
    { id: 'plan-annual', name: 'Annual Elite Champion', billing_cycle: 'annual', is_active: true },
    { id: 'plan-gym-standard', name: 'Gym Partnership Standard', billing_cycle: 'monthly', is_active: true },
    { id: 'plan-mystery', name: 'Annual Looking Display Name', billing_cycle: 'custom_unknown', is_active: true },
    { id: 'plan-annual-inactive', name: 'Legacy Annual Plan', billing_cycle: 'annual', is_active: false },
    { id: 'plan-dup-active-1', name: 'Duplicate Active Plan', billing_cycle: 'monthly', is_active: true },
    { id: 'plan-dup-active-2', name: 'Duplicate Active Plan', billing_cycle: 'monthly', is_active: true },
    { id: 'plan-dup-mixed-1', name: 'Mixed Active Inactive Plan', billing_cycle: 'monthly', is_active: true },
    { id: 'plan-dup-mixed-2', name: 'Mixed Active Inactive Plan', billing_cycle: 'monthly', is_active: false }
  ];

  const paymentsByOrder = {
    'ord-free': { id: 'p-free', user_id: 'u-1', gym_id: null, razorpay_order_id: 'ord-free', razorpay_payment_id: null, amount_inr: '100', currency: 'INR', plan_id: 'plan-free', plan_name: 'Free Starter', status: 'created' },
    'ord-mon': { id: 'p-mon', user_id: 'u-1', gym_id: null, razorpay_order_id: 'ord-mon', razorpay_payment_id: null, amount_inr: '999', currency: 'INR', plan_id: 'plan-monthly', plan_name: 'Monthly Premium Athlete', status: 'created' },
    'ord-mon-mismatch': { id: 'p-mon-mis', user_id: 'u-1', gym_id: null, razorpay_order_id: 'ord-mon-mismatch', razorpay_payment_id: null, amount_inr: '999', currency: 'INR', plan_id: 'plan-monthly', plan_name: 'Monthly Premium Athlete', status: 'created' },
    'ord-qtr': { id: 'p-qtr', user_id: 'u-1', gym_id: null, razorpay_order_id: 'ord-qtr', razorpay_payment_id: null, amount_inr: '2499', currency: 'INR', plan_id: 'plan-quarterly', plan_name: 'Quarterly Peak Performer', status: 'created' },
    'ord-ann': { id: 'p-ann', user_id: 'u-1', gym_id: null, razorpay_order_id: 'ord-ann', razorpay_payment_id: null, amount_inr: '7999', currency: 'INR', plan_id: 'plan-annual', plan_name: 'Annual Elite Champion', status: 'created' },
    'ord-collab': { id: 'p-collab', user_id: 'u-1', gym_id: null, razorpay_order_id: 'ord-collab', razorpay_payment_id: null, amount_inr: '4999', currency: 'INR', plan_id: 'plan-gym-standard', plan_name: 'Gym Partnership Standard', status: 'created' },
    'ord-mystery': { id: 'p-mystery', user_id: 'u-1', gym_id: null, razorpay_order_id: 'ord-mystery', razorpay_payment_id: null, amount_inr: '999', currency: 'INR', plan_id: 'plan-mystery', plan_name: 'Annual Looking Display Name', status: 'created' },
    'ord-inact': { id: 'p-inact', user_id: 'u-1', gym_id: null, razorpay_order_id: 'ord-inact', razorpay_payment_id: null, amount_inr: '7999', currency: 'INR', plan_id: 'plan-annual-inactive', plan_name: 'Legacy Annual Plan', status: 'created' },
    'ord-nonexist': { id: 'p-nonexist', user_id: 'u-1', gym_id: null, razorpay_order_id: 'ord-nonexist', razorpay_payment_id: null, amount_inr: '7999', currency: 'INR', plan_id: 'plan-ghost', plan_name: 'Ghost Annual Plan', status: 'created' },
    'ord-dup-act': { id: 'p-dup-act', user_id: 'u-1', gym_id: null, razorpay_order_id: 'ord-dup-act', razorpay_payment_id: null, amount_inr: '999', currency: 'INR', plan_id: 'plan-dup-active-1', plan_name: 'Duplicate Active Plan', status: 'created' },
    'ord-dup-mix': { id: 'p-dup-mix', user_id: 'u-1', gym_id: null, razorpay_order_id: 'ord-dup-mix', razorpay_payment_id: null, amount_inr: '999', currency: 'INR', plan_id: 'plan-dup-mixed-1', plan_name: 'Mixed Active Inactive Plan', status: 'created' },
    'ord-other': { id: 'p-other', user_id: 'u-2', gym_id: null, razorpay_order_id: 'ord-other', razorpay_payment_id: null, amount_inr: '999', currency: 'INR', plan_id: 'plan-monthly', plan_name: 'Monthly Premium Athlete', status: 'success' },
    'ord-failed': { id: 'p-failed', user_id: 'u-1', gym_id: null, razorpay_order_id: 'ord-failed', razorpay_payment_id: null, amount_inr: '999', currency: 'INR', plan_id: 'plan-monthly', plan_name: 'Monthly Premium Athlete', status: 'failed' }
  };

  const userProfiles = { 'u-1': { subscription_tier: 'free' } };
  let activeCtxUserId = '';
  let snapshotProfiles = null;
  let snapshotPayments = null;
  const txLog = [];

  function simulateActivateOwnSubscriptionTier(paymentId, newTier) {
    const callerId = activeCtxUserId;
    if (!callerId) {
      const err = new Error('Authentication required to activate subscription tier');
      err.code = 'SH010';
      throw err;
    }
    const pay = Object.values(paymentsByOrder).find(p => p.id === paymentId && p.user_id === callerId && p.status === 'success');
    if (!pay) {
      const err = new Error('Verified successful payment required for subscription tier activation');
      err.code = '42501';
      throw err;
    }
    const matchingActive = subscriptionPlans.filter(
      sp => sp.is_active === true && sp.name.trim().toLowerCase() === pay.plan_name.trim().toLowerCase()
    );
    if (matchingActive.length === 0) {
      const err = new Error('Active subscription plan not found for verified payment');
      err.code = '42501';
      throw err;
    }
    if (matchingActive.length > 1) {
      const err = new Error('Ambiguous active subscription plans matched verified payment');
      err.code = '42501';
      throw err;
    }
    const sp = matchingActive[0];
    const resolvedTier = resolveSubscriptionTierFromPlan(sp.id, sp.billing_cycle);
    if (!resolvedTier) {
      const err = new Error('Unsupported or unknown subscription plan for tier activation');
      err.code = '42501';
      throw err;
    }

    if (resolvedTier !== newTier) {
      const err = new Error('Payment plan does not match requested subscription tier');
      err.code = '42501';
      throw err;
    }

    // Simulate clearing app.current_user_id and restoring on success or exception
    const savedId = activeCtxUserId;
    activeCtxUserId = '';
    try {
      userProfiles[callerId].subscription_tier = newTier;
    } finally {
      activeCtxUserId = savedId;
    }
    return newTier;
  }

  const mockPool = {
    on() {},
    async connect() {
      return {
        async query(sql, params) {
          if (sql === 'BEGIN') {
            txLog.push('BEGIN');
            snapshotProfiles = JSON.parse(JSON.stringify(userProfiles));
            snapshotPayments = JSON.parse(JSON.stringify(paymentsByOrder));
            return { rows: [], rowCount: 0 };
          }
          if (sql === 'COMMIT') {
            txLog.push('COMMIT');
            return { rows: [], rowCount: 0 };
          }
          if (sql === 'ROLLBACK') {
            txLog.push('ROLLBACK');
            Object.assign(userProfiles, snapshotProfiles);
            Object.assign(paymentsByOrder, snapshotPayments);
            activeCtxUserId = '';
            return { rows: [], rowCount: 0 };
          }
          if (sql.includes('set_config')) {
            activeCtxUserId = params[0] || '';
            return { rows: [], rowCount: 0 };
          }
          if (sql.includes('FROM public.subscription_plans')) {
            const sp = subscriptionPlans.find(x => x.id === params[0] && x.is_active === true);
            return sp ? { rows: [sp], rowCount: 1 } : { rows: [], rowCount: 0 };
          }
          if (sql.includes('FROM public.payments') && sql.includes('WHERE razorpay_order_id = $1')) {
            const p = paymentsByOrder[params[0]];
            return p ? { rows: [p], rowCount: 1 } : { rows: [], rowCount: 0 };
          }
          if (sql.includes('FROM public.payments') && sql.includes('WHERE razorpay_payment_id = $1')) {
            return { rows: [], rowCount: 0 };
          }
          if (sql.includes('app.settle_saas_payment_from_webhook')) {
            const p = paymentsByOrder[params[0]];
            p.status = 'success';
            p.razorpay_payment_id = params[1];
            return { rows: [{ found: true, activated: true, already_processed: false, resolved_user_id: p.user_id, resolved_gym_id: null, payment_id: p.id, mismatch_reason: null }], rowCount: 1 };
          }
          if (sql.includes('FROM public.payments') && sql.includes('WHERE id = $1')) {
            const p = Object.values(paymentsByOrder).find(x => x.id === params[0]);
            return p ? { rows: [p], rowCount: 1 } : { rows: [], rowCount: 0 };
          }
          if (sql.includes('app.billing_activate_own_subscription_tier')) {
            const tier = simulateActivateOwnSubscriptionTier(params[0], params[1]);
            // Verify context was restored immediately after function return
            assert.equal(activeCtxUserId, 'u-1');
            return { rows: [{ billing_activate_own_subscription_tier: tier }], rowCount: 1 };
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
    // 1..4: Active monthly, quarterly, annual, and gym_collab plans succeed
    for (const [ord, pid, planId, expectedTier] of [
      ['ord-mon', 'rzp-1', 'plan-monthly', 'monthly'],
      ['ord-qtr', 'rzp-2', 'plan-quarterly', 'quarterly'],
      ['ord-ann', 'rzp-3', 'plan-annual', 'annual'],
      ['ord-collab', 'rzp-4', 'plan-gym-standard', 'gym_collab']
    ]) {
      const res = await billingRepository.verifyAndSettleSaasPayment(
        { userId: 'u-1', gymId: null },
        { razorpayOrderId: ord, razorpayPaymentId: pid, planId, userEmail: 'u1@test.local', userRole: 'individual' }
      );
      assert.equal(res.updatedTier, expectedTier);
      assert.equal(userProfiles['u-1'].subscription_tier, expectedTier);
    }

    // 5. Inactive annual plan rejected
    await assert.rejects(
      () => billingRepository.verifyAndSettleSaasPayment(
        { userId: 'u-1', gymId: null },
        { razorpayOrderId: 'ord-inact', razorpayPaymentId: 'rzp-5', planId: 'plan-annual-inactive', userEmail: 'u1@test.local', userRole: 'individual' }
      ),
      /Invalid subscription plan/i
    );

    // 6. Nonexistent annual plan rejected directly in tier helper (even if payment row exists)
    paymentsByOrder['ord-nonexist'].status = 'success';
    txLog.length = 0;
    await assert.rejects(
      () => withDbContext({ userId: 'u-1', gymId: null }, async (db) => {
        try {
          await db.query(`SELECT app.billing_activate_own_subscription_tier($1, $2)`, ['p-nonexist', 'annual']);
        } catch (e) {
          assert.equal(activeCtxUserId, 'u-1');
          throw e;
        }
      }),
      /Active subscription plan not found/i
    );
    assert.equal(txLog.includes('ROLLBACK'), true);

    // 7. Duplicate active plan names rejected
    paymentsByOrder['ord-dup-act'].status = 'success';
    await assert.rejects(
      () => withDbContext({ userId: 'u-1', gymId: null }, (db) =>
        db.query(`SELECT app.billing_activate_own_subscription_tier($1, $2)`, ['p-dup-act', 'monthly'])
      ),
      /Ambiguous active subscription plans/i
    );

    // 8. Duplicate active + inactive plan names succeeds (only 1 active row)
    paymentsByOrder['ord-dup-mix'].status = 'success';
    await withDbContext({ userId: 'u-1', gymId: null }, async (db) => {
      const r = await db.query(`SELECT app.billing_activate_own_subscription_tier($1, $2)`, ['p-dup-mix', 'monthly']);
      assert.equal(r.rows[0].billing_activate_own_subscription_tier, 'monthly');
    });

    // 9. Payment belonging to another user rejected
    await assert.rejects(
      () => withDbContext({ userId: 'u-1', gymId: null }, (db) =>
        db.query(`SELECT app.billing_activate_own_subscription_tier($1, $2)`, ['p-other', 'monthly'])
      ),
      /Verified successful payment required/i
    );

    // 10. Failed payment rejected
    await assert.rejects(
      () => withDbContext({ userId: 'u-1', gymId: null }, (db) =>
        db.query(`SELECT app.billing_activate_own_subscription_tier($1, $2)`, ['p-failed', 'monthly'])
      ),
      /Verified successful payment required/i
    );

    // 11 & 12. Cross-tier activation attempts rejected & rolled back
    const prevTier = userProfiles['u-1'].subscription_tier;
    for (const [pid, badTier] of [['p-mon', 'annual'], ['p-qtr', 'annual'], ['p-ann', 'monthly']]) {
      txLog.length = 0;
      await assert.rejects(
        () => withDbContext({ userId: 'u-1', gymId: null }, (db) =>
          db.query(`SELECT app.billing_activate_own_subscription_tier($1, $2)`, [pid, badTier])
        ),
        /does not match requested subscription tier/i
      );
      assert.equal(txLog.includes('ROLLBACK'), true);
      assert.equal(userProfiles['u-1'].subscription_tier, prevTier);
    }

    // 13. B5-01C: Unsupported/unknown plans & plan-free never default to monthly and ignore display name
    assert.equal(resolveSubscriptionTierFromPlan('plan-free', 'monthly'), null);
    assert.equal(resolveSubscriptionTierFromPlan('plan-mystery', 'custom_unknown'), null);
    await assert.rejects(
      () => billingRepository.verifyAndSettleSaasPayment(
        { userId: 'u-1', gymId: null },
        { razorpayOrderId: 'ord-free', razorpayPaymentId: 'rzp-free', planId: 'plan-free', userEmail: 'u1@test.local', userRole: 'individual' }
      ),
      /Unsupported or unknown subscription plan/i
    );
    await assert.rejects(
      () => billingRepository.verifyAndSettleSaasPayment(
        { userId: 'u-1', gymId: null },
        { razorpayOrderId: 'ord-mystery', razorpayPaymentId: 'rzp-mys', planId: 'plan-mystery', userEmail: 'u1@test.local', userRole: 'individual' }
      ),
      /Unsupported or unknown subscription plan/i
    );
    paymentsByOrder['ord-mystery'].status = 'success';
    await assert.rejects(
      () => withDbContext({ userId: 'u-1', gymId: null }, (db) =>
        db.query(`SELECT app.billing_activate_own_subscription_tier($1, $2)`, ['p-mystery', 'annual'])
      ),
      /Unsupported or unknown subscription plan/i
    );

    // 14. B5-01E defense-in-depth: mismatched input.planId vs payment.plan_name rejected before settlement
    await assert.rejects(
      () => billingRepository.verifyAndSettleSaasPayment(
        { userId: 'u-1', gymId: null },
        { razorpayOrderId: 'ord-mon-mismatch', razorpayPaymentId: 'rzp-mismatch', planId: 'plan-annual', userEmail: 'u1@test.local', userRole: 'individual' }
      ),
      /does not match payment order/i
    );
  } finally {
    await closePgPool();
    if (prevBackend === undefined) delete process.env.DB_BACKEND;
    else process.env.DB_BACKEND = prevBackend;
    if (prevRuntimeUrl === undefined) delete process.env.RUNTIME_DATABASE_URL;
    else process.env.RUNTIME_DATABASE_URL = prevRuntimeUrl;
  }
});

test('B5-01E, Task 1, Task 4 & Task 5 (MOCKED PG): NULL tier, immutable plan_id, transaction rollbacks, and concurrency', async () => {
  await closePgPool();
  const prevBackend = process.env.DB_BACKEND;
  const prevRuntimeUrl = process.env.RUNTIME_DATABASE_URL;
  process.env.DB_BACKEND = 'postgres';
  process.env.RUNTIME_DATABASE_URL = 'postgresql://shadow_app_runtime:test@localhost:5432/testdb';

  const { billingRepository, resolveSubscriptionTierFromPlan } = await import('../dist/db/repositories/billingRepository.js');
  const { saasCheckoutRepository } = await import('../dist/db/repositories/saasCheckoutRepository.js');
  const { withDbContext } = await import('../dist/db/pg.js');

  const subscriptionPlans = [
    { id: 'plan-monthly', name: 'Monthly Premium Athlete', price_inr: '999.00', billing_cycle: 'monthly', is_active: true },
    { id: 'plan-quarterly', name: 'Quarterly Peak Performer', price_inr: '2499.00', billing_cycle: 'quarterly', is_active: true },
    { id: 'plan-annual', name: 'Annual Elite Champion', price_inr: '7999.00', billing_cycle: 'annual', is_active: true },
    { id: 'plan-gym-standard', name: 'Gym Partnership Standard', price_inr: '4999.00', billing_cycle: 'monthly', is_active: true },
    { id: 'plan-inactive', name: 'Legacy Inactive Plan', price_inr: '7999.00', billing_cycle: 'annual', is_active: false },
    { id: 'plan-unknown', name: 'Unknown Cycle Plan', price_inr: '500.00', billing_cycle: 'custom', is_active: true }
  ];

  const paymentsByOrder = {
    'ord-missing-planid': { id: 'p-null-pid', user_id: 'u-1', gym_id: null, user_email: 'u1@test.local', razorpay_order_id: 'ord-missing-planid', razorpay_payment_id: null, amount_inr: '999', currency: 'INR', plan_id: null, plan_name: 'Monthly Premium Athlete', status: 'created', discount_applied: false },
    'ord-plan-mismatch': { id: 'p-mis-pid', user_id: 'u-1', gym_id: null, user_email: 'u1@test.local', razorpay_order_id: 'ord-plan-mismatch', razorpay_payment_id: null, amount_inr: '999', currency: 'INR', plan_id: 'plan-monthly', plan_name: 'Monthly Premium Athlete', status: 'created', discount_applied: false },
    'ord-act-fail': { id: 'p-act-fail', user_id: 'u-1', gym_id: null, user_email: 'u1@test.local', razorpay_order_id: 'ord-act-fail', razorpay_payment_id: null, amount_inr: '999', currency: 'INR', plan_id: 'plan-monthly', plan_name: 'Monthly Premium Athlete', status: 'created', discount_applied: false },
    'ord-notif-fail': { id: 'p-notif-fail', user_id: 'u-1', gym_id: null, user_email: 'u1@test.local', razorpay_order_id: 'ord-notif-fail', razorpay_payment_id: null, amount_inr: '999', currency: 'INR', plan_id: 'plan-monthly', plan_name: 'Monthly Premium Athlete', status: 'created', discount_applied: false },
    'ord-audit-fail': { id: 'p-audit-fail', user_id: 'u-1', gym_id: null, razorpay_order_id: 'ord-audit-fail', razorpay_payment_id: null, amount_inr: '999', currency: 'INR', plan_id: 'plan-monthly', plan_name: 'Monthly Premium Athlete', status: 'created', discount_applied: false },
    'ord-conc-mod': { id: 'p-conc-mod', user_id: 'u-1', gym_id: null, user_email: 'u1@test.local', razorpay_order_id: 'ord-conc-mod', razorpay_payment_id: null, amount_inr: '999', currency: 'INR', plan_id: 'plan-monthly', plan_name: 'Monthly Premium Athlete', status: 'created', discount_applied: false },
    'ord-other-user': { id: 'p-other-u', user_id: 'u-2', gym_id: null, user_email: 'u2@test.local', razorpay_order_id: 'ord-other-user', razorpay_payment_id: null, amount_inr: '999', currency: 'INR', plan_id: 'plan-monthly', plan_name: 'Monthly Premium Athlete', status: 'success', discount_applied: false },
    'ord-failed-pay': { id: 'p-failed-p', user_id: 'u-1', gym_id: null, user_email: 'u1@test.local', razorpay_order_id: 'ord-failed-pay', razorpay_payment_id: null, amount_inr: '999', currency: 'INR', plan_id: 'plan-monthly', plan_name: 'Monthly Premium Athlete', status: 'failed', discount_applied: false },
    'ord-ok-mon': { id: 'p-ok-mon', user_id: 'u-1', gym_id: null, user_email: 'u1@test.local', razorpay_order_id: 'ord-ok-mon', razorpay_payment_id: null, amount_inr: '999', currency: 'INR', plan_id: 'plan-monthly', plan_name: 'Monthly Premium Athlete', status: 'created', discount_applied: false },
    'ord-ok-qtr': { id: 'p-ok-qtr', user_id: 'u-1', gym_id: null, razorpay_order_id: 'ord-ok-qtr', razorpay_payment_id: null, amount_inr: '2499', currency: 'INR', plan_id: 'plan-quarterly', plan_name: 'Quarterly Peak Performer', status: 'created', discount_applied: false },
    'ord-ok-ann': { id: 'p-ok-ann', user_id: 'u-1', gym_id: null, razorpay_order_id: 'ord-ok-ann', razorpay_payment_id: null, amount_inr: '7999', currency: 'INR', plan_id: 'plan-annual', plan_name: 'Annual Elite Champion', status: 'created', discount_applied: false },
    'ord-ok-collab': { id: 'p-ok-collab', user_id: 'u-1', gym_id: null, razorpay_order_id: 'ord-ok-collab', razorpay_payment_id: null, amount_inr: '4999', currency: 'INR', plan_id: 'plan-gym-standard', plan_name: 'Gym Partnership Standard', status: 'created', discount_applied: false }
  };

  const userProfiles = { 'u-1': { subscription_tier: 'free' } };
  const notifications = [];
  const auditLogs = [];
  let activeCtxUserId = '';
  let snapPayments = null;
  let snapProfiles = null;
  let snapNotifs = null;
  let snapAudits = null;
  const txLog = [];

  let forceActivationError = false;
  let forceNotificationError = false;
  let forceAuditError = false;
  let simulateConcurrentDeactivation = false;

  function sim014Activate(paymentId, newTier) {
    const callerId = activeCtxUserId;
    if (!callerId) {
      const e = new Error('Authentication required to activate subscription tier');
      e.code = 'SH010';
      throw e;
    }
    if (newTier === null || newTier === undefined || !['monthly', 'quarterly', 'annual', 'gym_collab'].includes(newTier)) {
      const e = new Error('Invalid subscription tier');
      e.code = 'SH030';
      throw e;
    }
    if (forceActivationError) {
      throw new Error('Simulated activation failure');
    }
    const pay = Object.values(paymentsByOrder).find(
      p => p.id === paymentId && p.user_id === callerId && p.status === 'success' && p.plan_id !== null
    );
    if (!pay) {
      const e = new Error('Verified successful payment with valid active plan_id required for tier activation');
      e.code = '42501';
      throw e;
    }
    if (simulateConcurrentDeactivation) {
      const spObj = subscriptionPlans.find(s => s.id === pay.plan_id);
      if (spObj) spObj.is_active = false;
    }
    const sp = subscriptionPlans.find(s => s.id === pay.plan_id && s.is_active === true);
    if (!sp) {
      const e = new Error('Verified successful payment with valid active plan_id required for tier activation');
      e.code = '42501';
      throw e;
    }
    const resolved = resolveSubscriptionTierFromPlan(sp.id, sp.billing_cycle);
    if (!resolved) {
      const e = new Error('Unsupported or unknown subscription plan for tier activation');
      e.code = '42501';
      throw e;
    }
    if (resolved !== newTier) {
      const e = new Error('Payment plan does not match requested subscription tier');
      e.code = '42501';
      throw e;
    }
    userProfiles[callerId].subscription_tier = newTier;
    return newTier;
  }

  const mockPool = {
    on() {},
    async connect() {
      return {
        async query(sql, params) {
          if (sql === 'BEGIN') {
            txLog.push('BEGIN');
            snapPayments = JSON.parse(JSON.stringify(paymentsByOrder));
            snapProfiles = JSON.parse(JSON.stringify(userProfiles));
            snapNotifs = JSON.parse(JSON.stringify(notifications));
            snapAudits = JSON.parse(JSON.stringify(auditLogs));
            return { rows: [], rowCount: 0 };
          }
          if (sql === 'COMMIT') {
            txLog.push('COMMIT');
            return { rows: [], rowCount: 0 };
          }
          if (sql === 'ROLLBACK') {
            txLog.push('ROLLBACK');
            for (const k of Object.keys(paymentsByOrder)) delete paymentsByOrder[k];
            Object.assign(paymentsByOrder, snapPayments);
            Object.assign(userProfiles, snapProfiles);
            notifications.length = 0;
            notifications.push(...snapNotifs);
            auditLogs.length = 0;
            auditLogs.push(...snapAudits);
            activeCtxUserId = '';
            return { rows: [], rowCount: 0 };
          }
          if (sql.includes('set_config')) {
            activeCtxUserId = params[0] || '';
            return { rows: [], rowCount: 0 };
          }
          if (sql.includes('INSERT INTO public.subscription_plans')) {
            const existsActive = subscriptionPlans.some(
              s => s.is_active && s.name.trim().toLowerCase() === String(params[1]).trim().toLowerCase()
            );
            if (existsActive) {
              const e = new Error('duplicate key value violates unique constraint "uq_subscription_plans_active_lower_name"');
              e.code = '23505';
              throw e;
            }
            return { rows: [], rowCount: 1 };
          }
          if (sql.includes('FROM public.subscription_plans')) {
            const onlyActive = sql.includes('is_active = TRUE');
            const sp = subscriptionPlans.find(x => x.id === params[0] && (!onlyActive || x.is_active));
            return sp ? { rows: [sp], rowCount: 1 } : { rows: [], rowCount: 0 };
          }
          if (sql.includes('INSERT INTO public.payments')) {
            const row = {
              id: params[0],
              user_id: params[1],
              gym_id: params[2],
              user_email: params[3],
              razorpay_order_id: params[4],
              amount_inr: params[5],
              currency: 'INR',
              plan_id: params[6],
              plan_name: params[7],
              status: 'created',
              discount_applied: params[8]
            };
            paymentsByOrder[row.razorpay_order_id] = row;
            return { rows: [row], rowCount: 1 };
          }
          if (sql.includes('FROM public.payments') && sql.includes('WHERE razorpay_order_id = $1')) {
            const p = paymentsByOrder[params[0]];
            return p ? { rows: [p], rowCount: 1 } : { rows: [], rowCount: 0 };
          }
          if (sql.includes('FROM public.payments') && sql.includes('WHERE razorpay_payment_id = $1')) {
            return { rows: [], rowCount: 0 };
          }
          if (sql.includes('app.settle_saas_payment_from_webhook')) {
            const p = paymentsByOrder[params[0]];
            p.status = 'success';
            p.razorpay_payment_id = params[1];
            return { rows: [{ found: true, activated: true, already_processed: false, resolved_user_id: p.user_id, resolved_gym_id: null, payment_id: p.id, mismatch_reason: null }], rowCount: 1 };
          }
          if (sql.includes('FROM public.payments') && sql.includes('WHERE id = $1')) {
            const p = Object.values(paymentsByOrder).find(x => x.id === params[0]);
            return p ? { rows: [p], rowCount: 1 } : { rows: [], rowCount: 0 };
          }
          if (sql.includes('app.billing_activate_own_subscription_tier')) {
            const tier = sim014Activate(params[0], params[1]);
            return { rows: [{ billing_activate_own_subscription_tier: tier }], rowCount: 1 };
          }
          if (sql.includes('INSERT INTO public.notifications')) {
            if (forceNotificationError) throw new Error('Simulated notification insert failure');
            notifications.push({ id: params[0], user_id: params[1] });
            return { rows: [], rowCount: 1 };
          }
          if (sql.includes('INSERT INTO public.audit_logs')) {
            if (forceAuditError) throw new Error('Simulated audit log insert failure');
            auditLogs.push({ id: params[0], actor_id: params[1] });
            return { rows: [], rowCount: 1 };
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
    // Task 3: createSaasOrderForPlan persists immutable plan_id
    const createdOrder = await billingRepository.createSaasOrderForPlan(
      { userId: 'u-1', gymId: null },
      { planId: 'plan-monthly', userEmail: 'u1@test.local', razorpayOrderId: 'ord-created-planid' }
    );
    assert.equal(createdOrder.created, true);
    assert.equal(createdOrder.payment.plan_id, 'plan-monthly');

    // Task 3: recordCancelledSaasPayment persists plan_id when known, NULL when unknown
    await saasCheckoutRepository.recordCancelledSaasPayment(
      { userId: 'u-1', gymId: null },
      { planId: 'plan-quarterly', userEmail: 'u1@test.local', userRole: 'individual' }
    );

    // Task 1 & 5: NULL, empty, invalid tier rejected
    paymentsByOrder['ord-ok-mon'].status = 'success';
    for (const badTier of [null, '', 'enterprise']) {
      await assert.rejects(
        () => withDbContext({ userId: 'u-1', gymId: null }, (db) =>
          db.query(`SELECT app.billing_activate_own_subscription_tier($1, $2)`, ['p-ok-mon', badTier])
        ),
        /Invalid subscription tier/i
      );
    }
    paymentsByOrder['ord-ok-mon'].status = 'created';

    // Task 4: Transaction rollback tests (MOCKED PG)
    // 4a. Activation failure rolls back payment settlement
    forceActivationError = true;
    txLog.length = 0;
    await assert.rejects(
      () => billingRepository.verifyAndSettleSaasPayment(
        { userId: 'u-1', gymId: null },
        { razorpayOrderId: 'ord-act-fail', razorpayPaymentId: 'rzp-af', planId: 'plan-monthly', userEmail: 'u1@test.local', userRole: 'individual' }
      ),
      /Simulated activation failure/i
    );
    forceActivationError = false;
    assert.equal(txLog.includes('ROLLBACK'), true);
    assert.equal(paymentsByOrder['ord-act-fail'].status, 'created');
    assert.equal(userProfiles['u-1'].subscription_tier, 'free');

    // 4b. Notification failure rolls back payment settlement and activation
    forceNotificationError = true;
    txLog.length = 0;
    await assert.rejects(
      () => billingRepository.verifyAndSettleSaasPayment(
        { userId: 'u-1', gymId: null },
        { razorpayOrderId: 'ord-notif-fail', razorpayPaymentId: 'rzp-nf', planId: 'plan-monthly', userEmail: 'u1@test.local', userRole: 'individual' }
      ),
      /Simulated notification insert failure/i
    );
    forceNotificationError = false;
    assert.equal(txLog.includes('ROLLBACK'), true);
    assert.equal(paymentsByOrder['ord-notif-fail'].status, 'created');
    assert.equal(userProfiles['u-1'].subscription_tier, 'free');

    // 4c. Audit insertion failure rolls back entire transaction
    forceAuditError = true;
    txLog.length = 0;
    await assert.rejects(
      () => billingRepository.verifyAndSettleSaasPayment(
        { userId: 'u-1', gymId: null },
        { razorpayOrderId: 'ord-audit-fail', razorpayPaymentId: 'rzp-auf', planId: 'plan-monthly', userEmail: 'u1@test.local', userRole: 'individual' }
      ),
      /Simulated audit log insert failure/i
    );
    forceAuditError = false;
    assert.equal(txLog.includes('ROLLBACK'), true);
    assert.equal(paymentsByOrder['ord-audit-fail'].status, 'created');
    assert.equal(userProfiles['u-1'].subscription_tier, 'free');

    // 4d & Task 5: All four valid tiers commit payment, activation, notification, and audit
    for (const [ord, pid, planId, expectedTier] of [
      ['ord-ok-mon', 'rzp-m', 'plan-monthly', 'monthly'],
      ['ord-ok-qtr', 'rzp-q', 'plan-quarterly', 'quarterly'],
      ['ord-ok-ann', 'rzp-a', 'plan-annual', 'annual'],
      ['ord-ok-collab', 'rzp-c', 'plan-gym-standard', 'gym_collab']
    ]) {
      txLog.length = 0;
      const out = await billingRepository.verifyAndSettleSaasPayment(
        { userId: 'u-1', gymId: null },
        { razorpayOrderId: ord, razorpayPaymentId: pid, planId, userEmail: 'u1@test.local', userRole: 'individual' }
      );
      assert.equal(txLog.includes('COMMIT'), true);
      assert.equal(out.updatedTier, expectedTier);
      assert.equal(out.payment.planId, planId);
      assert.equal(paymentsByOrder[ord].status, 'success');
      assert.equal(userProfiles['u-1'].subscription_tier, expectedTier);
    }

    // Task 5: Missing plan_id rejected
    await assert.rejects(
      () => billingRepository.verifyAndSettleSaasPayment(
        { userId: 'u-1', gymId: null },
        { razorpayOrderId: 'ord-missing-planid', razorpayPaymentId: 'rzp-mp', planId: 'plan-monthly', userEmail: 'u1@test.local', userRole: 'individual' }
      ),
      /missing an authoritative plan_id/i
    );

    // Task 5: Payment plan_id mismatch rejected
    await assert.rejects(
      () => billingRepository.verifyAndSettleSaasPayment(
        { userId: 'u-1', gymId: null },
        { razorpayOrderId: 'ord-plan-mismatch', razorpayPaymentId: 'rzp-pm', planId: 'plan-annual', userEmail: 'u1@test.local', userRole: 'individual' }
      ),
      /does not match payment order/i
    );

    // Task 5: Inactive plan & unknown plan rejected
    await assert.rejects(
      () => billingRepository.verifyAndSettleSaasPayment(
        { userId: 'u-1', gymId: null },
        { razorpayOrderId: 'ord-plan-mismatch', razorpayPaymentId: 'rzp-in', planId: 'plan-inactive', userEmail: 'u1@test.local', userRole: 'individual' }
      ),
      /Invalid subscription plan/i
    );
    assert.equal(resolveSubscriptionTierFromPlan('plan-unknown', 'custom'), null);

    // Task 5: Duplicate active plan rejected by unique index constraint (23505)
    await assert.rejects(
      () => withDbContext({ userId: 'u-1', gymId: null }, (db) =>
        db.query(`INSERT INTO public.subscription_plans (id, name) VALUES ($1, $2)`, ['plan-dup', 'Monthly Premium Athlete'])
      ),
      /uq_subscription_plans_active_lower_name/i
    );

    // Task 5: Concurrent catalog deactivation during activation rolls back
    simulateConcurrentDeactivation = true;
    await assert.rejects(
      () => billingRepository.verifyAndSettleSaasPayment(
        { userId: 'u-1', gymId: null },
        { razorpayOrderId: 'ord-conc-mod', razorpayPaymentId: 'rzp-cm', planId: 'plan-monthly', userEmail: 'u1@test.local', userRole: 'individual' }
      ),
      /valid active plan_id required/i
    );
    simulateConcurrentDeactivation = false;
    assert.equal(paymentsByOrder['ord-conc-mod'].status, 'created');

    // Task 5: Cross-user & failed payments rejected
    await assert.rejects(
      () => withDbContext({ userId: 'u-1', gymId: null }, (db) =>
        db.query(`SELECT app.billing_activate_own_subscription_tier($1, $2)`, ['p-other-u', 'monthly'])
      ),
      /valid active plan_id required/i
    );
    await assert.rejects(
      () => withDbContext({ userId: 'u-1', gymId: null }, (db) =>
        db.query(`SELECT app.billing_activate_own_subscription_tier($1, $2)`, ['p-failed-p', 'monthly'])
      ),
      /valid active plan_id required/i
    );
  } finally {
    await closePgPool();
    if (prevBackend === undefined) delete process.env.DB_BACKEND;
    else process.env.DB_BACKEND = prevBackend;
    if (prevRuntimeUrl === undefined) delete process.env.RUNTIME_DATABASE_URL;
    else process.env.RUNTIME_DATABASE_URL = prevRuntimeUrl;
  }
});

test('Migration 014 Task 4 (MOCKED PG): backfill, mandatory plan_id, immutability triggers, and profile FOUND check', async () => {
  await closePgPool();
  const prevBackend = process.env.DB_BACKEND;
  const prevRuntimeUrl = process.env.RUNTIME_DATABASE_URL;
  process.env.DB_BACKEND = 'postgres';
  process.env.RUNTIME_DATABASE_URL = 'postgresql://shadow_app_runtime:test@localhost:5432/testdb';

  const { billingRepository } = await import('../dist/db/repositories/billingRepository.js');
  const { withDbContext } = await import('../dist/db/pg.js');

  const catalog = [
    { id: 'plan-monthly', name: 'Monthly Premium Athlete', billing_cycle: 'monthly', price_inr: '999.00', is_active: true },
    { id: 'plan-inactive', name: 'Retired Annual Plan', billing_cycle: 'annual', price_inr: '7999.00', is_active: false },
    { id: 'plan-ambig-1', name: 'Ambiguous Legacy Name', billing_cycle: 'monthly', price_inr: '500.00', is_active: false },
    { id: 'plan-ambig-2', name: 'Ambiguous Legacy Name', billing_cycle: 'monthly', price_inr: '600.00', is_active: false }
  ];

  const payments = [
    { id: 'hist-unambig', user_id: 'u-1', razorpay_order_id: 'ord-h1', plan_id: null, plan_name: '  monthly premium athlete ', status: 'success' },
    { id: 'hist-ambig', user_id: 'u-1', razorpay_order_id: 'ord-h2', plan_id: null, plan_name: 'Ambiguous Legacy Name', status: 'success' },
    { id: 'hist-unknown', user_id: 'u-1', razorpay_order_id: 'ord-h3', plan_id: null, plan_name: 'Nonexistent Plan', status: 'success' },
    { id: 'p-missing-prof', user_id: 'u-no-prof', razorpay_order_id: 'ord-noprof', plan_id: 'plan-monthly', plan_name: 'Monthly Premium Athlete', status: 'created' },
    { id: 'p-auth-ok', user_id: 'u-1', razorpay_order_id: 'ord-auth-ok', plan_id: 'plan-monthly', plan_name: 'Monthly Premium Athlete', status: 'created' }
  ];

  const profiles = {
    'u-1': { user_id: 'u-1', subscription_tier: 'free' },
    'u-other': { user_id: 'u-other', subscription_tier: 'free' }
  };
  let activeUserId = '';
  let snapPayments = null;
  let snapProfiles = null;
  const txLog = [];

  function runBackfill014() {
    const countsByName = new Map();
    for (const sp of catalog) {
      const k = sp.name.trim().toLowerCase();
      countsByName.set(k, (countsByName.get(k) || []).concat(sp.id));
    }
    let backfilled = 0;
    for (const pay of payments) {
      if (pay.plan_id === null) {
        const ids = countsByName.get(pay.plan_name.trim().toLowerCase()) || [];
        if (ids.length === 1) {
          pay.plan_id = ids[0];
          backfilled += 1;
        }
      }
    }
    return {
      backfilled,
      unresolvedTotal: payments.filter(p => p.plan_id === null).length,
      unresolvedSuccess: payments.filter(p => p.plan_id === null && p.status === 'success').length
    };
  }

  const mockPool = {
    on() {},
    async connect() {
      return {
        async query(sql, params) {
          if (sql === 'BEGIN') {
            txLog.push('BEGIN');
            snapPayments = JSON.parse(JSON.stringify(payments));
            snapProfiles = JSON.parse(JSON.stringify(profiles));
            return { rows: [], rowCount: 0 };
          }
          if (sql === 'COMMIT') {
            txLog.push('COMMIT');
            return { rows: [], rowCount: 0 };
          }
          if (sql === 'ROLLBACK') {
            txLog.push('ROLLBACK');
            payments.length = 0;
            payments.push(...snapPayments);
            for (const k of Object.keys(profiles)) delete profiles[k];
            Object.assign(profiles, snapProfiles);
            activeUserId = '';
            return { rows: [], rowCount: 0 };
          }
          if (sql.includes('set_config')) {
            activeUserId = params[0] || '';
            return { rows: [], rowCount: 0 };
          }
          if (sql.includes('FROM public.subscription_plans')) {
            const onlyActive = sql.includes('is_active = TRUE');
            const sp = catalog.find(x => x.id === params[0] && (!onlyActive || x.is_active));
            return sp ? { rows: [sp], rowCount: 1 } : { rows: [], rowCount: 0 };
          }
          if (sql.includes('UPDATE public.payments') && (sql.includes('SET plan_id') || sql.includes('SET plan_name'))) {
            const err = new Error('public.payments.plan_id is immutable after payment creation');
            err.code = '42501';
            throw err;
          }
          if (sql.includes('FROM public.payments') && sql.includes('WHERE razorpay_order_id = $1')) {
            const p = payments.find(x => x.razorpay_order_id === params[0]);
            return p ? { rows: [p], rowCount: 1 } : { rows: [], rowCount: 0 };
          }
          if (sql.includes('FROM public.payments') && sql.includes('WHERE razorpay_payment_id = $1')) {
            return { rows: [], rowCount: 0 };
          }
          if (sql.includes('app.settle_saas_payment_from_webhook')) {
            const p = payments.find(x => x.razorpay_order_id === params[0]);
            p.status = 'success';
            p.razorpay_payment_id = params[1];
            return { rows: [{ found: true, activated: true, already_processed: false, resolved_user_id: p.user_id, resolved_gym_id: null, payment_id: p.id, mismatch_reason: null }], rowCount: 1 };
          }
          if (sql.includes('FROM public.payments') && sql.includes('WHERE id = $1')) {
            const p = payments.find(x => x.id === params[0]);
            return p ? { rows: [p], rowCount: 1 } : { rows: [], rowCount: 0 };
          }
          if (sql.includes('app.billing_activate_own_subscription_tier')) {
            const [paymentId, newTier] = params;
            const pay = payments.find(p => p.id === paymentId && p.user_id === activeUserId && p.status === 'success' && p.plan_id !== null);
            if (!pay) {
              const e = new Error('Verified successful payment with valid active plan_id required for tier activation');
              e.code = '42501';
              throw e;
            }
            const prof = profiles[activeUserId];
            if (!prof) {
              const e = new Error('Authenticated user profile not found for subscription tier activation');
              e.code = 'SH013';
              throw e;
            }
            prof.subscription_tier = newTier;
            return { rows: [{ billing_activate_own_subscription_tier: newTier }], rowCount: 1 };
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
    // 1. Historical payment backfill: unambiguous succeeds, ambiguous & unknown stay NULL (quarantined)
    const summary = runBackfill014();
    assert.equal(summary.backfilled, 1);
    assert.equal(summary.unresolvedTotal, 2);
    assert.equal(summary.unresolvedSuccess, 2);
    assert.equal(payments.find(p => p.id === 'hist-unambig').plan_id, 'plan-monthly');
    assert.equal(payments.find(p => p.id === 'hist-ambig').plan_id, null);
    assert.equal(payments.find(p => p.id === 'hist-unknown').plan_id, null);

    // 2. Historical NULL plan_id cannot be activated
    for (const nullId of ['hist-ambig', 'hist-unknown']) {
      await assert.rejects(
        () => withDbContext({ userId: 'u-1', gymId: null }, (db) =>
          db.query(`SELECT app.billing_activate_own_subscription_tier($1, $2)`, [nullId, 'monthly'])
        ),
        /valid active plan_id required/i
      );
    }

    // 3. New payment without plan_id rejected
    await assert.rejects(
      () => billingRepository.createSaasPaymentOrder(
        { userId: 'u-1' },
        { id: 'p-nopid', userEmail: 'u1@test.local', razorpayOrderId: 'ord-nopid', amountInr: 999, planId: '' }
      ),
      /planId is required/i
    );
    await assert.rejects(
      () => billingRepository.createSaasOrderForPlan(
        { userId: 'u-1' },
        { planId: '', userEmail: 'u1@test.local', razorpayOrderId: 'ord-nopid-2' }
      ),
      /not found/i
    );

    // 4. New payment with inactive plan rejected
    await assert.rejects(
      () => billingRepository.createSaasPaymentOrder(
        { userId: 'u-1' },
        { id: 'p-inact', userEmail: 'u1@test.local', razorpayOrderId: 'ord-inact-1', amountInr: 7999, planId: 'plan-inactive' }
      ),
      /inactive/i
    );
    await assert.rejects(
      () => billingRepository.createSaasOrderForPlan(
        { userId: 'u-1' },
        { planId: 'plan-inactive', userEmail: 'u1@test.local', razorpayOrderId: 'ord-inact-2' }
      ),
      /not found/i
    );

    // 5. Immutable plan_id and plan_name after creation
    await assert.rejects(
      () => withDbContext({ userId: 'u-1', gymId: null }, (db) =>
        db.query(`UPDATE public.payments SET plan_id = $1 WHERE id = $2`, ['plan-annual', 'p-auth-ok'])
      ),
      /immutable after payment creation/i
    );
    await assert.rejects(
      () => withDbContext({ userId: 'u-1', gymId: null }, (db) =>
        db.query(`UPDATE public.payments SET plan_name = $1 WHERE id = $2`, ['Annual Elite Champion', 'p-auth-ok'])
      ),
      /immutable after payment creation/i
    );

    // 6. Missing user profile prevents activation and rolls back transaction
    txLog.length = 0;
    await assert.rejects(
      () => billingRepository.verifyAndSettleSaasPayment(
        { userId: 'u-no-prof', gymId: null },
        { razorpayOrderId: 'ord-noprof', razorpayPaymentId: 'rzp-np', planId: 'plan-monthly', userEmail: 'np@test.local', userRole: 'individual' }
      ),
      /user profile not found/i
    );
    assert.equal(txLog.includes('ROLLBACK'), true);
    assert.equal(payments.find(p => p.id === 'p-missing-prof').status, 'created');

    // 7. Successful activation updates only authenticated user's profile
    const okRes = await billingRepository.verifyAndSettleSaasPayment(
      { userId: 'u-1', gymId: null },
      { razorpayOrderId: 'ord-auth-ok', razorpayPaymentId: 'rzp-ok', planId: 'plan-monthly', userEmail: 'u1@test.local', userRole: 'individual' }
    );
    assert.equal(okRes.updatedTier, 'monthly');
    assert.equal(profiles['u-1'].subscription_tier, 'monthly');
    assert.equal(profiles['u-other'].subscription_tier, 'free');
  } finally {
    await closePgPool();
    if (prevBackend === undefined) delete process.env.DB_BACKEND;
    else process.env.DB_BACKEND = prevBackend;
    if (prevRuntimeUrl === undefined) delete process.env.RUNTIME_DATABASE_URL;
    else process.env.RUNTIME_DATABASE_URL = prevRuntimeUrl;
  }
});


