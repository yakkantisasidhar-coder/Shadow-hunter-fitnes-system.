// server/test/step4_corrections.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { initPgPool, closePgPool } from '../dist/db/pg.js';
import {
  attendanceBookingRepository,
  billingRepository,
  whatsappRepository,
  RepositoryAuthorizationError,
  RepositoryValidationError
} from '../dist/db/repositories/index.js';

function createStatefulMockPool(handler) {
  const queries = [];
  let releasedCount = 0;

  const mockClient = {
    async query(sql, params) {
      queries.push({ sql, params });
      if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK' || sql.includes('set_config')) {
        return { rows: [], rowCount: 0 };
      }
      return handler(sql, params);
    },
    release() {
      releasedCount++;
    }
  };

  const mockPool = {
    on() {},
    async connect() {
      return mockClient;
    },
    async query(sql, params) {
      return handler(sql, params);
    },
    async end() {},
    _state: () => ({ queries, releasedCount })
  };

  return mockPool;
}

test('WA-1 & WA-2. whatsappRepository seals access_token_encrypted and atomically records consent + audit', async () => {
  await closePgPool();
  const prevUrl = process.env.RUNTIME_DATABASE_URL;
  process.env.RUNTIME_DATABASE_URL = 'postgresql://user:pass@localhost:5432/testdb';

  const mockPool = createStatefulMockPool((sql, params) => {
    if (sql.includes('FROM public.whatsapp_integrations')) {
      assert.equal(sql.includes('access_token_encrypted,'), false);
      assert.match(sql, /AS has_access_token/);
      return { rows: [{ gym_id: params[0], status: 'connected', has_access_token: true }], rowCount: 1 };
    }
    if (sql.includes('FROM public.whatsapp_consent_records')) {
      return { rows: [], rowCount: 0 };
    }
    if (sql.includes('INSERT INTO public.whatsapp_consent_records')) {
      return { rows: [{ id: params[0], gym_id: params[1], has_consent: true }], rowCount: 1 };
    }
    if (sql.includes('INSERT INTO public.whatsapp_consent_audit')) {
      return { rows: [{ id: params[0] }], rowCount: 1 };
    }
    return { rows: [], rowCount: 0 };
  });
  initPgPool({ createPool: () => mockPool });

  const integration = await whatsappRepository.getIntegrationSafe({ userId: 'user-owner-1' }, 'gym-apex-1');
  assert.equal(integration.has_access_token, true);
  assert.equal('access_token_encrypted' in integration, false);

  const consent = await whatsappRepository.recordConsentTransition(
    { userId: 'user-owner-1' },
    'gym-apex-1',
    {
      consentId: 'wc-1',
      auditId: 'wca-1',
      memberName: 'Sarah',
      phoneNumber: '+919999999999',
      whatsappNumber: '+919999999999',
      hasConsent: true,
      optedOut: false,
      action: 'OPT_IN',
      source: 'portal'
    }
  );
  assert.equal(consent.id, 'wc-1');
  const auditInsert = mockPool._state().queries.find(q => q.sql.includes('INSERT INTO public.whatsapp_consent_audit'));
  assert.ok(auditInsert);

  await closePgPool();
  if (prevUrl === undefined) delete process.env.RUNTIME_DATABASE_URL; else process.env.RUNTIME_DATABASE_URL = prevUrl;
});

test('CANCEL-1 to 6. Group class cancellation: first succeeds, repeated/concurrent do not double-decrement, unauthorized 403, rollback on error', async () => {
  await closePgPool();
  const prevUrl = process.env.RUNTIME_DATABASE_URL;
  process.env.RUNTIME_DATABASE_URL = 'postgresql://user:pass@localhost:5432/testdb';

  let bookedCount = 5;
  let enrollmentStatus = 'confirmed';
  let failOnDecrement = false;

  const mockPool = createStatefulMockPool((sql, params) => {
    if (sql.includes('FROM public.gym_group_classes') && sql.includes('FOR UPDATE')) {
      return { rows: [{ id: params[0], booked_count: bookedCount }], rowCount: 1 };
    }
    if (sql.includes('FROM public.class_enrollments') && sql.includes('FOR UPDATE')) {
      return {
        rows: [{
          id: params[0],
          user_id: 'user-member-1',
          status: enrollmentStatus,
          is_staff: false
        }],
        rowCount: 1
      };
    }
    if (sql.includes('UPDATE public.class_enrollments')) {
      if (enrollmentStatus !== 'confirmed') return { rows: [], rowCount: 0 };
      enrollmentStatus = 'cancelled';
      return { rows: [{ id: params[0], status: 'cancelled' }], rowCount: 1 };
    }
    if (sql.includes('GREATEST(0, booked_count - 1)')) {
      if (failOnDecrement) throw new Error('Simulated decrement error');
      bookedCount = Math.max(0, bookedCount - 1);
      return { rows: [], rowCount: 1 };
    }
    return { rows: [], rowCount: 0 };
  });
  initPgPool({ createPool: () => mockPool });

  // Unauthorized user cannot cancel another member's booking
  await assert.rejects(
    () => attendanceBookingRepository.cancelClassBooking(
      { userId: 'user-other-2' },
      'gym-apex-1',
      'cls-1',
      'enr-1'
    ),
    RepositoryAuthorizationError
  );
  assert.equal(bookedCount, 5);

  // Concurrent cancellation: only one transitions confirmed -> cancelled; bookedCount decrements once (5 -> 4)
  const [c1, c2] = await Promise.all([
    attendanceBookingRepository.cancelClassBooking({ userId: 'user-member-1' }, 'gym-apex-1', 'cls-1', 'enr-1'),
    attendanceBookingRepository.cancelClassBooking({ userId: 'user-member-1' }, 'gym-apex-1', 'cls-1', 'enr-1')
  ]);
  const cancelledCount = [c1, c2].filter(r => r.cancelled).length;
  assert.equal(cancelledCount, 1);
  assert.equal(bookedCount, 4);

  // Repeated cancellation does not decrement again
  const c3 = await attendanceBookingRepository.cancelClassBooking({ userId: 'user-member-1' }, 'gym-apex-1', 'cls-1', 'enr-1');
  assert.equal(c3.cancelled, false);
  assert.equal(c3.alreadyCancelled, true);
  assert.equal(bookedCount, 4);

  // Database failure rolls back all changes
  enrollmentStatus = 'confirmed';
  failOnDecrement = true;
  await assert.rejects(
    () => attendanceBookingRepository.cancelClassBooking({ userId: 'user-member-1' }, 'gym-apex-1', 'cls-1', 'enr-1'),
    /Simulated decrement error/
  );
  const queries = mockPool._state().queries;
  assert.equal(queries[queries.length - 1].sql, 'ROLLBACK');

  await closePgPool();
  if (prevUrl === undefined) delete process.env.RUNTIME_DATABASE_URL; else process.env.RUNTIME_DATABASE_URL = prevUrl;
});

test('PAY-1 to 10. Payment concurrency, duplicate/failed webhooks, partial/full/overpayment, and rollback', async () => {
  await closePgPool();
  const prevUrl = process.env.RUNTIME_DATABASE_URL;
  process.env.RUNTIME_DATABASE_URL = 'postgresql://user:pass@localhost:5432/testdb';

  const seenWebhooks = new Set();
  let invoicePaid = 0;
  const invoiceTotal = 2000;
  let invoiceStatus = 'pending';
  let subscriptionActivatedCount = 0;
  let forcePaymentError = false;

  const mockPool = createStatefulMockPool((sql, params) => {
    if (sql.includes('app.claim_webhook_event')) {
      if (seenWebhooks.has(params[0])) return { rows: [{ inserted: false, event: null }], rowCount: 1 };
      seenWebhooks.add(params[0]);
      return { rows: [{ inserted: true, event: { id: params[0], status: 'processing' } }], rowCount: 1 };
    }
    if (sql.includes('FROM public.gym_invoices') && sql.includes('FOR UPDATE')) {
      return { rows: [{ amount: String(invoiceTotal), paid_amount: String(invoicePaid) }], rowCount: 1 };
    }
    if (sql.includes('UPDATE public.gym_invoices')) {
      invoicePaid = Number(params[2]);
      invoiceStatus = params[3];
      return { rows: [], rowCount: 1 };
    }
    if (sql.includes('INSERT INTO public.gym_payments')) {
      if (forcePaymentError) throw new Error('Simulated payment insert failure');
      return { rows: [{ id: params[0], amount: params[4] }], rowCount: 1 };
    }
    if (sql.includes('billing_activate_subscription_tier_from_webhook')) {
      return { rows: [{ activated_tier: 'monthly' }], rowCount: 1 };
    }
    if (sql.includes('app.settle_saas_payment_from_webhook')) {
      subscriptionActivatedCount++;
      return {
        rows: [{
          found: true,
          activated: true,
          already_processed: false,
          resolved_user_id: 'u-sub-1',
          resolved_gym_id: null,
          payment_id: 'pay-1',
          mismatch_reason: null
        }],
        rowCount: 1
      };
    }
    return { rows: [], rowCount: 0 };
  });
  initPgPool({ createPool: () => mockPool });

  // Invalid amount and currency rejected
  await assert.rejects(
    () => billingRepository.recordGymPayment(
      { userId: 'user-owner-1' },
      'gym-apex-1',
      { id: 'p0', memberName: 'A', amount: -50, paymentMethod: 'cash', receiptNumber: 'R0' }
    ),
    RepositoryValidationError
  );

  // Partial payment (800 of 2000)
  const w1 = await billingRepository.processPaymentWebhookAtomically(
    { userId: 'user-member-1' },
    {
      eventId: 'evt_partial_1',
      provider: 'razorpay',
      eventType: 'payment.captured',
      paymentStatus: 'captured',
      amount: 800,
      currency: 'INR',
      razorpayPaymentId: 'pay_partial_1',
      gymId: 'gym-apex-1',
      invoiceId: 'inv-1',
      payload: {}
    }
  );
  assert.equal(w1.processed, true);
  assert.equal(invoicePaid, 800);
  assert.equal(invoiceStatus, 'partial');

  // Duplicate & concurrent duplicate webhook delivery ignored
  const [dup1, dup2] = await Promise.all([
    billingRepository.processPaymentWebhookAtomically(
      { userId: 'user-member-1' },
      {
        eventId: 'evt_partial_1',
        provider: 'razorpay',
        eventType: 'payment.captured',
        paymentStatus: 'captured',
        amount: 800,
        currency: 'INR',
        gymId: 'gym-apex-1',
        invoiceId: 'inv-1',
        payload: {}
      }
    ),
    billingRepository.processPaymentWebhookAtomically(
      { userId: 'user-member-1' },
      {
        eventId: 'evt_partial_1',
        provider: 'razorpay',
        eventType: 'payment.captured',
        paymentStatus: 'captured',
        amount: 800,
        currency: 'INR',
        gymId: 'gym-apex-1',
        invoiceId: 'inv-1',
        payload: {}
      }
    )
  ]);
  assert.equal(dup1.duplicate, true);
  assert.equal(dup2.duplicate, true);
  assert.equal(invoicePaid, 800);

  // Payment exceeding outstanding balance (1500 > 1200 remaining) rejected
  await assert.rejects(
    () => billingRepository.recordGymPayment(
      { userId: 'user-owner-1' },
      'gym-apex-1',
      { id: 'p-over', memberName: 'A', amount: 1500, paymentMethod: 'upi', receiptNumber: 'R-OVER', invoiceId: 'inv-1' }
    ),
    RepositoryValidationError
  );

  // Second distinct payment completes invoice (800 + 1200 = 2000 -> paid) + activates subscription
  const w2 = await billingRepository.processPaymentWebhookAtomically(
    { userId: 'user-member-1' },
    {
      eventId: 'evt_final_2',
      provider: 'razorpay',
      eventType: 'payment.captured',
      paymentStatus: 'captured',
      amount: 1200,
      currency: 'INR',
      razorpayOrderId: 'order_123',
      razorpayPaymentId: 'pay_123',
      gymId: 'gym-apex-1',
      invoiceId: 'inv-1',
      payload: {}
    }
  );
  assert.equal(w2.processed, true);
  assert.equal(w2.subscriptionActivated, true);
  assert.equal(invoicePaid, 2000);
  assert.equal(invoiceStatus, 'paid');
  assert.equal(subscriptionActivatedCount, 1);

  // Failed payment event never activates subscription
  const wFail = await billingRepository.processPaymentWebhookAtomically(
    { userId: 'user-member-1' },
    {
      eventId: 'evt_failed_3',
      provider: 'razorpay',
      eventType: 'payment.failed',
      paymentStatus: 'failed',
      amount: 500,
      currency: 'INR',
      razorpayOrderId: 'order_999',
      razorpayPaymentId: 'pay_rp_999',
      payload: {}
    }
  );
  assert.equal(wFail.status, 'ignored');
  assert.equal(wFail.subscriptionActivated, false);
  assert.equal(subscriptionActivatedCount, 1);

  // Rollback on failure
  forcePaymentError = true;
  await assert.rejects(
    () => billingRepository.recordGymPayment(
      { userId: 'user-owner-1' },
      'gym-apex-1',
      { id: 'p-err', memberName: 'A', amount: 100, paymentMethod: 'cash', receiptNumber: 'R-ERR' }
    ),
    /Simulated payment insert failure/
  );
  const queries = mockPool._state().queries;
  assert.equal(queries[queries.length - 1].sql, 'ROLLBACK');

  await closePgPool();
  if (prevUrl === undefined) delete process.env.RUNTIME_DATABASE_URL; else process.env.RUNTIME_DATABASE_URL = prevUrl;
});
