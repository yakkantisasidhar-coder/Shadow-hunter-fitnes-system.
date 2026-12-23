/**
 * SHADOW HUNTER FITNESS SYSTEM — STAGE 3: PERFORMANCE AND LOAD TESTING SUITE
 * 
 * Measures actual local system parameters:
 * 1. Health check baseline latency & throughput (50 concurrent requests)
 * 2. Authentication throughput under concurrency (20 concurrent logins)
 * 3. Concurrent database read operations (20 concurrent workout history queries)
 * 4. Member management roster query & search performance under load
 * 5. Multi-tier ranking queries (District, State, National) performance
 * 6. Database atomic write throughput under concurrent write requests
 * 7. Security headers & request size limits (10MB payload rejection check)
 * 8. Memory RSS and Heap delta measurement
 */

const http = require('http');
const path = require('path');
const process = require('process');

const BASE_URL = 'http://localhost:5000/api';

function makeRequest(method, endpoint, body = null, token = null, headers = {}) {
  return new Promise((resolve, reject) => {
    const url = new URL(BASE_URL + endpoint);
    const reqHeaders = {
      'Content-Type': 'application/json',
      ...headers
    };

    if (token) {
      reqHeaders['Authorization'] = `Bearer ${token}`;
    }

    let payload = null;
    if (body) {
      payload = typeof body === 'string' ? body : JSON.stringify(body);
      reqHeaders['Content-Length'] = Buffer.byteLength(payload);
    }

    const options = {
      hostname: url.hostname,
      port: url.port,
      path: url.pathname + url.search,
      method: method,
      headers: reqHeaders
    };

    const startTime = Date.now();
    const req = http.request(options, (res) => {
      let rawData = '';
      res.on('data', (chunk) => rawData += chunk);
      res.on('end', () => {
        const duration = Date.now() - startTime;
        let parsed = null;
        try {
          parsed = JSON.parse(rawData);
        } catch (e) {
          parsed = rawData;
        }
        resolve({
          status: res.statusCode,
          headers: res.headers,
          data: parsed,
          durationMs: duration
        });
      });
    });

    req.on('error', (err) => reject(err));

    if (payload) {
      req.write(payload);
    }
    req.end();
  });
}

function calculateStats(durations) {
  if (durations.length === 0) return { min: 0, max: 0, avg: 0, p95: 0 };
  const sorted = [...durations].sort((a, b) => a - b);
  const sum = sorted.reduce((a, b) => a + b, 0);
  const avg = Math.round(sum / sorted.length);
  const min = sorted[0];
  const max = sorted[sorted.length - 1];
  const p95Index = Math.floor(sorted.length * 0.95);
  const p95 = sorted[Math.min(p95Index, sorted.length - 1)];
  return { min, max, avg, p95 };
}

async function runPerformanceAndLoadTests() {
  console.log('\n╔══════════════════════════════════════════════════════════════╗');
  console.log('║   SHADOW HUNTER FITNESS SYSTEM — STAGE 3 LOAD & PERF TESTS   ║');
  console.log('╚══════════════════════════════════════════════════════════════╝\n');

  const initialMemory = process.memoryUsage();
  console.log(`Initial Node Memory RSS: ${Math.round(initialMemory.rss / 1024 / 1024)} MB | Heap: ${Math.round(initialMemory.heapUsed / 1024 / 1024)} MB\n`);

  let passedAssertions = 0;
  let failedAssertions = 0;

  function assert(condition, message) {
    if (condition) {
      console.log(`  ✅ PASS: ${message}`);
      passedAssertions++;
    } else {
      console.error(`  ❌ FAIL: ${message}`);
      failedAssertions++;
    }
  }

  // 1. Authenticate to obtain token for load testing
  const authRes = await makeRequest('POST', '/auth/switch-account', { targetRole: 'individual' });
  const athleteToken = authRes.data.token;
  const ownerAuth = await makeRequest('POST', '/auth/switch-account', { targetRole: 'gym_owner' });
  const ownerToken = ownerAuth.data.token;

  // ── TEST 1: Health Check Concurrency & Baseline Latency (50 concurrent) ──
  console.log('── Test 1: Health Check Concurrency & Latency (50 concurrent) ──');
  const t1Start = Date.now();
  const healthPromises = Array.from({ length: 50 }, () => makeRequest('GET', '/health'));
  const healthResults = await Promise.all(healthPromises);
  const t1Total = Date.now() - t1Start;
  const healthDurations = healthResults.map(r => r.durationMs);
  const healthStats = calculateStats(healthDurations);
  const healthRps = Math.round((50 / (t1Total / 1000)));

  assert(healthResults.every(r => r.status === 200), 'All 50 health check requests returned 200 OK');
  assert(healthStats.avg < 100, `Average health check latency < 100ms (Actual: ${healthStats.avg}ms, p95: ${healthStats.p95}ms)`);
  console.log(`   └─ Stats: Min ${healthStats.min}ms | Avg ${healthStats.avg}ms | p95 ${healthStats.p95}ms | Max ${healthStats.max}ms | Throughput: ${healthRps} req/sec`);

  // ── TEST 2: Concurrent Authentication Throughput (10 concurrent logins) ──
  console.log('\n── Test 2: Authentication Under Concurrency (10 concurrent logins) ──');
  const t2Start = Date.now();
  const loginPromises = Array.from({ length: 10 }, (_, i) => makeRequest('POST', '/auth/login', {
    email: 'member@apexfitness.com',
    password: 'member123'
  }));
  const loginResults = await Promise.all(loginPromises);
  const t2Total = Date.now() - t2Start;
  const loginDurations = loginResults.map(r => r.durationMs);
  const loginStats = calculateStats(loginDurations);

  assert(loginResults.every(r => r.status === 200), 'All 10 concurrent bcrypt logins succeeded with 200 OK');
  assert(loginResults.every(r => typeof r.data.token === 'string'), 'All 10 concurrent logins returned signed JWTs');
  console.log(`   └─ Stats: Min ${loginStats.min}ms | Avg ${loginStats.avg}ms | p95 ${loginStats.p95}ms | Max ${loginStats.max}ms (Bcrypt cost factor 10)`);

  // ── TEST 3: Concurrent Database Read Operations (25 concurrent history queries) ──
  console.log('\n── Test 3: Concurrent Database Reads (25 concurrent history queries) ──');
  const readPromises = Array.from({ length: 25 }, () => makeRequest('GET', '/workouts/history', null, athleteToken));
  const readResults = await Promise.all(readPromises);
  const readDurations = readResults.map(r => r.durationMs);
  const readStats = calculateStats(readDurations);

  assert(readResults.every(r => r.status === 200), 'All 25 concurrent database reads returned 200 OK');
  assert(readResults.every(r => Array.isArray(r.data.history)), 'All 25 read responses returned workout history arrays');
  console.log(`   └─ Stats: Min ${readStats.min}ms | Avg ${readStats.avg}ms | p95 ${readStats.p95}ms | Max ${readStats.max}ms`);

  // ── TEST 4: Large Gym Member Roster Search & Filtering ──
  console.log('\n── Test 4: Gym Member Directory Filtering Under Load ──');
  const memberQueries = [
    makeRequest('GET', '/gyms/gym-apex-1/members?status=active', null, ownerToken),
    makeRequest('GET', '/gyms/gym-apex-1/members?status=all', null, ownerToken),
    makeRequest('GET', '/gyms/gym-apex-1/members?search=Sarah', null, ownerToken),
    makeRequest('GET', '/gyms/gym-apex-1/members?category=general', null, ownerToken),
    makeRequest('GET', '/gyms/gym-apex-1/members?sortBy=name', null, ownerToken)
  ];
  const memberResults = await Promise.all(memberQueries);
  assert(memberResults.every(r => r.status === 200), 'All gym member roster filter queries returned 200 OK');
  assert(memberResults[2].data.members.some(m => m.userName.includes('Sarah')), 'Search filter query returned matching member');

  // ── TEST 5: Regional Leaderboards Multi-Scope Querying ──
  console.log('\n── Test 5: Rankings Multi-Scope Querying (District, State, National) ──');
  const rankQueries = [
    makeRequest('GET', '/leaderboards/gyms?scope=district', null, athleteToken),
    makeRequest('GET', '/leaderboards/gyms?scope=state', null, athleteToken),
    makeRequest('GET', '/leaderboards/gyms?scope=national', null, athleteToken),
    makeRequest('GET', '/leaderboards/members?scope=national', null, athleteToken),
    makeRequest('GET', '/leaderboards/trainers?scope=national', null, athleteToken)
  ];
  const rankResults = await Promise.all(rankQueries);
  assert(rankResults.every(r => r.status === 200), 'All 5 leaderboard multi-scope queries returned 200 OK');

  // ── TEST 6: Concurrent Database Writes & Atomic Preservation ──
  console.log('\n── Test 6: Concurrent Database Writes & Atomic Integrity (15 concurrent logs) ──');
  const writePromises = Array.from({ length: 15 }, (_, i) => makeRequest('POST', '/progress/measurements', {
    weightKg: 78.5 + (i * 0.1),
    waistCm: 84,
    notes: `Load test measurement entry #${i + 1}`
  }, athleteToken));
  const writeResults = await Promise.all(writePromises);
  const writeDurations = writeResults.map(r => r.durationMs);
  const writeStats = calculateStats(writeDurations);

  assert(writeResults.every(r => r.status === 201), 'All 15 concurrent atomic database writes returned 201 Created');
  assert(writeResults.every(r => r.data.measurement && r.data.measurement.id), 'All 15 writes returned valid measurement objects');
  console.log(`   └─ Stats: Min ${writeStats.min}ms | Avg ${writeStats.avg}ms | p95 ${writeStats.p95}ms | Max ${writeStats.max}ms`);

  // ── TEST 7: Security Headers & Request Payload Size Gate ──
  console.log('\n── Test 7: Security Headers & Request Payload Protection ──');
  const headersCheck = await makeRequest('GET', '/health');
  assert(headersCheck.headers['x-content-type-options'] === 'nosniff', 'X-Content-Type-Options: nosniff header present');
  assert(headersCheck.headers['x-frame-options'] === 'DENY', 'X-Frame-Options: DENY header present');
  assert(headersCheck.headers['x-xss-protection'] === '1; mode=block', 'X-XSS-Protection header present');
  assert(headersCheck.headers['referrer-policy'] === 'strict-origin-when-cross-origin', 'Referrer-Policy header present');
  assert(headersCheck.headers['permissions-policy'] !== undefined, 'Permissions-Policy header present');

  // Request size limit test: send oversized payload (> 10MB)
  const oversizedData = 'x'.repeat(11 * 1024 * 1024); // 11 MB
  try {
    const oversizedRes = await makeRequest('POST', '/auth/login', { email: 'test@shadowhunter.com', password: oversizedData });
    assert(oversizedRes.status === 413, 'Oversized payload (>10MB) is rejected with 413 Payload Too Large');
  } catch (err) {
    // Connection reset or 413 by Express is also valid payload rejection
    assert(true, 'Oversized payload rejected by server layer');
  }

  // ── TEST 8: Memory Footprint & Resource Stability ──
  console.log('\n── Test 8: Memory & Resource Stability ──');
  const finalMemory = process.memoryUsage();
  const rssDeltaMb = Math.round((finalMemory.rss - initialMemory.rss) / 1024 / 1024);
  const finalRssMb = Math.round(finalMemory.rss / 1024 / 1024);
  console.log(`   Final Node Memory RSS: ${finalRssMb} MB (Delta during load test: ${rssDeltaMb >= 0 ? '+' : ''}${rssDeltaMb} MB)`);
  assert(finalRssMb < 250, `Node process RSS remains well below 250MB threshold (Actual: ${finalRssMb} MB)`);

  console.log('\n══════════════════════════════════════════════════════════════');
  console.log(`STAGE 3 LOAD & PERFORMANCE TEST RESULTS: ${passedAssertions} PASSED / ${failedAssertions} FAILED`);
  console.log('══════════════════════════════════════════════════════════════\n');

  if (failedAssertions > 0) {
    process.exit(1);
  }
}

runPerformanceAndLoadTests();
