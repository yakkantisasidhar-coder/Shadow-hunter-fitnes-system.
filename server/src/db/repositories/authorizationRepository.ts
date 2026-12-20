// server/src/db/repositories/authorizationRepository.ts
import { withDbContext, VerifiedDbContext } from '../context.js';
import { GymPermission, SubRole, UserRole } from '../../types.js';
import { mapToAppUserRole } from './authResolver.js';

export interface EffectiveRoleResolution {
  userId: string;
  appRole: UserRole;
  dbRole: 'super_admin' | 'gym_owner' | 'trainer' | 'user';
  subRoles: SubRole[];
  isSuperAdmin: boolean;
  isActive: boolean;
}

export interface GymAuthorizationResult {
  authorized: boolean;
  isSuperAdmin: boolean;
  gymId: string;
  gymRole: 'super_admin' | 'gym_owner' | 'manager' | 'trainer' | 'gym_member' | null;
  status: 'active' | 'pending' | 'suspended' | 'revoked' | null;
  permissions: GymPermission[];
  hasRequiredPermission: boolean;
  denialReason?: string;
}

export interface GymMembershipVerification {
  isMember: boolean;
  gymId: string;
  memberId: string | null;
  status: string | null;
}

export const authorizationRepository = {
  /**
   * Resolves the user's authoritative roles from PostgreSQL inside a scoped transaction.
   * Never trusts frontend-supplied role claims.
   */
  async resolveEffectiveRole(ctx: VerifiedDbContext): Promise<EffectiveRoleResolution | null> {
    if (!ctx.userId) return null;

    return withDbContext({ userId: ctx.userId, gymId: null }, async (db) => {
      const res = await db.query<{
        id: string;
        role: 'super_admin' | 'gym_owner' | 'trainer' | 'user';
        is_active: boolean;
        profile_role: string | null;
        sub_roles: string[] | null;
      }>(
        `SELECT u.id, u.role, u.is_active, p.role AS profile_role, p.sub_roles
         FROM public.users u
         LEFT JOIN public.user_profiles p ON p.user_id = u.id
         WHERE u.id = $1
         LIMIT 1`,
        [ctx.userId]
      );

      const row = res.rows[0];
      if (!row) return null;

      return {
        userId: row.id,
        appRole: mapToAppUserRole(row.role, row.profile_role),
        dbRole: row.role,
        subRoles: Array.isArray(row.sub_roles) ? (row.sub_roles as SubRole[]) : [],
        isSuperAdmin: row.role === 'super_admin' && Boolean(row.is_active),
        isActive: Boolean(row.is_active)
      };
    });
  },

  /**
   * Verifies gym-scoped authorization from `users` (Super Admin override) and `user_gym_access`.
   * Enforces cross-gym boundaries by setting `gymId` context only for the requested facility
   * and checking `WHERE user_id = $1 AND gym_id = $2`.
   */
  async getGymAuthorization(
    ctx: VerifiedDbContext,
    gymId: string,
    requiredPermission?: GymPermission
  ): Promise<GymAuthorizationResult> {
    if (!ctx.userId || !gymId) {
      return {
        authorized: false,
        isSuperAdmin: false,
        gymId: gymId || '',
        gymRole: null,
        status: null,
        permissions: [],
        hasRequiredPermission: false,
        denialReason: 'Authenticated user and gymId are required.'
      };
    }

    return withDbContext({ userId: ctx.userId, gymId }, async (db) => {
      // 1. Check authoritative Super Admin flag in `users`
      const userRes = await db.query<{ role: string; is_active: boolean }>(
        `SELECT role, is_active FROM public.users WHERE id = $1 LIMIT 1`,
        [ctx.userId]
      );
      const userRow = userRes.rows[0];
      if (!userRow || !userRow.is_active) {
        return {
          authorized: false,
          isSuperAdmin: false,
          gymId,
          gymRole: null,
          status: null,
          permissions: [],
          hasRequiredPermission: false,
          denialReason: 'Account inactive or not found.'
        };
      }

      if (userRow.role === 'super_admin') {
        return {
          authorized: true,
          isSuperAdmin: true,
          gymId,
          gymRole: 'super_admin',
          status: 'active',
          permissions: [],
          hasRequiredPermission: true
        };
      }

      // 2. Check gym-scoped `user_gym_access`
      const accessRes = await db.query<{
        role: 'gym_owner' | 'manager' | 'trainer' | 'gym_member';
        status: 'active' | 'pending' | 'suspended' | 'revoked';
        permissions: unknown;
      }>(
        `SELECT role, status, permissions
         FROM public.user_gym_access
         WHERE user_id = $1 AND gym_id = $2
         LIMIT 1`,
        [ctx.userId, gymId]
      );

      const access = accessRes.rows[0];
      if (!access) {
        return {
          authorized: false,
          isSuperAdmin: false,
          gymId,
          gymRole: null,
          status: null,
          permissions: [],
          hasRequiredPermission: false,
          denialReason: `Forbidden: You do not possess authorized clearance for gym facility '${gymId}'.`
        };
      }

      if (access.status === 'suspended' || access.status === 'revoked' || access.status !== 'active') {
        return {
          authorized: false,
          isSuperAdmin: false,
          gymId,
          gymRole: access.role,
          status: access.status,
          permissions: [],
          hasRequiredPermission: false,
          denialReason: `Access Denied: Your privileges for this gym are currently '${access.status}'.`
        };
      }

      const perms: GymPermission[] = Array.isArray(access.permissions)
        ? (access.permissions as GymPermission[])
        : [];

      const hasPerm = requiredPermission ? perms.includes(requiredPermission) : true;

      return {
        authorized: hasPerm,
        isSuperAdmin: false,
        gymId,
        gymRole: access.role,
        status: access.status,
        permissions: perms,
        hasRequiredPermission: hasPerm,
        denialReason: hasPerm
          ? undefined
          : `Permission Denied: Missing required permission '${requiredPermission}' for this facility.`
      };
    });
  },

  /**
   * Verifies active gym membership in `gym_members` scoped strictly to `(ctx.userId, gymId)`.
   */
  async verifyGymMembership(
    ctx: VerifiedDbContext,
    gymId: string
  ): Promise<GymMembershipVerification> {
    if (!ctx.userId || !gymId) {
      return { isMember: false, gymId: gymId || '', memberId: null, status: null };
    }

    return withDbContext({ userId: ctx.userId, gymId }, async (db) => {
      const res = await db.query<{ id: string; status: string }>(
        `SELECT id, status
         FROM public.gym_members
         WHERE user_id = $1 AND gym_id = $2
         LIMIT 1`,
        [ctx.userId, gymId]
      );
      const row = res.rows[0];
      if (!row) {
        return { isMember: false, gymId, memberId: null, status: null };
      }
      return {
        isMember: row.status === 'active',
        gymId,
        memberId: row.id,
        status: row.status
      };
    });
  }
};
