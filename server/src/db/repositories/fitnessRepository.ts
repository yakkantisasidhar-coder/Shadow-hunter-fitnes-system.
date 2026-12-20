// server/src/db/repositories/fitnessRepository.ts
import { withDbContext, VerifiedDbContext } from '../context.js';
import {
  assertUserContext,
  mapPgError,
  normalizePagination,
  PaginationParams
} from './repoUtils.js';

/**
 * Fitness, Workout, Progress & Nutrition Repository.
 * All user-scoped tables enforce `user_id = ctx.userId` inside `withDbContext` (RLS-protected).
 *
 * Schema Gap Note (Task 4 Step 1/4 Inspection):
 * Legacy `userProfiles` in `db.json` stores onboarding fitness goals (`fitnessGoal`, `targetWeight`, etc.),
 * whereas the approved Task 2 `user_profiles` DDL does not include those columns.
 * Rather than inventing columns, fitness goals remain documented as a schema gap until an approved migration.
 */
export const fitnessRepository = {
  async listExercises(ctx: VerifiedDbContext, muscleGroup?: string, pagination?: PaginationParams) {
    const userId = assertUserContext(ctx);
    const { limit, offset } = normalizePagination(pagination);
    return withDbContext({ userId, gymId: null }, async (db) => {
      const params: unknown[] = [];
      let where = '';
      if (muscleGroup) {
        params.push(muscleGroup);
        where = 'WHERE muscle_group = $1';
      }
      params.push(limit, offset);
      const res = await db.query(
        `SELECT * FROM public.exercises ${where} ORDER BY name ASC LIMIT $${params.length - 1} OFFSET $${params.length}`,
        params
      );
      return res.rows;
    });
  },

  async listWorkoutPrograms(ctx: VerifiedDbContext, category?: string, pagination?: PaginationParams) {
    const userId = assertUserContext(ctx);
    const { limit, offset } = normalizePagination(pagination);
    return withDbContext({ userId, gymId: null }, async (db) => {
      const params: unknown[] = [];
      let where = '';
      if (category) {
        params.push(category);
        where = 'WHERE category = $1';
      }
      params.push(limit, offset);
      const res = await db.query(
        `SELECT * FROM public.workout_programs ${where} ORDER BY created_at DESC LIMIT $${params.length - 1} OFFSET $${params.length}`,
        params
      );
      return res.rows;
    });
  },

  async listOwnWorkoutHistory(ctx: VerifiedDbContext, pagination?: PaginationParams) {
    const userId = assertUserContext(ctx);
    const { limit, offset } = normalizePagination(pagination);
    return withDbContext({ userId, gymId: null }, async (db) => {
      const res = await db.query(
        `SELECT * FROM public.workout_history
         WHERE user_id = $1
         ORDER BY completed_at DESC
         LIMIT $2 OFFSET $3`,
        [userId, limit, offset]
      );
      return res.rows;
    });
  },

  async logWorkoutSession(
    ctx: VerifiedDbContext,
    input: {
      id: string;
      programTitle: string;
      completedAt?: string;
      durationMinutes: number;
      caloriesBurned: number;
      exercisesCount: number;
      totalSets: number;
      totalVolumeKg: number;
      setsData?: unknown[];
    }
  ) {
    const userId = assertUserContext(ctx);
    try {
      return await withDbContext({ userId, gymId: null }, async (db) => {
        const res = await db.query(
          `INSERT INTO public.workout_history (
             id, user_id, program_title, completed_at, duration_minutes,
             calories_burned, exercises_count, total_sets, total_volume_kg, sets_data
           ) VALUES ($1, $2, $3, COALESCE($4::timestamptz, NOW()), $5, $6, $7, $8, $9, $10::jsonb)
           RETURNING *`,
          [
            input.id,
            userId,
            input.programTitle,
            input.completedAt ?? null,
            input.durationMinutes,
            input.caloriesBurned,
            input.exercisesCount,
            input.totalSets,
            input.totalVolumeKg,
            JSON.stringify(input.setsData ?? [])
          ]
        );
        return res.rows[0];
      });
    } catch (err) {
      throw mapPgError(err);
    }
  },

  async getOwnNutritionLog(ctx: VerifiedDbContext, date: string) {
    const userId = assertUserContext(ctx);
    return withDbContext({ userId, gymId: null }, async (db) => {
      const res = await db.query(
        `SELECT * FROM public.nutrition_logs WHERE user_id = $1 AND date = $2::date LIMIT 1`,
        [userId, date]
      );
      return res.rows[0] || null;
    });
  },

  async upsertOwnNutritionLog(
    ctx: VerifiedDbContext,
    input: { id: string; date: string; calorieTarget: number; waterTargetMl: number; waterCurrentMl: number; meals: unknown[] }
  ) {
    const userId = assertUserContext(ctx);
    return withDbContext({ userId, gymId: null }, async (db) => {
      const res = await db.query(
        `INSERT INTO public.nutrition_logs (
           id, user_id, date, calorie_target, water_target_ml, water_current_ml, meals
         ) VALUES ($1, $2, $3::date, $4, $5, $6, $7::jsonb)
         ON CONFLICT (user_id, date) DO UPDATE SET
           calorie_target = EXCLUDED.calorie_target,
           water_target_ml = EXCLUDED.water_target_ml,
           water_current_ml = EXCLUDED.water_current_ml,
           meals = EXCLUDED.meals
         RETURNING *`,
        [
          input.id,
          userId,
          input.date,
          input.calorieTarget,
          input.waterTargetMl,
          input.waterCurrentMl,
          JSON.stringify(input.meals ?? [])
        ]
      );
      return res.rows[0];
    });
  },

  async listOwnBodyMeasurements(ctx: VerifiedDbContext, pagination?: PaginationParams) {
    const userId = assertUserContext(ctx);
    const { limit, offset } = normalizePagination(pagination);
    return withDbContext({ userId, gymId: null }, async (db) => {
      const res = await db.query(
        `SELECT * FROM public.body_measurements
         WHERE user_id = $1
         ORDER BY date DESC
         LIMIT $2 OFFSET $3`,
        [userId, limit, offset]
      );
      return res.rows;
    });
  },

  async upsertOwnBodyMeasurement(
    ctx: VerifiedDbContext,
    input: {
      id: string;
      date: string;
      weightKg?: number;
      chestCm?: number;
      waistCm?: number;
      armsCm?: number;
      thighsCm?: number;
      hipsCm?: number;
      calvesCm?: number;
      notes?: string;
    }
  ) {
    const userId = assertUserContext(ctx);
    return withDbContext({ userId, gymId: null }, async (db) => {
      const res = await db.query(
        `INSERT INTO public.body_measurements (
           id, user_id, date, weight_kg, chest_cm, waist_cm, arms_cm,
           thighs_cm, hips_cm, calves_cm, notes
         ) VALUES ($1, $2, $3::date, $4, $5, $6, $7, $8, $9, $10, $11)
         ON CONFLICT (user_id, date) DO UPDATE SET
           weight_kg = COALESCE(EXCLUDED.weight_kg, body_measurements.weight_kg),
           chest_cm = COALESCE(EXCLUDED.chest_cm, body_measurements.chest_cm),
           waist_cm = COALESCE(EXCLUDED.waist_cm, body_measurements.waist_cm),
           arms_cm = COALESCE(EXCLUDED.arms_cm, body_measurements.arms_cm),
           thighs_cm = COALESCE(EXCLUDED.thighs_cm, body_measurements.thighs_cm),
           hips_cm = COALESCE(EXCLUDED.hips_cm, body_measurements.hips_cm),
           calves_cm = COALESCE(EXCLUDED.calves_cm, body_measurements.calves_cm),
           notes = COALESCE(EXCLUDED.notes, body_measurements.notes)
         RETURNING *`,
        [
          input.id,
          userId,
          input.date,
          input.weightKg ?? null,
          input.chestCm ?? null,
          input.waistCm ?? null,
          input.armsCm ?? null,
          input.thighsCm ?? null,
          input.hipsCm ?? null,
          input.calvesCm ?? null,
          input.notes ?? null
        ]
      );
      return res.rows[0];
    });
  },

  async listOwnProgressPhotos(ctx: VerifiedDbContext, pagination?: PaginationParams) {
    const userId = assertUserContext(ctx);
    const { limit, offset } = normalizePagination(pagination);
    return withDbContext({ userId, gymId: null }, async (db) => {
      const res = await db.query(
        `SELECT * FROM public.progress_photos
         WHERE user_id = $1
         ORDER BY date DESC
         LIMIT $2 OFFSET $3`,
        [userId, limit, offset]
      );
      return res.rows;
    });
  },

  async addOwnProgressPhoto(
    ctx: VerifiedDbContext,
    input: { id: string; date: string; tag?: string; imageUrl: string; weightKg?: number; notes?: string }
  ) {
    const userId = assertUserContext(ctx);
    return withDbContext({ userId, gymId: null }, async (db) => {
      const res = await db.query(
        `INSERT INTO public.progress_photos (id, user_id, date, tag, image_url, weight_kg, notes)
         VALUES ($1, $2, $3::date, $4, $5, $6, $7)
         RETURNING *`,
        [input.id, userId, input.date, input.tag ?? null, input.imageUrl, input.weightKg ?? null, input.notes ?? null]
      );
      return res.rows[0];
    });
  }
};
