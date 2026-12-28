import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import express from 'express';
import http from 'node:http';
import jwt from 'jsonwebtoken';

const TEST_JWT_SECRET = 'test_jwt_secret_for_three_tier_payments_2026_key';
process.env.JWT_SECRET = TEST_JWT_SECRET;
process.env.NODE_ENV = 'test';

const { closePgPool } = await import('../dist/db/pg.js');
const { dbStore } = await import('../dist/db/store.js');
const { threeTierPaymentsRouter } = await import('../dist/routes/threeTierPayments.js');
const { gymsRouter } = await import('../dist/routes/gyms.js');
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

test('THREE-TIER (Scenarios 1-15): strict platform vs gym-owner UPI separation, SH ID isolation, QR reconciliation, and RBAC', async () => {
  await closePgPool();
  process.env.DB_BACKEND = 'json';
  const prevSec = process.env.RAZORPAY_KEY_SECRET;
  const prevWhSec = process.env.RAZORPAY_WEBHOOK_SECRET;
  process.env.RAZORPAY_KEY_SECRET = 'mock_rzp_secret_3tier';
  process.env.RAZORPAY_WEBHOOK_SECRET = 'mock_wh_secret_3tier';

  const data = dbStore.getData();
  const ts = Date.now();
  const adminId = `sa-3t-${ts}`;
  const indId = `ind-3t-${ts}`;
  const ownerAId = `ownA-3t-${ts}`;
  const ownerBId = `ownB-3t-${ts}`;
  const memAId = `memA-3t-${ts}`;
  const memBId = `memB-3t-${ts}`;
  const freeJoinId = `join-3t-${ts}`;
  const gymA = `gym-3t-A-${ts}`;
  const gymB = `gym-3t-B-${ts}`;

  data.gyms.push(
    { id: gymA, name: 'Apex Gym A', ownerId: ownerAId, joinCode: `AX${ts % 999}`, status: 'approved', city: 'Hyd', state: 'TS', capacity: 100, memberCount: 1, facilities: [], createdAt: new Date().toISOString() },
    { id: gymB, name: 'Titan Gym B', ownerId: ownerBId, joinCode: `TB${ts % 999}`, status: 'approved', city: 'Blr', state: 'KA', capacity: 100, memberCount: 1, facilities: [], createdAt: new Date().toISOString() }
  );
  data.gymPlans.push(
    { id: `gp-A-${ts}`, gymId: gymA, name: 'Monthly A', monthlyFee: 1200, billingCycle: 'monthly', durationMonths: 1, features: [], isActive: true },
    { id: `gp-B-${ts}`, gymId: gymB, name: 'Yearly B', monthlyFee: 9999, billingCycle: 'annual', durationMonths: 12, features: [], isActive: true }
  );
  data.gymMembers.push(
    { id: `m-A-${ts}`, gymId: gymA, userId: memAId, userName: 'Mem A', userEmail: `${memAId}@t.local`, status: 'active', paymentStatus: 'pending', joinedAt: new Date().toISOString() },
    { id: `m-B-${ts}`, gymId: gymB, userId: memBId, userName: 'Mem B', userEmail: `${memBId}@t.local`, status: 'active', paymentStatus: 'pending', joinedAt: new Date().toISOString() }
  );

  const mkUser = (id, shId, role, gymId, perms = []) => {
    data.users.push({ id, shId, email: `${id}@t.local`, passwordHash: 'x', role, isVerified: true, createdAt: new Date().toISOString() });
    dbStore.setUserProfile(id, {
      id, shId, email: `${id}@t.local`, fullName: id, role, subscriptionTier: 'free',
      gymId, gymStatus: gymId ? 'approved' : undefined,
      gymAccess: gymId && role === 'gym_owner' ? { [gymId]: { gymId, role: 'gym_owner', status: 'active', permissions: perms, grantedAt: new Date().toISOString() } } : undefined,
      createdAt: new Date().toISOString(), updatedAt: new Date().toISOString()
    });
    return jwt.sign({ id, email: `${id}@t.local`, role, tokenVersion: 1 }, TEST_JWT_SECRET);
  };

  const adminTok = mkUser(adminId, '9100000001', 'super_admin');
  const indTok = mkUser(indId, '9100000002', 'individual');
  const ownerATok = mkUser(ownerAId, '9100000003', 'gym_owner', gymA, ['manage_memberships', 'record_payments', 'view_financial_reports']);
  const ownerBTok = mkUser(ownerBId, '9100000004', 'gym_owner', gymB, ['manage_memberships', 'record_payments', 'view_financial_reports']);
  const memATok = mkUser(memAId, '9100000005', 'gym_member', gymA);
  const memBTok = mkUser(memBId, '9100000006', 'gym_member', gymB);
  const freeShId = String(8000000000 + (ts % 999999999)).padStart(10, '0');
  mkUser(freeJoinId, freeShId, 'individual');

  const app = express();
  app.use(express.json({ verify: (req, _res, buf) => { req.rawBody = buf; } }));
  app.use('/api/three-tier', threeTierPaymentsRouter);
  app.use('/api/gyms', gymsRouter);
  app.use('/api/subscriptions', subscriptionsRouter);

  try {
    await withServer(app, async (base) => {
      // Scenarios 1-3: Individual Basic ₹99, Pro ₹199, Premium ₹299 go to platform_razorpay
      for (const [planId, expectedAmt] of [['plan-ind-basic', 99], ['plan-ind-pro', 199], ['plan-ind-premium', 299]]) {
        const res = await fetch(`${base}/api/three-tier/individual/create-order`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${indTok}` },
          body: JSON.stringify({ planId })
        });
        assert.equal(res.status, 201);
        const body = await res.json();
        assert.equal(body.amountInr, expectedAmt);
        assert.equal(body.paymentType, 'individual_subscription');
        assert.equal(body.paymentDestination, 'platform_razorpay');
      }

      // Scenario 4: Gym Owner platform subscription goes to platform_razorpay
      const goOrd = await fetch(`${base}/api/three-tier/gym-owner/create-order`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${ownerATok}` },
        body: JSON.stringify({ planId: 'plan-gym-owner-standard' })
      });
      assert.equal(goOrd.status, 201);
      const goBody = await goOrd.json();
      assert.equal(goBody.paymentType, 'gym_owner_subscription');
      assert.equal(goBody.paymentDestination, 'platform_razorpay');

      // Scenarios 5-6: Gym A & Gym B configure & verify separate UPI destinations
      assert.equal((await fetch(`${base}/api/three-tier/gyms/${gymA}/payment-destination`, {
        method: 'PUT', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${ownerATok}` },
        body: JSON.stringify({ upiId: 'gymA@upi', accountHolderName: 'Apex Gym A' })
      })).status, 200);
      assert.equal((await fetch(`${base}/api/three-tier/gyms/${gymA}/payment-destination/verify`, {
        method: 'POST', headers: { Authorization: `Bearer ${adminTok}` }
      })).status, 200);

      assert.equal((await fetch(`${base}/api/three-tier/gyms/${gymB}/payment-destination`, {
        method: 'PUT', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${ownerBTok}` },
        body: JSON.stringify({ upiId: 'gymB@upi', accountHolderName: 'Titan Gym B' })
      })).status, 200);
      assert.equal((await fetch(`${base}/api/three-tier/gyms/${gymB}/payment-destination/verify`, {
        method: 'POST', headers: { Authorization: `Bearer ${adminTok}` }
      })).status, 200);

      // Gym A member QR uses gymA@upi; Gym B member QR uses gymB@upi; status is pending_reconciliation (Scenario 11)
      const qrARes = await (await fetch(`${base}/api/three-tier/gyms/${gymA}/qr-payments/create`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${memATok}` },
        body: JSON.stringify({ planId: `gp-A-${ts}` })
      })).json();
      assert.equal(qrARes.paymentDestination, 'gymA@upi');
      assert.ok(qrARes.payment.upiUri.includes('pa=gymA%40upi'));
      assert.equal(qrARes.payment.status, 'pending_reconciliation');

      const qrBRes = await (await fetch(`${base}/api/three-tier/gyms/${gymB}/qr-payments/create`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${memBTok}` },
        body: JSON.stringify({ planId: `gp-B-${ts}` })
      })).json();
      assert.equal(qrBRes.paymentDestination, 'gymB@upi');
      assert.ok(qrBRes.payment.upiUri.includes('pa=gymB%40upi'));

      // Scenario 11: Submitting UTR alone does NOT activate membership
      const utrRes = await (await fetch(`${base}/api/three-tier/gyms/${gymA}/qr-payments/${qrARes.payment.id}/submit-utr`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${memATok}` },
        body: JSON.stringify({ utrReference: 'UTR123456789' })
      })).json();
      assert.equal(utrRes.payment.status, 'pending_reconciliation');

      // Owner A verifies -> membership activates; double reconcile -> 409
      const recOk = await fetch(`${base}/api/three-tier/gyms/${gymA}/qr-payments/${qrARes.payment.id}/reconcile`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${ownerATok}` },
        body: JSON.stringify({ action: 'verify' })
      });
      assert.equal(recOk.status, 200);
      assert.equal((await recOk.json()).payment.status, 'verified');

      const recDup = await fetch(`${base}/api/three-tier/gyms/${gymA}/qr-payments/${qrARes.payment.id}/reconcile`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${ownerATok}` },
        body: JSON.stringify({ action: 'verify' })
      });
      assert.equal(recDup.status, 409);

      // Scenarios 7-9: Cross-gym isolation & Gym Owner cannot modify individual platform plans
      assert.equal((await fetch(`${base}/api/three-tier/gyms/${gymB}/qr-payments`, { headers: { Authorization: `Bearer ${ownerATok}` } })).status, 403);
      assert.equal((await fetch(`${base}/api/gyms/${gymB}/plans/gp-B-${ts}`, {
        method: 'PUT', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${ownerATok}` },
        body: JSON.stringify({ monthlyFee: 1 })
      })).status, 403);
      assert.equal((await fetch(`${base}/api/three-tier/admin/plans/plan-ind-basic`, {
        method: 'PUT', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${ownerATok}` },
        body: JSON.stringify({ priceInr: 1 })
      })).status, 403);

      // Scenario 10: Gym membership does NOT grant individual paid AI entitlement
      const entRes = await (await fetch(`${base}/api/three-tier/individual/entitlements`, {
        headers: { Authorization: `Bearer ${memATok}` }
      })).json();
      assert.equal(entRes.entitlements.aiAssistant, false);

      // Scenario 12-13: Webhook rejects bad signature & is idempotent on duplicate
      const badWh = await fetch(`${base}/api/subscriptions/webhook`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'x-razorpay-signature': 'invalid' },
        body: JSON.stringify({ event: 'payment.captured', payload: { payment: { entity: { id: 'p_dup_3t', amount: 9900, currency: 'INR' } } } })
      });
      assert.equal(badWh.status, 401);

      const whPayload = JSON.stringify({ event: 'payment.captured', payload: { payment: { entity: { id: `p_dup_${ts}`, order_id: `o_dup_${ts}`, amount: 9900, currency: 'INR' } } } });
      const whSig = crypto.createHmac('sha256', process.env.RAZORPAY_WEBHOOK_SECRET).update(whPayload).digest('hex');
      assert.equal((await fetch(`${base}/api/subscriptions/webhook`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-razorpay-signature': whSig }, body: whPayload })).status, 200);
      assert.equal((await fetch(`${base}/api/subscriptions/webhook`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-razorpay-signature': whSig }, body: whPayload })).status, 200);
      assert.equal(dbStore.getData().payments.filter((p) => p.razorpayPaymentId === `p_dup_${ts}`).length, 1);

      // Scenario 14: SH ID add-by-shid blocks multi-gym hijacking
      const addFree = await fetch(`${base}/api/three-tier/gyms/${gymA}/members/add-by-shid`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${ownerATok}` },
        body: JSON.stringify({ shId: freeShId })
      });
      assert.equal(addFree.status, 201);
      const conflictAdd = await fetch(`${base}/api/three-tier/gyms/${gymB}/members/add-by-shid`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${ownerBTok}` },
        body: JSON.stringify({ shId: freeShId })
      });
      assert.equal(conflictAdd.status, 409);

      // Scenario 15: Expired subscription loses premium entitlements
      const prof = dbStore.getUserProfile(indId);
      prof.subscriptionTier = 'pro';
      prof.subscriptionExpiresAt = new Date(Date.now() - 86400000).toISOString();
      dbStore.setUserProfile(indId, prof);
      const expEnt = await (await fetch(`${base}/api/three-tier/individual/entitlements`, {
        headers: { Authorization: `Bearer ${indTok}` }
      })).json();
      assert.equal(expEnt.status, 'expired');
      assert.equal(expEnt.entitlements.aiAssistant, false);
    });
  } finally {
    if (prevSec === undefined) delete process.env.RAZORPAY_KEY_SECRET; else process.env.RAZORPAY_KEY_SECRET = prevSec;
    if (prevWhSec === undefined) delete process.env.RAZORPAY_WEBHOOK_SECRET; else process.env.RAZORPAY_WEBHOOK_SECRET = prevWhSec;
  }
});
