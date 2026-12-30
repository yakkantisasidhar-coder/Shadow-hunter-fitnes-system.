// server/test/gym_payout_management.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import http from 'node:http';
import { initPgPool, closePgPool } from '../dist/db/pg.js';
import { gymPayoutsRouter } from '../dist/routes/gymPayouts.js';
import { signUserToken } from '../dist/middleware/auth.js';

process.env.NODE_ENV = 'test';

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

function startApp(app) {
  return new Promise((resolve) => {
    const server = http.createServer(app);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({
        baseUrl: `http://127.0.0.1:${addr.port}`,
        close: () => new Promise((r) => server.close(r))
      });
    });
  });
}

test('Gym Owner payout bank details: encryption, masking, update, approval, cross-gym 403, and honest transfer gating', async () => {
  const prevBackend = process.env.DB_BACKEND;
  const prevUrl = process.env.RUNTIME_DATABASE_URL;
  process.env.DB_BACKEND = 'postgres';
  process.env.RUNTIME_DATABASE_URL = 'postgresql://user:pass@localhost:5432/testdb';

  const users = new Map([
    ['owner-a', { id: 'owner-a', email: 'ownera@test.local', role: 'gym_owner', is_active: true, is_verified: true }],
    ['owner-b', { id: 'owner-b', email: 'ownerb@test.local', role: 'gym_owner', is_active: true, is_verified: true }],
    ['admin-1', { id: 'admin-1', email: 'admin@test.local', role: 'super_admin', is_active: true, is_verified: true }]
  ]);
  const gyms = new Map([
    ['gym-a', { id: 'gym-a', name: 'Gym A', owner_id: 'owner-a' }],
    ['gym-b', { id: 'gym-b', name: 'Gym B', owner_id: 'owner-b' }]
  ]);
  const accounts = new Map();
  const transfers = [];
  let rawStoredAccountNumber = '';

  const mockPool = createMockPool((sql, params) => {
    if (sql.includes('app.resolve_auth_by_jwt_user') || sql.includes('app.resolve_auth_by_id')) {
      const u = users.get(params[0]);
      return {
        rows: u ? [{ id: u.id, email: u.email, db_role: u.role === 'super_admin' ? 'super_admin' : 'user', profile_role: u.role, is_active: true, is_verified: true }] : [],
        rowCount: u ? 1 : 0
      };
    }
    if (sql.includes('SELECT role, is_active FROM public.users')) {
      const u = users.get(params[0]);
      return { rows: u ? [{ role: u.role, is_active: u.is_active }] : [], rowCount: u ? 1 : 0 };
    }
    if (sql.includes('FROM public.user_gym_access')) {
      const [userId, gymId] = params;
      if (userId === 'owner-a' && gymId === 'gym-a') {
        return { rows: [{ role: 'gym_owner', status: 'active', permissions: ['manage_gym_members'] }], rowCount: 1 };
      }
      if (userId === 'owner-b' && gymId === 'gym-b') {
        return { rows: [{ role: 'gym_owner', status: 'active', permissions: ['manage_gym_members'] }], rowCount: 1 };
      }
      return { rows: [], rowCount: 0 };
    }
    if (sql.includes('FROM public.gyms WHERE id = $1 AND owner_id = $2')) {
      const g = gyms.get(params[0]);
      return { rows: g && g.owner_id === params[1] ? [{ id: g.id }] : [], rowCount: g && g.owner_id === params[1] ? 1 : 0 };
    }
    if (sql.includes('FROM public.gyms WHERE id = $1')) {
      const g = gyms.get(params[0]);
      return { rows: g ? [{ ...g }] : [], rowCount: g ? 1 : 0 };
    }
    if (sql.includes('SELECT gym_id FROM public.gym_payout_accounts')) {
      return { rows: accounts.has(params[0]) ? [{ gym_id: params[0] }] : [], rowCount: accounts.has(params[0]) ? 1 : 0 };
    }
    if (sql.includes('INSERT INTO public.gym_payout_accounts')) {
      const [gym_id, account_holder_name, enc, iv, tag, account_last4, ifsc_code, bank_name, branch_name, upi_id, updated_by] = params;
      rawStoredAccountNumber = enc;
      const now = new Date().toISOString();
      const row = {
        gym_id,
        gym_name: gyms.get(gym_id)?.name,
        account_holder_name,
        account_number_encrypted: enc,
        account_number_iv: iv,
        account_number_tag: tag,
        account_last4,
        ifsc_code,
        bank_name,
        branch_name,
        upi_id,
        verification_status: 'pending_review',
        admin_note: null,
        reviewed_by: null,
        reviewed_at: null,
        updated_by,
        created_at: now,
        updated_at: now
      };
      accounts.set(gym_id, row);
      return { rows: [{ ...row }], rowCount: 1 };
    }
    if (sql.includes('UPDATE public.gym_payout_accounts')) {
      const [gym_id, verification_status, admin_note, reviewed_by] = params;
      const existing = accounts.get(gym_id);
      if (!existing) return { rows: [], rowCount: 0 };
      existing.verification_status = verification_status;
      existing.admin_note = admin_note;
      existing.reviewed_by = reviewed_by;
      existing.reviewed_at = new Date().toISOString();
      existing.updated_at = existing.reviewed_at;
      return { rows: [{ ...existing }], rowCount: 1 };
    }
    if (sql.includes('SELECT verification_status FROM public.gym_payout_accounts')) {
      const a = accounts.get(params[0]);
      return { rows: a ? [{ verification_status: a.verification_status }] : [], rowCount: a ? 1 : 0 };
    }
    if (sql.includes('FROM public.gym_payout_accounts a') && sql.includes('WHERE a.gym_id = $1')) {
      const a = accounts.get(params[0]);
      return { rows: a ? [{ ...a }] : [], rowCount: a ? 1 : 0 };
    }
    if (sql.includes('FROM public.gym_payout_accounts a')) {
      return { rows: [...accounts.values()], rowCount: accounts.size };
    }
    if (sql.includes('SUM(amount_paid)')) {
      return { rows: [{ total: 10000 }], rowCount: 1 };
    }
    if (sql.includes('INSERT INTO public.gym_payout_transfers')) {
      const [id, gym_id, amount_inr, status, transfer_reference, provider, note, initiated_by, completed_at] = params;
      const row = { id, gym_id, amount_inr, currency: 'INR', status, transfer_reference, provider, note, initiated_by, initiated_at: new Date().toISOString(), completed_at, created_at: new Date().toISOString(), updated_at: new Date().toISOString() };
      transfers.push(row);
      return { rows: [{ ...row }], rowCount: 1 };
    }
    if (sql.includes('FROM public.gym_payout_transfers')) {
      return { rows: transfers.filter((t) => !params?.[0] || t.gym_id === params[0]), rowCount: transfers.length };
    }
    if (sql.includes('INSERT INTO public.audit_logs')) {
      return { rows: [{ id: params[0] }], rowCount: 1 };
    }
    return { rows: [], rowCount: 0 };
  });

  initPgPool({ createPool: () => mockPool });
  const app = express();
  app.use(express.json());
  app.use('/api/payouts', gymPayoutsRouter);
  const srv = await startApp(app);

  try {
    const ownerAToken = signUserToken({ id: 'owner-a', email: 'ownera@test.local', role: 'gym_owner' });
    const ownerBToken = signUserToken({ id: 'owner-b', email: 'ownerb@test.local', role: 'gym_owner' });
    const adminToken = signUserToken({ id: 'admin-1', email: 'admin@test.local', role: 'super_admin' });

    // 1. Account mismatch rejected -> 400
    const badConfirm = await fetch(`${srv.baseUrl}/api/payouts/gyms/gym-a/account`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${ownerAToken}` },
      body: JSON.stringify({
        accountHolderName: 'Owner A',
        accountNumber: '123456789012',
        confirmAccountNumber: '123456789099',
        ifscCode: 'HDFC0001234',
        bankName: 'HDFC Bank',
        branchName: 'Hyderabad Main'
      })
    });
    assert.equal(badConfirm.status, 400);

    // 2. Valid registration encrypts account number & returns masked only
    const saveRes = await fetch(`${srv.baseUrl}/api/payouts/gyms/gym-a/account`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${ownerAToken}` },
      body: JSON.stringify({
        accountHolderName: 'Owner A',
        accountNumber: '123456789012',
        confirmAccountNumber: '123456789012',
        ifscCode: 'HDFC0001234',
        bankName: 'HDFC Bank',
        branchName: 'Hyderabad Main',
        upiId: 'gyma@okhdfcbank'
      })
    });
    assert.equal(saveRes.status, 200);
    const saveJson = await saveRes.json();
    assert.equal(saveJson.account.maskedAccountNumber, '••••••••9012');
    assert.equal(saveJson.account.verificationStatus, 'pending_review');
    assert.ok(!JSON.stringify(saveJson).includes('123456789012'), 'Plaintext account number leaked in response!');
    assert.ok(rawStoredAccountNumber && !rawStoredAccountNumber.includes('123456789012'), 'Account number not encrypted at rest!');

    // 3. Cross-gym access denied -> 403
    const crossGet = await fetch(`${srv.baseUrl}/api/payouts/gyms/gym-a/dashboard`, {
      headers: { Authorization: `Bearer ${ownerBToken}` }
    });
    assert.equal(crossGet.status, 403);

    // 4. Non-admin cannot access Super Admin payout endpoints -> 403
    const nonAdminList = await fetch(`${srv.baseUrl}/api/payouts/admin/accounts`, {
      headers: { Authorization: `Bearer ${ownerAToken}` }
    });
    assert.equal(nonAdminList.status, 403);

    // 5. Transfer before approval rejected -> 400
    const prematureTransfer = await fetch(`${srv.baseUrl}/api/payouts/admin/transfers`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({ gymId: 'gym-a', amountInr: 2500, provider: 'manual_bank_transfer', transferReference: 'UTR123' })
    });
    assert.equal(prematureTransfer.status, 400);

    // 6. Super Admin approves bank details
    const reviewRes = await fetch(`${srv.baseUrl}/api/payouts/admin/accounts/gym-a/review`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({ status: 'approved', adminNote: 'IFSC and holder verified' })
    });
    assert.equal(reviewRes.status, 200);
    const reviewJson = await reviewRes.json();
    assert.equal(reviewJson.account.verificationStatus, 'approved');

    // 7. Automated RazorpayX transfer fails closed -> 503 when unconfigured
    const autoTransfer = await fetch(`${srv.baseUrl}/api/payouts/admin/transfers`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({ gymId: 'gym-a', amountInr: 2500, provider: 'razorpayx' })
    });
    assert.equal(autoTransfer.status, 503);

    // 8. Reconciled manual bank transfer succeeds -> 201 and updates available balance
    const manualTransfer = await fetch(`${srv.baseUrl}/api/payouts/admin/transfers`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({ gymId: 'gym-a', amountInr: 2500, provider: 'manual_bank_transfer', transferReference: 'UTR999' })
    });
    assert.equal(manualTransfer.status, 201);

    const dashRes = await fetch(`${srv.baseUrl}/api/payouts/gyms/gym-a/dashboard`, {
      headers: { Authorization: `Bearer ${ownerAToken}` }
    });
    assert.equal(dashRes.status, 200);
    const dashJson = await dashRes.json();
    assert.equal(dashJson.totalRevenueInr, 10000);
    assert.equal(dashJson.completedTransfersInr, 2500);
    assert.equal(dashJson.availableBalanceInr, 7500);
    assert.equal(dashJson.transfers.length, 1);
  } finally {
    await srv.close();
    await closePgPool();
    if (prevBackend === undefined) delete process.env.DB_BACKEND; else process.env.DB_BACKEND = prevBackend;
    if (prevUrl === undefined) delete process.env.RUNTIME_DATABASE_URL; else process.env.RUNTIME_DATABASE_URL = prevUrl;
  }
});
