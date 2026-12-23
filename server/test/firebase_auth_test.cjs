// server/test/firebase_auth_test.cjs
// Firebase Authentication Integration Test Suite
// Tests dual-auth middleware, firebase-login endpoint, account linking, and regression

const http = require('http');

const BASE = 'http://localhost:5000';
let passed = 0;
let failed = 0;
const results = [];

function sendRequest(method, path, body, headers = {}) {
  return new Promise((resolve, reject) => {
    const url = new URL(path, BASE);
    const opts = {
      hostname: url.hostname,
      port: url.port,
      path: url.pathname + url.search,
      method,
      headers: { 'Content-Type': 'application/json', ...headers }
    };
    const req = http.request(opts, (res) => {
      let data = '';
      res.on('data', chunk => data += chunk);
      res.on('end', () => {
        let json;
        try { json = JSON.parse(data); } catch { json = null; }
        resolve({ statusCode: res.statusCode, data: json, raw: data });
      });
    });
    req.on('error', reject);
    if (body) req.write(JSON.stringify(body));
    req.end();
  });
}

function assert(testName, condition, detail) {
  if (condition) {
    passed++;
    results.push({ test: testName, status: 'PASS', detail });
    console.log(`  ✅ PASS: ${testName}`);
  } else {
    failed++;
    results.push({ test: testName, status: 'FAIL', detail });
    console.log(`  ❌ FAIL: ${testName} — ${detail}`);
  }
}

async function runTests() {
  console.log('\n╔══════════════════════════════════════════════════════╗');
  console.log('║   FIREBASE AUTHENTICATION INTEGRATION TEST SUITE    ║');
  console.log('║   Shadow Hunter Fitness System                      ║');
  console.log('╚══════════════════════════════════════════════════════╝\n');

  // ═══════════════════════════════════════════════════
  // T1: Firebase Status Endpoint
  // ═══════════════════════════════════════════════════
  console.log('── T1: Firebase Status Endpoint ──');
  try {
    const res = await sendRequest('GET', '/api/auth/firebase-status');
    assert('T1.1 — Firebase status returns 200', res.statusCode === 200,
      `Status: ${res.statusCode}`);
    assert('T1.2 — Response includes firebaseConfigured field', 
      res.data && typeof res.data.firebaseConfigured === 'boolean',
      `firebaseConfigured: ${res.data?.firebaseConfigured}`);
    assert('T1.3 — Response includes authMethods array',
      res.data && Array.isArray(res.data.authMethods) && res.data.authMethods.includes('custom_jwt'),
      `authMethods: ${JSON.stringify(res.data?.authMethods)}`);
  } catch (err) {
    assert('T1 — Firebase status endpoint', false, err.message);
  }

  // ═══════════════════════════════════════════════════
  // T2: Firebase Login — Missing Token
  // ═══════════════════════════════════════════════════
  console.log('\n── T2: Firebase Login — Missing Token ──');
  try {
    const res = await sendRequest('POST', '/api/auth/firebase-login', {});
    assert('T2.1 — Missing idToken returns 400', res.statusCode === 400,
      `Status: ${res.statusCode}`);
    assert('T2.2 — Error message mentions token', 
      res.data?.error?.toLowerCase().includes('token'),
      `Error: ${res.data?.error}`);
  } catch (err) {
    assert('T2 — Missing token test', false, err.message);
  }

  // ═══════════════════════════════════════════════════
  // T3: Firebase Login — Invalid Token (non-mock, should reject)
  // ═══════════════════════════════════════════════════
  console.log('\n── T3: Firebase Login — Invalid Token ──');
  try {
    const res = await sendRequest('POST', '/api/auth/firebase-login', { idToken: 'this_is_a_bad_token_12345' });
    assert('T3.1 — Invalid token returns 401', res.statusCode === 401,
      `Status: ${res.statusCode}`);
    assert('T3.2 — Error message mentions invalid/expired', 
      res.data?.error?.toLowerCase().includes('invalid') || res.data?.error?.toLowerCase().includes('expired'),
      `Error: ${res.data?.error}`);
  } catch (err) {
    assert('T3 — Invalid token test', false, err.message);
  }

  // ═══════════════════════════════════════════════════
  // T4: Firebase Login — Mock Token for Existing User (Account Linking)
  // ═══════════════════════════════════════════════════
  console.log('\n── T4: Firebase Login — Mock Token Account Linking ──');
  try {
    // uid = user-athlete-1, email = alex@shadowhunter.com (existing seed user)
    const res = await sendRequest('POST', '/api/auth/firebase-login', {
      idToken: 'mock_fb_token_user-athlete-1:::alex@shadowhunter.com'
    });
    assert('T4.1 — Mock Firebase login returns 200', res.statusCode === 200,
      `Status: ${res.statusCode}`);
    assert('T4.2 — Returns custom JWT token', 
      res.data?.token && typeof res.data.token === 'string' && res.data.token.length > 20,
      `Token length: ${res.data?.token?.length}`);
    assert('T4.3 — Returns firebaseUid', 
      res.data?.firebaseUid === 'user-athlete-1',
      `firebaseUid: ${res.data?.firebaseUid}`);
    assert('T4.4 — Links to existing user profile', 
      res.data?.user?.id === 'user-athlete-1',
      `user.id: ${res.data?.user?.id}`);
    assert('T4.5 — isNewAccount is false (existing user)', 
      res.data?.isNewAccount === false,
      `isNewAccount: ${res.data?.isNewAccount}`);
    assert('T4.6 — Preserves existing role',
      res.data?.user?.role === 'individual',
      `role: ${res.data?.user?.role}`);

    // T4.7 — Verify the returned token works for /auth/me
    if (res.data?.token) {
      const meRes = await sendRequest('GET', '/api/auth/me', null, {
        'Authorization': `Bearer ${res.data.token}`
      });
      assert('T4.7 — Returned JWT is valid for /auth/me', meRes.statusCode === 200,
        `Status: ${meRes.statusCode}`);
      assert('T4.8 — /auth/me returns correct user ID', 
        meRes.data?.user?.id === 'user-athlete-1',
        `user.id: ${meRes.data?.user?.id}`);
    }
  } catch (err) {
    assert('T4 — Mock token account linking', false, err.message);
  }

  // ═══════════════════════════════════════════════════
  // T5: Firebase Login — Mock Token for New User (Auto-Registration)
  // ═══════════════════════════════════════════════════
  console.log('\n── T5: Firebase Login — New User Auto-Registration ──');
  try {
    const uniqueEmail = `new_fb_user_${Date.now()}@shadowhunter.com`;
    const res = await sendRequest('POST', '/api/auth/firebase-login', {
      idToken: `mock_fb_token_fb-uid-new-${Date.now()}:::${uniqueEmail}`,
      fullName: 'Firebase Test User'
    });
    assert('T5.1 — New Firebase user returns 201', res.statusCode === 201,
      `Status: ${res.statusCode}`);
    assert('T5.2 — isNewAccount is true', 
      res.data?.isNewAccount === true,
      `isNewAccount: ${res.data?.isNewAccount}`);
    assert('T5.3 — New user has individual role', 
      res.data?.user?.role === 'individual',
      `role: ${res.data?.user?.role}`);
    assert('T5.4 — New user has correct fullName', 
      res.data?.user?.fullName === 'Firebase Test User',
      `fullName: ${res.data?.user?.fullName}`);
    assert('T5.5 — Returns valid JWT token', 
      res.data?.token && res.data.token.length > 20,
      `Token present: ${!!res.data?.token}`);
  } catch (err) {
    assert('T5 — New user auto-registration', false, err.message);
  }

  // ═══════════════════════════════════════════════════
  // T6: Dual-Auth Middleware — Firebase Token in Authorization Header
  // ═══════════════════════════════════════════════════
  console.log('\n── T6: Dual-Auth Middleware — Firebase Token Direct ──');
  try {
    const res = await sendRequest('GET', '/api/auth/me', null, {
      'Authorization': 'Bearer mock_fb_token_user-athlete-1:::alex@shadowhunter.com'
    });
    assert('T6.1 — Mock Firebase token accepted by middleware', res.statusCode === 200,
      `Status: ${res.statusCode}`);
    assert('T6.2 — Middleware resolves correct internal user', 
      res.data?.user?.id === 'user-athlete-1',
      `user.id: ${res.data?.user?.id}`);
  } catch (err) {
    assert('T6 — Dual-auth middleware Firebase token', false, err.message);
  }

  // ═══════════════════════════════════════════════════
  // T7: Legacy JWT Still Works (Zero Regression)
  // ═══════════════════════════════════════════════════
  console.log('\n── T7: Legacy JWT Backward Compatibility ──');
  try {
    // 1. Super Admin Login
    const adminLogin = await sendRequest('POST', '/api/auth/login', {
      email: 'admin@shadowhunter.com',
      password: 'admin123'
    });
    assert('T7.1 — Super Admin login works', adminLogin.statusCode === 200,
      `Status: ${adminLogin.statusCode}`);
    
    if (adminLogin.data?.token) {
      const meRes = await sendRequest('GET', '/api/auth/me', null, {
        'Authorization': `Bearer ${adminLogin.data.token}`
      });
      assert('T7.2 — Super Admin JWT accepted by dual-auth middleware', meRes.statusCode === 200,
        `Status: ${meRes.statusCode}`);
      assert('T7.3 — Super Admin JWT resolves correct user ID', 
        meRes.data?.user?.id === 'user-admin-1',
        `user.id: ${meRes.data?.user?.id}`);
    }

    // 2. Gym Owner Login
    const ownerLogin = await sendRequest('POST', '/api/auth/login', {
      email: 'owner@apexfitness.com',
      password: 'owner123'
    });
    assert('T7.4 — Gym owner login works', ownerLogin.statusCode === 200,
      `Status: ${ownerLogin.statusCode}`);
    
    if (ownerLogin.data?.token) {
      const meRes = await sendRequest('GET', '/api/auth/me', null, {
        'Authorization': `Bearer ${ownerLogin.data.token}`
      });
      assert('T7.5 — Gym owner JWT resolves correctly', 
        meRes.data?.user?.role === 'gym_owner',
        `role: ${meRes.data?.user?.role}`);
    }

    // 3. Gym Member Login
    const memberLogin = await sendRequest('POST', '/api/auth/login', {
      email: 'member@apexfitness.com',
      password: 'member123'
    });
    assert('T7.6 — Gym member login works', memberLogin.statusCode === 200,
      `Status: ${memberLogin.statusCode}`);
  } catch (err) {
    assert('T7 — Legacy JWT compatibility', false, err.message);
  }

  // ═══════════════════════════════════════════════════
  // T8: No Auth — Still Rejected
  // ═══════════════════════════════════════════════════
  console.log('\n── T8: No Auth Rejection ──');
  try {
    const res = await sendRequest('GET', '/api/auth/me');
    assert('T8.1 — No auth header returns 401', res.statusCode === 401,
      `Status: ${res.statusCode}`);
  } catch (err) {
    assert('T8 — No auth rejection', false, err.message);
  }

  // ═══════════════════════════════════════════════════
  // T9: Tampered/Garbage Token — Rejected
  // ═══════════════════════════════════════════════════
  console.log('\n── T9: Tampered Token Rejection ──');
  try {
    const res = await sendRequest('GET', '/api/auth/me', null, {
      'Authorization': 'Bearer totally_garbage_token_that_is_not_jwt_or_firebase'
    });
    assert('T9.1 — Garbage token returns 401', res.statusCode === 401,
      `Status: ${res.statusCode}`);
  } catch (err) {
    assert('T9 — Tampered token', false, err.message);
  }

  // ═══════════════════════════════════════════════════
  // T10: Server-side Role Authority (Firebase path)
  // ═══════════════════════════════════════════════════
  console.log('\n── T10: Server-side Role Authority ──');
  try {
    // Authenticate via Firebase mock as Gym Owner
    const ownerRes = await sendRequest('POST', '/api/auth/firebase-login', {
      idToken: 'mock_fb_token_user-owner-1:::owner@apexfitness.com'
    });
    assert('T10.1 — Gym Owner Firebase login succeeds', ownerRes.statusCode === 200,
      `Status: ${ownerRes.statusCode}`);
    assert('T10.2 — Gym Owner role resolved from database (not token claim)',
      ownerRes.data?.user?.role === 'gym_owner',
      `role: ${ownerRes.data?.user?.role}`);

    // Authenticate via Firebase mock as super_admin
    const adminRes = await sendRequest('POST', '/api/auth/firebase-login', {
      idToken: 'mock_fb_token_user-admin-1:::admin@shadowhunter.com'
    });
    assert('T10.3 — Super admin Firebase login succeeds', adminRes.statusCode === 200,
      `Status: ${adminRes.statusCode}`);
    assert('T10.4 — Super admin role resolved from database',
      adminRes.data?.user?.role === 'super_admin',
      `role: ${adminRes.data?.user?.role}`);

    // Authenticate via Firebase mock as Gym Member
    const memberRes = await sendRequest('POST', '/api/auth/firebase-login', {
      idToken: 'mock_fb_token_user-member-1:::member@apexfitness.com'
    });
    assert('T10.5 — Gym Member Firebase login succeeds', memberRes.statusCode === 200,
      `Status: ${memberRes.statusCode}`);
    assert('T10.6 — Gym Member role resolved from database',
      memberRes.data?.user?.role === 'gym_member',
      `role: ${memberRes.data?.user?.role}`);
  } catch (err) {
    assert('T10 — Server-side role authority', false, err.message);
  }

  // ═══════════════════════════════════════════════════
  // T11: Audit Logging for Firebase Events
  // ═══════════════════════════════════════════════════
  console.log('\n── T11: Firebase Audit Logging ──');
  try {
    // Login as admin to get real admin JWT
    const adminLogin = await sendRequest('POST', '/api/auth/login', {
      email: 'admin@shadowhunter.com',
      password: 'admin123'
    });
    const adminToken = adminLogin.data?.token;

    const logsRes = await sendRequest('GET', '/api/admin/audit-logs', null, {
      'Authorization': `Bearer ${adminToken}`
    });
    assert('T11.1 — Audit logs accessible by admin', logsRes.statusCode === 200,
      `Status: ${logsRes.statusCode}`);
    
    const logs = logsRes.data?.auditLogs || logsRes.data || [];
    const fbLogs = Array.isArray(logs) ? logs.filter(l => 
      l.action === 'FIREBASE_LOGIN' || l.action === 'FIREBASE_REGISTER'
    ) : [];
    assert('T11.2 — Firebase login/register events are audit-logged',
      fbLogs.length > 0,
      `Firebase audit log count: ${fbLogs.length}`);
  } catch (err) {
    assert('T11 — Firebase audit logging', false, err.message);
  }

  // ═══════════════════════════════════════════════════
  // SUMMARY
  // ═══════════════════════════════════════════════════
  console.log('\n╔══════════════════════════════════════════════════════╗');
  console.log(`║   RESULTS: ${passed} PASSED / ${failed} FAILED / ${passed + failed} TOTAL`);
  console.log('╚══════════════════════════════════════════════════════╝\n');

  if (failed > 0) {
    console.log('FAILED TESTS:');
    results.filter(r => r.status === 'FAIL').forEach(r => {
      console.log(`  ❌ ${r.test}: ${r.detail}`);
    });
  }

  process.exit(failed > 0 ? 1 : 0);
}

runTests().catch(err => {
  console.error('Test suite crashed:', err);
  process.exit(2);
});
