// server/src/db/repositories/outboxRepository.ts
// Task 4 Step 5 — Transactional Outbox: event insertion repository.
//
// SECURITY RULES:
//   1. All writes use parameterized SQL — no string interpolation.
//   2. insertOutboxEvent() MUST be called inside the SAME withDbContext transaction
//      as the corresponding business operation so that both commit or roll back atomically.
//   3. Payloads MUST NOT contain secrets (tokens, password hashes, Razorpay keys, etc.).
//   4. ScopedDbClient is accepted as a parameter so callers share the transaction client.

import { ScopedDbClient } from '../context.js';
import { RepositoryConflictError } from './repoUtils.js';

// ----------------------------------------------------------------
// Types
// ----------------------------------------------------------------

export type OutboxEventStatus =
  | 'pending'
  | 'processing'
  | 'completed'
  | 'retry'
  | 'dead_letter';

/** Allowed event types — extend as new domain events are added. */
export type OutboxEventType =
  | 'whatsapp.send_message'
  | 'whatsapp.send_template'
  | 'notification.push'
  | 'notification.email'
  | 'billing.subscription_activated'
  | 'billing.payment_captured'
  | 'billing.invoice_overdue'
  | 'gym.member_joined'
  | 'gym.join_request_submitted'
  | 'gym.member_expired'
  | 'booking.class_confirmed'
  | 'booking.class_cancelled'
  | 'attendance.recorded';

export interface OutboxEventRow {
  id: string;
  idempotency_key: string;
  event_type: string;
  aggregate_type: string | null;
  aggregate_id: string | null;
  payload: Record<string, unknown>;
  gym_id: string | null;
  user_id: string | null;
  status: OutboxEventStatus;
  created_at: string;
  processing_started_at: string | null;
  completed_at: string | null;
  next_retry_at: string | null;
  attempt_count: number;
  max_attempts: number;
  last_error: string | null;
  lease_owner: string | null;
  lease_expires_at: string | null;
  is_dead_letter: boolean;
}

export interface InsertOutboxEventInput {
  id?: string;
  idempotencyKey: string;
  eventType: OutboxEventType;
  aggregateType?: string | null;
  aggregateId?: string | null;
  /** Sanitized payload — MUST NOT contain secrets. */
  payload: Record<string, unknown>;
  gymId?: string | null;
  userId?: string | null;
  maxAttempts?: number;
}

// ----------------------------------------------------------------
// Validation helpers
// ----------------------------------------------------------------

const ALLOWED_EVENT_TYPES = new Set<string>([
  'whatsapp.send_message',
  'whatsapp.send_template',
  'notification.push',
  'notification.email',
  'billing.subscription_activated',
  'billing.payment_captured',
  'billing.invoice_overdue',
  'gym.member_joined',
  'gym.join_request_submitted',
  'gym.member_expired',
  'booking.class_confirmed',
  'booking.class_cancelled',
  'attendance.recorded',
]);

function validateEventType(type: string): void {
  if (!ALLOWED_EVENT_TYPES.has(type)) {
    throw new Error(`Unknown outbox event type: '${type}'. Register it in outboxRepository.ts first.`);
  }
}

function validatePayload(payload: unknown): Record<string, unknown> {
  if (payload === null || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new Error('Outbox event payload must be a plain object.');
  }
  return payload as Record<string, unknown>;
}

function sanitizeIdempotencyKey(key: string): string {
  const trimmed = key.trim();
  if (!trimmed || trimmed.length > 256) {
    throw new Error('idempotencyKey must be a non-empty string of at most 256 characters.');
  }
  return trimmed;
}

// ----------------------------------------------------------------
// outboxRepository — transactional insertion only.
// Worker operations use the SECURITY DEFINER SQL functions directly.
// ----------------------------------------------------------------

export const outboxRepository = {
  /**
   * Inserts an outbox event record using the provided scoped DB client.
   *
   * MUST be called inside the SAME withDbContext() callback as the business
   * operation it represents. This guarantees atomicity: if the business
   * transaction rolls back, the outbox event rolls back too.
   *
   * On duplicate idempotency_key + event_type, throws RepositoryConflictError
   * instead of inserting a second record.
   *
   * @param db       The scoped DB client from the enclosing withDbContext() call.
   * @param input    Event details. `payload` MUST NOT contain secrets.
   */
  async insertOutboxEvent(
    db: ScopedDbClient,
    input: InsertOutboxEventInput
  ): Promise<OutboxEventRow> {
    validateEventType(input.eventType);
    const payload = validatePayload(input.payload);
    const idempotencyKey = sanitizeIdempotencyKey(input.idempotencyKey);
    const id = input.id?.trim() || globalThis.crypto.randomUUID();
    const maxAttempts = Math.min(Math.max(1, input.maxAttempts ?? 5), 20);

    try {
      const res = await db.query<OutboxEventRow>(
        `INSERT INTO public.outbox_events (
           id, idempotency_key, event_type,
           aggregate_type, aggregate_id,
           payload, gym_id, user_id,
           status, max_attempts
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'pending', $9)
         RETURNING *`,
        [
          id,
          idempotencyKey,
          input.eventType,
          input.aggregateType ?? null,
          input.aggregateId   ?? null,
          JSON.stringify(payload),
          input.gymId   ?? null,
          input.userId  ?? null,
          maxAttempts,
        ]
      );
      return res.rows[0];
    } catch (err: any) {
      // PostgreSQL unique violation on (event_type, idempotency_key)
      if (err?.code === '23505') {
        throw new RepositoryConflictError(
          `Outbox event with idempotency_key '${idempotencyKey}' already exists for type '${input.eventType}'.`,
          '23505'
        );
      }
      throw err;
    }
  },

  /**
   * Inserts an outbox event for verified system/webhook flows (e.g. unauthenticated
   * Razorpay webhooks where `app.current_user_id()` is NULL) via the narrowly scoped
   * `app.insert_system_outbox_event(...)` SECURITY DEFINER helper.
   */
  async insertSystemOutboxEvent(
    db: ScopedDbClient,
    input: InsertOutboxEventInput
  ): Promise<OutboxEventRow | null> {
    validateEventType(input.eventType);
    if (
      input.eventType !== 'billing.payment_captured' &&
      input.eventType !== 'billing.subscription_activated'
    ) {
      throw new Error(
        `Event type '${input.eventType}' is not permitted in insertSystemOutboxEvent.`
      );
    }
    const payload = validatePayload(input.payload);
    const idempotencyKey = sanitizeIdempotencyKey(input.idempotencyKey);
    const id = input.id?.trim() || globalThis.crypto.randomUUID();
    const maxAttempts = Math.min(Math.max(1, input.maxAttempts ?? 5), 20);

    try {
      const res = await db.query<OutboxEventRow>(
        `SELECT * FROM app.insert_system_outbox_event(
           $1, $2, $3, $4, $5, $6::jsonb, $7, $8, $9::smallint
         )`,
        [
          id,
          idempotencyKey,
          input.eventType,
          input.aggregateType ?? null,
          input.aggregateId ?? null,
          JSON.stringify(payload),
          input.gymId ?? null,
          input.userId ?? null,
          maxAttempts
        ]
      );
      return res.rows[0] ?? null;
    } catch (err: any) {
      if (err?.code === '23505') {
        throw new RepositoryConflictError(
          `Outbox event with idempotency_key '${idempotencyKey}' already exists for type '${input.eventType}'.`,
          '23505'
        );
      }
      throw err;
    }
  },

  /**
   * Convenience read — list recent outbox events for monitoring/audit.
   * Uses the provided scoped DB client (caller supplies withDbContext).
   * Does not expose lease_owner to callers (stripped).
   */
  async listRecentEvents(
    db: ScopedDbClient,
    opts: { status?: OutboxEventStatus; limit?: number } = {}
  ): Promise<Omit<OutboxEventRow, 'lease_owner'>[]> {
    const limit = Math.min(Math.max(1, opts.limit ?? 50), 200);
    const params: unknown[] = [limit];
    let where = '';
    if (opts.status) {
      params.unshift(opts.status);
      where = `WHERE status = $1`;
      // limit is now $2
      params[1] = limit;
      params.length = 2;
    }
    const res = await db.query<OutboxEventRow>(
      `SELECT id, idempotency_key, event_type, aggregate_type, aggregate_id,
              payload, gym_id, user_id, status, created_at,
              processing_started_at, completed_at, next_retry_at,
              attempt_count, max_attempts, last_error, lease_expires_at, is_dead_letter
         FROM public.outbox_events
         ${where}
         ORDER BY created_at DESC
         LIMIT $${params.length}`,
      params
    );
    return res.rows as Omit<OutboxEventRow, 'lease_owner'>[];
  },
};
