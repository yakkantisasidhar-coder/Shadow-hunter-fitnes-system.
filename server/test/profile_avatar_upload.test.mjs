// server/test/profile_avatar_upload.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import http from 'node:http';
import { initPgPool, closePgPool } from '../dist/db/pg.js';
import { authRouter } from '../dist/routes/auth.js';
import { signUserToken } from '../dist/middleware/auth.js';

process.env.NODE_ENV = 'test';

// Minimal valid 1x1 PNG magic bytes + header
const VALID_PNG_DATA_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
// Minimal valid JPEG SOI + marker header
const VALID_JPEG_DATA_URL =
  'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AVN//2Q==';
// Fake payload disguised as PNG (invalid magic bytes)
const FAKE_PNG_DATA_URL =
  'data:image/png;base64,' + Buffer.from('not a real png executable payload').toString('base64');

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

test('Profile avatar upload, replacement, removal, magic-byte security, and SH ID preservation across all 5 roles', async () => {
  const prevBackend = process.env.DB_BACKEND;
  const prevUrl = process.env.RUNTIME_DATABASE_URL;
  process.env.DB_BACKEND = 'postgres';
  process.env.RUNTIME_DATABASE_URL = 'postgresql://user:pass@localhost:5432/testdb';

  const profiles = new Map([
    ['u-super', { id: 'u-super', sh_id: '1000000001', email: 'super@test.local', full_name: 'Super', role: 'super_admin', sub_roles: [], custom_avatar_url: null }],
    ['u-owner', { id: 'u-owner', sh_id: '1000000002', email: 'owner@test.local', full_name: 'Owner', role: 'gym_owner', sub_roles: [], custom_avatar_url: null }],
    ['u-trainer', { id: 'u-trainer', sh_id: '1000000003', email: 'trainer@test.local', full_name: 'Trainer', role: 'gym_member', sub_roles: ['trainer'], custom_avatar_url: null }],
    ['u-member', { id: 'u-member', sh_id: '1000000004', email: 'member@test.local', full_name: 'Member', role: 'gym_member', sub_roles: [], custom_avatar_url: null }],
    ['u-ind', { id: 'u-ind', sh_id: '1000000005', email: 'ind@test.local', full_name: 'Athlete', role: 'individual', sub_roles: [], custom_avatar_url: null }]
  ]);

  const mockPool = createMockPool((sql, params) => {
    if (sql.includes('app.resolve_auth_by_jwt_user') || sql.includes('app.resolve_auth_by_id')) {
      const p = profiles.get(params[0]);
      if (!p) return { rows: [], rowCount: 0 };
      return {
        rows: [{
          id: p.id,
          email: p.email,
          db_role: p.role === 'super_admin' ? 'super_admin' : 'user',
          profile_role: p.role,
          is_active: true,
          is_verified: true
        }],
        rowCount: 1
      };
    }
    if (sql.includes('UPDATE public.user_profiles')) {
      const userId = params[0];
      const nextAvatar = params[1];
      const p = profiles.get(userId);
      if (!p) return { rows: [], rowCount: 0 };
      p.custom_avatar_url = nextAvatar;
      return {
        rows: [{
          ...p,
          user_id: p.id,
          subscription_tier: 'free',
          created_at: '2026-01-01T00:00:00Z',
          updated_at: '2026-01-02T00:00:00Z'
        }],
        rowCount: 1
      };
    }
    return { rows: [], rowCount: 0 };
  });

  initPgPool({ createPool: () => mockPool });
  const app = express();
  app.use(express.json({ limit: '10mb' }));
  app.use('/api/auth', authRouter);
  const srv = await startApp(app);

  try {
    for (const [userId, p] of profiles.entries()) {
      const token = signUserToken({ id: userId, email: p.email, role: p.role });

      // 1. Disguised/fake PNG rejected by magic-byte check -> 400
      const fakeRes = await fetch(`${srv.baseUrl}/api/auth/profile/avatar`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ imageData: FAKE_PNG_DATA_URL })
      });
      assert.equal(fakeRes.status, 400, `Fake PNG should be rejected for ${userId}`);

      // 2. Upload valid PNG -> 200, preserves shId
      const uploadRes = await fetch(`${srv.baseUrl}/api/auth/profile/avatar`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ imageData: VALID_PNG_DATA_URL })
      });
      assert.equal(uploadRes.status, 200, `PNG upload should succeed for ${userId}`);
      const uploadJson = await uploadRes.json();
      assert.equal(uploadJson.avatarUrl, VALID_PNG_DATA_URL);
      assert.equal(uploadJson.user.shId, p.sh_id, `SH ID must be preserved for ${userId}`);
      assert.equal(profiles.get(userId).custom_avatar_url, VALID_PNG_DATA_URL);

      // 3. Replace with valid JPEG -> 200
      const replaceRes = await fetch(`${srv.baseUrl}/api/auth/profile/avatar`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ imageData: VALID_JPEG_DATA_URL })
      });
      assert.equal(replaceRes.status, 200, `JPEG replace should succeed for ${userId}`);
      assert.equal(profiles.get(userId).custom_avatar_url, VALID_JPEG_DATA_URL);

      // 4. Remove avatar -> 200
      const delRes = await fetch(`${srv.baseUrl}/api/auth/profile/avatar`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${token}` }
      });
      assert.equal(delRes.status, 200, `Avatar delete should succeed for ${userId}`);
      assert.equal(profiles.get(userId).custom_avatar_url, null);
    }

    // 5. Unauthenticated upload rejected -> 401
    const unauthRes = await fetch(`${srv.baseUrl}/api/auth/profile/avatar`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ imageData: VALID_PNG_DATA_URL })
    });
    assert.equal(unauthRes.status, 401);
  } finally {
    await srv.close();
    await closePgPool();
    if (prevBackend === undefined) delete process.env.DB_BACKEND; else process.env.DB_BACKEND = prevBackend;
    if (prevUrl === undefined) delete process.env.RUNTIME_DATABASE_URL; else process.env.RUNTIME_DATABASE_URL = prevUrl;
  }
});
