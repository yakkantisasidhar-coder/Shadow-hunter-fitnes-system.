import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import express from 'express';
import http from 'node:http';
import jwt from 'jsonwebtoken';

const TEST_JWT_SECRET = 'test_jwt_secret_for_gym_owner_payments_2026_key';
process.env.JWT_SECRET = TEST_JWT_SECRET;
process.env.NODE_ENV = 'test';

const { initPgPool, closePgPool } = await import('../dist/db/pg.js');
const { dbStore } = await import('../dist/db/store.js');
const { gymsRouter } = await import('../dist/routes/gyms.js');
const { adminRouter } = await import('../dist/routes/admin.js');
const { subscriptionsRouter } = await import('../dist/routes/subscriptions.js');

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

test('GYM-PAY-MGMT-1 (JSON): Gym Owner can create/edit/toggle plans with price audit, view payment-management, update settings, and cross-gym/member access is 403', async () => {
  await closePgPool();
  process.env.DB_BACKEND = 'json';
  const prevSec = process.env.RAZORPAY_KEY_SECRET;
  process.env.RAZORPAY_KEY_SECRET = 'test_rzp_secret_gym_flow';

  const data = dbStore.getData();
  const ownerAId = `owner-a-${Date.now()}`;
  const memberAId = `member-a-${Date.now()}`;

  data.users.push(
    { id: ownerAId, shId: '1111222233', email: `${ownerAId}@test.local`, passwordHash: 'x', role: 'gym_owner', isVerified: true, createdAt: new Date().toISOString() },
    { id: memberAId, shId: '4444555566', email: `${memberAId}@test.local`, passwordHash: 'x', role: 'gym_member', isVerified: true, createdAt: new Date().toISOString() }
  );
  dbStore.setUserProfile(ownerAId, {
    id: ownerAId,
    shId: '1111222233',
    email: `${ownerAId}@test.local`,
    fullName: 'Owner A',
    role: 'gym_owner',
    gymId: 'gym-apex-1',
    gymStatus: 'approved',
    subscriptionTier: 'free',
    gymAccess: {
      'gym-apex-1': {
        gymId: 'gym-apex-1',
        role: 'gym_owner',
        status: 'active',
        permissions: ['manage_memberships', 'record_payments', 'view_financial_reports'],
        grantedAt: new Date().toISOString()
      }
    },
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString()
  });
  dbStore.setUserProfile(memberAId, {
    id: memberAId,
    shId: '4444555566',
    email: `${memberAId}@test.local`,
    fullName: 'Member A',
    role: 'gym_member',
    gymId: 'gym-apex-1',
    gymStatus: 'approved',
    subscriptionTier: 'free',
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString()
  });

  const ownerToken = jwt.sign({ id: ownerAId, email: `${ownerAId}@test.local`, role: 'gym_owner', tokenVersion: 1 }, TEST_JWT_SECRET);
  const memberToken = jwt.sign({ id: memberAId, email: `${memberAId}@test.local`, role: 'gym_member', tokenVersion: 1 }, TEST_JWT_SECRET);

  const app = express();
  app.use(express.json());
  app.use('/api/gyms', gymsRouter);

  try {
    await withServer(app, async (baseUrl) => {
      // 1. Owner A creates plan in Gym A
      const createRes = await fetch(`${baseUrl}/api/gyms/gym-apex-1/plans`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${ownerToken}` },
        body: JSON.stringify({ name: 'Test Pro Plan', monthlyFee: 1500, billingCycle: 'quarterly', durationMonths: 3 })
      });
      assert.equal(createRes.status, 201);
      const { plan } = await createRes.json();
      assert.equal(plan.monthlyFee, 1500);
      assert.equal(plan.billingCycle, 'quarterly');

      // 2. Owner A updates fee -> audit log records oldPrice and newPrice
      const updRes = await fetch(`${baseUrl}/api/gyms/gym-apex-1/plans/${plan.id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${ownerToken}` },
        body: JSON.stringify({ monthlyFee: 1800, isActive: true })
      });
      assert.equal(updRes.status, 200);
      const updated = (await updRes.json()).plan;
      assert.equal(updated.monthlyFee, 1800);
      const priceAudit = (dbStore.getData().auditLogs || []).find(
        (l) => l.targetId === plan.id && l.action === 'GYM_PLAN_PRICE_CHANGED'
      );
      assert.ok(priceAudit, 'Expected GYM_PLAN_PRICE_CHANGED audit log');
      assert.match(priceAudit.details, /oldPrice=₹1500/);
      assert.match(priceAudit.details, /newPrice=₹1800/);

      // 3. Cross-gym isolation: Owner A accessing another gym -> 403
      const crossGymRes = await fetch(`${baseUrl}/api/gyms/gym-other-999/payment-management`, {
        headers: { Authorization: `Bearer ${ownerToken}` }
      });
      assert.equal(crossGymRes.status, 403);

      // 4. Ordinary member blocked from creating/editing plans or viewing payment-management -> 403
      const memberPlanRes = await fetch(`${baseUrl}/api/gyms/gym-apex-1/plans`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${memberToken}` },
        body: JSON.stringify({ name: 'Hack Plan', monthlyFee: 1 })
      });
      assert.equal(memberPlanRes.status, 403);
      const memberMgmtRes = await fetch(`${baseUrl}/api/gyms/gym-apex-1/payment-management`, {
        headers: { Authorization: `Bearer ${memberToken}` }
      });
      assert.equal(memberMgmtRes.status, 403);

      // 5. Gym Owner views payment-management & updates renewal settings
      const mgmtRes = await fetch(`${baseUrl}/api/gyms/gym-apex-1/payment-management`, {
        headers: { Authorization: `Bearer ${ownerToken}` }
      });
      assert.equal(mgmtRes.status, 200);
      const mgmt = await mgmtRes.json();
      assert.ok(mgmt.overview);
      assert.ok(Array.isArray(mgmt.plans));
      assert.ok(Array.isArray(mgmt.transactions));

      const setRes = await fetch(`${baseUrl}/api/gyms/gym-apex-1/payment-settings`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${ownerToken}` },
        body: JSON.stringify({ autoRenewalReminderDays: 7, gracePeriodDays: 4, allowOnlineRazorpay: true })
      });
      assert.equal(setRes.status, 200);
      assert.equal((await setRes.json()).settings.autoRenewalReminderDays, 7);

      // 6. Member gym plan Razorpay checkout order + signature verification + duplicate protection
      const ordRes = await fetch(`${baseUrl}/api/gyms/gym-apex-1/plans/${plan.id}/create-order`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${memberToken}` }
      });
      assert.equal(ordRes.status, 200);
      const ord = await ordRes.json();
      assert.equal(ord.amountInr, 1800);

      const testRzpPayId = `pay_gym_${Date.now()}`;
      const badVer = await fetch(`${baseUrl}/api/gyms/gym-apex-1/plans/${plan.id}/verify-payment`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${memberToken}` },
        body: JSON.stringify({ razorpay_order_id: ord.orderId, razorpay_payment_id: testRzpPayId, razorpay_signature: 'bad_sig' })
      });
      assert.equal(badVer.status, 400);

      const validSig = crypto.createHmac('sha256', process.env.RAZORPAY_KEY_SECRET).update(`${ord.orderId}|${testRzpPayId}`).digest('hex');
      const okVer = await fetch(`${baseUrl}/api/gyms/gym-apex-1/plans/${plan.id}/verify-payment`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${memberToken}` },
        body: JSON.stringify({ razorpay_order_id: ord.orderId, razorpay_payment_id: testRzpPayId, razorpay_signature: validSig })
      });
      assert.equal(okVer.status, 200);

      const dupVer = await fetch(`${baseUrl}/api/gyms/gym-apex-1/plans/${plan.id}/verify-payment`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${memberToken}` },
        body: JSON.stringify({ razorpay_order_id: ord.orderId, razorpay_payment_id: testRzpPayId, razorpay_signature: validSig })
      });
      assert.equal(dupVer.status, 409);
    });
  } finally {
    if (prevSec === undefined) delete process.env.RAZORPAY_KEY_SECRET;
    else process.env.RAZORPAY_KEY_SECRET = prevSec;
  }
});

test('SUPER-ADMIN-1 (PG MOCKED): Super Admin accesses /admin/metrics while non-admin receives 403; ₹1 plan order persists 1.00 INR', async () => {
  await closePgPool();
  const prevUrl = process.env.RUNTIME_DATABASE_URL;
  const prevBackend = process.env.DB_BACKEND;
  process.env.RUNTIME_DATABASE_URL = 'postgresql://shadow_app_runtime:pass@localhost:5432/testdb';
  process.env.DB_BACKEND = 'postgres';

  const mockPool = {
    on() {},
    async end() {},
    async connect() {
      return {
        release() {},
        async query(sql, params = []) {
          if (sql.includes('app.resolve_auth_by_jwt_user')) {
            const uid = params[0];
            const isAdmin = uid === 'user-admin-1';
            return {
              rows: [{
                id: uid,
                email: isAdmin ? 'admin@shadowhunter.com' : 'user@test.local',
                db_role: isAdmin ? 'super_admin' : 'user',
                profile_role: isAdmin ? 'super_admin' : 'individual',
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
              rows: [{ id: 'plan-monthly', name: 'Monthly Premium Athlete', price_inr: '1.00', billing_cycle: 'monthly', features: [], is_active: true, created_at: new Date().toISOString() }],
              rowCount: 1
            };
          }
          if (sql.includes('FROM public.payments') && sql.includes('razorpay_order_id = $2')) {
            return { rows: [], rowCount: 0 };
          }
          if (sql.includes('INSERT INTO public.payments')) {
            return {
              rows: [{ id: params[0], user_id: params[1], razorpay_order_id: params[4], amount_inr: params[5], currency: params[6], plan_id: params[7], plan_name: params[8], status: 'created', discount_applied: false }],
              rowCount: 1
            };
          }
          return { rows: [{ cnt: 1, total: 0 }], rowCount: 1 };
        }
      };
    }
  };
  initPgPool({ createPool: () => mockPool });

  const adminToken = jwt.sign({ id: 'user-admin-1', email: 'admin@shadowhunter.com', role: 'super_admin', tokenVersion: 1 }, TEST_JWT_SECRET);
  const userToken = jwt.sign({ id: 'user-normal-1', email: 'user@test.local', role: 'individual', tokenVersion: 1 }, TEST_JWT_SECRET);

  const app = express();
  app.use(express.json());
  app.use('/api/admin', adminRouter);
  app.use('/api/subscriptions', subscriptionsRouter);

  try {
    await withServer(app, async (baseUrl) => {
      const denyRes = await fetch(`${baseUrl}/api/admin/metrics`, { headers: { Authorization: `Bearer ${userToken}` } });
      assert.equal(denyRes.status, 403);

      const okRes = await fetch(`${baseUrl}/api/admin/metrics`, { headers: { Authorization: `Bearer ${adminToken}` } });
      assert.equal(okRes.status, 200);

      const ordRes = await fetch(`${baseUrl}/api/subscriptions/create-order`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${userToken}` },
        body: JSON.stringify({ planId: 'plan-monthly' })
      });
      assert.equal(ordRes.status, 201);
      const ord = await ordRes.json();
      assert.equal(ord.amountInr, 1);
    });
  } finally {
    await closePgPool();
    if (prevUrl === undefined) delete process.env.RUNTIME_DATABASE_URL; else process.env.RUNTIME_DATABASE_URL = prevUrl;
    if (prevBackend === undefined) delete process.env.DB_BACKEND; else process.env.DB_BACKEND = prevBackend;
  }
});
