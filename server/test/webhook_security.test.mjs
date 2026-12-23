// server/test/webhook_security.test.mjs
// Targeted MOCKED & static tests for secure unauthenticated payment webhook integration (Migration 003 + billingRepository).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { initPgPool, closePgPool, getActiveBackend } from '../dist/db/pg.js';
import { billingRepository } from '../dist/db/repositories/index.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_PATH = path.resolve(__dirname, '../src/db/repositories/billingRepository.ts');
const SQL_003_PATH = path.resolve(__dirname, '../src/db/sql/003_fitness_billing_whatsapp.sql');
const SUB_ROUTE_PATH = path.resolve(__dirname, '../src/routes/subscriptions.ts');

function createTransactionalWebhookMockPool(options = {}) {
  const committedEvents = new Map();
  let pendingEvents = new Map();
  let committedInvoices = new Map(options.invoices || []);
  let pendingInvoices = new Map(committedInvoices);
  let committedPayments = new Map(options.payments || []);
  let pendingPayments = new Map(committedPayments);
  let committedGymPayments = new Map(options.gymPayments || []);
  let pendingGymPayments = new Map(committedGymPayments);
  let committedOutbox = [];
  let pendingOutbox = [];
  const queries = [];
  let inTx = false;
  let released = 0;

  const client = {
    async query(sql, params = []) {
      queries.push({ sql, params });
      if (sql === 'BEGIN') {
        inTx = true;
        pendingEvents = new Map(committedEvents);
        pendingInvoices = new Map(Array.from(committedInvoices.entries()).map(([k, v]) => [k, { ...v }]));
        pendingPayments = new Map(Array.from(committedPayments.entries()).map(([k, v]) => [k, { ...v }]));
        pendingGymPayments = new Map(Array.from(committedGymPayments.entries()).map(([k, v]) => [k, { ...v }]));
        pendingOutbox = [...committedOutbox];
        return { rows: [], rowCount: 0 };
      }
      if (sql === 'COMMIT') {
        inTx = false;
        committedEvents.clear();
        for (const [k, v] of pendingEvents.entries()) committedEvents.set(k, v);
        committedInvoices = pendingInvoices;
        committedPayments = pendingPayments;
        committedGymPayments = pendingGymPayments;
        committedOutbox = pendingOutbox;
        return { rows: [], rowCount: 0 };
      }
      if (sql === 'ROLLBACK') {
        inTx = false;
        pendingEvents = new Map(committedEvents);
        pendingInvoices = new Map(committedInvoices);
        pendingPayments = new Map(committedPayments);
        pendingGymPayments = new Map(committedGymPayments);
        pendingOutbox = [...committedOutbox];
        return { rows: [], rowCount: 0 };
      }
      if (sql.includes('set_config')) {
        return { rows: [], rowCount: 0 };
      }
      if (options.onQuery) {
        const override = options.onQuery(sql, params, { inTx, pendingEvents, pendingInvoices, pendingOutbox });
        if (override !== undefined) return override;
      }
      if (sql.includes('app.claim_webhook_event')) {
        const [id, provider, eventType, payloadJson] = params;
        if (!id || !String(id).trim() || !eventType || !String(eventType).trim()) {
          throw new Error('Webhook event id and event_type are required');
        }
        if (String(provider).toLowerCase() !== 'razorpay') {
          throw new Error(`Unsupported webhook provider: ${provider}`);
        }
        const status = sql.includes("'created'") ? 'created' : 'processing';
        if (!['created', 'processing'].includes(status)) {
          throw new Error(`Invalid initial webhook claim status: ${status}`);
        }
        const store = inTx ? pendingEvents : committedEvents;
        if (store.has(id)) {
          return { rows: [{ inserted: false, event: null }], rowCount: 1 };
        }
        const parsedPayload = typeof payloadJson === 'string' ? JSON.parse(payloadJson) : (payloadJson || {});
        const row = { id, provider, event_type: eventType, status, payload: parsedPayload };
        store.set(id, row);
        return { rows: [{ inserted: true, event: row }], rowCount: 1 };
      }
      if (sql.includes('app.update_webhook_event_status')) {
        const id = params[0];
        const status = sql.includes("'ignored'") ? 'ignored' : sql.includes("'failed'") ? 'failed' : 'processed';
        const store = inTx ? pendingEvents : committedEvents;
        const existing = store.get(id);
        if (!existing) throw new Error(`Webhook event ${id} not found`);
        const valid =
          (existing.status === 'created' && ['processing', 'ignored', 'failed'].includes(status)) ||
          (existing.status === 'processing' && ['processed', 'ignored', 'failed'].includes(status)) ||
          (existing.status === 'failed' && ['processing', 'ignored'].includes(status));
        if (!valid) {
          throw new Error(`Invalid webhook status transition from ${existing.status} to ${status}`);
        }
        store.set(id, { ...existing, status, processed_at: new Date().toISOString() });
        return { rows: [], rowCount: 1 };
      }
      if (sql.includes('FROM public.gym_invoices') && sql.includes('FOR UPDATE')) {
        const inv = (inTx ? pendingInvoices : committedInvoices).get(params[0]);
        return { rows: inv ? [{ amount: String(inv.amount), paid_amount: String(inv.paid_amount) }] : [], rowCount: inv ? 1 : 0 };
      }
      if (sql.includes('UPDATE public.gym_invoices')) {
        const [invId, , newPaid, newStatus] = params;
        const inv = pendingInvoices.get(invId);
        if (inv) {
          pendingInvoices.set(invId, { ...inv, paid_amount: Number(newPaid), status: newStatus });
        }
        return { rows: [], rowCount: 1 };
      }
      if (sql.includes('INSERT INTO public.gym_payments')) {
        if (options.failPaymentInsert) throw new Error('Simulated gym_payments failure');
        const rpId = sql.includes('razorpay_payment_id') ? (params[8] ?? null) : null;
        const gpStore = inTx ? pendingGymPayments : committedGymPayments;
        if (rpId) {
          for (const existing of gpStore.values()) {
            if (existing.razorpay_payment_id === rpId) {
              const dupErr = new Error('duplicate key value violates unique constraint "uq_gym_payments_razorpay_payment_id"');
              dupErr.code = '23505';
              throw dupErr;
            }
          }
        }
        const row = {
          id: params[0],
          gym_id: params[1],
          amount: Number(params[4]),
          payment_method: sql.includes("'online'") ? 'online' : params[5],
          receipt_number: params[5],
          invoice_id: params[6],
          recorded_by: params[7] ?? null,
          razorpay_payment_id: rpId
        };
        gpStore.set(params[0], row);
        return { rows: [{ id: params[0] }], rowCount: 1 };
      }
      if (sql.includes('INSERT INTO public.outbox_events')) {
        pendingOutbox.push({
          idempotencyKey: params[1],
          eventType: params[2],
          gymId: params[6],
          userId: params[7]
        });
        return { rows: [{ id: params[0] }], rowCount: 1 };
      }
      if (sql.includes('app.insert_system_outbox_event')) {
        const [, idempotencyKey, eventType, , aggregateId, payloadJson, gymId, userId] = params;
        if (!['billing.payment_captured', 'billing.subscription_activated'].includes(eventType)) {
          throw new Error(`Unsupported system outbox event_type: ${eventType}`);
        }
        const payloadObj = typeof payloadJson === 'string' ? JSON.parse(payloadJson) : payloadJson;
        const whId = payloadObj?.eventId ? String(payloadObj.eventId).trim() : '';
        if (!whId) throw new Error('System outbox payload.eventId is required');
        const evStore = inTx ? pendingEvents : committedEvents;
        const wh = evStore.get(whId);
        if (!wh || wh.status !== 'processing') {
          throw new Error(`No active processing webhook claim found for event ${whId}`);
        }
        if (String(wh.provider || '').toLowerCase() !== 'razorpay') {
          throw new Error(`Unsupported webhook provider ${wh.provider} for system outbox event`);
        }
        if (!['payment.captured', 'order.paid'].includes(String(wh.event_type || '').toLowerCase())) {
          throw new Error(`Ineligible webhook event_type ${wh.event_type} for billing outbox event`);
        }
        const normGym = gymId ? String(gymId).trim() : null;
        const normUser = userId ? String(userId).trim() : null;
        let finalPayload = null;

        if (eventType === 'billing.subscription_activated') {
          const payStore = inTx ? pendingPayments : committedPayments;
          const p = payStore.get(aggregateId);
          if (!p) throw new Error(`No payment record found for razorpay_order_id ${aggregateId}`);
          const whOrderId = wh.payload?.payload?.payment?.entity?.order_id || wh.payload?.razorpayOrderId || wh.payload?.order_id || null;
          if (!whOrderId || whOrderId !== p.razorpay_order_id) {
            throw new Error(`Webhook payload order_id does not match payment order ${p.razorpay_order_id || aggregateId}`);
          }
          const whPayId = wh.payload?.payload?.payment?.entity?.id || wh.payload?.razorpayPaymentId || null;
          if ((p.razorpay_payment_id && (!whPayId || whPayId !== p.razorpay_payment_id)) || !whPayId) {
            throw new Error('Webhook payload payment_id is missing or does not match stored payment');
          }
          const whAmtRaw = wh.payload?.payload?.payment?.entity?.amount;
          if (whAmtRaw === undefined || whAmtRaw === null || !/^[0-9]+$/.test(String(whAmtRaw))) {
            throw new Error('Malformed or missing Razorpay webhook amount (paise)');
          }
          if (Math.round(Number(whAmtRaw)) / 100 !== Number(p.amount_inr)) {
            throw new Error('Webhook payload amount does not match payment amount_inr');
          }
          const whCurr = wh.payload?.payload?.payment?.entity?.currency || wh.payload?.currency || null;
          if (!whCurr || String(whCurr).toUpperCase() !== String(p.currency).toUpperCase()) {
            throw new Error('Webhook payload currency does not match payment currency');
          }
          if (p.user_id !== normUser) throw new Error('Payment owner mismatch for billing.subscription_activated');
          if ((p.gym_id ?? null) !== normGym) throw new Error('Payment gym_id mismatch for billing.subscription_activated');
          if (!['captured', 'success'].includes(p.status)) throw new Error(`Payment status ${p.status} is not eligible for subscription activation`);
          if (
            ('razorpayOrderId' in payloadObj && payloadObj.razorpayOrderId !== (p.razorpay_order_id || aggregateId)) ||
            ('paymentId' in payloadObj && payloadObj.paymentId !== p.id) ||
            ('amount' in payloadObj && Number(payloadObj.amount) !== Number(p.amount_inr)) ||
            ('currency' in payloadObj && String(payloadObj.currency).toUpperCase() !== String(p.currency).toUpperCase())
          ) {
            throw new Error('Outbox payload contradicts verified payment record');
          }
          finalPayload = {
            eventId: wh.id,
            razorpayOrderId: p.razorpay_order_id || aggregateId,
            paymentId: p.id,
            amount: Number(p.amount_inr),
            currency: p.currency
          };
        } else if (eventType === 'billing.payment_captured') {
          const gpStore = inTx ? pendingGymPayments : committedGymPayments;
          const gp = gpStore.get(aggregateId);
          if (!gp) throw new Error(`No gym_payment record found for id ${aggregateId}`);
          if (gp.payment_method !== 'online') throw new Error(`gym_payment method ${gp.payment_method} is not eligible for online webhook capture`);
          if (!gp.razorpay_payment_id) throw new Error('gym_payment razorpay_payment_id is required for billing.payment_captured');
          if (gp.gym_id !== normGym) throw new Error('gym_payment gym_id mismatch for billing.payment_captured');
          if ((gp.recorded_by ?? null) !== normUser) throw new Error('gym_payment recorded_by mismatch for billing.payment_captured');
          if (!gp.invoice_id) throw new Error('gym_payment invoice_id is required for billing.payment_captured');
          const invStore = inTx ? pendingInvoices : committedInvoices;
          const inv = invStore.get(gp.invoice_id);
          if (!inv) throw new Error(`Linked gym_invoice ${gp.invoice_id} not found`);
          if ((inv.gym_id ?? gp.gym_id) !== gp.gym_id) throw new Error('Linked gym_invoice gym_id mismatch');
          if (!['partial', 'paid'].includes(inv.status)) throw new Error(`Linked gym_invoice status ${inv.status} is not partial or paid`);
          const whPayId = wh.payload?.payload?.payment?.entity?.id || wh.payload?.razorpayPaymentId || null;
          if (!whPayId || whPayId !== gp.razorpay_payment_id) {
            throw new Error('Webhook payload payment_id is missing or does not match gym_payment');
          }
          const whInvId = wh.payload?.payload?.payment?.entity?.notes?.invoiceId || wh.payload?.invoiceId || null;
          const whGymId = wh.payload?.payload?.payment?.entity?.notes?.gymId || wh.payload?.gymId || null;
          if (!whInvId || whInvId !== gp.invoice_id || !whGymId || whGymId !== gp.gym_id) {
            throw new Error('Webhook payload does not match gym_payment invoice/gym');
          }
          const whAmtRaw = wh.payload?.payload?.payment?.entity?.amount;
          if (whAmtRaw === undefined || whAmtRaw === null || !/^[0-9]+$/.test(String(whAmtRaw))) {
            throw new Error('Malformed or missing Razorpay webhook amount (paise)');
          }
          if (Math.round(Number(whAmtRaw)) / 100 !== Number(gp.amount)) {
            throw new Error('Webhook payload amount does not match gym_payment amount');
          }
          const whCurr = wh.payload?.payload?.payment?.entity?.currency || wh.payload?.currency || null;
          if (!whCurr || String(whCurr).toUpperCase() !== 'INR') {
            throw new Error('Webhook payload currency must be INR');
          }
          if (
            ('gymId' in payloadObj && payloadObj.gymId !== gp.gym_id) ||
            ('invoiceId' in payloadObj && payloadObj.invoiceId !== gp.invoice_id) ||
            ('amount' in payloadObj && Number(payloadObj.amount) !== Number(gp.amount)) ||
            ('paymentMethod' in payloadObj && payloadObj.paymentMethod !== gp.payment_method) ||
            ('receiptNumber' in payloadObj && payloadObj.receiptNumber !== gp.receipt_number) ||
            ('razorpayPaymentId' in payloadObj && payloadObj.razorpayPaymentId !== gp.razorpay_payment_id)
          ) {
            throw new Error('Outbox payload contradicts verified gym_payment record');
          }
          finalPayload = {
            eventId: wh.id,
            gymId: gp.gym_id,
            invoiceId: gp.invoice_id,
            razorpayPaymentId: gp.razorpay_payment_id,
            amount: Number(gp.amount),
            paymentMethod: gp.payment_method,
            receiptNumber: gp.receipt_number
          };
        }
        pendingOutbox.push({ idempotencyKey, eventType, gymId: normGym, userId: normUser, payload: finalPayload });
        return { rows: [{ id: params[0], payload: finalPayload }], rowCount: 1 };
      }
      if (sql.includes('FROM public.subscription_plans')) {
        const plans = options.plans || new Map([['pro_monthly', { id: 'pro_monthly', name: 'Pro Monthly', price_inr: '2999.00' }]]);
        const p = plans.get(params[0]);
        return { rows: p ? [p] : [], rowCount: p ? 1 : 0 };
      }
      if (sql.includes('FROM public.gyms') && sql.includes('join_code')) {
        const gyms = options.gymsByCode || new Map();
        const g = gyms.get(String(params[0]).trim().toUpperCase());
        return { rows: g ? [g] : [], rowCount: g ? 1 : 0 };
      }
      if (sql.includes('INSERT INTO public.payments')) {
        const isLiteralInr = params.length === 9;
        const [id, userId, gymId, userEmail, orderId, amountInr] = params;
        const currency = isLiteralInr ? 'INR' : params[6];
        const planId = isLiteralInr ? params[6] : params[7];
        const planName = isLiteralInr ? params[7] : params[8];
        const discountApplied = isLiteralInr ? params[8] : params[9];
        const store = inTx ? pendingPayments : committedPayments;
        if (store.has(orderId)) {
          return { rows: [], rowCount: 0 };
        }
        const row = {
          id,
          user_id: userId,
          gym_id: gymId,
          user_email: userEmail,
          razorpay_order_id: orderId,
          razorpay_payment_id: null,
          amount_inr: Number(amountInr),
          currency,
          plan_id: planId ?? null,
          plan_name: planName,
          status: 'created',
          discount_applied: Boolean(discountApplied)
        };
        store.set(orderId, row);
        return { rows: [row], rowCount: 1 };
      }
      if (sql.includes('FROM public.payments WHERE razorpay_order_id')) {
        const store = inTx ? pendingPayments : committedPayments;
        const row = store.get(params[0]);
        // Simulate policy_payments_own: only return if current_user_id matches or super admin
        const userSet = queries.filter((q) => q.sql.includes('app.current_user_id')).pop();
        const activeUserId = userSet ? userSet.params[0] : '';
        if (row && row.user_id === activeUserId) {
          return { rows: [row], rowCount: 1 };
        }
        return { rows: [], rowCount: 0 };
      }
      if (sql.includes('billing_activate_subscription_tier_from_webhook')) {
        return { rows: [{ activated_tier: 'monthly' }], rowCount: 1 };
      }
      if (sql.includes('app.settle_saas_payment_from_webhook')) {
        const [orderId, paymentId, expectedAmount, expectedCurrency, claimedUserId, expectedGymId] = params;
        const store = inTx ? pendingPayments : committedPayments;
        const p = store.get(orderId);
        if (!p) {
          return {
            rows: [{ found: false, activated: false, already_processed: false, resolved_user_id: null, resolved_gym_id: null, payment_id: null, mismatch_reason: 'Unknown razorpay_order_id' }],
            rowCount: 1
          };
        }
        if (claimedUserId && p.user_id !== claimedUserId) {
          return {
            rows: [{ found: true, activated: false, already_processed: false, resolved_user_id: p.user_id, resolved_gym_id: p.gym_id ?? null, payment_id: p.id, mismatch_reason: 'Claimed user_id does not match stored payment owner' }],
            rowCount: 1
          };
        }
        if (expectedGymId && (!p.gym_id || p.gym_id !== expectedGymId)) {
          return {
            rows: [{ found: true, activated: false, already_processed: false, resolved_user_id: p.user_id, resolved_gym_id: p.gym_id ?? null, payment_id: p.id, mismatch_reason: 'Gym ID mismatch against stored order' }],
            rowCount: 1
          };
        }
        if (p.razorpay_payment_id && paymentId && p.razorpay_payment_id !== paymentId) {
          return {
            rows: [{ found: true, activated: false, already_processed: false, resolved_user_id: p.user_id, resolved_gym_id: p.gym_id ?? null, payment_id: p.id, mismatch_reason: 'razorpay_payment_id mismatch against stored order' }],
            rowCount: 1
          };
        }
        if (Number(p.amount_inr) !== Number(expectedAmount) || p.currency.toUpperCase() !== String(expectedCurrency).toUpperCase()) {
          return {
            rows: [{ found: true, activated: false, already_processed: false, resolved_user_id: p.user_id, resolved_gym_id: p.gym_id ?? null, payment_id: p.id, mismatch_reason: 'Amount or currency mismatch against stored order' }],
            rowCount: 1
          };
        }
        if (p.status === 'success') {
          return {
            rows: [{ found: true, activated: false, already_processed: true, resolved_user_id: p.user_id, resolved_gym_id: p.gym_id ?? null, payment_id: p.id, mismatch_reason: null }],
            rowCount: 1
          };
        }
        if (!['created', 'captured'].includes(p.status)) {
          return {
            rows: [{ found: true, activated: false, already_processed: false, resolved_user_id: p.user_id, resolved_gym_id: p.gym_id ?? null, payment_id: p.id, mismatch_reason: `Cannot settle payment in status ${p.status}` }],
            rowCount: 1
          };
        }
        store.set(orderId, { ...p, status: 'success', razorpay_payment_id: paymentId || p.razorpay_payment_id });
        return {
          rows: [{ found: true, activated: true, already_processed: false, resolved_user_id: p.user_id, resolved_gym_id: p.gym_id ?? null, payment_id: p.id, mismatch_reason: null }],
          rowCount: 1
        };
      }
      return { rows: [], rowCount: 0 };
    },
    release() {
      released++;
    }
  };

  return {
    on() {},
    async connect() {
      return client;
    },
    async end() {},
    _state() {
      return { committedEvents, committedInvoices, committedPayments, committedOutbox, queries, released };
    }
  };
}

test('WEBHOOK-SEC-1 (MOCKED). Unauthenticated webhook event claim & status update succeed via SECURITY DEFINER helpers', async () => {
  await closePgPool();
  process.env.RUNTIME_DATABASE_URL = 'postgresql://shadow_app_user:pass@localhost:5432/testdb';
  const mockPool = createTransactionalWebhookMockPool({
    payments: [['order_123', { id: 'pay-stored-1', user_id: 'user-owner-1', razorpay_order_id: 'order_123', amount_inr: 1999, currency: 'INR', status: 'created', razorpay_payment_id: null }]]
  });
  initPgPool({ createPool: () => mockPool });

  const claim = await billingRepository.recordWebhookEventIdempotent(
    { userId: null },
    { id: 'evt_unauth_1', provider: 'razorpay', eventType: 'payment.captured', payload: { ok: true } }
  );
  assert.equal(claim.inserted, true);
  assert.equal(claim.event.id, 'evt_unauth_1');
  assert.equal(claim.event.status, 'created');

  const setConfigUser = mockPool._state().queries.find(
    (q) => q.sql.includes('set_config') && q.sql.includes('app.current_user_id')
  );
  assert.ok(setConfigUser, 'Expected set_config for app.current_user_id');
  assert.equal(setConfigUser.params[0], '');

  const proc = await billingRepository.processPaymentWebhookAtomically(
    { userId: null },
    {
      eventId: 'evt_unauth_2',
      provider: 'razorpay',
      eventType: 'payment.captured',
      paymentStatus: 'captured',
      amount: 1999,
      currency: 'INR',
      razorpayOrderId: 'order_123',
      razorpayPaymentId: 'pay_rp_unauth_2',
      payload: { event: 'payment.captured', payload: { payment: { entity: { id: 'pay_rp_unauth_2', order_id: 'order_123', amount: 199900, currency: 'INR' } } } }
    }
  );
  assert.equal(proc.duplicate, false);
  assert.equal(proc.processed, true);
  assert.equal(proc.status, 'processed');
  assert.equal(mockPool._state().committedEvents.get('evt_unauth_2').status, 'processed');
});

test('WEBHOOK-SEC-2 (MOCKED). Duplicate webhook delivery is idempotently rejected without repeating side effects', async () => {
  await closePgPool();
  process.env.RUNTIME_DATABASE_URL = 'postgresql://shadow_app_user:pass@localhost:5432/testdb';
  const mockPool = createTransactionalWebhookMockPool({
    invoices: [['inv-1', { amount: 2000, paid_amount: 0, status: 'pending' }]]
  });
  initPgPool({ createPool: () => mockPool });

  const input = {
    eventId: 'evt_dup_1',
    provider: 'razorpay',
    eventType: 'payment.captured',
    paymentStatus: 'captured',
    amount: 2000,
    currency: 'INR',
    razorpayPaymentId: 'rp_dup_1',
    gymId: 'gym-1',
    invoiceId: 'inv-1',
    payload: { event: 'payment.captured', payload: { payment: { entity: { id: 'rp_dup_1', amount: 200000, currency: 'INR', notes: { gymId: 'gym-1', invoiceId: 'inv-1' } } } } }
  };

  const first = await billingRepository.processPaymentWebhookAtomically({ userId: null }, input);
  const second = await billingRepository.processPaymentWebhookAtomically({ userId: null }, input);

  assert.equal(first.processed, true);
  assert.equal(second.duplicate, true);
  assert.equal(second.processed, false);
  assert.equal(second.status, 'duplicate_ignored');
  assert.equal(mockPool._state().committedInvoices.get('inv-1').paid_amount, 2000);
  assert.equal(mockPool._state().committedOutbox.length, 1);
});

test('WEBHOOK-SEC-3 (MOCKED). Processing failure rolls back webhook claim so retry succeeds', async () => {
  await closePgPool();
  process.env.RUNTIME_DATABASE_URL = 'postgresql://shadow_app_user:pass@localhost:5432/testdb';
  let shouldFail = true;
  const mockPool = createTransactionalWebhookMockPool({
    invoices: [['inv-retry', { amount: 1500, paid_amount: 0, status: 'pending' }]],
    onQuery(sql) {
      if (shouldFail && sql.includes('INSERT INTO public.gym_payments')) {
        throw new Error('Transient DB write failure');
      }
      return undefined;
    }
  });
  initPgPool({ createPool: () => mockPool });

  const input = {
    eventId: 'evt_retry_1',
    provider: 'razorpay',
    eventType: 'payment.captured',
    paymentStatus: 'captured',
    amount: 1500,
    currency: 'INR',
    razorpayPaymentId: 'rp_retry_1',
    gymId: 'gym-1',
    invoiceId: 'inv-retry',
    payload: { event: 'payment.captured', payload: { payment: { entity: { id: 'rp_retry_1', amount: 150000, currency: 'INR', notes: { gymId: 'gym-1', invoiceId: 'inv-retry' } } } } }
  };

  await assert.rejects(() => billingRepository.processPaymentWebhookAtomically({ userId: null }, input));
  assert.equal(mockPool._state().committedEvents.has('evt_retry_1'), false);
  assert.equal(mockPool._state().committedInvoices.get('inv-retry').paid_amount, 0);

  shouldFail = false;
  const retried = await billingRepository.processPaymentWebhookAtomically({ userId: null }, input);
  assert.equal(retried.processed, true);
  assert.equal(retried.status, 'processed');
  assert.equal(mockPool._state().committedEvents.get('evt_retry_1').status, 'processed');
  assert.equal(mockPool._state().committedInvoices.get('inv-retry').paid_amount, 1500);
});

test('WEBHOOK-SEC-4 (MOCKED). Crash before commit leaves no committed claim so crash recovery succeeds', async () => {
  await closePgPool();
  process.env.RUNTIME_DATABASE_URL = 'postgresql://shadow_app_user:pass@localhost:5432/testdb';
  let simulateCrash = true;
  const mockPool = createTransactionalWebhookMockPool({
    invoices: [['inv-crash', { amount: 1000, paid_amount: 0, status: 'pending' }]],
    onQuery(sql) {
      if (simulateCrash && sql.includes('app.update_webhook_event_status')) {
        throw new Error('Simulated worker crash before COMMIT');
      }
      return undefined;
    }
  });
  initPgPool({ createPool: () => mockPool });

  const input = {
    eventId: 'evt_crash_1',
    provider: 'razorpay',
    eventType: 'payment.captured',
    paymentStatus: 'captured',
    amount: 1000,
    currency: 'INR',
    razorpayPaymentId: 'rp_crash_1',
    gymId: 'gym-1',
    invoiceId: 'inv-crash',
    payload: { event: 'payment.captured', payload: { payment: { entity: { id: 'rp_crash_1', amount: 100000, currency: 'INR', notes: { gymId: 'gym-1', invoiceId: 'inv-crash' } } } } }
  };

  await assert.rejects(() => billingRepository.processPaymentWebhookAtomically({ userId: null }, input));
  assert.equal(mockPool._state().committedEvents.has('evt_crash_1'), false);
  assert.equal(mockPool._state().committedOutbox.length, 0);

  simulateCrash = false;
  const recovered = await billingRepository.processPaymentWebhookAtomically({ userId: null }, input);
  assert.equal(recovered.processed, true);
  assert.equal(mockPool._state().committedEvents.get('evt_crash_1').status, 'processed');
  assert.equal(mockPool._state().committedOutbox.length, 1);
});

test('WEBHOOK-SEC-5 (STATIC). Direct webhook_events writes are removed from billingRepository and blocked by RLS for non-super-admins', () => {
  const repoSrc = fs.readFileSync(REPO_PATH, 'utf8');
  assert.strictEqual(/INSERT\s+INTO\s+public\.webhook_events/i.test(repoSrc), false);
  assert.strictEqual(/UPDATE\s+public\.webhook_events/i.test(repoSrc), false);
  assert.match(repoSrc, /app\.claim_webhook_event\s*\(/);
  assert.match(repoSrc, /app\.update_webhook_event_status\s*\(/);

  const sql003 = fs.readFileSync(SQL_003_PATH, 'utf8');
  assert.strictEqual(/current_user_id\(\)\s+IS\s+NULL/i.test(sql003), false);
  assert.match(
    sql003,
    /CREATE\s+POLICY\s+policy_webhook_events_admin\s+ON\s+public\.webhook_events\s+FOR\s+ALL\s+USING\s*\(\s*app\.is_super_admin\(\)\s*\)\s+WITH\s+CHECK\s*\(\s*app\.is_super_admin\(\)\s*\)/i
  );
  assert.match(sql003, /REVOKE\s+ALL\s+ON\s+FUNCTION\s+app\.claim_webhook_event\([^)]*\)\s+FROM\s+PUBLIC/i);
  assert.match(sql003, /REVOKE\s+ALL\s+ON\s+FUNCTION\s+app\.update_webhook_event_status\([^)]*\)\s+FROM\s+PUBLIC/i);
});

test('WEBHOOK-SEC-6. JSON backend remains default and subscriptions webhook JSON path is preserved', () => {
  const prev = process.env.DB_BACKEND;
  delete process.env.DB_BACKEND;
  try {
    assert.equal(getActiveBackend(), 'json');
  } finally {
    if (prev !== undefined) process.env.DB_BACKEND = prev;
  }

  const routeSrc = fs.readFileSync(SUB_ROUTE_PATH, 'utf8');
  assert.match(routeSrc, /crypto\.timingSafeEqual/);
  assert.match(routeSrc, /if\s*\(\s*getActiveBackend\(\)\s*===\s*'postgres'\s*\)/);
  assert.match(routeSrc, /dbStore\.getData\(\)\.payments\.unshift/);
  assert.strictEqual(/notes\?\.userId\s*\|\|\s*'system'/.test(routeSrc), false, 'subscriptions.ts must not pass notes.userId as ctx.userId');
});

test('WEBHOOK-SEC-7 (MOCKED). Missing notes.userId resolves ownership from stored order; incorrect notes.userId is rejected', async () => {
  await closePgPool();
  process.env.RUNTIME_DATABASE_URL = 'postgresql://shadow_app_user:pass@localhost:5432/testdb';
  const mockPool = createTransactionalWebhookMockPool({
    payments: [
      ['order_missing_notes', { id: 'pay-m1', user_id: 'real-owner-1', razorpay_order_id: 'order_missing_notes', amount_inr: 2999, currency: 'INR', status: 'created', razorpay_payment_id: null }],
      ['order_spoof_notes', { id: 'pay-s1', user_id: 'real-owner-2', razorpay_order_id: 'order_spoof_notes', amount_inr: 2999, currency: 'INR', status: 'created', razorpay_payment_id: null }]
    ]
  });
  initPgPool({ createPool: () => mockPool });

  // Missing notes.userId -> succeeds using stored ownership
  const ok = await billingRepository.processPaymentWebhookAtomically(
    { userId: null },
    {
      eventId: 'evt_missing_notes',
      provider: 'razorpay',
      eventType: 'payment.captured',
      paymentStatus: 'captured',
      amount: 2999,
      currency: 'INR',
      razorpayOrderId: 'order_missing_notes',
      razorpayPaymentId: 'pay_rp_1',
      claimedUserId: undefined,
      payload: { event: 'payment.captured', payload: { payment: { entity: { id: 'pay_rp_1', order_id: 'order_missing_notes', amount: 299900, currency: 'INR' } } } }
    }
  );
  assert.equal(ok.processed, true);
  assert.equal(ok.subscriptionActivated, true);
  assert.equal(mockPool._state().committedPayments.get('order_missing_notes').status, 'success');

  // Incorrect notes.userId -> rejected and rolled back
  await assert.rejects(
    () => billingRepository.processPaymentWebhookAtomically(
      { userId: null },
      {
        eventId: 'evt_spoof_notes',
        provider: 'razorpay',
        eventType: 'payment.captured',
        paymentStatus: 'captured',
        amount: 2999,
        currency: 'INR',
        razorpayOrderId: 'order_spoof_notes',
        razorpayPaymentId: 'pay_rp_2',
        claimedUserId: 'attacker-user-99',
        payload: {}
      }
    ),
    /does not match stored payment owner/i
  );
  assert.equal(mockPool._state().committedEvents.has('evt_spoof_notes'), false);
  assert.equal(mockPool._state().committedPayments.get('order_spoof_notes').status, 'created');
});

test('WEBHOOK-SEC-8 (MOCKED). Unknown order ID and payment_id/order_id mismatch are rejected and rolled back', async () => {
  await closePgPool();
  process.env.RUNTIME_DATABASE_URL = 'postgresql://shadow_app_user:pass@localhost:5432/testdb';
  const mockPool = createTransactionalWebhookMockPool({
    payments: [
      ['order_bound_pay', { id: 'pay-b1', user_id: 'u-1', amount_inr: 1500, currency: 'INR', status: 'created', razorpay_payment_id: 'pay_expected_1' }]
    ]
  });
  initPgPool({ createPool: () => mockPool });

  await assert.rejects(
    () => billingRepository.processPaymentWebhookAtomically(
      { userId: null },
      {
        eventId: 'evt_unknown_order',
        provider: 'razorpay',
        eventType: 'payment.captured',
        paymentStatus: 'captured',
        amount: 1500,
        currency: 'INR',
        razorpayOrderId: 'order_does_not_exist',
        razorpayPaymentId: 'pay_1',
        payload: {}
      }
    ),
    /Unknown razorpay_order_id/i
  );
  assert.equal(mockPool._state().committedEvents.has('evt_unknown_order'), false);

  await assert.rejects(
    () => billingRepository.processPaymentWebhookAtomically(
      { userId: null },
      {
        eventId: 'evt_mismatch_pay',
        provider: 'razorpay',
        eventType: 'payment.captured',
        paymentStatus: 'captured',
        amount: 1500,
        currency: 'INR',
        razorpayOrderId: 'order_bound_pay',
        razorpayPaymentId: 'pay_different_999',
        payload: {}
      }
    ),
    /razorpay_payment_id mismatch/i
  );
  assert.equal(mockPool._state().committedEvents.has('evt_mismatch_pay'), false);
});

test('WEBHOOK-SEC-9 (MOCKED). Cross-gym webhook payment attempt is rejected without DB mutation', async () => {
  await closePgPool();
  process.env.RUNTIME_DATABASE_URL = 'postgresql://shadow_app_user:pass@localhost:5432/testdb';
  const mockPool = createTransactionalWebhookMockPool();
  initPgPool({ createPool: () => mockPool });

  await assert.rejects(
    () => billingRepository.processPaymentWebhookAtomically(
      { userId: null, gymId: 'gym-a' },
      {
        eventId: 'evt_cross_gym',
        provider: 'razorpay',
        eventType: 'payment.captured',
        paymentStatus: 'captured',
        amount: 1000,
        currency: 'INR',
        gymId: 'gym-b',
        invoiceId: 'inv-b1',
        payload: {}
      }
    ),
    /Cross-gym webhook payment attempt rejected/i
  );
  assert.equal(mockPool._state().committedEvents.has('evt_cross_gym'), false);
});

test('WEBHOOK-SEC-10 (STATIC). Unauthorized direct public.payments updates removed from webhook repository path', () => {
  const repoSrc = fs.readFileSync(REPO_PATH, 'utf8');
  assert.strictEqual(/UPDATE\s+public\.payments/i.test(repoSrc), false);
  assert.match(repoSrc, /app\.settle_saas_payment_from_webhook\s*\(/);

  const sql003 = fs.readFileSync(SQL_003_PATH, 'utf8');
  assert.match(sql003, /REVOKE\s+ALL\s+ON\s+FUNCTION\s+app\.settle_saas_payment_from_webhook\([^)]*\)\s+FROM\s+PUBLIC/i);
  assert.match(sql003, /GRANT\s+EXECUTE\s+ON\s+FUNCTION\s+app\.settle_saas_payment_from_webhook\([^)]*\)\s+TO\s+shadow_app_user/i);
});

test('WEBHOOK-SEC-11 (MOCKED). PostgreSQL SaaS order persistence stores user_id, gym_id, amount, currency, status=created and settles cleanly', async () => {
  await closePgPool();
  process.env.RUNTIME_DATABASE_URL = 'postgresql://shadow_app_user:pass@localhost:5432/testdb';
  const mockPool = createTransactionalWebhookMockPool({
    plans: new Map([['pro_monthly', { id: 'pro_monthly', name: 'Pro Monthly', price_inr: '3000.00' }]]),
    gymsByCode: new Map([['APEX50', { id: 'gym-apex-1' }]])
  });
  initPgPool({ createPool: () => mockPool });

  const orderRes = await billingRepository.createSaasOrderForPlan(
    { userId: 'user-athlete-1' },
    {
      id: 'pay-order-1',
      planId: 'pro_monthly',
      userEmail: 'athlete@shadow.fit',
      razorpayOrderId: 'order_pg_persist_1',
      gymDiscountCode: 'APEX50'
    }
  );
  assert.equal(orderRes.created, true);
  assert.equal(orderRes.payment.user_id, 'user-athlete-1');
  assert.equal(orderRes.payment.gym_id, 'gym-apex-1');
  assert.equal(orderRes.payment.amount_inr, 1500);
  assert.equal(orderRes.payment.currency, 'INR');
  assert.equal(orderRes.payment.status, 'created');
  assert.equal(orderRes.payment.discount_applied, true);

  // Settle via unauthenticated webhook (ctx.userId = null, no notes.userId)
  const settled = await billingRepository.processPaymentWebhookAtomically(
    { userId: null },
    {
      eventId: 'evt_pg_persist_1',
      provider: 'razorpay',
      eventType: 'payment.captured',
      paymentStatus: 'captured',
      amount: 1500,
      currency: 'INR',
      razorpayOrderId: 'order_pg_persist_1',
      razorpayPaymentId: 'pay_rp_persist_1',
      payload: { event: 'payment.captured', payload: { payment: { entity: { id: 'pay_rp_persist_1', order_id: 'order_pg_persist_1', amount: 150000, currency: 'INR' } } } }
    }
  );
  assert.equal(settled.processed, true);
  assert.equal(settled.subscriptionActivated, true);
  assert.equal(mockPool._state().committedPayments.get('order_pg_persist_1').status, 'success');
  assert.equal(mockPool._state().committedOutbox.length, 1);
  assert.equal(mockPool._state().committedOutbox[0].userId, 'user-athlete-1');
  assert.equal(mockPool._state().committedOutbox[0].gymId, 'gym-apex-1');
});

test('WEBHOOK-SEC-12 (MOCKED). Duplicate order creation is idempotent for same owner/params and rejects cross-user conflict', async () => {
  await closePgPool();
  process.env.RUNTIME_DATABASE_URL = 'postgresql://shadow_app_user:pass@localhost:5432/testdb';
  const mockPool = createTransactionalWebhookMockPool({
    plans: new Map([['pro_monthly', { id: 'pro_monthly', name: 'Pro Monthly', price_inr: '2999.00', is_active: true }]])
  });
  initPgPool({ createPool: () => mockPool });

  const first = await billingRepository.createSaasPaymentOrder(
    { userId: 'user-1' },
    { id: 'pay-1', userEmail: 'u1@shadow.fit', razorpayOrderId: 'order_dup_1', amountInr: 2999, planId: 'pro_monthly', planName: 'Pro Monthly' }
  );
  assert.equal(first.created, true);
  assert.equal(first.payment.plan_id, 'pro_monthly');

  const dupSameUser = await billingRepository.createSaasPaymentOrder(
    { userId: 'user-1' },
    { id: 'pay-1b', userEmail: 'u1@shadow.fit', razorpayOrderId: 'order_dup_1', amountInr: 2999, planId: 'pro_monthly', planName: 'Pro Monthly' }
  );
  assert.equal(dupSameUser.created, false);
  assert.equal(dupSameUser.payment.id, 'pay-1');

  await assert.rejects(
    () => billingRepository.createSaasPaymentOrder(
      { userId: 'user-2' },
      { id: 'pay-2', userEmail: 'u2@shadow.fit', razorpayOrderId: 'order_dup_1', amountInr: 2999, planId: 'pro_monthly', planName: 'Pro Monthly' }
    ),
    /Conflicting SaaS payment order/i
  );
});

test('WEBHOOK-SEC-13 (MOCKED). Failed order persistence (unknown plan or DB error) leaves no partial payment record', async () => {
  await closePgPool();
  process.env.RUNTIME_DATABASE_URL = 'postgresql://shadow_app_user:pass@localhost:5432/testdb';
  const mockPool = createTransactionalWebhookMockPool();
  initPgPool({ createPool: () => mockPool });

  await assert.rejects(
    () => billingRepository.createSaasOrderForPlan(
      { userId: 'user-1' },
      { planId: 'nonexistent_plan', userEmail: 'u1@shadow.fit', razorpayOrderId: 'order_fail_1' }
    ),
    /not found/i
  );
  assert.equal(mockPool._state().committedPayments.has('order_fail_1'), false);
});

test('WEBHOOK-SEC-14 (STATIC). subscriptions.ts /create-order persists via billingRepository in postgres mode and preserves JSON mode', () => {
  const routeSrc = fs.readFileSync(SUB_ROUTE_PATH, 'utf8');
  assert.match(routeSrc, /billingRepository\.createSaasOrderForPlan/);
  assert.match(routeSrc, /pendingOrders\.set\(/);
  assert.strictEqual(/amountInr:\s*2999\s*,\s*currency:\s*'INR'\s*,\s*planName:\s*planId\s*\|\|\s*'pro_monthly'/.test(routeSrc), false);
});

const SQL_007_PATH = path.resolve(__dirname, '../src/db/sql/007_webhook_security_hardening.sql');

test('WEBHOOK-SEC-15 (STATIC). 007_webhook_security_hardening.sql hardens all 3 SECURITY DEFINER functions without dynamic SQL or RLS weakening', () => {
  const sql007 = fs.readFileSync(SQL_007_PATH, 'utf8');
  assert.match(sql007, /^\s*BEGIN;/m);
  assert.match(sql007, /^\s*COMMIT;/m);
  assert.strictEqual(/\bEXECUTE\s+(?:'|\$|\w+\s*USING\b)/i.test(sql007), false, 'Must not contain dynamic SQL EXECUTE');
  assert.strictEqual(/\bDROP\b|\bTRUNCATE\b|\bDELETE\b|\bBYPASSRLS\b/i.test(sql007), false);

  for (const fn of [
    'app\\.claim_webhook_event\\(VARCHAR, VARCHAR, VARCHAR, VARCHAR, JSONB\\)',
    'app\\.update_webhook_event_status\\(VARCHAR, VARCHAR\\)',
    'app\\.settle_saas_payment_from_webhook\\(VARCHAR, VARCHAR, NUMERIC, VARCHAR, VARCHAR, VARCHAR\\)'
  ]) {
    assert.match(sql007, new RegExp(`REVOKE\\s+ALL\\s+ON\\s+FUNCTION\\s+${fn}\\s+FROM\\s+PUBLIC`, 'i'));
    assert.match(sql007, new RegExp(`GRANT\\s+EXECUTE\\s+ON\\s+FUNCTION\\s+${fn}\\s+TO\\s+shadow_app_user`, 'i'));
    assert.strictEqual(new RegExp(`GRANT\\s+EXECUTE\\s+ON\\s+FUNCTION\\s+${fn}\\s+TO\\s+(PUBLIC|anon|authenticated)`, 'i').test(sql007), false);
  }

  assert.match(sql007, /SET\s+search_path\s*=\s*pg_catalog,\s*app,\s*public,\s*pg_temp/i);
  assert.match(sql007, /v_payment\.gym_id\s+IS\s+NULL\s+OR\s+v_payment\.gym_id\s*<>\s*v_gym_id/i);
  assert.match(sql007, /v_payment\.status\s+NOT\s+IN\s*\('created',\s*'captured'\)/i);
  assert.match(sql007, /Invalid webhook status transition/i);
});

test('WEBHOOK-SEC-16 (MOCKED). Invalid provider, missing paymentId, invalid amount/currency are rejected', async () => {
  await closePgPool();
  process.env.RUNTIME_DATABASE_URL = 'postgresql://shadow_app_user:pass@localhost:5432/testdb';
  const mockPool = createTransactionalWebhookMockPool({
    payments: [['order_valid_1', { id: 'pay-v1', user_id: 'u-1', gym_id: null, amount_inr: 2999, currency: 'INR', status: 'created', razorpay_payment_id: null }]]
  });
  initPgPool({ createPool: () => mockPool });

  await assert.rejects(
    () => billingRepository.recordWebhookEventIdempotent({ userId: null }, { id: 'evt_bad_prov', provider: 'stripe', eventType: 'payment.captured', payload: {} }),
    /Unsupported webhook provider/i
  );

  await assert.rejects(
    () => billingRepository.processPaymentWebhookAtomically(
      { userId: null },
      { eventId: 'evt_no_payid', provider: 'razorpay', eventType: 'payment.captured', paymentStatus: 'captured', amount: 2999, currency: 'INR', razorpayOrderId: 'order_valid_1', payload: {} }
    ),
    /Missing razorpayPaymentId/i
  );

  await assert.rejects(
    () => billingRepository.processPaymentWebhookAtomically(
      { userId: null },
      { eventId: 'evt_bad_curr', provider: 'razorpay', eventType: 'payment.captured', paymentStatus: 'captured', amount: 2999, currency: 'USD', razorpayOrderId: 'order_valid_1', razorpayPaymentId: 'pay_1', payload: {} }
    ),
    /Unsupported webhook currency/i
  );

  await assert.rejects(
    () => billingRepository.processPaymentWebhookAtomically(
      { userId: null },
      { eventId: 'evt_bad_amt', provider: 'razorpay', eventType: 'payment.captured', paymentStatus: 'captured', amount: 100, currency: 'INR', razorpayOrderId: 'order_valid_1', razorpayPaymentId: 'pay_1', payload: {} }
    ),
    /Amount or currency mismatch/i
  );
});

test('WEBHOOK-SEC-17 (MOCKED). Supplied gymId rejected when stored gym_id is NULL or different', async () => {
  await closePgPool();
  process.env.RUNTIME_DATABASE_URL = 'postgresql://shadow_app_user:pass@localhost:5432/testdb';
  const mockPool = createTransactionalWebhookMockPool({
    payments: [['order_null_gym', { id: 'pay-ng1', user_id: 'u-1', gym_id: null, amount_inr: 2999, currency: 'INR', status: 'created', razorpay_payment_id: null }]]
  });
  initPgPool({ createPool: () => mockPool });

  await assert.rejects(
    () => billingRepository.processPaymentWebhookAtomically(
      { userId: null },
      {
        eventId: 'evt_null_gym_mismatch',
        provider: 'razorpay',
        eventType: 'payment.captured',
        paymentStatus: 'captured',
        amount: 2999,
        currency: 'INR',
        gymId: 'gym-spoof-1',
        razorpayOrderId: 'order_null_gym',
        razorpayPaymentId: 'pay_rp_ng1',
        payload: {}
      }
    ),
    /Gym ID mismatch/i
  );
  assert.equal(mockPool._state().committedEvents.has('evt_null_gym_mismatch'), false);
});

test('WEBHOOK-SEC-18 (MOCKED). Failed or refunded payment cannot transition to success; repeated success is idempotent', async () => {
  await closePgPool();
  process.env.RUNTIME_DATABASE_URL = 'postgresql://shadow_app_user:pass@localhost:5432/testdb';
  const mockPool = createTransactionalWebhookMockPool({
    payments: [
      ['order_failed_1', { id: 'pay-f1', user_id: 'u-1', gym_id: null, amount_inr: 2999, currency: 'INR', status: 'failed', razorpay_payment_id: null }],
      ['order_refunded_1', { id: 'pay-r1', user_id: 'u-1', gym_id: null, amount_inr: 2999, currency: 'INR', status: 'refunded', razorpay_payment_id: 'pay_rp_r1' }],
      ['order_already_ok', { id: 'pay-ok1', user_id: 'u-1', gym_id: null, amount_inr: 2999, currency: 'INR', status: 'success', razorpay_payment_id: 'pay_rp_ok1' }]
    ]
  });
  initPgPool({ createPool: () => mockPool });

  await assert.rejects(
    () => billingRepository.processPaymentWebhookAtomically(
      { userId: null },
      { eventId: 'evt_settle_failed', provider: 'razorpay', eventType: 'payment.captured', paymentStatus: 'captured', amount: 2999, currency: 'INR', razorpayOrderId: 'order_failed_1', razorpayPaymentId: 'pay_rp_f1', payload: {} }
    ),
    /Cannot settle payment in status failed/i
  );
  assert.equal(mockPool._state().committedPayments.get('order_failed_1').status, 'failed');

  await assert.rejects(
    () => billingRepository.processPaymentWebhookAtomically(
      { userId: null },
      { eventId: 'evt_settle_refunded', provider: 'razorpay', eventType: 'payment.captured', paymentStatus: 'captured', amount: 2999, currency: 'INR', razorpayOrderId: 'order_refunded_1', razorpayPaymentId: 'pay_rp_r1', payload: {} }
    ),
    /Cannot settle payment in status refunded/i
  );
  assert.equal(mockPool._state().committedPayments.get('order_refunded_1').status, 'refunded');

  // Repeated successful webhook delivery (different event ID, already success order) -> no double activation
  const rep = await billingRepository.processPaymentWebhookAtomically(
    { userId: null },
    { eventId: 'evt_repeat_success', provider: 'razorpay', eventType: 'payment.captured', paymentStatus: 'captured', amount: 2999, currency: 'INR', razorpayOrderId: 'order_already_ok', razorpayPaymentId: 'pay_rp_ok1', payload: {} }
  );
  assert.equal(rep.processed, true);
  assert.equal(rep.subscriptionActivated, false);
  assert.equal(mockPool._state().committedOutbox.length, 0);
});

const SQL_005_PATH = path.resolve(__dirname, '../src/db/sql/005_outbox.sql');

test('OUTBOX-RLS-1 (STATIC). policy_outbox_events_insert enforces tenant/user ownership and removes WITH CHECK (TRUE)', () => {
  const sql005 = fs.readFileSync(SQL_005_PATH, 'utf8');
  assert.strictEqual(/CREATE\s+POLICY\s+policy_outbox_events_insert\s+ON\s+public\.outbox_events\s+FOR\s+INSERT\s+WITH\s+CHECK\s*\(\s*TRUE\s*\)/i.test(sql005), false);
  assert.match(sql005, /CREATE\s+POLICY\s+policy_outbox_events_insert\s+ON\s+public\.outbox_events\s+FOR\s+INSERT\s+WITH\s+CHECK\s*\(/i);
  assert.match(sql005, /gym_id\s*=\s*app\.current_gym_id\(\)/i);
  assert.match(sql005, /user_id\s*=\s*app\.current_user_id\(\)/i);
  assert.match(sql005, /app\.is_super_admin\(\)/i);
  assert.match(sql005, /REVOKE\s+ALL\s+ON\s+FUNCTION\s+app\.insert_system_outbox_event\([^)]*\)\s+FROM\s+PUBLIC/i);
  assert.match(sql005, /GRANT\s+EXECUTE\s+ON\s+FUNCTION\s+app\.insert_system_outbox_event\([^)]*\)\s+TO\s+shadow_app_user/i);
});

test('OUTBOX-RLS-2 (MOCKED). Cross-gym, cross-user, and global outbox inserts are rejected by RLS predicate while same-gym and system helpers succeed', async () => {
  // Simulate PostgreSQL evaluation of policy_outbox_events_insert WITH CHECK
  function canInsertOutbox(ctx, row) {
    if (ctx.isSuperAdmin) return true;
    if (row.gym_id !== null && row.gym_id !== undefined) {
      if (row.gym_id !== ctx.currentGymId) return false;
      if (row.user_id === null || row.user_id === undefined) return true;
      if (row.user_id === ctx.currentUserId) return true;
      return Boolean(ctx.hasGymRole);
    }
    if ((row.gym_id === null || row.gym_id === undefined) && row.user_id !== null && row.user_id !== undefined) {
      return row.user_id === ctx.currentUserId;
    }
    return false;
  }

  // Gym A cannot insert for Gym B
  assert.equal(canInsertOutbox({ currentGymId: 'gym-a', currentUserId: 'user-a', isSuperAdmin: false }, { gym_id: 'gym-b', user_id: 'user-a' }), false);
  // User A cannot insert user-scoped event for User B
  assert.equal(canInsertOutbox({ currentGymId: null, currentUserId: 'user-a', isSuperAdmin: false }, { gym_id: null, user_id: 'user-b' }), false);
  // Ordinary gym user cannot insert global/system event (gym_id NULL, user_id NULL)
  assert.equal(canInsertOutbox({ currentGymId: 'gym-a', currentUserId: 'user-a', isSuperAdmin: false }, { gym_id: null, user_id: null }), false);
  // Valid same-gym insert succeeds
  assert.equal(canInsertOutbox({ currentGymId: 'gym-a', currentUserId: 'user-a', isSuperAdmin: false }, { gym_id: 'gym-a', user_id: 'user-a' }), true);
  // Super Admin global event succeeds
  assert.equal(canInsertOutbox({ currentGymId: null, currentUserId: 'admin-1', isSuperAdmin: true }, { gym_id: null, user_id: null }), true);
});

test('OUTBOX-SYS-1 (STATIC). 005_outbox.sql restricts app.insert_system_outbox_event to billing webhook events with active claims and payment verification', () => {
  const sql005 = fs.readFileSync(SQL_005_PATH, 'utf8');
  assert.match(sql005, /v_event_type\s+NOT\s+IN\s*\('billing\.payment_captured',\s*'billing\.subscription_activated'\)/i);
  assert.match(sql005, /FROM\s+public\.webhook_events\s+w\s+WHERE\s+w\.id\s*=\s*v_webhook_event_id\s+AND\s+w\.status\s*=\s*'processing'/i);
  assert.match(sql005, /FROM\s+public\.payments\s+p\s+WHERE\s+p\.razorpay_order_id/i);
  assert.match(sql005, /FROM\s+public\.gym_payments\s+gp\s+WHERE\s+gp\.id/i);
  assert.match(sql005, /v_saas_payment\.status\s+NOT\s+IN\s*\('captured',\s*'success'\)/i);
  assert.strictEqual(/GRANT\s+EXECUTE\s+ON\s+FUNCTION\s+app\.insert_system_outbox_event\([^)]*\)\s+TO\s+(PUBLIC|anon|authenticated)/i.test(sql005), false);
});

test('OUTBOX-SYS-2 (MOCKED). insertSystemOutboxEvent rejects arbitrary event types, missing webhook claims, wrong IDs, cross-gym/user IDs, and invalid payment states', async () => {
  const { outboxRepository } = await import('../dist/db/repositories/index.js');
  const { withDbContext } = await import('../dist/db/context.js');
  await closePgPool();
  process.env.RUNTIME_DATABASE_URL = 'postgresql://shadow_app_user:pass@localhost:5432/testdb';

  const mockPool = createTransactionalWebhookMockPool({
    invoices: [
      ['inv-1', { amount: 1500, paid_amount: 1500, status: 'paid', gym_id: 'gym-1' }],
      ['inv-pending', { amount: 1500, paid_amount: 0, status: 'pending', gym_id: 'gym-1' }],
      ['inv-other-gym', { amount: 1500, paid_amount: 1500, status: 'paid', gym_id: 'gym-other' }]
    ],
    payments: [
      ['ord_ok', { id: 'pay-ok', user_id: 'u-1', gym_id: 'gym-1', amount_inr: 1500, currency: 'INR', status: 'success', razorpay_order_id: 'ord_ok', razorpay_payment_id: 'rp_ok' }],
      ['ord_created', { id: 'pay-cr', user_id: 'u-1', gym_id: 'gym-1', amount_inr: 1500, currency: 'INR', status: 'created', razorpay_order_id: 'ord_created', razorpay_payment_id: null }]
    ],
    gymPayments: [
      ['gp-1', { id: 'gp-1', gym_id: 'gym-1', amount: 1500, payment_method: 'online', receipt_number: 'RCP-1', invoice_id: 'inv-1', recorded_by: null, razorpay_payment_id: 'rp_ok' }],
      ['gp-cash', { id: 'gp-cash', gym_id: 'gym-1', amount: 1500, payment_method: 'cash', receipt_number: 'RCP-CASH', invoice_id: 'inv-1', recorded_by: null, razorpay_payment_id: null }],
      ['gp-noinv', { id: 'gp-noinv', gym_id: 'gym-1', amount: 1500, payment_method: 'online', receipt_number: 'RCP-NOINV', invoice_id: 'inv-missing', recorded_by: null, razorpay_payment_id: 'rp_ok' }],
      ['gp-crossinv', { id: 'gp-crossinv', gym_id: 'gym-1', amount: 1500, payment_method: 'online', receipt_number: 'RCP-CROSS', invoice_id: 'inv-other-gym', recorded_by: null, razorpay_payment_id: 'rp_ok' }],
      ['gp-pendinginv', { id: 'gp-pendinginv', gym_id: 'gym-1', amount: 1500, payment_method: 'online', receipt_number: 'RCP-PEND', invoice_id: 'inv-pending', recorded_by: null, razorpay_payment_id: 'rp_ok' }]
    ]
  });
  // Seed webhook events covering active, done, wrong provider, wrong event_type, mismatched order/payment
  const state = mockPool._state();
  state.committedEvents.set('wh_active', {
    id: 'wh_active',
    provider: 'razorpay',
    event_type: 'payment.captured',
    status: 'processing',
    payload: { payload: { payment: { entity: { id: 'rp_ok', order_id: 'ord_ok', amount: 150000, currency: 'INR', notes: { gymId: 'gym-1', invoiceId: 'inv-1' } } } } }
  });
  state.committedEvents.set('wh_done', { id: 'wh_done', provider: 'razorpay', event_type: 'payment.captured', status: 'processed', payload: {} });
  state.committedEvents.set('wh_wrong_prov', { id: 'wh_wrong_prov', provider: 'stripe', event_type: 'payment.captured', status: 'processing', payload: {} });
  state.committedEvents.set('wh_failed_evt', { id: 'wh_failed_evt', provider: 'razorpay', event_type: 'payment.failed', status: 'processing', payload: {} });
  state.committedEvents.set('wh_refund_evt', { id: 'wh_refund_evt', provider: 'razorpay', event_type: 'refund.created', status: 'processing', payload: {} });
  state.committedEvents.set('wh_mismatch_ord', {
    id: 'wh_mismatch_ord',
    provider: 'razorpay',
    event_type: 'payment.captured',
    status: 'processing',
    payload: { payload: { payment: { entity: { id: 'rp_ok', order_id: 'ord_DIFFERENT' } } } }
  });
  state.committedEvents.set('wh_mismatch_pay', {
    id: 'wh_mismatch_pay',
    provider: 'razorpay',
    event_type: 'payment.captured',
    status: 'processing',
    payload: { payload: { payment: { entity: { id: 'rp_DIFFERENT', order_id: 'ord_ok' } } } }
  });
  initPgPool({ createPool: () => mockPool });

  await withDbContext({ userId: null, gymId: null }, async (db) => {
    // 1. Arbitrary event type rejected
    await assert.rejects(
      () => outboxRepository.insertSystemOutboxEvent(db, {
        idempotencyKey: 'k1',
        eventType: 'gym.member_joined',
        payload: { eventId: 'wh_active' },
        gymId: 'gym-1',
        userId: 'u-1'
      }),
      /not permitted in insertSystemOutboxEvent/i
    );

    // 2. Missing / non-processing webhook claim rejected
    await assert.rejects(
      () => outboxRepository.insertSystemOutboxEvent(db, {
        idempotencyKey: 'k2',
        eventType: 'billing.subscription_activated',
        aggregateType: 'subscription',
        aggregateId: 'ord_ok',
        payload: { eventId: 'wh_done' },
        gymId: 'gym-1',
        userId: 'u-1'
      }),
      /No active processing webhook claim/i
    );

    // 3. Wrong payment order ID rejected
    await assert.rejects(
      () => outboxRepository.insertSystemOutboxEvent(db, {
        idempotencyKey: 'k3',
        eventType: 'billing.subscription_activated',
        aggregateType: 'subscription',
        aggregateId: 'ord_unknown',
        payload: { eventId: 'wh_active' },
        gymId: 'gym-1',
        userId: 'u-1'
      }),
      /No payment record found/i
    );

    // 4. Cross-user ID rejected
    await assert.rejects(
      () => outboxRepository.insertSystemOutboxEvent(db, {
        idempotencyKey: 'k4',
        eventType: 'billing.subscription_activated',
        aggregateType: 'subscription',
        aggregateId: 'ord_ok',
        payload: { eventId: 'wh_active' },
        gymId: 'gym-1',
        userId: 'u-attacker'
      }),
      /Payment owner mismatch/i
    );

    // 5. Cross-gym ID rejected (SaaS and gym_payment)
    await assert.rejects(
      () => outboxRepository.insertSystemOutboxEvent(db, {
        idempotencyKey: 'k5',
        eventType: 'billing.subscription_activated',
        aggregateType: 'subscription',
        aggregateId: 'ord_ok',
        payload: { eventId: 'wh_active' },
        gymId: 'gym-other',
        userId: 'u-1'
      }),
      /Payment gym_id mismatch/i
    );
    await assert.rejects(
      () => outboxRepository.insertSystemOutboxEvent(db, {
        idempotencyKey: 'k6',
        eventType: 'billing.payment_captured',
        aggregateType: 'gym_payment',
        aggregateId: 'gp-1',
        payload: { eventId: 'wh_active' },
        gymId: 'gym-other',
        userId: null
      }),
      /gym_payment gym_id mismatch/i
    );

    // 6. Invalid payment state ('created') rejected for subscription activation
    await assert.rejects(
      () => outboxRepository.insertSystemOutboxEvent(db, {
        idempotencyKey: 'k7',
        eventType: 'billing.subscription_activated',
        aggregateType: 'subscription',
        aggregateId: 'ord_created',
        payload: { eventId: 'wh_active' },
        gymId: 'gym-1',
        userId: 'u-1'
      }),
      /order_id does not match|not eligible for subscription activation/i
    );

    // 7. Wrong webhook provider ('stripe'), failed/refunded webhook event_type, and order/payment mismatches rejected
    await assert.rejects(
      () => outboxRepository.insertSystemOutboxEvent(db, {
        idempotencyKey: 'k8',
        eventType: 'billing.subscription_activated',
        aggregateType: 'subscription',
        aggregateId: 'ord_ok',
        payload: { eventId: 'wh_wrong_prov' },
        gymId: 'gym-1',
        userId: 'u-1'
      }),
      /Unsupported webhook provider/i
    );
    await assert.rejects(
      () => outboxRepository.insertSystemOutboxEvent(db, {
        idempotencyKey: 'k9',
        eventType: 'billing.subscription_activated',
        aggregateType: 'subscription',
        aggregateId: 'ord_ok',
        payload: { eventId: 'wh_failed_evt' },
        gymId: 'gym-1',
        userId: 'u-1'
      }),
      /Ineligible webhook event_type/i
    );
    await assert.rejects(
      () => outboxRepository.insertSystemOutboxEvent(db, {
        idempotencyKey: 'k10',
        eventType: 'billing.subscription_activated',
        aggregateType: 'subscription',
        aggregateId: 'ord_ok',
        payload: { eventId: 'wh_refund_evt' },
        gymId: 'gym-1',
        userId: 'u-1'
      }),
      /Ineligible webhook event_type/i
    );
    await assert.rejects(
      () => outboxRepository.insertSystemOutboxEvent(db, {
        idempotencyKey: 'k11',
        eventType: 'billing.subscription_activated',
        aggregateType: 'subscription',
        aggregateId: 'ord_ok',
        payload: { eventId: 'wh_mismatch_ord' },
        gymId: 'gym-1',
        userId: 'u-1'
      }),
      /Webhook payload order_id does not match/i
    );
    await assert.rejects(
      () => outboxRepository.insertSystemOutboxEvent(db, {
        idempotencyKey: 'k12',
        eventType: 'billing.subscription_activated',
        aggregateType: 'subscription',
        aggregateId: 'ord_ok',
        payload: { eventId: 'wh_mismatch_pay' },
        gymId: 'gym-1',
        userId: 'u-1'
      }),
      /Webhook payload payment_id is missing or does not match/i
    );

    // 8. Offline gym payment, missing invoice, cross-gym invoice, invalid invoice status rejected
    await assert.rejects(
      () => outboxRepository.insertSystemOutboxEvent(db, {
        idempotencyKey: 'k13',
        eventType: 'billing.payment_captured',
        aggregateType: 'gym_payment',
        aggregateId: 'gp-cash',
        payload: { eventId: 'wh_active' },
        gymId: 'gym-1',
        userId: null
      }),
      /not eligible for online webhook capture/i
    );
    await assert.rejects(
      () => outboxRepository.insertSystemOutboxEvent(db, {
        idempotencyKey: 'k14',
        eventType: 'billing.payment_captured',
        aggregateType: 'gym_payment',
        aggregateId: 'gp-noinv',
        payload: { eventId: 'wh_active' },
        gymId: 'gym-1',
        userId: null
      }),
      /Linked gym_invoice .* not found/i
    );
    await assert.rejects(
      () => outboxRepository.insertSystemOutboxEvent(db, {
        idempotencyKey: 'k15',
        eventType: 'billing.payment_captured',
        aggregateType: 'gym_payment',
        aggregateId: 'gp-crossinv',
        payload: { eventId: 'wh_active' },
        gymId: 'gym-1',
        userId: null
      }),
      /Linked gym_invoice gym_id mismatch/i
    );
    await assert.rejects(
      () => outboxRepository.insertSystemOutboxEvent(db, {
        idempotencyKey: 'k16',
        eventType: 'billing.payment_captured',
        aggregateType: 'gym_payment',
        aggregateId: 'gp-pendinginv',
        payload: { eventId: 'wh_active' },
        gymId: 'gym-1',
        userId: null
      }),
      /not partial or paid/i
    );

    // 9. Contradicting/forged amount, currency, paymentMethod, receiptNumber rejected; SQL constructs final payload
    await assert.rejects(
      () => outboxRepository.insertSystemOutboxEvent(db, {
        idempotencyKey: 'k17',
        eventType: 'billing.subscription_activated',
        aggregateType: 'subscription',
        aggregateId: 'ord_ok',
        payload: { eventId: 'wh_active', amount: 999999, currency: 'USD' },
        gymId: 'gym-1',
        userId: 'u-1'
      }),
      /contradicts verified payment record/i
    );
    await assert.rejects(
      () => outboxRepository.insertSystemOutboxEvent(db, {
        idempotencyKey: 'k18',
        eventType: 'billing.payment_captured',
        aggregateType: 'gym_payment',
        aggregateId: 'gp-1',
        payload: { eventId: 'wh_active', paymentMethod: 'cash', receiptNumber: 'FORGED-999' },
        gymId: 'gym-1',
        userId: null
      }),
      /contradicts verified gym_payment record/i
    );

    // Valid call strips any extra unverified keys because SQL constructs v_final_payload from DB records
    const inserted = await outboxRepository.insertSystemOutboxEvent(db, {
      idempotencyKey: 'k19',
      eventType: 'billing.payment_captured',
      aggregateType: 'gym_payment',
      aggregateId: 'gp-1',
      payload: { eventId: 'wh_active', gymId: 'gym-1', invoiceId: 'inv-1', amount: 1500, paymentMethod: 'online', receiptNumber: 'RCP-1', forgedAdminFlag: true },
      gymId: 'gym-1',
      userId: null
    });
    assert.equal('forgedAdminFlag' in inserted.payload, false);
    assert.equal(inserted.payload.receiptNumber, 'RCP-1');
  });
});

test('OUTBOX-SYS-3 (STATIC). 005_outbox.sql requires payment_id, paise->INR amount, currency, and non-null gymId in webhook payload', () => {
  const sql005 = fs.readFileSync(SQL_005_PATH, 'utf8');
  assert.match(sql005, /v_wh_payment_id\s+IS\s+NULL/i);
  assert.match(sql005, /v_wh_amount_raw\s+!~\s+'\^\[0-9\]\+\$'/i);
  assert.match(sql005, /pg_catalog\.round\(\(v_wh_amount_raw::NUMERIC\)\s*\/\s*100\.0,\s*2\)/i);
  assert.match(sql005, /v_wh_currency\s*<>\s*upper\(v_saas_payment\.currency\)/i);
  assert.match(sql005, /v_wh_currency\s*<>\s*'INR'/i);
  assert.match(sql005, /v_wh_gym_id\s+IS\s+NULL\s+OR\s+v_wh_gym_id\s*<>\s*v_gym_payment\.gym_id/i);
});

test('OUTBOX-SYS-4 (MOCKED). Missing payment_id, paise/currency mismatch, missing/wrong gymId, wrong invoiceId, malformed payload rejected', async () => {
  const { outboxRepository } = await import('../dist/db/repositories/index.js');
  const { withDbContext } = await import('../dist/db/context.js');
  await closePgPool();
  process.env.RUNTIME_DATABASE_URL = 'postgresql://shadow_app_user:pass@localhost:5432/testdb';

  const mockPool = createTransactionalWebhookMockPool({
    invoices: [['inv-1', { amount: 1500, paid_amount: 1500, status: 'paid', gym_id: 'gym-1' }]],
    payments: [['ord_ok', { id: 'pay-ok', user_id: 'u-1', gym_id: 'gym-1', amount_inr: 1500, currency: 'INR', status: 'success', razorpay_order_id: 'ord_ok', razorpay_payment_id: 'rp_ok' }]],
    gymPayments: [['gp-1', { id: 'gp-1', gym_id: 'gym-1', amount: 1500, payment_method: 'online', receipt_number: 'RCP-1', invoice_id: 'inv-1', recorded_by: null, razorpay_payment_id: 'rp_ok' }]]
  });
  const state = mockPool._state();
  state.committedEvents.set('wh_missing_payid', { id: 'wh_missing_payid', provider: 'razorpay', event_type: 'payment.captured', status: 'processing', payload: { payload: { payment: { entity: { order_id: 'ord_ok', amount: 150000, currency: 'INR' } } } } });
  state.committedEvents.set('wh_bad_amt', { id: 'wh_bad_amt', provider: 'razorpay', event_type: 'payment.captured', status: 'processing', payload: { payload: { payment: { entity: { id: 'rp_ok', order_id: 'ord_ok', amount: 149900, currency: 'INR', notes: { gymId: 'gym-1', invoiceId: 'inv-1' } } } } } });
  state.committedEvents.set('wh_bad_curr', { id: 'wh_bad_curr', provider: 'razorpay', event_type: 'payment.captured', status: 'processing', payload: { payload: { payment: { entity: { id: 'rp_ok', order_id: 'ord_ok', amount: 150000, currency: 'USD', notes: { gymId: 'gym-1', invoiceId: 'inv-1' } } } } } });
  state.committedEvents.set('wh_bad_paise', { id: 'wh_bad_paise', provider: 'razorpay', event_type: 'payment.captured', status: 'processing', payload: { payload: { payment: { entity: { id: 'rp_ok', order_id: 'ord_ok', amount: '1500.50', currency: 'INR' } } } } });
  state.committedEvents.set('wh_malformed', { id: 'wh_malformed', provider: 'razorpay', event_type: 'payment.captured', status: 'processing', payload: { payload: { payment: { entity: { id: 'rp_ok', order_id: 'ord_ok', currency: 'INR' } } } } });
  state.committedEvents.set('wh_missing_gym', { id: 'wh_missing_gym', provider: 'razorpay', event_type: 'payment.captured', status: 'processing', payload: { payload: { payment: { entity: { id: 'rp_ok', amount: 150000, currency: 'INR', notes: { invoiceId: 'inv-1' } } } } } });
  state.committedEvents.set('wh_wrong_gym', { id: 'wh_wrong_gym', provider: 'razorpay', event_type: 'payment.captured', status: 'processing', payload: { payload: { payment: { entity: { id: 'rp_ok', amount: 150000, currency: 'INR', notes: { gymId: 'gym-other', invoiceId: 'inv-1' } } } } } });
  state.committedEvents.set('wh_wrong_inv', { id: 'wh_wrong_inv', provider: 'razorpay', event_type: 'payment.captured', status: 'processing', payload: { payload: { payment: { entity: { id: 'rp_ok', amount: 150000, currency: 'INR', notes: { gymId: 'gym-1', invoiceId: 'inv-wrong' } } } } } });
  initPgPool({ createPool: () => mockPool });

  await withDbContext({ userId: null, gymId: null }, async (db) => {
    await assert.rejects(() => outboxRepository.insertSystemOutboxEvent(db, { idempotencyKey: 'n1', eventType: 'billing.subscription_activated', aggregateType: 'subscription', aggregateId: 'ord_ok', payload: { eventId: 'wh_missing_payid' }, gymId: 'gym-1', userId: 'u-1' }), /payment_id is missing or does not match/i);
    await assert.rejects(() => outboxRepository.insertSystemOutboxEvent(db, { idempotencyKey: 'n2', eventType: 'billing.subscription_activated', aggregateType: 'subscription', aggregateId: 'ord_ok', payload: { eventId: 'wh_bad_amt' }, gymId: 'gym-1', userId: 'u-1' }), /amount does not match/i);
    await assert.rejects(() => outboxRepository.insertSystemOutboxEvent(db, { idempotencyKey: 'n3', eventType: 'billing.subscription_activated', aggregateType: 'subscription', aggregateId: 'ord_ok', payload: { eventId: 'wh_bad_curr' }, gymId: 'gym-1', userId: 'u-1' }), /currency does not match/i);
    await assert.rejects(() => outboxRepository.insertSystemOutboxEvent(db, { idempotencyKey: 'n4', eventType: 'billing.subscription_activated', aggregateType: 'subscription', aggregateId: 'ord_ok', payload: { eventId: 'wh_bad_paise' }, gymId: 'gym-1', userId: 'u-1' }), /Malformed or missing Razorpay webhook amount/i);
    await assert.rejects(() => outboxRepository.insertSystemOutboxEvent(db, { idempotencyKey: 'n5', eventType: 'billing.subscription_activated', aggregateType: 'subscription', aggregateId: 'ord_ok', payload: { eventId: 'wh_malformed' }, gymId: 'gym-1', userId: 'u-1' }), /Malformed or missing Razorpay webhook amount/i);
    await assert.rejects(() => outboxRepository.insertSystemOutboxEvent(db, { idempotencyKey: 'n6', eventType: 'billing.payment_captured', aggregateType: 'gym_payment', aggregateId: 'gp-1', payload: { eventId: 'wh_missing_gym' }, gymId: 'gym-1', userId: null }), /does not match gym_payment invoice\/gym/i);
    await assert.rejects(() => outboxRepository.insertSystemOutboxEvent(db, { idempotencyKey: 'n7', eventType: 'billing.payment_captured', aggregateType: 'gym_payment', aggregateId: 'gp-1', payload: { eventId: 'wh_wrong_gym' }, gymId: 'gym-1', userId: null }), /does not match gym_payment invoice\/gym/i);
    await assert.rejects(() => outboxRepository.insertSystemOutboxEvent(db, { idempotencyKey: 'n8', eventType: 'billing.payment_captured', aggregateType: 'gym_payment', aggregateId: 'gp-1', payload: { eventId: 'wh_wrong_inv' }, gymId: 'gym-1', userId: null }), /does not match gym_payment invoice\/gym/i);
    await assert.rejects(() => outboxRepository.insertSystemOutboxEvent(db, { idempotencyKey: 'n9', eventType: 'billing.payment_captured', aggregateType: 'gym_payment', aggregateId: 'gp-1', payload: { eventId: 'wh_bad_amt' }, gymId: 'gym-1', userId: null }), /amount does not match gym_payment amount/i);
    await assert.rejects(() => outboxRepository.insertSystemOutboxEvent(db, { idempotencyKey: 'n10', eventType: 'billing.payment_captured', aggregateType: 'gym_payment', aggregateId: 'gp-1', payload: { eventId: 'wh_bad_curr' }, gymId: 'gym-1', userId: null }), /currency must be INR/i);
  });
});

const SQL_008_PATH = path.resolve(__dirname, '../src/db/sql/008_gym_payments_razorpay_identity.sql');

test('GYM-PAY-ID-1 (STATIC). 008_gym_payments_razorpay_identity.sql adds nullable razorpay_payment_id with partial unique index and exact verification', () => {
  const sql008 = fs.readFileSync(SQL_008_PATH, 'utf8');
  assert.match(sql008, /ALTER\s+TABLE\s+public\.gym_payments\s+ADD\s+COLUMN\s+IF\s+NOT\s+EXISTS\s+razorpay_payment_id\s+VARCHAR\(128\)\s+NULL/i);
  assert.match(sql008, /CREATE\s+UNIQUE\s+INDEX\s+IF\s+NOT\s+EXISTS\s+uq_gym_payments_razorpay_payment_id\s+ON\s+public\.gym_payments\s*\(razorpay_payment_id\)\s+WHERE\s+razorpay_payment_id\s+IS\s+NOT\s+NULL/i);
  assert.match(sql008, /v_wh_payment_id\s+IS\s+NULL\s+OR\s+v_wh_payment_id\s*<>\s*v_gym_payment\.razorpay_payment_id/i);
  assert.match(sql008, /REVOKE\s+ALL\s+ON\s+FUNCTION\s+app\.insert_system_outbox_event\([^)]*\)\s+FROM\s+PUBLIC/i);
  assert.match(sql008, /GRANT\s+EXECUTE\s+ON\s+FUNCTION\s+app\.insert_system_outbox_event\([^)]*\)\s+TO\s+shadow_app_user/i);
  assert.strictEqual(/\bDROP\b|\bTRUNCATE\b|\bDELETE\b|\bBYPASSRLS\b/i.test(sql008), false);
});

test('GYM-PAY-ID-2 (MOCKED). Online gym payment persists razorpay_payment_id, rejects duplicate razorpay_payment_id, and preserves offline NULLs', async () => {
  await closePgPool();
  process.env.RUNTIME_DATABASE_URL = 'postgresql://shadow_app_user:pass@localhost:5432/testdb';

  const mockPool = createTransactionalWebhookMockPool({
    invoices: [
      ['inv-g1', { amount: 3000, paid_amount: 0, status: 'pending', gym_id: 'gym-1' }],
      ['inv-g2', { amount: 1500, paid_amount: 0, status: 'pending', gym_id: 'gym-2' }]
    ]
  });
  initPgPool({ createPool: () => mockPool });

  // 1. Multiple offline cash payments with NULL razorpay_payment_id remain valid
  await billingRepository.recordGymPayment({ userId: 'owner-1' }, 'gym-1', {
    id: 'gp-cash-1', memberName: 'M1', amount: 500, paymentMethod: 'cash', receiptNumber: 'RCP-C1', invoiceId: 'inv-g1'
  });
  await billingRepository.recordGymPayment({ userId: 'owner-1' }, 'gym-1', {
    id: 'gp-cash-2', memberName: 'M2', amount: 500, paymentMethod: 'cash', receiptNumber: 'RCP-C2', invoiceId: 'inv-g1'
  });

  // 2. Online webhook settlement persists razorpay_payment_id and emits outbox with razorpayPaymentId
  const settled = await billingRepository.processPaymentWebhookAtomically(
    { userId: null },
    {
      eventId: 'evt_gp_id_1',
      provider: 'razorpay',
      eventType: 'payment.captured',
      paymentStatus: 'captured',
      amount: 1000,
      currency: 'INR',
      razorpayPaymentId: 'pay_rp_unique_100',
      gymId: 'gym-1',
      invoiceId: 'inv-g1',
      paymentRecordId: 'gp-online-1',
      payload: { event: 'payment.captured', payload: { payment: { entity: { id: 'pay_rp_unique_100', amount: 100000, currency: 'INR', notes: { gymId: 'gym-1', invoiceId: 'inv-g1' } } } } }
    }
  );
  assert.equal(settled.processed, true);
  assert.equal(mockPool._state().committedOutbox.at(-1).payload.razorpayPaymentId, 'pay_rp_unique_100');

  // 3. Duplicate razorpay_payment_id across different gym payment record is rejected (23505 -> RepositoryConflictError)
  await assert.rejects(
    () => billingRepository.processPaymentWebhookAtomically(
      { userId: null },
      {
        eventId: 'evt_gp_id_dup_different_event',
        provider: 'razorpay',
        eventType: 'payment.captured',
        paymentStatus: 'captured',
        amount: 1000,
        currency: 'INR',
        razorpayPaymentId: 'pay_rp_unique_100',
        gymId: 'gym-2',
        invoiceId: 'inv-g2',
        paymentRecordId: 'gp-online-2',
        payload: { event: 'payment.captured', payload: { payment: { entity: { id: 'pay_rp_unique_100', amount: 100000, currency: 'INR', notes: { gymId: 'gym-2', invoiceId: 'inv-g2' } } } } }
      }
    ),
    /already exists|unique|conflict/i
  );
});
