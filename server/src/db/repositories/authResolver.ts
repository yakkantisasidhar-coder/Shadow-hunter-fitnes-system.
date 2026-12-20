// server/src/db/repositories/authResolver.ts
import { withDbContext } from '../context.js';
import { UserRole } from '../../types.js';

export interface ResolvedAuthIdentity {
  id: string;
  email: string;
  role: UserRole;
  dbRole: 'super_admin' | 'gym_owner' | 'trainer' | 'user';
  firebaseUid: string | null;
  isActive: boolean;
  isVerified: boolean;
  isSuspended: boolean;
  tokenVersion?: number;
  sessionsRevokedAt?: string | null;
}

/**
 * Maps database `users.role` ('super_admin' | 'gym_owner' | 'trainer' | 'user')
 * and `user_profiles.role` to the application's `UserRole`.
 */
export function mapToAppUserRole(
  dbRole: string,
  profileRole?: string | null
): UserRole {
  if (dbRole === 'super_admin') return 'super_admin';
  if (dbRole === 'gym_owner') return 'gym_owner';
  if (
    profileRole === 'gym_member' ||
    profileRole === 'gym_owner' ||
    profileRole === 'super_admin' ||
    profileRole === 'individual'
  ) {
    return profileRole;
  }
  return 'individual';
}

function mapResolvedRow(row: {
  id: string;
  email: string;
  db_role: 'super_admin' | 'gym_owner' | 'trainer' | 'user';
  profile_role: string | null;
  firebase_uid: string | null;
  is_active: boolean;
  is_verified: boolean;
  is_suspended?: boolean;
  token_version?: number;
  sessions_revoked_at?: string | Date | null;
}): ResolvedAuthIdentity {
  return {
    id: row.id,
    email: row.email,
    role: mapToAppUserRole(row.db_role, row.profile_role),
    dbRole: row.db_role,
    firebaseUid: row.firebase_uid,
    isActive: Boolean(row.is_active),
    isVerified: Boolean(row.is_verified),
    isSuspended: Boolean(row.is_suspended),
    tokenVersion: row.token_version !== undefined ? Number(row.token_version) : undefined,
    sessionsRevokedAt: row.sessions_revoked_at
      ? (row.sessions_revoked_at instanceof Date ? row.sessions_revoked_at.toISOString() : String(row.sessions_revoked_at))
      : null
  };
}

/**
 * Resolves the internal application user strictly via the SECURITY DEFINER PostgreSQL
 * function `app.resolve_auth_by_firebase_uid(p_firebase_uid, p_verified_email)`.
 *
 * Security Guarantees:
 * - Never executes direct `SELECT` against RLS-protected `public.users` with null context.
 * - Accepts ONLY the cryptographically verified Firebase UID (and optional verified email
 *   from the same Firebase token for unlinked account matching).
 * - Never accepts an arbitrary internal `user_id`.
 * - Returns ONLY minimum authentication identity fields (never `password_hash` or tokens).
 */
export async function resolveFirebaseIdentity(
  firebaseUid: string,
  verifiedEmail?: string | null,
  emailVerified: boolean = false
): Promise<ResolvedAuthIdentity | null> {
  const uid = firebaseUid?.trim();
  if (!uid) return null;
  // Never pass email for fallback linking unless email_verified === true
  const email = emailVerified === true && verifiedEmail ? verifiedEmail.trim().toLowerCase() : null;

  return withDbContext({ userId: null, gymId: null }, async (db) => {
    const res = await db.query<{
      id: string;
      email: string;
      db_role: 'super_admin' | 'gym_owner' | 'trainer' | 'user';
      profile_role: string | null;
      firebase_uid: string | null;
      is_active: boolean;
      is_verified: boolean;
      is_suspended?: boolean;
    }>(
      `SELECT id, email, db_role, profile_role, firebase_uid, is_active, is_verified, is_suspended
       FROM app.resolve_auth_by_firebase_uid($1, $2)`,
      [uid, email]
    );

    return res.rows[0] ? mapResolvedRow(res.rows[0]) : null;
  });
}

/**
 * Resolves the internal application user for a cryptographically verified Custom JWT
 * via `app.resolve_auth_by_jwt_user(p_user_id)`.
 */
export async function resolveVerifiedJwtIdentity(
  verifiedUserId: string
): Promise<ResolvedAuthIdentity | null> {
  const userId = verifiedUserId?.trim();
  if (!userId) return null;

  return withDbContext({ userId: null, gymId: null }, async (db) => {
    const res = await db.query<{
      id: string;
      email: string;
      db_role: 'super_admin' | 'gym_owner' | 'trainer' | 'user';
      profile_role: string | null;
      firebase_uid: string | null;
      is_active: boolean;
      is_verified: boolean;
      is_suspended?: boolean;
      token_version?: number;
      sessions_revoked_at?: string | Date | null;
    }>(
      `SELECT id, email, db_role, profile_role, firebase_uid, is_active, is_verified, is_suspended, token_version, sessions_revoked_at
       FROM app.resolve_auth_by_jwt_user($1)`,
      [userId]
    );

    return res.rows[0] ? mapResolvedRow(res.rows[0]) : null;
  });
}
