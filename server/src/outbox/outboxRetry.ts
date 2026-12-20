// server/src/outbox/outboxRetry.ts
// Task 4 Step 5 — Retry backoff utilities for the outbox worker.

export interface BackoffOptions {
  /** Base delay in milliseconds (default: 5000 — 5 s). */
  baseMs?: number;
  /** Maximum delay in milliseconds (default: 300000 — 5 min). */
  maxMs?: number;
  /** Jitter factor 0–1 (default: 0.25 — up to 25 % random jitter). */
  jitterFactor?: number;
  /** Exponential multiplier (default: 2). */
  multiplier?: number;
}

/**
 * Calculates an exponential-backoff delay with bounded random jitter.
 *
 * Formula: min(baseMs × multiplier^(attempt−1), maxMs) × (1 + jitter)
 *
 * - `attempt` is 1-based (first retry = 1).
 * - `jitterFactor` is applied as a random addition within [0, jitterFactor).
 * - Result is bounded by `maxMs`.
 * - Returns the delay in MILLISECONDS; callers divide by 1000 for SQL seconds.
 *
 * At-least-once delivery: the outbox guarantees delivery but NOT exactly-once.
 * Consumers MUST be idempotent.
 */
export function calculateBackoffMs(attempt: number, opts: BackoffOptions = {}): number {
  const {
    baseMs = 5_000,
    maxMs  = 300_000,
    jitterFactor = 0.25,
    multiplier   = 2,
  } = opts;

  const safeAttempt = Math.max(1, Math.floor(attempt));
  // Guard against integer overflow on large exponents
  const exponent = Math.min(safeAttempt - 1, 30);
  const base = Math.min(baseMs * Math.pow(multiplier, exponent), maxMs);
  const jitter = base * jitterFactor * Math.random();
  return Math.min(Math.round(base + jitter), maxMs);
}

/**
 * Converts a millisecond backoff value to whole seconds (minimum 10 s).
 * Used when calling `app.fail_outbox_event(p_retry_delay_s := N)`.
 */
export function backoffSeconds(attempt: number, opts: BackoffOptions = {}): number {
  return Math.max(10, Math.round(calculateBackoffMs(attempt, opts) / 1000));
}
