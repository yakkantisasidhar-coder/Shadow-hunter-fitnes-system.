// server/src/outbox/outboxReceipts.ts
// Task 4 Step 5: Durable Consumer Idempotency & Crash Recovery
//
// CRASH-RECOVERY GUARANTEES:
//   1. PostgreSQL Side-Effect Atomicity:
//      - `executeTransactional` co-locates `app.claim_consumer_receipt` and the business
//        side-effect inside the SAME transaction (`BEGIN ... COMMIT`).
//      - If a worker crashes before `COMMIT`, PostgreSQL automatically aborts the transaction.
//        Neither an uncommitted receipt nor a partial business mutation persists.
//      - When retried, receipt claiming and the business operation both run afresh.
//      - On duplicate redelivery after commit, receipt claiming returns `claimed: false`,
//        and the business side-effect is safely skipped.
//
//   2. External Side-Effect Reliability:
//      - `executeExternalDelivery` uses a deterministic, stable idempotency key:
//        `ext-${consumerName}-${event.id}`.
//      - A receipt is durably recorded ONLY AFTER the external provider acknowledges success.
//      - If an external call fails or the worker crashes mid-flight, no permanent receipt is left.
//      - On retry, the exact same stable idempotency key is passed to the provider, allowing
//        provider-side deduplication to prevent duplicate real-world effects.
//      - At-least-once delivery semantics (not false exactly-once).

import { OutboxEventRow } from '../db/repositories/outboxRepository.js';

export interface DbQueryable {
  query: (sql: string, params?: unknown[]) => Promise<{ rows: any[]; rowCount: number | null }>;
}

export interface ExternalDispatchContext {
  idempotencyKey: string;
}

export interface ExternalDeliveryResult<T = unknown> {
  executed: boolean;
  duplicate: boolean;
  result?: T;
}

export interface TransactionalConsumerResult<T = unknown> {
  executed: boolean;
  duplicate: boolean;
  result?: T;
}

export const outboxReceipts = {
  /**
   * Generates a stable, deterministic idempotency key for an event and consumer.
   */
  getStableIdempotencyKey(consumerName: string, eventId: string): string {
    return `ext-${consumerName.trim()}-${eventId.trim()}`;
  },

  /**
   * Atomically claims a consumer receipt on a queryable database client.
   * Returns `true` if this is the first time the consumer is processing this event.
   * Returns `false` if the receipt already exists (duplicate redelivery).
   */
  async claimReceipt(
    db: DbQueryable,
    consumerName: string,
    event: OutboxEventRow,
    workerId: string,
    metadata: Record<string, unknown> = {}
  ): Promise<boolean> {
    const receiptId = `rcpt-${globalThis.crypto.randomUUID()}`;
    const res = await db.query(
      `SELECT app.claim_consumer_receipt($1, $2, $3, $4, $5, $6, $7::jsonb) AS claimed`,
      [
        receiptId,
        consumerName,
        event.id,
        event.event_type,
        event.gym_id ?? null,
        workerId,
        JSON.stringify(metadata)
      ]
    );
    return Boolean(res.rows[0]?.claimed);
  },

  /**
   * Releases an unconfirmed consumer receipt on side-effect failure
   * so that subsequent retry attempts are not blocked.
   */
  async releaseReceipt(
    db: DbQueryable,
    consumerName: string,
    eventId: string
  ): Promise<void> {
    await db.query(
      `SELECT app.release_consumer_receipt($1, $2)`,
      [consumerName, eventId]
    );
  },

  /**
   * Checks whether a receipt has already been permanently recorded.
   */
  async isReceiptRecorded(
    db: DbQueryable,
    consumerName: string,
    eventId: string
  ): Promise<boolean> {
    const res = await db.query(
      `SELECT 1 FROM public.outbox_consumer_receipts
       WHERE consumer_name = $1 AND event_id = $2
       LIMIT 1`,
      [consumerName, eventId]
    );
    return res.rows.length > 0;
  },

  /**
   * Executes a PostgreSQL consumer side effect within an ATOMIC transaction co-located with receipt claiming.
   *
   * Transaction boundaries:
   *   1. BEGIN
   *   2. SELECT app.claim_consumer_receipt(...)
   *   3. If !claimed: ROLLBACK and return { executed: false, duplicate: true }
   *   4. Execute fn(client)
   *   5. COMMIT
   *
   * Crash Recovery:
   *   - A crash anywhere before COMMIT rolls back both the receipt and the side-effect.
   *   - A retry can re-claim and re-execute cleanly.
   *   - A redelivery after COMMIT is blocked by the committed unique receipt.
   */
  async executeTransactional<T>(
    client: DbQueryable,
    consumerName: string,
    event: OutboxEventRow,
    workerId: string,
    fn: (txClient: DbQueryable) => Promise<T>
  ): Promise<TransactionalConsumerResult<T>> {
    await client.query('BEGIN');
    try {
      const receiptId = `rcpt-${globalThis.crypto.randomUUID()}`;
      const res = await client.query(
        `SELECT app.claim_consumer_receipt($1, $2, $3, $4, $5, $6, $7::jsonb) AS claimed`,
        [
          receiptId,
          consumerName,
          event.id,
          event.event_type,
          event.gym_id ?? null,
          workerId,
          JSON.stringify({ type: 'transactional_pg', startedAt: new Date().toISOString() })
        ]
      );
      const claimed = Boolean(res.rows[0]?.claimed);

      if (!claimed) {
        // Redelivery of already-committed event: abort transaction without repeating side effect
        await client.query('ROLLBACK');
        return { executed: false, duplicate: true };
      }

      // Execute PostgreSQL business side-effect on the exact same transaction client
      const result = await fn(client);

      // Commit receipt and side effect together
      await client.query('COMMIT');
      return { executed: true, duplicate: false, result };
    } catch (err) {
      try {
        await client.query('ROLLBACK');
      } catch {
        // Ignore rollback errors in failure path
      }
      throw err;
    }
  },

  /**
   * Safely executes an external side effect (email, WhatsApp stub, push notification, payment gateway)
   * with durable idempotency key tracking and provider response validation.
   *
   * Guarantees:
   *   1. Uses a deterministic, stable idempotency key (`ext-${consumerName}-${event.id}`).
   *   2. Checks if receipt was already recorded before making network calls.
   *   3. Calls `dispatchFn({ idempotencyKey })`.
   *   4. Marks receipt permanently recorded ONLY AFTER provider returns success.
   *   5. Never marks delivered before receiving provider response.
   *   6. On retry, passes the EXACT SAME idempotency key so the provider can deduplicate.
   */
  async executeExternalDelivery<T>(
    db: DbQueryable,
    consumerName: string,
    event: OutboxEventRow,
    workerId: string,
    dispatchFn: (ctx: ExternalDispatchContext) => Promise<T>
  ): Promise<ExternalDeliveryResult<T>> {
    const idempotencyKey = outboxReceipts.getStableIdempotencyKey(consumerName, event.id);

    // 1. Check if already permanently recorded (e.g. from previous successful delivery)
    const alreadyProcessed = await outboxReceipts.isReceiptRecorded(db, consumerName, event.id);
    if (alreadyProcessed) {
      return { executed: false, duplicate: true };
    }

    // 2. Perform external call with stable idempotency key
    //    If this throws (network error, 500, crash), no receipt is recorded.
    const result = await dispatchFn({ idempotencyKey });

    // 3. Durably record receipt ONLY after successful provider response
    await outboxReceipts.claimReceipt(db, consumerName, event, workerId, {
      idempotencyKey,
      deliveredAt: new Date().toISOString()
    });

    return { executed: true, duplicate: false, result };
  }
};
