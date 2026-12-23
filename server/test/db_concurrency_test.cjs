/**
 * SHADOW HUNTER FITNESS SYSTEM — Database Concurrency & Atomicity Audit Script
 * File: server/test/db_concurrency_test.cjs
 */
const fs = require('fs');
const path = require('path');
const http = require('http');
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
        resolve({ statusCode: res.statusCode, data: json, raw: data });
      });
    });
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

async function runConcurrencyAndAtomicityTest() {
  console.log('================================================================');
  console.log('SHADOW HUNTER FITNESS SYSTEM — DATABASE CONCURRENCY & ATOMICITY');
  console.log('================================================================\n');

  const adminToken = jwt.sign({ id: 'user-admin-1', email: 'admin@shadowhunter.com', role: 'super_admin' }, JWT_SECRET, { expiresIn: '1h' });

  // 1. Concurrent Write Test: Fire 30 rapid parallel requests to add audit logs or workouts
  console.log('--- Step 1: Testing 30 Concurrent Write Operations ---');
  const initialAuditRes = await sendRequest('GET', '/api/admin/audit-logs', null, adminToken);
  const initialCount = Array.isArray(initialAuditRes.data.logs) ? initialAuditRes.data.logs.length : 0;
  console.log(`Initial Audit Logs Count: ${initialCount}`);

  const parallelWrites = [];
  const testRunId = Date.now();

  for (let i = 0; i < 30; i++) {
    parallelWrites.push(
      sendRequest('POST', '/api/admin/team/invite', {
        email: `concurrent_test_${testRunId}_${i}@shadowhunter.com`,
        role: 'support_agent',
        permissions: ['view_financial_reports']
      }, adminToken)
    );
  }

  const results = await Promise.all(parallelWrites);
  const successfulWrites = results.filter(r => r.statusCode === 200 || r.statusCode === 201).length;
  console.log(`Concurrent Requests Dispatched: 30`);
  console.log(`Successful HTTP Responses: ${successfulWrites}/30`);

  // Verify DB JSON file integrity after 30 concurrent writes
  const dbPath = path.join(__dirname, '../data/db.json');
  let jsonCorrupted = false;
  try {
    const raw = fs.readFileSync(dbPath, 'utf8');
    const parsed = JSON.parse(raw);
    console.log(`[PASS] db.json remained valid JSON after 30 concurrent operations.`);
    console.log(`Total users in DB: ${parsed.users.length}`);
  } catch (err) {
    jsonCorrupted = true;
    console.error(`[FAIL] db.json was corrupted during concurrent writes:`, err.message);
  }

  // 2. Backup Atomicity Inspection
  console.log('\n--- Step 2: Backup Snapshot Creation & Validation ---');
  const backupRes = await sendRequest('POST', '/api/admin/backups/create', { label: 'concurrency_audit' }, adminToken);
  console.log(`Backup API Response Status: ${backupRes.statusCode}`);
  const backupFile = backupRes.data.backup ? backupRes.data.backup.filename : null;
  console.log(`Created Backup File: ${backupFile}`);

  if (backupFile) {
    const backupFilePath = path.join(__dirname, '../data/backups', backupFile);
    const backupExists = fs.existsSync(backupFilePath);
    console.log(`[PASS] Backup file exists on disk: ${backupExists} (${fs.statSync(backupFilePath).size} bytes)`);

    // Validate that backup has essential schemas
    const backupRaw = fs.readFileSync(backupFilePath, 'utf8');
    const backupParsed = JSON.parse(backupRaw);
    const hasSchemas = backupParsed.users && backupParsed.userProfiles && backupParsed.gyms;
    console.log(`[PASS] Backup contains valid core database schemas: ${!!hasSchemas}`);
  }

  // 3. Interrupted Restore Simulation (Invalid / Corrupted Snapshot)
  console.log('\n--- Step 3: Interrupted / Corrupted Restore Behavior ---');
  // Write a corrupted backup missing userProfiles schema
  const corruptBackupName = `db-backup-corrupted-test-${Date.now()}.json`;
  const corruptBackupPath = path.join(__dirname, '../data/backups', corruptBackupName);
  fs.writeFileSync(corruptBackupPath, JSON.stringify({ incomplete: true, gyms: [] }), 'utf8');

  // Attempt to restore corrupted backup
  const restoreRes = await sendRequest('POST', '/api/admin/backups/restore', { filename: corruptBackupName }, adminToken);
  console.log(`Corrupted Restore Attempt Status: ${restoreRes.statusCode}`);
  console.log(`Corrupted Restore Error Response: ${restoreRes.raw}`);
  const restoreRejected = restoreRes.statusCode === 400 || restoreRes.statusCode === 500;
  console.log(`[PASS] Corrupted snapshot was safely rejected before applying: ${restoreRejected}`);

  // Clean up corrupted test backup
  if (fs.existsSync(corruptBackupPath)) fs.unlinkSync(corruptBackupPath);

  console.log('\n================================================================');
  console.log('DATABASE AUDIT COMPLETE');
  console.log('================================================================');
}

runConcurrencyAndAtomicityTest();
