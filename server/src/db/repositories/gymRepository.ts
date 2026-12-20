// server/src/db/repositories/gymRepository.ts
import { withDbContext, VerifiedDbContext } from '../context.js';
import { outboxRepository } from './outboxRepository.js';
import {
  assertGymContext,
  assertUserContext,
  mapPgError,
  normalizePagination,
  PaginationParams,
  RepositoryNotFoundError,
  RepositoryAuthorizationError,
  toIsoString
} from './repoUtils.js';

export interface PublicGymDirectoryItem {
  id: string;
  name: string;
  address: string;
  city: string;
  district?: string;
  state?: string;
  country?: string;
  capacity: number;
  memberCount: number;
  facilities: string[];
  partnershipTier?: string;
  status: string;
  claimStatus: string;
  verificationStatus: string;
  logoUrl?: string;
  coverImageUrl?: string;
  websiteUrl?: string;
  websiteStatus?: string;
  websiteVerifiedAt?: string;
}

export interface CreateGymInput {
  id: string;
  name: string;
  ownerEmail: string;
  ownerName: string;
  address: string;
  city: string;
  phone?: string;
  joinCode: string;
  capacity?: number;
  facilities?: string[];
}

export const gymRepository = {
  /**
   * Public gym discovery via the sanitized `public_gym_directory` view.
   * Never exposes `owner_email`, `owner_name`, `phone`, or `join_code`.
   */
  async listPublicDirectory(pagination?: PaginationParams): Promise<PublicGymDirectoryItem[]> {
    const { limit, offset } = normalizePagination(pagination);
    return withDbContext({ userId: null, gymId: null }, async (db) => {
      const res = await db.query(
        `SELECT id, name, address, city, capacity, member_count, facilities,
                status, claim_status, verification_status, logo_url, cover_image_url
         FROM public.public_gym_directory
         ORDER BY name ASC
         LIMIT $1 OFFSET $2`,
        [limit, offset]
      );
      return res.rows.map((r: any) => ({
        id: r.id,
        name: r.name,
        address: r.address,
        city: r.city,
        capacity: Number(r.capacity),
        memberCount: Number(r.member_count),
        facilities: Array.isArray(r.facilities) ? r.facilities : [],
        status: r.status,
        claimStatus: r.claim_status,
        verificationStatus: r.verification_status,
        logoUrl: r.logo_url ?? undefined,
        coverImageUrl: r.cover_image_url ?? undefined
      }));
    });
  },

  async getPublicGymById(gymId: string): Promise<PublicGymDirectoryItem | null> {
    if (!gymId || !gymId.trim()) return null;
    return withDbContext({ userId: 'anon', gymId: null }, async (db) => {
      const res = await db.query(
        `SELECT id, name, address, city, capacity, member_count, facilities,
                status, claim_status, verification_status, logo_url, cover_image_url
         FROM public.public_gym_directory
         WHERE id = $1
         LIMIT 1`,
        [gymId.trim()]
      );
      const r = res.rows[0];
      if (!r) return null;
      return {
        id: r.id,
        name: r.name,
        address: r.address,
        city: r.city,
        capacity: Number(r.capacity),
        memberCount: Number(r.member_count),
        facilities: Array.isArray(r.facilities) ? r.facilities : [],
        status: r.status,
        claimStatus: r.claim_status,
        verificationStatus: r.verification_status,
        logoUrl: r.logo_url ?? undefined,
        coverImageUrl: r.cover_image_url ?? undefined
      };
    });
  },

  async getGymById(ctx: VerifiedDbContext, gymId: string) {
    const { userId } = assertGymContext(ctx, gymId);
    return withDbContext({ userId, gymId }, async (db) => {
      const res = await db.query(
        `SELECT id, name, owner_id, owner_email, owner_name, address, city, phone, join_code,
                capacity, member_count, facilities, status, claim_status, verification_status,
                logo_url, cover_image_url, created_at, updated_at
         FROM public.gyms
         WHERE id = $1
         LIMIT 1`,
        [gymId]
      );
      return res.rows[0] || null;
    });
  },

  async createGym(ctx: VerifiedDbContext, input: CreateGymInput) {
    const userId = assertUserContext(ctx);
    try {
      return await withDbContext({ userId, gymId: input.id }, async (db) => {
        const gymRes = await db.query(
          `INSERT INTO public.gyms (
             id, name, owner_id, owner_email, owner_name, address, city, phone, join_code,
             capacity, facilities, status, claim_status, verification_status
           ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, 'pending', 'verified', 'pending')
           RETURNING *`,
          [
            input.id,
            input.name,
            userId,
            input.ownerEmail.toLowerCase(),
            input.ownerName,
            input.address,
            input.city,
            input.phone ?? null,
            input.joinCode,
            input.capacity ?? 100,
            input.facilities ?? []
          ]
        );

        await db.query(
          `INSERT INTO public.user_gym_access (user_id, gym_id, role, status, permissions)
           VALUES ($1, $2, 'gym_owner', 'active', '["manage_members","manage_gym_staff","manage_billing","manage_group_classes","manage_personal_training","edit_gym_info","manage_whatsapp"]'::jsonb)
           ON CONFLICT (user_id, gym_id) DO UPDATE SET role = 'gym_owner', status = 'active', updated_at = NOW()`,
          [userId, input.id]
        );

        return gymRes.rows[0];
      });
    } catch (err) {
      throw mapPgError(err);
    }
  },

  async listMembers(ctx: VerifiedDbContext, gymId: string, status?: string, pagination?: PaginationParams) {
    const { userId } = assertGymContext(ctx, gymId);
    const { limit, offset } = normalizePagination(pagination);
    return withDbContext({ userId, gymId }, async (db) => {
      const params: unknown[] = [gymId];
      let where = 'WHERE gym_id = $1';
      if (status) {
        params.push(status);
        where += ` AND status = $${params.length}`;
      }
      params.push(limit, offset);
      const res = await db.query(
        `SELECT * FROM public.gym_members
         ${where}
         ORDER BY created_at DESC
         LIMIT $${params.length - 1} OFFSET $${params.length}`,
        params
      );
      return res.rows;
    });
  },

  async submitJoinRequest(
    ctx: VerifiedDbContext,
    gymId: string,
    input: { id: string; userName: string; userEmail: string; phone?: string; planId?: string }
  ) {
    const { userId } = assertGymContext(ctx, gymId);
    try {
      return await withDbContext({ userId, gymId }, async (db) => {
        const res = await db.query(
          `INSERT INTO public.gym_members (
             id, gym_id, user_id, user_name, user_email, phone, status, plan_id,
             start_date, expiry_date
           ) VALUES ($1, $2, $3, $4, $5, $6, 'pending', $7, NOW(), NOW() + INTERVAL '30 days')
           RETURNING *`,
          [input.id, gymId, userId, input.userName, input.userEmail.toLowerCase(), input.phone ?? null, input.planId ?? null]
        );
        if (res.rows[0]) {
          await outboxRepository.insertOutboxEvent(db, {
            idempotencyKey: `join-request-${input.id}`,
            eventType: 'gym.join_request_submitted',
            aggregateType: 'gym_member',
            aggregateId: input.id,
            payload: {
              memberId: input.id,
              gymId,
              userName: input.userName,
              userEmail: input.userEmail,
              planId: input.planId ?? null,
              status: 'pending'
            },
            gymId,
            userId
          });
        }
        return res.rows[0];
      });
    } catch (err) {
      throw mapPgError(err);
    }
  },

  async listTeamMembers(ctx: VerifiedDbContext, gymId: string) {
    const { userId } = assertGymContext(ctx, gymId);
    return withDbContext({ userId, gymId }, async (db) => {
      const res = await db.query(
        `SELECT * FROM public.team_members WHERE gym_id = $1 ORDER BY invited_at DESC`,
        [gymId]
      );
      return res.rows;
    });
  },

  async createTeamInvite(
    ctx: VerifiedDbContext,
    gymId: string,
    input: { id: string; email: string; role: string; permissions: string[]; inviteToken: string; expiresAt: string }
  ) {
    const { userId } = assertGymContext(ctx, gymId);
    try {
      return await withDbContext({ userId, gymId }, async (db) => {
        const res = await db.query(
          `INSERT INTO public.team_invites (
             id, gym_id, email, role, permissions, invite_token, status, expires_at, created_by
           ) VALUES ($1, $2, $3, $4, $5, $6, 'pending', $7, $8)
           RETURNING *`,
          [input.id, gymId, input.email.toLowerCase(), input.role, input.permissions, input.inviteToken, input.expiresAt, userId]
        );
        return res.rows[0];
      });
    } catch (err) {
      throw mapPgError(err);
    }
  },

  async getBranding(ctx: VerifiedDbContext, gymId: string) {
    const { userId } = assertGymContext(ctx, gymId);
    return withDbContext({ userId, gymId }, async (db) => {
      const res = await db.query(
        `SELECT * FROM public.gym_brandings WHERE gym_id = $1 LIMIT 1`,
        [gymId]
      );
      return res.rows[0] || null;
    });
  },

  async upsertBranding(
    ctx: VerifiedDbContext,
    gymId: string,
    input: { gymName: string; primaryColor?: string; secondaryColor?: string; logoUrl?: string; coverImageUrl?: string; tagline?: string; customDomain?: string; whiteLabelEnabled?: boolean }
  ) {
    const { userId } = assertGymContext(ctx, gymId);
    return withDbContext({ userId, gymId }, async (db) => {
      const res = await db.query(
        `INSERT INTO public.gym_brandings (
           gym_id, gym_name, primary_color, secondary_color, logo_url, cover_image_url,
           tagline, custom_domain, white_label_enabled, updated_at
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, NOW())
         ON CONFLICT (gym_id) DO UPDATE SET
           gym_name = EXCLUDED.gym_name,
           primary_color = COALESCE(EXCLUDED.primary_color, gym_brandings.primary_color),
           secondary_color = COALESCE(EXCLUDED.secondary_color, gym_brandings.secondary_color),
           logo_url = COALESCE(EXCLUDED.logo_url, gym_brandings.logo_url),
           cover_image_url = COALESCE(EXCLUDED.cover_image_url, gym_brandings.cover_image_url),
           tagline = COALESCE(EXCLUDED.tagline, gym_brandings.tagline),
           custom_domain = COALESCE(EXCLUDED.custom_domain, gym_brandings.custom_domain),
           white_label_enabled = COALESCE(EXCLUDED.white_label_enabled, gym_brandings.white_label_enabled),
           updated_at = NOW()
         RETURNING *`,
        [
          gymId,
          input.gymName,
          input.primaryColor ?? '#E11D48',
          input.secondaryColor ?? '#0F172A',
          input.logoUrl ?? null,
          input.coverImageUrl ?? null,
          input.tagline ?? null,
          input.customDomain ?? null,
          input.whiteLabelEnabled ?? false
        ]
      );
      return res.rows[0];
    });
  },

  async listGalleryItems(ctx: VerifiedDbContext, gymId: string) {
    const { userId } = assertGymContext(ctx, gymId);
    return withDbContext({ userId, gymId }, async (db) => {
      const res = await db.query(
        `SELECT * FROM public.gym_gallery_items WHERE gym_id = $1 ORDER BY display_order ASC, uploaded_at DESC`,
        [gymId]
      );
      return res.rows;
    });
  },

  async addGalleryItem(
    ctx: VerifiedDbContext,
    gymId: string,
    input: { id: string; imageUrl: string; caption?: string; displayOrder?: number }
  ) {
    const { userId } = assertGymContext(ctx, gymId);
    return withDbContext({ userId, gymId }, async (db) => {
      const res = await db.query(
        `INSERT INTO public.gym_gallery_items (id, gym_id, image_url, caption, display_order)
         VALUES ($1, $2, $3, $4, $5)
         RETURNING *`,
        [input.id, gymId, input.imageUrl, input.caption ?? null, input.displayOrder ?? 0]
      );
      return res.rows[0];
    });
  },

  async submitGymClaim(
    ctx: VerifiedDbContext,
    gymId: string,
    input: { id: string; gymName: string; claimantName: string; claimantEmail: string; businessRegistrationNumber?: string; proofDocumentUrl?: string }
  ) {
    const { userId } = assertGymContext(ctx, gymId);
    try {
      return await withDbContext({ userId, gymId }, async (db) => {
        const res = await db.query(
          `INSERT INTO public.gym_claims (
             id, gym_id, gym_name, claimant_user_id, claimant_name, claimant_email,
             business_registration_number, proof_document_url, status
           ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'pending')
           RETURNING *`,
          [
            input.id,
            gymId,
            input.gymName,
            userId,
            input.claimantName,
            input.claimantEmail.toLowerCase(),
            input.businessRegistrationNumber ?? null,
            input.proofDocumentUrl ?? null
          ]
        );
        return res.rows[0];
      });
    } catch (err) {
      throw mapPgError(err);
    }
  },

  async reviewGymClaim(
    ctx: VerifiedDbContext,
    gymId: string,
    claimId: string,
    decision: 'approved' | 'rejected',
    rejectionReason?: string
  ) {
    const { userId } = assertGymContext(ctx, gymId);
    return withDbContext({ userId, gymId }, async (db) => {
      const res = await db.query(
        `UPDATE public.gym_claims
         SET status = $3,
             reviewed_at = NOW(),
             reviewed_by = $4,
             rejection_reason = $5
         WHERE id = $1 AND gym_id = $2
         RETURNING *`,
        [claimId, gymId, decision, userId, rejectionReason ?? null]
      );
      if (!res.rows[0]) {
        throw new RepositoryNotFoundError(`Gym claim '${claimId}' not found.`);
      }
      return {
        ...res.rows[0],
        reviewedAt: toIsoString(res.rows[0].reviewed_at)
      };
    });
  },

  /**
   * Approves a gym membership request atomically inside a transaction.
   * Enforces:
   * 1. Authorization: Verifies the caller is gym_owner, super_admin, or has manage_members permission.
   * 2. Tenant isolation: Member record must belong to gymId.
   * 3. Row locking (FOR UPDATE) to prevent concurrent double-approvals.
   * 4. Updates member status to 'active', increments gym member_count, updates user profile.
   * 5. Atomically inserts audit log and notification.
   * 6. Emits 'gym.member_joined' transactional outbox event.
   */
  async approveMembershipRequest(
    ctx: VerifiedDbContext,
    gymId: string,
    memberId: string,
    options?: { assignedTrainerId?: string; assignedTrainerName?: string }
  ) {
    const { userId } = assertGymContext(ctx, gymId);
    try {
      return await withDbContext({ userId, gymId }, async (db) => {
        // 1. Authorization check
        const userRes = await db.query(
          `SELECT role FROM public.users WHERE id = $1 LIMIT 1`,
          [userId]
        );
        const isSuperAdmin = userRes.rows[0]?.role === 'super_admin';

        const authRes = await db.query(
          `SELECT role, permissions, status FROM public.user_gym_access
           WHERE user_id = $1 AND gym_id = $2
           LIMIT 1`,
          [userId, gymId]
        );
        const access = authRes.rows[0];
        const isOwner = access?.role === 'gym_owner' && access?.status === 'active';
        const perms: string[] = Array.isArray(access?.permissions) ? access.permissions : [];
        const hasPermission = isSuperAdmin || isOwner || perms.includes('manage_members') || perms.includes('manage_gym_members');
        if (!hasPermission) {
          throw new RepositoryAuthorizationError(`User '${userId}' lacks clearance to approve memberships for gym facility '${gymId}'.`);
        }

        // 2. Select and lock membership application
        const memberRes = await db.query(
          `SELECT id, gym_id, user_id, user_name, user_email, phone, status, plan_id
           FROM public.gym_members
           WHERE id = $1 AND gym_id = $2
           FOR UPDATE`,
          [memberId, gymId]
        );
        const member = memberRes.rows[0];
        if (!member) {
          throw new RepositoryNotFoundError(`Membership application '${memberId}' not found for gym '${gymId}'.`);
        }

        // 3. Prevent duplicate approval
        if (member.status === 'active') {
          return { ...member, alreadyApproved: true };
        }

        // 4. Update member record to active
        const updateRes = await db.query(
          `UPDATE public.gym_members
           SET status = 'active',
               approved_at = NOW(),
               start_date = CURRENT_DATE,
               expiry_date = CURRENT_DATE + INTERVAL '30 days',
               assigned_trainer_id = COALESCE($3, assigned_trainer_id),
               assigned_trainer_name = COALESCE($4, assigned_trainer_name),
               updated_at = NOW()
           WHERE id = $1 AND gym_id = $2
           RETURNING *`,
          [memberId, gymId, options?.assignedTrainerId ?? null, options?.assignedTrainerName ?? null]
        );
        const updatedMember = updateRes.rows[0];

        // 5. Increment gym member count atomically
        await db.query(
          `UPDATE public.gyms
           SET member_count = member_count + 1, updated_at = NOW()
           WHERE id = $1`,
          [gymId]
        );

        // 6. Update user profile to gym_member role and approved status
        await db.query(
          `UPDATE public.user_profiles
           SET role = CASE WHEN role = 'individual' THEN 'gym_member' ELSE role END,
               gym_status = 'approved',
               updated_at = NOW()
           WHERE user_id = $1`,
          [member.user_id]
        );

        // 7. Audit log
        await db.query(
          `INSERT INTO public.audit_logs (gym_id, user_id, action, target_type, target_id, details)
           VALUES ($1, $2, 'membership_approved', 'gym_member', $3, $4::jsonb)`,
          [
            gymId,
            userId,
            memberId,
            JSON.stringify({
              memberUserId: member.user_id,
              userName: member.user_name,
              approvedBy: userId,
              assignedTrainerId: options?.assignedTrainerId ?? null
            })
          ]
        );

        // 8. Notification
        await db.query(
          `INSERT INTO public.notifications (user_id, title, message, type, read)
           VALUES ($1, 'Gym Membership Approved!', $2, 'gym', false)`,
          [
            member.user_id,
            `Congratulations! Your membership at the gym is now approved.`
          ]
        );

        // 9. Transactional outbox event 'gym.member_joined'
        await outboxRepository.insertOutboxEvent(db, {
          idempotencyKey: `member-joined-${memberId}`,
          eventType: 'gym.member_joined',
          aggregateType: 'gym_member',
          aggregateId: memberId,
          payload: {
            memberId,
            gymId,
            userId: member.user_id,
            userName: member.user_name,
            userEmail: member.user_email,
            planId: member.plan_id ?? null,
            status: 'active'
          },
          gymId,
          userId: member.user_id
        });

        return updatedMember;
      });
    } catch (err) {
      throw mapPgError(err);
    }
  },

  /**
   * Rejects a gym membership request atomically inside a transaction.
   */
  async rejectMembershipRequest(
    ctx: VerifiedDbContext,
    gymId: string,
    memberId: string,
    reason?: string
  ) {
    const { userId } = assertGymContext(ctx, gymId);
    try {
      return await withDbContext({ userId, gymId }, async (db) => {
        const userRes = await db.query(
          `SELECT role FROM public.users WHERE id = $1 LIMIT 1`,
          [userId]
        );
        const isSuperAdmin = userRes.rows[0]?.role === 'super_admin';

        const authRes = await db.query(
          `SELECT role, permissions, status FROM public.user_gym_access
           WHERE user_id = $1 AND gym_id = $2
           LIMIT 1`,
          [userId, gymId]
        );
        const access = authRes.rows[0];
        const isOwner = access?.role === 'gym_owner' && access?.status === 'active';
        const perms: string[] = Array.isArray(access?.permissions) ? access.permissions : [];
        const hasPermission = isSuperAdmin || isOwner || perms.includes('manage_members') || perms.includes('manage_gym_members');
        if (!hasPermission) {
          throw new RepositoryAuthorizationError(`User '${userId}' lacks clearance to reject memberships for gym facility '${gymId}'.`);
        }

        const memberRes = await db.query(
          `SELECT id, gym_id, user_id, user_name, user_email, status
           FROM public.gym_members
           WHERE id = $1 AND gym_id = $2
           FOR UPDATE`,
          [memberId, gymId]
        );
        const member = memberRes.rows[0];
        if (!member) {
          throw new RepositoryNotFoundError(`Membership application '${memberId}' not found for gym '${gymId}'.`);
        }

        const updateRes = await db.query(
          `UPDATE public.gym_members
           SET status = 'rejected',
               updated_at = NOW()
           WHERE id = $1 AND gym_id = $2
           RETURNING *`,
          [memberId, gymId]
        );

        await db.query(
          `UPDATE public.user_profiles
           SET gym_status = 'rejected',
               updated_at = NOW()
           WHERE user_id = $1`,
          [member.user_id]
        );

        await db.query(
          `INSERT INTO public.audit_logs (gym_id, user_id, action, target_type, target_id, details)
           VALUES ($1, $2, 'membership_rejected', 'gym_member', $3, $4::jsonb)`,
          [
            gymId,
            userId,
            memberId,
            JSON.stringify({
              memberUserId: member.user_id,
              rejectedBy: userId,
              reason: reason ?? null
            })
          ]
        );

        return updateRes.rows[0];
      });
    } catch (err) {
      throw mapPgError(err);
    }
  }
};
