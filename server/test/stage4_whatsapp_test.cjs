/**
 * SHADOW HUNTER FITNESS SYSTEM — STAGE 4 TASK 1: WHATSAPP BUSINESS SUITE
 * Automated End-to-End Verification of Production Meta WhatsApp Cloud API Features
 */

const http = require('http');
const crypto = require('crypto');
const path = require('path');
const jwt = require(path.join(__dirname, '../node_modules/jsonwebtoken'));

const JWT_SECRET = process.env.JWT_SECRET || 'shadow_hunter_fitness_super_secure_jwt_secret_2025_prod_key';
const BASE_URL = 'http://localhost:5000';

let ownerToken = jwt.sign({ id: 'user-owner-1', email: 'owner@apexfitness.com', role: 'gym_owner', gymId: 'gym-apex-1' }, JWT_SECRET, { expiresIn: '1h' });
let owner2Token = jwt.sign({ id: 'user-owner-2', email: 'owner@titanfitness.com', role: 'gym_owner', gymId: 'gym-titan-2' }, JWT_SECRET, { expiresIn: '1h' });
let memberToken = jwt.sign({ id: 'user-member-1', email: 'member@apexfitness.com', role: 'gym_member', gymId: 'gym-apex-1' }, JWT_SECRET, { expiresIn: '1h' });
let memberId = '';
let memberPhone = '+919876500123';
let testClassId = '';

let passed = 0;
let failed = 0;

function assert(condition, testName, details = '') {
  if (condition) {
    passed++;
    console.log(`  ✅ PASS: ${testName} ${details ? '(' + details + ')' : ''}`);
  } else {
    failed++;
    console.error(`  ❌ FAIL: ${testName} ${details ? '(' + details + ')' : ''}`);
  }
}

function request(path, options = {}) {
  return new Promise((resolve, reject) => {
    const url = new URL(path, BASE_URL);
    const reqOptions = {
      method: options.method || 'GET',
      headers: options.headers || {},
      path: url.pathname + url.search
    };

    const req = http.request(url, reqOptions, (res) => {
      let body = '';
      res.on('data', chunk => body += chunk);
      res.on('end', () => {
        let parsed = null;
        try {
          parsed = JSON.parse(body);
        } catch {
          parsed = body;
        }
        resolve({ status: res.statusCode, headers: res.headers, body: parsed, rawBody: body });
      });
    });

    req.on('error', reject);

    if (options.body) {
      const data = typeof options.body === 'string' ? options.body : JSON.stringify(options.body);
      req.write(data);
    }
    req.end();
  });
}

function createSignedWebhookPayload(payloadObj, secret) {
  const rawBody = JSON.stringify(payloadObj);
  const signatureHex = crypto.createHmac('sha256', secret).update(rawBody).digest('hex');
  return {
    rawBody,
    headers: {
      'Content-Type': 'application/json',
      'x-hub-signature-256': `sha256=${signatureHex}`
    }
  };
}

async function runSuite() {
  console.log('\n╔══════════════════════════════════════════════════════════════╗');
  console.log('║   SHADOW HUNTER FITNESS — STAGE 4 TASK 1: WHATSAPP SUITE     ║');
  console.log('╚══════════════════════════════════════════════════════════════╝\n');

  try {
    // -------------------------------------------------------------
    // Setup: Logins
    // -------------------------------------------------------------
    console.log('── Setup: Initializing Test Personas & Security Credentials ──');
    assert(!!ownerToken, 'Gym Owner 1 (Apex) security token provisioned');
    assert(!!owner2Token, 'Gym Owner 2 (Titan) security token provisioned');
    assert(!!memberToken, 'Apex Member security token provisioned');

    // Get member profile to locate memberId in gymMembers
    const membersRes = await request('/api/gyms/gym-apex-1/members', {
      headers: { 'Authorization': `Bearer ${ownerToken}` }
    });
    const apexMembers = membersRes.body?.members || [];
    const testMember = apexMembers.find(m => m.userId === 'user-member-1' || m.email === 'member@apexfitness.com') || apexMembers[0];
    memberId = testMember?.id;
    assert(!!memberId, 'Apex gym member record located', `ID: ${memberId}`);

    // -------------------------------------------------------------
    // Check 1: WhatsApp Status & Token Exposure Prevention
    // -------------------------------------------------------------
    console.log('\n── Check 1: WhatsApp Status & Token Exposure Prevention ──');
    const statusRes = await request('/api/gyms/whatsapp/gym-apex-1/status', {
      headers: { 'Authorization': `Bearer ${ownerToken}` }
    });
    assert(statusRes.status === 200, 'GET /whatsapp/status returns 200 OK');
    const integ = statusRes.body?.integration;
    assert(integ && integ.gymId === 'gym-apex-1', 'Integration object returned for facility');
    assert(!integ?.accessToken, 'Plaintext accessToken is never exposed in status response');

    // -------------------------------------------------------------
    // Check 2: Connect Meta WhatsApp Cloud API Account
    // -------------------------------------------------------------
    console.log('\n── Check 2: Meta Cloud API Connection & Credential Encryption ──');
    const connectRes = await request('/api/gyms/whatsapp/gym-apex-1/connect', {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${ownerToken}`,
        'Content-Type': 'application/json'
      },
      body: {
        phoneNumberId: '109876543210123',
        wabaId: '209876543210456',
        accessToken: 'EAAG_META_TEST_TOKEN_XYZ_SECRET',
        displayPhoneNumber: '+91 98765 00001',
        verifiedName: 'Apex Performance Center'
      }
    });
    assert(connectRes.status === 200, 'POST /whatsapp/connect succeeds with 200 OK');
    assert(connectRes.body?.integration?.status === 'connected', 'Integration status updated to connected');
    assert(connectRes.body?.integration?.accessTokenEncrypted !== undefined, 'Access token stored in encrypted form');

    // -------------------------------------------------------------
    // Check 3: Member Consent Setup & Self-Service Preferences
    // -------------------------------------------------------------
    console.log('\n── Check 3: Member Consent & Self-Service Preference Management ──');
    // Ensure member has consent initially
    const consentSetup = await request('/api/gyms/whatsapp/gym-apex-1/consent', {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${ownerToken}`,
        'Content-Type': 'application/json'
      },
      body: {
        memberId,
        whatsappNumber: memberPhone,
        hasConsent: true,
        optedOut: false,
        consentSource: 'digital_form'
      }
    });
    assert(consentSetup.status === 200, 'Admin sets member initial consent to true');

    // Test member self-service update
    const prefUpdate = await request('/api/gyms/whatsapp/gym-apex-1/my-preferences', {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${memberToken}`,
        'Content-Type': 'application/json'
      },
      body: {
        whatsappConsent: true,
        whatsappOptOut: false,
        whatsappNumber: memberPhone,
        preferences: { promotional: true, serviceUpdates: true, workoutReminders: true }
      }
    });
    assert(prefUpdate.status === 200, 'POST /my-preferences allows member self-service management');
    assert(prefUpdate.body?.member?.whatsappConsent === true, 'Member self-service consent confirmed');

    // -------------------------------------------------------------
    // Check 4: Campaign Preview & Variable Interpolation
    // -------------------------------------------------------------
    console.log('\n── Check 4: Campaign Preview & Variable Interpolation ──');
    const previewRes = await request('/api/gyms/whatsapp/gym-apex-1/campaigns/preview', {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${ownerToken}`,
        'Content-Type': 'application/json'
      },
      body: {
        messageBody: 'Hello {{member_name}}! Welcome to {{gym_name}}. Outstanding: {{pending_amount}}.',
        targetAudience: 'all_consented'
      }
    });
    assert(previewRes.status === 200, 'POST /campaigns/preview returns 200 OK');
    assert(previewRes.body?.samplePreview && previewRes.body.samplePreview.includes('Apex'), 'Preview contains interpolated gym name');
    assert(previewRes.body?.eligibleConsentedCount > 0, 'Consented audience count > 0');

    // -------------------------------------------------------------
    // Check 5: Campaign Dispatch with Consent & Simulation Tracking
    // -------------------------------------------------------------
    console.log('\n── Check 5: Campaign Dispatch with Delivery & Simulation Tracking ──');
    const dispatchRes = await request('/api/gyms/whatsapp/gym-apex-1/campaigns/dispatch', {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${ownerToken}`,
        'Content-Type': 'application/json'
      },
      body: {
        name: 'Stage 4 Production Test Campaign',
        type: 'general',
        messageBody: 'Hi {{member_name}}, this is an official facility update from {{gym_name}}.',
        targetAudience: 'all_consented'
      }
    });
    assert(dispatchRes.status === 201, 'POST /campaigns/dispatch succeeds with 201 Created');
    assert(dispatchRes.body?.campaign?.stats?.submitted > 0, 'Campaign recorded submitted messages');
    assert(dispatchRes.body?.campaign?.stats?.delivered > 0, 'Campaign recorded delivered messages');

    // Check message log
    const histRes = await request('/api/gyms/whatsapp/gym-apex-1/history', {
      headers: { 'Authorization': `Bearer ${ownerToken}` }
    });
    const logs = histRes.body?.logs || [];
    const recentLog = logs.find(l => l.campaignName === 'Stage 4 Production Test Campaign');
    assert(!!recentLog, 'Message log created in history');
    assert(recentLog?.status === 'delivered' || recentLog?.status === 'submitted', 'Log status is delivered/submitted');
    assert(recentLog?.isSimulation === true || recentLog?.providerMessageId !== undefined, 'Simulation or live provider ID recorded');

    // -------------------------------------------------------------
    // Check 6: Webhook Inbound Message Opt-Out Processing
    // -------------------------------------------------------------
    console.log('\n── Check 6: Webhook Inbound Opt-Out Handling ("STOP") ──');
    const secret = process.env.META_WA_APP_SECRET || 'shadow_hunter_meta_wa_secret_2026_test';

    const optOutPayload = {
      object: 'whatsapp_business_account',
      entry: [{
        id: '209876543210456',
        changes: [{
          value: {
            messaging_product: 'whatsapp',
            metadata: { display_phone_number: '+919876500001', phone_number_id: '109876543210123' },
            messages: [{
              from: memberPhone.replace(/[^0-9]/g, ''),
              id: `wamid.USER_MSG_${Date.now()}`,
              timestamp: String(Math.floor(Date.now() / 1000)),
              text: { body: 'STOP' },
              type: 'text'
            }]
          },
          field: 'messages'
        }]
      }]
    };

    const signedOptOut = createSignedWebhookPayload(optOutPayload, secret);
    const webhookOptOutRes = await request('/api/whatsapp/webhook', {
      method: 'POST',
      headers: signedOptOut.headers,
      body: signedOptOut.rawBody
    });
    assert(webhookOptOutRes.status === 200, 'Webhook accepted inbound STOP message with 200 OK');

    // Verify member is now marked as opted out
    const memberCheckAfterStop = await request(`/api/gyms/whatsapp/gym-apex-1/consent/${memberId}`, {
      headers: { 'Authorization': `Bearer ${ownerToken}` }
    });
    assert(memberCheckAfterStop.body?.consent?.optedOut === true, 'Member opt-out status updated to true via webhook');

    // -------------------------------------------------------------
    // Check 7: Webhook Inbound Message Opt-In Handling ("START")
    // -------------------------------------------------------------
    console.log('\n── Check 7: Webhook Inbound Opt-In Handling ("START") ──');
    const optInPayload = {
      object: 'whatsapp_business_account',
      entry: [{
        id: '209876543210456',
        changes: [{
          value: {
            messaging_product: 'whatsapp',
            metadata: { display_phone_number: '+919876500001', phone_number_id: '109876543210123' },
            messages: [{
              from: memberPhone.replace(/[^0-9]/g, ''),
              id: `wamid.USER_MSG_${Date.now()}`,
              timestamp: String(Math.floor(Date.now() / 1000)),
              text: { body: 'START' },
              type: 'text'
            }]
          },
          field: 'messages'
        }]
      }]
    };

    const signedOptIn = createSignedWebhookPayload(optInPayload, secret);
    const webhookOptInRes = await request('/api/whatsapp/webhook', {
      method: 'POST',
      headers: signedOptIn.headers,
      body: signedOptIn.rawBody
    });
    assert(webhookOptInRes.status === 200, 'Webhook accepted inbound START message with 200 OK');

    const memberCheckAfterStart = await request(`/api/gyms/whatsapp/gym-apex-1/consent/${memberId}`, {
      headers: { 'Authorization': `Bearer ${ownerToken}` }
    });
    assert(memberCheckAfterStart.body?.consent?.optedOut === false, 'Member opt-out status cleared to false');
    assert(memberCheckAfterStart.body?.consent?.hasConsent === true, 'Member consent re-established');

    // -------------------------------------------------------------
    // Check 8: Automated Attendance Check-in WhatsApp Notification
    // -------------------------------------------------------------
    console.log('\n── Check 8: Automated Attendance Check-in Notification ──');
    const checkInRes = await request('/api/gyms/gym-apex-1/attendance/check-in', {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${ownerToken}`,
        'Content-Type': 'application/json'
      },
      body: { memberId }
    });
    assert(checkInRes.status === 201, 'Member check-in successful (201 Created)');

    // Verify WhatsApp log created for attendance
    const attendanceLogsRes = await request('/api/gyms/whatsapp/gym-apex-1/history?category=UTILITY', {
      headers: { 'Authorization': `Bearer ${ownerToken}` }
    });
    const attLog = (attendanceLogsRes.body?.logs || []).find(l => 
      l.campaignName === 'Automated Attendance Check-in Notification' && l.memberId === memberId
    );
    assert(!!attLog, 'Automated attendance WhatsApp notification log created');
    assert(attLog?.category === 'UTILITY', 'Attendance notification logged as UTILITY category');

    // -------------------------------------------------------------
    // Check 9: Attendance Notification Opt-Out Suppression Guard
    // -------------------------------------------------------------
    console.log('\n── Check 9: Attendance Notification Opt-Out Suppression Guard ──');
    // Set member to opted out
    await request('/api/gyms/whatsapp/gym-apex-1/consent', {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${ownerToken}`,
        'Content-Type': 'application/json'
      },
      body: {
        memberId,
        whatsappNumber: memberPhone,
        hasConsent: true,
        optedOut: true
      }
    });

    const logsBefore = (await request('/api/gyms/whatsapp/gym-apex-1/history', {
      headers: { 'Authorization': `Bearer ${ownerToken}` }
    })).body?.logs?.length || 0;

    // Check in again
    await request('/api/gyms/gym-apex-1/attendance/check-in', {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${ownerToken}`,
        'Content-Type': 'application/json'
      },
      body: { memberId }
    });

    const logsAfter = (await request('/api/gyms/whatsapp/gym-apex-1/history', {
      headers: { 'Authorization': `Bearer ${ownerToken}` }
    })).body?.logs?.length || 0;

    assert(logsBefore === logsAfter, 'Attendance check-in WhatsApp notification strictly suppressed when member opted out');

    // Restore consent
    await request('/api/gyms/whatsapp/gym-apex-1/consent', {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${ownerToken}`,
        'Content-Type': 'application/json'
      },
      body: {
        memberId,
        whatsappNumber: memberPhone,
        hasConsent: true,
        optedOut: false
      }
    });

    // -------------------------------------------------------------
    // Check 10: Automated Class Booking Confirmation Notification
    // -------------------------------------------------------------
    console.log('\n── Check 10: Automated Class Booking Confirmation Notification ──');
    // Create a temporary group class
    const createClassRes = await request('/api/gyms/gym-apex-1/classes', {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${ownerToken}`,
        'Content-Type': 'application/json'
      },
      body: {
        name: 'Stage 4 HIIT Power Hour',
        description: 'High intensity interval training',
        dayOfWeek: 'Saturday',
        startTime: '08:00',
        endTime: '09:00',
        capacity: 10,
        instructorId: 'trainer-apex-1',
        instructorName: 'David Miller'
      }
    });
    testClassId = createClassRes.body?.class?.id;
    assert(createClassRes.status === 201 && !!testClassId, 'Test group class created');

    // Enroll member
    const enrollRes = await request(`/api/gyms/gym-apex-1/classes/${testClassId}/enroll`, {
      method: 'POST',
      headers: { 'Authorization': `Bearer ${memberToken}` }
    });
    assert(enrollRes.status === 200, 'Member enrolled in class');

    // Verify WhatsApp log created for booking
    const bookingLogsRes = await request('/api/gyms/whatsapp/gym-apex-1/history?category=UTILITY', {
      headers: { 'Authorization': `Bearer ${ownerToken}` }
    });
    const bookLog = (bookingLogsRes.body?.logs || []).find(l => 
      l.campaignName === 'Class Reservation Confirmation' && l.memberId === memberId
    );
    assert(!!bookLog, 'Automated class booking WhatsApp notification log created');

    // Cleanup class
    await request(`/api/gyms/gym-apex-1/classes/${testClassId}`, {
      method: 'DELETE',
      headers: { 'Authorization': `Bearer ${ownerToken}` }
    });

    // -------------------------------------------------------------
    // Check 11: Failed Message Retry Functionality
    // -------------------------------------------------------------
    console.log('\n── Check 11: Message Retry Capability ──');
    if (recentLog) {
      const retryRes = await request(`/api/gyms/whatsapp/gym-apex-1/history/${recentLog.id}/retry`, {
        method: 'POST',
        headers: { 'Authorization': `Bearer ${ownerToken}` }
      });
      assert(retryRes.status === 200, 'POST /history/:id/retry succeeds with 200 OK');
      assert(retryRes.body?.log?.retryCount >= 1, 'Message retryCount incremented');
      assert(!!retryRes.body?.log?.lastRetryAt, 'lastRetryAt timestamp updated');
    } else {
      assert(false, 'Recent log available for retry testing');
    }

    // -------------------------------------------------------------
    // Check 12: Cross-Gym WhatsApp Authorization Boundary
    // -------------------------------------------------------------
    console.log('\n── Check 12: Cross-Gym WhatsApp Isolation ──');
    const crossAccess = await request('/api/gyms/whatsapp/gym-apex-1/campaigns', {
      headers: { 'Authorization': `Bearer ${owner2Token}` }
    });
    assert(crossAccess.status === 403, 'Owner 2 accessing Gym 1 WhatsApp campaigns rejected with 403 Forbidden');

    const crossDispatch = await request('/api/gyms/whatsapp/gym-apex-1/campaigns/dispatch', {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${owner2Token}`,
        'Content-Type': 'application/json'
      },
      body: {
        name: 'Malicious Cross Gym Campaign',
        type: 'general',
        messageBody: 'Spam from other gym',
        targetAudience: 'all_consented'
      }
    });
    assert(crossDispatch.status === 403, 'Owner 2 dispatching campaigns in Gym 1 rejected with 403 Forbidden');

    // -------------------------------------------------------------
    // SUMMARY
    // -------------------------------------------------------------
    console.log('\n══════════════════════════════════════════════════════════════');
    console.log(`STAGE 4 TASK 1 WHATSAPP RESULTS: ${passed} PASSED / ${failed} FAILED (TOTAL: ${passed + failed})`);
    console.log('══════════════════════════════════════════════════════════════\n');

    if (failed > 0) process.exit(1);
  } catch (err) {
    console.error('Test Suite Unhandled Exception:', err);
    process.exit(1);
  }
}

runSuite();
