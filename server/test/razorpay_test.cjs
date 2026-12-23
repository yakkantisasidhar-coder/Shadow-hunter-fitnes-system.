/**
 * SHADOW HUNTER FITNESS SYSTEM
 * Razorpay Test Mode Security & Verification Suite
 *
 * File: server/test/razorpay_test.cjs
 */

const http = require('http');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const BASE_URL = 'http://localhost:5000';

// --------------------------------------------------
// Environment loading
// --------------------------------------------------

const envPath = fs.existsSync(path.join(__dirname, '../.env'))
  ? path.join(__dirname, '../.env')
  : path.join(__dirname, '../../.env');

const env = {};

if (fs.existsSync(envPath)) {
  const content = fs.readFileSync(envPath, 'utf8');

  content.split(/\r?\n/).forEach(line => {
    const trimmed = line.trim();

    if (!trimmed || trimmed.startsWith('#')) return;

    const index = trimmed.indexOf('=');
    if (index === -1) return;

    const key = trimmed.slice(0, index).trim();

    let value = trimmed.slice(index + 1).trim();

    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }

    env[key] = value;
  });
}

// --------------------------------------------------
// HTTP helper
// --------------------------------------------------

function makeRequest(method, reqPath, body = null, headers = {}) {
  return new Promise((resolve, reject) => {
    const url = new URL(reqPath, BASE_URL);

    const reqHeaders = { ...headers };

    let payload = null;

    if (body !== null) {
      payload = typeof body === 'string'
        ? body
        : JSON.stringify(body);

      reqHeaders['Content-Type'] =
        reqHeaders['Content-Type'] || 'application/json';

      reqHeaders['Content-Length'] =
        Buffer.byteLength(payload);
    }

    const req = http.request({
      hostname: url.hostname,
      port: url.port,
      path: url.pathname + url.search,
      method,
      headers: reqHeaders
    }, res => {
      let data = '';

      res.on('data', chunk => {
        data += chunk;
      });

      res.on('end', () => {
        let json;

        try {
          json = JSON.parse(data);
        } catch {
          json = { raw: data };
        }

        resolve({
          statusCode: res.statusCode,
          headers: res.headers,
          data: json,
          raw: data
        });
      });
    });

    req.on('error', reject);

    if (payload !== null) {
      req.write(payload);
    }

    req.end();
  });
}

// --------------------------------------------------
// Test runner
// --------------------------------------------------

async function runTests() {
  console.log('\n================================================');
  console.log('SHADOW HUNTER — RAZORPAY TEST MODE TESTS');
  console.log('================================================\n');

  let passed = 0;
  let failed = 0;

  function assert(name, condition, details = '') {
    if (condition) {
      console.log(`[PASS] ${name}`);
      passed++;
    } else {
      console.error(`[FAIL] ${name}${details ? ' - ' + details : ''}`);
      failed++;
    }
  }

  function getError(response) {
    return response?.data?.error ||
      response?.data?.message ||
      response?.raw ||
      'No error details returned';
  }

  try {

    // --------------------------------------------------
    // STEP 0 — REGISTER REAL TEST USER
    // --------------------------------------------------

    console.log('--- Step 0: Athlete Registration & Authentication ---');

    const athleteEmail =
      `razorpay_athlete_${Date.now()}@shadowhunter.com`;

    const registerRes = await makeRequest(
      'POST',
      '/api/auth/register',
      {
        email: athleteEmail,
        password: 'SecurePass123!',
        fullName: 'Razorpay Test Athlete'
      }
    );

    assert(
      'Athlete registration returns HTTP 201',
      registerRes.statusCode === 201,
      getError(registerRes)
    );

    const token = registerRes.data?.token;

    assert(
      'Registration returns authentication token',
      typeof token === 'string' && token.length > 0
    );

    if (!token) {
      throw new Error(
        'Registration did not return a token. Cannot continue authenticated tests.'
      );
    }

    const authHeaders = {
      Authorization: `Bearer ${token}`
    };

    const profileRes = await makeRequest(
      'GET',
      '/api/auth/me',
      null,
      authHeaders
    );

    assert(
      'Registered athlete profile loads',
      profileRes.statusCode === 200 &&
      !!profileRes.data?.user,
      getError(profileRes)
    );

    if (!profileRes.data?.user) {
      throw new Error(
        'Registered athlete profile is unavailable.'
      );
    }

    const initialTier =
      profileRes.data.user.subscriptionTier || 'free';

    console.log(`Initial subscription tier: ${initialTier}`);

    // --------------------------------------------------
    // STEP 1 — PLANS
    // --------------------------------------------------

    console.log('\n--- Step 1: Subscription Plans ---');

    const plansRes = await makeRequest(
      'GET',
      '/api/subscriptions/plans'
    );

    assert(
      'Plans endpoint returns HTTP 200',
      plansRes.statusCode === 200,
      getError(plansRes)
    );

    const plans = plansRes.data?.plans || [];

    const monthlyPlan = plans.find(
      p => p.id === 'plan-monthly'
    );

    const annualPlan = plans.find(
      p => p.id === 'plan-annual'
    );

    assert(
      'Monthly plan exists',
      !!monthlyPlan
    );

    assert(
      'Annual plan exists',
      !!annualPlan
    );

    if (!monthlyPlan || !annualPlan) {
      throw new Error('Required subscription plans are missing.');
    }

    // --------------------------------------------------
    // STEP 2 — TEST MODE ORDER CREATION
    // --------------------------------------------------

    console.log('\n--- Step 2: Secure Order Creation ---');

    const orderRes = await makeRequest(
      'POST',
      '/api/subscriptions/create-order',
      {
        planId: 'plan-monthly'
      },
      authHeaders
    );

    assert(
      'Order creation succeeds',
      orderRes.statusCode === 200,
      getError(orderRes)
    );

    const testOrderId = orderRes.data?.orderId;

    assert(
      'Order ID returned',
      !!testOrderId
    );

    assert(
      'Order amount matches monthly plan',
      orderRes.data?.amountInr === monthlyPlan.priceInr,
      `Expected ${monthlyPlan.priceInr}, received ${orderRes.data?.amountInr}`
    );

    assert(
      'Order explicitly identifies test mode',
      orderRes.data?.mode === 'test'
    );

    assert(
      'Secret key is never exposed',
      !orderRes.data?.keySecret &&
      !orderRes.data?.RAZORPAY_KEY_SECRET &&
      !orderRes.raw.includes('rzp_test_secret_demo_token')
    );

    assert(
      'Live Razorpay key is not returned by test endpoint',
      !String(orderRes.data?.keyId || '').startsWith('rzp_live_')
    );

    if (!testOrderId) {
      throw new Error(
        `Test order creation failed: ${JSON.stringify(orderRes.data)}`
      );
    }

    const testSecret =
      env.RAZORPAY_KEY_SECRET ||
      'rzp_test_secret_demo_token';

    // --------------------------------------------------
    // STEP 3 — DISCOUNT VERIFICATION
    // --------------------------------------------------

    console.log('\n--- Step 3: Gym Discount Verification ---');

    const discountRes = await makeRequest(
      'POST',
      '/api/subscriptions/verify-discount-code',
      {
        code: 'APEX50',
        planId: 'plan-monthly'
      },
      authHeaders
    );

    assert(
      'Discount endpoint responds successfully',
      discountRes.statusCode === 200,
      getError(discountRes)
    );

    if (discountRes.statusCode === 200) {
      assert(
        'Discount percentage is 50%',
        discountRes.data?.discountPercentage === 50
      );
    }

    const discountedOrderRes = await makeRequest(
      'POST',
      '/api/subscriptions/create-order',
      {
        planId: 'plan-monthly',
        gymDiscountCode: 'APEX50'
      },
      authHeaders
    );

    assert(
      'Discounted order creation succeeds',
      discountedOrderRes.statusCode === 200,
      getError(discountedOrderRes)
    );

    if (discountedOrderRes.statusCode === 200) {
      const expectedDiscountPrice = Math.round(
        monthlyPlan.priceInr * 0.5
      );

      assert(
        'Discounted amount is correct',
        discountedOrderRes.data?.amountInr === expectedDiscountPrice
      );

      assert(
        'Discount is recorded on order',
        discountedOrderRes.data?.discountApplied === true
      );
    }

    // --------------------------------------------------
    // STEP 4 — INVALID SIGNATURE
    // --------------------------------------------------

    console.log('\n--- Step 4: Invalid Signature Rejection ---');

    const badSigRes = await makeRequest(
      'POST',
      '/api/subscriptions/verify-payment',
      {
        razorpay_order_id: testOrderId,
        razorpay_payment_id: 'pay_tampered_' + Date.now(),
        razorpay_signature:
          'invalid_forged_signature_abcdef1234567890',
        planId: 'plan-monthly'
      },
      authHeaders
    );

    assert(
      'Invalid signature is rejected',
      badSigRes.statusCode === 400,
      getError(badSigRes)
    );

    const profileCheck1 = await makeRequest(
      'GET',
      '/api/auth/me',
      null,
      authHeaders
    );

    assert(
      'Invalid signature does not change subscription tier',
      profileCheck1.data?.user?.subscriptionTier === initialTier
    );

    // --------------------------------------------------
    // STEP 5 — MISSING PARAMETERS
    // --------------------------------------------------

    console.log('\n--- Step 5: Missing Payment Parameters ---');

    const missingRes = await makeRequest(
      'POST',
      '/api/subscriptions/verify-payment',
      {
        razorpay_order_id: testOrderId,
        planId: 'plan-monthly'
      },
      authHeaders
    );

    assert(
      'Missing payment parameters are rejected',
      missingRes.statusCode === 400,
      getError(missingRes)
    );

    // --------------------------------------------------
    // STEP 6 — VALID TEST PAYMENT
    // --------------------------------------------------

    console.log('\n--- Step 6: Valid Test Payment ---');

    const validPaymentId =
      'pay_test_' + Date.now();

    const signaturePayload =
      `${testOrderId}|${validPaymentId}`;

    const validSignature = crypto
      .createHmac('sha256', testSecret)
      .update(signaturePayload)
      .digest('hex');

    const verifyRes = await makeRequest(
      'POST',
      '/api/subscriptions/verify-payment',
      {
        razorpay_order_id: testOrderId,
        razorpay_payment_id: validPaymentId,
        razorpay_signature: validSignature,
        planId: 'plan-annual',
        amountInr: annualPlan.priceInr
      },
      authHeaders
    );

    assert(
      'Valid payment verification succeeds',
      verifyRes.statusCode === 200,
      getError(verifyRes)
    );

    if (verifyRes.statusCode === 200) {
      assert(
        'Payment response confirms success',
        verifyRes.data?.success === true
      );

      assert(
        'Subscription tier is annual',
        verifyRes.data?.updatedTier === 'annual'
      );
    }

    const profileCheck2 = await makeRequest(
      'GET',
      '/api/auth/me',
      null,
      authHeaders
    );

    assert(
      'Annual subscription is saved to profile',
      profileCheck2.data?.user?.subscriptionTier === 'annual'
    );

    // --------------------------------------------------
    // STEP 7 — DUPLICATE PAYMENT
    // --------------------------------------------------

    console.log('\n--- Step 7: Duplicate Payment Protection ---');

    const duplicateRes = await makeRequest(
      'POST',
      '/api/subscriptions/verify-payment',
      {
        razorpay_order_id: testOrderId,
        razorpay_payment_id: validPaymentId,
        razorpay_signature: validSignature,
        planId: 'plan-annual'
      },
      authHeaders
    );

    assert(
      'Duplicate payment is rejected',
      duplicateRes.statusCode === 409,
      getError(duplicateRes)
    );

    // --------------------------------------------------
    // STEP 8 — PAYMENT CANCELLATION
    // --------------------------------------------------

    console.log('\n--- Step 8: Payment Cancellation ---');

    const cancelRes = await makeRequest(
      'POST',
      '/api/subscriptions/payment-cancelled',
      {
        orderId: 'order_cancelled_' + Date.now(),
        planId: 'plan-monthly',
        reason: 'Test cancellation'
      },
      authHeaders
    );

    assert(
      'Cancellation endpoint responds successfully',
      cancelRes.statusCode === 200,
      getError(cancelRes)
    );

    if (cancelRes.statusCode === 200) {
      assert(
        'Cancellation status is recorded',
        cancelRes.data?.status === 'cancelled'
      );
    }

    // --------------------------------------------------
    // STEP 9 — WEBHOOK SECURITY
    // --------------------------------------------------

    console.log('\n--- Step 9: Webhook Signature Security ---');

    const webhookBody = JSON.stringify({
      event: 'payment.captured',
      payload: {
        payment: {
          entity: {
            id: 'pay_hook_' + Date.now(),
            order_id: 'order_hook_' + Date.now(),
            amount: 99900,
            currency: 'INR',
            status: 'captured',
            notes: {
              userId: profileRes.data.user.id
            }
          }
        }
      }
    });

    const webhookRes = await makeRequest(
      'POST',
      '/api/subscriptions/webhook',
      webhookBody,
      {
        'Content-Type': 'application/json',
        'x-razorpay-signature': 'invalid_test_signature'
      }
    );

    assert(
      'Webhook rejects an invalid signature',
      [400, 401, 500].includes(webhookRes.statusCode),
      getError(webhookRes)
    );

    // --------------------------------------------------
    // STEP 10 — PAYMENT HISTORY
    // --------------------------------------------------

    console.log('\n--- Step 10: Payment History ---');

    const historyRes = await makeRequest(
      'GET',
      '/api/subscriptions/payment-history',
      null,
      authHeaders
    );

    assert(
      'Payment history endpoint responds successfully',
      historyRes.statusCode === 200,
      getError(historyRes)
    );

    const payments = historyRes.data?.payments;

    assert(
      'Payment history contains an array',
      Array.isArray(payments)
    );

    if (Array.isArray(payments)) {
      const recordedPayment = payments.find(
        tx => tx.razorpayPaymentId === validPaymentId
      );

      assert(
        'Successful payment appears in history',
        !!recordedPayment
      );

      if (recordedPayment) {
        assert(
          'Recorded payment has correct order ID',
          recordedPayment.razorpayOrderId === testOrderId
        );

        assert(
          'Recorded payment status is successful',
          recordedPayment.status === 'success'
        );
      }
    }

    // --------------------------------------------------
    // STEP 11 — SUBSCRIPTION STATUS
    // --------------------------------------------------

    console.log('\n--- Step 11: Active Subscription Status ---');

    const subscriptionRes = await makeRequest(
      'GET',
      '/api/subscriptions/my-subscription',
      null,
      authHeaders
    );

    assert(
      'Subscription endpoint responds successfully',
      subscriptionRes.statusCode === 200,
      getError(subscriptionRes)
    );

    if (subscriptionRes.statusCode === 200) {
      assert(
        'Subscription reports active status',
        subscriptionRes.data?.status === 'active'
      );

      assert(
        'Subscription includes a plan name',
        !!subscriptionRes.data?.planName
      );

      assert(
        'Subscription includes expiry information',
        !!subscriptionRes.data?.expiresAt
      );

      assert(
        'Subscription includes features',
        Array.isArray(subscriptionRes.data?.features)
      );
    }

    // --------------------------------------------------
    // STEP 12 — CLIENT PRICE TAMPERING
    // --------------------------------------------------

    console.log('\n--- Step 12: Client Price Tampering ---');

    const tamperOrderId =
      'order_tamper_' + Date.now();

    const tamperPaymentId =
      'pay_tamper_' + Date.now();

    const tamperSignature = crypto
      .createHmac('sha256', testSecret)
      .update(`${tamperOrderId}|${tamperPaymentId}`)
      .digest('hex');

    const tamperRes = await makeRequest(
      'POST',
      '/api/subscriptions/verify-payment',
      {
        razorpay_order_id: tamperOrderId,
        razorpay_payment_id: tamperPaymentId,
        razorpay_signature: tamperSignature,
        planId: 'plan-monthly',
        amountInr: 1
      },
      authHeaders
    );

    // An unknown order must never be accepted, even with a valid HMAC.
    assert(
      'Unknown order cannot be settled',
      tamperRes.statusCode !== 200,
      getError(tamperRes)
    );

    // --------------------------------------------------
    // STEP 13 — CROSS-USER PAYMENT ISOLATION
    // --------------------------------------------------

    console.log('\n--- Step 13: Cross-User Payment Isolation ---');

    const otherEmail =
      `razorpay_other_${Date.now()}@shadowhunter.com`;

    const otherRegisterRes = await makeRequest(
      'POST',
      '/api/auth/register',
      {
        email: otherEmail,
        password: 'SecurePass123!',
        fullName: 'Other Test User'
      }
    );

    const otherToken = otherRegisterRes.data?.token;

    assert(
      'Second user registration succeeds',
      otherRegisterRes.statusCode === 201 && !!otherToken,
      getError(otherRegisterRes)
    );

    if (otherToken) {
      const otherHistoryRes = await makeRequest(
        'GET',
        '/api/subscriptions/payment-history',
        null,
        {
          Authorization: `Bearer ${otherToken}`
        }
      );

      assert(
        'Second user can access their own payment history',
        otherHistoryRes.statusCode === 200,
        getError(otherHistoryRes)
      );

      const otherPayments =
        otherHistoryRes.data?.payments || [];

      const leakedPayment = otherPayments.find(
        p => p.razorpayPaymentId === validPaymentId
      );

      assert(
        'Second user cannot see first user payment',
        !leakedPayment
      );
    }

  } catch (error) {
    console.error('\nUnexpected test error:', error.message);
    failed++;
  }

  // --------------------------------------------------
  // FINAL RESULTS
  // --------------------------------------------------

  console.log('\n================================================');
  console.log(`RAZORPAY TEST RESULTS`);
  console.log(`PASSED: ${passed}`);
  console.log(`FAILED: ${failed}`);
  console.log('================================================\n');

  process.exitCode = failed > 0 ? 1 : 0;
}

runTests();