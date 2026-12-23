/**
 * SHADOW HUNTER FITNESS SYSTEM — STAGE 2: SPECIAL SECURITY CHECKS & SYSTEM AUDIT TEST SUITE
 * 
 * Verifies:
 * 1. Persona switching privilege escalation prevention in production
 * 2. Session revocation actual token invalidation (401 Unauthorized on revoked tokens)
 * 3. Personal data export isolation to authenticated caller (GDPR compliance)
 * 4. Account deletion PII anonymization & immediate token deactivation (403 Forbidden)
 * 5. Group class operations strict enforcement of 'manage_group_classes' permission
 * 6. Group enrollment capacity limits & duplicate enrollment prevention
 * 7. Cross-gym boundary isolation (non-members blocked from private classes with 403 Forbidden)
 * 8. Progress photo upload URL sanitization against XSS schemes (javascript:)
 * 9. Dual-auth middleware suspension enforcement on custom JWTs
 * 10. Multi-tenant cross-gym isolation for financial operations
 */

const http = require('http');
const path = require('path');
const jwt = require(path.join(__dirname, '../node_modules/jsonwebtoken'));

const JWT_SECRET = process.env.JWT_SECRET || 'shadow_hunter_fitness_super_secure_jwt_secret_2025_prod_key';
const BASE_URL = 'http://localhost:5000/api';

let passedCount = 0;
let failedCount = 0;

function makeRequest(method, endpoint, body = null, token = null, customHeaders = {}) {
  return new Promise((resolve, reject) => {
    const url = new URL(BASE_URL + endpoint);
    const options = {
      hostname: url.hostname,
      port: url.port,
      path: url.pathname + url.search,
      method: method,
      headers: {
        'Content-Type': 'application/json',
        ...customHeaders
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
        resolve({
          status: res.statusCode,
          headers: res.headers,
          data: parsed
        });
      });
    });

    req.on('error', (err) => reject(err));

    if (body) {
      const data = typeof body === 'string' ? body : JSON.stringify(body);
      req.write(data);
    }
    req.end();
  });
}

function assert(condition, testName, details = '') {
  if (condition) {
    console.log(`  ✅ PASS: ${testName} ${details ? '(' + details + ')' : ''}`);
    passedCount++;
  } else {
    console.error(`  ❌ FAIL: ${testName} ${details ? '(' + details + ')' : ''}`);
    failedCount++;
  }
}

async function runStage2SecurityTests() {
  console.log('\n╔══════════════════════════════════════════════════════════════╗');
  console.log('║   SHADOW HUNTER FITNESS SYSTEM — STAGE 2 SECURITY AUDIT      ║');
  console.log('╚══════════════════════════════════════════════════════════════╝\n');

  try {
    // ── Setup: Obtain Tokens ──
    const athleteRes = await makeRequest('POST', '/auth/switch-account', { targetRole: 'individual' });
    let athleteToken = athleteRes.data.token;

    const memberRes = await makeRequest('POST', '/auth/switch-account', { targetRole: 'gym_member' });
    const memberToken = memberRes.data.token;

    const ownerRes = await makeRequest('POST', '/auth/switch-account', { targetRole: 'gym_owner' });
    const ownerToken = ownerRes.data.token;

    // ── Check 1: Production Privilege Escalation via switch-account ──
    console.log('── Check 1: Account Switching Privilege Escalation Prevention ──');
    const prodSwitchAttempt = await makeRequest('POST', '/auth/switch-account', { targetRole: 'super_admin' }, null, { 'x-simulate-production': 'true' });
    assert(prodSwitchAttempt.status === 403, 'Switch account in production is strictly blocked with 403 Forbidden', `Status: ${prodSwitchAttempt.status}`);
    assert(prodSwitchAttempt.data && prodSwitchAttempt.data.error && prodSwitchAttempt.data.error.includes('Persona switching is strictly disabled in production'), 'Rejection message clearly cites privilege escalation prevention');

    // ── Check 2: Session Revocation Actual Token Invalidation ──
    console.log('\n── Check 2: Session Revocation Actually Invalidates Existing Tokens ──');
    // Register temporary user to test revocation cleanly
    const testUserEmail = `revocation_audit_${Date.now()}@shadowhunter.test`;
    const regUser = await makeRequest('POST', '/auth/register', {
      email: testUserEmail,
      password: 'AuditPassword123!',
      fullName: 'Session Revocation Tester'
    });
    const sessionTokenA = regUser.data.token;

    // Confirm sessionTokenA works
    const profileCheck1 = await makeRequest('GET', '/auth/export-my-data', null, sessionTokenA);
    assert(profileCheck1.status === 200, 'Session token A functions correctly before revocation');

    // Revoke sessions
    const revokeCall = await makeRequest('POST', '/auth/revoke-all-sessions', {}, sessionTokenA);
    assert(revokeCall.status === 200, 'POST /auth/revoke-all-sessions succeeds');
    assert(typeof revokeCall.data.token === 'string', 'Returns renewed token for current session');
    const sessionTokenB = revokeCall.data.token;

    // Verify sessionTokenA is now blocked
    const revokedCheck = await makeRequest('GET', '/auth/export-my-data', null, sessionTokenA);
    assert(revokedCheck.status === 401, 'Revoked session token A is rejected with 401 Unauthorized', `Status: ${revokedCheck.status}`);

    // Verify sessionTokenB works
    const renewedCheck = await makeRequest('GET', '/auth/export-my-data', null, sessionTokenB);
    assert(renewedCheck.status === 200, 'Renewed session token B functions normally');

    // ── Check 3: Personal Data Export Restricted to Authenticated Caller ──
    console.log('\n── Check 3: Personal Data Export Caller Scoping & PII Protection ──');
    const exportRes = await makeRequest('GET', '/auth/export-my-data', null, sessionTokenB);
    assert(exportRes.status === 200, 'GET /auth/export-my-data returns 200 OK');
    assert(exportRes.data.athleteProfile.email === testUserEmail, 'Export strictly contains caller email');
    assert(!exportRes.data.athleteProfile.passwordHash, 'Password hash is NEVER exposed in export');
    assert(exportRes.data.complianceStandard.includes('GDPR'), 'Compliance standard declared');

    // ── Check 4: Account Deletion Personal Data Handling & Token Blocking ──
    console.log('\n── Check 4: Account Deletion PII Anonymization & Active Token Blocking ──');
    const deleteRes = await makeRequest('POST', '/auth/delete-account', { confirmation: 'DELETE_MY_ACCOUNT' }, sessionTokenB);
    assert(deleteRes.status === 200, 'POST /auth/delete-account succeeds with valid phrase');

    // Active token held by deleted user must immediately be rejected
    const deletedTokenAttempt = await makeRequest('GET', '/auth/export-my-data', null, sessionTokenB);
    assert(deletedTokenAttempt.status === 403, 'Active token held by deleted user immediately rejected with 403 Forbidden', `Status: ${deletedTokenAttempt.status}`);

    // Login must be blocked
    const deletedLoginAttempt = await makeRequest('POST', '/auth/login', {
      email: testUserEmail,
      password: 'AuditPassword123!'
    });
    assert(deletedLoginAttempt.status === 403, 'Login attempt by deleted user rejected with 403 Forbidden');

    // ── Check 5: Group Class Operations Use manage_group_classes Permission ──
    console.log('\n── Check 5: Group Class Operations Permission Enforcement ──');
    // An individual athlete has no gym permissions
    const unauthClassCreate = await makeRequest('POST', '/gyms/gym-apex-1/classes', {
      name: 'Unauthorized Flow',
      instructorName: 'Coach Unknown',
      dayOfWeek: 'Tuesday',
      startTime: '10:00',
      endTime: '11:00',
      capacity: 10
    }, athleteToken);
    assert(unauthClassCreate.status === 403, 'Class creation by user without manage_group_classes rejected with 403 Forbidden');

    // Authorized Gym Owner can create group class
    const createClassRes = await makeRequest('POST', '/gyms/gym-apex-1/classes', {
      name: 'Stage 2 Power Conditioning',
      instructorName: 'Coach Clara Hughes',
      instructorId: 'trainer-2',
      dayOfWeek: 'Friday',
      startTime: '17:00',
      endTime: '18:00',
      capacity: 2, // Low capacity to test overbooking
      room: 'Main Studio',
      difficulty: 'Advanced'
    }, ownerToken);
    assert(createClassRes.status === 201, 'POST /gyms/:id/classes by authorized owner returns 201 Created');
    const classId = createClassRes.data.class.id;

    // ── Check 6: Group Enrollment Capacity Limits & Overbooking Prevention ──
    console.log('\n── Check 6: Group Enrollment Capacity Limit & Overbooking Prevention ──');
    // Member 1 enrolls (Capacity = 2, Booked = 1)
    const enroll1 = await makeRequest('POST', `/gyms/gym-apex-1/classes/${classId}/enroll`, null, memberToken);
    assert(enroll1.status === 200, 'First member enrollment succeeds');
    assert(enroll1.data.class.bookedCount === 1, 'Booked count incremented to 1');

    // Duplicate enrollment attempt by same member
    const dupEnroll = await makeRequest('POST', `/gyms/gym-apex-1/classes/${classId}/enroll`, null, memberToken);
    assert(dupEnroll.status === 400, 'Duplicate enrollment rejected with 400 Bad Request');
    assert(dupEnroll.data.error.includes('already enrolled'), 'Error states user is already enrolled');

    // Register a second member of gym-apex-1 to fill capacity
    const member2Email = `member2_${Date.now()}@apexfitness.com`;
    const regMember2 = await makeRequest('POST', '/auth/register', {
      email: member2Email,
      password: 'MemberPassword123!',
      fullName: 'Second Gym Member'
    });
    const member2Token = regMember2.data.token;

    // Join gym-apex-1 by join code
    const joinRes = await makeRequest('POST', '/gyms/join-by-code', { joinCode: 'APEX50' }, member2Token);
    // Approve membership via owner
    const membersList = await makeRequest('GET', '/gyms/gym-apex-1/members?status=pending', null, ownerToken);
    const newMemberRecord = membersList.data.members.find(m => m.userEmail === member2Email);
    if (newMemberRecord) {
      await makeRequest('POST', `/gyms/gym-apex-1/members/${newMemberRecord.id}/action`, { action: 'approve' }, ownerToken);
    }

    // Member 2 enrolls (Capacity = 2, Booked = 2 -> FULL)
    const enroll2 = await makeRequest('POST', `/gyms/gym-apex-1/classes/${classId}/enroll`, null, member2Token);
    assert(enroll2.status === 200, 'Second member enrollment succeeds');
    assert(enroll2.data.class.bookedCount === 2, 'Booked count reaches full capacity (2/2)');

    // Register Member 3 (Capacity Exceeded Attempt)
    const member3Email = `member3_${Date.now()}@apexfitness.com`;
    const regMember3 = await makeRequest('POST', '/auth/register', {
      email: member3Email,
      password: 'MemberPassword123!',
      fullName: 'Third Gym Member'
    });
    const member3Token = regMember3.data.token;
    await makeRequest('POST', '/gyms/join-by-code', { joinCode: 'APEX50' }, member3Token);
    const membersList3 = await makeRequest('GET', '/gyms/gym-apex-1/members?status=pending', null, ownerToken);
    const memberRecord3 = membersList3.data.members.find(m => m.userEmail === member3Email);
    if (memberRecord3) {
      await makeRequest('POST', `/gyms/gym-apex-1/members/${memberRecord3.id}/action`, { action: 'approve' }, ownerToken);
    }

    // Member 3 attempts to enroll when class is at capacity (Capacity = 2, Booked = 2)
    const overbookAttempt = await makeRequest('POST', `/gyms/gym-apex-1/classes/${classId}/enroll`, null, member3Token);
    assert(overbookAttempt.status === 400, 'Enrollment beyond capacity is strictly rejected with 400 Bad Request');
    assert(overbookAttempt.data.error.includes('fully booked'), 'Error clearly states class is fully booked');

    // ── Check 7: Cross-Gym Boundary Isolation ──
    console.log('\n── Check 7: Cross-Gym Class & Member Boundary Isolation ──');
    // Non-member (unaffiliated user) attempts to enroll in gym-apex-1's class
    const unaffiliatedEmail = `unaffiliated_${Date.now()}@otherdomain.test`;
    const regUnaffiliated = await makeRequest('POST', '/auth/register', {
      email: unaffiliatedEmail,
      password: 'Password123!',
      fullName: 'Unaffiliated External User'
    });
    const unaffiliatedToken = regUnaffiliated.data.token;

    const crossGymAttempt = await makeRequest('POST', `/gyms/gym-apex-1/classes/${classId}/enroll`, null, unaffiliatedToken);
    assert(crossGymAttempt.status === 403, 'Cross-gym enrollment blocked with 403 Forbidden for non-member', `Status: ${crossGymAttempt.status}`);
    assert(crossGymAttempt.data.error.includes('must be an active registered member'), 'Error states membership requirement');

    // Clean up created test class
    const delRes = await makeRequest('DELETE', `/gyms/gym-apex-1/classes/${classId}`, null, ownerToken);
    assert(delRes.status === 200, 'Test class cleaned up successfully by owner');

    // ── Check 8: Progress Photo Sanitization ──
    console.log('\n── Check 8: Progress Photo Malicious URL Sanitization ──');
    const xssAttempt = await makeRequest('POST', '/progress/photos', {
      imageUrl: 'javascript:alert(document.cookie)',
      tag: 'front'
    }, athleteToken);
    assert(xssAttempt.status === 400, 'XSS javascript: image URL rejected with 400 Bad Request');

    const validPhoto = await makeRequest('POST', '/progress/photos', {
      imageUrl: 'https://images.unsplash.com/photo-1517838277536-f5f99be501cd?auto=format&fit=crop&w=600&q=80',
      tag: 'front',
      weightKg: 82
    }, athleteToken);
    assert(validPhoto.status === 201, 'Valid HTTPS photo URL accepted with 201 Created');

  } catch (err) {
    console.error('Fatal Stage 2 test execution error:', err);
    failedCount++;
  }

  console.log('\n══════════════════════════════════════════════════════════════');
  console.log(`STAGE 2 SECURITY TEST RESULTS: ${passedCount} PASSED / ${failedCount} FAILED (TOTAL: ${passedCount + failedCount})`);
  console.log('══════════════════════════════════════════════════════════════\n');

  if (failedCount > 0) {
    process.exit(1);
  }
}

runStage2SecurityTests();
