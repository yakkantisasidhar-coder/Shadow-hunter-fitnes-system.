// server/src/outbox/outboxConsumers.ts
// Task 4 Step 5 — Extensible event consumer registry.
//
// DESIGN:
//   - Each registered consumer receives one OutboxEventRow at a time.
//   - Consumers MUST be idempotent (at-least-once delivery semantics).
//   - Consumers MUST NOT mutate the payload or perform write operations outside
//     their own domain (no cross-domain side effects inside a consumer).
//   - Consumers MUST NOT throw synchronously; return a resolved/rejected Promise.
//   - DO NOT activate live WhatsApp dispatch, real email sending, or payment changes.

import { OutboxEventRow, OutboxEventType } from '../db/repositories/outboxRepository.js';
import { whatsappRepository } from '../db/repositories/whatsappRepository.js';
import { getActiveBackend, _getPoolForWorker } from '../db/pg.js';
import { dispatchMetaWhatsAppMessage } from '../routes/whatsapp.js';
import { outboxReceipts } from './outboxReceipts.js';

// ----------------------------------------------------------------
// Consumer contract
// ----------------------------------------------------------------

export interface ConsumerContext {
  workerId: string;
  attempt: number;
}

/**
 * A consumer function receives a validated outbox event and processes it.
 * Must return a Promise. If it rejects, the worker will retry the event.
 */
export type EventConsumer = (
  event: OutboxEventRow,
  ctx: ConsumerContext
) => Promise<void>;

// ----------------------------------------------------------------
// Consumer registry
// ----------------------------------------------------------------

/** Map from event_type → list of consumer functions (fan-out). */
const consumers = new Map<string, EventConsumer[]>();

/**
 * Registers a consumer for a given event type.
 * Multiple consumers for the same type are called sequentially in registration order.
 * Duplicate registration (same function reference + same type) is silently allowed —
 * callers should avoid it.
 */
export function registerConsumer(eventType: OutboxEventType, consumer: EventConsumer): void {
  const list = consumers.get(eventType) ?? [];
  list.push(consumer);
  consumers.set(eventType, list);
}

/**
 * Returns the registered consumer list for a given event type.
 * Returns an empty array if no consumers are registered (event will be completed
 * by the worker without any side effects — acts as a no-op consumer).
 */
export function getConsumers(eventType: string): EventConsumer[] {
  return consumers.get(eventType) ?? [];
}

/**
 * Dispatches an outbox event to all registered consumers sequentially.
 * Returns the first error encountered; callers decide retry/dead-letter strategy.
 */
export async function dispatchEvent(
  event: OutboxEventRow,
  ctx: ConsumerContext
): Promise<void> {
  const list = getConsumers(event.event_type);

  if (list.length === 0) {
    // No consumers: log and complete — prevents events from being stuck
    console.info(
      `[OUTBOX] No consumers registered for event_type='${event.event_type}' id='${event.id}'. Completing as no-op.`
    );
    return;
  }

  for (const consumer of list) {
    await consumer(event, ctx);
  }
}

// ----------------------------------------------------------------
// Built-in stub consumers (safe, no live I/O)
// ----------------------------------------------------------------

/**
 * Real WhatsApp Meta Cloud API consumer — strict per-gym credentials, consent recheck,
 * consumer receipt deduplication, and permanent vs transient failure classification.
 */
async function handleWhatsAppOutboxEvent(
  event: OutboxEventRow,
  ctx: ConsumerContext,
  mode: 'message' | 'template'
): Promise<void> {
  if (getActiveBackend() !== 'postgres') {
    throw new Error('WhatsApp outbox consumer requires DB_BACKEND=postgres.');
  }

  const payload = (event.payload || {}) as Record<string, unknown>;
  const gymId = event.gym_id?.trim();
  const payloadGymId = typeof payload.gymId === 'string' ? payload.gymId.trim() : undefined;

  if (!gymId || (payloadGymId && payloadGymId !== gymId)) {
    throw new Error('WhatsApp outbox event rejected: missing or mismatched gym_id.');
  }

  const messageId = typeof payload.messageId === 'string' ? payload.messageId.trim() : '';
  const memberId = typeof payload.memberId === 'string' ? payload.memberId.trim() : '';
  const recipientPhone = typeof payload.recipientPhone === 'string' ? payload.recipientPhone.trim() : '';
  const templateName = typeof payload.templateName === 'string' ? payload.templateName.trim() : '';
  const messageText = typeof payload.messageText === 'string' ? payload.messageText : '';

  if (memberId) {
    const consented = await whatsappRepository.isMemberConsentedForDispatch(gymId, memberId);
    if (!consented) {
      if (messageId) {
        await whatsappRepository.updateMessageLogDispatchResult(gymId, messageId, {
          status: 'failed',
          failureReason: 'Member opted out or lacks explicit WhatsApp consent.'
        });
      }
      return; // Permanent policy block — do not retry
    }
  }

  if (!recipientPhone) {
    if (messageId) {
      await whatsappRepository.updateMessageLogDispatchResult(gymId, messageId, {
        status: 'failed',
        failureReason: 'Recipient phone number is missing from outbox payload.'
      });
    }
    return; // Permanent payload error
  }

  const pool = _getPoolForWorker();
  const consumerName = mode === 'template' ? 'whatsapp.send_template' : 'whatsapp.send_message';
  if (pool) {
    // Check permanent receipt BEFORE Meta API call (never claim before dispatch, avoiding crash-drop window)
    const alreadyDispatched = await outboxReceipts.isReceiptRecorded(pool, consumerName, event.id);
    if (alreadyDispatched) {
      return; // Already dispatched & recorded by a prior worker attempt
    }
  }

  const result = await dispatchMetaWhatsAppMessage(
    gymId,
    recipientPhone,
    mode === 'template' && templateName
      ? { type: 'template', templateName }
      : { type: 'text', text: messageText }
  );

  if (result.success) {
    if (messageId) {
      await whatsappRepository.updateMessageLogDispatchResult(gymId, messageId, {
        status: 'submitted',
        providerMessageId: result.messageId ?? null
      });
    }
    if (pool) {
      await outboxReceipts.claimReceipt(pool, consumerName, event, ctx.workerId, {
        providerMessageId: result.messageId ?? null,
        submittedAt: new Date().toISOString()
      });
    }
    return;
  }

  if (result.permanent) {
    if (messageId) {
      await whatsappRepository.updateMessageLogDispatchResult(gymId, messageId, {
        status: 'failed',
        failureReason: result.failureReason || 'Permanent WhatsApp dispatch failure'
      });
    }
    if (pool) {
      await outboxReceipts.claimReceipt(pool, consumerName, event, ctx.workerId, {
        permanentFailure: true,
        failureReason: result.failureReason || 'Permanent WhatsApp dispatch failure'
      });
    }
    return; // Terminal failure — log marked failed, receipt recorded, do not retry endlessly
  }

  // Transient failure (429 / 5xx / network): no receipt recorded so outboxWorker retries safely
  throw new Error(result.failureReason || 'Transient WhatsApp dispatch failure');
}

registerConsumer('whatsapp.send_message', async (event, ctx) => {
  await handleWhatsAppOutboxEvent(event, ctx, 'message');
});

registerConsumer('whatsapp.send_template', async (event, ctx) => {
  await handleWhatsAppOutboxEvent(event, ctx, 'template');
});

/**
 * Notification stubs — no real push/email is sent.
 */
registerConsumer('notification.push', async (event, ctx) => {
  const userId = event.user_id ?? '(none)';
  console.info(
    `[OUTBOX/NOTIF] STUB: would push notification to user='${userId}' worker='${ctx.workerId}' attempt=${ctx.attempt}.`
  );
});

registerConsumer('notification.email', async (event, ctx) => {
  const userId = event.user_id ?? '(none)';
  // Never log email addresses or personal information
  console.info(
    `[OUTBOX/EMAIL] STUB: would send email notification to user='${userId}' worker='${ctx.workerId}' attempt=${ctx.attempt}.`
  );
});

/**
 * Billing event stubs — no payment provider calls.
 */
registerConsumer('billing.subscription_activated', async (event, ctx) => {
  const gymId = event.gym_id ?? '(none)';
  console.info(`[OUTBOX/BILLING] STUB: subscription_activated gym='${gymId}' attempt=${ctx.attempt}.`);
});

registerConsumer('billing.payment_captured', async (event, ctx) => {
  const gymId = event.gym_id ?? '(none)';
  // Never log payment amounts, card details, or provider transaction IDs in plaintext
  console.info(`[OUTBOX/BILLING] STUB: payment_captured gym='${gymId}' attempt=${ctx.attempt}.`);
});

registerConsumer('billing.invoice_overdue', async (event, ctx) => {
  const gymId = event.gym_id ?? '(none)';
  console.info(`[OUTBOX/BILLING] STUB: invoice_overdue gym='${gymId}' attempt=${ctx.attempt}.`);
});

/**
 * Gym event stubs.
 */
registerConsumer('gym.join_request_submitted', async (event, ctx) => {
  const gymId = event.gym_id ?? '(none)';
  console.info(`[OUTBOX/GYM] STUB: join_request_submitted gym='${gymId}' attempt=${ctx.attempt}.`);
});

registerConsumer('gym.member_joined', async (event, ctx) => {
  const gymId = event.gym_id ?? '(none)';
  console.info(`[OUTBOX/GYM] STUB: member_joined gym='${gymId}' attempt=${ctx.attempt}.`);
});

registerConsumer('gym.member_expired', async (event, ctx) => {
  const gymId = event.gym_id ?? '(none)';
  console.info(`[OUTBOX/GYM] STUB: member_expired gym='${gymId}' attempt=${ctx.attempt}.`);
});

/**
 * Booking event stubs.
 */
registerConsumer('booking.class_confirmed', async (event, ctx) => {
  const userId = event.user_id ?? '(none)';
  console.info(`[OUTBOX/BOOKING] STUB: class_confirmed user='${userId}' attempt=${ctx.attempt}.`);
});

registerConsumer('booking.class_cancelled', async (event, ctx) => {
  const userId = event.user_id ?? '(none)';
  console.info(`[OUTBOX/BOOKING] STUB: class_cancelled user='${userId}' attempt=${ctx.attempt}.`);
});

/**
 * Attendance event stub.
 */
registerConsumer('attendance.recorded', async (event, ctx) => {
  const gymId = event.gym_id ?? '(none)';
  console.info(`[OUTBOX/ATTENDANCE] STUB: attendance.recorded gym='${gymId}' attempt=${ctx.attempt}.`);
});
