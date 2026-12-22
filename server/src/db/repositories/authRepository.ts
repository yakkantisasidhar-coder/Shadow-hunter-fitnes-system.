// server/src/db/repositories/authRepository.ts
import { withDbContext, VerifiedDbContext } from '../context.js';
import { mapToAppUserRole } from './authResolver.js';
import { assertUserContext, mapPgError } from './repoUtils.js';
import { UserRole } from '../../types.js';

export interface AuthLoginLookupRow {
  id: string;
  email: string;
  passwordHash: string;
  role: UserRole;
  fullName: string | null;
  subscriptionTier: string;
  isActive: boolean;
  isVerified: boolean;
  isSuspended: boolean;
  tokenVersion: number;
}

export const authRepository = {
  async loginLookupByEmail(email: string): Promise<AuthLoginLookupRow | null> {
    const normalized = email?.trim().toLowerCase();
    if (!normalized) return null;

    return withDbContext({ userId: null, gymId: null }, async (db) => {
      const res = await db.query<{
        id: string;
        email: string;
        password_hash: string;
        db_role: 'super_admin' | 'gym_owner' | 'trainer' | 'user';
        profile_role: string | null;
        full_name: string | null;
        subscription_tier: string;
        is_active: boolean;
        is_verified: boolean;
        is_suspended: boolean;
        token_version: number;
      }>(
        `SELECT id, email, password_hash, db_role, profile_role, full_name,
                subscription_tier, is_active, is_verified, is_suspended, token_version
         FROM app.auth_login_lookup($1)`,
        [normalized]
      );
      const row = res.rows[0];
      if (!row) return null;
      return {
        id: row.id,
        email: row.email,
        passwordHash: row.password_hash,
        role: mapToAppUserRole(row.db_role, row.profile_role),
        fullName: row.full_name,
        subscriptionTier: row.subscription_tier || 'free',
        isActive: Boolean(row.is_active),
        isVerified: Boolean(row.is_verified),
        isSuspended: Boolean(row.is_suspended),
        tokenVersion: Number(row.token_version || 1)
      };
    });
  },

  async registerIndividual(input: {
    id: string;
    email: string;
    passwordHash: string;
    fullName: string;
    verificationToken?: string | null;
    firebaseUid?: string | null;
    isVerified?: boolean;
    ipAddress?: string;
    auditAction?: string;
    auditDetails?: string;
  }) {
    try {
      return await withDbContext({ userId: null, gymId: null }, async (db) => {
      const res = await db.query<{
          id: string;
          sh_id: string | null;
          email: string;
          full_name: string;
          role: string;
          subscription_tier: string;
          is_verified: boolean;
          created_at: string | Date;
        }>(
          `SELECT id, sh_id, email, full_name, role, subscription_tier, is_verified, created_at
           FROM app.auth_register_individual($1, $2, $3, $4, $5, $6, $7)`,
          [
            input.id,
            input.email.trim().toLowerCase(),
            input.passwordHash,
            input.fullName.trim(),
            input.verificationToken ?? null,
            input.firebaseUid ?? null,
            Boolean(input.isVerified)
          ]
        );
        const created = res.rows[0];

        await db.query(
          `SELECT pg_catalog.set_config('app.current_user_id', $1, TRUE)`,
          [created.id]
        );
        await db.query(
          `INSERT INTO public.audit_logs (
             id, actor_id, actor_email, actor_role, action, target_type, target_id, details, ip_address, timestamp
           ) VALUES ($1, $2, $3, 'individual', $4, 'user', $2, $5, $6, NOW())`,
          [
            `audit-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
            created.id,
            created.email,
            input.auditAction || 'USER_REGISTERED',
            input.auditDetails || 'New account registered with role: individual',
            input.ipAddress || '127.0.0.1'
          ]
        );

        return {
          id: created.id,
          shId: created.sh_id ?? undefined,
          email: created.email,
          fullName: created.full_name,
          role: 'individual' as UserRole,
          subscriptionTier: created.subscription_tier || 'free',
          isVerified: Boolean(created.is_verified),
          createdAt: created.created_at instanceof Date ? created.created_at.toISOString() : String(created.created_at)
        };
      });
    } catch (err) {
      throw mapPgError(err);
    }
  },

  async linkFirebaseUid(input: {
  firebaseUid: string;
  verifiedEmail: string;
}) {
  try {
    return await withDbContext({ userId: null, gymId: null }, async (db) => {
      const res = await db.query<{
        id: string;
        firebase_uid: string;
        is_verified: boolean;
      }>(
        `SELECT id, firebase_uid, is_verified
         FROM app.auth_link_firebase_uid($1, $2)`,
        [
          input.firebaseUid,
          input.verifiedEmail.trim().toLowerCase()
        ]
      );

      return res.rows[0] || null;
    });
  } catch (err) {
    throw mapPgError(err);
  }
},
  async recordLoginAudit(
    ctx: VerifiedDbContext,
    input: { email: string; role: UserRole; action: string; details: string; ipAddress?: string }
  ) {
    const userId = assertUserContext(ctx);
    return withDbContext({ userId, gymId: null }, async (db) => {
      await db.query(
        `INSERT INTO public.audit_logs (
           id, actor_id, actor_email, actor_role, action, target_type, target_id, details, ip_address, timestamp
         ) VALUES ($1, $2, $3, $4, $5, 'user', $2, $6, $7, NOW())`,
        [
          `audit-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
          userId,
          input.email,
          input.role,
          input.action,
          input.details,
          input.ipAddress || '127.0.0.1'
        ]
      );
    });
  },

  async revokeOwnSessions(
    ctx: VerifiedDbContext,
    input: { email: string; role: UserRole; ipAddress?: string }
  ) {
    const userId = assertUserContext(ctx);
    try {
      return await withDbContext({ userId, gymId: null }, async (db) => {
        const res = await db.query<{
          user_id: string;
          token_version: number;
          sessions_revoked_at: string | Date;
        }>(`SELECT user_id, token_version, sessions_revoked_at FROM app.auth_revoke_own_sessions()`);
        const row = res.rows[0];

        await db.query(
          `INSERT INTO public.audit_logs (
             id, actor_id, actor_email, actor_role, action, target_type, target_id, details, ip_address, timestamp
           ) VALUES ($1, $2, $3, $4, 'REVOKE_ALL_SESSIONS', 'user', $2, $5, $6, NOW())`,
          [
            `audit-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
            userId,
            input.email,
            input.role,
            'User invalidated all remote device sessions.',
            input.ipAddress || '127.0.0.1'
          ]
        );

        return {
          userId: row.user_id,
          tokenVersion: Number(row.token_version),
          sessionsRevokedAt:
            row.sessions_revoked_at instanceof Date
              ? row.sessions_revoked_at.toISOString()
              : String(row.sessions_revoked_at)
        };
      });
    } catch (err) {
      throw mapPgError(err);
    }
  },

  async changeOwnPassword(
    ctx: VerifiedDbContext,
    input: { newPasswordHash: string; email: string; role: UserRole; ipAddress?: string }
  ) {
    const userId = assertUserContext(ctx);
    try {
      return await withDbContext({ userId, gymId: null }, async (db) => {
        const res = await db.query<{
          user_id: string;
          token_version: number;
          sessions_revoked_at: string | Date;
        }>(`SELECT user_id, token_version, sessions_revoked_at FROM app.auth_change_own_password($1)`, [
          input.newPasswordHash
        ]);
        const row = res.rows[0];

        await db.query(
          `INSERT INTO public.audit_logs (
             id, actor_id, actor_email, actor_role, action, target_type, target_id, details, ip_address, timestamp
           ) VALUES ($1, $2, $3, $4, 'PASSWORD_CHANGED', 'user', $2, $5, $6, NOW())`,
          [
            `audit-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
            userId,
            input.email,
            input.role,
            'User changed password and revoked all prior sessions.',
            input.ipAddress || '127.0.0.1'
          ]
        );

        return {
          userId: row.user_id,
          tokenVersion: Number(row.token_version),
          sessionsRevokedAt:
            row.sessions_revoked_at instanceof Date
              ? row.sessions_revoked_at.toISOString()
              : String(row.sessions_revoked_at)
        };
      });
    } catch (err) {
      throw mapPgError(err);
    }
  },

  async issueEmailOtp(input: {
    userId: string;
    email: string;
    otpHash: string;
    cooldownSeconds?: number;
  }) {
    try {
      return await withDbContext({ userId: null, gymId: null }, async (db) => {
        const res = await db.query<{ otp_id: string; expires_at: string | Date }>(
          `SELECT otp_id, expires_at FROM app.auth_issue_email_otp($1, $2, $3, $4)`,
          [input.userId, input.email.trim().toLowerCase(), input.otpHash, input.cooldownSeconds ?? 60]
        );
        const row = res.rows[0];
        return {
          otpId: row.otp_id,
          expiresAt: row.expires_at instanceof Date ? row.expires_at.toISOString() : String(row.expires_at)
        };
      });
    } catch (err) {
      throw mapPgError(err);
    }
  },

  async verifyEmailOtp(input: { email: string; otpHash: string }) {
    try {
      return await withDbContext({ userId: null, gymId: null }, async (db) => {
        const res = await db.query<{
          status: 'verified' | 'invalid_otp' | 'expired' | 'max_attempts_exceeded' | 'not_found';
          user_id: string | null;
          sh_id: string | null;
          attempts_remaining: number;
        }>(
          `SELECT status, user_id, sh_id, attempts_remaining FROM app.auth_verify_email_otp($1, $2)`,
          [input.email.trim().toLowerCase(), input.otpHash]
        );
        const row = res.rows[0];
        return {
          status: row?.status || 'not_found',
          userId: row?.user_id ?? null,
          shId: row?.sh_id ?? null,
          attemptsRemaining: Number(row?.attempts_remaining ?? 0)
        };
      });
    } catch (err) {
      throw mapPgError(err);
    }
  },

  async lookupByShId(ctx: VerifiedDbContext, shId: string) {
    const userId = assertUserContext(ctx);
    return withDbContext({ userId, gymId: null }, async (db) => {
      const res = await db.query<{
        id: string;
        sh_id: string;
        email: string;
        full_name: string;
        role: string;
        is_verified: boolean;
        is_active: boolean;
      }>(
        `SELECT id, sh_id, email, full_name, role, is_verified, is_active
         FROM app.auth_lookup_by_sh_id($1)`,
        [shId.trim()]
      );
      const row = res.rows[0];
      if (!row) return null;
      return {
        id: row.id,
        shId: row.sh_id,
        email: row.email,
        fullName: row.full_name,
        role: row.role as UserRole,
        isVerified: Boolean(row.is_verified),
        isActive: Boolean(row.is_active)
      };
    });
  }
};
