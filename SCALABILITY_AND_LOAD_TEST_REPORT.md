# SCALABILITY AND LOAD TEST REPORT — SHADOW HUNTER FITNESS SYSTEM

**Date:** 2027-01-01  
**Target:** 100,000+ registered members; 100,000 concurrent authenticated sessions (engineering target — **NOT yet load-tested against live staging**).

## Honest Capacity Status

| Load Tier | Status | Notes |
|---|---|---|
| 100 concurrent users | **NOT TESTED** | Local unit/regression suites pass (`23/23`), no live k6/Artillery run executed |
| 500 – 10,000 concurrent users | **NOT TESTED** | Requires isolated staging environment + Supavisor/PgBouncer sizing |
| 100,000 concurrent authenticated sessions | **NOT TESTED** | Requires horizontal autoscaling, Redis rate-limit/cache layer, read replicas, and CDN |

> **Important:** We explicitly do **not** claim 100,000 concurrent-user capacity until demonstrated by realistic staging load tests measuring RPS, P50/P95/P99 latency, error rate, CPU, memory, and DB pool saturation.

## Backend Scalability Hardening Implemented

- **Graceful Shutdown & Signal Handling:** `SIGTERM` / `SIGINT` drain HTTP server and outbox worker cleanly (`server/src/index.ts`).
- **Reverse-Proxy HTTP Timeouts:** `keepAliveTimeout = 65_000ms`, `headersTimeout = 66_000ms`, `requestTimeout = 30_000ms` to prevent slowloris sockets and premature 502s.
- **Unhandled Promise Rejection Guard:** Logs sanitized errors without exposing credentials or crashing healthy workers.
- **PostgreSQL Statement Timeout:** `statement_timeout = 15_000ms` (configurable via `PG_STATEMENT_TIMEOUT_MS`) prevents runaway queries from starving the pool.
- **Singleton Connection Pool:** Configurable `PG_POOL_MAX`, `PG_IDLE_TIMEOUT_MS`, `PG_CONNECTION_TIMEOUT_MS` with strict SSL certificate validation in production.

## Path to 100,000 Concurrent Sessions

1. **Horizontal API Scaling:** Multi-instance stateless Node.js behind load balancer (move in-memory rate limiter to Redis).
2. **Database Pooling:** Route runtime traffic through **Supavisor / PgBouncer transaction pooling** + read replicas for dashboards/leaderboards.
3. **Async Queues:** Offload emails, AI image generation, and push fan-out to durable worker queues.
4. **Staging Load Test:** Run k6/Artillery in isolated staging ramping `100 → 500 → 1,000 → 5,000 → 10,000+` concurrent sessions with synthetic test accounts only.
