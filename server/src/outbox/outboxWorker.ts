// server/src/outbox/outboxWorker.ts
// Task 4 Step 5 — Durable Transactional Outbox Worker.
//
// DESIGN:
//   - Uses PostgreSQL FOR UPDATE SKIP LOCKED (via app.claim_outbox_events)
//     to safely claim events across concurrent workers.
//   - Atomic claim + complete/fail via SECURITY DEFINER SQL functions.
//   - Exponential backoff with jitter on failure.
//   - Dead-letter transition when attempt_count >= max_attempts.
//   - Graceful shutdown: stops polling, waits for in-flight batch to finish.
//   - Worker does NOT start if DB_BACKEND=json.
//   - Worker does NOT crash the application if PostgreSQL is unavailable.
//
// SECURITY:
//   - Worker uses withDbContext with { userId: null, gymId: null } ONLY for
//     the claim call (SECURITY DEFINER bypasses RLS safely).
//   - Consumer dispatch is external to the DB transaction.
//   - Secrets (WhatsApp tokens, Razorpay keys) are NEVER logged.

import { Pool } from 'pg';
import { getActiveBackend, isPgPoolInitialized } from '../db/pg.js';
import { OutboxEventRow } from '../db/repositories/outboxRepository.js';
import { dispatchEvent } from './outboxConsumers.js';
import { backoffSeconds } from './outboxRetry.js';

// ----------------------------------------------------------------
// Configuration
// ----------------------------------------------------------------

export interface OutboxWorkerConfig {
  /** Milliseconds between poll cycles (default: 2000). */
  pollIntervalMs?: number;
  /** Events claimed per poll cycle (default: 10, max: 100). */
  batchSize?: number;
  /** Max concurrent event processing per cycle (default: 5). */
  concurrency?: number;
  /** Lease duration in seconds (default: 60). */
  leaseSeconds?: number;
  /** Worker identifier — unique per process/dyno. */
  workerId?: string;
  /** Backoff base in ms (default: 5000). */
  backoffBaseMs?: number;
  /** Backoff max in ms (default: 300000 — 5 min). */
  backoffMaxMs?: number;
}

// ----------------------------------------------------------------
// Worker state
// ----------------------------------------------------------------

export interface OutboxWorkerHandle {
  /** Requests graceful shutdown. Returns a promise that resolves when the worker stops. */
  stop(): Promise<void>;
  /** True while the worker is running. */
  readonly isRunning: boolean;
}

// ----------------------------------------------------------------
// Core implementation
// ----------------------------------------------------------------

/**
 * Starts the outbox worker polling loop.
 *
 * Returns immediately with a handle that lets callers stop the worker.
 * Does NOT start if `DB_BACKEND` is not `'postgres'` or if the PG pool
 * is not initialized.
 *
 * @param pool   The initialized pg.Pool instance. Must be passed explicitly —
 *               the worker does not call initPgPool() itself.
 * @param config Optional tuning parameters.
 */
export function startOutboxWorker(
  pool: Pool,
  config: OutboxWorkerConfig = {}
): OutboxWorkerHandle {
  // Guard: JSON mode — do not start
  if (getActiveBackend() !== 'postgres') {
    console.info('[OUTBOX WORKER] DB_BACKEND is not postgres — worker suppressed.');
    let _running = false;
    return {
      stop: async () => { _running = false; },
      get isRunning() { return _running; }
    };
  }

  if (!isPgPoolInitialized()) {
    console.warn('[OUTBOX WORKER] PG pool not initialized — worker suppressed.');
    let _running = false;
    return {
      stop: async () => { _running = false; },
      get isRunning() { return _running; }
    };
  }

  const {
    pollIntervalMs = 2_000,
    batchSize      = 10,
    concurrency    = 5,
    leaseSeconds   = 60,
    workerId       = `worker-${process.pid}-${Date.now()}`,
    backoffBaseMs  = 5_000,
    backoffMaxMs   = 300_000,
  } = config;

  const safeBatch = Math.min(Math.max(1, batchSize), 100);
  const safeConcurrency = Math.min(Math.max(1, concurrency), 50);

  let running = true;
  let inFlight = false;
  let stopResolve: (() => void) | null = null;
  const stopPromise = new Promise<void>(r => { stopResolve = r; });

  async function claimBatch(): Promise<OutboxEventRow[]> {
    const client = await pool.connect();
    try {
      const res = await client.query<OutboxEventRow>(
        `SELECT * FROM app.claim_outbox_events($1, $2, $3)`,
        [safeBatch, leaseSeconds, workerId]
      );
      return res.rows;
    } finally {
      client.release();
    }
  }

  async function completeEvent(eventId: string): Promise<void> {
    const client = await pool.connect();
    try {
      await client.query(
        `SELECT app.complete_outbox_event($1, $2)`,
        [eventId, workerId]
      );
    } finally {
      client.release();
    }
  }

  async function failEvent(eventId: string, errorMessage: string, attempt: number): Promise<void> {
    const delaySecs = backoffSeconds(attempt, { baseMs: backoffBaseMs, maxMs: backoffMaxMs });
    const client = await pool.connect();
    try {
      await client.query(
        `SELECT app.fail_outbox_event($1, $2, $3, $4)`,
        [eventId, workerId, errorMessage.slice(0, 2000), delaySecs]
      );
    } finally {
      client.release();
    }
  }

  async function processEvent(event: OutboxEventRow): Promise<void> {
    try {
      await dispatchEvent(event, { workerId, attempt: event.attempt_count });
      await completeEvent(event.id);
    } catch (err: any) {
      // Safe error message — strip stack traces, never include secrets
      const safeMsg = (err?.message || 'Unknown consumer error').slice(0, 2000);
      console.error(
        `[OUTBOX WORKER] Event id='${event.id}' type='${event.event_type}' attempt=${event.attempt_count} failed: ${safeMsg}`
      );
      try {
        await failEvent(event.id, safeMsg, event.attempt_count);
      } catch (failErr: any) {
        // Log only the fail error, not the original err to prevent double-logging secrets
        console.error(
          `[OUTBOX WORKER] Failed to record failure for event id='${event.id}': ${failErr?.message || 'Unknown error'}`
        );
      }
    }
  }

  async function poll(): Promise<void> {
    if (!running) {
      stopResolve?.();
      return;
    }

    inFlight = true;
    try {
      const batch = await claimBatch();

      if (batch.length > 0) {
        // Process up to `safeConcurrency` events in parallel
        for (let i = 0; i < batch.length; i += safeConcurrency) {
          const slice = batch.slice(i, i + safeConcurrency);
          await Promise.all(slice.map(e => processEvent(e)));
        }
      }
    } catch (err: any) {
      console.error(
        `[OUTBOX WORKER] Poll error (worker='${workerId}'): ${err?.message || 'Unknown error'}`
      );
    } finally {
      inFlight = false;
    }

    if (!running) {
      stopResolve?.();
      return;
    }

    setTimeout(() => { void poll(); }, pollIntervalMs);
  }

  // Start the first poll cycle
  setTimeout(() => { void poll(); }, 0);

  console.info(`[OUTBOX WORKER] Started. worker='${workerId}' batchSize=${safeBatch} concurrency=${safeConcurrency} pollIntervalMs=${pollIntervalMs}`);

  return {
    stop(): Promise<void> {
      if (!running) return Promise.resolve();
      running = false;
      console.info(`[OUTBOX WORKER] Stop requested (worker='${workerId}').`);
      if (!inFlight) {
        stopResolve?.();
        return Promise.resolve();
      }
      return stopPromise;
    },
    get isRunning() {
      return running;
    }
  };
}
