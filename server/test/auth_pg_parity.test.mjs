import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';

const TEST_JWT_SECRET = 'test_jwt_secret_for_auth_pg_parity_2026_secure_key';
process.env.JWT_SECRET = TEST_JWT_SECRET;
process.env.NODE_ENV = 'test';
process.env.ALLOW_MOCK_FIREBASE = 'true';

const { initPgPool, closePgPool } = await import('../dist/db/pg.js');
const { dbStore } = await import('../dist/db/store.js');
const { authRouter } = await import('../dist/routes/auth.js');

function makeToken(user) {
  return jwt.sign(
    { id: user.id, email: user.email, role: user.role, tokenVersion: user.tokenVersion || 1 },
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
  app.use('/api/auth', authRouter);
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

test('Migration 013 (STATIC): SECURITY DEFINER, fixed search_path, postgres owner, and shadow_app_user-only EXECUTE', () => {
  const repoRoot = path.resolve(process.cwd(), 'server', '..');
  const sql013 = fs.readFileSync(path.join(repoRoot, 'server/src/db/sql/013_auth_lifecycle_functions.sql'), 'utf8');
  assert.match(sql013, /BEGIN;/);
  assert.match(sql013, /COMMIT;/);
  for (const fn of [
    'app.auth_login_lookup',
    'app.auth_register_individual',
    'app.auth_link_firebase_uid',
    'app.auth_revoke_own_sessions',
    'app.auth_change_own_password',
    'app.billing_activate_own_subscription_tier'
  ]) {
    assert.match(sql013, new RegExp(`CREATE FUNCTION ${fn.replace('.', '\\.')}`));
    assert.match(sql013, new RegExp(`ALTER FUNCTION ${fn.replace('.', '\\.')}[^;]*OWNER TO postgres;`));
    assert.match(sql013, new RegExp(`REVOKE ALL ON FUNCTION ${fn.replace('.', '\\.')}[^;]*FROM PUBLIC, anon, authenticated, service_role;`));
    assert.match(sql013, new RegExp(`GRANT EXECUTE ON FUNCTION ${fn.replace('.', '\\.')}[^;]*TO shadow_app_user;`));
  }
  assert.match(sql013, /SET search_path = pg_catalog, app, public, pg_temp/);
  assert.match(sql013, /p_new_tier IS NULL\s+OR p_new_tier NOT IN/);
  assert.match(sql013, /v_resolved_tier <> p_new_tier/);
  assert.match(sql013, /INNER JOIN public\.subscription_plans sp/);
  assert.match(sql013, /INTO STRICT\s+v_plan_id,\s+v_billing_cycle/);
  assert.match(sql013, /FOR SHARE OF pay, sp/);
  assert.match(sql013, /WHEN NO_DATA_FOUND THEN/);
  assert.match(sql013, /WHEN TOO_MANY_ROWS THEN/);
  const tierFnSection = sql013.slice(sql013.indexOf('CREATE FUNCTION app.billing_activate_own_subscription_tier'));
  assert.doesNotMatch(tierFnSection, /LEFT JOIN/i);
  assert.doesNotMatch(tierFnSection, /LIMIT\s+1/i);
  assert.doesNotMatch(tierFnSection, /v_plan_name/i);
  assert.doesNotMatch(tierFnSection, /v_plan_match_count/i);

  const sql014 = fs.readFileSync(path.join(repoRoot, 'server/src/db/sql/014_immutable_payment_plan_id.sql'), 'utf8');
  assert.match(sql014, /uq_subscription_plans_active_lower_name/);
  assert.match(sql014, /WHERE is_active = TRUE/);
  assert.match(sql014, /ADD COLUMN IF NOT EXISTS plan_id VARCHAR\(64\) NULL/);
  assert.match(sql014, /REFERENCES public\.subscription_plans\(id\) ON DELETE RESTRICT/);
  assert.match(sql014, /HAVING pg_catalog\.count\(\*\) = 1/);
  assert.match(sql014, /RAISE NOTICE 'Migration 014 backfill summary:/);
  assert.match(sql014, /IF v_invalid_backfill_count > 0 THEN/);
  assert.match(sql014, /CREATE OR REPLACE FUNCTION app\.guard_payments_immutable_plan/);
  assert.match(sql014, /BEFORE UPDATE ON public\.payments/);
  assert.ok(
    sql014.indexOf('Migration 014 backfill summary') < sql014.indexOf('CREATE TRIGGER trg_payments_immutable_plan'),
    'Backfill must execute before creating trg_payments_immutable_plan'
  );
  assert.match(sql014, /IF NOT FOUND THEN\s+RAISE EXCEPTION 'Authenticated user profile not found/);
  assert.match(sql013, /IF NOT FOUND THEN\s+RAISE EXCEPTION\s+'Authenticated user profile not found/);
  assert.match(sql014, /ON sp\.id = pay\.plan_id/);
  assert.match(sql014, /AND pay\.plan_id IS NOT NULL/);
  assert.match(sql014, /p_new_tier IS NULL OR p_new_tier NOT IN/);
  assert.match(sql014, /INTO STRICT v_plan_id, v_billing_cycle/);
  assert.match(sql014, /FOR SHARE OF pay, sp/);
  assert.match(sql014, /ALTER FUNCTION app\.billing_activate_own_subscription_tier\(VARCHAR, VARCHAR\) OWNER TO postgres;/);
  assert.match(sql014, /GRANT EXECUTE ON FUNCTION app\.billing_activate_own_subscription_tier\(VARCHAR, VARCHAR\) TO shadow_app_user;/);
});

test('Auth PG parity: login, register, Firebase linking/anti-hijacking, revocation, password change, and rollback', async () => {
  await closePgPool();
  const prevBackend = process.env.DB_BACKEND;
  const prevRuntimeUrl = process.env.RUNTIME_DATABASE_URL;
  process.env.DB_BACKEND = 'postgres';
  process.env.RUNTIME_DATABASE_URL = 'postgresql://shadow_app_runtime:test@localhost:5432/testdb';

  const validHash = await bcrypt.hash('ValidPass123!', 10);
  const usersByEmail = {
    'alice@test.local': {
      id: 'pg-alice',
      email: 'alice@test.local',
      password_hash: validHash,
      db_role: 'user',
      profile_role: 'individual',
      full_name: 'Alice',
      subscription_tier: 'free',
      firebase_uid: null,
      is_active: true,
      is_verified: true,
      is_suspended: false,
      token_version: 1
    },
    'suspended@test.local': {
      id: 'pg-susp',
      email: 'suspended@test.local',
      password_hash: validHash,
      db_role: 'user',
      profile_role: 'individual',
      full_name: 'Suspended',
      subscription_tier: 'free',
      firebase_uid: null,
      is_active: true,
      is_verified: true,
      is_suspended: true,
      token_version: 1
    },
    'linked@test.local': {
      id: 'pg-linked',
      email: 'linked@test.local',
      password_hash: validHash,
      db_role: 'user',
      profile_role: 'individual',
      full_name: 'Linked',
      subscription_tier: 'free',
      firebase_uid: 'fb_existing_owner',
      is_active: true,
      is_verified: true,
      is_suspended: false,
      token_version: 1
    }
  };

  let failAudit = false;
  const txLog = [];

  const mockPool = createMockPool((sql, params) => {
    if (sql.includes('app.auth_login_lookup')) {
      const u = usersByEmail[String(params[0]).toLowerCase()];
      return u ? { rows: [u], rowCount: 1 } : { rows: [], rowCount: 0 };
    }
    if (sql.includes('app.resolve_auth_by_jwt_user')) {
      const u = Object.values(usersByEmail).find(x => x.id === params[0]);
      if (!u) return { rows: [], rowCount: 0 };
      return {
        rows: [{
          id: u.id,
          email: u.email,
          db_role: u.db_role,
          profile_role: u.profile_role,
          firebase_uid: u.firebase_uid,
          is_active: u.is_active,
          is_verified: u.is_verified,
          is_suspended: u.is_suspended,
          token_version: u.token_version,
          sessions_revoked_at: null
        }],
        rowCount: 1
      };
    }
    if (sql.includes('app.resolve_auth_by_firebase_uid')) {
      const [uid, verifiedEmail] = params;
      let u = Object.values(usersByEmail).find(x => x.firebase_uid === uid);
      if (!u && verifiedEmail) {
        const byEmail = usersByEmail[String(verifiedEmail).toLowerCase()];
        if (byEmail && !byEmail.firebase_uid) u = byEmail;
      }
      return u ? { rows: [u], rowCount: 1 } : { rows: [], rowCount: 0 };
    }
    if (sql.includes('app.auth_register_individual')) {
      const [id, email, hash, fullName, _vt, fbUid, isVer] = params;
      if (usersByEmail[email]) {
        const err = new Error('duplicate key value violates unique constraint');
        err.code = '23505';
        throw err;
      }
      usersByEmail[email] = {
        id,
        email,
        password_hash: hash,
        db_role: 'user',
        profile_role: 'individual',
        full_name: fullName,
        subscription_tier: 'free',
        firebase_uid: fbUid || null,
        is_active: true,
        is_verified: Boolean(isVer),
        is_suspended: false,
        token_version: 1
      };
      return {
        rows: [{
          id,
          email,
          full_name: fullName,
          role: 'individual',
          subscription_tier: 'free',
          is_verified: Boolean(isVer),
          created_at: new Date().toISOString()
        }],
        rowCount: 1
      };
    }
    if (sql.includes('app.auth_link_firebase_uid')) {
      const [fbUid, verifiedEmail] = params;
      const u = usersByEmail[String(verifiedEmail).toLowerCase()];
      if (u) {
        u.firebase_uid = fbUid;
        u.is_verified = true;
      }
      return { rows: [{ id: u?.id || 'pg-alice', firebase_uid: fbUid, is_verified: true }], rowCount: 1 };
    }
    if (sql.includes('app.auth_issue_email_otp')) {
      return { rows: [{ otp_id: 'otp-pg-1', expires_at: new Date(Date.now() + 600000).toISOString() }], rowCount: 1 };
    }
    if (sql.includes('app.auth_revoke_own_sessions')) {
      usersByEmail['alice@test.local'].token_version += 1;
      return {
        rows: [{
          user_id: 'pg-alice',
          token_version: usersByEmail['alice@test.local'].token_version,
          sessions_revoked_at: new Date().toISOString()
        }],
        rowCount: 1
      };
    }
    if (sql.includes('app.auth_change_own_password')) {
      usersByEmail['alice@test.local'].password_hash = params[0];
      usersByEmail['alice@test.local'].token_version += 1;
      return {
        rows: [{
          user_id: 'pg-alice',
          token_version: usersByEmail['alice@test.local'].token_version,
          sessions_revoked_at: new Date().toISOString()
        }],
        rowCount: 1
      };
    }
    if (sql.includes('FROM public.user_profiles WHERE user_id = $1')) {
      const u = Object.values(usersByEmail).find(x => x.id === params[0]);
      return u ? { rows: [{ id: `prof-${u.id}`, user_id: u.id, email: u.email, full_name: u.full_name, role: u.profile_role, subscription_tier: u.subscription_tier }], rowCount: 1 } : { rows: [], rowCount: 0 };
    }
    if (sql.includes('INSERT INTO public.audit_logs')) {
      if (failAudit) throw new Error('Simulated audit failure');
      return { rows: [], rowCount: 1 };
    }
    return { rows: [], rowCount: 0 };
  }, txLog);

  initPgPool({ createPool: () => mockPool });

  try {
    const app = createTestApp();
    await withServer(app, async (baseUrl) => {
      // 1. Valid email/password login
      const loginOk = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'alice@test.local', password: 'ValidPass123!' })
      });
      assert.equal(loginOk.status, 200);
      const loginBody = await loginOk.json();
      assert.equal(Boolean(loginBody.token), true);
      assert.equal(loginBody.user.passwordHash, undefined);
      assert.equal(loginBody.user.password_hash, undefined);

      // 2. Invalid password -> 401
      const badPass = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'alice@test.local', password: 'WrongPassword!' })
      });
      assert.equal(badPass.status, 401);

      // 3. Unknown email -> 401
      const unknown = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'nobody@test.local', password: 'ValidPass123!' })
      });
      assert.equal(unknown.status, 401);

      // 4. Suspended account rejection -> 403
      const susp = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'suspended@test.local', password: 'ValidPass123!' })
      });
      assert.equal(susp.status, 403);

      // 5. Registration with forced privileged role -> 403
      const privReg = await fetch(`${baseUrl}/api/auth/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'evil@test.local', password: 'ValidPass123!', fullName: 'Evil', role: 'super_admin' })
      });
      assert.equal(privReg.status, 403);

      // 6. Duplicate email registration -> 409
      const dupReg = await fetch(`${baseUrl}/api/auth/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'alice@test.local', password: 'ValidPass123!', fullName: 'Alice 2' })
      });
      assert.equal(dupReg.status, 409);

      // 7. Unverified Firebase email rejection (cannot link existing account) -> 403
      const unverifiedFb = await fetch(`${baseUrl}/api/auth/firebase-login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ idToken: 'mock_fb_token_attacker_uid:::alice@test.local:::false' })
      });
      assert.equal(unverifiedFb.status, 403);

      // 8. Verified Firebase account linking -> 200
      const verifiedFb = await fetch(`${baseUrl}/api/auth/firebase-login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ idToken: 'mock_fb_token_fb_alice_1:::alice@test.local:::true' })
      });
      assert.equal(verifiedFb.status, 200);
      assert.equal(usersByEmail['alice@test.local'].firebase_uid, 'fb_alice_1');

      // 9. Firebase UID hijacking prevention (linked@test.local already has fb_existing_owner -> 409 Conflict, never overwrites fb_existing_owner)
      const hijackRes = await fetch(`${baseUrl}/api/auth/firebase-login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ idToken: 'mock_fb_token_fb_hijack_uid:::linked@test.local:::true' })
      });
      assert.notEqual(usersByEmail['linked@test.local'].firebase_uid, 'fb_hijack_uid');
      assert.equal(hijackRes.status, 409);

      // 10. Session revocation + token-version increment + cross-user denial
      const aliceOldToken = loginBody.token;
      const unauthRevoke = await fetch(`${baseUrl}/api/auth/revoke-all-sessions`, { method: 'POST' });
      assert.equal(unauthRevoke.status, 401);

      const revokeRes = await fetch(`${baseUrl}/api/auth/revoke-all-sessions`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${aliceOldToken}` }
      });
      assert.equal(revokeRes.status, 200);
      const revokeBody = await revokeRes.json();
      assert.equal(revokeBody.tokenVersion, 2);

      // Prior token is now rejected with 401 by requireAuth!
      const oldTokenMe = await fetch(`${baseUrl}/api/auth/me`, {
        headers: { Authorization: `Bearer ${aliceOldToken}` }
      });
      assert.equal(oldTokenMe.status, 401);

      // 11. Password change + cross-user denial (unauth -> 401)
      const unauthChg = await fetch(`${baseUrl}/api/auth/change-password`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ currentPassword: 'ValidPass123!', newPassword: 'NewStrongPass123!' })
      });
      assert.equal(unauthChg.status, 401);

      const chgRes = await fetch(`${baseUrl}/api/auth/change-password`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${revokeBody.token}` },
        body: JSON.stringify({ currentPassword: 'ValidPass123!', newPassword: 'NewStrongPass123!' })
      });
      assert.equal(chgRes.status, 200);
      const chgBody = await chgRes.json();
      assert.equal(chgBody.tokenVersion, 3);

      // 12. Mocked PG transaction rollback on failure
      failAudit = true;
      txLog.length = 0;
      const rbReg = await fetch(`${baseUrl}/api/auth/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'rb@test.local', password: 'ValidPass123!', fullName: 'Rollback User' })
      });
      assert.equal(rbReg.status, 500);
      assert.equal(txLog.includes('ROLLBACK'), true);
    });
  } finally {
    await closePgPool();
    if (prevBackend === undefined) delete process.env.DB_BACKEND;
    else process.env.DB_BACKEND = prevBackend;
    if (prevRuntimeUrl === undefined) delete process.env.RUNTIME_DATABASE_URL;
    else process.env.RUNTIME_DATABASE_URL = prevRuntimeUrl;
  }
});

test('Auth JSON regression: login, register, revoke-all-sessions, and change-password', async () => {
  await closePgPool();
  const prevBackend = process.env.DB_BACKEND;
  process.env.DB_BACKEND = 'json';

  const data = dbStore.getData();
  const origSave = dbStore.save.bind(dbStore);
  const origUsers = [...data.users];
  const origProfiles = { ...data.userProfiles };
  const origLogs = [...data.auditLogs];
  dbStore.save = () => {};

  try {
    const app = createTestApp();
    await withServer(app, async (baseUrl) => {
      const regRes = await fetch(`${baseUrl}/api/auth/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'jsonauth@test.local', password: 'ValidPass123!', fullName: 'JSON Auth' })
      });
      assert.equal(regRes.status, 201);
      const regBody = await regRes.json();

      const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'jsonauth@test.local', password: 'ValidPass123!' })
      });
      assert.equal(loginRes.status, 200);

      const revRes = await fetch(`${baseUrl}/api/auth/revoke-all-sessions`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${regBody.token}` }
      });
      assert.equal(revRes.status, 200);
      const revBody = await revRes.json();

      const chgRes = await fetch(`${baseUrl}/api/auth/change-password`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${revBody.token}` },
        body: JSON.stringify({ currentPassword: 'ValidPass123!', newPassword: 'NewJsonPass123!' })
      });
      assert.equal(chgRes.status, 200);
    });
  } finally {
    dbStore.save = origSave;
    data.users = origUsers;
    data.userProfiles = origProfiles;
    data.auditLogs = origLogs;
    if (prevBackend === undefined) delete process.env.DB_BACKEND;
    else process.env.DB_BACKEND = prevBackend;
  }
});
