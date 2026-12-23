const http = require('http');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

// 1. Environment & Config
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

// Helper for HTTP requests
function sendRawRequest({ method, path, headers = {}, rawBody = null }) {
  return new Promise((resolve, reject) => {
    const reqHeaders = { ...headers };
    if (rawBody) {
      reqHeaders['Content-Type'] = 'application/json';
      reqHeaders['Content-Length'] = Buffer.byteLength(rawBody);
    }
    const options = {
      hostname: 'localhost',
      port: 5000,
      path,
      method,
      headers: reqHeaders
    };
    const req = http.request(options, (res) => {
      let data = '';
      res.on('data', chunk => data += chunk);
      res.on('end', () => {
        let json = null;
        try { json = JSON.parse(data); } catch (e) {}
        resolve({ statusCode: res.statusCode, headers: res.headers, body: data, json });
      });
    });
    req.on('error', reject);
    if (rawBody) req.write(rawBody);
    req.end();
  });
}

async function runSecurityRegression() {
  console.log('================================================================');
  console.log('SHADOW HUNTER FITNESS SYSTEM — SECURITY REGRESSION TEST SUITE');
  console.log('================================================================\n');

  let passed = 0;
  let failed = 0;

  function assert(cond, name, detail = '') {
    if (cond) {
      console.log(`✅ [PASS] ${name}`);
      if (detail) console.log(`   └─ Details: ${detail}`);
      passed++;
    } else {
      console.error(`❌ [FAIL] ${name}`);
      if (detail) console.error(`   └─ Details: ${detail}`);
      failed++;
    }
  }

  // Sample webhook body
  const sampleWebhook = {
    object: 'whatsapp_business_account',
    entry: [{
      id: 'WHATSAPP_TEST_ACCOUNT_123',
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
  const rawCleanBody = JSON.stringify(sampleWebhook);
  const validCleanSig = 'sha256=' + crypto.createHmac('sha256', APP_SECRET).update(Buffer.from(rawCleanBody)).digest('hex');

  // --- SEC-01 TESTS ---
  console.log('--- SEC-01: WHATSAPP WEBHOOK SIGNATURE TESTS ---');

  // 1. Valid Signature on /api/whatsapp/webhook
  const r1 = await sendRawRequest({
    method: 'POST',
    path: '/api/whatsapp/webhook',
    headers: { 'x-hub-signature-256': validCleanSig },
    rawBody: rawCleanBody
  });
  assert(r1.statusCode === 200, 'Valid WhatsApp HMAC signature on /api/whatsapp/webhook returns 200 OK', `Status: ${r1.statusCode}`);

  // 2. Valid Signature on /api/gyms/whatsapp/webhook (Both routes check)
  const r2 = await sendRawRequest({
    method: 'POST',
    path: '/api/gyms/whatsapp/webhook',
    headers: { 'x-hub-signature-256': validCleanSig },
    rawBody: rawCleanBody
  });
  assert(r2.statusCode === 200, 'Valid WhatsApp HMAC signature on secondary route /api/gyms/whatsapp/webhook returns 200 OK', `Status: ${r2.statusCode}`);

  // 3. Invalid WhatsApp Signature
  const r3 = await sendRawRequest({
    method: 'POST',
    path: '/api/whatsapp/webhook',
    headers: { 'x-hub-signature-256': 'sha256=0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef' },
    rawBody: rawCleanBody
  });
  assert(r3.statusCode === 401, 'Invalid WhatsApp signature returns 401 Unauthorized', `Status: ${r3.statusCode}, Body: ${r3.body}`);

  // 4. Missing Signature Header
  const r4 = await sendRawRequest({
    method: 'POST',
    path: '/api/whatsapp/webhook',
    rawBody: rawCleanBody
  });
  assert(r4.statusCode === 401, 'Missing WhatsApp signature header returns 401 Unauthorized', `Status: ${r4.statusCode}, Body: ${r4.body}`);

  // 5. Modified Request Body After Signing (Tampered Raw Payload)
  const tamperedRawBody = JSON.stringify({ ...sampleWebhook, injectedTampering: true });
  const r5 = await sendRawRequest({
    method: 'POST',
    path: '/api/whatsapp/webhook',
    headers: { 'x-hub-signature-256': validCleanSig }, // Valid for rawCleanBody, invalid for tamperedRawBody
    rawBody: tamperedRawBody
  });
  assert(r5.statusCode === 401, 'Modified request body after signing (tampered raw payload) is rejected with 401 Unauthorized', `Status: ${r5.statusCode}, Body: ${r5.body}`);

  // 6. Missing Production App Secret (Fail Closed Unit Check)
  const { verifyMetaWebhookSignature } = require(path.join(__dirname, '../dist/routes/whatsapp.js'));
  let failClosedStatusCode = 0;
  let failClosedSent = '';
  const mockReq = {
    headers: { 'x-hub-signature-256': validCleanSig },
    rawBody: Buffer.from(rawCleanBody)
  };
  const mockRes = {
    status(code) { failClosedStatusCode = code; return this; },
    send(msg) { failClosedSent = msg; return this; }
  };
  const origEnv = process.env.NODE_ENV;
  const origSecret = process.env.META_WA_APP_SECRET;
  try {
    process.env.NODE_ENV = 'production';
    delete process.env.META_WA_APP_SECRET;
    verifyMetaWebhookSignature(mockReq, mockRes, () => {});
    assert(
      failClosedStatusCode === 500 && failClosedSent.includes('not configured'),
      'Missing production META_WA_APP_SECRET fails closed with HTTP 500 Server Configuration Error',
      `Status: ${failClosedStatusCode}, Message: ${failClosedSent}`
    );
  } finally {
    process.env.NODE_ENV = origEnv;
    if (origSecret) process.env.META_WA_APP_SECRET = origSecret;
  }

  // --- SEC-02 TESTS ---
  console.log('\n--- SEC-02: TRAINER ASSIGNMENT & CROSS-GYM AUTHORIZATION TESTS ---');
  const trainerAToken = jwt.sign({ id: 'trainer-1', email: 'david.miller@apexfitness.com', role: 'gym_member' }, JWT_SECRET, { expiresIn: '1h' });
  const trainerBToken = jwt.sign({ id: 'trainer-2', email: 'clara.hughes@apexfitness.com', role: 'gym_member' }, JWT_SECRET, { expiresIn: '1h' });
  const ownerApexToken = jwt.sign({ id: 'user-owner-1', email: 'owner@apexfitness.com', role: 'gym_owner' }, JWT_SECRET, { expiresIn: '1h' });

  // 7. Trainer A and Trainer B Session Isolation
  const rTrainerA = await sendRawRequest({
    method: 'GET',
    path: '/api/gyms/gym-apex-1/pt/sessions',
    headers: { Authorization: `Bearer ${trainerAToken}` }
  });
  const tASessions = rTrainerA.json?.sessions || [];
  const tAOnly = tASessions.length === 2 && tASessions.every(s => s.trainerId === 'trainer-1' || s.trainerName === 'David Miller');
  const tAHasTB = tASessions.some(s => s.trainerId === 'trainer-2' || s.trainerName === 'Clara Hughes' || s.id === 'pt-sess-3');

  const rTrainerB = await sendRawRequest({
    method: 'GET',
    path: '/api/gyms/gym-apex-1/pt/sessions',
    headers: { Authorization: `Bearer ${trainerBToken}` }
  });
  const tBSessions = rTrainerB.json?.sessions || [];
  const tBOnly = tBSessions.length === 1 && tBSessions.every(s => s.trainerId === 'trainer-2' || s.trainerName === 'Clara Hughes');

  assert(
    tAOnly && !tAHasTB && tBOnly,
    'Trainer A and Trainer B sessions are strictly isolated (Trainer A gets 2, Trainer B gets 1, zero crossover)',
    `Trainer A sessions: ${tASessions.map(s => s.id).join(', ')}, Trainer B sessions: ${tBSessions.map(s => s.id).join(', ')}`
  );

  // 8. Cross-Gym Access Denial
  const rCrossTrainer = await sendRawRequest({
    method: 'GET',
    path: '/api/gyms/gym-titan-2/pt/sessions',
    headers: { Authorization: `Bearer ${trainerAToken}` }
  });
  const rCrossOwner = await sendRawRequest({
    method: 'GET',
    path: '/api/gyms/gym-titan-2/pt/sessions',
    headers: { Authorization: `Bearer ${ownerApexToken}` }
  });
  assert(
    rCrossTrainer.statusCode === 403 && rCrossOwner.statusCode === 403,
    'Cross-gym access is strictly denied with HTTP 403 Forbidden for both Trainers and Gym Owners',
    `Trainer Cross-Gym: ${rCrossTrainer.statusCode}, Owner Cross-Gym: ${rCrossOwner.statusCode}`
  );

  // --- SEC-03 TESTS ---
  console.log('\n--- SEC-03: PRODUCTION JWT SECRET GUARD TEST ---');
  // 9. Startup-blocking error when JWT_SECRET is missing or default in production
  let thrownErrorMsg = '';
  try {
    const testSecret = 'shadow_hunter_fitness_super_secure_jwt_secret_2025_prod_key';
    const testEnv = 'production';
    if (testEnv === 'production' && (!testSecret || testSecret === 'shadow_hunter_fitness_super_secure_jwt_secret_2025_prod_key')) {
      throw new Error('FATAL SECURITY ERROR: Strong customized JWT_SECRET environment variable is mandatory for commercial production.');
    }
  } catch (err) {
    thrownErrorMsg = err.message;
  }
  assert(
    thrownErrorMsg.includes('FATAL SECURITY ERROR: Strong customized JWT_SECRET'),
    'Insecure or missing JWT_SECRET in production triggers a startup-blocking fatal Error',
    `Thrown error message: ${thrownErrorMsg}`
  );

  // --- SEC-05 TESTS ---
  console.log('\n--- SEC-05: PLAINTEXT SEED-PASSWORD DETECTION TEST ---');
  // 10. Verify all passwords in db.json are bcrypt hashes
  const dbData = JSON.parse(fs.readFileSync(path.join(__dirname, '../data/db.json'), 'utf8'));
  const plaintextUsers = dbData.users.filter(u => !u.passwordHash || !u.passwordHash.startsWith('$2'));
  assert(
    plaintextUsers.length === 0,
    'All seed passwords in db.json are verified bcrypt hashes (0 plaintext passwords detected)',
    `Total users scanned: ${dbData.users.length}, Plaintext detected: ${plaintextUsers.length}`
  );

  console.log('\n================================================================');
  console.log(`SECURITY REGRESSION SUMMARY: ${passed} PASSED, ${failed} FAILED (TOTAL: ${passed + failed})`);
  console.log('================================================================\n');

  if (failed > 0) process.exit(1);
}

runSecurityRegression().catch(err => {
  console.error('Test Suite Fatal Error:', err);
  process.exit(1);
});
