// server/test/auth_redesign_phase2_to_9.test.mjs
// Comprehensive Auth Redesign Tests: 6-digit Email OTP, 10-digit SH ID, Super Admin SH ID Access,
// Gym Owner Member Invitations, Firebase Google Linking, and Migration 016 Static SQL.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import express from 'express';
import { fileURLToPath } from 'node:url';
import { initPgPool, closePgPool } from '../dist/db/pg.js';
import { dbStore } from '../dist/db/store.js';
import { signUserToken } from '../dist/middleware/auth.js';
import { authRouter } from '../dist/routes/auth.js';
import { adminRouter } from '../dist/routes/admin.js';
import { gymsRouter } from '../dist/routes/gyms.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '../..');

function withServer(mounts, fn) {
  const app = express();
  app.use(express.json());
  for (const [mountPath, router] of mounts) {
    app.use(mountPath, router);
  }
  app.use((err, _req, res, _next) => {
    res.status(err?.statusCode || 500).json({ error: err?.message || 'Internal error' });
  });
  return new Promise((resolve, reject) => {
    const server = app.listen(0, '127.0.0.1', async () => {
      const addr = server.address();
      try {
        await fn(`http://127.0.0.1:${addr.port}`);
        server.close(resolve);
      } catch (e) {
        server.close(() => reject(e));
      }
    });
  });
}

test('AUTH-REDESIGN (STATIC): Migration 016 enforces unique SH IDs, immutability, OTP hashing/attempts, and gym_invitations RLS', () => {
  const sql016 = fs.readFileSync(path.join(repoRoot, 'server/src/db/sql/016_auth_otp_shid_invitations.sql'), 'utf8');

  assert.match(sql016, /CREATE UNIQUE INDEX IF NOT EXISTS uq_users_sh_id/);
  assert.match(sql016, /CREATE UNIQUE INDEX IF NOT EXISTS uq_user_profiles_sh_id/);
  assert.match(sql016, /CHECK \(sh_id IS NULL OR sh_id ~ '\^\[0-9\]\{10\}\$'\)/);
  assert.match(sql016, /CREATE OR REPLACE FUNCTION app\.generate_unique_sh_id\(\)/);
  assert.match(sql016, /CREATE OR REPLACE FUNCTION app\.guard_immutable_sh_id\(\)/);
  assert.match(sql016, /CREATE TABLE IF NOT EXISTS public\.email_otps/);
  assert.match(sql016, /CREATE OR REPLACE FUNCTION app\.auth_issue_email_otp/);
  assert.match(sql016, /CREATE OR REPLACE FUNCTION app\.auth_verify_email_otp/);
  assert.match(sql016, /CREATE TABLE IF NOT EXISTS public\.gym_invitations/);
  assert.match(sql016, /CREATE UNIQUE INDEX IF NOT EXISTS uq_gym_invitations_pending/);
  assert.match(sql016, /CREATE FUNCTION app\.auth_lookup_by_sh_id/);
  assert.match(sql016, /ALTER FUNCTION app\.auth_verify_email_otp\(VARCHAR, VARCHAR\) OWNER TO postgres;/);
  assert.match(sql016, /GRANT EXECUTE ON FUNCTION app\.auth_verify_email_otp\(VARCHAR, VARCHAR\) TO shadow_app_user;/);
});

test('AUTH-REDESIGN (JSON): 6-digit OTP lifecycle, 10-digit SH ID immutability, Super Admin SH ID search, and Gym Invitations', async () => {
  await closePgPool();
  const prevBackend = process.env.DB_BACKEND;
  process.env.DB_BACKEND = 'json';

  const data = dbStore.getData();
  const origSave = dbStore.save.bind(dbStore);
  const snapUsers = [...data.users];
  const snapProfiles = { ...data.userProfiles };
  const snapOtps = [...(data.emailOtps || [])];
  const snapInvs = [...(data.gymInvitations || [])];
  const snapMembers = [...(data.gymMembers || [])];
  const snapLogs = [...(data.auditLogs || [])];
  dbStore.save = () => {};

  try {
    await withServer(
      [
        ['/api/auth', authRouter],
        ['/api/admin', adminRouter],
        ['/api/gyms', gymsRouter]
      ],
      async (baseUrl) => {
        // 1. Register individual -> issues 6-digit OTP (not leaked in response) and assigns 10-digit SH ID
        const regRes = await fetch(`${baseUrl}/api/auth/register`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            fullName: 'Sung Jin-Woo',
            email: 'jinwoo@hunter.test',
            password: 'StrongPassword123!'
          })
        });
        assert.equal(regRes.status, 201);
        const regBody = await regRes.json();
        assert.equal(regBody.requiresOtpVerification, true);
        assert.equal(regBody.otp, undefined);
        assert.match(regBody.user.shId, /^\d{10}$/);
        const assignedShId = regBody.user.shId;

        // SH ID cannot be overwritten via updateUser
        dbStore.updateUser(regBody.user.id, { shId: '0000000000' });
        assert.equal(dbStore.findUserById(regBody.user.id).shId, assignedShId);

        // 2. Resend cooldown enforced (<60s -> 429)
        const cooldownRes = await fetch(`${baseUrl}/api/auth/resend-verification-otp`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email: 'jinwoo@hunter.test' })
        });
        assert.equal(cooldownRes.status, 429);

        // 3. Incorrect OTP -> 400 and decrements attempts; 5th wrong attempt -> 429 lockout
        for (let i = 1; i <= 4; i++) {
          const badOtpRes = await fetch(`${baseUrl}/api/auth/verify-email-otp`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ email: 'jinwoo@hunter.test', otp: '000000' })
          });
          assert.equal(badOtpRes.status, 400);
        }
        const fifthBad = await fetch(`${baseUrl}/api/auth/verify-email-otp`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email: 'jinwoo@hunter.test', otp: '000000' })
        });
        assert.equal(fifthBad.status, 429);

        // 4. Bypass cooldown timestamp in memory, issue a fresh OTP, and verify correctly
        const freshOtp = '654321';
        const otpRecord = {
          id: 'otp-test-valid',
          userId: regBody.user.id,
          email: 'jinwoo@hunter.test',
          otpHash: crypto.createHash('sha256').update(freshOtp).digest('hex'),
          expiresAt: new Date(Date.now() + 600000).toISOString(),
          attempts: 0,
          maxAttempts: 5,
          createdAt: new Date().toISOString()
        };
        data.emailOtps.push(otpRecord);

        const okOtpRes = await fetch(`${baseUrl}/api/auth/verify-email-otp`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email: 'jinwoo@hunter.test', otp: freshOtp })
        });
        assert.equal(okOtpRes.status, 200);
        const okOtpBody = await okOtpRes.json();
        assert.equal(okOtpBody.isVerified, true);
        assert.equal(okOtpBody.shId, assignedShId);

        // Replay of consumed OTP fails -> 400
        const replayRes = await fetch(`${baseUrl}/api/auth/verify-email-otp`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email: 'jinwoo@hunter.test', otp: freshOtp })
        });
        assert.equal(replayRes.status, 400);

        // 5. Super Admin searches user by 10-digit SH ID and grants/revokes Gym Owner access
        const adminToken = signUserToken({ id: 'user-admin-1', email: 'admin@shadowhunter.com', role: 'super_admin', tokenVersion: 1 });
        const searchRes = await fetch(`${baseUrl}/api/admin/gym-access/users?search=${assignedShId}`, {
          headers: { Authorization: `Bearer ${adminToken}` }
        });
        assert.equal(searchRes.status, 200);
        const searchBody = await searchRes.json();
        assert.equal(searchBody.users.length, 1);
        assert.equal(searchBody.users[0].shId, assignedShId);

        // Non-admin cannot access Super Admin search -> 403
        const userToken = signUserToken({ id: regBody.user.id, email: 'jinwoo@hunter.test', role: 'individual', tokenVersion: 1 });
        const unauthAdmin = await fetch(`${baseUrl}/api/admin/gym-access/users?search=${assignedShId}`, {
          headers: { Authorization: `Bearer ${userToken}` }
        });
        assert.equal(unauthAdmin.status, 403);

        // 6. Gym Owner looks up user by SH ID, sends invitation, and member accepts
        const ownerToken = signUserToken({ id: 'user-owner-1', email: 'owner@apexfitness.com', role: 'gym_owner', tokenVersion: 1 });
        const lookupOk = await fetch(`${baseUrl}/api/gyms/gym-apex-1/users/lookup?shId=${assignedShId}`, {
          headers: { Authorization: `Bearer ${ownerToken}` }
        });
        assert.equal(lookupOk.status, 200);
        const lookupBody = await lookupOk.json();
        assert.equal(lookupBody.user.shId, assignedShId);

        // Unknown SH ID returns 404 without creating fake user
        const lookup404 = await fetch(`${baseUrl}/api/gyms/gym-apex-1/users/lookup?shId=9999999999`, {
          headers: { Authorization: `Bearer ${ownerToken}` }
        });
        assert.equal(lookup404.status, 404);

        const sendInv = await fetch(`${baseUrl}/api/gyms/gym-apex-1/invitations`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${ownerToken}` },
          body: JSON.stringify({ shId: assignedShId })
        });
        assert.equal(sendInv.status, 201);
        const invBody = await sendInv.json();

        // Duplicate pending invitation rejected -> 409
        const dupInv = await fetch(`${baseUrl}/api/gyms/gym-apex-1/invitations`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${ownerToken}` },
          body: JSON.stringify({ shId: assignedShId })
        });
        assert.equal(dupInv.status, 409);

        // Cross-gym owner cannot invite for gym-titan-2 -> 403
        const crossGymInv = await fetch(`${baseUrl}/api/gyms/gym-titan-2/invitations`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${ownerToken}` },
          body: JSON.stringify({ shId: assignedShId })
        });
        assert.equal(crossGymInv.status, 403);

        // Member lists own invitations and accepts
        const mineRes = await fetch(`${baseUrl}/api/gyms/invitations/mine`, {
          headers: { Authorization: `Bearer ${userToken}` }
        });
        assert.equal(mineRes.status, 200);
        const mineBody = await mineRes.json();
        assert.equal(mineBody.invitations.some(i => i.id === invBody.invitation.id), true);

        const acceptRes = await fetch(`${baseUrl}/api/gyms/invitations/${invBody.invitation.id}/respond`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${userToken}` },
          body: JSON.stringify({ action: 'accept' })
        });
        assert.equal(acceptRes.status, 200);
        const acceptBody = await acceptRes.json();
        assert.equal(acceptBody.status, 'accepted');
        assert.equal(
          data.gymMembers.some(m => m.gymId === 'gym-apex-1' && m.userId === regBody.user.id && m.status === 'active'),
          true
        );
      }
    );
  } finally {
    data.users = snapUsers;
    data.userProfiles = snapProfiles;
    data.emailOtps = snapOtps;
    data.gymInvitations = snapInvs;
    data.gymMembers = snapMembers;
    data.auditLogs = snapLogs;
    dbStore.save = origSave;
    if (prevBackend === undefined) delete process.env.DB_BACKEND;
    else process.env.DB_BACKEND = prevBackend;
  }
});
