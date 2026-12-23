import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';

process.env.NODE_ENV = 'test';

const { closePgPool, initPgPool } = await import('../dist/db/pg.js');
const { dbStore } = await import('../dist/db/store.js');
const { publicProfilesRouter } = await import('../dist/routes/publicProfiles.js');

function createMockPool(handler) {
  const mockClient = {
    async query(sql, params) {
      if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK' || sql.includes('set_config')) {
        return { rows: [], rowCount: 0 };
      }
      return handler(sql, params);
    },
    release() {}
  };
  return {
    on() {},
    async connect() { return mockClient; },
    async query(sql, params) { return handler(sql, params); },
    async end() {}
  };
}

function createTestApp() {
  const app = express();
  app.use(express.json());
  app.use('/api/public', publicProfilesRouter);
  return app;
}

async function withServer(app, fn) {
  const server = await new Promise((resolve) => {
    const s = app.listen(0, () => resolve(s));
  });
  const port = server.address().port;
  try {
    return await fn(`http://127.0.0.1:${port}`);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

test('TDE-04 PostgreSQL mode: publicProfiles queries public.trainer_public_profiles view', async () => {
  await closePgPool();
  const prevBackend = process.env.DB_BACKEND;
  const prevRuntimeUrl = process.env.RUNTIME_DATABASE_URL;
  process.env.DB_BACKEND = 'postgres';
  process.env.RUNTIME_DATABASE_URL = 'postgresql://shadow_app_runtime:test@localhost:5432/testdb';

  const queries = [];
  const mockPool = createMockPool((sql, params) => {
    queries.push({ sql, params });
    if (sql.includes('FROM public.gyms') || sql.includes('FROM public.public_gym_directory')) {
      return { rows: [{ id: params[0], name: 'Gym A', status: 'approved' }], rowCount: 1 };
    }
    if (sql.includes('FROM public.trainer_public_profiles t')) {
      return {
        rows: [{
          id: 'tr-pub-1',
          gym_id: 'gym-a',
          gym_name: 'Gym A',
          name: 'Coach Public',
          specialty: 'Strength',
          experience_years: 5,
          bio: 'Bio',
          profile_photo_url: null,
          verification_status: 'verified',
          average_rating: 4.9,
          review_count: 10,
          district_rank: 1,
          public_contact: { showContact: false }
        }],
        rowCount: 1
      };
    }
    return { rows: [], rowCount: 0 };
  });

  initPgPool({ createPool: () => mockPool });

  try {
    const app = createTestApp();
    await withServer(app, async (baseUrl) => {
      const gymRes = await fetch(`${baseUrl}/api/public/gyms/gym-a`);
      assert.equal(gymRes.status, 200);
      const gymBody = await gymRes.json();
      assert.equal(gymBody.gym.trainers.length, 1);
      assert.equal(gymBody.gym.trainers[0].email, undefined);

      const trRes = await fetch(`${baseUrl}/api/public/trainers/tr-pub-1`);
      assert.equal(trRes.status, 200);
      const trBody = await trRes.json();
      assert.equal(trBody.trainer.email, undefined);
      assert.equal(trBody.trainer.publicContact, null);

      const trainerQueries = queries.filter(q => q.sql.includes('trainer'));
      assert.equal(trainerQueries.every(q => q.sql.includes('public.trainer_public_profiles')), true);
      assert.equal(trainerQueries.some(q => q.sql.includes('public.gym_trainers')), false);
    });
  } finally {
    await closePgPool();
    if (prevBackend === undefined) delete process.env.DB_BACKEND;
    else process.env.DB_BACKEND = prevBackend;
    if (prevRuntimeUrl === undefined) delete process.env.RUNTIME_DATABASE_URL;
    else process.env.RUNTIME_DATABASE_URL = prevRuntimeUrl;
  }
});

test('Task 13 JSON parity: publicProfiles excludes inactive trainers from public gym and trainer endpoints', async () => {
  await closePgPool();
  const prevBackend = process.env.DB_BACKEND;
  process.env.DB_BACKEND = 'json';

  const data = dbStore.getData();
  const origGyms = [...data.gyms];
  const origTrainers = [...(data.gymTrainers || [])];

  data.gyms.push({ id: 'pub-gym-1', name: 'Pub Gym', status: 'approved' });
  data.gymTrainers.push(
    { id: 'pub-tr-active', gymId: 'pub-gym-1', name: 'Active Coach', specialty: 'HIIT', experienceYears: 4, bio: 'Active', isActive: true },
    { id: 'pub-tr-inactive', gymId: 'pub-gym-1', name: 'Inactive Coach', specialty: 'Yoga', experienceYears: 2, bio: 'Inactive', isActive: false }
  );

  try {
    const app = createTestApp();
    await withServer(app, async (baseUrl) => {
      const gymRes = await fetch(`${baseUrl}/api/public/gyms/pub-gym-1`);
      assert.equal(gymRes.status, 200);
      const gymBody = await gymRes.json();
      assert.equal(gymBody.gym.trainers.length, 1);
      assert.equal(gymBody.gym.trainers[0].id, 'pub-tr-active');

      const activeRes = await fetch(`${baseUrl}/api/public/trainers/pub-tr-active`);
      assert.equal(activeRes.status, 200);

      const inactiveRes = await fetch(`${baseUrl}/api/public/trainers/pub-tr-inactive`);
      assert.equal(inactiveRes.status, 404);
    });
  } finally {
    data.gyms.length = 0;
    data.gyms.push(...origGyms);
    data.gymTrainers = origTrainers;
    if (prevBackend === undefined) delete process.env.DB_BACKEND;
    else process.env.DB_BACKEND = prevBackend;
  }
});

test('TDE-03 & SEC-6B-007 (STATIC): Migration 012, render.yaml, and Dockerfile meet security hardening requirements', () => {
  const repoRoot = path.resolve(process.cwd(), 'server', '..');
  const sql012 = fs.readFileSync(path.join(repoRoot, 'server/src/db/sql/012_trainer_select_rls.sql'), 'utf8');
  assert.match(sql012, /BEGIN;/);
  assert.match(sql012, /COMMIT;/);
  assert.match(sql012, /ALTER VIEW public\.trainer_public_profiles OWNER TO postgres;/);
  assert.match(sql012, /REVOKE ALL ON TABLE public\.trainer_public_profiles FROM PUBLIC, anon, authenticated, service_role;/);
  assert.match(sql012, /CREATE POLICY policy_gym_trainers_select_hardened ON public\.gym_trainers/);
  assert.doesNotMatch(sql012, /is_active\s*=\s*TRUE/i);

  const renderYaml = fs.readFileSync(path.join(repoRoot, 'render.yaml'), 'utf8');
  assert.doesNotMatch(renderYaml, /CORS_ORIGIN\s*\n\s*value:\s*"\*"/);
  assert.match(renderYaml, /key:\s*RUNTIME_DATABASE_URL/);
  assert.match(renderYaml, /key:\s*WHATSAPP_TOKEN_ENCRYPTION_KEY/);

  const dockerfile = fs.readFileSync(path.join(repoRoot, 'Dockerfile'), 'utf8');
  assert.match(dockerfile, /adduser -S appuser -G appgroup/);
  assert.match(dockerfile, /USER appuser/);
});
