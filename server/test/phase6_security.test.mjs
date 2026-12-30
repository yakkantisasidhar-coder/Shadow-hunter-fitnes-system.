// server/test/phase6_security.test.mjs
// Phase 6 Security Regression Tests (Static + Mocked)
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const AUTH_ROUTES_PATH = path.resolve(__dirname, '../src/routes/auth.ts');
const AUTH_MW_PATH = path.resolve(__dirname, '../src/middleware/auth.ts');
const FIREBASE_CFG_PATH = path.resolve(__dirname, '../src/config/firebase.ts');
const SUBSCRIPTIONS_PATH = path.resolve(__dirname, '../src/routes/subscriptions.ts');
const MIGRATION_010_PATH = path.resolve(__dirname, '../src/db/sql/010_phase6_security_hardening.sql');

test('P6-01 (STATIC). Public /register rejects privileged roles and assigns individual only', () => {
  const src = fs.readFileSync(AUTH_ROUTES_PATH, 'utf8');
  assert.match(src, /if \(role !== undefined && role !== 'individual'\)/);
  assert.match(src, /const assignedRole: UserProfile\['role'\] = 'individual';/);
  assert.equal(/role:\s*role as UserProfile\['role'\]/.test(src), false);
});

test('P6-02 (STATIC). /forgot-password never leaks resetToken, uses CSPRNG & SHA-256 hash, and /reset-password revokes sessions', () => {
  const src = fs.readFileSync(AUTH_ROUTES_PATH, 'utf8');
  assert.equal(src.includes('simulatedResetToken'), false);
  assert.match(src, /const resetToken = crypto\.randomBytes\(32\)\.toString\('hex'\);/);
  assert.match(src, /resetToken:\s*resetTokenHash/);
  assert.match(src, /findUserByResetToken\(hashToken\(token\)\)/);
  assert.match(src, /newPassword\.length < 10/);
});

test('P6-03 (STATIC). /firebase-login requires emailVerified === true before email matching/linking', () => {
  const src = fs.readFileSync(AUTH_ROUTES_PATH, 'utf8');
  assert.match(src, /if \(!existingUser && emailVerified === true && firebaseEmail\)/);
  assert.match(src, /if \(emailVerified !== true\) \{\s*return res\.status\(403\)/);
  assert.match(src, /crypto\.randomBytes\(32\)\.toString\('hex'\)/);
});

test('P6-08 & P6-09 (STATIC). auth.ts enforces PG isSuspended + session revocation and strict JSON tokenVersion', () => {
  const src = fs.readFileSync(AUTH_MW_PATH, 'utf8');
  assert.match(src, /!resolved\.isActive \|\| resolved\.isSuspended/);
  assert.match(src, /resolved\.sessionsRevokedAt && decoded\.iat/);
  assert.match(src, /resolved\.tokenVersion && \(!decoded\.tokenVersion \|\| decoded\.tokenVersion < resolved\.tokenVersion\)/);
  assert.match(src, /profile\?\.tokenVersion && \(!decoded\.tokenVersion \|\| decoded\.tokenVersion < profile\.tokenVersion\)/);
});

test('P6-12 & P6-13 (STATIC). Firebase verifies revocation in production and restricts mock_fb_token_ strictly to test opt-in', () => {
  const src = fs.readFileSync(FIREBASE_CFG_PATH, 'utf8');
  assert.match(src, /verifyIdToken\(token, process\.env\.NODE_ENV === 'production'\)/);
  assert.match(src, /process\.env\.NODE_ENV === 'test' &&\s*process\.env\.ALLOW_MOCK_FIREBASE === 'true'/);
  assert.equal(/process\.env\.NODE_ENV !== 'production' && token\.startsWith\('mock_fb_token_'\)/.test(src), false);
});

test('P6-14, P6-20, P6-23, P6-24 (STATIC). Profile allowlist, no static JWT secret, password policy, switch-account gate', () => {
  const authRoutes = fs.readFileSync(AUTH_ROUTES_PATH, 'utf8');
  const authMw = fs.readFileSync(AUTH_MW_PATH, 'utf8');
  assert.match(authRoutes, /const allowedFields: Array<keyof UserProfile>/);
  assert.equal(/\.\.\.currentProfile,\s*\.\.\.req\.body/.test(authRoutes), false);
  assert.equal(authMw.includes('shadow_hunter_fitness_super_secure_jwt_secret_2025_prod_key'), false);
  assert.match(authMw, /crypto\.randomBytes\(32\)\.toString\('hex'\)/);
  assert.match(authRoutes, /process\.env\.NODE_ENV !== 'development' \|\| process\.env\.ENABLE_DEMO_SWITCH !== 'true'/);
});

test('P6-18 & P6-19 (STATIC). subscriptions.ts generates server-side orderId and deterministic webhook eventId', () => {
  const src = fs.readFileSync(SUBSCRIPTIONS_PATH, 'utf8');
  assert.match(src, /orderId: `order_test_\$\{Date\.now\(\)\}_\$\{crypto\.randomBytes\(6\)\.toString\('hex'\)\}`/);
  assert.match(src, /if \(status\.mode === 'unconfigured' && process\.env\.NODE_ENV === 'production'\)/);
  assert.match(src, /const eventId = \(req\.headers\['x-razorpay-event-id'\] as string\)\?\.trim\(\) \|\| `wh-sha256-\$\{rawHash\}`;/);
  assert.equal(/paymentEntity\?\.amount \? paymentEntity\.amount \/ 100 : 2999/.test(src), false);
});

test('P6-04..P6-17 (STATIC). Migration 010 SQL wraps in transaction and hardens all targeted DB objects', () => {
  const sql = fs.readFileSync(MIGRATION_010_PATH, 'utf8');
  assert.match(sql, /^[\s\S]*\bBEGIN;/);
  assert.match(sql, /\bCOMMIT;\s*$/);
  assert.match(sql, /CREATE TABLE IF NOT EXISTS app\.schema_migrations/);
  assert.match(sql, /ADD COLUMN IF NOT EXISTS token_version/);
  assert.match(sql, /ADD COLUMN IF NOT EXISTS sessions_revoked_at/);
  assert.match(sql, /COALESCE\(p\.is_suspended, FALSE\) AS is_suspended/);
  assert.match(sql, /trg_guard_users_privileged_columns/);
  assert.match(sql, /trg_guard_user_profiles_privileged_columns/);
  assert.match(sql, /policy_audit_logs_insert_hardened/);
  assert.match(sql, /Cannot book a class on behalf of another user/);
  assert.match(sql, /Verified email match or gym administrator approval required/);
  assert.match(sql, /CREATE OR REPLACE VIEW public\.trainer_public_profiles/);
  assert.equal(/app\.has_gym_role\([^)]*ARRAY\[/.test(sql) && !/VARIADIC ARRAY\[/.test(sql), false);
});
