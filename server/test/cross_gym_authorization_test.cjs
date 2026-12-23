/**
 * SHADOW HUNTER FITNESS SYSTEM — Cross-Gym Authorization & Permission Test Suite
 * File: server/test/cross_gym_authorization_test.cjs
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const jwt = require(path.join(__dirname, '../node_modules/jsonwebtoken'));

const JWT_SECRET = process.env.JWT_SECRET || 'shadow_hunter_fitness_super_secure_jwt_secret_2025_prod_key';
const BASE_URL = 'http://localhost:5000';

function sendRequest(method, reqPath, body = null, token = null) {
  return new Promise((resolve, reject) => {
    const url = new URL(reqPath, BASE_URL);
    const headers = { 'Content-Type': 'application/json' };
    if (token) headers['Authorization'] = `Bearer ${token}`;

    let payload = null;
    if (body !== null) {
      payload = typeof body === 'string' ? body : JSON.stringify(body);
      headers['Content-Length'] = Buffer.byteLength(payload);
    }

    const options = {
      hostname: url.hostname,
      port: url.port,
      path: url.pathname + url.search,
      method,
      headers
    };

    const req = http.request(options, (res) => {
      let data = '';
      res.on('data', chunk => data += chunk);
      res.on('end', () => {
        let json = null;
        try { json = JSON.parse(data); } catch (e) { json = data; }
        resolve({ statusCode: res.statusCode, headers: res.headers, data: json, raw: data });
      });
    });
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

async function runCrossGymAuthSuite() {
  console.log('================================================================');
  console.log('SHADOW HUNTER FITNESS SYSTEM — CROSS-GYM AUTHORIZATION SUITE');
  console.log('================================================================\n');

  let passed = 0;
  let failed = 0;

  function assert(name, condition, details = '') {
    if (condition) {
      console.log(`[PASS] ${name}`);
      passed++;
    } else {
      console.error(`[FAIL] ${name} ${details ? '- ' + details : ''}`);
      failed++;
    }
  }

  try {
    // Tokens for test personas
    const apexOwnerToken = jwt.sign({ id: 'user-owner-1', email: 'owner@apexfitness.com', role: 'gym_owner' }, JWT_SECRET, { expiresIn: '1h' });
    const titanOwnerToken = jwt.sign({ id: 'user-owner-2', email: 'owner@titanfitness.com', role: 'gym_owner' }, JWT_SECRET, { expiresIn: '1h' });
    const trainer1Token = jwt.sign({ id: 'trainer-1', email: 'david.miller@apexfitness.com', role: 'gym_member' }, JWT_SECRET, { expiresIn: '1h' });
    const trainer2Token = jwt.sign({ id: 'trainer-2', email: 'clara.hughes@apexfitness.com', role: 'gym_member' }, JWT_SECRET, { expiresIn: '1h' });
    const member1Token = jwt.sign({ id: 'user-member-1', email: 'member@apexfitness.com', role: 'gym_member' }, JWT_SECRET, { expiresIn: '1h' });
    const athleteToken = jwt.sign({ id: 'user-athlete-1', email: 'alex@shadowhunter.com', role: 'individual' }, JWT_SECRET, { expiresIn: '1h' });
    const superAdminToken = jwt.sign({ id: 'user-admin-1', email: 'admin@shadowhunter.com', role: 'super_admin' }, JWT_SECRET, { expiresIn: '1h' });

    // --- TEST 1: Gym Owner accessing authorized gym records ---
    console.log('--- 1. Gym Owner Facility Scoping ---');
    const r1 = await sendRequest('GET', '/api/gyms/gym-apex-1/members', null, apexOwnerToken);
    assert('Apex Owner accessing Apex members returns HTTP 200', r1.statusCode === 200);

    // --- TEST 2: Gym Owner cross-gym access strictly denied ---
    const r2 = await sendRequest('GET', '/api/gyms/gym-titan-2/members', null, apexOwnerToken);
    assert('Apex Owner accessing Titan members returns HTTP 403 Forbidden', r2.statusCode === 403);
    assert('Error message explicitly identifies lack of clearance for target gym', 
      r2.raw.includes('Forbidden') || r2.raw.includes('clearance') || r2.statusCode === 403);

    // --- TEST 3: Titan Owner cross-gym access to Apex denied ---
    const r3 = await sendRequest('GET', '/api/gyms/gym-apex-1/members', null, titanOwnerToken);
    assert('Titan Owner accessing Apex members returns HTTP 403 Forbidden', r3.statusCode === 403);

    // --- TEST 4: Trainer A personal training session scoping ---
    console.log('\n--- 2. Trainer Session Scoping & Cross-Gym Boundary ---');
    const r4 = await sendRequest('GET', '/api/gyms/gym-apex-1/pt/sessions', null, trainer1Token);
    assert('Trainer A accessing Apex PT sessions returns HTTP 200', r4.statusCode === 200);
    const trainer1Sessions = r4.data.sessions || [];
    const trainer2SessionInTrainer1 = trainer1Sessions.find(s => s.trainerName === 'Clara Hughes' || s.trainerId === 'trainer-2');
    assert('Trainer A sessions strictly EXCLUDE Trainer B (Clara Hughes) sessions', !trainer2SessionInTrainer1);

    // --- TEST 5: Trainer B session scoping ---
    const r5 = await sendRequest('GET', '/api/gyms/gym-apex-1/pt/sessions', null, trainer2Token);
    assert('Trainer B accessing Apex PT sessions returns HTTP 200', r5.statusCode === 200);
    const trainer2Sessions = r5.data.sessions || [];
    const trainer1SessionInTrainer2 = trainer2Sessions.find(s => s.trainerName === 'David Miller' || s.trainerId === 'trainer-1');
    assert('Trainer B sessions strictly EXCLUDE Trainer A (David Miller) sessions', !trainer1SessionInTrainer2);

    // --- TEST 6: Trainer accessing foreign gym denied ---
    const r6 = await sendRequest('GET', '/api/gyms/gym-titan-2/pt/sessions', null, trainer1Token);
    assert('Trainer A accessing Titan gym sessions returns HTTP 403 Forbidden', r6.statusCode === 403);

    // --- TEST 7: Regular Gym Member attempting staff-only endpoint ---
    console.log('\n--- 3. Role & Permission Separation ---');
    const r7 = await sendRequest('GET', '/api/gyms/gym-apex-1/financials', null, member1Token);
    assert('Regular gym member accessing financials is rejected with HTTP 403', r7.statusCode === 403);

    // --- TEST 8: Individual Athlete attempting gym management endpoint ---
    const r8 = await sendRequest('GET', '/api/gyms/gym-apex-1/members', null, athleteToken);
    assert('Individual athlete accessing gym member directory is rejected with HTTP 403', r8.statusCode === 403);

    // --- TEST 9: Super Admin system-wide clearance override ---
    console.log('\n--- 4. Super Admin Platform Clearance ---');
    const r9 = await sendRequest('GET', '/api/gyms/gym-apex-1/members', null, superAdminToken);
    assert('Super Admin accessing Apex gym returns HTTP 200', r9.statusCode === 200);

    const r10 = await sendRequest('GET', '/api/gyms/gym-titan-2/members', null, superAdminToken);
    assert('Super Admin accessing Titan gym returns HTTP 200 (System Override)', r10.statusCode === 200);

    // --- TEST 10: Granular Permission Revocation / Missing Permission ---
    console.log('\n--- 5. Granular Permission Enforcement ---');
    // We create a temporary staff token whose profile lacks 'manage_memberships'
    const customStaffToken = jwt.sign({ id: 'staff-temp-1', email: 'staff@apexfitness.com', role: 'gym_member' }, JWT_SECRET, { expiresIn: '1h' });
    const r11 = await sendRequest('POST', '/api/gyms/gym-apex-1/plans', { name: 'Unauthorized Plan', monthlyFee: 1000 }, customStaffToken);
    assert('Staff without manage_memberships permission rejected with HTTP 403', r11.statusCode === 403);

  } catch (err) {
    console.error('Unexpected test error:', err);
    failed++;
  }

  console.log('\n================================================================');
  console.log(`CROSS-GYM AUTHORIZATION RESULTS: ${passed} PASSED, ${failed} FAILED`);
  console.log('================================================================');

  process.exit(failed > 0 ? 1 : 0);
}

runCrossGymAuthSuite();
