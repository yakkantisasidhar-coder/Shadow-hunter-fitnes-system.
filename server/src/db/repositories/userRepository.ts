// server/src/db/repositories/userRepository.ts
import { withDbContext, VerifiedDbContext } from '../context.js';
import { UserRole } from '../../types.js';

export type DbUserRole = 'super_admin' | 'gym_owner' | 'trainer' | 'user';

export interface DbUserRecord {
  id: string;
  email: string;
  role: DbUserRole;
  isVerified: boolean;
  firebaseUid: string | null;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface CreateUserInput {
  id: string;
  email: string;
  passwordHash: string;
  appRole?: UserRole;
  isVerified?: boolean;
  verificationToken?: string | null;
  firebaseUid?: string | null;
}

export interface UpdatePermittedUserFieldsInput {
  isVerified?: boolean;
  verificationToken?: string | null;
  resetToken?: string | null;
  resetTokenExpires?: string | null;
  passwordHash?: string;
}

/**
 * Maps application UserRole to the Task 2 `users.role` CHECK constraint:
 * ('super_admin', 'gym_owner', 'trainer', 'user').
 */
export function toDbUserRole(appRole?: UserRole): DbUserRole {
  if (appRole === 'super_admin') return 'super_admin';
  if (appRole === 'gym_owner') return 'gym_owner';
  return 'user';
}

function mapUserRow(row: any): DbUserRecord {
  return {
    id: row.id,
    email: row.email,
    role: row.role,
    isVerified: Boolean(row.is_verified),
    firebaseUid: row.firebase_uid ?? null,
    isActive: Boolean(row.is_active),
    createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at),
    updatedAt: row.updated_at instanceof Date ? row.updated_at.toISOString() : String(row.updated_at)
  };
}

export class DuplicateUserEmailError extends Error {
  public readonly code = '23505';
  constructor(email: string) {
    super(`User with email '${email}' already exists.`);
    this.name = 'DuplicateUserEmailError';
  }
}

export const userRepository = {
  async findByFirebaseUid(ctx: VerifiedDbContext, firebaseUid: string): Promise<DbUserRecord | null> {
    if (!firebaseUid) return null;
    return withDbContext(ctx, async (db) => {
      const res = await db.query(
        `SELECT id, email, role, is_verified, firebase_uid, is_active, created_at, updated_at
         FROM public.users
         WHERE firebase_uid = $1
         LIMIT 1`,
        [firebaseUid]
      );
      return res.rows[0] ? mapUserRow(res.rows[0]) : null;
    });
  },

  async findAuthenticatedIdentity(ctx: VerifiedDbContext): Promise<DbUserRecord | null> {
    if (!ctx.userId) return null;
    return withDbContext(ctx, async (db) => {
      const res = await db.query(
        `SELECT id, email, role, is_verified, firebase_uid, is_active, created_at, updated_at
         FROM public.users
         WHERE id = $1
         LIMIT 1`,
        [ctx.userId]
      );
      return res.rows[0] ? mapUserRow(res.rows[0]) : null;
    });
  },

  async createUser(input: CreateUserInput): Promise<DbUserRecord> {
    const normalizedEmail = input.email.trim().toLowerCase();
    // Self-registration is strictly constrained to non-privileged 'user' unless explicit internal creation
    const dbRole = toDbUserRole(input.appRole === 'super_admin' ? 'individual' : input.appRole);

    return withDbContext({ userId: input.id, gymId: null }, async (db) => {
      try {
        const res = await db.query(
          `INSERT INTO public.users (
             id, email, password_hash, role, is_verified, verification_token, firebase_uid, is_active
           ) VALUES ($1, $2, $3, $4, $5, $6, $7, TRUE)
           RETURNING id, email, role, is_verified, firebase_uid, is_active, created_at, updated_at`,
          [
            input.id,
            normalizedEmail,
            input.passwordHash,
            dbRole,
            Boolean(input.isVerified),
            input.verificationToken ?? null,
            input.firebaseUid ?? null
          ]
        );
        return mapUserRow(res.rows[0]);
      } catch (err: any) {
        if (err?.code === '23505') {
          throw new DuplicateUserEmailError(normalizedEmail);
        }
        throw err;
      }
    });
  },

  async linkFirebaseUid(ctx: VerifiedDbContext, firebaseUid: string): Promise<DbUserRecord | null> {
    if (!ctx.userId || !firebaseUid) {
      throw new Error('Verified userId and firebaseUid are required.');
    }
    return withDbContext(ctx, async (db) => {
      const res = await db.query(
        `UPDATE public.users
         SET firebase_uid = COALESCE(firebase_uid, $2),
             updated_at = NOW()
         WHERE id = $1
         RETURNING id, email, role, is_verified, firebase_uid, is_active, created_at, updated_at`,
        [ctx.userId, firebaseUid]
      );
      return res.rows[0] ? mapUserRow(res.rows[0]) : null;
    });
  },

  async updatePermittedFields(
    ctx: VerifiedDbContext,
    patch: UpdatePermittedUserFieldsInput
  ): Promise<DbUserRecord | null> {
    if (!ctx.userId) {
      throw new Error('Authenticated user context is required.');
    }

    const updates: string[] = [];
    const values: unknown[] = [ctx.userId];

    if (patch.isVerified !== undefined) {
      values.push(patch.isVerified);
      updates.push(`is_verified = $${values.length}`);
    }
    if (patch.verificationToken !== undefined) {
      values.push(patch.verificationToken);
      updates.push(`verification_token = $${values.length}`);
    }
    if (patch.resetToken !== undefined) {
      values.push(patch.resetToken);
      updates.push(`reset_token = $${values.length}`);
    }
    if (patch.resetTokenExpires !== undefined) {
      values.push(patch.resetTokenExpires);
      updates.push(`reset_token_expires = $${values.length}`);
    }
    if (patch.passwordHash !== undefined) {
      values.push(patch.passwordHash);
      updates.push(`password_hash = $${values.length}`);
    }

    if (updates.length === 0) {
      return this.findAuthenticatedIdentity(ctx);
    }

    updates.push('updated_at = NOW()');

    return withDbContext(ctx, async (db) => {
      const res = await db.query(
        `UPDATE public.users
         SET ${updates.join(', ')}
         WHERE id = $1
         RETURNING id, email, role, is_verified, firebase_uid, is_active, created_at, updated_at`,
        values
      );
      return res.rows[0] ? mapUserRow(res.rows[0]) : null;
    });
  }
};
