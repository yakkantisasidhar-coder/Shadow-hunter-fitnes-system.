// server/src/db/context.ts
/**
 * Authentication Safeguard (Task 4 Step 2 Documentation):
 * During `requireAuth`, user/profile lookup occurs BEFORE `app.current_user_id` is known.
 * Step 3 will implement a dedicated, narrowly scoped authentication-resolution repository
 * (e.g., via a SECURITY DEFINER lookup or tightly scoped auth query) rather than granting
 * broad unrestricted SELECT access on `users` or `user_profiles` or weakening RLS.
 */
export {
  withDbContext,
  type VerifiedDbContext,
  type ScopedDbClient
} from './pg.js';
