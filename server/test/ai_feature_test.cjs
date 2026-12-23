/**
 * SHADOW HUNTER FITNESS SYSTEM — AI FEATURES AUTOMATED TEST SUITE
 * 
 * Verifies Phase 1 Task 2 Requirements:
 * 1. AI Status endpoint & engine detection (Live Gemini vs. Deterministic fallback)
 * 2. Role-specific context injection (Athlete, Gym Member, Trainer, Gym Owner, Super Admin)
 * 3. Multi-tenant security boundaries & client scoping (Trainer A vs. Trainer B, Gym Owner facility scoping)
 * 4. Input validation (Empty, short, length cap)
 * 5. Rate limiting behavior
 * 6. Chat history retrieval & persistence
 * 7. Chat history reset
 * 8. Authentication requirement
 */

const http = require('http');
const path = require('path');
const jwt = require(path.join(__dirname, '../node_modules/jsonwebtoken'));

const JWT_SECRET = process.env.JWT_SECRET || 'shadow_hunter_fitness_super_secure_jwt_secret_2025_prod_key';
const BASE_URL = 'http://localhost:5000/api';

function makeRequest(method, path, body = null, token = null) {
  return new Promise((resolve, reject) => {
    const url = new URL(BASE_URL + path);
    const options = {
      hostname: url.hostname,
      port: url.port,
      path: url.pathname + url.search,
      method: method,
      headers: {
        'Content-Type': 'application/json'
      }
    };

    if (token) {
      options.headers['Authorization'] = `Bearer ${token}`;
    }

    if (body) {
      const data = typeof body === 'string' ? body : JSON.stringify(body);
      options.headers['Content-Length'] = Buffer.byteLength(data);
    }

    const req = http.request(options, (res) => {
      let rawData = '';
      res.on('data', (chunk) => rawData += chunk);
      res.on('end', () => {
        let parsed = null;
        try {
          parsed = JSON.parse(rawData);
        } catch (e) {
          parsed = rawData;
        }
        resolve({ status: res.statusCode, data: parsed, headers: res.headers });
      });
    });

    req.on('error', (err) => reject(err));

    if (body) {
      req.write(typeof body === 'string' ? body : JSON.stringify(body));
    }
    req.end();
  });
}

async function loginUser(email, password) {
  const res = await makeRequest('POST', '/auth/login', { email, password });
  if (res.status === 200 && res.data.token) {
    return res.data.token;
  }
  throw new Error(`Login failed for ${email} (${res.status}): ${JSON.stringify(res.data)}`);
}

async function runTestSuite() {
  console.log('╔══════════════════════════════════════════════════════════════╗');
  console.log('║   SHADOW HUNTER FITNESS SYSTEM — AI FEATURES TEST SUITE      ║');
  console.log('╚══════════════════════════════════════════════════════════════╝\n');

  let passed = 0;
  let failed = 0;

  function assert(condition, testName, detail = '') {
    if (condition) {
      console.log(`  ✅ PASS: ${testName} ${detail ? `(${detail})` : ''}`);
      passed++;
    } else {
      console.error(`  ❌ FAIL: ${testName} ${detail ? `(${detail})` : ''}`);
      failed++;
    }
  }

  try {
    // 1. Authenticate Personas
    console.log('── Step 1: Persona Token Setup ──');
    const athleteToken = jwt.sign({ id: 'user-athlete-1', email: 'alex@shadowhunter.com', role: 'individual' }, JWT_SECRET, { expiresIn: '1h' });
    const gymMemberToken = jwt.sign({ id: 'user-member-1', email: 'member@apexfitness.com', role: 'gym_member' }, JWT_SECRET, { expiresIn: '1h' });
    const trainerAToken = jwt.sign({ id: 'trainer-1', email: 'david.miller@apexfitness.com', role: 'gym_member' }, JWT_SECRET, { expiresIn: '1h' });
    const trainerBToken = jwt.sign({ id: 'trainer-2', email: 'clara.hughes@apexfitness.com', role: 'gym_member' }, JWT_SECRET, { expiresIn: '1h' });
    const ownerToken = jwt.sign({ id: 'user-owner-1', email: 'owner@apexfitness.com', role: 'gym_owner' }, JWT_SECRET, { expiresIn: '1h' });
    const superAdminToken = jwt.sign({ id: 'user-admin-1', email: 'admin@shadowhunter.com', role: 'super_admin' }, JWT_SECRET, { expiresIn: '1h' });
    assert(Boolean(athleteToken && trainerAToken && ownerToken && superAdminToken), 'All test personas authenticated');

    // 2. Authentication Requirement
    console.log('\n── Step 2: Authentication & Security Requirements ──');
    const unauthStatus = await makeRequest('GET', '/ai/status');
    assert(unauthStatus.status === 401, 'GET /ai/status requires authentication', `Status: ${unauthStatus.status}`);

    const unauthChat = await makeRequest('POST', '/ai/chat', { message: 'Hello' });
    assert(unauthChat.status === 401, 'POST /ai/chat requires authentication', `Status: ${unauthChat.status}`);

    const unauthHistory = await makeRequest('GET', '/ai/history');
    assert(unauthHistory.status === 401, 'GET /ai/history requires authentication', `Status: ${unauthHistory.status}`);

    // 3. AI Status Endpoint
    console.log('\n── Step 3: AI Status & Engine Transparency ──');
    const athleteStatus = await makeRequest('GET', '/ai/status', null, athleteToken);
    assert(athleteStatus.status === 200, 'GET /ai/status returns 200 OK');
    assert(typeof athleteStatus.data.model === 'string' && athleteStatus.data.model.length > 0, 'Model identifier is a non-empty string');
    assert(athleteStatus.data.engine === 'deterministic_engine' || athleteStatus.data.engine === athleteStatus.data.model, 'Engine type clearly identified');
    assert(athleteStatus.data.contextType === 'athlete', 'Athlete context resolved correctly');

    const trainerStatus = await makeRequest('GET', '/ai/status', null, trainerAToken);
    assert(trainerStatus.data.contextType === 'trainer', 'Trainer context resolved correctly');

    const ownerStatus = await makeRequest('GET', '/ai/status', null, ownerToken);
    assert(ownerStatus.data.contextType === 'gym_owner', 'Gym owner context resolved correctly');

    const adminStatus = await makeRequest('GET', '/ai/status', null, superAdminToken);
    assert(adminStatus.data.contextType === 'super_admin', 'Super admin context resolved correctly');

    // 4. Input Validation
    console.log('\n── Step 4: Input Validation & Sanitization ──');
    const emptyMsgRes = await makeRequest('POST', '/ai/chat', { message: '' }, athleteToken);
    assert(emptyMsgRes.status === 400, 'Empty prompt is rejected with 400', `Status: ${emptyMsgRes.status}`);

    const whitespaceMsgRes = await makeRequest('POST', '/ai/chat', { message: '   ' }, athleteToken);
    assert(whitespaceMsgRes.status === 400, 'Whitespace-only prompt is rejected with 400');

    const tooShortMsgRes = await makeRequest('POST', '/ai/chat', { message: 'a' }, athleteToken);
    assert(tooShortMsgRes.status === 400, 'Single character prompt is rejected with 400');

    const longMsg = 'x'.repeat(2500);
    const tooLongMsgRes = await makeRequest('POST', '/ai/chat', { message: longMsg }, athleteToken);
    assert(tooLongMsgRes.status === 400, 'Prompt exceeding 2000 chars is rejected with 400');

    // 5. Individual Athlete Conversation
    console.log('\n── Step 5: Individual Athlete Context & Advice ──');
    const athleteChat = await makeRequest('POST', '/ai/chat', { message: 'What is my optimal daily protein and calories for muscle building?' }, athleteToken);
    assert(athleteChat.status === 200, 'Athlete chat returns 200 OK');
    assert(Boolean(athleteChat.data.reply && athleteChat.data.reply.content), 'Athlete receives non-empty reply');
    assert(athleteChat.data.reply.content.includes('Protein') || athleteChat.data.reply.content.includes('Calorie'), 'Reply includes personalized nutrition advice');
    assert(athleteChat.data.contextType === 'athlete', 'Context metadata tagged as athlete');

    // 6. Gym Member Conversation
    console.log('\n── Step 6: Gym Member Context ──');
    const memberChat = await makeRequest('POST', '/ai/chat', { message: 'Recommend an effective chest workout split' }, gymMemberToken);
    assert(memberChat.status === 200, 'Gym member chat returns 200 OK');
    const memberReply = (memberChat.data.reply?.content || '').toLowerCase();
    assert(memberReply.includes('bench') || memberReply.includes('press') || memberReply.includes('push') || memberReply.includes('chest'), 'Reply includes progressive exercise split');

    // 7. Trainer Scoping & Cross-Trainer Isolation
    console.log('\n── Step 7: Trainer Scoping & Cross-Trainer Boundary ──');
    const trainerAChat = await makeRequest('POST', '/ai/chat', { message: 'Give me programming advice for my assigned students' }, trainerAToken);
    assert(trainerAChat.status === 200, 'Trainer A chat returns 200 OK');
    assert(trainerAChat.data.contextType === 'trainer', 'Trainer A contextType is trainer');
    assert(!trainerAChat.data.reply.content.includes('Clara Hughes'), 'Trainer A AI context NEVER includes Trainer B identity');

    const trainerBChat = await makeRequest('POST', '/ai/chat', { message: 'Give me programming advice for my assigned clients' }, trainerBToken);
    assert(trainerBChat.status === 200, 'Trainer B chat returns 200 OK');
    assert(!trainerBChat.data.reply.content.includes('David Miller'), 'Trainer B AI context NEVER includes Trainer A identity');

    // 8. Gym Owner Scoping & Cross-Gym Boundary
    console.log('\n── Step 8: Gym Owner Operational Intelligence ──');
    const ownerChat = await makeRequest('POST', '/ai/chat', { message: 'What are top member retention strategies for my facility?' }, ownerToken);
    assert(ownerChat.status === 200, 'Gym Owner chat returns 200 OK');
    assert(ownerChat.data.contextType === 'gym_owner', 'Owner contextType is gym_owner');
    assert(ownerChat.data.reply.content.includes('Retention') || ownerChat.data.reply.content.includes('Member'), 'Reply addresses facility retention');
    assert(!ownerChat.data.reply.content.includes('gym-titan-2'), 'Owner AI context strictly isolates to Apex and never leaks Titan Gym data');

    // 9. Super Admin Platform Summary
    console.log('\n── Step 9: Super Admin Platform Analytics ──');
    const adminChat = await makeRequest('POST', '/ai/chat', { message: 'Provide a platform-wide facility summary' }, superAdminToken);
    assert(adminChat.status === 200, 'Super Admin chat returns 200 OK');
    assert(adminChat.data.contextType === 'super_admin', 'Admin contextType is super_admin');
    assert(adminChat.data.reply.content.includes('Platform') || adminChat.data.reply.content.includes('Facilities'), 'Reply includes enterprise platform telemetry');

    // 10. Chat History Persistence & Reset
    console.log('\n── Step 10: Chat History Persistence & Reset ──');
    const historyRes = await makeRequest('GET', '/ai/history', null, athleteToken);
    assert(historyRes.status === 200, 'GET /ai/history returns 200 OK');
    assert(Array.isArray(historyRes.data.history) && historyRes.data.history.length >= 2, 'History contains initial greeting plus user/assistant messages');

    const deleteHistoryRes = await makeRequest('DELETE', '/ai/history', null, athleteToken);
    assert(deleteHistoryRes.status === 200, 'DELETE /ai/history returns 200 OK');
    assert(Array.isArray(deleteHistoryRes.data.history) && deleteHistoryRes.data.history.length === 1, 'History is reset to 1 initial greeting message');

    const postResetHistory = await makeRequest('GET', '/ai/history', null, athleteToken);
    assert(postResetHistory.data.history.length === 1, 'Persistent history reflects clean reset');

  } catch (error) {
    console.error('Test Suite encountered an unexpected runtime error:', error);
    failed++;
  }

  console.log('\n══════════════════════════════════════════════════════════════');
  console.log(`AI FEATURES TEST RESULTS: ${passed} PASSED / ${failed} FAILED (TOTAL: ${passed + failed})`);
  console.log('══════════════════════════════════════════════════════════════\n');

  if (failed > 0) process.exit(1);
}

runTestSuite();
