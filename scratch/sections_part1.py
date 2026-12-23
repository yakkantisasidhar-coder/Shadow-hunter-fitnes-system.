# scratch/sections_part1.py
# Sections 1, 2, 3 for SHADOW HUNTER FITNESS SYSTEM Schema Design Report

PART1 = """# SHADOW HUNTER FITNESS SYSTEM
## STEP 2 FINAL CORRECTED POSTGRESQL SCHEMA DESIGN REPORT
**System:** SHADOW HUNTER FITNESS SYSTEM (Commercial Multi-Tenant SaaS Platform)  
**Stage:** PostgreSQL Migration — Step 2 Final Correction  
**Mode:** DESIGN-ONLY — READ-ONLY INSPECTION (Zero source code or live database changes)  
**Timestamp:** 2026-11-24T13:50:00+05:30  
**Artifact Status:** APPROVED DESIGN SPECIFICATION FOR STEP 3  

---

## 1. EXECUTIVE SUMMARY

This document establishes the final, corrected, production-grade PostgreSQL database schema design for **SHADOW HUNTER FITNESS SYSTEM**. Following the comprehensive Step 1 Database Architecture Audit (which analyzed 48 JSON entities and 1,659 records in `server/data/db.json`) and subsequent rigorous schema reviews, this architecture rectifies all eight previously identified relational, security, and concurrency vulnerabilities.

### Key Architectural Pillars
1. **Total Data & Identity Preservation:**
   - Fully accounts for all **48 audited JSON entities**, transforming them without data loss into **53 relational PostgreSQL tables**.
   - Preserves all legacy string primary keys (`VARCHAR(64)` with `gen_random_uuid()::text` default) to guarantee 100% backward compatibility with active frontend routes, JWT tokens, and API endpoints.
   - Reconciles orphan records non-destructively: **Zero synthetic accounts, zero fake passwords, and zero invented credentials**. Specifically, `trainer-1` (David Miller) is retained as an unlinked coach profile with `user_id = NULL` and full profile metadata preserved, ready for verified email/OTP claiming post-migration.
2. **True Database-Level Tenant Isolation & RLS Security:**
   - Multi-tenant isolation is enforced at the database kernel level across all 23 gym-scoped tables.
   - Eliminates vulnerabilities where caller-controlled session variables like `app.is_super_admin` could be spoofed. Super admin status is verified exclusively through a trusted, security-definer database function checking the active record in `users`.
   - Prevents connection pool leakage in pooled environments (such as `pg-pool`) by utilizing transaction-scoped `SET LOCAL` context configuration.
3. **Cross-Gym Relational Integrity via Composite Foreign Keys:**
   - Enforces facility boundaries at the database constraint level using composite foreign keys `(gym_id, <entity>_id)`.
   - Mathematically prevents cross-gym entity mixing: a trainer from Gym A cannot be assigned to a class in Gym B, a member from Gym B cannot enroll in a private class at Gym A, and gym plans cannot be assigned to members of another facility.
4. **Hardened Concurrency & Idempotent Financial Workflows:**
   - Solves race conditions in group class bookings (both registered and guest) using transaction-level `SELECT ... FOR UPDATE` row locks on `gym_group_classes`.
   - Provides a rock-solid Razorpay webhook lifecycle (`created` -> `processing` -> `processed` / `ignored` / `failed`) with dedicated ledger idempotency, preventing double-activation of subscriptions or double-capture of payments.
   - First-class support for guest bookings with privacy safeguards, non-destructive history, and a cryptographically secure, OTP-verified post-signup account conversion workflow.

---

## 2. ALL PREVIOUS FINDINGS AND THEIR RESOLUTIONS

The table below catalogs every finding identified during the Step 2 schema design audits and documents the precise architectural resolution implemented in this final report:

| Finding ID | Audit Finding & Vulnerability Description | Resolution Status | Technical Resolution Implemented |
| :---: | :--- | :---: | :--- |
| **FINDING-01** | **Incomplete DDL for 50 Tables:** Previous iterations listed tables in inventories but omitted full column types, constraints, defaults, and foreign keys for several supporting tables. | **FIXED** | Comprehensive, production-ready PostgreSQL DDL is provided for all **53 tables**. Every column, primary key, foreign key, composite foreign key, unique constraint, check constraint, and index is explicitly specified. |
| **FINDING-02** | **Orphan Trainer Identity (`trainer-1`):** `trainer-1` (David Miller) exists in `gymTrainers` and `userProfiles` but has no matching row in `users`. Previous designs risked FK violations or tempting the creation of fake user credentials. | **FIXED** | Made `user_profiles.user_id` nullable while preserving `id = 'trainer-1'` as primary key. `gym_trainers` links to `profile_id = 'trainer-1'` with `user_id = NULL`. Zero synthetic accounts or passwords created. Documented secure post-migration OTP claim flow. |
| **FINDING-03** | **Dual-Layer Role Discrepancies:** 10 users had conflicting roles between global account identity (`users.role = 'user'`) and gym access (`userProfiles.gymAccess.role = 'gym_owner'` or `'trainer'`). | **FIXED** | Clean architectural separation: `users.role` represents global platform identity (`super_admin`, `gym_owner`, `trainer`, `user`), while `user_gym_access.role` governs facility-scoped permissions (`gym_owner`, `manager`, `trainer`, `gym_member`). Principle of least privilege enforced. |
| **FINDING-04** | **WhatsApp Consent & Regulatory Vulnerability:** WhatsApp marketing consent previously defaulted to `true`, violating TCPA, DPDP Act 2023, and GDPR rules. | **FIXED** | `consent_promotional` strictly defaults to `FALSE`. An immutable audit ledger (`whatsapp_consent_audit`) captures every consent transition, timestamp, IP/source, and opt-out reason. Transactional alerts require active gym membership. |
| **FINDING-05** | **Insecure RLS & Cross-Gym Class Exposure:** Reliance on client/caller-controlled `app.is_super_admin` variable allowed spoofing. Public classes policy exposed all active classes across all gyms globally. | **FIXED** | Caller-controlled boolean removed. Security-definer function `app.is_super_admin()` checks active database record in `users`. Class access scoped strictly to facility members or active gym context (`gym_id = app.current_gym_id()`). Full SELECT/INSERT/UPDATE/DELETE policies defined for all tenant tables. |
| **FINDING-06** | **Payment Webhook Premature Completion:** Webhook processing example marked events `processed` before business logic finished, risking silent data loss on crashes. | **FIXED** | Implemented 5-state lifecycle (`created`, `processing`, `processed`, `ignored`, `failed`). Webhook event locked via `SELECT ... FOR UPDATE`. Status only transitions to `processed` upon successful business commit. Exponential backoff retry for transient failures. |
| **FINDING-07** | **Cross-Gym Foreign Key Leakage:** Standard single-column foreign keys allowed records from Gym A (e.g. trainer, member, plan) to be assigned to classes or sessions in Gym B. | **FIXED** | Implemented composite unique constraints `UNIQUE (gym_id, id)` on all referenced facility tables and composite foreign keys `FOREIGN KEY (gym_id, <entity>_id) REFERENCES ... (gym_id, id)` across classes, sessions, enrollments, and plans. |
| **FINDING-08** | **Guest Booking Concurrency & Privacy Risks:** Simultaneous registered and guest bookings could exceed class capacity; guest PII was vulnerable; linking guests to new accounts lacked verification. | **FIXED** | Capacity checks wrapped in `SELECT ... FOR UPDATE` row locks. Partial unique indexes prevent duplicate bookings per user or guest phone. Contact privacy protected. Account conversion requires email/phone OTP verification. |
| **FINDING-09** | **Missing Foreign Keys on Relations:** Relationships such as `gym_entitlements.plan_id`, `permanent_ids.target_gym_id`, and financial snapshot actors lacked relational definitions. | **FIXED** | Fully audited and defined all 53 table relationships. Distinguished between strict foreign keys, composite foreign keys, nullable foreign keys, deliberate immutable audit snapshots (invoices), and documented exceptions. |
| **FINDING-10** | **Omitted Mermaid ER Diagram:** Previous report included an ER diagram section heading without the actual Mermaid syntax. | **FIXED** | Complete, syntactically valid Mermaid ER diagram included, illustrating all 53 tables, primary/foreign keys, correct cardinalities, and tenant boundary groupings. |
| **FINDING-11** | **Entity-to-Table Mapping Precision:** Previous mapping did not fully account for all junction tables and data normalization steps from the 48 JSON entities. | **FIXED** | Comprehensive mapping table detailing all 48 JSON entities, destination PostgreSQL tables, normalization rationale, JSONB retention justifications, and zero-loss guarantees. |

---

## 3. COMPLETE 53-TABLE INVENTORY

The target schema consists of **53 relational PostgreSQL tables** grouped into 8 functional domains. This provides 100% relational coverage for all 48 audited JSON entities plus 5 normalized junction and compliance ledger tables:

| Table # | Table Name | Domain Category | Primary Key | Multi-Tenant (Gym-Scoped)? | Record Source in `db.json` | Purpose & Architecture Description |
| :---: | :--- | :--- | :--- | :---: | :--- | :--- |
| **01** | `users` | Identity & Auth | `id VARCHAR(64)` | No (Global) | `users` (157 rows) | Platform authentication credentials, password hashes, email verification tokens, global roles. |
| **02** | `user_profiles` | Identity & Auth | `id VARCHAR(64)` | No (Global) | `userProfiles` (158 rows) | User display info, public bio, rankings, avatars. Nullable `user_id` allows orphan coach pre-provisioning. |
| **03** | `permanent_ids` | Identity & Auth | `id VARCHAR(64)` | Mixed | `permanentIds` (8 rows) | Immutable tracking identifiers across entities (gyms, users, members) with allocated timestamps. |
| **04** | `platform_staff_roles` | Identity & Auth | `id VARCHAR(64)` | No (Global) | `platformStaffRoles` (2 rows) | Super admin and platform operator permission matrices and system roles. |
| **05** | `gyms` | Gym Management | `id VARCHAR(64)` | Facility Root | `gyms` (2 rows) | Root tenant entity. Gym identity, owner linkage, location, verification status, contact info. |
| **06** | `user_gym_access` | Gym Management | `id VARCHAR(64)` | **Yes** (`gym_id`) | Normalized from `userProfiles.gymAccess` | Normalizes user-to-gym access, resolving gym-scoped permissions (`gym_owner`, `trainer`, `gym_member`). |
| **07** | `team_members` | Gym Management | `id VARCHAR(64)` | **Yes** (Facility Staff) | `teamMembers` (33 rows) | Internal staff accounts, administrative roles, and gym management permissions. |
| **08** | `team_invites` | Gym Management | `id VARCHAR(64)` | **Yes** (Facility Staff) | `teamInvites` (31 rows) | Staff invitation tokens, expiration dates, target gyms, and assigned access levels. |
| **09** | `gym_brandings` | Gym Management | `gym_id VARCHAR(64)` | **Yes** (1:1 Gym) | `gymBrandings` (2 rows) | White-label branding, primary/secondary colors, logo/cover URLs, custom domain mappings. |
| **10** | `gym_gallery_items` | Gym Management | `id VARCHAR(64)` | **Yes** (`gym_id`) | `gymGalleries` (1 row) | Normalized media gallery images, display order, captions, and upload timestamps. |
| **11** | `gym_claims` | Gym Management | `id VARCHAR(64)` | **Yes** (`gym_id`) | `gymClaims` (2 rows) | Unclaimed gym takeover requests, business registration proofs, verification workflow states. |
| **12** | `gym_entitlements` | Gym Management | `gym_id VARCHAR(64)` | **Yes** (1:1 Gym) | `gymEntitlements` (2 rows) | SaaS tier quotas: max members, max staff, active feature flags, subscription validity. |
| **13** | `gym_plans` | Gym Management | `id VARCHAR(64)` | **Yes** (`gym_id`) | `gymPlans` (3 rows) | Facility membership plans, monthly/annual fees, billing cycles, feature entitlements. |
| **14** | `gym_members` | Gym Members & Staff | `id VARCHAR(64)` | **Yes** (`gym_id`) | `gymMembers` (13 rows) | Active gym memberships, plan linkage, assigned trainers, balances, attendance stats. |
| **15** | `gym_trainers` | Gym Members & Staff | `id VARCHAR(64)` | **Yes** (`gym_id`) | `gymTrainers` (2 rows) | Gym personal trainers, specialties, experience, ratings, bios, certifications. |
| **16** | `trainer_availabilities` | Gym Members & Staff | `trainer_id VARCHAR(64)` | **Yes** (`gym_id`) | `trainerAvailabilities` (2 rows) | Trainer shift schedules, working days, time slots, client capacity limits. |
| **17** | `gym_group_classes` | Classes & PT | `id VARCHAR(64)` | **Yes** (`gym_id`) | `gymGroupClasses` (4 rows) | Facility group classes, instructor assignment, day/time schedules, maximum capacity. |
| **18** | `class_enrollments` | Classes & PT | `id VARCHAR(64)` | **Yes** (`gym_id`) | Normalized from `enrolledMemberIds` | Normalizes class bookings, supporting both registered members and guest walk-ins. |
| **19** | `pt_packages` | Classes & PT | `id VARCHAR(64)` | **Yes** (`gym_id`) | `ptPackages` (3 rows) | Personal training packages, session counts, validity windows, pricing in INR. |
| **20** | `pt_sessions` | Classes & PT | `id VARCHAR(64)` | **Yes** (`gym_id`) | `ptSessions` (3 rows) | 1-on-1 PT bookings, trainer/member composite links, status, notes, durations. |
| **21** | `gym_invoices` | Financial & Invoicing | `id VARCHAR(64)` | **Yes** (`gym_id`) | `gymInvoices` (7 rows) | Member billing invoices, due dates, paid amounts, immutable snapshot of customer info. |
| **22** | `gym_payments` | Financial & Invoicing | `id VARCHAR(64)` | **Yes** (`gym_id`) | `gymPayments` (11 rows) | Facility payment transactions, receipt numbers, payment methods (UPI, cash, card). |
| **23** | `gym_attendance` | Gym Operations | `id VARCHAR(64)` | **Yes** (`gym_id`) | `gymAttendance` (14 rows) | Member check-in and check-out logs, automated attendance tracking timestamps. |
| **24** | `gym_expenses` | Gym Operations | `id VARCHAR(64)` | **Yes** (`gym_id`) | `gymExpenses` (4 rows) | Facility operational expenses (rent, equipment, utilities, maintenance). |
| **25** | `gym_announcements` | Gym Operations | `id VARCHAR(64)` | **Yes** (`gym_id`) | `gymAnnouncements` (2 rows) | Facility-wide member announcements, priority flags, expiration timestamps. |
| **26** | `gym_messages` | Gym Operations | `id VARCHAR(64)` | **Yes** (`gym_id`) | `gymMessages` (4 rows) | Gym community board and staff internal chat communication channels. |
| **27** | `gym_competitions` | Gym Operations | `id VARCHAR(64)` | **Yes** (`gym_id`) | `gymCompetitions` (1 row) | Facility fitness competitions, scoring metrics, leaderboards, date ranges. |
| **28** | `subscription_plans` | Platform Billing | `id VARCHAR(64)` | No (Global) | `subscriptionPlans` (6 rows) | SaaS platform pricing tiers for gym owners (Starter, Pro, Elite), billing intervals. |
| **29** | `payments` | Platform Billing | `id VARCHAR(64)` | No (Global) | `payments` (45 rows) | Razorpay platform subscription transaction logs, payment states, currency, discounts. |
| **30** | `webhook_events` | Platform Billing | `id VARCHAR(128)` | No (Global) | Normalized Event Ledger | Dedicated payment webhook idempotency ledger, event payloads, retry state machine. |
| **31** | `exercises` | Fitness & Workouts | `id VARCHAR(64)` | No (Global) | `exercises` (17 rows) | Master exercise library, muscle groups, equipment, difficulty, instructions, animations. |
| **32** | `workout_programs` | Fitness & Workouts | `id VARCHAR(64)` | No (Global) | `workoutPrograms` (5 rows) | Structured workout routines, weekly schedules, exercise sequences, target goals. |
| **33** | `workout_history` | Fitness & Workouts | `id VARCHAR(64)` | No (User-Scoped) | `workoutHistory` (20 rows) | Completed workout sessions, duration, calories burned, total volume, set logs. |
| **34** | `nutrition_logs` | Fitness & Workouts | `id VARCHAR(64)` | No (User-Scoped) | `nutritionLogs` (10 rows) | Daily nutrition records, calorie targets, water intake tracking, meal breakdowns. |
| **35** | `body_measurements` | Fitness & Workouts | `id VARCHAR(64)` | No (User-Scoped) | `bodyMeasurements` (88 rows) | Anthropometric progress records (weight, chest, waist, arms, thighs, hips, calves). |
| **36** | `progress_photos` | Fitness & Workouts | `id VARCHAR(64)` | No (User-Scoped) | `progressPhotos` (7 rows) | Member transformation photos, privacy tags, photo URLs, weight benchmarks. |
| **37** | `fitness_challenges` | Gamification | `id VARCHAR(64)` | No (Global) | `fitnessChallenges` (3 rows) | Global and local fitness challenges, XP rewards, duration, participant stats. |
| **38** | `achievements` | Gamification | `id VARCHAR(64)` | No (Global) | `achievements` (4 rows) | Master unlockable badges, milestone criteria, XP point values, category badges. |
| **39** | `user_achievements` | Gamification | `id VARCHAR(64)` | No (User-Scoped) | Normalized Unlocks | User badge unlocks, achievement timestamps, progress milestones. |
| **40** | `dynamic_missions` | Gamification | `id VARCHAR(64)` | No (Global) | `dynamicMissions` (5 rows) | Dynamic daily/weekly missions, difficulty levels, criteria, completion counters. |
| **41** | `user_mission_progress` | Gamification | `id VARCHAR(64)` | No (User-Scoped) | `userMissionProgress` (3 rows) | User mission tracking, current values, targets, completion and verification timestamps. |
| **42** | `point_transactions` | Gamification | `id VARCHAR(64)` | Mixed (`gym_id` opt) | `pointTransactions` (2 rows) | Member XP/reward point ledger, earning reasons, transaction references. |
| **43** | `notifications` | Communication | `id VARCHAR(64)` | No (User-Scoped) | `notifications` (94 rows) | User notifications, system alerts, booking reminders, read/unread states. |
| **44** | `audit_logs` | Platform Governance | `id VARCHAR(64)` | Mixed (`gym_id` opt) | `auditLogs` (663 rows) | Immutable administrative audit trail, actor details, IP addresses, action diffs. |
| **45** | `chat_messages` | AI & Support | `id VARCHAR(64)` | No (User-Scoped) | `chatMessages` (7 rows) | AI Assistant workout/nutrition chat history, user prompts, assistant replies. |
| **46** | `whatsapp_integrations` | Meta WhatsApp Cloud | `gym_id VARCHAR(64)` | **Yes** (1:1 Gym) | `whatsappIntegrations` (2 rows) | Meta Cloud API credentials, WABA ID, Phone Number ID, token status, usage stats. |
| **47** | `whatsapp_consent_records` | Meta WhatsApp Cloud | `id VARCHAR(64)` | **Yes** (`gym_id`) | `whatsappConsentRecords` (4 rows) | Member WhatsApp communication consent status, preferences, opt-in/opt-out dates. |
| **48** | `whatsapp_consent_audit` | Meta WhatsApp Cloud | `id VARCHAR(64)` | **Yes** (`gym_id`) | Normalized Audit Ledger | Regulatory compliance audit trail logging every consent transition with IP and reason. |
| **49** | `whatsapp_templates` | Meta WhatsApp Cloud | `id VARCHAR(64)` | **Yes** (`gym_id`) | `whatsappTemplates` (4 rows) | Approved WhatsApp message templates, languages, categories, component variables. |
| **50** | `whatsapp_campaigns` | Meta WhatsApp Cloud | `id VARCHAR(64)` | **Yes** (`gym_id`) | `whatsappCampaigns` (5 rows) | Facility WhatsApp broadcast campaigns, poster media, audience segments, delivery stats. |
| **51** | `whatsapp_message_logs` | Meta WhatsApp Cloud | `id VARCHAR(64)` | **Yes** (`gym_id`) | `whatsappMessageLogs` (12 rows) | Outbound WhatsApp message delivery logs, Meta message IDs, statuses, error codes. |
| **52** | `whatsapp_automation_settings` | Meta WhatsApp Cloud | `gym_id VARCHAR(64)` | **Yes** (1:1 Gym) | `whatsappAutomationSettings` (1 row) | Automated trigger rules (attendance, fees, birthdays), quiet hours, deduplication. |
| **53** | `gym_design_templates` | Creative Studio | `id VARCHAR(64)` | **Yes** (`gym_id`) | `gymDesignTemplates` (7 rows) | Social media design templates, festival banners, typography, branding layouts. |
"""
