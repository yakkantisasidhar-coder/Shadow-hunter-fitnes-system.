// server/src/db/repositories/userProfileRepository.ts
import { withDbContext, VerifiedDbContext } from '../context.js';
import { SubRole, UserProfile, UserRole } from '../../types.js';

export interface CreateUserProfileInput {
  id?: string;
  email: string;
  fullName: string;
  role?: UserRole;
  subscriptionTier?: UserProfile['subscriptionTier'];
  customAvatarUrl?: string;
  publicDisplayName?: string;
  publicBio?: string;
}

export interface UpdateUserProfileInput {
  fullName?: string;
  avatarUrl?: string;
  customAvatarUrl?: string;
  publicProfileEnabled?: boolean;
  publicDisplayName?: string;
  publicBio?: string;
  privacySettings?: UserProfile['privacySettings'];
}

function mapProfileRow(row: any): UserProfile {
  return {
    id: row.user_id || row.id,
    shId: row.sh_id ?? undefined,
    email: row.email || '',
    fullName: row.full_name,
    role: (row.role || 'individual') as UserRole,
    subRoles: Array.isArray(row.sub_roles) ? (row.sub_roles as SubRole[]) : [],
    subscriptionTier: (row.subscription_tier || 'free') as UserProfile['subscriptionTier'],
    avatarUrl: row.custom_avatar_url ?? undefined,
    customAvatarUrl: row.custom_avatar_url ?? undefined,
    publicProfileEnabled: row.public_profile_enabled ?? true,
    publicDisplayName: row.public_display_name ?? row.full_name,
    publicBio: row.public_bio ?? undefined,
    privacySettings: row.privacy_settings ?? {
      showBio: true,
      showBadges: true,
      showChallenges: true,
      showConsistency: true,
      showRankings: true
    },
    districtRank: row.district_rank ?? undefined,
    stateRank: row.state_rank ?? undefined,
    nationalRank: row.national_rank ?? undefined,
    createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at),
    updatedAt: row.updated_at instanceof Date ? row.updated_at.toISOString() : String(row.updated_at)
  };
}

/**
 * User Profile Repository.
 * Enforces strict self-isolation: all reads/creates/updates operate ONLY on `ctx.userId`
 * inside `withDbContext(ctx)`. One user can never read or modify another user's private profile.
 */
export const userProfileRepository = {
  async getPublicMemberProfile(memberId: string): Promise<{ status: 'found' | 'private' | 'not_found'; member?: any }> {
    if (!memberId || !memberId.trim()) return { status: 'not_found' };
    return withDbContext({ userId: 'anon', gymId: null }, async (db) => {
      const res = await db.query<{ result: any }>(
        `SELECT app.get_public_member_profile($1) AS result`,
        [memberId.trim()]
      );
      const result = res.rows[0]?.result;
      if (!result || result.status === 'not_found') return { status: 'not_found' };
      if (result.status === 'private') return { status: 'private' };
      return { status: 'found', member: result.member };
    });
  },

  async getOwnProfile(ctx: VerifiedDbContext): Promise<UserProfile | null> {
    if (!ctx.userId) {
      throw new Error('Authenticated user context is required to read user profile.');
    }

    return withDbContext(ctx, async (db) => {
      const res = await db.query(
        `SELECT id, user_id, sh_id, email, full_name, role, sub_roles, subscription_tier,
                custom_avatar_url, public_profile_enabled, public_display_name, public_bio,
                privacy_settings, district_rank, state_rank, national_rank, created_at, updated_at
         FROM public.user_profiles
         WHERE user_id = $1
         LIMIT 1`,
        [ctx.userId]
      );
      if (!res.rows[0]) return null;
      const profile = mapProfileRow(res.rows[0]);

      // Load active/revoked gym-scoped access records strictly for the authenticated user.
      // Never overwrites super_admin role, SH ID, email, or Firebase UID.
      let ownsVerifiedGym = false;
      let hasActiveTrainerAccess = false;
      try {
        const accessRes = await db.query(
          `SELECT uga.gym_id, uga.role, uga.status, uga.permissions, uga.granted_by, uga.created_at,
                  g.name AS gym_name, g.logo_url AS gym_logo_url, g.city AS gym_city, g.address AS gym_address,
                  g.status AS gym_status
           FROM public.user_gym_access uga
           LEFT JOIN public.gyms g ON g.id = uga.gym_id
           WHERE uga.user_id = $1
           ORDER BY CASE WHEN uga.role = 'gym_owner' THEN 0 ELSE 1 END, uga.created_at ASC`,
          [ctx.userId]
        );
        if (accessRes.rows.length > 0) {
          const gymAccess: Record<string, any> = {};
          let primaryActive: any = null;
          let primaryActiveRow: any = null;
          for (const row of accessRes.rows) {
            const rec = {
              gymId: row.gym_id,
              gymName: row.gym_name || row.gym_id,
              role: row.role,
              status: row.status,
              permissions: Array.isArray(row.permissions) ? row.permissions : [],
              assignedAt: row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at),
              assignedBy: row.granted_by || undefined
            };
            gymAccess[row.gym_id] = rec;
            if (row.status === 'active' && row.role === 'gym_owner') {
              ownsVerifiedGym = true;
            }
            if (row.status === 'active' && (row.role === 'trainer' || row.role === 'gym_trainer')) {
              hasActiveTrainerAccess = true;
            }
            if (!primaryActive && row.status === 'active') {
              primaryActive = rec;
              primaryActiveRow = row;
            }
          }
          profile.gymAccess = gymAccess;
          if (primaryActive) {
            profile.gymId = primaryActive.gymId;
            profile.gymName = primaryActive.gymName;
            profile.gymLogoUrl = primaryActiveRow?.gym_logo_url || undefined;
            profile.gymLocation = [primaryActiveRow?.gym_city, primaryActiveRow?.gym_address].filter(Boolean).join(' • ') || undefined;
            profile.gymVerificationStatus = primaryActiveRow?.gym_status || 'approved';
            profile.gymStatus = (primaryActiveRow?.gym_status || 'approved') as UserProfile['gymStatus'];
          }
        }
      } catch (_accessErr) {
        // Leave profile usable if a minimal mock/environment omits user_gym_access
      }

      // Fallback to authoritative ownership in public.gyms if no active user_gym_access row set gymId.
      // Never fabricates a gym ID or overwrites role/SH ID/email/Firebase UID.
      if (!profile.gymId) {
        try {
          const ownedRes = await db.query(
            `SELECT id, name, status, logo_url, city, address
             FROM public.gyms
             WHERE owner_id = $1
             ORDER BY created_at ASC
             LIMIT 1`,
            [ctx.userId]
          );
          const owned = ownedRes.rows[0];
          if (owned) {
            ownsVerifiedGym = true;
            profile.gymId = owned.id;
            profile.gymName = owned.name || owned.id;
            profile.gymLogoUrl = owned.logo_url || undefined;
            profile.gymLocation = [owned.city, owned.address].filter(Boolean).join(' • ') || undefined;
            profile.gymVerificationStatus = owned.status || 'approved';
            profile.gymStatus = owned.status || 'approved';
          }
        } catch (_ownedErr) {
          // Minimal mocks may omit public.gyms
        }
      }

      // Compute verified badge role exclusively from server-verified records.
      // Never grants permissions; display identity only.
      if (profile.role === 'super_admin') {
        profile.verifiedBadgeRole = 'super_admin';
      } else if (ownsVerifiedGym) {
        profile.verifiedBadgeRole = 'gym_owner';
      } else if (hasActiveTrainerAccess || profile.subRoles?.includes('trainer')) {
        profile.verifiedBadgeRole = 'trainer';
      } else if (profile.role === 'gym_member' || Boolean(profile.gymId)) {
        profile.verifiedBadgeRole = 'gym_member';
      } else {
        profile.verifiedBadgeRole = 'individual';
      }

      return profile;
    });
  },

  async createProfile(ctx: VerifiedDbContext, input: CreateUserProfileInput): Promise<UserProfile> {
    if (!ctx.userId) {
      throw new Error('Authenticated user context is required to create user profile.');
    }

    // Prevent role escalation: never allow creating a super_admin profile from client input
    const safeRole: UserRole =
      input.role === 'gym_member' || input.role === 'gym_owner' || input.role === 'individual'
        ? input.role
        : 'individual';

    const profileId = input.id || ctx.userId;

    return withDbContext(ctx, async (db) => {
      const res = await db.query(
        `INSERT INTO public.user_profiles (
           id, user_id, email, full_name, role, subscription_tier,
           custom_avatar_url, public_display_name, public_bio
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
         RETURNING id, user_id, email, full_name, role, sub_roles, subscription_tier,
                   custom_avatar_url, public_profile_enabled, public_display_name, public_bio,
                   privacy_settings, district_rank, state_rank, national_rank, created_at, updated_at`,
        [
          profileId,
          ctx.userId,
          input.email.trim().toLowerCase(),
          input.fullName.trim(),
          safeRole,
          input.subscriptionTier || 'free',
          input.customAvatarUrl ?? null,
          input.publicDisplayName ?? input.fullName.trim(),
          input.publicBio ?? null
        ]
      );
      return mapProfileRow(res.rows[0]);
    });
  },

  async updateOwnProfile(
    ctx: VerifiedDbContext,
    patch: UpdateUserProfileInput
  ): Promise<UserProfile | null> {
    if (!ctx.userId) {
      throw new Error('Authenticated user context is required to update user profile.');
    }

    const updates: string[] = [];
    const values: unknown[] = [ctx.userId];

    if (patch.fullName !== undefined) {
      values.push(patch.fullName.trim());
      updates.push(`full_name = $${values.length}`);
    }
    const nextAvatar = patch.customAvatarUrl !== undefined ? patch.customAvatarUrl : patch.avatarUrl;
    if (nextAvatar !== undefined) {
      values.push(nextAvatar || null);
      updates.push(`custom_avatar_url = $${values.length}`);
    }
    if (patch.publicProfileEnabled !== undefined) {
      values.push(patch.publicProfileEnabled);
      updates.push(`public_profile_enabled = $${values.length}`);
    }
    if (patch.publicDisplayName !== undefined) {
      values.push(patch.publicDisplayName);
      updates.push(`public_display_name = $${values.length}`);
    }
    if (patch.publicBio !== undefined) {
      values.push(patch.publicBio);
      updates.push(`public_bio = $${values.length}`);
    }
    if (patch.privacySettings !== undefined) {
      values.push(JSON.stringify(patch.privacySettings));
      updates.push(`privacy_settings = $${values.length}::jsonb`);
    }

    if (updates.length === 0) {
      return this.getOwnProfile(ctx);
    }

    updates.push('updated_at = NOW()');

    return withDbContext(ctx, async (db) => {
      const res = await db.query(
        `UPDATE public.user_profiles
         SET ${updates.join(', ')}
         WHERE user_id = $1
         RETURNING id, user_id, sh_id, email, full_name, role, sub_roles, subscription_tier,
                   custom_avatar_url, public_profile_enabled, public_display_name, public_bio,
                   privacy_settings, district_rank, state_rank, national_rank, created_at, updated_at`,
        values
      );
      return res.rows[0] ? mapProfileRow(res.rows[0]) : null;
    });
  }
};
