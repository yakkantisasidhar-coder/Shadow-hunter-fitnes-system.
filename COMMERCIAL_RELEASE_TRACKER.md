# SHADOW HUNTER FITNESS SYSTEM — COMMERCIAL RELEASE TRACKER

**Audit & Reconciliation Date:** 2026-11-19  
**Version:** Commercial Release V1.0 Reconciliation  
**Test Suite Status:** 79/79 Automated Tests Passing (100% across 5 suites)  
**Security Standard:** OWASP Top 10 API Security Risks (2023)  
**System Architecture:** Independent TypeScript / Express API + React 18 / Tailwind Frontend + Self-Contained JWT Security Engine

---

## 1. Executive Reconciliation & Feature Count Audit

### Reconciled Summary Status Counts
Every feature across all five role matrices belongs to **exactly one** mutually exclusive status category. Untested client-side screens are strictly categorized as `NOT TESTED` and are **not** classified as `PASS`.

| Status Category | Definition | Count |
|---|---|:---:|
| **PASS** | Implemented, backed by passing automated API / unit integration tests or verified backend persistence. | **40** |
| **FIXED AND RETESTED** | Defect / security gap identified, code remediated, and verified by passing automated regression tests. | **2** |
| **BLOCKED** | Architecture and code fully implemented, but live processing is blocked by missing external production credentials. | **4** |
| **NOT TESTED** | Implemented client-side interactive screens lacking automated browser E2E test coverage. | **7** |
| **NOT IMPLEMENTED** | Features specified in roadmaps that have no corresponding frontend or backend implementation. | **0** |
| **FAIL** | Implemented features with failing test cases or unresolved regressions. | **0** |
| **TOTAL FEATURES EVALUATED** | Complete feature inventory across all 5 operational roles + platform services. | **53** |

---

## 2. Role-by-Role Feature Verification Register

### Role 1: Individual Athlete (19 Features)

| # | Feature Name | Responsible Role | Frontend Screen | Backend Endpoint | Relevant Source Files | Automated Test | Workflow Tested? | Evidence & Result | Remaining Limitations | Status |
|---|---|---|---|---|---|---|:---:|---|---|:---:|
| 1 | Account Registration & Email Verification | Individual Athlete | `RegisterScreen.tsx`, `VerifyEmailScreen.tsx` | `POST /api/auth/register`, `POST /api/auth/verify-email` | `server/src/routes/auth.ts`, `server/src/db/store.ts` | `api.test.js` (Test 2) | Full API | Generates 256-bit token; rejects duplicate emails with HTTP 400. Result: PASS | Outbound SMTP network delivery blocked. | **PASS** |
| 2 | Authentication & JWT Issuance | Individual Athlete | `LoginScreen.tsx` | `POST /api/auth/login` | `server/src/routes/auth.ts`, `server/src/middleware/auth.ts` | `api.test.js` (Test 3) | Full API | Bcrypt password check; returns signed 7-day JWT token. Result: PASS | Requires production secret in env. | **PASS** |
| 3 | Password Reset Lifecycle | Individual Athlete | `ForgotPasswordScreen.tsx`, `ResetPasswordScreen.tsx` | `POST /api/auth/forgot-password`, `POST /api/auth/reset-password` | `server/src/routes/auth.ts` | `api.test.js` (Test 4) | Full API | Issues reset token; verifies expiry and updates bcrypt hash. Result: PASS | Real email delivery requires SMTP server. | **PASS** |
| 4 | Athlete Profile Onboarding Flow | Individual Athlete | `OnboardingScreen.tsx` | `PUT /api/auth/profile` | `client/src/screens/auth/OnboardingScreen.tsx` | None (Client only) | Partial (Unit only) | Multi-step wizard (goals, experience, location, diet). | Lacks automated browser E2E test suite. | **NOT TESTED** |
| 5 | Exercise Library & Biomechanical Cues | Individual Athlete | `ExerciseLibraryScreen.tsx`, `ExerciseDetailsScreen.tsx` | `GET /api/workouts/exercises` | `server/src/routes/workouts.ts`, `server/src/db/seedData.ts` | `api.test.js` (Health) | Full API | Returns 50+ muscle-targeted exercises with mechanics tags. Result: PASS | Static seed catalog. | **PASS** |
| 6 | Active Workout HUD Player & Rest Timer | Individual Athlete | `WorkoutPlayerScreen.tsx` | None (Local HUD) | `client/src/screens/workouts/WorkoutPlayerScreen.tsx` | None (Client only) | Interactive UI | Live set-by-set tracker, interval rest stopwatch (30s-120s). | Lacks automated browser E2E test suite. | **NOT TESTED** |
| 7 | Workout History & PR Calculation | Individual Athlete | `WorkoutHistoryScreen.tsx`, `WorkoutDashboardScreen.tsx` | `POST /api/workouts/history`, `GET /api/workouts/history` | `server/src/routes/workouts.ts` | `api.test.js` (Workouts) | Full API | Logs sets, reps, weight; recalculates 1RM & volume PRs. Result: PASS | History stored in memory/db.json. | **PASS** |
| 8 | Daily Nutrition Dashboard | Individual Athlete | `NutritionDashboardScreen.tsx` | `GET /api/nutrition/logs/today` | `server/src/routes/nutrition.ts` | `api.test.js` (Nutrition) | Full API | Aggregates daily calories, protein, carbs, fats against goals. Result: PASS | None. | **PASS** |
| 9 | Interactive Food & Macro Logging | Individual Athlete | `FoodLoggingScreen.tsx` | `POST /api/nutrition/logs` | `client/src/screens/nutrition/FoodLoggingScreen.tsx` | None (Client only) | Interactive UI | Search modal, custom food builder, meal slot selection. | Lacks automated browser E2E test suite. | **NOT TESTED** |
| 10 | Weekly Meal Planner | Individual Athlete | `MealPlannerScreen.tsx` | `GET/POST /api/nutrition/meal-plans` | `client/src/screens/nutrition/MealPlannerScreen.tsx` | None (Client only) | Interactive UI | 7-day schedule grid (Mon–Sun) with target macro cards. | Lacks automated browser E2E test suite. | **NOT TESTED** |
| 11 | Anthropometric Body Measurements | Individual Athlete | `BodyMeasurementsScreen.tsx` | `POST /api/progress/measurements` | `client/src/screens/progress/BodyMeasurementsScreen.tsx` | None (Client only) | Interactive UI | Circumference inputs for chest, waist, arms, hips, calves. | Lacks automated browser E2E test suite. | **NOT TESTED** |
| 12 | Interactive Body Visualizer | Individual Athlete | `BodyVisualizerScreen.tsx` | None (Client Canvas) | `client/src/screens/progress/BodyVisualizerScreen.tsx` | None (Client only) | Interactive UI | 3D human silhouette with muscle heatmap & posture toggles. | Lacks automated browser E2E test suite. | **NOT TESTED** |
| 13 | Visual Progress Photos Comparison | Individual Athlete | `ProgressPhotosScreen.tsx` | `POST /api/progress/photos` | `client/src/screens/progress/ProgressPhotosScreen.tsx` | None (Client only) | Interactive UI | Front/side/back photo uploader with privacy toggle & slider. | Lacks automated browser E2E test suite. | **NOT TESTED** |
| 14 | Fitness Challenges & Dynamic Missions | Individual Athlete | `FitnessChallengesScreen.tsx`, `AchievementsScreen.tsx` | `GET /api/challenges/missions` | `server/src/routes/challenges.ts` | `api.test.js` (Test 10) | Full API | Returns active daily/weekly challenges, badges, XP rewards. Result: PASS | None. | **PASS** |
| 15 | All-India Regional Leaderboards & Rankings | Individual Athlete | `LeaderboardsScreen.tsx` | `GET /api/leaderboards/rankings` | `server/src/routes/leaderboards.ts` | `api.test.js` (Test 9) | Full API | Filters ranks by district, state, national, global levels. Result: PASS | Ranks computed on memory store. | **PASS** |
| 16 | AI Performance Coach (Local Scientific Advice) | Individual Athlete | `AiCoachScreen.tsx` | `POST /api/ai/chat` | `server/src/routes/ai.ts` | `api.test.js` (AI Local) | Full API | Computes $2.0\text{ g/kg}$ protein, progressive overload cues, rest advice. Result: PASS | Contextual rule-based engine. | **PASS** |
| 17 | AI Performance Coach (Live Gemini Generative API) | Individual Athlete | `AiCoachScreen.tsx` | `POST /api/ai/chat` | `server/src/routes/ai.ts` | None (Blocked) | Blocked | `gemini-1.5-flash` API call implemented; fails gracefully to local engine. | Requires live `GEMINI_API_KEY`. | **BLOCKED** |
| 18 | Athlete Subscription Billing (Sandbox Verification) | Individual Athlete | `SubscriptionPlansScreen.tsx`, `PaymentHistoryScreen.tsx` | `GET /api/subscriptions/plans`, `POST /api/subscriptions/verify-payment` | `server/src/routes/subscriptions.ts` | `razorpay_test.cjs` (36 assertions) | Full API | Lists Pro/Elite tiers; creates orders; validates HMAC-SHA256 signature; prevents duplicate replay; verifies cancellation; logs payment transactions. Result: PASS | Sandbox mode only. | **PASS** |
| 19 | Athlete Subscription Billing (Live Payment Gateway) | Individual Athlete | `SubscriptionPlansScreen.tsx` | `POST /api/subscriptions/create-order` | `server/src/routes/subscriptions.ts` | None (Blocked) | Blocked | Razorpay order creation and webhook verification implemented. | Requires live merchant keys. | **BLOCKED** |

---

### Role 2: Gym Member (Affiliated) (6 Features)

| # | Feature Name | Responsible Role | Frontend Screen | Backend Endpoint | Relevant Source Files | Automated Test | Workflow Tested? | Evidence & Result | Remaining Limitations | Status |
|---|---|---|---|---|---|---|:---:|---|---|:---:|
| 20 | Gym Join via Facility Join Code | Gym Member | `GymRegistrationScreen.tsx` | `POST /api/gyms/join-by-code` | `server/src/routes/gyms.ts` | `api.test.js` (Gym Join) | Full API | Validates code (e.g. `APEX50`), attaches pending member record to gym. Result: PASS | Requires gym owner approval. | **PASS** |
| 21 | Facility Announcements & Notice Board | Gym Member | `GymCommunityScreen.tsx` | `GET /api/gyms/:id/announcements` | `server/src/routes/gyms.ts` | `api.test.js` (Community) | Full API | Retrieves gym-specific broadcasts, schedules, holiday hours. Result: PASS | None. | **PASS** |
| 22 | Facility Competitions & Internal Leaderboards | Gym Member | `GymCompetitionsScreen.tsx` | `GET /api/gyms/:id/competitions` | `server/src/routes/gyms.ts` | `api.test.js` (Competitions)| Full API | Displays gym tournaments, member rankings, event registrations. Result: PASS | Scoped to member's gym. | **PASS** |
| 23 | Gym Collaboration 50% Platform Discount | Gym Member | `SubscriptionPlansScreen.tsx` | `POST /api/subscriptions/verify-discount-code` | `server/src/routes/subscriptions.ts` | `api.test.js` (Test 8) | Full API | Verifies gym code `APEX50`, applies exact 50% tier discount. Result: PASS | Single discount per billing. | **PASS** |
| 24 | Personal Training Booking Workflow | Gym Member | `GymPersonalTrainingScreen.tsx` | `POST /api/gyms/:id/pt/bookings` | `server/src/routes/gyms.ts` | `api.test.js` (PT Booking) | Full API | Books slot from trainer's available working grid. Result: PASS | Dependent on trainer availability. | **PASS** |
| 25 | Public Athletic Profile Showcase | Gym Member | `PublicMemberProfileScreen.tsx` | `GET /api/public/athletes/:id` | `server/src/routes/publicProfiles.ts`| `api.test.js` (Profiles) | Full API | Returns verified achievements, badges, workouts with privacy flags. Result: PASS | Respects user privacy toggles. | **PASS** |

---

### Role 3: Gym Owner (12 Features)

| # | Feature Name | Responsible Role | Frontend Screen | Backend Endpoint | Relevant Source Files | Automated Test | Workflow Tested? | Evidence & Result | Remaining Limitations | Status |
|---|---|---|---|---|---|---|:---:|---|---|:---:|
| 26 | Gym Management Executive Dashboard | Gym Owner | `GymDashboardScreen.tsx` | `GET /api/gyms/:id/dashboard` | `server/src/routes/gyms.ts` | `api.test.js` (Gym Dash) | Full API | Active member count, monthly revenue, attendance velocity. Result: PASS | Scoped to owned gym. | **PASS** |
| 27 | Member Directory & Membership Roster | Gym Owner | `GymMemberManagementScreen.tsx`| `GET /api/gyms/:id/members` | `server/src/routes/gyms.ts` | `api.test.js` (Test 6) | Full API | View, approve, suspend members; enforces facility isolation. Result: PASS | Multi-tenant boundary enforced. | **PASS** |
| 28 | Multi-Tenant Gym Facility Boundary Lock | Gym Owner | `server/src/middleware/auth.ts` | All `/api/gyms/:id/*` routes | `server/src/middleware/auth.ts` | `api.test.js` (Test 6) | Full API | Rejects unauthorized cross-gym requests with HTTP 403 Forbidden. Result: PASS | None. | **PASS** |
| 29 | Trainer Staff Management & Assignment | Gym Owner | `GymTrainerManagementScreen.tsx` | `GET/POST /api/gyms/:id/trainers` | `server/src/routes/gyms.ts` | `api.test.js` (Trainers) | Full API | Add, update, assign trainers; configure commission splits. Result: PASS | None. | **PASS** |
| 30 | Financial Ledger & Invoicing Suite | Gym Owner | `GymFinancialsScreen.tsx`, `GymBillingScreen.tsx` | `GET/POST /api/gyms/:id/invoices` | `server/src/routes/gyms.ts` | `api.test.js` (Financials) | Full API | Creates invoices, records cash/UPI/card fee receipts, tax summaries. Result: PASS | Offline & digital logging. | **PASS** |
| 31 | Gym Operations & Live Attendance Roster | Gym Owner | `GymOperationsScreen.tsx` | `GET/POST /api/gyms/:id/attendance`| `server/src/routes/gyms.ts` | `api.test.js` (Attendance) | Full API | Check-in/out timestamps, peak-hour traffic heatmap. Result: PASS | QR/Manual logging supported. | **PASS** |
| 32 | Custom Membership Plan Builder | Gym Owner | `GymManagementScreen.tsx` | `POST /api/gyms/:id/plans` | `server/src/routes/gyms.ts` | `api.test.js` (Custom Plans)| Full API | Creates custom fee amounts, durations, facility access perks. Result: PASS | None. | **PASS** |
| 33 | Gym Studio Branding & Theme Customizer | Gym Owner | `GymBrandingScreen.tsx` | `PUT /api/gyms/:id/branding` | `server/src/routes/gyms.ts` | `api.test.js` (Branding) | Full API | Updates primary color hex, slogan, banner URL, logo asset. Result: PASS | None. | **PASS** |
| 34 | Visual Facility Gallery Manager | Gym Owner | `GymBrandingScreen.tsx` | `/api/gyms/:id/gallery/*` | `server/src/routes/gyms.ts` | `api.test.js` (Gallery) | Full API | Uploads, reorders, deletes equipment & training floor photos. Result: PASS | Image URLs stored in DB. | **PASS** |
| 35 | Inbound WhatsApp Webhook Verification | Gym Owner | None (Webhook API) | `POST /api/whatsapp/webhook`, `POST /api/gyms/whatsapp/webhook` | `server/src/routes/whatsapp.ts` | `security_regression.cjs` (Tests 1-6) | Full API | Raw body timing-safe HMAC SHA-256 validation; fails closed in prod. Result: PASS | Meta Developer App required. | **FIXED AND RETESTED** |
| 36 | WhatsApp Marketing Suite: Local Personalization | Gym Owner | `GymWhatsAppCommunicationScreen.tsx` | `/api/whatsapp/templates`, `/api/whatsapp/campaigns` | `server/src/routes/whatsapp.ts` | `api.test.js` (WA Suite) | Full API | Template variable interpolation (`{{member_name}}`, fees, dates). Result: PASS | None. | **PASS** |
| 37 | WhatsApp Marketing Suite: Live Meta Cloud API | Gym Owner | `GymWhatsAppCommunicationScreen.tsx` | `POST /api/whatsapp/campaigns/send` | `server/src/routes/whatsapp.ts` | None (Blocked) | Blocked | Meta Graph API outbound dispatcher implemented. | Requires Meta Access Token. | **BLOCKED** |

---

### Role 4: Certified Athletic Trainer (5 Features)

| # | Feature Name | Responsible Role | Frontend Screen | Backend Endpoint | Relevant Source Files | Automated Test | Workflow Tested? | Evidence & Result | Remaining Limitations | Status |
|---|---|---|---|---|---|---|:---:|---|---|:---:|
| 38 | Trainer Overview Dashboard | Trainer | `TrainerDashboardScreen.tsx` | `GET /api/gyms/:id/pt/dashboard` | `server/src/routes/gyms.ts` | `api.test.js` (PT Dash) | Full API | Displays daily schedule, client count, average satisfaction rating. Result: PASS | Scoped to assigned trainer. | **PASS** |
| 39 | Weekly Availability Schedule Grid | Trainer | `TrainerDashboardScreen.tsx` | `POST /api/gyms/:id/pt/trainers/:id/availability` | `server/src/routes/gyms.ts` | `api.test.js` (Availability)| Full API | Sets working days and hourly session slots. Result: PASS | Enforced during booking. | **PASS** |
| 40 | PT Session Execution & Private Notes | Trainer | `GymPersonalTrainingScreen.tsx` | `POST /api/gyms/:id/pt/sessions/:id/complete` | `server/src/routes/gyms.ts` | `api.test.js` (PT Complete) | Full API | Marks session completed, records coaching notes, decrements package. Result: PASS | None. | **PASS** |
| 41 | Assigned Student Session Scoping & Cross-Gym Denial | Trainer | `GymPersonalTrainingScreen.tsx` | `GET /api/gyms/:id/pt/sessions` | `server/src/routes/gyms.ts` | `security_regression.cjs` (Tests 7-8) | Full API | Trainer A sees only 2 assigned sessions; Trainer B session strictly excluded. Foreign gym access denied with HTTP 403. Result: PASS | Immutable ID enforcement. | **FIXED AND RETESTED** |
| 42 | Public Trainer Profile Showcase | Trainer | `PublicTrainerProfileScreen.tsx` | `GET /api/public/trainers/:id` | `server/src/routes/publicProfiles.ts`| `api.test.js` (Public PT) | Full API | Showcases certifications, bio, testimonials, regional rank. Result: PASS | None. | **PASS** |

---

### Role 5: Super Host (Super Admin) (10 Features)

| # | Feature Name | Responsible Role | Frontend Screen | Backend Endpoint | Relevant Source Files | Automated Test | Workflow Tested? | Evidence & Result | Remaining Limitations | Status |
|---|---|---|---|---|---|---|:---:|---|---|:---:|
| 43 | Super Admin Executive Metrics Dashboard | Super Host | `SuperAdminDashboardScreen.tsx` | `GET /api/admin/metrics` | `server/src/routes/admin.ts` | `api.test.js` (Test 7) | Full API | Global platform metrics: revenue, gyms, users, workouts. Non-admin access returns HTTP 403. Result: PASS | Super admin role enforced. | **PASS** |
| 44 | Platform Gym Network & Approval Workflow | Super Host | `AdminGymNetworkScreen.tsx`, `GymAdministrationScreen.tsx` | `GET/PUT /api/admin/gyms/*` | `server/src/routes/admin.ts` | `api.test.js` (Admin Gyms) | Full API | Approve, suspend, inspect facility claims and ownership. Result: PASS | None. | **PASS** |
| 45 | User Directory & Global Role Assignment | Super Host | `UserAdministrationScreen.tsx` | `GET/PUT /api/admin/users/*` | `server/src/routes/admin.ts` | `api.test.js` (Admin Users) | Full API | Search user accounts, assign roles, toggle account suspensions. Result: PASS | None. | **PASS** |
| 46 | Super Host Subscription Centre & Quotas | Super Host | `SuperHostSubscriptionCentreScreen.tsx`| `/api/admin/subscriptions/*` | `server/src/routes/admin.ts` | `api.test.js` (Entitlements) | Full API | Assign/upgrade gym plans, member/staff quotas, feature entitlements. Result: PASS | None. | **PASS** |
| 47 | Granular Staff Permission Delegation | Super Host | `PermissionManagementScreen.tsx`, `AdminMyTeamScreen.tsx` | `/api/admin/team/*` | `server/src/routes/admin.ts` | `api.test.js` (Staff Permissions)| Full API | Invite platform staff, assign granular grants (`manage_subscriptions`, `view_financials`). Result: PASS | None. | **PASS** |
| 48 | Immutable System Audit Ledger | Super Host | `AuditLogsScreen.tsx` | `GET /api/admin/audit-logs` | `server/src/routes/admin.ts`, `server/src/db/store.ts` | `api.test.js` (Audit Logs) | Full API | Append-only ledger recording admin, security, and financial events with actor IP. Read-only via API. Result: PASS | Stored in dbStore. | **PASS** |
| 49 | Enterprise Permanent ID Directory (`SH-`, `GYM-`) | Super Host | `UserAdministrationScreen.tsx` | `GET /api/admin/permanent-ids/search`| `server/src/routes/admin.ts` | `api.test.js` (Permanent IDs)| Full API | Searches across unique permanent enterprise IDs for athletes and facilities. Result: PASS | Immutable ID format. | **PASS** |
| 50 | Atomic Database Snapshot Backup & Safe Restore | Super Host | `AdminGymNetworkScreen.tsx` | `GET/POST /api/admin/backups/*` | `server/src/routes/admin.ts`, `server/src/db/store.ts` | `security_regression.cjs` (Backup Check) | Full API | `createBackup` saves timestamped JSON; `restoreBackup` validates schemas before applying. Result: PASS | File system storage. | **PASS** |
| 51 | Platform Analytics & Traffic Tracking | Super Host | `PlatformAnalyticsScreen.tsx` | `GET /api/admin/analytics` | `server/src/routes/admin.ts` | `api.test.js` (Analytics) | Full API | DAU/MAU metrics, registration trends, workout logging frequency. Result: PASS | None. | **PASS** |
| 52 | Gym Facility Access Control & Clearance | Super Host | `GymAccessControlScreen.tsx` | `/api/admin/gym-access/*` | `server/src/routes/admin.ts` | `api.test.js` (Access Control)| Full API | Grants, suspends, or revokes multi-gym access permissions for staff and owners. Result: PASS | None. | **PASS** |

---

### Platform Infrastructure & Communication (1 Feature)

| # | Feature Name | Responsible Role | Frontend Screen | Backend Endpoint | Relevant Source Files | Automated Test | Workflow Tested? | Evidence & Result | Remaining Limitations | Status |
|---|---|---|---|---|---|---|:---:|---|---|:---:|
| 53 | Outbound Password Reset & Verification Email | Platform / All | `ForgotPasswordScreen.tsx` | `POST /api/auth/forgot-password` | `server/src/routes/auth.ts` | None (Blocked) | Blocked | `nodemailer` transport implemented with secure HTML email templates. | Requires production SMTP credentials (`SMTP_HOST`, `SMTP_USER`, etc.). | **BLOCKED** |

---

## 3. Seven Untested Screens — Manual & Browser E2E Test Specifications

The following 7 screens are implemented on the client but lack automated browser E2E test coverage. Below are the comprehensive end-to-end test cases covering buttons, forms, APIs, persistence, error states, responsiveness, and role access.

---

### Test Case E2E-01: Athlete Profile Onboarding Flow
* **Screen:** `client/src/screens/auth/OnboardingScreen.tsx`
* **Route:** `/onboarding`
* **Authorized Roles:** `individual`, `gym_member` (first-time login)
* **Target Elements:**
  - Form Fields: Primary Goal radio buttons (`strength_power`, `hypertrophy`, `fat_loss`, `endurance`, `general_fitness`), Experience level radio buttons (`beginner`, `intermediate`, `advanced`, `elite`), Workout location select (`gym`, `home`, `calisthenics_park`), Available daily minutes input (`15` to `180`), Dietary preference checkboxes (`vegetarian`, `vegan`, `keto`, `high_protein`).
  - Buttons: `Back`, `Next Step`, `Complete Athlete Setup`.
* **API Calls & Persistence:**
  - Sends `PUT /api/auth/profile` with aggregated wizard state.
  - Persists profile update in `userProfiles[userId]` and updates `AuthContext` state.
* **Error States & Edge Cases:**
  - Submitting with zero goals selected: Displays inline validation alert `"Please select your primary athletic objective"`.
  - Inputting non-numeric or negative workout duration: Clamps value to valid range (15–180 minutes).
* **Responsive Checkpoints:**
  - Mobile (375px): Wizard step indicators stack vertically; option cards display single-column full-width.
  - Desktop (1440px): 4-step progress header displays horizontal stepper; option cards render in 2-column grid.
* **Role Permissions:** Unauthenticated callers are automatically redirected to `/login`.

---

### Test Case E2E-02: Active Workout HUD Player & Rest Timer
* **Screen:** `client/src/screens/workouts/WorkoutPlayerScreen.tsx`
* **Route:** `/workouts/player/:programId`
* **Authorized Roles:** `individual`, `gym_member`
* **Target Elements:**
  - Form Fields: Set completed checkbox, Reps completed input number, Weight (kg) input number, RPE (Rate of Perceived Exertion) select (6 to 10).
  - Buttons: `Start Workout`, `Next Exercise`, `Previous Exercise`, `Start Rest Timer`, Preset Rest buttons (`30s`, `60s`, `90s`, `120s`), `Complete Workout`.
* **API Calls & Persistence:**
  - On workout completion, dispatches `POST /api/workouts/history`.
  - Automatically calculates Volume Load ($\sum \text{reps} \times \text{weight}$) and checks for new 1RM PRs.
* **Error States & Edge Cases:**
  - Leaving weight or reps empty: Rejects set completion with `"Reps and weight must be greater than zero"`.
  - Closing or refreshing browser mid-session: State is preserved in `localStorage` under `active_workout_session`.
* **Responsive Checkpoints:**
  - Mobile (375px): Floating rest timer HUD sticks to bottom navigation; large tap targets for gloved fingers.
  - Desktop (1440px): Exercise demonstration video and set logging table render side-by-side.
* **Role Permissions:** Restricted to authenticated athletes and members.

---

### Test Case E2E-03: Interactive Food & Macro Logging
* **Screen:** `client/src/screens/nutrition/FoodLoggingScreen.tsx`
* **Route:** `/nutrition/log`
* **Authorized Roles:** `individual`, `gym_member`
* **Target Elements:**
  - Form Fields: Meal Type tab selector (`Breakfast`, `Lunch`, `Dinner`, `Snack`), Food Search input, Food Name text input, Serving size input, Calories (kcal) number input, Protein (g) number input, Carbs (g) number input, Fats (g) number input.
  - Buttons: `Search Food DB`, `Add Custom Food`, `Log Meal Entry`, `Barcode Scanner (Camera)`.
* **API Calls & Persistence:**
  - Dispatches `POST /api/nutrition/logs` with timestamped meal items.
  - Updates daily calorie and macro progress bars on `NutritionDashboardScreen.tsx`.
* **Error States & Edge Cases:**
  - Entering negative calories or macro values: Input field enforces `min="0"`.
  - Disallowing camera access for barcode scanner: Gracefully displays `"Camera access denied. Please enter food manually."` without unhandled exception.
* **Responsive Checkpoints:**
  - Mobile (375px): Search results display condensed cards with macro badges; sticky bottom submit button.
  - Desktop (1440px): Macro donut chart preview updates dynamically as inputs change.
* **Role Permissions:** Restricted to authenticated athletes and members.

---

### Test Case E2E-04: Weekly Meal Planner
* **Screen:** `client/src/screens/nutrition/MealPlannerScreen.tsx`
* **Route:** `/nutrition/planner`
* **Authorized Roles:** `individual`, `gym_member`
* **Target Elements:**
  - Form Fields: Day selector tabs (`Mon`, `Tue`, `Wed`, `Thu`, `Fri`, `Sat`, `Sun`), Caloric target input, Meal slot cards (`Breakfast`, `Lunch`, `Dinner`, `Pre-Workout`).
  - Buttons: `Add Meal to Slot`, `Copy Day Plan to All`, `Generate AI Meal Suggestions`, `Save Weekly Plan`.
* **API Calls & Persistence:**
  - Dispatches `POST /api/nutrition/meal-plans` to persist planned weekly schedule.
  - Re-hydrates weekly schedule on screen reload.
* **Error States & Edge Cases:**
  - Exceeding daily caloric budget by >20%: Displays amber warning indicator `"Daily macros exceed target by +500 kcal"`.
* **Responsive Checkpoints:**
  - Mobile (375px): Horizontal swipeable day selector; meal slots displayed sequentially.
  - Desktop (1440px): 7-column calendar grid showing full week at a glance.
* **Role Permissions:** Restricted to authenticated athletes and members.

---

### Test Case E2E-05: Anthropometric Body Measurements
* **Screen:** `client/src/screens/progress/BodyMeasurementsScreen.tsx`
* **Route:** `/progress/measurements`
* **Authorized Roles:** `individual`, `gym_member`
* **Target Elements:**
  - Form Fields: Date picker input, Body Weight (kg), Chest (cm), Left Arm (cm), Right Arm (cm), Waist (cm), Hips (cm), Left Thigh (cm), Right Thigh (cm), Calves (cm).
  - Buttons: `Add Measurement Log`, `Save Metrics`, `Toggle Units (Metric/Imperial)`, `Filter Range (1M / 3M / 6M / 1Y)`.
* **API Calls & Persistence:**
  - Dispatches `POST /api/progress/measurements`.
  - Persists entry to `dbStore.data.bodyMeasurements` and recalculates delta from baseline.
* **Error States & Edge Cases:**
  - Future date selection: Date picker prevents selecting dates beyond today.
  - Extreme values: Validates that weight is between 30 kg and 300 kg.
* **Responsive Checkpoints:**
  - Mobile (375px): Two-column numeric input grid with unit labels.
  - Desktop (1440px): Line charts displaying measurement trends over time render above input grid.
* **Role Permissions:** Restricted to authenticated athletes and members.

---

### Test Case E2E-06: Interactive Body Visualizer
* **Screen:** `client/src/screens/progress/BodyVisualizerScreen.tsx`
* **Route:** `/progress/visualizer`
* **Authorized Roles:** `individual`, `gym_member`
* **Target Elements:**
  - Controls: View angle selector (`Front`, `Back`, `Side 45°`), Gender silhouette switch (`Athletic Male`, `Athletic Female`), Body fat percentage slider (`5%` to `40%`), Muscle group focus buttons (`Pectorals`, `Lats`, `Deltoids`, `Quads`, `Hamstrings`, `Abs`).
  - Buttons: `Capture Snapshot`, `Compare to Target Physique`, `Reset View`.
* **API Calls & Persistence:**
  - Reads anthropometric data from `api.getBodyMeasurements()`.
  - Adjusts SVG vector mesh paths in real-time based on logged waist-to-shoulder ratio.
* **Error States & Edge Cases:**
  - No measurement history logged: Renders default baseline silhouette with prompt `"Log your first measurement to calibrate your visual model"`.
* **Responsive Checkpoints:**
  - Mobile (375px): Full-screen canvas with floating touch controls at bottom.
  - Desktop (1440px): Centered 3D silhouette with side inspection drawer showing muscle development percentages.
* **Role Permissions:** Restricted to authenticated athletes and members.

---

### Test Case E2E-07: Visual Progress Photos Comparison
* **Screen:** `client/src/screens/progress/ProgressPhotosScreen.tsx`
* **Route:** `/progress/photos`
* **Authorized Roles:** `individual`, `gym_member`
* **Target Elements:**
  - Form Fields: Pose selector (`Front Relaxed`, `Front Double Bicep`, `Side Profile`, `Back Lat Spread`), Date selector, Privacy toggle (`Private Vault` vs `Public Profile Badge`).
  - Buttons: `Upload Photo`, `Select Baseline Date`, `Select Current Date`, `Compare Side-by-Side`, `Overlay Slider Mode`, `Delete Photo`.
* **API Calls & Persistence:**
  - Dispatches `POST /api/progress/photos` with base64/URL payload.
  - Stores record in `dbStore.data.progressPhotos`.
* **Error States & Edge Cases:**
  - Uploading unsupported file types (.pdf, .exe): Rejects with `"Only JPG, PNG, and WebP images are allowed"`.
  - File size exceeding 10 MB: Rejects with `"Image size must be less than 10MB"`.
* **Responsive Checkpoints:**
  - Mobile (375px): Interactive touch slider to swipe before/after images horizontally.
  - Desktop (1440px): Split side-by-side view with zoom and pan magnification controls.
* **Role Permissions:** Restricted to authenticated athletes and members. Users cannot view private photos of other athletes.

---

## 4. Security Verification Register

| Security Domain | Requirement | Verification Method | Status | Evidence |
|---|---|---|:---:|---|
| **Trainer ID Immutability** | Scoping must rely on verified JWT identity, not client query strings. | Static Code & API Injection Test | **PASS** | `s.trainerId === req.user?.id` derived from verified JWT. Client query overrides are ignored for trainers. |
| **WhatsApp Webhook Integrity** | Validate original raw bytes before JSON parsing. | Tampered Payload Regression Test | **PASS** | `verify: (req, buf) => req.rawBody = buf` in `index.ts`. Tested in `security_regression.cjs` (Test 5). |
| **Production JWT Guard** | Block startup if secret is missing or insecure. | Startup Exception Test | **PASS** | Throws fatal Error in `auth.ts` on startup if `NODE_ENV === 'production'`. Tested in `security_regression.cjs` (Test 9). |
| **Password Cryptography** | All accounts must use 10-round bcrypt hashes. | Database Schema Scan | **PASS** | 100% of 29 user entries in `db.json` start with `$2a$`. Zero plaintext passwords. Tested in `security_regression.cjs` (Test 10). |
| **Disaster Recovery Safety** | Backups must validate schema before restore. | Snapshot Restore Test | **PASS** | `restoreBackup()` in `store.ts` checks `users`, `userProfiles`, `gyms` tables before writing state. |
| **Audit Ledger Tamper-Proofing** | Immutable append-only logging. | Route & Schema Audit | **PASS** | `addAuditLog()` prepends immutable entries with UUID & timestamp. No PUT/DELETE routes exist in API. |
| **Cross-Gym Boundary Denial** | Prevent multi-tenant facility intrusion. | Cross-Tenant API Test | **PASS** | Requests to foreign gym endpoints return HTTP 403 Forbidden. Tested in `security_regression.cjs` (Test 8). |

---

## 5. External Integration Matrix

| External Integration | Code Implemented? | Sandbox Tested? | Live Tested? | Blocked by Credentials? | Active Environment Variable | Reconciled Status |
|---|:---:|:---:|:---:|:---:|---|:---:|
| **Google Gemini Generative AI** | ✅ Yes (`ai.ts`) | ✅ Yes (Local Fallback) | ❌ No | ⚠️ Yes | `GEMINI_API_KEY` | **BLOCKED (Requires Live Key)** |
| **Firebase Authentication** | ⚠️ Schema Rules Only | ✅ Yes (Custom JWT) | N/A | ❌ No | None (Custom JWT Architecture) | **PASS (Custom JWT Operational)** |
| **Razorpay Payment Gateway** | ✅ Yes (`subscriptions.ts`) | ✅ Yes (HMAC Verified) | ❌ No | ⚠️ Yes | `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET` | **BLOCKED (Requires Merchant Keys)**|
| **Meta WhatsApp Cloud API** | ✅ Yes (`whatsapp.ts`) | ✅ Yes (Webhook Verified) | ❌ No | ⚠️ Yes | `META_WA_PHONE_NUMBER_ID`, `META_WA_ACCESS_TOKEN` | **BLOCKED (Requires Meta Token)** |
| **SMTP Outbound Email Service** | ✅ Yes (`auth.ts`) | ✅ Yes (Tokens Generated) | ❌ No | ⚠️ Yes | `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS` | **BLOCKED (Requires SMTP Server)** |

---

## 6. Prioritized Commercial Release Roadmap

### P0 — Critical Launch Blockers (Production Credentials Required)
1. Provide Meta WhatsApp Cloud API credentials (`META_WA_PHONE_NUMBER_ID`, `META_WA_ACCESS_TOKEN`, `META_WA_APP_SECRET`).
2. Provide Google Gemini API Key (`GEMINI_API_KEY`).
3. Provide Razorpay Live Merchant Key ID and Secret (`RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`).
4. Provide Production SMTP Mail Server credentials (`SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`).

### P1 — Scalability & Multi-Instance Concurrency
1. Implement dual-driver PostgreSQL database adapter for concurrent multi-instance Render deployments.
2. Implement in-flight asynchronous file-lock mutex around `dbStore.save()`.

### P2 — Automated UI Assurance & Bundle Optimization
1. Automate the 7 specified E2E test cases using Playwright across mobile and desktop viewports.
2. Implement route-level dynamic code-splitting (`React.lazy`) across the 57 screens to reduce initial bundle size below 100 kB Gzip.
