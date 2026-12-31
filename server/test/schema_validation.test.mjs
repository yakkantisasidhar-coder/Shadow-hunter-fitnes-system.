// server/test/schema_validation.test.mjs
// Task 4 Step 7A: Static Migration & Repository-to-Schema Compatibility Tests (NO LIVE DB)

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SQL_DIR = path.resolve(__dirname, '../src/db/sql');
const REPO_DIR = path.resolve(__dirname, '../src/db/repositories');

const EXPECTED_MIGRATIONS = [
  '001_core_schema.sql',
  '002_gym_trainer_pt_classes.sql',
  '003_fitness_billing_whatsapp.sql',
  '004_pre_auth_resolver.sql',
  '005_outbox.sql',
  '006_admin_claims_step6.sql',
  '007_webhook_security_hardening.sql',
  '008_gym_payments_razorpay_identity.sql',
  '009_trainer_public_profile.sql',
  '010_phase6_security_hardening.sql',
  '011_whatsapp_webhook_tenant_isolation.sql',
  '012_trainer_select_rls.sql',
  '013_auth_lifecycle_functions.sql',
  '014_immutable_payment_plan_id.sql',
  '015_phase6b_rls_and_views_hardening.sql',
  '015_webhook_subscription_tier_activation.sql',
  '016_auth_otp_shid_invitations.sql',
  '017_three_tier_payment_architecture.sql',
  '018_individual_subscription_expiry.sql',
  '019_gym_payout_management.sql'
];

test('SCHEMA-1. Migration sequence 001..006 exists in strict order with zero destructive statements', () => {
  const files = fs.readdirSync(SQL_DIR).filter((f) => f.endsWith('.sql')).sort();
  assert.deepStrictEqual(files, EXPECTED_MIGRATIONS);

  for (const file of files) {
    const sql = fs.readFileSync(path.join(SQL_DIR, file), 'utf8');
    assert.strictEqual(/\bDROP\s+TABLE\b/i.test(sql), false, `${file} must not contain DROP TABLE`);
    assert.strictEqual(/^\s*TRUNCATE\s+(?:TABLE\s+)?/im.test(sql), false, `${file} must not contain TRUNCATE`);
  }
});

test('SCHEMA-2. Every public.<table> and app.<fn> referenced in repositories exists in SQL migrations', () => {
  const fullSql = EXPECTED_MIGRATIONS
    .map((f) => fs.readFileSync(path.join(SQL_DIR, f), 'utf8'))
    .join('\n');

  // Extract all CREATE TABLE [IF NOT EXISTS] public.<name> and CREATE [OR REPLACE] VIEW public.<name>
  const definedObjects = new Set();
  for (const m of fullSql.matchAll(/CREATE\s+(?:OR\s+REPLACE\s+)?(?:TABLE|VIEW)\s+(?:IF\s+NOT\s+EXISTS\s+)?public\.([a-zA-Z0-9_]+)/gi)) {
    definedObjects.add(m[1]);
  }

  // Extract all CREATE [OR REPLACE] FUNCTION app.<name>
  const definedFunctions = new Set();
  for (const m of fullSql.matchAll(/CREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+app\.([a-zA-Z0-9_]+)/gi)) {
    definedFunctions.add(m[1]);
  }

  const repoFiles = fs.readdirSync(REPO_DIR).filter((f) => f.endsWith('.ts'));
  const missingTables = [];
  const missingFunctions = [];

  for (const repoFile of repoFiles) {
    const content = fs.readFileSync(path.join(REPO_DIR, repoFile), 'utf8');
    // Match FROM public.X, INTO public.X, UPDATE public.X, JOIN public.X
    for (const m of content.matchAll(/\b(?:FROM|INTO|UPDATE|JOIN)\s+public\.([a-zA-Z0-9_]+)/gi)) {
      if (!definedObjects.has(m[1])) {
        missingTables.push(`${repoFile}: public.${m[1]}`);
      }
    }
    // Match app.<fn>(
    for (const m of content.matchAll(/\bapp\.([a-zA-Z0-9_]+)\s*\(/gi)) {
      if (!definedFunctions.has(m[1])) {
        missingFunctions.push(`${repoFile}: app.${m[1]}`);
      }
    }
  }

  assert.deepStrictEqual(missingTables, [], `Missing table/view definitions: ${missingTables.join(', ')}`);
  assert.deepStrictEqual(missingFunctions, [], `Missing function definitions: ${missingFunctions.join(', ')}`);
});

test('SCHEMA-3. No duplicate CREATE TABLE definitions across migrations 001..006', () => {
  const seenTables = new Map();
  const duplicates = [];

  for (const file of EXPECTED_MIGRATIONS) {
    const sql = fs.readFileSync(path.join(SQL_DIR, file), 'utf8');
    for (const m of sql.matchAll(/CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?public\.([a-zA-Z0-9_]+)/gi)) {
      const tbl = m[1];
      if (seenTables.has(tbl)) {
        duplicates.push(`public.${tbl} in ${seenTables.get(tbl)} and ${file}`);
      } else {
        seenTables.set(tbl, file);
      }
    }
  }

  assert.deepStrictEqual(duplicates, [], `Duplicate table definitions: ${duplicates.join(', ')}`);
});

test('SCHEMA-4. WhatsApp consent defaults to FALSE and SECURITY DEFINER functions harden search_path', () => {
  const sql003 = fs.readFileSync(path.join(SQL_DIR, '003_fitness_billing_whatsapp.sql'), 'utf8');
  assert.match(sql003, /has_consent\s+BOOLEAN\s+NOT\s+NULL\s+DEFAULT\s+FALSE/i);

  for (const file of EXPECTED_MIGRATIONS) {
    const sql = fs.readFileSync(path.join(SQL_DIR, file), 'utf8');
    const secDefBlocks = sql.match(/^\s*SECURITY\s+DEFINER[\s\S]{0,200}/gim) || [];
    for (const block of secDefBlocks) {
      assert.match(block, /SET\s+search_path\s*=/i, `${file} has SECURITY DEFINER without SET search_path`);
    }
  }
});

test('SCHEMA-5. Global catalogs are strictly SELECT-only for PUBLIC, shadow_app_user, anon, and authenticated', () => {
  const sql006 = fs.readFileSync(path.join(SQL_DIR, '006_admin_claims_step6.sql'), 'utf8');
  const broadGrantIdx = sql006.indexOf('GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO shadow_app_user');
  const revokeIdx = sql006.indexOf('REVOKE ALL PRIVILEGES ON TABLE');
  const selectGrantIdx = sql006.indexOf('GRANT SELECT ON TABLE');

  assert.ok(broadGrantIdx >= 0, 'Expected broad grant in 006');
  assert.ok(revokeIdx > broadGrantIdx, 'REVOKE ALL on global catalogs must appear AFTER broad grant');
  assert.ok(selectGrantIdx > revokeIdx, 'SELECT-only GRANT must appear AFTER REVOKE ALL');

  for (const tbl of ['public.exercises', 'public.workout_programs', 'public.subscription_plans', 'public.dynamic_missions']) {
    assert.ok(sql006.includes(tbl), `006 must explicitly lock down ${tbl}`);
  }
  assert.match(sql006, /ARRAY\['anon', 'authenticated'\]/, 'Must also lock down Supabase anon/authenticated roles');
});

test('SCHEMA-6. Default privileges harden global and public defaults while preserving shadow_app_user DML and DB_BACKEND=json', async () => {
  const sql006 = fs.readFileSync(path.join(SQL_DIR, '006_admin_claims_step6.sql'), 'utf8');
  assert.match(
    sql006,
    /ALTER\s+DEFAULT\s+PRIVILEGES\s+FOR\s+ROLE\s+postgres\s+REVOKE\s+INSERT,\s+UPDATE,\s+DELETE,\s+TRUNCATE,\s+REFERENCES,\s+TRIGGER,\s+MAINTAIN\s+ON\s+TABLES\s+FROM\s+PUBLIC/i
  );
  assert.match(
    sql006,
    /ALTER\s+DEFAULT\s+PRIVILEGES\s+FOR\s+ROLE\s+postgres\s+IN\s+SCHEMA\s+public\s+REVOKE\s+INSERT,\s+UPDATE,\s+DELETE,\s+TRUNCATE,\s+REFERENCES,\s+TRIGGER,\s+MAINTAIN\s+ON\s+TABLES\s+FROM\s+PUBLIC/i
  );
  assert.match(
    sql006,
    /ALTER\s+DEFAULT\s+PRIVILEGES\s+FOR\s+ROLE\s+postgres\s+REVOKE\s+TRUNCATE,\s+REFERENCES,\s+TRIGGER,\s+MAINTAIN\s+ON\s+TABLES\s+FROM\s+shadow_app_user/i
  );
  assert.match(
    sql006,
    /ALTER\s+DEFAULT\s+PRIVILEGES\s+FOR\s+ROLE\s+postgres\s+IN\s+SCHEMA\s+public\s+REVOKE\s+TRUNCATE,\s+REFERENCES,\s+TRIGGER,\s+MAINTAIN\s+ON\s+TABLES\s+FROM\s+shadow_app_user/i
  );
  assert.match(
    sql006,
    /ALTER\s+DEFAULT\s+PRIVILEGES\s+FOR\s+ROLE\s+postgres\s+IN\s+SCHEMA\s+public\s+GRANT\s+SELECT,\s+INSERT,\s+UPDATE,\s+DELETE\s+ON\s+TABLES\s+TO\s+shadow_app_user/i
  );
  assert.match(
    sql006,
    /ALTER\s+DEFAULT\s+PRIVILEGES\s+FOR\s+ROLE\s+postgres\s+REVOKE\s+INSERT,\s+UPDATE,\s+DELETE,\s+TRUNCATE,\s+REFERENCES,\s+TRIGGER,\s+MAINTAIN\s+ON\s+TABLES\s+FROM\s+%I/i
  );
  assert.match(
    sql006,
    /ALTER\s+DEFAULT\s+PRIVILEGES\s+FOR\s+ROLE\s+postgres\s+IN\s+SCHEMA\s+public\s+REVOKE\s+INSERT,\s+UPDATE,\s+DELETE,\s+TRUNCATE,\s+REFERENCES,\s+TRIGGER,\s+MAINTAIN\s+ON\s+TABLES\s+FROM\s+%I/i
  );
  assert.match(
    sql006,
    /ALTER\s+DEFAULT\s+PRIVILEGES\s+FOR\s+ROLE\s+postgres\s+REVOKE\s+TRUNCATE,\s+REFERENCES,\s+TRIGGER,\s+MAINTAIN\s+ON\s+TABLES\s+FROM\s+service_role/i
  );
  assert.match(
    sql006,
    /ALTER\s+DEFAULT\s+PRIVILEGES\s+FOR\s+ROLE\s+postgres\s+IN\s+SCHEMA\s+public\s+REVOKE\s+TRUNCATE,\s+REFERENCES,\s+TRIGGER,\s+MAINTAIN\s+ON\s+TABLES\s+FROM\s+service_role/i
  );
  const { getActiveBackend } = await import('../dist/db/pg.js');
  const prev = process.env.DB_BACKEND;
  delete process.env.DB_BACKEND;
  try {
    assert.strictEqual(getActiveBackend(), 'json');
  } finally {
    if (prev !== undefined) process.env.DB_BACKEND = prev;
  }
});

test('SCHEMA-7. Role audit: no SUPERUSER/BYPASSRLS roles created, no broad grants after catalog lockdown, no service_role in app code', () => {
  const fullSql = EXPECTED_MIGRATIONS
    .map((f) => fs.readFileSync(path.join(SQL_DIR, f), 'utf8'))
    .join('\n');

  assert.strictEqual(/\bSUPERUSER\b/i.test(fullSql), false, 'Migrations must not grant SUPERUSER');
  assert.strictEqual(/\bBYPASSRLS\b/i.test(fullSql), false, 'Migrations must not grant BYPASSRLS');

  const sql006 = fs.readFileSync(path.join(SQL_DIR, '006_admin_claims_step6.sql'), 'utf8');
  const lastLockdownIdx = sql006.lastIndexOf('GRANT SELECT ON TABLE');
  const lastBroadGrantIdx = sql006.lastIndexOf('ON ALL TABLES IN SCHEMA public');
  assert.ok(lastLockdownIdx > lastBroadGrantIdx, 'No broad ON ALL TABLES grant may appear after global catalog lockdown');

  // Verify server/src does not expose SUPABASE_SERVICE_ROLE_KEY or service_role
  const pgTs = fs.readFileSync(path.resolve(__dirname, '../src/db/pg.ts'), 'utf8');
  assert.strictEqual(/service_role|SUPABASE_SERVICE_ROLE_KEY/i.test(pgTs), false);
});

test('SCHEMA-8. gym_plans RLS separates SELECT from WRITE so active plans cannot grant cross-gym writes', () => {
  const sql003 = fs.readFileSync(path.join(SQL_DIR, '003_fitness_billing_whatsapp.sql'), 'utf8');
  assert.strictEqual(/CREATE\s+POLICY\s+policy_gym_plans_iso\b/i.test(sql003), false, 'Old unsafe policy_gym_plans_iso must be removed');
  assert.match(
    sql003,
    /CREATE\s+POLICY\s+policy_gym_plans_select\s+ON\s+public\.gym_plans\s+FOR\s+SELECT\s+USING\s*\([^;]*is_active\s*=\s*TRUE[^;]*\);/i
  );
  const writeMatch = sql003.match(
    /CREATE\s+POLICY\s+policy_gym_plans_write\s+ON\s+public\.gym_plans\s+FOR\s+ALL\s+USING\s*\(([^;]+)\)\s+WITH\s+CHECK\s*\(([^;]+)\);/i
  );
  assert.ok(writeMatch, 'policy_gym_plans_write must define both USING and WITH CHECK');
  assert.strictEqual(/is_active/i.test(writeMatch[1]), false, 'USING must not allow is_active');
  assert.strictEqual(/is_active/i.test(writeMatch[2]), false, 'WITH CHECK must not allow is_active');
});

test('SCHEMA-9. webhook_events RLS denies anonymous access and restricts direct access to Super Admin', () => {
  const sql003 = fs.readFileSync(path.join(SQL_DIR, '003_fitness_billing_whatsapp.sql'), 'utf8');
  assert.strictEqual(/current_user_id\(\)\s+IS\s+NULL/i.test(sql003), false, 'Anonymous current_user_id() IS NULL bypass must be removed');
  assert.match(
    sql003,
    /CREATE\s+POLICY\s+policy_webhook_events_admin\s+ON\s+public\.webhook_events\s+FOR\s+ALL\s+USING\s*\(\s*app\.is_super_admin\(\)\s*\)\s+WITH\s+CHECK\s*\(\s*app\.is_super_admin\(\)\s*\)/i
  );
  assert.match(sql003, /REVOKE\s+ALL\s+ON\s+FUNCTION\s+app\.claim_webhook_event\([^)]*\)\s+FROM\s+PUBLIC/i);
  assert.match(sql003, /GRANT\s+EXECUTE\s+ON\s+FUNCTION\s+app\.claim_webhook_event\([^)]*\)\s+TO\s+shadow_app_user/i);
});

test('SCHEMA-10. whatsapp_templates and gym_design_templates prevent non-super-admins from modifying system templates', () => {
  const sql003 = fs.readFileSync(path.join(SQL_DIR, '003_fitness_billing_whatsapp.sql'), 'utf8');
  for (const [tbl, prefix] of [
    ['whatsapp_templates', 'policy_wa_templates'],
    ['gym_design_templates', 'policy_gym_design_templates']
  ]) {
    assert.strictEqual(new RegExp(`CREATE\\s+POLICY\\s+${prefix}_iso\\b`, 'i').test(sql003), false, `Old ${prefix}_iso must be removed`);
    assert.match(
      sql003,
      new RegExp(`CREATE\\s+POLICY\\s+${prefix}_select\\s+ON\\s+public\\.${tbl}\\s+FOR\\s+SELECT\\s+USING\\s*\\([^;]*gym_id\\s*=\\s*'system'`, 'i')
    );
    const writeRe = new RegExp(
      `CREATE\\s+POLICY\\s+${prefix}_write\\s+ON\\s+public\\.${tbl}\\s+FOR\\s+ALL\\s+USING\\s*\\(\\s*\\(gym_id\\s*=\\s*app\\.current_gym_id\\(\\)\\s+AND\\s+gym_id\\s*<>\\s*'system'\\)\\s+OR\\s+app\\.is_super_admin\\(\\)\\s*\\)\\s+WITH\\s+CHECK\\s*\\(\\s*\\(gym_id\\s*=\\s*app\\.current_gym_id\\(\\)\\s+AND\\s+gym_id\\s*<>\\s*'system'\\)\\s+OR\\s+app\\.is_super_admin\\(\\)\\s*\\)`,
      'i'
    );
    assert.match(sql003, writeRe, `${prefix}_write must restrict system templates to Super Admin in both USING and WITH CHECK`);
  }
});

test('SCHEMA-11. Zero duplicate CREATE POLICY names across migrations 001..006', () => {
  const seen = new Map();
  const duplicates = [];
  for (const file of EXPECTED_MIGRATIONS) {
    const sql = fs.readFileSync(path.join(SQL_DIR, file), 'utf8');
    for (const m of sql.matchAll(/CREATE\s+POLICY\s+([a-zA-Z0-9_]+)/gi)) {
      const name = m[1];
      if (seen.has(name)) {
        duplicates.push(`${name} in ${seen.get(name)} and ${file}`);
      } else {
        seen.set(name, file);
      }
    }
  }
  assert.deepStrictEqual(duplicates, [], `Duplicate policy names: ${duplicates.join(', ')}`);
});
