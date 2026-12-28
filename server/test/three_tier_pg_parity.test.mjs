import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import http from 'node:http';
import jwt from 'jsonwebtoken';

const TEST_JWT_SECRET = 'test_jwt_secret_for_three_tier_pg_parity_2026';
process.env.JWT_SECRET = TEST_JWT_SECRET;
process.env.NODE_ENV = 'test';

const { initPgPool, closePgPool } = await import('../dist/db/pg.js');
const { threeTierPaymentsRouter } = await import('../dist/routes/threeTierPayments.js');

function makeToken(user) {
  return jwt.sign(
    { id: user.id, email: user.email, role: user.role, tokenVersion: 1 },
    TEST_JWT_SECRET,
    { expiresIn: '1h' }
  );
}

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
    async connect() { return mockClient; },
    async query(sql, params) { return handler(sql, params); },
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

test('THREE-TIER PG PARITY: all 8 routes, serverGymId, expiry downgrade, and qrImageUrl validation', async () => {
  await closePgPool();
  const prevBackend = process.env.DB_BACKEND;
  const prevRuntimeUrl = process.env.RUNTIME_DATABASE_URL;
  const prevSec = process.env.RAZORPAY_KEY_SECRET;
  process.env.DB_BACKEND = 'postgres';
  process.env.RUNTIME_DATABASE_URL = 'postgresql://shadow_app_runtime:test@localhost:5432/testdb';
  process.env.RAZORPAY_KEY_SECRET = 'mock_rzp_secret_pg_3tier';

  const admin = { id: 'sa-pg-1', email: 'sa@pg.local', role: 'super_admin' };
  const ownerA = { id: 'ownA-pg-1', email: 'ownA@pg.local', role: 'gym_owner' };
  const memA = { id: 'memA-pg-1', email: 'memA@pg.local', role: 'user' };
  const outsider = { id: 'out-pg-1', email: 'out@pg.local', role: 'user' };
  const expiredInd = { id: 'exp-pg-1', email: 'exp@pg.local', role: 'user' };
  const gymA = 'gym-pg-A';
  const gymB = 'gym-pg-B';

  const usersById = {
    [admin.id]: { ...admin, db_role: 'super_admin', profile_role: 'super_admin' },
    [ownerA.id]: { ...ownerA, db_role: 'gym_owner', profile_role: 'gym_owner' },
    [memA.id]: { ...memA, db_role: 'user', profile_role: 'individual' },
    [outsider.id]: { ...outsider, db_role: 'user', profile_role: 'individual' },
    [expiredInd.id]: { ...expiredInd, db_role: 'user', profile_role: 'individual' }
  };

  let savedGymOwnerOrderGymId = null;
  let adminUpdateCalled = false;
  let qrRow = null;
  let memberActivatedInPg = false;
  let gymPaymentInserted = false;
  let existingActiveMemberGymId = null;

  const mockPool = createMockPool((sql, params) => {
    // JWT auth resolver
    if (sql.includes('app.resolve_auth_by_jwt_user')) {
      const u = usersById[params[0]];
      if (!u) return { rows: [] };
      return {
        rows: [{
          id: u.id,
          email: u.email,
          db_role: u.db_role,
          profile_role: u.profile_role,
          is_active: true,
          is_suspended: false,
          token_version: 1,
          sessions_revoked_at: null
        }]
      };
    }

    // requireGymPermission -> step 1: public.users check
    if (sql.includes('SELECT role, is_active FROM public.users WHERE id = $1')) {
      const u = usersById[params[0]];
      if (!u) return { rows: [] };
      return { rows: [{ role: u.db_role, is_active: true }] };
    }

    // requireGymPermission -> step 2: public.user_gym_access check
    if (sql.includes('FROM public.user_gym_access') && sql.includes('gym_id = $2')) {
      const [uid, gId] = params;
      if (uid === ownerA.id && gId === gymA) {
        return {
          rows: [{
            role: 'gym_owner',
            status: 'active',
            permissions: ['manage_memberships', 'record_payments', 'view_financial_reports']
          }]
        };
      }
      return { rows: [] };
    }

    // gym-owner/create-order serverGymId lookup
    if (sql.includes('FROM public.user_gym_access') && sql.includes("role IN ('gym_owner', 'manager')")) {
      if (params[0] === ownerA.id) return { rows: [{ gym_id: gymA }] };
      return { rows: [] };
    }

    // subscription_plans lookups
    if (sql.includes('FROM public.subscription_plans') && sql.includes("plan_audience = 'gym_owner'")) {
      return {
        rows: [{
          id: 'plan-gym-owner-standard',
          name: 'Gym Owner Standard',
          price_inr: 999,
          billing_cycle: 'monthly',
          plan_audience: 'gym_owner',
          description: 'Standard',
          features: ['150 members'],
          entitlements_json: { maxMembers: 150 },
          is_active: true
        }]
      };
    }
    if (sql.includes('FROM public.subscription_plans') && sql.includes('ORDER BY plan_audience')) {
      return {
        rows: [
          { id: 'plan-ind-basic', name: 'Basic', price_inr: 99, billing_cycle: 'monthly', plan_audience: 'individual', description: 'Basic', features: [], entitlements_json: {}, is_active: true }
        ]
      };
    }
    if (sql.includes('app.admin_update_subscription_plan')) {
      adminUpdateCalled = true;
      return {
        rows: [{
          id: params[0],
          name: params[1] || 'Basic',
          price_inr: params[2] ?? 99,
          billing_cycle: 'monthly',
          plan_audience: 'individual',
          description: params[3] || 'Updated',
          features: [],
          entitlements_json: {},
          is_active: params[6] ?? true
        }]
      };
    }

    // INSERT into public.payments
    if (sql.includes('INSERT INTO public.payments')) {
      if (sql.includes('gym_owner_subscription')) {
        savedGymOwnerOrderGymId = params[2];
      }
      return { rows: [], rowCount: 1 };
    }

    // individual/entitlements
    if (sql.includes('SELECT subscription_tier, subscription_expires_at')) {
      if (params[0] === expiredInd.id) {
        return {
          rows: [{
            subscription_tier: 'pro',
            subscription_expires_at: new Date(Date.now() - 86400000).toISOString()
          }]
        };
      }
      return { rows: [{ subscription_tier: 'free', subscription_expires_at: null }] };
    }

    // payment-destination PUT
    if (sql.includes('SELECT upi_id, is_verified FROM public.gym_payment_destinations')) {
      return { rows: [] };
    }
    if (sql.includes('INSERT INTO public.gym_payment_destinations')) {
      return {
        rows: [{
          gym_id: params[0],
          upi_id: params[1],
          account_holder_name: params[2],
          qr_image_url: params[3],
          is_verified: params[4],
          is_active: params[5],
          verified_at: null,
          updated_at: new Date().toISOString()
        }]
      };
    }

    // Route 1: add-by-shid
    if (sql.includes('app.auth_lookup_by_sh_id')) {
      if (params[0] === '9200000001') {
        return { rows: [{ id: 'cand-1', sh_id: '9200000001', email: 'cand1@pg.local', full_name: 'Candidate 1', role: 'individual', is_verified: true, is_active: true }] };
      }
      return { rows: [] };
    }
    if (sql.includes('FROM public.gym_members') && sql.includes("status = 'active'") && !sql.includes('gym_id = $1')) {
      if (existingActiveMemberGymId) {
        return { rows: [{ id: 'gm-exist', gym_id: existingActiveMemberGymId, user_id: params[0], user_name: 'Candidate 1', user_email: 'cand1@pg.local', status: 'active', applied_at: new Date().toISOString() }] };
      }
      return { rows: [] };
    }
    if (sql.includes('INSERT INTO public.gym_members')) {
      existingActiveMemberGymId = params[1];
      return {
        rows: [{
          id: params[0], gym_id: params[1], user_id: params[2], user_name: params[3], user_email: params[4], status: 'active', applied_at: new Date().toISOString()
        }]
      };
    }

    // Route 2: qr-payments/create
    if (sql.includes('FROM public.gym_members') && sql.includes('gym_id = $1 AND user_id = $2')) {
      if (params[0] === gymA && params[1] === memA.id) {
        return { rows: [{ id: 'gm-memA', user_id: memA.id, status: 'active', user_name: 'Mem A', expiry_date: null }] };
      }
      return { rows: [] };
    }
    if (sql.includes('SELECT gym_id, upi_id, account_holder_name, is_verified, is_active')) {
      return { rows: [{ gym_id: gymA, upi_id: 'gymA@upi', account_holder_name: 'Apex A', is_verified: true, is_active: true }] };
    }
    if (sql.includes('FROM public.gym_plans')) {
      return { rows: [{ id: 'gp-A-1', gym_id: gymA, name: 'Monthly A', monthly_fee: 1500, duration_months: 1, is_active: true }] };
    }
    if (sql.includes('SELECT name FROM public.gyms')) {
      return { rows: [{ name: 'Apex Gym A' }] };
    }
    if (sql.includes('SELECT sh_id FROM public.user_profiles')) {
      return { rows: [{ sh_id: '9200000099' }] };
    }
    if (sql.includes('INSERT INTO public.gym_member_qr_payments')) {
      qrRow = {
        id: params[0], gym_id: params[1], member_id: params[2], user_id: params[3], sh_id: params[4],
        plan_id: params[5], plan_name: params[6], duration_months: params[7], amount_inr: params[8],
        currency: 'INR', payment_reference: params[9], upi_id: params[10], upi_uri: params[11],
        status: 'pending_reconciliation', utr_reference: null, submitted_note: null, reconciled_by: null,
        verified_at: null, created_at: new Date().toISOString(), updated_at: new Date().toISOString()
      };
      return { rows: [qrRow] };
    }

    // Route 3: submit-utr via SECURITY DEFINER RPC app.submit_own_gym_qr_utr
    if (sql.includes('app.submit_own_gym_qr_utr')) {
      if (!qrRow || qrRow.id !== params[0] || qrRow.gym_id !== params[1]) return { rows: [] };
      qrRow = { ...qrRow, utr_reference: params[2], submitted_note: params[3], updated_at: new Date().toISOString() };
      return { rows: [qrRow] };
    }

    // Route 4: list qr-payments
    if (sql.includes('SELECT * FROM public.gym_member_qr_payments') && sql.includes('ORDER BY created_at DESC')) {
      return { rows: qrRow && qrRow.gym_id === params[0] ? [qrRow] : [] };
    }

    // Route 5: reconcile
    if (sql.includes('FROM public.gym_member_qr_payments') && sql.includes('FOR UPDATE') && !sql.includes('user_id = $3')) {
      return { rows: qrRow && qrRow.id === params[0] && qrRow.gym_id === params[1] ? [qrRow] : [] };
    }
    if (sql.includes('UPDATE public.gym_member_qr_payments') && sql.includes("status = 'verified'")) {
      qrRow = { ...qrRow, status: 'verified', reconciled_by: params[2], verified_at: new Date().toISOString(), updated_at: new Date().toISOString() };
      return { rows: [qrRow] };
    }
    if (sql.includes('UPDATE public.gym_members') && sql.includes("status = 'active'")) {
      memberActivatedInPg = true;
      return { rows: [], rowCount: 1 };
    }
    if (sql.includes('INSERT INTO public.gym_payments')) {
      gymPaymentInserted = true;
      return { rows: [], rowCount: 1 };
    }

    // Route 6: admin/overview
    if (sql.includes('AS individual_revenue')) {
      return { rows: [{ individual_revenue: '298', gym_owner_revenue: '999', individual_sub_count: 2 }] };
    }
    if (sql.includes('FROM public.gym_entitlements')) {
      return { rows: [{ active_subs: 1, expired_subs: 0 }] };
    }
    if (sql.includes('FROM public.payments') && sql.includes('LIMIT 30')) {
      return { rows: [] };
    }

    return { rows: [] };
  });

  initPgPool({ createPool: () => mockPool });

  const app = express();
  app.use(express.json());
  app.use('/api/three-tier', threeTierPaymentsRouter);

  const adminTok = makeToken(admin);
  const ownerATok = makeToken(ownerA);
  const memATok = makeToken(memA);
  const outTok = makeToken(outsider);
  const expTok = makeToken(expiredInd);

  try {
    await withServer(app, async (base) => {
      // Fix 4: gym-owner/create-order saves serverGymId in PG mode
      const goRes = await fetch(`${base}/api/three-tier/gym-owner/create-order`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${ownerATok}` },
        body: JSON.stringify({ planId: 'plan-gym-owner-standard' })
      });
      assert.equal(goRes.status, 201);
      assert.equal(savedGymOwnerOrderGymId, gymA);

      // Fix 5: individual/entitlements downgrades expired PG subscription
      const entRes = await (await fetch(`${base}/api/three-tier/individual/entitlements`, {
        headers: { Authorization: `Bearer ${expTok}` }
      })).json();
      assert.equal(entRes.subscriptionTier, 'free');
      assert.equal(entRes.status, 'expired');
      assert.equal(entRes.entitlements.aiAssistant, false);

      // Fix 6: qrImageUrl scheme validation
      const badQrUrl = await fetch(`${base}/api/three-tier/gyms/${gymA}/payment-destination`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${ownerATok}` },
        body: JSON.stringify({ upiId: 'gymA@upi', accountHolderName: 'Apex A', qrImageUrl: 'javascript:alert(1)' })
      });
      assert.equal(badQrUrl.status, 400);

      const httpQrUrl = await fetch(`${base}/api/three-tier/gyms/${gymA}/payment-destination`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${ownerATok}` },
        body: JSON.stringify({ upiId: 'gymA@upi', accountHolderName: 'Apex A', qrImageUrl: 'http://insecure.example/qr.png' })
      });
      assert.equal(httpQrUrl.status, 400);

      const okQrUrl = await fetch(`${base}/api/three-tier/gyms/${gymA}/payment-destination`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${ownerATok}` },
        body: JSON.stringify({ upiId: 'gymA@upi', accountHolderName: 'Apex A', qrImageUrl: 'https://cdn.example.com/qr.png' })
      });
      assert.equal(okQrUrl.status, 200);

      // Route 1: add-by-shid (201, then cross-gym 403/409)
      const addRes = await fetch(`${base}/api/three-tier/gyms/${gymA}/members/add-by-shid`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${ownerATok}` },
        body: JSON.stringify({ shId: '9200000001' })
      });
      assert.equal(addRes.status, 201);

      // Super Admin trying to add same active member to Gym B -> 409
      const addConflict = await fetch(`${base}/api/three-tier/gyms/${gymB}/members/add-by-shid`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminTok}` },
        body: JSON.stringify({ shId: '9200000001' })
      });
      assert.equal(addConflict.status, 409);

      // Route 2: qr-payments/create (outsider 403, active member 201)
      const qrDenied = await fetch(`${base}/api/three-tier/gyms/${gymA}/qr-payments/create`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${outTok}` },
        body: JSON.stringify({ planId: 'gp-A-1' })
      });
      assert.equal(qrDenied.status, 403);

      const qrCreated = await fetch(`${base}/api/three-tier/gyms/${gymA}/qr-payments/create`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${memATok}` },
        body: JSON.stringify({ planId: 'gp-A-1' })
      });
      assert.equal(qrCreated.status, 201);
      const qrBody = await qrCreated.json();
      assert.equal(qrBody.payment.status, 'pending_reconciliation');

      // Route 3: submit-utr (keeps pending_reconciliation)
      const utrRes = await fetch(`${base}/api/three-tier/gyms/${gymA}/qr-payments/${qrBody.payment.id}/submit-utr`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${memATok}` },
        body: JSON.stringify({ utrReference: 'UTRPG987654321' })
      });
      assert.equal(utrRes.status, 200);
      assert.equal((await utrRes.json()).payment.status, 'pending_reconciliation');

      // Route 4: list qr-payments (ownerA 200, cross-gym 403)
      const listOk = await fetch(`${base}/api/three-tier/gyms/${gymA}/qr-payments`, {
        headers: { Authorization: `Bearer ${ownerATok}` }
      });
      assert.equal(listOk.status, 200);
      assert.equal((await listOk.json()).payments.length, 1);

      const listCross = await fetch(`${base}/api/three-tier/gyms/${gymB}/qr-payments`, {
        headers: { Authorization: `Bearer ${ownerATok}` }
      });
      assert.equal(listCross.status, 403);

      // Route 5: reconcile (verify 200 activates & inserts gym_payments, duplicate 409)
      const recOk = await fetch(`${base}/api/three-tier/gyms/${gymA}/qr-payments/${qrBody.payment.id}/reconcile`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${ownerATok}` },
        body: JSON.stringify({ action: 'verify' })
      });
      assert.equal(recOk.status, 200);
      assert.equal(memberActivatedInPg, true);
      assert.equal(gymPaymentInserted, true);

      const recDup = await fetch(`${base}/api/three-tier/gyms/${gymA}/qr-payments/${qrBody.payment.id}/reconcile`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${ownerATok}` },
        body: JSON.stringify({ action: 'verify' })
      });
      assert.equal(recDup.status, 409);

      // Route 6: admin/overview (non-admin 403, super_admin 200)
      assert.equal((await fetch(`${base}/api/three-tier/admin/overview`, { headers: { Authorization: `Bearer ${ownerATok}` } })).status, 403);
      const ovRes = await fetch(`${base}/api/three-tier/admin/overview`, { headers: { Authorization: `Bearer ${adminTok}` } });
      assert.equal(ovRes.status, 200);
      const ovBody = await ovRes.json();
      assert.equal(ovBody.totalPlatformRevenueInr, 1297);
      assert.equal(ovBody.activeGymOwnerSubscriptions, 1);

      // Route 7: admin/plans (non-admin 403, super_admin 200)
      assert.equal((await fetch(`${base}/api/three-tier/admin/plans`, { headers: { Authorization: `Bearer ${ownerATok}` } })).status, 403);
      const plRes = await fetch(`${base}/api/three-tier/admin/plans`, { headers: { Authorization: `Bearer ${adminTok}` } });
      assert.equal(plRes.status, 200);
      assert.equal((await plRes.json()).plans.length, 1);

      // Route 8: admin/plans/:planId (non-admin 403, negative price 400, super_admin 200 via SECURITY DEFINER RPC)
      assert.equal((await fetch(`${base}/api/three-tier/admin/plans/plan-ind-basic`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${ownerATok}` },
        body: JSON.stringify({ priceInr: 1 })
      })).status, 403);
      assert.equal((await fetch(`${base}/api/three-tier/admin/plans/plan-ind-basic`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminTok}` },
        body: JSON.stringify({ priceInr: -5 })
      })).status, 400);
      const updRes = await fetch(`${base}/api/three-tier/admin/plans/plan-ind-basic`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminTok}` },
        body: JSON.stringify({ priceInr: 129, name: 'Basic Plus' })
      });
      assert.equal(updRes.status, 200);
      assert.equal(adminUpdateCalled, true);
      assert.equal((await updRes.json()).plan.priceInr, 129);
    });
  } finally {
    await closePgPool();
    if (prevBackend === undefined) delete process.env.DB_BACKEND; else process.env.DB_BACKEND = prevBackend;
    if (prevRuntimeUrl === undefined) delete process.env.RUNTIME_DATABASE_URL; else process.env.RUNTIME_DATABASE_URL = prevRuntimeUrl;
    if (prevSec === undefined) delete process.env.RAZORPAY_KEY_SECRET; else process.env.RAZORPAY_KEY_SECRET = prevSec;
  }
});
