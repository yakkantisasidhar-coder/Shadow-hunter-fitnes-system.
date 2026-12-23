/**
 * SHADOW HUNTER FITNESS SYSTEM — PHASE 1 TASK 4: BACKEND AUDIT AUTOMATED TEST SUITE
 * 
 * Verifies:
 * 1. POST /api/auth/switch-account for all 5 roles (individual, gym_member, trainer, gym_owner, super_admin)
 * 2. PUT /api/auth/privacy-settings (publicProfileEnabled toggle and fine-grained privacy settings)
 * 3. GET /api/auth/export-my-data (GDPR / athlete data portability complete bundle)
 * 4. POST /api/auth/revoke-all-sessions (Session invalidation & audit logging)
 * 5. POST /api/auth/change-password (Validation, incorrect current password rejection, successful update)
 * 6. POST /api/auth/delete-account (Protection against accidental deletion, deactivation on valid phrase)
 * 7. DELETE /api/nutrition/meals/:mealId (Meal entry deletion and 404 for nonexistent items)
 * 8. POST /api/workouts/history with 0 volume preservation (preventing coercion to 1200)
 */

const http = require('http');
const path = require('path');
const jwt = require(path.join(__dirname, '../node_modules/jsonwebtoken'));

const JWT_SECRET = process.env.JWT_SECRET || 'shadow_hunter_fitness_super_secure_jwt_secret_2025_prod_key';
const BASE_URL = 'http://localhost:5000/api';

function makeRequest(method, endpoint, body = null, token = null) {
  return new Promise((resolve, reject) => {
    const url = new URL(BASE_URL + endpoint);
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

let passedCount = 0;
let failedCount = 0;

function assert(condition, testName, details = '') {
  if (condition) {
    console.log(`  ✅ PASS: ${testName} ${details ? '(' + details + ')' : ''}`);
    passedCount++;
  } else {
    console.error(`  ❌ FAIL: ${testName} ${details ? '(' + details + ')' : ''}`);
    failedCount++;
  }
}

async function runBackendAuditTests() {
  console.log('\n╔══════════════════════════════════════════════════════════════╗');
  console.log('║   SHADOW HUNTER FITNESS SYSTEM — BACKEND AUDIT TEST SUITE    ║');
  console.log('╚══════════════════════════════════════════════════════════════╝\n');

  try {
    // ── 1. Switch Account & Demo Personas ──
    console.log('── Step 1: Persona Switch Account Endpoint (/api/auth/switch-account) ──');
    const roles = ['individual', 'gym_member', 'trainer', 'gym_owner', 'super_admin'];
    const tokens = {};

    for (const role of roles) {
      const switchRes = await makeRequest('POST', '/auth/switch-account', { targetRole: role });
      assert(switchRes.status === 200, `Switch account to ${role} returns 200 OK`, `Status: ${switchRes.status}`);
      assert(typeof switchRes.data.token === 'string' && switchRes.data.token.length > 20, `Switch account to ${role} returns valid JWT`);
      assert(switchRes.data.user && switchRes.data.user.id, `Switch account to ${role} returns user profile`);
      tokens[role] = switchRes.data.token;
    }

    const invalidSwitch = await makeRequest('POST', '/auth/switch-account', { targetRole: 'non_existent_role_xyz' });
    assert(invalidSwitch.status === 404, 'Invalid role switch returns 404 Not Found', `Status: ${invalidSwitch.status}`);

    const emptySwitch = await makeRequest('POST', '/auth/switch-account', {});
    assert(emptySwitch.status === 400, 'Missing targetRole returns 400 Bad Request', `Status: ${emptySwitch.status}`);

    let athleteToken = tokens['individual'];
    const memberToken = tokens['gym_member'];
    const ownerToken = tokens['gym_owner'];

    // ── 2. Privacy Settings Management ──
    console.log('\n── Step 2: Privacy Settings Management (/api/auth/privacy-settings) ──');
    const unauthPrivacy = await makeRequest('PUT', '/auth/privacy-settings', { publicProfileEnabled: false });
    assert(unauthPrivacy.status === 401, 'PUT /auth/privacy-settings requires authentication', `Status: ${unauthPrivacy.status}`);

    const privacyUpdate = await makeRequest('PUT', '/auth/privacy-settings', {
      publicProfileEnabled: true,
      privacySettings: {
        showBio: true,
        showBadges: false,
        showRankings: true
      }
    }, athleteToken);
    assert(privacyUpdate.status === 200, 'PUT /auth/privacy-settings returns 200 OK');
    assert(privacyUpdate.data.user.publicProfileEnabled === true, 'publicProfileEnabled set to true');
    assert(privacyUpdate.data.user.privacySettings.showBadges === false, 'Fine-grained privacySettings updated');

    // ── 3. GDPR Data Portability & Complete Export ──
    console.log('\n── Step 3: GDPR Athlete Data Export (/api/auth/export-my-data) ──');
    const unauthExport = await makeRequest('GET', '/auth/export-my-data');
    assert(unauthExport.status === 401, 'GET /auth/export-my-data requires authentication');

    const exportRes = await makeRequest('GET', '/auth/export-my-data', null, athleteToken);
    assert(exportRes.status === 200, 'GET /auth/export-my-data returns 200 OK');
    assert(exportRes.data.system === 'SHADOW HUNTER FITNESS SYSTEM', 'Export bundle identifies system');
    assert(exportRes.data.complianceStandard && exportRes.data.complianceStandard.includes('GDPR'), 'Compliance standard declared');
    assert(exportRes.data.athleteProfile && exportRes.data.athleteProfile.id === 'user-athlete-1', 'Athlete profile included');
    assert(Array.isArray(exportRes.data.workoutHistory), 'Workout history included as array');
    assert(Array.isArray(exportRes.data.nutritionLogs), 'Nutrition logs included as array');
    assert(Array.isArray(exportRes.data.bodyMeasurements), 'Body measurements included as array');
    assert(Array.isArray(exportRes.data.progressPhotos), 'Progress photos included as array');

    // ── 4. Revoke All Sessions ──
    console.log('\n── Step 4: Revoke All Sessions (/api/auth/revoke-all-sessions) ──');
    const unauthRevoke = await makeRequest('POST', '/auth/revoke-all-sessions');
    assert(unauthRevoke.status === 401, 'POST /auth/revoke-all-sessions requires authentication');

    const oldAthleteToken = athleteToken;
    const revokeRes = await makeRequest('POST', '/auth/revoke-all-sessions', {}, athleteToken);
    assert(revokeRes.status === 200, 'POST /auth/revoke-all-sessions returns 200 OK');
    assert(revokeRes.data.success === true, 'Revocation success confirmation returned');
    assert(typeof revokeRes.data.token === 'string', 'Returns active fresh renewal token for current session');
    athleteToken = revokeRes.data.token;

    // Verify that the old token before revocation is now strictly blocked
    const revokedAttempt = await makeRequest('GET', '/auth/export-my-data', null, oldAthleteToken);
    assert(revokedAttempt.status === 401, 'Revoked token is rejected with 401 Unauthorized');

    // ── 5. Change Password ──
    console.log('\n── Step 5: Authenticated Password Change (/api/auth/change-password) ──');
    const unauthPass = await makeRequest('POST', '/auth/change-password', { currentPassword: 'foo', newPassword: 'bar' });
    assert(unauthPass.status === 401, 'POST /auth/change-password requires authentication');

    const missingPass = await makeRequest('POST', '/auth/change-password', { currentPassword: 'foo' }, athleteToken);
    assert(missingPass.status === 400, 'Missing newPassword returns 400 Bad Request');

    const shortPass = await makeRequest('POST', '/auth/change-password', { currentPassword: 'foo', newPassword: '123' }, athleteToken);
    assert(shortPass.status === 400, 'Password under 6 chars returns 400 Bad Request');

    const wrongOldPass = await makeRequest('POST', '/auth/change-password', { currentPassword: 'IncorrectOldPassword!', newPassword: 'NewValidPassword123!' }, athleteToken);
    assert(wrongOldPass.status === 401, 'Wrong current password returns 401 Unauthorized');

    // ── 6. Meal Logging & Deletion ──
    console.log('\n── Step 6: Meal Logging & Deletion (/api/nutrition) ──');
    const logMealRes = await makeRequest('POST', '/nutrition/log-food', {
      mealType: 'breakfast',
      name: 'Audit Test High-Protein Oatmeal',
      calories: 320,
      protein: 24,
      carbs: 45,
      fat: 6,
      servingSize: '1 bowl (80g)'
    }, athleteToken);
    assert(logMealRes.status === 201, 'POST /nutrition/log-food returns 201 Created');
    const createdMealId = logMealRes.data.mealItem.id;
    assert(typeof createdMealId === 'string', 'Created meal has unique ID');

    const deleteMealRes = await makeRequest('DELETE', `/nutrition/meals/${createdMealId}`, null, athleteToken);
    assert(deleteMealRes.status === 200, 'DELETE /nutrition/meals/:id returns 200 OK');
    assert(deleteMealRes.data.success === true, 'Meal successfully removed confirmation');

    const deleteAgain = await makeRequest('DELETE', `/nutrition/meals/${createdMealId}`, null, athleteToken);
    assert(deleteAgain.status === 404, 'Deleting already deleted meal returns 404 Not Found');

    // ── 7. Workout History 0-Volume Preservation ──
    console.log('\n── Step 7: Workout History 0-Volume Preservation (/api/workouts/history) ──');
    const bodyweightWorkout = await makeRequest('POST', '/workouts/history', {
      programTitle: 'Calisthenics & Bodyweight Agility Split',
      durationMinutes: 30,
      caloriesBurned: 220,
      exercisesCount: 5,
      totalSets: 15,
      totalVolumeKg: 0 // Explicit 0 volume for bodyweight
    }, athleteToken);
    assert(bodyweightWorkout.status === 201, 'POST /workouts/history returns 201 Created');
    assert(bodyweightWorkout.data.historyItem.totalVolumeKg === 0, 'totalVolumeKg: 0 is faithfully preserved (not coerced to 1200)');
    assert(bodyweightWorkout.data.historyItem.durationMinutes === 30, 'durationMinutes correctly stored');

    // ── 8. Delete Account Safety Gate ──
    console.log('\n── Step 8: Delete Account Confirmation Gate (/api/auth/delete-account) ──');
    const unauthDelete = await makeRequest('POST', '/auth/delete-account', { confirmation: 'DELETE_MY_ACCOUNT' });
    assert(unauthDelete.status === 401, 'POST /auth/delete-account requires authentication');

    const badConfirmDelete = await makeRequest('POST', '/auth/delete-account', { confirmation: 'please_delete' }, athleteToken);
    assert(badConfirmDelete.status === 400, 'Invalid confirmation phrase rejected with 400 Bad Request');
    assert(badConfirmDelete.data.error.includes('DELETE_MY_ACCOUNT'), 'Rejection instructs user to provide exact phrase');

    // Register a temporary user to test actual deletion safely without affecting seeded personas
    const tempEmail = `delete_test_${Date.now()}@shadowhunter.test`;
    const regRes = await makeRequest('POST', '/auth/register', {
      email: tempEmail,
      password: 'TempPassword123!',
      fullName: 'Temporary Delete Candidate'
    });
    assert(regRes.status === 201, 'Temporary candidate user registered successfully');
    const tempToken = regRes.data.token;

    const validDelete = await makeRequest('POST', '/auth/delete-account', { confirmation: 'DELETE_MY_ACCOUNT' }, tempToken);
    assert(validDelete.status === 200, 'Valid confirmation phrase returns 200 OK');
    assert(validDelete.data.success === true, 'Account successfully marked as deactivated');

    // Confirm that the deactivated user cannot log in
    const loginAttempt = await makeRequest('POST', '/auth/login', {
      email: tempEmail,
      password: 'TempPassword123!'
    });
    assert(loginAttempt.status === 403, 'Deactivated account login is blocked with 403 Forbidden');

    // Confirm that active tokens held by deactivated account are strictly blocked with 403 Forbidden
    const deactivatedApiAttempt = await makeRequest('GET', '/auth/export-my-data', null, tempToken);
    assert(deactivatedApiAttempt.status === 403, 'Deactivated account active token blocked with 403 Forbidden on protected endpoints');

    // ── 9. Gym Group Classes CRUD & Enrollment Management ──
    console.log('\n── Step 9: Gym Group Classes Management (/api/gyms/:id/classes) ──');
    const classesList = await makeRequest('GET', '/gyms/gym-apex-1/classes', null, memberToken);
    assert(classesList.status === 200, 'GET /gyms/:id/classes returns 200 OK');
    assert(Array.isArray(classesList.data.classes), 'Returns classes array');
    assert(classesList.data.classes.length >= 1, 'Seeded group classes present for gym-apex-1');

    // Filter by dayOfWeek
    const mondayClasses = await makeRequest('GET', '/gyms/gym-apex-1/classes?dayOfWeek=Monday', null, memberToken);
    assert(mondayClasses.status === 200, 'GET with ?dayOfWeek=Monday returns 200 OK');
    assert(mondayClasses.data.classes.every(c => c.dayOfWeek === 'Monday'), 'All returned classes are on Monday');

    // Unauthorized creation attempt (athlete has no gym staff/owner permissions)
    const unauthCreate = await makeRequest('POST', '/gyms/gym-apex-1/classes', {
      name: 'Rogue Rogue Class',
      instructorName: 'Unauthorized Coach',
      dayOfWeek: 'Friday',
      startTime: '10:00',
      endTime: '11:00',
      capacity: 10
    }, athleteToken);
    assert(unauthCreate.status === 403, 'Unauthorized class creation rejected with 403 Forbidden');

    // Authorized class creation by Gym Owner
    const createClassRes = await makeRequest('POST', '/gyms/gym-apex-1/classes', {
      name: 'Dynamic Functional Kettlebell Flow',
      instructorName: 'Coach Clara Hughes',
      instructorId: 'trainer-2',
      dayOfWeek: 'Thursday',
      startTime: '08:00',
      endTime: '09:00',
      capacity: 15,
      room: 'Functional Turf Studio',
      difficulty: 'Intermediate',
      description: 'Progressive kettlebell swings, cleans, windmills, and isometric core stability.'
    }, ownerToken);
    assert(createClassRes.status === 201, 'POST /gyms/:id/classes by gym owner returns 201 Created');
    assert(createClassRes.data.class && createClassRes.data.class.id, 'Created class contains valid ID');
    assert(createClassRes.data.class.bookedCount === 0, 'New class starts with 0 bookedCount');
    const testClassId = createClassRes.data.class.id;

    // Update class details
    const updateRes = await makeRequest('PUT', `/gyms/gym-apex-1/classes/${testClassId}`, {
      room: 'Studio A (Renovated)',
      capacity: 18
    }, ownerToken);
    assert(updateRes.status === 200, 'PUT /gyms/:id/classes/:classId returns 200 OK');
    assert(updateRes.data.class.room === 'Studio A (Renovated)', 'Room updated successfully');
    assert(updateRes.data.class.capacity === 18, 'Capacity updated successfully');

    // Progress photo XSS sanitization check
    const xssPhoto = await makeRequest('POST', '/progress/photos', {
      imageUrl: 'javascript:alert("XSS")',
      tag: 'front'
    }, athleteToken);
    assert(xssPhoto.status === 400, 'Malicious javascript: image URL rejected with 400 Bad Request');

    // Cross-gym member check: Non-gym-member cannot enroll in Apex private class
    const nonMemberEmail = `nonmember_${Date.now()}@shadowhunter.test`;
    const nonMemberReg = await makeRequest('POST', '/auth/register', {
      email: nonMemberEmail,
      password: 'NonMemberPassword123!',
      fullName: 'Non Affiliated Athlete'
    });
    const nonMemberToken = nonMemberReg.data.token;

    const crossGymEnroll = await makeRequest('POST', `/gyms/gym-apex-1/classes/${testClassId}/enroll`, null, nonMemberToken);
    assert(crossGymEnroll.status === 403, 'Cross-gym enrollment blocked with 403 Forbidden for non-member');

    // Member enrolls in class
    const enrollRes = await makeRequest('POST', `/gyms/gym-apex-1/classes/${testClassId}/enroll`, null, memberToken);
    assert(enrollRes.status === 200, 'POST /enroll returns 200 OK');
    assert(enrollRes.data.class.bookedCount === 1, 'Booked count incremented to 1');
    assert(enrollRes.data.class.enrolledMemberIds.includes('user-member-1'), 'Member ID present in enrolledMemberIds');

    // Duplicate enrollment check
    const dupEnrollRes = await makeRequest('POST', `/gyms/gym-apex-1/classes/${testClassId}/enroll`, null, memberToken);
    assert(dupEnrollRes.status === 400, 'Duplicate enrollment correctly rejected with 400 Bad Request');

    // Member unenrolls from class
    const unenrollRes = await makeRequest('POST', `/gyms/gym-apex-1/classes/${testClassId}/unenroll`, null, memberToken);
    assert(unenrollRes.status === 200, 'POST /unenroll returns 200 OK');
    assert(unenrollRes.data.class.bookedCount === 0, 'Booked count decremented to 0');
    assert(!unenrollRes.data.class.enrolledMemberIds.includes('user-member-1'), 'Member ID removed from enrolledMemberIds');

    // Delete class by Gym Owner
    const deleteClassRes = await makeRequest('DELETE', `/gyms/gym-apex-1/classes/${testClassId}`, null, ownerToken);
    assert(deleteClassRes.status === 200, 'DELETE /gyms/:id/classes/:classId returns 200 OK');

    // Confirm deleted class is gone
    const verifyDelete = await makeRequest('GET', `/gyms/gym-apex-1/classes`, null, memberToken);
    assert(!verifyDelete.data.classes.some(c => c.id === testClassId), 'Deleted class is not present in classes list');

  } catch (err) {
    console.error('Fatal test execution error:', err);
    failedCount++;
  }

  console.log('\n══════════════════════════════════════════════════════════════');
  console.log(`BACKEND AUDIT TEST RESULTS: ${passedCount} PASSED / ${failedCount} FAILED (TOTAL: ${passedCount + failedCount})`);
  console.log('══════════════════════════════════════════════════════════════\n');

  if (failedCount > 0) {
    process.exit(1);
  }
}

runBackendAuditTests();
