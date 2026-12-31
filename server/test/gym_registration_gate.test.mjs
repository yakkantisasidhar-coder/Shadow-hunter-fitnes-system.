// server/test/gym_registration_gate.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import http from 'node:http';
import { initPgPool, closePgPool } from '../dist/db/pg.js';
import { gymsRouter } from '../dist/routes/gyms.js';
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

test('POST /api/gyms/register enforces Gym Owner access (403) and verified paid subscription (402)', async () => {
  const prevBackend = process.env.DB_BACKEND;
  const prevUrl = process.env.RUNTIME_DATABASE_URL;
  process.env.DB_BACKEND = 'postgres';
  process.env.RUNTIME_DATABASE_URL = 'postgresql://user:pass@localhost:5432/testdb';

  const users = new Map([
    ['u-ind', { id: 'u-ind', email: 'ind@test.local', role: 'individual', tier: 'free', subStatus: 'free', hasOwnerGrant: false }],
    ['u-unpaid-owner', { id: 'u-unpaid-owner', email: 'unpaid@test.local', role: 'gym_owner', tier: 'free', subStatus: 'free', hasOwnerGrant: true }],
    ['u-paid-owner', { id: 'u-paid-owner', email: 'paid@test.local', role: 'gym_owner', tier: 'monthly', subStatus: 'active', hasOwnerGrant: true }]
  ]);

  const mockPool = createMockPool((sql, params) => {
    if (sql.includes('app.resolve_auth_by_jwt_user') || sql.includes('app.resolve_auth_by_id')) {
      const u = users.get(params[0]);
      return {
        rows: u ? [{ id: u.id, email: u.email, db_role: 'user', profile_role: u.role, is_active: true, is_verified: true }] : [],
        rowCount: u ? 1 : 0
      };
    }
    if (sql.includes('FROM public.user_profiles')) {
      const u = users.get(params[0]);
      return {
        rows: u ? [{ role: u.role, subscription_tier: u.tier, subscription_status: u.subStatus, subscription_expires_at: null }] : [],
        rowCount: u ? 1 : 0
      };
    }
    if (sql.includes('FROM public.user_gym_access')) {
      const u = users.get(params[0]);
      return {
        rows: u?.hasOwnerGrant ? [{ gym_id: 'gym-grant-1', role: 'gym_owner', status: 'active' }] : [],
        rowCount: u?.hasOwnerGrant ? 1 : 0
      };
    }
    if (sql.includes('INSERT INTO public.gyms')) {
      return {
        rows: [{
          id: params[0],
          name: params[1],
          owner_id: params[2],
          status: 'pending',
          join_code: params[7]
        }],
        rowCount: 1
      };
    }
    return { rows: [], rowCount: 0 };
  });

  initPgPool({ createPool: () => mockPool });
  const app = express();
  app.use(express.json());
  app.use('/api/gyms', gymsRouter);
  const srv = await startApp(app);

  try {
    const body = JSON.stringify({ name: 'Apex Test Club', address: '123 Main Rd', city: 'Hyderabad', phone: '9876543210' });

    // 1. Ordinary individual user denied -> 403
    const indToken = signUserToken({ id: 'u-ind', email: 'ind@test.local', role: 'individual' });
    const indRes = await fetch(`${srv.baseUrl}/api/gyms/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${indToken}` },
      body
    });
    assert.equal(indRes.status, 403);

    // 2. Gym Owner WITHOUT active paid subscription denied -> 402
    const unpaidToken = signUserToken({ id: 'u-unpaid-owner', email: 'unpaid@test.local', role: 'gym_owner' });
    const unpaidRes = await fetch(`${srv.baseUrl}/api/gyms/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${unpaidToken}` },
      body
    });
    assert.equal(unpaidRes.status, 402);

    // 3. Gym Owner WITH active paid subscription allowed -> 201 (pending verification)
    const paidToken = signUserToken({ id: 'u-paid-owner', email: 'paid@test.local', role: 'gym_owner' });
    const paidRes = await fetch(`${srv.baseUrl}/api/gyms/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${paidToken}` },
      body
    });
    assert.equal(paidRes.status, 201);
    const paidJson = await paidRes.json();
    assert.equal(paidJson.gym.status, 'pending');
  } finally {
    await srv.close();
    await closePgPool();
    if (prevBackend === undefined) delete process.env.DB_BACKEND; else process.env.DB_BACKEND = prevBackend;
    if (prevUrl === undefined) delete process.env.RUNTIME_DATABASE_URL; else process.env.RUNTIME_DATABASE_URL = prevUrl;
  }
});
