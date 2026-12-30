// server/src/db/repositories/trainerRepository.ts
import { withDbContext, VerifiedDbContext } from '../context.js';
import {
  assertGymContext,
  assertUserContext,
  mapPgError,
  RepositoryConflictError,
  RepositoryNotFoundError
} from './repoUtils.js';

export const trainerRepository = {
  async listGymTrainers(ctx: VerifiedDbContext, gymId: string) {
    const { userId } = assertGymContext(ctx, gymId);
    return withDbContext({ userId, gymId }, async (db) => {
      const res = await db.query(
        `SELECT * FROM public.gym_trainers
         WHERE gym_id = $1 AND is_active = TRUE
         ORDER BY district_rank ASC NULLS LAST, average_rating DESC`,
        [gymId]
      );
      return res.rows;
    });
  },

  async getTrainerById(ctx: VerifiedDbContext, gymId: string, trainerId: string) {
    const { userId } = assertGymContext(ctx, gymId);
    return withDbContext({ userId, gymId }, async (db) => {
      const res = await db.query(
        `SELECT * FROM public.gym_trainers
         WHERE id = $1 AND gym_id = $2
         LIMIT 1`,
        [trainerId, gymId]
      );
      return res.rows[0] || null;
    });
  },
  async listPublicGymTrainers(gymId: string) {
    return withDbContext({ userId: 'anon', gymId: null }, async (db) => {
      const res = await db.query(
        `SELECT
           t.id,
           t.name,
           t.specialty,
           t.experience_years,
           t.bio,
           t.profile_photo_url,
           t.verification_status,
           t.average_rating,
           t.review_count,
           t.district_rank
         FROM public.trainer_public_profiles t
         WHERE t.gym_id = $1
         ORDER BY t.district_rank ASC NULLS LAST,
                  t.average_rating DESC`,
        [gymId]
      );

      return res.rows.map((t) => ({
        id: t.id,
        name: t.name,
        specialty: t.specialty,
        experienceYears: t.experience_years,
        bio: t.bio,
        profilePhotoUrl: t.profile_photo_url,
        verificationStatus: t.verification_status || 'unverified',
        averageRating: t.average_rating,
        reviewCount: t.review_count,
        districtRank: t.district_rank
      }));
    });
  },
  async claimTrainerProfile(ctx: VerifiedDbContext, profileId: string) {
    const userId = assertUserContext(ctx);
    try {
      return await withDbContext({ userId, gymId: ctx.gymId ?? null }, async (db) => {
        const res = await db.query<{ result: Record<string, unknown> }>(
          `SELECT app.claim_trainer_profile($1) AS result`,
          [profileId]
        );
        return res.rows[0]?.result;
      });
    } catch (err) {
      throw mapPgError(err);
    }
  },

  async getTrainerAvailability(ctx: VerifiedDbContext, gymId: string, trainerId: string) {
    const { userId } = assertGymContext(ctx, gymId);
    return withDbContext({ userId, gymId }, async (db) => {
      const res = await db.query(
        `SELECT * FROM public.trainer_availabilities
         WHERE trainer_id = $1 AND gym_id = $2
         LIMIT 1`,
        [trainerId, gymId]
      );
      return res.rows[0] || null;
    });
  },

  async upsertTrainerAvailability(
    ctx: VerifiedDbContext,
    gymId: string,
    trainerId: string,
    input: { workingDays: string[]; timeSlots: string[]; maxClients?: number }
  ) {
    const { userId } = assertGymContext(ctx, gymId);
    try {
      return await withDbContext({ userId, gymId }, async (db) => {
        const res = await db.query(
          `INSERT INTO public.trainer_availabilities (
             trainer_id, gym_id, working_days, time_slots, max_clients, updated_at
           ) VALUES ($1, $2, $3, $4, $5, NOW())
           ON CONFLICT (trainer_id) DO UPDATE SET
             working_days = EXCLUDED.working_days,
             time_slots = EXCLUDED.time_slots,
             max_clients = COALESCE(EXCLUDED.max_clients, trainer_availabilities.max_clients),
             updated_at = NOW()
           RETURNING *`,
          [trainerId, gymId, input.workingDays, input.timeSlots, input.maxClients ?? 15]
        );
        return res.rows[0];
      });
    } catch (err) {
      throw mapPgError(err);
    }
  },

  /**
   * Lists personal training clients assigned to `trainerId` strictly within `gymId`.
   * Enforces cross-gym and trainer-student boundaries.
   */
  async listAssignedClients(ctx: VerifiedDbContext, gymId: string, trainerId: string) {
    const { userId } = assertGymContext(ctx, gymId);
    return withDbContext({ userId, gymId }, async (db) => {
      const res = await db.query(
        `SELECT m.*
         FROM public.gym_members m
         INNER JOIN public.gym_trainers t
           ON t.id = m.assigned_trainer_id AND t.gym_id = m.gym_id
         WHERE m.gym_id = $1
           AND m.assigned_trainer_id = $2
           AND (t.user_id = $3 OR app.has_gym_role($1, 'gym_owner', 'manager'))
         ORDER BY m.user_name ASC`,
        [gymId, trainerId, userId]
      );
      return res.rows;
    });
  },

  async addApprovedReview(
    ctx: VerifiedDbContext,
    gymId: string,
    trainerId: string,
    review: { id: string; studentId: string; studentName: string; rating: number; text: string; date: string }
  ) {
    const { userId } = assertGymContext(ctx, gymId);
    return withDbContext({ userId, gymId }, async (db) => {
      const res = await db.query(
        `UPDATE public.gym_trainers
         SET approved_reviews = approved_reviews || $3::jsonb,
             review_count = review_count + 1,
             average_rating = ROUND(((average_rating * review_count) + $4) / (review_count + 1), 2),
             updated_at = NOW()
         WHERE id = $1 AND gym_id = $2
         RETURNING *`,
        [trainerId, gymId, JSON.stringify([review]), review.rating]
      );
      if (!res.rows[0]) {
        throw new RepositoryNotFoundError(`Trainer '${trainerId}' not found in gym '${gymId}'.`);
      }
      return res.rows[0];
    });
  },

  async createTrainer(
    ctx: VerifiedDbContext,
    gymId: string,
    input: {
      id: string;
      name: string;
      email?: string;
      specialty: string;
      experienceYears?: number;
      bio?: string;
      userId?: string | null;
    }
  ) {
    const { userId } = assertGymContext(ctx, gymId);
    try {
      return await withDbContext({ userId, gymId }, async (db) => {
        const res = await db.query(
          `INSERT INTO public.gym_trainers (
             id, gym_id, user_id, name, email, specialty, experience_years, bio,
             assigned_clients_count, is_active, created_at, updated_at
           ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 0, TRUE, NOW(), NOW())
           RETURNING *`,
          [
            input.id,
            gymId,
            input.userId ?? null,
            input.name,
            input.email ?? '',
            input.specialty,
            input.experienceYears ?? 3,
            input.bio ?? 'Professional fitness trainer.'
          ]
        );
        return res.rows[0];
      });
    } catch (err) {
      throw mapPgError(err);
    }
  },
  async getPublicTrainerById(trainerId: string) {
    return withDbContext({ userId: 'anon', gymId: null }, async (db) => {
      const res = await db.query(
        `SELECT
           t.id,
           t.name,
           t.specialty,
           t.experience_years,
           t.bio,
           t.profile_photo_url,
           t.qualifications,
           t.certifications,
           t.specializations,
           t.associated_gyms,
           t.rating_breakdown,
           t.achievements,
           t.public_contact,
           t.approved_reviews,
           t.average_rating,
           t.review_count,
           t.district_rank,
           t.state_rank,
           t.national_rank,
           t.gym_id,
           g.name AS gym_name
          FROM public.trainer_public_profiles t
          LEFT JOIN public.gyms g ON g.id = t.gym_id AND g.status = 'approved'
          WHERE t.id = $1
          LIMIT 1`,
        [trainerId]
      );

      const t = res.rows[0];
      if (!t) return null;

      const rawContact =
        t.public_contact && typeof t.public_contact === 'object' && !Array.isArray(t.public_contact)
          ? t.public_contact
          : null;
      const showContact =
        rawContact !== null &&
        (rawContact.showContact === true ||
          (typeof rawContact.showContact === 'string' && rawContact.showContact.trim().toLowerCase() === 'true'));
      const contact = showContact
        ? {
            email: typeof rawContact.email === 'string' && rawContact.email.trim() ? rawContact.email.trim() : undefined,
            phone: typeof rawContact.phone === 'string' && rawContact.phone.trim() ? rawContact.phone.trim() : undefined
          }
        : null;

      const reviews = Array.isArray(t.approved_reviews)
        ? t.approved_reviews
            .filter((r: any) => r && typeof r === 'object')
            .map((review: any) => ({
              id: review.id,
              studentName: review.studentName,
              rating: review.rating,
              text: review.text,
              date: review.date
            }))
        : [];

      const associatedGyms = Array.isArray(t.associated_gyms)
        ? t.associated_gyms
            .filter((g: any) => g && typeof g === 'object' && g.gymId)
            .map((g: any) => ({ gymId: String(g.gymId), gymName: String(g.gymName || '') }))
        : t.gym_id && t.gym_name
          ? [{ gymId: t.gym_id, gymName: t.gym_name }]
          : [];

      return {
        id: t.id,
        name: t.name,
        specialty: t.specialty,
        experienceYears: t.experience_years,
        bio: t.bio,
        profilePhotoUrl: t.profile_photo_url,
        qualifications: Array.isArray(t.qualifications) ? t.qualifications : [],
        certifications: Array.isArray(t.certifications)
          ? t.certifications.filter((cert: any) =>
              cert &&
              cert.verified === true &&
              (Boolean(cert.evidenceUrl) || Boolean(cert.evidenceReference)) &&
              Boolean(cert.reviewedBy) &&
              Boolean(cert.reviewedAt)
            )
          : [],
        specializations: Array.isArray(t.specializations) ? t.specializations : [],
        associatedGyms,
        ratingBreakdown:
          t.rating_breakdown && typeof t.rating_breakdown === 'object' && !Array.isArray(t.rating_breakdown)
            ? t.rating_breakdown
            : {},
        achievements: Array.isArray(t.achievements) ? t.achievements : [],
        averageRating: t.average_rating,
        reviewCount: t.review_count,
        districtRank: t.district_rank,
        stateRank: t.state_rank,
        nationalRank: t.national_rank,
        approvedReviews: reviews,
        publicContact: contact
      };
    });
  },


  async listTrainerLeaderboard(limit = 50) {
    return withDbContext({ userId: 'anon', gymId: null }, async (db) => {
      const res = await db.query(
        `SELECT t.id, t.gym_id, t.name, t.specialty, t.experience_years, t.average_rating,
                t.review_count, t.district_rank, t.state_rank, t.national_rank,
                0 AS assigned_clients_count, g.name AS gym_name, g.city, g.district, g.state
         FROM public.trainer_public_profiles t
         LEFT JOIN public.gyms g ON g.id = t.gym_id AND g.status = 'approved'
         ORDER BY t.district_rank ASC NULLS LAST, t.average_rating DESC, t.review_count DESC
         LIMIT $1`,
        [limit]
      );
      return res.rows;
    });
  },

  async assignTrainerToMember(
    ctx: VerifiedDbContext,
    gymId: string,
    memberId: string,
    trainerId: string
  ) {
    const { userId } = assertGymContext(ctx, gymId);
    try {
      return await withDbContext({ userId, gymId }, async (db) => {
        const trainerRes = await db.query(
          `SELECT id, name FROM public.gym_trainers WHERE id = $1 AND gym_id = $2 LIMIT 1`,
          [trainerId, gymId]
        );
        const trainer = trainerRes.rows[0];
        if (!trainer) {
          throw new RepositoryNotFoundError(`Trainer '${trainerId}' not found in gym '${gymId}'.`);
        }

        const memberRes = await db.query(
          `UPDATE public.gym_members
           SET assigned_trainer_id = $3,
               assigned_trainer_name = $4,
               updated_at = NOW()
           WHERE id = $1 AND gym_id = $2
           RETURNING *`,
          [memberId, gymId, trainer.id, trainer.name]
        );
        if (!memberRes.rows[0]) {
          throw new RepositoryNotFoundError(`Member '${memberId}' not found in gym '${gymId}'.`);
        }

        await db.query(
          `UPDATE public.gym_trainers
           SET assigned_clients_count = assigned_clients_count + 1,
               updated_at = NOW()
           WHERE id = $1 AND gym_id = $2`,
          [trainer.id, gymId]
        );

        return { member: memberRes.rows[0], trainer };
      });
    } catch (err) {
      throw mapPgError(err);
    }
  },

  async assignExistingUserAsTrainer(
    ctx: VerifiedDbContext,
    gymId: string,
    input: {
      targetUserId: string;
      name: string;
      email: string;
      specialty: string;
      experienceYears?: number;
      bio?: string;
      actorEmail: string;
    }
  ) {
    const { userId } = assertGymContext(ctx, gymId);
    try {
      return await withDbContext({ userId, gymId }, async (db) => {
        const gymCheck = await db.query(
          `SELECT id FROM public.gyms WHERE id = $1 LIMIT 1`,
          [gymId]
        );
        if (!gymCheck.rows[0]) {
          throw new RepositoryNotFoundError(`Gym facility '${gymId}' does not exist.`);
        }

        const existingRes = await db.query(
          `SELECT id, is_active FROM public.gym_trainers
           WHERE gym_id = $1 AND user_id = $2
           LIMIT 1`,
          [gymId, input.targetUserId]
        );
        const existing = existingRes.rows[0];
        if (existing && existing.is_active === true) {
          throw new RepositoryConflictError('This user is already assigned as a trainer at this gym.');
        }

        let trainerRow: any;
        if (existing) {
          const updRes = await db.query(
            `UPDATE public.gym_trainers
             SET name = $3,
                 email = $4,
                 specialty = $5,
                 experience_years = $6,
                 bio = $7,
                 is_active = TRUE,
                 updated_at = NOW()
             WHERE id = $1 AND gym_id = $2
             RETURNING *`,
            [
              existing.id,
              gymId,
              input.name,
              input.email,
              input.specialty,
              input.experienceYears ?? 3,
              input.bio || 'Certified facility trainer.'
            ]
          );
          trainerRow = updRes.rows[0];
        } else {
          const newId = `trainer-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
          const insRes = await db.query(
            `INSERT INTO public.gym_trainers (
               id, gym_id, user_id, name, email, specialty, experience_years, bio,
               assigned_clients_count, is_active, created_at, updated_at
             ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 0, TRUE, NOW(), NOW())
             RETURNING *`,
            [
              newId,
              gymId,
              input.targetUserId,
              input.name,
              input.email,
              input.specialty,
              input.experienceYears ?? 3,
              input.bio || 'Certified facility trainer.'
            ]
          );
          trainerRow = insRes.rows[0];
        }

        // Grant gym-scoped trainer access without overwriting the user's primary account role
        // or downgrading an existing active gym_owner/manager role at this same gym.
        await db.query(
          `INSERT INTO public.user_gym_access (user_id, gym_id, role, status, permissions, granted_by, updated_at)
           VALUES ($1, $2, 'trainer', 'active', $3::jsonb, $4, NOW())
           ON CONFLICT (user_id, gym_id) DO UPDATE SET
             role = CASE
               WHEN user_gym_access.status = 'active' AND user_gym_access.role IN ('gym_owner', 'manager')
               THEN user_gym_access.role
               ELSE 'trainer'
             END,
             status = 'active',
             permissions = CASE
               WHEN user_gym_access.status = 'active' AND user_gym_access.role IN ('gym_owner', 'manager')
               THEN user_gym_access.permissions
               ELSE EXCLUDED.permissions
             END,
             granted_by = EXCLUDED.granted_by,
             updated_at = NOW()`,
          [
            input.targetUserId,
            gymId,
            JSON.stringify(['view_member_profiles', 'manage_personal_training']),
            userId
          ]
        );

        await db.query(
          `INSERT INTO public.audit_logs (id, actor_id, actor_email, actor_role, action, target_type, target_id, gym_id, details)
           VALUES ($1, $2, $3, 'gym_owner', 'ASSIGN_TRAINER_BY_SHID', 'trainer', $4, $5, $6)`,
          [
            `audit-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
            userId,
            input.actorEmail,
            trainerRow.id,
            gymId,
            `Assigned existing user ${input.targetUserId} as trainer in gym ${gymId}`
          ]
        );

        return trainerRow;
      });
    } catch (err) {
      if (err instanceof RepositoryConflictError || err instanceof RepositoryNotFoundError) throw err;
      throw mapPgError(err);
    }
  },

  async removeTrainerFromGym(
    ctx: VerifiedDbContext,
    gymId: string,
    trainerId: string,
    actorEmail: string
  ) {
    const { userId } = assertGymContext(ctx, gymId);
    try {
      return await withDbContext({ userId, gymId }, async (db) => {
        const res = await db.query(
          `UPDATE public.gym_trainers
           SET is_active = FALSE, updated_at = NOW()
           WHERE id = $1 AND gym_id = $2
           RETURNING *`,
          [trainerId, gymId]
        );
        const trainer = res.rows[0];
        if (!trainer) {
          throw new RepositoryNotFoundError(`Trainer '${trainerId}' not found in gym '${gymId}'.`);
        }

        if (trainer.user_id) {
          await db.query(
            `UPDATE public.user_gym_access
             SET status = 'revoked', updated_at = NOW()
             WHERE user_id = $1 AND gym_id = $2 AND role = 'trainer'`,
            [trainer.user_id, gymId]
          );
        }

        await db.query(
          `INSERT INTO public.audit_logs (id, actor_id, actor_email, actor_role, action, target_type, target_id, gym_id, details)
           VALUES ($1, $2, $3, 'gym_owner', 'REMOVE_TRAINER', 'trainer', $4, $5, $6)`,
          [
            `audit-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
            userId,
            actorEmail,
            trainerId,
            gymId,
            `Removed trainer assignment ${trainerId} from gym ${gymId}`
          ]
        );

        return trainer;
      });
    } catch (err) {
      if (err instanceof RepositoryNotFoundError) throw err;
      throw mapPgError(err);
    }
  }
};
