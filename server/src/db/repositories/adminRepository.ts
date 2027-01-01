// server/src/db/repositories/adminRepository.ts
import { withDbContext, VerifiedDbContext } from '../context.js';
import {
  assertUserContext,
  mapPgError,
  normalizePagination,
  PaginationParams,
  RepositoryAuthorizationError,
  RepositoryNotFoundError
} from './repoUtils.js';

async function assertSuperAdminDb(ctx: VerifiedDbContext): Promise<string> {
  const userId = assertUserContext(ctx);
  return userId;
}

export const adminRepository = {
  async getPlatformMetrics(ctx: VerifiedDbContext) {
    const userId = await assertSuperAdminDb(ctx);
    return withDbContext({ userId, gymId: null }, async (db) => {
      const [usersRes, gymsRes, paymentsRes, workoutsRes] = await Promise.all([
        db.query<{ count: string }>(`SELECT COUNT(*)::text AS count FROM public.user_profiles`),
        db.query<{ total: string; approved: string; pending: string }>(
          `SELECT COUNT(*)::text AS total,
                  COUNT(*) FILTER (WHERE status = 'approved')::text AS approved,
                  COUNT(*) FILTER (WHERE status = 'pending')::text AS pending
           FROM public.gyms`
        ),
        db.query<{ count: string; revenue: string }>(
          `SELECT COUNT(*)::text AS count, COALESCE(SUM(amount_inr), 0)::text AS revenue
           FROM public.payments WHERE status = 'captured'`
        ),
        db.query<{ count: string }>(`SELECT COUNT(*)::text AS count FROM public.workout_history`)
      ]);

      return {
        totalUsers: Number(usersRes.rows[0]?.count ?? 0),
        activeGyms: Number(gymsRes.rows[0]?.approved ?? 0),
        totalGyms: Number(gymsRes.rows[0]?.total ?? 0),
        pendingGyms: Number(gymsRes.rows[0]?.pending ?? 0),
        totalRevenueInr: Number(paymentsRes.rows[0]?.revenue ?? 0),
        subscriptionsCount: Number(paymentsRes.rows[0]?.count ?? 0),
        totalWorkoutsLogged: Number(workoutsRes.rows[0]?.count ?? 0)
      };
    });
  },

  async listUsers(ctx: VerifiedDbContext, filters?: { search?: string; role?: string }, pagination?: PaginationParams) {
    const userId = await assertSuperAdminDb(ctx);
    const { limit, offset } = normalizePagination(pagination);
    return withDbContext({ userId, gymId: null }, async (db) => {
      const params: unknown[] = [];
      const clauses: string[] = [];
      if (filters?.search) {
        params.push(`%${filters.search.toLowerCase()}%`);
        clauses.push(`(LOWER(full_name) LIKE $${params.length} OR LOWER(email) LIKE $${params.length} OR COALESCE(sh_id, '') LIKE $${params.length})`);
      }
      if (filters?.role && filters.role !== 'All') {
        params.push(filters.role);
        clauses.push(`role = $${params.length}`);
      }
      const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
      params.push(limit, offset);
      const res = await db.query(
        `SELECT up.*, u.is_active AS user_is_active
         FROM public.user_profiles up
         LEFT JOIN public.users u ON u.id = up.user_id
         ${where}
         ORDER BY up.created_at DESC
         LIMIT $${params.length - 1} OFFSET $${params.length}`,
        params
      );
      return res.rows.map((r: any) => ({
        id: r.user_id || r.id,
        userId: r.user_id || r.id,
        shId: r.sh_id || undefined,
        email: r.email || '',
        fullName: r.full_name || 'Athlete',
        role: r.role || 'individual',
        subRoles: r.sub_roles || [],
        gymId: r.gym_id || undefined,
        gymName: r.gym_name || undefined,
        gymStatus: r.gym_status || 'none',
        subscriptionTier: r.subscription_tier || 'free',
        isSuspended: Boolean(r.is_suspended || r.user_is_active === false),
        avatarUrl: r.avatar_url || r.custom_avatar_url || undefined,
        createdAt: r.created_at,
        updatedAt: r.updated_at
      }));
    });
  },

  async setUserSuspension(ctx: VerifiedDbContext, targetUserId: string, suspended: boolean, actorEmail: string) {
    const userId = await assertSuperAdminDb(ctx);
    return withDbContext({ userId, gymId: null }, async (db) => {
      const targetRes = await db.query<{ id: string; email: string; role: string }>(
        `SELECT id, email, role FROM public.users WHERE id = $1`,
        [targetUserId]
      );
      const target = targetRes.rows[0];
      if (!target) {
        throw new RepositoryNotFoundError(`User '${targetUserId}' not found.`);
      }
      if (target.role === 'super_admin') {
        throw new RepositoryAuthorizationError('Cannot suspend a Super Admin account.');
      }

      const userRes = await db.query(
        `UPDATE public.users
         SET is_active = $2,
             updated_at = NOW()
         WHERE id = $1
         RETURNING id, email, role, is_active`,
        [targetUserId, !suspended]
      );
      await db.query(
        `UPDATE public.user_profiles
         SET is_suspended = $2,
             sessions_revoked_at = CASE WHEN $2 THEN NOW() ELSE sessions_revoked_at END,
             token_version = CASE WHEN $2 THEN COALESCE(token_version, 1) + 1 ELSE COALESCE(token_version, 1) END,
             updated_at = NOW()
         WHERE user_id = $1`,
        [targetUserId, suspended]
      );
      const rand = Math.random().toString(36).slice(2, 8);
      await db.query(
        `INSERT INTO public.audit_logs (id, actor_id, actor_email, actor_role, action, target_type, target_id, details)
         VALUES ($1, $2, $3, 'super_admin', $4, 'user', $5, $6)`,
        [
          `audit-${Date.now()}-${rand}`,
          userId,
          actorEmail,
          suspended ? 'SUSPEND_USER' : 'RESTORE_USER',
          targetUserId,
          `${suspended ? 'Suspended' : 'Restored'} user ${target.email} (${targetUserId})`
        ]
      );
      // Persist notification for Super Admin audit trail (non-fatal if schema differs)
      try {
        await db.query(
          `INSERT INTO public.notifications (id, user_id, title, message, type, read, created_at)
           VALUES ($1, $2, $3, $4, 'system', FALSE, NOW())`,
          [
            `notif-${Date.now()}-${rand}`,
            userId,
            suspended ? 'Account Suspended' : 'Account Restored',
            `${suspended ? 'Suspended' : 'Restored'} account ${target.email}.`
          ]
        );
      } catch {
        // Ignore notification insert failure so core suspension never rolls back
      }
      return {
        ...userRes.rows[0],
        isSuspended: suspended
      };
    });
  },

  async updateUserRole(ctx: VerifiedDbContext, targetUserId: string, role: string, subRoles: string[] | undefined, actorEmail: string) {
    const userId = await assertSuperAdminDb(ctx);
    const dbRole = role === 'super_admin' ? 'super_admin' : role === 'gym_owner' ? 'gym_owner' : role === 'trainer' ? 'trainer' : 'user';
    return withDbContext({ userId, gymId: null }, async (db) => {
      const userRes = await db.query(
        `UPDATE public.users SET role = $2, updated_at = NOW() WHERE id = $1 RETURNING id, email, role`,
        [targetUserId, dbRole]
      );
      if (!userRes.rows[0]) {
        throw new RepositoryNotFoundError(`User '${targetUserId}' not found.`);
      }
      await db.query(
        `UPDATE public.user_profiles
         SET role = $2,
             sub_roles = COALESCE($3::jsonb, sub_roles),
             updated_at = NOW()
         WHERE user_id = $1`,
        [targetUserId, role, subRoles ? JSON.stringify(subRoles) : null]
      );
      await db.query(
        `INSERT INTO public.audit_logs (id, actor_id, actor_email, actor_role, action, target_type, target_id, details)
         VALUES ($1, $2, $3, 'super_admin', 'CHANGE_USER_ROLE', 'user', $4, $5)`,
        [`audit-${Date.now()}`, userId, actorEmail, targetUserId, `Changed user role to ${role}`]
      );
      return userRes.rows[0];
    });
  },

  async listGymAccessUsers(ctx: VerifiedDbContext, search?: string) {
    const userId = await assertSuperAdminDb(ctx);
    return withDbContext({ userId, gymId: null }, async (db) => {
      const params: unknown[] = [];
      let where = '';
      if (search) {
        params.push(`%${search.toLowerCase()}%`);
        where = `WHERE LOWER(p.full_name) LIKE $1 OR LOWER(p.email) LIKE $1 OR COALESCE(p.sh_id, '') LIKE $1`;
      }
      const res = await db.query(
        `SELECT p.user_id, p.sh_id, p.full_name, p.email, p.role, p.is_suspended,
                COALESCE(json_agg(uga.*) FILTER (WHERE uga.gym_id IS NOT NULL), '[]') AS gym_access
         FROM public.user_profiles p
         LEFT JOIN public.user_gym_access uga ON uga.user_id = p.user_id
         ${where}
         GROUP BY p.user_id, p.sh_id, p.full_name, p.email, p.role, p.is_suspended
         ORDER BY p.full_name ASC`,
        params
      );
      return res.rows.map((r: any) => ({
        id: r.user_id,
        shId: r.sh_id ?? undefined,
        fullName: r.full_name,
        email: r.email,
        role: r.role,
        isSuspended: Boolean(r.is_suspended),
        gymAccess: Array.isArray(r.gym_access)
          ? Object.fromEntries(r.gym_access.map((ga: any) => [ga.gym_id, ga]))
          : {}
      }));
    });
  },

  async grantGymAccess(
    ctx: VerifiedDbContext,
    input: { targetUserId: string; gymId: string; role: string; permissions: string[]; actorEmail: string }
  ) {
    const userId = await assertSuperAdminDb(ctx);
    try {
      return await withDbContext({ userId, gymId: input.gymId }, async (db) => {
        const res = await db.query(
          `INSERT INTO public.user_gym_access (user_id, gym_id, role, status, permissions, granted_by, updated_at)
           VALUES ($1, $2, $3, 'active', $4::jsonb, $5, NOW())
           ON CONFLICT (user_id, gym_id) DO UPDATE SET
             role = EXCLUDED.role,
             status = 'active',
             permissions = EXCLUDED.permissions,
             granted_by = EXCLUDED.granted_by,
             updated_at = NOW()
           RETURNING *`,
          [input.targetUserId, input.gymId, input.role, JSON.stringify(input.permissions), userId]
        );
        await db.query(
          `INSERT INTO public.audit_logs (id, actor_id, actor_email, actor_role, action, target_type, target_id, gym_id, details)
           VALUES ($1, $2, $3, 'super_admin', 'GRANT_GYM_ACCESS', 'user', $4, $5, $6)`,
          [`audit-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`, userId, input.actorEmail, input.targetUserId, input.gymId, `Granted ${input.role} access for gym ${input.gymId}`]
        );
        return res.rows[0];
      });
    } catch (err) {
      throw mapPgError(err);
    }
  },

  async revokeGymAccess(ctx: VerifiedDbContext, targetUserId: string, gymId: string, actorEmail: string) {
    const userId = await assertSuperAdminDb(ctx);
    return withDbContext({ userId, gymId }, async (db) => {
      const res = await db.query(
        `UPDATE public.user_gym_access SET status = 'revoked', updated_at = NOW()
         WHERE user_id = $1 AND gym_id = $2 RETURNING *`,
        [targetUserId, gymId]
      );
      await db.query(
        `INSERT INTO public.audit_logs (id, actor_id, actor_email, actor_role, action, target_type, target_id, gym_id, details)
         VALUES ($1, $2, $3, 'super_admin', 'REVOKE_GYM_ACCESS', 'user', $4, $5, $6)`,
        [`audit-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`, userId, actorEmail, targetUserId, gymId, `Revoked access for gym ${gymId}`]
      );
      return res.rows[0] || null;
    });
  },

  async updateGymAccessStatus(ctx: VerifiedDbContext, targetUserId: string, gymId: string, status: string, actorEmail: string) {
    const userId = await assertSuperAdminDb(ctx);
    return withDbContext({ userId, gymId }, async (db) => {
      const res = await db.query(
        `UPDATE public.user_gym_access SET status = $3, updated_at = NOW()
         WHERE user_id = $1 AND gym_id = $2 RETURNING *`,
        [targetUserId, gymId, status]
      );
      if (!res.rows[0]) throw new RepositoryNotFoundError('Gym access record not found.');
      await db.query(
        `INSERT INTO public.audit_logs (id, actor_id, actor_email, actor_role, action, target_type, target_id, gym_id, details)
         VALUES ($1, $2, $3, 'super_admin', 'UPDATE_GYM_ACCESS_STATUS', 'user', $4, $5, $6)`,
        [`audit-${Date.now()}`, userId, actorEmail, targetUserId, gymId, `Set gym access status to ${status}`]
      );
      return res.rows[0];
    });
  },

  async updateGymAccessPermissions(ctx: VerifiedDbContext, targetUserId: string, gymId: string, permissions: string[], actorEmail: string) {
    const userId = await assertSuperAdminDb(ctx);
    return withDbContext({ userId, gymId }, async (db) => {
      const res = await db.query(
        `UPDATE public.user_gym_access SET permissions = $3::jsonb, updated_at = NOW()
         WHERE user_id = $1 AND gym_id = $2 RETURNING *`,
        [targetUserId, gymId, JSON.stringify(permissions)]
      );
      if (!res.rows[0]) throw new RepositoryNotFoundError('Gym access record not found.');
      await db.query(
        `INSERT INTO public.audit_logs (id, actor_id, actor_email, actor_role, action, target_type, target_id, gym_id, details)
         VALUES ($1, $2, $3, 'super_admin', 'UPDATE_GYM_PERMISSIONS', 'user', $4, $5, $6)`,
        [`audit-${Date.now()}`, userId, actorEmail, targetUserId, gymId, `Updated permissions for gym ${gymId}`]
      );
      return res.rows[0];
    });
  },

  async listGyms(ctx: VerifiedDbContext) {
    const userId = await assertSuperAdminDb(ctx);
    return withDbContext({ userId, gymId: null }, async (db) => {
      const res = await db.query(`SELECT * FROM public.gyms ORDER BY created_at DESC`);
      return res.rows;
    });
  },

  async updateGymStatus(ctx: VerifiedDbContext, gymId: string, status: string, actorEmail: string) {
    const userId = await assertSuperAdminDb(ctx);
    return withDbContext({ userId, gymId }, async (db) => {
      const res = await db.query(
        `UPDATE public.gyms SET status = $2, updated_at = NOW() WHERE id = $1 RETURNING *`,
        [gymId, status]
      );
      if (!res.rows[0]) throw new RepositoryNotFoundError(`Gym '${gymId}' not found.`);
      await db.query(
        `INSERT INTO public.audit_logs (id, actor_id, actor_email, actor_role, action, target_type, target_id, gym_id, details)
         VALUES ($1, $2, $3, 'super_admin', 'CHANGE_GYM_STATUS', 'gym', $4, $4, $5)`,
        [`audit-${Date.now()}`, userId, actorEmail, gymId, `Updated gym status to ${status}`]
      );
      return res.rows[0];
    });
  },

  async listAuditLogs(ctx: VerifiedDbContext, pagination?: PaginationParams) {
    const userId = await assertSuperAdminDb(ctx);
    const { limit, offset } = normalizePagination(pagination);
    return withDbContext({ userId, gymId: null }, async (db) => {
      const res = await db.query(
        `SELECT * FROM public.audit_logs ORDER BY timestamp DESC LIMIT $1 OFFSET $2`,
        [limit, offset]
      );
      return res.rows;
    });
  },

  async listGymClaims(ctx: VerifiedDbContext) {
    const userId = await assertSuperAdminDb(ctx);
    return withDbContext({ userId, gymId: null }, async (db) => {
      const res = await db.query(`SELECT * FROM public.gym_claims ORDER BY created_at DESC`);
      return res.rows;
    });
  },

  async reviewGymClaim(ctx: VerifiedDbContext, claimId: string, action: 'approve' | 'reject', actorEmail: string, notes?: string) {
    const userId = await assertSuperAdminDb(ctx);
    return withDbContext({ userId, gymId: null }, async (db) => {
      const claimRes = await db.query(`SELECT * FROM public.gym_claims WHERE id = $1 FOR UPDATE`, [claimId]);
      const claim = claimRes.rows[0];
      if (!claim) throw new RepositoryNotFoundError(`Gym claim '${claimId}' not found.`);

      const newStatus = action === 'approve' ? 'approved' : 'rejected';
      const updatedClaim = await db.query(
        `UPDATE public.gym_claims SET status = $2, reviewed_by = $3, review_notes = $4, reviewed_at = NOW() WHERE id = $1 RETURNING *`,
        [claimId, newStatus, userId, notes ?? null]
      );

      if (action === 'approve') {
        await db.query(
          `UPDATE public.gyms SET owner_id = $2, claim_status = 'verified', verification_status = 'verified', updated_at = NOW() WHERE id = $1`,
          [claim.gym_id, claim.claimant_user_id]
        );
      }

      await db.query(
        `INSERT INTO public.audit_logs (id, actor_id, actor_email, actor_role, action, target_type, target_id, gym_id, details)
         VALUES ($1, $2, $3, 'super_admin', $4, 'gym', $5, $5, $6)`,
        [`audit-${Date.now()}`, userId, actorEmail, `CLAIM_${newStatus.toUpperCase()}`, claim.gym_id, `Claim ${claimId} ${newStatus}`]
      );

      return updatedClaim.rows[0];
    });
  },

  async transferGymOwnership(ctx: VerifiedDbContext, gymId: string, newOwnerId: string, actorEmail: string) {
    const userId = await assertSuperAdminDb(ctx);
    return withDbContext({ userId, gymId }, async (db) => {
      const res = await db.query(
        `UPDATE public.gyms SET owner_id = $2, updated_at = NOW() WHERE id = $1 RETURNING *`,
        [gymId, newOwnerId]
      );
      if (!res.rows[0]) throw new RepositoryNotFoundError(`Gym '${gymId}' not found.`);
      await db.query(
        `INSERT INTO public.audit_logs (id, actor_id, actor_email, actor_role, action, target_type, target_id, gym_id, details)
         VALUES ($1, $2, $3, 'super_admin', 'TRANSFER_GYM_OWNERSHIP', 'gym', $4, $4, $5)`,
        [`audit-${Date.now()}`, userId, actorEmail, gymId, `Transferred ownership to ${newOwnerId}`]
      );
      return res.rows[0];
    });
  },

  async listPlatformTeam(ctx: VerifiedDbContext) {
    const userId = await assertSuperAdminDb(ctx);
    return withDbContext({ userId, gymId: null }, async (db) => {
      const res = await db.query(`SELECT * FROM public.platform_team_members ORDER BY created_at DESC`);
      return res.rows;
    });
  },

  async invitePlatformTeamMember(ctx: VerifiedDbContext, input: { id: string; email: string; fullName: string; role: string; permissions: string[] }) {
    const userId = await assertSuperAdminDb(ctx);
    return withDbContext({ userId, gymId: null }, async (db) => {
      const res = await db.query(
        `INSERT INTO public.platform_team_members (id, email, full_name, role, permissions, status, invited_by, created_at)
         VALUES ($1, $2, $3, $4, $5::jsonb, 'active', $6, NOW())
         RETURNING *`,
        [input.id, input.email, input.fullName, input.role, JSON.stringify(input.permissions), userId]
      );
      return res.rows[0];
    });
  },

  async updatePlatformTeamPermissions(ctx: VerifiedDbContext, memberId: string, permissions: string[]) {
    const userId = await assertSuperAdminDb(ctx);
    return withDbContext({ userId, gymId: null }, async (db) => {
      const res = await db.query(
        `UPDATE public.platform_team_members SET permissions = $2::jsonb WHERE id = $1 RETURNING *`,
        [memberId, JSON.stringify(permissions)]
      );
      if (!res.rows[0]) throw new RepositoryNotFoundError(`Team member '${memberId}' not found.`);
      return res.rows[0];
    });
  },

  async updatePlatformTeamStatus(ctx: VerifiedDbContext, memberId: string, status: string) {
    const userId = await assertSuperAdminDb(ctx);
    return withDbContext({ userId, gymId: null }, async (db) => {
      const res = await db.query(
        `UPDATE public.platform_team_members SET status = $2 WHERE id = $1 RETURNING *`,
        [memberId, status]
      );
      if (!res.rows[0]) throw new RepositoryNotFoundError(`Team member '${memberId}' not found.`);
      return res.rows[0];
    });
  },

  async deletePlatformTeamMember(ctx: VerifiedDbContext, memberId: string) {
    const userId = await assertSuperAdminDb(ctx);
    return withDbContext({ userId, gymId: null }, async (db) => {
      const res = await db.query(`DELETE FROM public.platform_team_members WHERE id = $1 RETURNING id`, [memberId]);
      return Boolean(res.rows[0]);
    });
  },

  async getWhatsAppHealth(ctx: VerifiedDbContext) {
    const userId = await assertSuperAdminDb(ctx);
    return withDbContext({ userId, gymId: null }, async (db) => {
      const [intRes, logRes] = await Promise.all([
        db.query(`SELECT gym_id, status, quality_rating, monthly_messages_sent, monthly_message_allowance FROM public.whatsapp_integrations`),
        db.query(`SELECT status, COUNT(*)::int AS count FROM public.whatsapp_message_logs GROUP BY status`)
      ]);
      return { integrations: intRes.rows, messageStats: logRes.rows };
    });
  },

  async verifyGymWebsite(ctx: VerifiedDbContext, gymId: string, websiteUrl: string, verified: boolean) {
    const userId = await assertSuperAdminDb(ctx);
    return withDbContext({ userId, gymId }, async (db) => {
      const res = await db.query(
        `UPDATE public.gyms
         SET website_url = COALESCE($2, website_url),
             website_status = $3,
             website_verified_at = CASE WHEN $3 = 'verified' THEN NOW() ELSE website_verified_at END,
             updated_at = NOW()
         WHERE id = $1
         RETURNING *`,
        [gymId, websiteUrl ?? null, verified ? 'verified' : 'rejected']
      );
      if (!res.rows[0]) throw new RepositoryNotFoundError(`Gym '${gymId}' not found.`);
      return res.rows[0];
    });
  },

   async verifyTrainerCertification(
  ctx: VerifiedDbContext,
  trainerId: string,
  certName: string,
  verified: boolean,
  actorEmail: string,
  reviewNote?: string
) {
  const userId = await assertSuperAdminDb(ctx);

  return withDbContext({ userId, gymId: null }, async (db) => {
    const trainerRes = await db.query(
      `SELECT id, name, certifications
       FROM public.gym_trainers
       WHERE id = $1
       FOR UPDATE`,
      [trainerId]
    );

    const trainer = trainerRes.rows[0];

    if (!trainer) {
      throw new RepositoryNotFoundError(`Trainer '${trainerId}' not found.`);
    }

    const certifications = Array.isArray(trainer.certifications)
      ? trainer.certifications
      : [];

    const cert = certifications.find(
      (item: any) =>
        typeof item.name === 'string' &&
        item.name.toLowerCase() === certName.toLowerCase()
    );

    if (!cert) {
      throw new RepositoryNotFoundError(
        `Certificate '${certName}' not found for trainer '${trainerId}'.`
      );
    }

    if (
      verified &&
      !cert.evidenceUrl &&
      !cert.evidenceReference
    ) {
      throw new Error(
        'Supporting certificate evidence is required before verification.'
      );
    }

    cert.verified = verified;
    cert.reviewedAt = new Date().toISOString();
    cert.reviewedBy = userId;

    if (reviewNote !== undefined) {
      cert.reviewNote = reviewNote;
    }

    const updated = await db.query(
      `UPDATE public.gym_trainers
       SET certifications = $2::jsonb,
           updated_at = NOW()
       WHERE id = $1
       RETURNING *`,
      [trainerId, JSON.stringify(certifications)]
    );

    await db.query(
      `INSERT INTO public.audit_logs
       (id, actor_id, actor_email, actor_role, action,
        target_type, target_id, details)
       VALUES ($1, $2, $3, 'super_admin',
               'TRAINER_CERT_VERIFICATION', 'trainer', $4, $5)`,
      [
        `audit-${Date.now()}`,
        userId,
        actorEmail,
        trainerId,
        `Certificate '${certName}' set to verified=${verified}. Note: ${reviewNote || 'None'}`
      ]
    );

    return updated.rows[0];
  });
},

  async listSubscriptionCentreGyms(ctx: VerifiedDbContext) {
    const userId = await assertSuperAdminDb(ctx);
    return withDbContext({ userId, gymId: null }, async (db) => {
      const res = await db.query(
        `SELECT g.id, g.name, g.status, e.plan_id, e.plan_name, e.status AS entitlement_status,
                e.expiry_date, e.enabled_features
         FROM public.gyms g
         LEFT JOIN public.gym_entitlements e ON e.gym_id = g.id
         ORDER BY g.name ASC`
      );
      return res.rows;
    });
  },

  async updateGymEntitlement(
    ctx: VerifiedDbContext,
    gymId: string,
    input: { planId?: string; planName?: string; status?: string; expiryDate?: string; enabledFeatures?: string[] }
  ) {
    const userId = await assertSuperAdminDb(ctx);
    return withDbContext({ userId, gymId }, async (db) => {
      const res = await db.query(
        `INSERT INTO public.gym_entitlements (gym_id, plan_id, plan_name, status, expiry_date, enabled_features, updated_by, updated_at)
         VALUES ($1, $2, $3, $4, COALESCE($5::timestamptz, NOW() + INTERVAL '180 days'), $6::jsonb, $7, NOW())
         ON CONFLICT (gym_id) DO UPDATE SET
           plan_id = COALESCE(EXCLUDED.plan_id, gym_entitlements.plan_id),
           plan_name = COALESCE(EXCLUDED.plan_name, gym_entitlements.plan_name),
           status = COALESCE(EXCLUDED.status, gym_entitlements.status),
           expiry_date = COALESCE(EXCLUDED.expiry_date, gym_entitlements.expiry_date),
           enabled_features = COALESCE(EXCLUDED.enabled_features, gym_entitlements.enabled_features),
           updated_by = EXCLUDED.updated_by,
           updated_at = NOW()
         RETURNING *`,
        [
          gymId,
          input.planId ?? 'plan-pro',
          input.planName ?? 'Shadow Hunter Pro Partner',
          input.status ?? 'active',
          input.expiryDate ?? null,
          JSON.stringify(input.enabledFeatures ?? ['ai_whatsapp_suite', 'dynamic_missions_engine', 'automated_financials', 'verified_public_profile']),
          userId
        ]
      );
      return res.rows[0];
    });
  },

  async listStaffGroups(ctx: VerifiedDbContext) {
    const userId = await assertSuperAdminDb(ctx);
    return withDbContext({ userId, gymId: null }, async (db) => {
      const res = await db.query(`SELECT * FROM public.platform_staff_groups ORDER BY created_at DESC`);
      return res.rows;
    });
  },

  async createStaffGroup(ctx: VerifiedDbContext, input: { id: string; name: string; permissions: string[] }) {
    const userId = await assertSuperAdminDb(ctx);
    return withDbContext({ userId, gymId: null }, async (db) => {
      const res = await db.query(
        `INSERT INTO public.platform_staff_groups (id, name, permissions, created_by, created_at)
         VALUES ($1, $2, $3::jsonb, $4, NOW())
         RETURNING *`,
        [input.id, input.name, JSON.stringify(input.permissions), userId]
      );
      return res.rows[0];
    });
  }
};
