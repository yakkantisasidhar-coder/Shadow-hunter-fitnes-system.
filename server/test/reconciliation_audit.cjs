const http = require('http');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

// Load environment from server/.env or root .env
const envPath = fs.existsSync(path.join(__dirname, '../.env')) 
  ? path.join(__dirname, '../.env') 
  : path.join(__dirname, '../../.env');
const envContent = fs.readFileSync(envPath, 'utf8');
const env = {};
envContent.split('\n').forEach(line => {
  const [k, ...v] = line.trim().split('=');
  if (k) env[k.trim()] = v.join('=').trim();
});

const APP_SECRET = env.META_WA_APP_SECRET || 'shadow_hunter_meta_wa_secret_2026_test';
const JWT_SECRET = env.JWT_SECRET || 'shadow_hunter_fitness_super_secure_jwt_secret_2025_prod_key';

const jwt = require(path.join(__dirname, '../node_modules/jsonwebtoken'));
const bcrypt = require(path.join(__dirname, '../node_modules/bcryptjs'));

// Helper to ensure test accounts exist in db.json
const dbPath = path.join(__dirname, '../data/db.json');
const db = JSON.parse(fs.readFileSync(dbPath, 'utf8'));

let dbChanged = false;
const trainerHash = bcrypt.hashSync('TrainerPass123!', 10);
const ownerHash = bcrypt.hashSync('OwnerPass123!', 10);

if (!db.users.find(u => u.id === 'trainer-1')) {
  db.users.push({ id: 'trainer-1', email: 'david.miller@apexfitness.com', passwordHash: trainerHash, role: 'gym_member', isVerified: true });
  dbChanged = true;
}
if (!db.users.find(u => u.id === 'trainer-2')) {
  db.users.push({ id: 'trainer-2', email: 'clara.hughes@apexfitness.com', passwordHash: trainerHash, role: 'gym_member', isVerified: true });
  dbChanged = true;
}
if (!db.users.find(u => u.id === 'user-owner-2')) {
  db.users.push({ id: 'user-owner-2', email: 'owner@titanfitness.com', passwordHash: ownerHash, role: 'gym_owner', isVerified: true });
  dbChanged = true;
}

if (!db.userProfiles['trainer-1']) {
  db.userProfiles['trainer-1'] = {
    id: 'trainer-1',
    email: 'david.miller@apexfitness.com',
    fullName: 'David Miller',
    role: 'gym_member',
    subRoles: ['trainer'],
    gymId: 'gym-apex-1',
    gymName: 'Apex Performance Athletic Club',
    gymStatus: 'approved'
  };
  dbChanged = true;
}
if (!db.userProfiles['trainer-2']) {
  db.userProfiles['trainer-2'] = {
    id: 'trainer-2',
    email: 'clara.hughes@apexfitness.com',
    fullName: 'Clara Hughes',
    role: 'gym_member',
    subRoles: ['trainer'],
    gymId: 'gym-apex-1',
    gymName: 'Apex Performance Athletic Club',
    gymStatus: 'approved'
  };
  dbChanged = true;
}
if (!db.userProfiles['user-owner-2']) {
  db.userProfiles['user-owner-2'] = {
    id: 'user-owner-2',
    email: 'owner@titanfitness.com',
    fullName: 'Marcus Vance',
    role: 'gym_owner',
    gymId: 'gym-titan-2',
    gymName: 'Titan Commercial Health Club',
    gymStatus: 'approved',
    gymAccess: {
      'gym-titan-2': {
        gymId: 'gym-titan-2',
        gymName: 'Titan Commercial Health Club',
        role: 'gym_owner',
        status: 'active',
        permissions: ['view_members', 'manage_members', 'manage_trainers', 'view_financials', 'manage_financials', 'manage_subscriptions', 'manage_personal_training']
      }
    }
  };
  dbChanged = true;
}

if (dbChanged) {
  fs.writeFileSync(dbPath, JSON.stringify(db, null, 2));
  console.log('[DB] Synchronized trainer-1, trainer-2, and user-owner-2 in db.json');
}

// Request Helper
function makeRequest({ method, path, headers = {}, body = null }) {
  return new Promise((resolve, reject) => {
    const dataStr = body ? (typeof body === 'string' ? body : JSON.stringify(body)) : null;
    const reqHeaders = { ...headers };
    if (dataStr) {
      reqHeaders['Content-Type'] = 'application/json';
      reqHeaders['Content-Length'] = Buffer.byteLength(dataStr);
    }
    const options = {
      hostname: 'localhost',
      port: 5000,
      path,
      method,
      headers: reqHeaders
    };
    const req = http.request(options, (res) => {
      let rawData = '';
      res.on('data', chunk => rawData += chunk);
      res.on('end', () => {
        let json = null;
        try { json = JSON.parse(rawData); } catch (e) {}
        resolve({ statusCode: res.statusCode, headers: res.headers, body: rawData, json });
      });
    });
    req.on('error', reject);
    if (dataStr) req.write(dataStr);
    req.end();
  });
}

async function runReconciliationAudit() {
  console.log('================================================================');
  console.log('SHADOW HUNTER FITNESS SYSTEM — AUDIT RECONCILIATION TEST SUITE');
  console.log('================================================================\n');

  let passCount = 0;
  let failCount = 0;

  function assert(condition, message, detail = '') {
    if (condition) {
      console.log(`✅ [PASS] ${message}`);
      if (detail) console.log(`   └─ Details: ${detail}`);
      passCount++;
    } else {
      console.error(`❌ [FAIL] ${message}`);
      if (detail) console.error(`   └─ Details: ${detail}`);
      failCount++;
    }
  }

  // =====================================================================
  // 1. WHATSAPP INBOUND WEBHOOK SECURITY AUDIT (SEC-01)
  // =====================================================================
  console.log('\n--- 1. WHATSAPP WEBHOOK HMAC SIGNATURE VERIFICATION TESTS ---');
  const waPayload = {
    object: 'whatsapp_business_account',
    entry: [{
      id: 'WHATSAPP_BUSINESS_ACCOUNT_ID',
      changes: [{
        value: {
          messaging_product: 'whatsapp',
          metadata: { display_phone_number: '15550239999', phone_number_id: '100609346426084' },
          statuses: [{
            id: 'wamid.HBgLMjA2NDM0MzAxMBUCABEYEkFDMDlDQUE1NDM4OEZBMjRERAA=',
            status: 'delivered',
            timestamp: '1700000000',
            recipient_id: '919876543210'
          }]
        },
        field: 'messages'
      }]
    }]
  };
  const waRawBody = JSON.stringify(waPayload);
  const validSignature = 'sha256=' + crypto.createHmac('sha256', APP_SECRET).update(waRawBody).digest('hex');
  const invalidSignature = 'sha256=badbeefdeadf00d1234567890abcdef0badbeefdeadf00d1234567890abcdef0';

  // Test 1.1: Webhook POST with valid HMAC signature
  const resValid = await makeRequest({
    method: 'POST',
    path: '/api/whatsapp/webhook',
    headers: { 'x-hub-signature-256': validSignature },
    body: waPayload
  });
  assert(resValid.statusCode === 200, 'Webhook POST with valid HMAC signature returns HTTP 200 OK', `Status: ${resValid.statusCode}, Signature: ${validSignature.slice(0, 20)}...`);

  // Test 1.2: Webhook POST with invalid HMAC signature
  const resInvalid = await makeRequest({
    method: 'POST',
    path: '/api/whatsapp/webhook',
    headers: { 'x-hub-signature-256': invalidSignature },
    body: waPayload
  });
  assert(resInvalid.statusCode === 401, 'Webhook POST with invalid HMAC signature returns HTTP 401 Unauthorized', `Status: ${resInvalid.statusCode}, Body: ${resInvalid.body}`);

  // Test 1.3: Webhook POST with missing signature header
  const resMissing = await makeRequest({
    method: 'POST',
    path: '/api/whatsapp/webhook',
    body: waPayload
  });
  assert(resMissing.statusCode === 401, 'Webhook POST with missing signature header returns HTTP 401 Unauthorized', `Status: ${resMissing.statusCode}, Body: ${resMissing.body}`);

  // =====================================================================
  // 2. TRAINER AUTHORIZATION & SESSION SCOPING AUDIT (SEC-02)
  // =====================================================================
  console.log('\n--- 2. TRAINER AUTHORIZATION & SESSION SCOPING TESTS ---');

  // Generate tokens
  const trainerAToken = jwt.sign({ id: 'trainer-1', email: 'david.miller@apexfitness.com', role: 'gym_member' }, JWT_SECRET, { expiresIn: '1h' });
  const trainerBToken = jwt.sign({ id: 'trainer-2', email: 'clara.hughes@apexfitness.com', role: 'gym_member' }, JWT_SECRET, { expiresIn: '1h' });
  const ownerApexToken = jwt.sign({ id: 'user-owner-1', email: 'owner@apexfitness.com', role: 'gym_owner' }, JWT_SECRET, { expiresIn: '1h' });
  const ownerTitanToken = jwt.sign({ id: 'user-owner-2', email: 'owner@titanfitness.com', role: 'gym_owner' }, JWT_SECRET, { expiresIn: '1h' });

  // Test 2.1: Trainer A accessing assigned students in Gym Apex
  const resTrainerA = await makeRequest({
    method: 'GET',
    path: '/api/gyms/gym-apex-1/pt/sessions',
    headers: { Authorization: `Bearer ${trainerAToken}` }
  });
  const trainerASessions = resTrainerA.json?.sessions || [];
  const trainerAOnly = trainerASessions.every(s => s.trainerId === 'trainer-1' || s.trainerName === 'David Miller');
  assert(
    resTrainerA.statusCode === 200 && trainerASessions.length === 2 && trainerAOnly,
    'Trainer A accessing assigned sessions returns HTTP 200 and ONLY assigned sessions (2)',
    `Status: ${resTrainerA.statusCode}, Total Sessions: ${trainerASessions.length}, Session IDs: ${trainerASessions.map(s => s.id).join(', ')}`
  );

  // Test 2.2: Trainer A accessing Trainer B's students
  const containsTrainerBSession = trainerASessions.some(s => s.trainerId === 'trainer-2' || s.trainerName === 'Clara Hughes' || s.id === 'pt-sess-3');
  assert(
    !containsTrainerBSession,
    "Trainer A cannot view Trainer B's assigned student sessions (pt-sess-3 strictly excluded)",
    `Contains Clara Hughes session: ${containsTrainerBSession}`
  );

  // Test 2.3: Trainer B accessing assigned sessions in Gym Apex
  const resTrainerB = await makeRequest({
    method: 'GET',
    path: '/api/gyms/gym-apex-1/pt/sessions',
    headers: { Authorization: `Bearer ${trainerBToken}` }
  });
  const trainerBSessions = resTrainerB.json?.sessions || [];
  const trainerBOnly = trainerBSessions.every(s => s.trainerId === 'trainer-2' || s.trainerName === 'Clara Hughes');
  assert(
    resTrainerB.statusCode === 200 && trainerBSessions.length === 1 && trainerBOnly,
    'Trainer B accessing assigned sessions returns HTTP 200 and ONLY assigned sessions (1)',
    `Status: ${resTrainerB.statusCode}, Total Sessions: ${trainerBSessions.length}, Session IDs: ${trainerBSessions.map(s => s.id).join(', ')}`
  );

  // Test 2.4: Trainer accessing another gym's students
  const resTrainerCrossGym = await makeRequest({
    method: 'GET',
    path: '/api/gyms/gym-titan-2/pt/sessions',
    headers: { Authorization: `Bearer ${trainerAToken}` }
  });
  assert(
    resTrainerCrossGym.statusCode === 403,
    "Trainer accessing another gym's sessions is strictly rejected with HTTP 403 Forbidden",
    `Status: ${resTrainerCrossGym.statusCode}, Body: ${resTrainerCrossGym.body}`
  );

  // Test 2.5: Gym Owner accessing authorized gym records
  const resOwnerApex = await makeRequest({
    method: 'GET',
    path: '/api/gyms/gym-apex-1/pt/sessions',
    headers: { Authorization: `Bearer ${ownerApexToken}` }
  });
  const ownerApexSessions = resOwnerApex.json?.sessions || [];
  assert(
    resOwnerApex.statusCode === 200 && ownerApexSessions.length === 3,
    'Gym Owner accessing authorized gym records receives complete facility session list (3 sessions)',
    `Status: ${resOwnerApex.statusCode}, Total Sessions: ${ownerApexSessions.length}, Trainers: ${[...new Set(ownerApexSessions.map(s => s.trainerName))].join(', ')}`
  );

  // Test 2.6: Gym Owner accessing another gym's records
  const resOwnerCrossGym = await makeRequest({
    method: 'GET',
    path: '/api/gyms/gym-titan-2/pt/sessions',
    headers: { Authorization: `Bearer ${ownerApexToken}` }
  });
  assert(
    resOwnerCrossGym.statusCode === 403,
    "Gym Owner accessing unauthorized foreign gym records is strictly rejected with HTTP 403 Forbidden",
    `Status: ${resOwnerCrossGym.statusCode}, Body: ${resOwnerCrossGym.body}`
  );

  console.log('\n================================================================');
  console.log(`AUDIT RECONCILIATION SUMMARY: ${passCount} PASSED, ${failCount} FAILED (TOTAL: ${passCount + failCount})`);
  console.log('================================================================\n');

  if (failCount > 0) {
    process.exit(1);
  }
}

runReconciliationAudit().catch(err => {
  console.error('Fatal Test Runner Error:', err);
  process.exit(1);
});
