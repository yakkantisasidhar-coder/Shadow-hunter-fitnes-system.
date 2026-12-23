# scratch/sections_part5.py
# Section 12: Mapping of All 48 JSON Entities
# Section 13: Index & Performance Strategy
# Section 14: Migration Sequence
# Section 15: Data Preservation & Rollback Strategy
# Section 16: Remaining Limitations & Risks
# Section 17: Final Correction Checklist

PART5 = """## 12. MAPPING OF ALL 48 JSON ENTITIES TO 53 POSTGRESQL TABLES

The mapping table below accounts for every single entity in `server/data/db.json` (all 48 entities audited in Step 1) and details its relational migration transformation, normalization rationale, and zero-loss preservation guarantees:

| # | Existing JSON Entity | PostgreSQL Table(s) | Migration Transformation & Schema Adaptation | Data Preservation & Integrity Notes |
| :---: | :--- | :--- | :--- | :--- |
| **01** | `users` | `users` | Direct 1:1 row migration. Preserves `passwordHash`, `verificationToken`, `resetTokenExpires`. | Retains all 157 accounts. Global roles standardized (`super_admin`, `gym_owner`, `trainer`, `user`). |
| **02** | `userProfiles` | `user_profiles`, `user_gym_access` | Key-value object map converted to relational rows. `gymAccess` object normalized into `user_gym_access`. | Retains all 158 profile entries. `user_id` made nullable to preserve `trainer-1` without foreign key error. |
| **03** | `exercises` | `exercises` | Direct 1:1 table load. `secondaryMuscles` mapped to `TEXT[]`. | 17 exercise entries preserved with full instruction markdown and SVG animation keys. |
| **04** | `workoutPrograms` | `workout_programs` | Direct 1:1 table load. Exercise sequences retained as `JSONB` for flexible multi-phase routines. | 5 programs preserved with custom gradients and duration parameters. |
| **05** | `workoutHistory` | `workout_history` | Direct 1:1 load with user foreign key linkage. Set logs mapped to `JSONB`. | 20 completed workout sessions preserved with calorie and volume aggregates. |
| **06** | `nutritionLogs` | `nutrition_logs` | Direct 1:1 load. Daily meals array preserved as `JSONB`. Unique constraint on `(user_id, date)`. | 10 nutrition records preserved with hydration targets and meal logs. |
| **07** | `bodyMeasurements` | `body_measurements` | Direct 1:1 table load. Floating point numbers normalized to `NUMERIC(5, 2)`. | 88 measurement history records preserved across all anthropometric metrics. |
| **08** | `progressPhotos` | `progress_photos` | Direct 1:1 table load. Tag mapped to enum check (`Front`, `Side`, `Back`). | 7 progress photo records preserved with secure image asset URLs. |
| **09** | `fitnessChallenges` | `fitness_challenges` | Direct 1:1 table load. Challenge duration and XP reward metrics retained. | 3 platform fitness challenges preserved with participant counts. |
| **10** | `achievements` | `achievements`, `user_achievements` | Master badges retained in `achievements`; user unlock milestones normalized to `user_achievements`. | 4 master achievement badges preserved with criteria rules and XP point values. |
| **11** | `gyms` | `gyms` | Direct 1:1 table load. `ownerId` made nullable to accommodate unclaimed gym `gym-titan-2`. | 2 gym facilities preserved. Facilities list mapped to `TEXT[]`. Join codes unique. |
| **12** | `gymMembers` | `gym_members` | Direct 1:1 table load. Added composite foreign keys linking to `gym_plans` and `gym_trainers`. | 13 member records preserved. `user_id` nullable to retain walk-in guest member without account. |
| **13** | `gymTrainers` | `gym_trainers` | Direct 1:1 table load. `profile_id` added linking to `user_profiles.id = 'trainer-1'`. | 2 trainer records preserved. Qualifications mapped to `TEXT[]`; reviews to `JSONB`. |
| **14** | `gymAnnouncements`| `gym_announcements` | Direct 1:1 table load. Scoped by `gym_id`. Priority mapped to check constraint. | 2 announcements preserved with author details and broadcast text. |
| **15** | `gymCompetitions` | `gym_competitions` | Direct 1:1 table load. Leaderboard participants array preserved as `JSONB`. | 1 active gym competition preserved with scoring metrics and date ranges. |
| **16** | `subscriptionPlans`| `subscription_plans`| Direct 1:1 table load. Platform SaaS pricing tiers for gym owners. | 6 subscription tiers preserved with whole rupee pricing and feature arrays. |
| **17** | `payments` | `payments` | Direct 1:1 table load. Razorpay order and payment IDs unique. Currency default 'INR'. | 45 platform subscription payment records preserved with transaction history. |
| **18** | `notifications` | `notifications` | Direct 1:1 table load. Scoped to recipient `user_id`. Read status boolean. | 94 notifications preserved with read/unread flags and message payloads. |
| **19** | `auditLogs` | `audit_logs` | Direct 1:1 table load. Actor and gym references nullable. IP address field mapped. | 663 security and governance audit entries preserved with diff snapshots. |
| **20** | `chatMessages` | `chat_messages` | Object map keyed by `userId` normalized to relational rows with `user_id` FK. | 7 AI dialog exchanges preserved with timestamps and role indicators. |
| **21** | `gymMessages` | `gym_messages` | Direct 1:1 table load. Scoped by `gym_id` and channel. | 4 community and staff chat messages preserved with sender credentials. |
| **22** | `gymInvoices` | `gym_invoices` | Direct 1:1 load. Customer name and email captured as immutable historical snapshot. | 7 billing invoices preserved with due dates, amounts, and receipt numbers. |
| **23** | `gymPayments` | `gym_payments` | Direct 1:1 load. Scoped by `gym_id`. Payment methods validated via check constraint. | 11 offline/online gym fee payments preserved with receipt numbers. |
| **24** | `gymAttendance` | `gym_attendance` | Direct 1:1 load. Scoped by `gym_id` and check-in timestamp. | 14 check-in logs preserved with physical arrival and departure times. |
| **25** | `gymExpenses` | `gym_expenses` | Direct 1:1 load. Overhead categories validated via check constraint. | 4 operational expense entries preserved with cashier/staff attribution. |
| **26** | `gymPlans` | `gym_plans` | Direct 1:1 load. Composite unique key `(gym_id, id)` added to enforce cross-gym integrity. | 3 facility plans preserved with monthly fee, billing cycle, and feature lists. |
| **27** | `ptPackages` | `pt_packages` | Direct 1:1 load. Composite unique key `(gym_id, id)` added. Pricing in INR. | 3 personal training packages preserved with session counts and validity days. |
| **28** | `ptSessions` | `pt_sessions` | Direct 1:1 load. Composite FKs enforce trainer and member belong strictly to session gym. | 3 PT appointments preserved with session duration and trainer notes. |
| **29** | `trainerAvailabilities` | `trainer_availabilities` | Direct 1:1 load. Scoped to `gym_trainers(id)`. Time slots preserved in `JSONB`. | 2 trainer shift schedules preserved with working days and client limits. |
| **30** | `gymClaims` | `gym_claims` | Direct 1:1 load. Connects disputed gyms with claimant users and business proofs. | 2 gym ownership claims preserved with verification workflow states. |
| **31** | `gymBrandings` | `gym_brandings` | Object map keyed by `gymId` normalized into 1:1 facility branding rows. | 2 facility branding configurations preserved with hex color themes and logos. |
| **32** | `gymGalleries` | `gym_gallery_items`| Object map containing gallery photo arrays normalized to individual image rows. | 1 gallery photo entry preserved with display ordering and asset URLs. |
| **33** | `teamMembers` | `team_members` | Direct 1:1 load. Unique constraint on `(email, gym_id)` prevents duplicate invites. | 33 staff records preserved with granular permission matrices and roles. |
| **34** | `teamInvites` | `team_invites` | Direct 1:1 load. Unique invite tokens with expiration timestamps. | 31 staff onboarding invites preserved with invite tokens and expiration dates. |
| **35** | `whatsappIntegrations` | `whatsapp_integrations` | Object map keyed by `gymId` normalized to 1:1 facility integration rows. | 2 Meta WhatsApp API configurations preserved with WABA IDs and phone IDs. |
| **36** | `whatsappConsentRecords` | `whatsapp_consent_records`, `whatsapp_consent_audit` | Direct 1:1 load. Promotional consent defaulted to FALSE. Consent changes tracked in audit table. | 4 member WhatsApp consent records preserved with granular category preferences. |
| **37** | `whatsappTemplates` | `whatsapp_templates`| Direct 1:1 load. Approved Meta templates with language codes and categories. | 4 message templates preserved with variable mappings and button actions. |
| **38** | `whatsappCampaigns` | `whatsapp_campaigns`| Direct 1:1 load. Broadcast campaigns with media URLs and audience filters. | 5 facility campaigns preserved with delivery analytics and poster graphics. |
| **39** | `whatsappMessageLogs`| `whatsapp_message_logs` | Direct 1:1 load. Masked recipient phone numbers and delivery audit records. | 12 message delivery audit records preserved with Meta provider message IDs. |
| **40** | `whatsappAutomationSettings` | `whatsapp_automation_settings` | Object map keyed by `gymId` normalized to 1:1 facility automation rules. | 1 facility automation config preserved with quiet hours and trigger rules. |
| **41** | `gymDesignTemplates`| `gym_design_templates` | Direct 1:1 load. Social media festival graphics and banner typography. | 7 creative studio templates preserved with CSS theme palettes and layouts. |
| **42** | `dynamicMissions` | `dynamic_missions` | Direct 1:1 load. Daily and weekly quest definitions with XP rewards. | 5 mission configurations preserved with difficulty tiers and criteria rules. |
| **43** | `pointTransactions`| `point_transactions`| Direct 1:1 load. XP reward ledger connected to users and completed challenges. | 2 XP transaction records preserved with earning reasons and timestamps. |
| **44** | `userMissionProgress`| `user_mission_progress` | Direct 1:1 load. Composite unique key `(user_id, mission_id, period_key)`. | 3 mission tracking records preserved with current progress percentages. |
| **45** | `permanentIds` | `permanent_ids` | Direct 1:1 load. Immutable tracking register with entity type check constraints. | 8 permanent tracking IDs preserved with allocated timestamps and target links. |
| **46** | `gymEntitlements` | `gym_entitlements` | Object map keyed by `gymId` normalized into 1:1 gym quota rows. FK to `subscription_plans`. | 2 facility entitlement records preserved with member/staff ceiling caps. |
| **47** | `platformStaffRoles` | `platform_staff_roles` | Direct 1:1 load. Platform operator permission matrices and system roles. | 2 operator role profiles preserved with granular permission arrays. |
| **48** | `gymGroupClasses` | `gym_group_classes`, `class_enrollments` | Group classes retained in `gym_group_classes`; `enrolledMemberIds` normalized into `class_enrollments`. | 4 classes preserved. Embedded member arrays transformed to relational bookings. |

---

## 13. INDEX AND PERFORMANCE STRATEGY

To maintain high throughput across 53 tables under concurrent load:
1. **Multi-Tenant Composite Indexes:** All gym-scoped tables feature leading `gym_id` indexes to optimize queries filtered by tenant:
   - `CREATE INDEX idx_gym_members_gym ON gym_members(gym_id, status);`
   - `CREATE INDEX idx_pt_sessions_gym ON pt_sessions(gym_id, scheduled_at);`
   - `CREATE INDEX idx_gym_attendance_gym_date ON gym_attendance(gym_id, date);`
2. **Foreign Key Performance Indexes:** Every foreign key column in PostgreSQL requires an explicit index to prevent table-level locks during cascade operations:
   - `CREATE INDEX idx_user_gym_access_user ON user_gym_access(user_id);`
   - `CREATE INDEX idx_gyms_owner_id ON gyms(owner_id);`
   - `CREATE INDEX idx_payments_user ON payments(user_id);`
3. **Partial Unique Indexes:** Used to enforce conditional business rules without table overhead:
   - Duplicate class bookings: `CREATE UNIQUE INDEX uq_enrollment_registered ON class_enrollments(class_id, user_id) WHERE user_id IS NOT NULL AND status IN ('confirmed', 'attended');`
   - Guest bookings: `CREATE UNIQUE INDEX uq_enrollment_guest_phone ON class_enrollments(class_id, guest_phone) WHERE user_id IS NULL AND status IN ('confirmed', 'attended');`
   - Daily logs: `CREATE UNIQUE INDEX uq_nutrition_user_date ON nutrition_logs(user_id, date);`
4. **JSONB GIN Indexing:** High-volume structured document fields are accelerated via GIN indexes:
   - `CREATE INDEX idx_audit_logs_details ON audit_logs USING GIN (details);`
   - `CREATE INDEX idx_exercises_instructions ON exercises USING GIN (to_tsvector('english', instructions));`

---

## 14. MIGRATION SEQUENCE (9 PHASES)

To prevent foreign-key constraint violations during initial data load, tables must be populated in strict dependency order across 9 phases:

```mermaid
flowchart TD
    P1["Phase 1: Platform Core<br/>users, exercises, subscription_plans, platform_staff_roles"] --> P2["Phase 2: Profiles & Tenants<br/>user_profiles, gyms, permanent_ids"]
    P2 --> P3["Phase 3: Tenant Config & Staff<br/>gym_brandings, gym_entitlements, gym_plans, team_members, team_invites, user_gym_access"]
    P3 --> P4["Phase 4: Trainers & Catalogs<br/>gym_trainers, trainer_availabilities, pt_packages, gym_design_templates, achievements, dynamic_missions, fitness_challenges"]
    P4 --> P5["Phase 5: Members & Classes<br/>gym_members, gym_group_classes, class_enrollments, pt_sessions"]
    P5 --> P6["Phase 6: Billing & Invoicing<br/>gym_invoices, gym_payments, gym_expenses, payments, webhook_events"]
    P6 --> P7["Phase 7: Operations & Attendance<br/>gym_attendance, gym_announcements, gym_messages, gym_competitions, gym_gallery_items, gym_claims"]
    P7 --> P8["Phase 8: Fitness Tracking & Gamification<br/>workout_programs, workout_history, nutrition_logs, body_measurements, progress_photos, user_achievements, user_mission_progress, point_transactions"]
    P8 --> P9["Phase 9: Communications & WhatsApp<br/>notifications, audit_logs, chat_messages, whatsapp_integrations, whatsapp_templates, whatsapp_consent_records, whatsapp_consent_audit, whatsapp_campaigns, whatsapp_message_logs, whatsapp_automation_settings"]
```

---

## 15. DATA PRESERVATION AND ROLLBACK STRATEGY

### 15.1 Dual-Write Repository Abstraction
During Phase 4 cutover, the backend `DatabaseStore` will implement an adapter interface capable of dual-writing to both `server/data/db.json` and PostgreSQL:
```typescript
export interface IDataStore {
    getUsers(): Promise<User[]>;
    getUserById(id: string): Promise<User | null>;
    saveUser(user: User): Promise<void>;
    // ...
}
```
1. **Shadow Mode:** All reads originate from `db.json`; all mutations write synchronously to `db.json` and asynchronously to PostgreSQL. Divergence is flagged in audit logs.
2. **Verification Gate:** Automated comparison script verifies 100% row parity, checksum parity, and relational integrity.
3. **Primary Cutover:** Reads flip to PostgreSQL. Writes remain dual-written for a 7-day soaking period.
4. **Final Deprecation:** `db.json` retired to read-only cold backup archive.

### 15.2 Verification Queries
```sql
-- Parity Check: Verify 157 users migrated
SELECT count(*) AS total_users FROM users;

-- Parity Check: Verify 158 user profiles migrated
SELECT count(*) AS total_profiles FROM user_profiles;

-- Integrity Check: Verify trainer-1 is unlinked without errors
SELECT id, full_name, user_id FROM user_profiles WHERE id = 'trainer-1';
SELECT id, name, gym_id, user_id, profile_id FROM gym_trainers WHERE id = 'trainer-1';

-- Integrity Check: Verify unclaimed gym-titan-2
SELECT id, name, owner_id, verification_status FROM gyms WHERE id = 'gym-titan-2';
```

---

## 16. REMAINING LIMITATIONS AND RISKS

| Identified Risk | Severity | Root Cause | Implemented Architecture Mitigation |
| :--- | :---: | :--- | :--- |
| **High-Concurrency Class Row Locks** | Low | `SELECT ... FOR UPDATE` on `gym_group_classes` serializes bookings for that class. | Lock duration is bounded strictly to < 5ms (single PK index lookup, arithmetic capacity check, and integer increment). High-throughput read queries use non-locking SELECT. |
| **Connection Pool Exhaustion** | Medium | Long-running queries in high-concurrency environments could exhaust `pg-pool` connections. | Recommended PgBouncer sidecar container operating in `transaction` mode. RLS policies rely strictly on transaction-scoped `SET LOCAL` variables, which are 100% compatible with transaction-mode pooling. |
| **Client PII Exposure via Webhooks** | Low | Unsanitized webhook payloads logging full customer names or phone numbers. | Sensitive webhook payload parameters in `webhook_events` are masked before persistence. WhatsApp recipient logs store masked phone numbers (`+91 98*** **210`). |
| **Unlinked Profile Claim Race** | Low | Two simultaneous requests attempting to claim `trainer-1` profile. | Stored procedure `app.claim_trainer_profile` runs in an atomic transaction with `SELECT ... FOR UPDATE` on `user_profiles`, guaranteeing serial claim resolution. |

---

## 17. FINAL CORRECTION CHECKLIST

- [x] **53-Table Inventory:** Complete 53-table catalog matching all 48 audited entities plus 5 normalized junction/ledger tables.
- [x] **Full DDL Specification:** Every table includes explicit PostgreSQL column types, primary keys, foreign keys, unique constraints, check constraints, default values, and indexes.
- [x] **Orphan Trainer Resolution (`trainer-1`):** `user_profiles.user_id` made nullable; `gym_trainers.profile_id` added; zero synthetic accounts or passwords created. Documented secure post-migration OTP claim flow.
- [x] **Cross-Gym Relational Integrity:** Enforced via composite unique constraints `(gym_id, id)` and composite foreign keys `(gym_id, <entity>_id)` across classes, sessions, enrollments, plans, and trainers.
- [x] **Row-Level Security Hardening:** Eliminated untrusted caller-controlled boolean `app.is_super_admin`. Verified super admin status against database record via `SECURITY DEFINER` function. Full SELECT/INSERT/UPDATE/DELETE policies defined for all 23 gym tables.
- [x] **Group Class Access Scoping:** Eliminated global public class leakage. Scoped class visibility to facility members or active gym storefront context (`gym_id = app.current_gym_id()`).
- [x] **Payment Webhook Processing:** Implemented 5-state machine (`created`, `processing`, `processed`, `ignored`, `failed`). Row-level locking via `SELECT ... FOR UPDATE`. Status only set to `processed` upon successful business commit. Exponential backoff retries.
- [x] **Guest Booking Concurrency:** Overbooking race conditions resolved via `SELECT ... FOR UPDATE` capacity locks on `gym_group_classes`. Contact privacy protected. Account conversion procedure defined.
- [x] **Complete Relationship Catalog:** Detailed matrix of all foreign keys, composite FKs, nullable FKs, deliberate immutable snapshots, and documented exceptions.
- [x] **Complete Mermaid ER Diagram:** Valid Mermaid diagram illustrating all 53 tables, relationships, cardinalities, and tenant boundary groupings.
- [x] **48-Entity Mapping Matrix:** Complete table mapping all 48 JSON entities with normalization transformations, JSONB justifications, and zero-loss guarantees.
- [x] **Zero Code or Database Mutation:** Verified that zero application source code, dependencies, or live database files were modified during this Step 2 design task.

---

### STOP CONDITION COMPLIANCE

> [!IMPORTANT]
> This completes the design-only, read-only corrections for **Step 2 — PostgreSQL Database Schema Design**.  
> In compliance with strict project instructions:
> - **Step 3 (PostgreSQL Setup)** has **NOT** been started.
> - No Supabase projects, PostgreSQL instances, or live databases have been created or connected.
> - No database packages (`drizzle-orm`, `pg`, `prisma`) have been installed.
> - The live application and `server/data/db.json` remain untouched and operational.
> - Awaiting project owner review and explicit authorization before proceeding to Step 3.
"""
