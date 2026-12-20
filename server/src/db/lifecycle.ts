// server/src/db/lifecycle.ts
import {
  checkPgHealth,
  closePgPool,
  getActiveBackend,
  initPgPool,
  isPgPoolInitialized,
  PgPoolDependencies,
  _getPoolForWorker
} from './pg.js';
import { OutboxWorkerHandle, startOutboxWorker } from '../outbox/outboxWorker.js';

export interface StartupResult {
  backend: 'json' | 'postgres';
  pgInitialized: boolean;
  outboxWorker: OutboxWorkerHandle | null;
}

export interface StartupDependencies {
  poolDeps?: PgPoolDependencies;
  startWorker?: typeof startOutboxWorker;
}

export interface HealthHttpResponse {
  statusCode: number;
  body: {
    status: 'operational' | 'unhealthy';
    system: string;
    version: string;
    timestamp: string;
    database: {
      backend: 'json' | 'postgres';
      ok: boolean;
      initialized: boolean;
      latencyMs?: number;
      error?: string;
    };
  };
}

export function sanitizePgErrorMessage(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err ?? 'Unknown error');
  return raw.replace(/postgres(?:ql)?:\/\/[^\s'"]+/gi, '[REDACTED_DATABASE_URL]');
}

/**
 * Initializes PostgreSQL pool and verifies connectivity before routes/workers start
 * when DB_BACKEND=postgres. Safe no-op when DB_BACKEND=json.
 * Never silently falls back to JSON on PostgreSQL failure.
 */
export async function initializeBackendOnStartup(
  deps?: StartupDependencies
): Promise<StartupResult> {
  const backend = getActiveBackend();
  if (backend !== 'postgres') {
    return {
      backend: 'json',
      pgInitialized: false,
      outboxWorker: null
    };
  }

  try {
    initPgPool(deps?.poolDeps);
    const health = await checkPgHealth();
    if (!health.ok) {
      throw new Error(health.error || 'PostgreSQL startup connectivity check failed.');
    }
  } catch (err) {
    const safeMsg = sanitizePgErrorMessage(err);
    await closePgPool().catch(() => undefined);
    throw new Error(`PostgreSQL startup initialization failed: ${safeMsg}`);
  }

  let outboxWorker: OutboxWorkerHandle | null = null;
  if (isPgPoolInitialized()) {
    const pgPool = _getPoolForWorker();
    if (pgPool) {
      const workerStarter = deps?.startWorker ?? startOutboxWorker;
      const options: Parameters<typeof startOutboxWorker>[1] = {
        pollIntervalMs: Number(process.env.OUTBOX_POLL_INTERVAL_MS) || 2_000,
        batchSize:      Number(process.env.OUTBOX_BATCH_SIZE)        || 10,
        concurrency:    Number(process.env.OUTBOX_CONCURRENCY)       || 5,
        leaseSeconds:   Number(process.env.OUTBOX_LEASE_SECONDS)     || 60,
        workerId:       process.env.OUTBOX_WORKER_ID                 || `worker-${process.pid}`,
      };
      outboxWorker = workerStarter(pgPool, options);
    }
  }

  return {
    backend: 'postgres',
    pgInitialized: true,
    outboxWorker
  };
}

/**
 * Builds the /api/health response payload and HTTP status code.
 * Preserves existing JSON health response and reports PostgreSQL health when active.
 */
export async function getHealthHttpResponse(): Promise<HealthHttpResponse> {
  const health = await checkPgHealth();
  const timestamp = new Date().toISOString();

  if (health.backend === 'postgres' && !health.ok) {
    return {
      statusCode: 503,
      body: {
        status: 'unhealthy',
        system: 'SHADOW HUNTER FITNESS SYSTEM API',
        version: '1.0.0',
        timestamp,
        database: {
          backend: 'postgres',
          ok: false,
          initialized: health.initialized,
          ...(health.latencyMs !== undefined ? { latencyMs: health.latencyMs } : {}),
          error: 'PostgreSQL backend is unavailable'
        }
      }
    };
  }

  return {
    statusCode: 200,
    body: {
      status: 'operational',
      system: 'SHADOW HUNTER FITNESS SYSTEM API',
      version: '1.0.0',
      timestamp,
      database: {
        backend: health.backend,
        ok: health.ok,
        initialized: health.initialized,
        ...(health.latencyMs !== undefined ? { latencyMs: health.latencyMs } : {})
      }
    }
  };
}

export interface ShutdownTarget {
  getOutboxWorker: () => OutboxWorkerHandle | null;
  clearOutboxWorker?: () => void;
  closePool?: () => Promise<void>;
  closeServer: () => Promise<void>;
  onExit?: (code: number) => void;
}

/**
 * Creates an idempotent graceful shutdown handler that stops the outbox worker,
 * closes the PostgreSQL pool, and closes the HTTP server without duplicate execution.
 */
export function createGracefulShutdown(target: ShutdownTarget): (signal: string) => Promise<void> {
  let shuttingDown = false;
  let shutdownPromise: Promise<void> | null = null;

  return async (signal: string) => {
    if (shuttingDown && shutdownPromise) {
      return shutdownPromise;
    }
    shuttingDown = true;

    shutdownPromise = (async () => {
      console.log(`[SHADOW HUNTER] Received ${signal}. Shutting down gracefully...`);

      const worker = target.getOutboxWorker();
      if (worker) {
        try {
          await worker.stop();
          console.log('[SHADOW HUNTER] Outbox worker stopped.');
        } catch (err: unknown) {
          console.error('[SHADOW HUNTER] Error stopping outbox worker:', sanitizePgErrorMessage(err));
        } finally {
          target.clearOutboxWorker?.();
        }
      }

      try {
        await (target.closePool ?? closePgPool)();
      } catch (err: unknown) {
        console.error('[SHADOW HUNTER] Error closing PostgreSQL pool:', sanitizePgErrorMessage(err));
      }

      try {
        await target.closeServer();
      } catch (err: unknown) {
        console.error('[SHADOW HUNTER] Error closing HTTP server:', sanitizePgErrorMessage(err));
      }

      target.onExit?.(0);
    })();

    return shutdownPromise;
  };
}
