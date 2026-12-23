import test from 'node:test';
import assert from 'node:assert';

const BASE_URL = process.env.TEST_API_URL || 'http://localhost:5000/api';

test('1. Health Check Endpoint', async () => {
  const res = await fetch(`${BASE_URL}/health`);
  assert.strictEqual(res.status, 200);
  const data = await res.json();
  assert.strictEqual(data.status, 'operational');
  assert.strictEqual(data.system, 'SHADOW HUNTER FITNESS SYSTEM API');
});

test('2. Auth Registration & Duplicate Prevention', async () => {
  const uniqueEmail = `test_athlete_${Date.now()}@shadowhunter.com`;
  
  // Register new user
  const regRes = await fetch(`${BASE_URL}/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      email: uniqueEmail,
      password: 'SecurePass123!',
      fullName: 'Test Athlete',
      role: 'individual',
      fitnessGoal: 'muscle_building'
    })
  });
  assert.strictEqual(regRes.status, 201);
  const regData = await regRes.json();
  assert.ok(regData.token, 'Token should be returned on registration');
  assert.strictEqual(regData.user.email, uniqueEmail);

  // Attempt duplicate registration
  const dupRes = await fetch(`${BASE_URL}/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      email: uniqueEmail,
      password: 'AnotherPassword123!',
      fullName: 'Test Athlete Duplicate'
    })
  });
  assert.strictEqual(dupRes.status, 409, 'Duplicate email should yield 409 conflict');
});

test('3. Auth Login Flow', async () => {
  // Invalid credentials check
  const badRes = await fetch(`${BASE_URL}/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      email: 'nonexistent_athlete@shadowhunter.com',
      password: 'wrong_password_xyz'
    })
  });
  assert.strictEqual(badRes.status, 401);

  // Register a verified user to test successful login
  const loginTestEmail = `login_test_${Date.now()}@shadowhunter.com`;
  const regRes = await fetch(`${BASE_URL}/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      email: loginTestEmail,
      password: 'MyLoginPass123!',
      fullName: 'Login Test Athlete',
      role: 'individual'
    })
  });
  assert.strictEqual(regRes.status, 201);

  // Valid credentials login
  const okRes = await fetch(`${BASE_URL}/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      email: loginTestEmail,
      password: 'MyLoginPass123!'
    })
  });
  assert.strictEqual(okRes.status, 200);
  const okData = await okRes.json();
  assert.ok(okData.token, 'User should receive a valid JWT token');
  assert.strictEqual(okData.user.email, loginTestEmail);
});
test('4. Password Reset & Verification Workflow', async () => {
  const forgotRes = await fetch(`${BASE_URL}/auth/forgot-password`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'admin@shadowhunter.com' })
  });

  assert.strictEqual(forgotRes.status, 200);

  const forgotData = await forgotRes.json();

  assert.ok(
    forgotData.message.includes('secure reset email'),
    'Password reset request accepted'
  );

  assert.strictEqual(
    forgotData.simulatedResetToken,
    undefined,
    'Reset token must never be exposed in API response'
  );

  const invalidResetRes = await fetch(`${BASE_URL}/auth/reset-password`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      token: 'invalid-test-token',
      newPassword: 'admin123456'
    })
  });

  assert.strictEqual(
    invalidResetRes.status,
    400,
    'Invalid reset token must be rejected'
  );
});

test('5. Subscriptions Plans & Gym Discount Code', async () => {
  const plansRes = await fetch(`${BASE_URL}/subscriptions/plans`);
  assert.strictEqual(plansRes.status, 200);
  const plansData = await plansRes.json();
  assert.ok(Array.isArray(plansData.plans), 'Subscription plans must be an array');
  assert.ok(plansData.plans.length > 0, 'Must have active subscription plans');
});

test('6. Multi-Tenant Gym Boundary Protection', async () => {
  // Login as Gym A Owner (Marcus Sterling / gym-apex-1)
  const loginRes = await fetch(`${BASE_URL}/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      email: 'owner@apexfitness.com',
      password: 'owner123'
    })
  });
  assert.strictEqual(loginRes.status, 200);
  const { token } = await loginRes.json();

  // Attempt to access Gym B (gym-titan-2) private member records
  const leakRes = await fetch(`${BASE_URL}/gyms/gym-titan-2/members`, {
    headers: { 'Authorization': `Bearer ${token}` }
  });
  assert.strictEqual(leakRes.status, 403, 'Cross-gym data access must be rejected with 403 Forbidden');
  const leakData = await leakRes.json();
  assert.ok(leakData.error.includes('clearance for gym facility'));
});

test('7. Privilege Escalation Prevention', async () => {
  // Login as individual athlete
  const regEmail = `athlete_escalation_${Date.now()}@shadowhunter.com`;
  const regRes = await fetch(`${BASE_URL}/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      email: regEmail,
      password: 'SafePassword123!',
      fullName: 'Regular Athlete',
      role: 'individual'
    })
  });
  assert.strictEqual(regRes.status, 201);
  const { token } = await regRes.json();

  // Direct REST API attempt to access Super Admin executive metrics
  const adminRes = await fetch(`${BASE_URL}/admin/metrics`, {
    headers: { 'Authorization': `Bearer ${token}` }
  });
  assert.strictEqual(adminRes.status, 403, 'Non-admin users must be strictly blocked from admin routes');
});

test('8. Gym Collaboration 50% Discount Verification', async () => {
  // Login to make authenticated discount code check
  const regEmail = `athlete_discount_${Date.now()}@shadowhunter.com`;
  const regRes = await fetch(`${BASE_URL}/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      email: regEmail,
      password: 'SafePassword123!',
      fullName: 'Discount Tester'
    })
  });
  const { token } = await regRes.json();

  const discRes = await fetch(`${BASE_URL}/subscriptions/verify-discount-code`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${token}`
    },
    body: JSON.stringify({ code: 'APEX50' })
  });
  assert.strictEqual(discRes.status, 200);
  const discData = await discRes.json();
  assert.strictEqual(discData.valid, true);
  assert.strictEqual(discData.discountPercentage, 50);
});

test('9. All-India Regional Leaderboards & Rankings', async () => {
  const lbRes = await fetch(`${BASE_URL}/leaderboards/gyms?scope=national&period=monthly`);
  assert.strictEqual(lbRes.status, 200);
  const lbData = await lbRes.json();
  assert.ok(Array.isArray(lbData.rankings), 'Rankings must be an array');
  assert.strictEqual(lbData.antiAbuseVerified, true);
  assert.ok(lbData.rankings[0].score >= lbData.rankings[1].score, 'Leaderboards must be sorted descending');
});

test('10. Dynamic Missions & Challenges Retrieval', async () => {
  // Login to check missions
  const regEmail = `athlete_missions_${Date.now()}@shadowhunter.com`;
  const regRes = await fetch(`${BASE_URL}/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      email: regEmail,
      password: 'SafePassword123!',
      fullName: 'Missions Tester'
    })
  });
  const { token } = await regRes.json();

  const misRes = await fetch(`${BASE_URL}/challenges/missions`, {
    headers: { 'Authorization': `Bearer ${token}` }
  });
  assert.strictEqual(misRes.status, 200);
  const misData = await misRes.json();
  assert.ok(Array.isArray(misData.missions), 'Missions must be an array');
});
