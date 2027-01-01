// server/src/index.ts
import express from 'express';
import cors from 'cors';
import dotenv from 'dotenv';
import path from 'path';
import { fileURLToPath } from 'url';
import { authRouter } from './routes/auth.js';
import { workoutsRouter } from './routes/workouts.js';
import { nutritionRouter } from './routes/nutrition.js';
import { aiRouter } from './routes/ai.js';
import { progressRouter } from './routes/progress.js';
import { challengesRouter } from './routes/challenges.js';
import { gymsRouter } from './routes/gyms.js';
import { subscriptionsRouter } from './routes/subscriptions.js';
import { threeTierPaymentsRouter } from './routes/threeTierPayments.js';
import { gymPayoutsRouter } from './routes/gymPayouts.js';
import { adminRouter } from './routes/admin.js';
import { notificationsRouter } from './routes/notifications.js';
import { leaderboardsRouter } from './routes/leaderboards.js';
import { whatsappRouter } from './routes/whatsapp.js';
import { publicProfilesRouter } from './routes/publicProfiles.js';
import { rateLimiter } from './middleware/rateLimiter.js';
import {
  createGracefulShutdown,
  getHealthHttpResponse,
  initializeBackendOnStartup,
  sanitizePgErrorMessage
} from './db/lifecycle.js';
import { OutboxWorkerHandle } from './outbox/outboxWorker.js';
// Import consumers so stubs are registered at startup (side-effect import)
import './outbox/outboxConsumers.js';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const CLIENT_DIST = path.join(__dirname, '../../client/dist');

const app = express();
app.disable('x-powered-by');
const PORT = process.env.PORT || 5000;

// Trust Render / reverse-proxy headers for accurate req.ip rate limiting & HTTPS detection
if (process.env.NODE_ENV === 'production') {
  app.set('trust proxy', 1);
}

// Security Headers Middleware
app.use((_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('X-XSS-Protection', '1; mode=block');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  res.setHeader('X-Permitted-Cross-Domain-Policies', 'none');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin-allow-popups');
  if (process.env.NODE_ENV === 'production') {
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  }
  next();
});

// Enforce HTTPS in production
app.use((req, res, next) => {
  if (process.env.NODE_ENV === 'production' && req.headers['x-forwarded-proto'] !== 'https') {
    return res.redirect(`https://${req.headers.host}${req.originalUrl}`);
  }
  next();
});

// CORS configuration – restrict origins via CORS_ORIGIN (comma-separated) and FRONTEND_URL.
// Normalize origins by trimming whitespace and stripping trailing slashes.
const normalizeOrigin = (value: string) => value.trim().replace(/\/+$/, '');
const envOrigins = [
  ...(process.env.CORS_ORIGIN?.split(',') ?? []),
  ...(process.env.FRONTEND_URL ? [process.env.FRONTEND_URL] : [])
]
  .map(normalizeOrigin)
  .filter(Boolean);
const allowedOrigins = Array.from(new Set(envOrigins));

app.use(
  cors({
    origin: (origin, callback) => {
      // Allow non-browser requests (no origin) like curl, mobile apps, health checks.
      if (!origin) return callback(null, true);
      const cleanOrigin = normalizeOrigin(origin);
      if (allowedOrigins.includes(cleanOrigin) || allowedOrigins.includes('*')) {
        return callback(null, true);
      }
      if (allowedOrigins.length === 0 && process.env.NODE_ENV !== 'production') {
        return callback(null, true);
      }
      // Return clean 403 CORS rejection instead of an unhandled 500 error.
      const err: any = new Error('Not allowed by CORS');
      err.status = 403;
      return callback(err, false);
    },
    methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization']
  })
);

// Capture original raw HTTP request bytes before JSON parsing for cryptographic webhook signature verification
app.use(
  express.json({
    limit: '10mb',
    verify: (req: any, _res, buf) => {
      req.rawBody = buf;
    }
  })
);

// Production Rate Limiting
app.use(
  '/api/auth/login',
  rateLimiter({
    windowMs: 60 * 1000,
    maxRequests: Number(process.env.RATE_LIMIT_LOGIN_MAX) || 20,
    keyPrefix: 'auth_login',
    message: 'Too many authentication attempts. Please wait 60 seconds before retrying.'
  })
);
app.use(
  ['/api/auth/register', '/api/auth/firebase-login', '/api/auth/verify-email-otp', '/api/auth/resend-verification-otp', '/api/auth/forgot-password', '/api/auth/reset-password'],
  rateLimiter({
    windowMs: 60 * 1000,
    maxRequests: Number(process.env.RATE_LIMIT_AUTH_SENSITIVE_MAX) || 15,
    keyPrefix: 'auth_sensitive',
    message: 'Too many authentication or verification requests. Please wait 60 seconds before retrying.'
  })
);
app.use(
  '/api',
  rateLimiter({
    windowMs: 60 * 1000,
    maxRequests: Number(process.env.RATE_LIMIT_GLOBAL_MAX) || (process.env.NODE_ENV === 'production' ? 600 : 3000),
    keyPrefix: 'api_global'
  })
);

// Routes Mount
app.use('/api/auth', authRouter);
app.use('/api/workouts', workoutsRouter);
app.use('/api/nutrition', nutritionRouter);
app.use('/api/ai', aiRouter);
app.use('/api/progress', progressRouter);
app.use('/api/challenges', challengesRouter);
app.use('/api/gyms', gymsRouter);
app.use('/api/subscriptions', subscriptionsRouter);
app.use('/api/three-tier', threeTierPaymentsRouter);
app.use('/api/payouts', gymPayoutsRouter);
app.use('/api/admin', adminRouter);
app.use('/api/notifications', notificationsRouter);
app.use('/api/leaderboards', leaderboardsRouter);
app.use('/api/gyms/whatsapp', whatsappRouter);
app.use('/api/whatsapp', whatsappRouter);
app.use('/api/public', publicProfilesRouter);

// Health check
app.get('/api/health', async (_req, res) => {
  const health = await getHealthHttpResponse();
  res.status(health.statusCode).json(health.body);
});

// Serve static frontend build
app.use(express.static(CLIENT_DIST));
app.get('*', (req, res, next) => {
  if (req.path.startsWith('/api')) return next();
  res.sendFile(path.join(CLIENT_DIST, 'index.html'));
});

// Global Error Handler
app.use((err: any, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  const status = err.status || err.statusCode || 500;
  if (status >= 500) {
    console.error('Unhandled Server Error:', sanitizePgErrorMessage(err));
  }
  const safeMessage =
    err.type === 'entity.too.large'
      ? 'Payload Too Large: Request body exceeds size limit'
      : status >= 500 && process.env.NODE_ENV === 'production'
      ? 'Internal Server Error'
      : (err.message || 'Internal Server Error');
  res.status(status).json({
    error: safeMessage,
    statusCode: status
  });
});

let outboxWorker: OutboxWorkerHandle | null = null;
let server: ReturnType<typeof app.listen> | null = null;

const shutdown = createGracefulShutdown({
  getOutboxWorker: () => outboxWorker,
  clearOutboxWorker: () => {
    outboxWorker = null;
  },
  closeServer: () =>
    new Promise<void>((resolve) => {
      if (!server) {
        resolve();
        return;
      }
      server.close(() => resolve());
    }),
  onExit: (code) => {
    process.exit(code);
  }
});

process.on('SIGTERM', () => { void shutdown('SIGTERM'); });
process.on('SIGINT',  () => { void shutdown('SIGINT'); });
process.on('unhandledRejection', (reason: unknown) => {
  console.error('[SHADOW HUNTER] Unhandled promise rejection:', sanitizePgErrorMessage(reason));
});

async function startServer() {
  const startup = await initializeBackendOnStartup();
  outboxWorker = startup.outboxWorker;

  server = app.listen(PORT, () => {
    console.log(`[SHADOW HUNTER] Fitness Backend & Client listening on port ${PORT} (Active DB: ${startup.backend})`);
  });
  // Reverse-proxy-safe HTTP timeouts to prevent slowloris & premature 502s behind Render/ALB
  server.keepAliveTimeout = 65_000;
  server.headersTimeout = 66_000;
  server.requestTimeout = 30_000;
}

startServer().catch((err: unknown) => {
  console.error('[SHADOW HUNTER] Fatal startup error:', sanitizePgErrorMessage(err));
  process.exit(1);
});
