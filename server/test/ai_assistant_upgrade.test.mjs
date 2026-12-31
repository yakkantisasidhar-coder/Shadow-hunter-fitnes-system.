// server/test/ai_assistant_upgrade.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import http from 'node:http';
import { initPgPool, closePgPool } from '../dist/db/pg.js';
import { aiRouter } from '../dist/routes/ai.js';
import { signUserToken } from '../dist/middleware/auth.js';

process.env.NODE_ENV = 'test';

const VALID_PNG =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const FAKE_PNG =
  'data:image/png;base64,' + Buffer.from('not a real png').toString('base64');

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

test('AI Assistant: PG live Gemini chat/vision parity, honest 503 when unconfigured, magic-byte validation, and auth guard', async () => {
  const prevBackend = process.env.DB_BACKEND;
  const prevUrl = process.env.RUNTIME_DATABASE_URL;
  const prevKey = process.env.GEMINI_API_KEY;
  const origFetch = globalThis.fetch;

  process.env.DB_BACKEND = 'postgres';
  process.env.RUNTIME_DATABASE_URL = 'postgresql://user:pass@localhost:5432/testdb';
  delete process.env.GEMINI_API_KEY;

  const chatRows = [];
  const mockPool = createMockPool((sql, params) => {
    if (sql.includes('app.resolve_auth_by_jwt_user') || sql.includes('app.resolve_auth_by_id')) {
      return {
        rows: [{ id: 'u-1', email: 'u1@test.local', db_role: 'user', profile_role: 'individual', is_active: true, is_verified: true }],
        rowCount: 1
      };
    }
    if (sql.includes('FROM public.user_profiles')) {
      return {
        rows: [{ id: 'u-1', user_id: 'u-1', sh_id: '1234567890', email: 'u1@test.local', full_name: 'Alex', role: 'individual', sub_roles: [], subscription_tier: 'free', created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z' }],
        rowCount: 1
      };
    }
    if (sql.includes('FROM public.chat_messages')) {
      return { rows: [...chatRows], rowCount: chatRows.length };
    }
    if (sql.includes('INSERT INTO public.chat_messages')) {
      const [id, user_id, role, content] = params;
      const row = { id, user_id, role, content, created_at: new Date().toISOString() };
      chatRows.push(row);
      return { rows: [row], rowCount: 1 };
    }
    return { rows: [], rowCount: 0 };
  });

  initPgPool({ createPool: () => mockPool });
  const app = express();
  app.use(express.json({ limit: '10mb' }));
  app.use('/api/ai', aiRouter);
  const srv = await startApp(app);

  try {
    const token = signUserToken({ id: 'u-1', email: 'u1@test.local', role: 'individual' });

    // 1. Unauthenticated blocked -> 401
    const unauth = await origFetch(`${srv.baseUrl}/api/ai/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: 'Hello' })
    });
    assert.equal(unauth.status, 401);

    // 2. Status reports honestly when GEMINI_API_KEY is missing
    const statusRes = await origFetch(`${srv.baseUrl}/api/ai/status`, {
      headers: { Authorization: `Bearer ${token}` }
    });
    assert.equal(statusRes.status, 200);
    const statusJson = await statusRes.json();
    assert.equal(statusJson.configured, false);
    assert.equal(statusJson.visionSupported, false);
    assert.equal(statusJson.imageGenConfigured, false);

    // 3. Chat fails honestly with 503 (never fakes a reply)
    const noKeyChat = await origFetch(`${srv.baseUrl}/api/ai/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ message: 'What is quantum computing?' })
    });
    assert.equal(noKeyChat.status, 503);

    // 4. Image generation fails closed with 503
    const noKeyImg = await origFetch(`${srv.baseUrl}/api/ai/generate-image`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ prompt: 'Modern gym motivation poster' })
    });
    assert.equal(noKeyImg.status, 503);

    // 5. Fake PNG rejected by magic bytes -> 400
    process.env.GEMINI_API_KEY = 'test-key-local-only';
    const fakeImg = await origFetch(`${srv.baseUrl}/api/ai/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ message: 'Analyze this', imageData: FAKE_PNG })
    });
    assert.equal(fakeImg.status, 400);

    // 6. Live Gemini Vision & multi-turn chat WORKS in PostgreSQL mode
    let sentInlineData = false;
    globalThis.fetch = async (url, init) => {
      if (String(url).includes('generativelanguage.googleapis.com')) {
        const body = JSON.parse(String(init.body));
        const lastTurn = body.contents[body.contents.length - 1];
        sentInlineData = Boolean(lastTurn.parts.some((p) => p.inline_data?.mime_type === 'image/png'));
        return new Response(
          JSON.stringify({
            candidates: [{ content: { parts: [{ text: 'That is a 1x1 PNG test image.' }] } }]
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return origFetch(url, init);
    };

    const liveRes = await origFetch(`${srv.baseUrl}/api/ai/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ message: 'What is in this image?', imageData: VALID_PNG })
    });
    assert.equal(liveRes.status, 200);
    const liveJson = await liveRes.json();
    assert.equal(liveJson.isLiveGemini, true);
    assert.equal(liveJson.visionUsed, true);
    assert.equal(sentInlineData, true);
    assert.equal(liveJson.reply.content, 'That is a 1x1 PNG test image.');
  } finally {
    globalThis.fetch = origFetch;
    await srv.close();
    await closePgPool();
    if (prevBackend === undefined) delete process.env.DB_BACKEND; else process.env.DB_BACKEND = prevBackend;
    if (prevUrl === undefined) delete process.env.RUNTIME_DATABASE_URL; else process.env.RUNTIME_DATABASE_URL = prevUrl;
    if (prevKey === undefined) delete process.env.GEMINI_API_KEY; else process.env.GEMINI_API_KEY = prevKey;
  }
});
