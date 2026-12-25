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
function mapExerciseRow(r: any) {
  const instructionsRaw = r.instructions || '';
  const instructions = Array.isArray(instructionsRaw)
    ? instructionsRaw
    : String(instructionsRaw).split('\n').map((s) => s.trim()).filter(Boolean);
  return {
    id: r.id,
    name: r.name,
    muscleGroup: r.muscle_group || 'Full Body',
    equipment: r.equipment || 'Bodyweight',
    difficulty: r.difficulty || 'Beginner',
    description: instructions[0] || `${r.name} targeting ${r.muscle_group || 'Full Body'}.`,
    instructions,
    videoUrl: r.video_url || undefined,
    imageUrl: r.video_url || undefined
  };
}

function mapProgramRow(r: any) {
  const exercises = Array.isArray(r.exercises) ? r.exercises : [];
  return {
    id: r.id,
    title: r.title,
    category: r.category || 'Strength',
    difficulty: r.difficulty || 'Beginner',
    durationWeeks: Number(r.duration_weeks) || 4,
    daysPerWeek: Math.min(6, Math.max(3, Math.ceil(exercises.length / 2) || 4)),
    description: r.description || '',
    exercises,
    createdAt: r.created_at
  };
}

function mapWorkoutHistoryRow(r: any) {
  return {
    id: r.id,
    userId: r.user_id,
    programTitle: r.program_title,
    completedAt: r.completed_at instanceof Date ? r.completed_at.toISOString() : String(r.completed_at),
    durationMinutes: Number(r.duration_minutes) || 0,
    caloriesBurned: Number(r.calories_burned) || 0,
    exercisesCount: Number(r.exercises_count) || 0,
    totalSets: Number(r.total_sets) || 0,
    totalVolumeKg: Number(r.total_volume_kg) || 0,
    setsData: Array.isArray(r.sets_data) ? r.sets_data : []
  };
}

export function buildVerifiedAchievementsFromHistory(history: Array<{ completedAt: string; totalVolumeKg: number; durationMinutes: number }>) {
  const totalWorkouts = history.length;
  const totalVolume = history.reduce((sum, h) => sum + (Number(h.totalVolumeKg) || 0), 0);
  const totalMinutes = history.reduce((sum, h) => sum + (Number(h.durationMinutes) || 0), 0);
  const earliest = history.length > 0 ? history[history.length - 1].completedAt : new Date().toISOString();

  // Compute unique day streak
  const daySet = new Set(history.map((h) => String(h.completedAt).slice(0, 10)));
  const uniqueDays = daySet.size;

  const catalog = [
    {
      id: 'ach-first-workout',
      title: 'First Gate Cleared',
      description: 'Complete and log your first verified workout session.',
      icon: 'Zap',
      category: 'Workouts',
      xpReward: 100,
      isUnlocked: totalWorkouts >= 1,
      unlockedAt: totalWorkouts >= 1 ? earliest : undefined,
      progress: Math.min(100, Math.round((totalWorkouts / 1) * 100))
    },
    {
      id: 'ach-5-workouts',
      title: 'Iron Discipline',
      description: 'Complete 5 verified workout sessions.',
      icon: 'Flame',
      category: 'Consistency',
      xpReward: 250,
      isUnlocked: totalWorkouts >= 5,
      unlockedAt: totalWorkouts >= 5 ? history[0].completedAt : undefined,
      progress: Math.min(100, Math.round((totalWorkouts / 5) * 100))
    },
    {
      id: 'ach-3-days',
      title: 'Hunter Streak',
      description: 'Log verified training across 3 distinct days.',
      icon: 'Flame',
      category: 'Streaks',
      xpReward: 300,
      isUnlocked: uniqueDays >= 3,
      unlockedAt: uniqueDays >= 3 ? history[0].completedAt : undefined,
      progress: Math.min(100, Math.round((uniqueDays / 3) * 100))
    },
    {
      id: 'ach-1000-kg',
      title: 'Titan Lifter',
      description: 'Move 1,000 kg or more in cumulative verified volume.',
      icon: 'Dumbbell',
      category: 'Strength',
      xpReward: 400,
      isUnlocked: totalVolume >= 1000,
      unlockedAt: totalVolume >= 1000 ? history[0].completedAt : undefined,
      progress: Math.min(100, Math.round((totalVolume / 1000) * 100))
    },
    {
      id: 'ach-300-min',
      title: 'Endurance Monarch',
      description: 'Accumulate 300+ minutes of verified training.',
      icon: 'Trophy',
      category: 'Milestones',
      xpReward: 500,
      isUnlocked: totalMinutes >= 300,
      unlockedAt: totalMinutes >= 300 ? history[0].completedAt : undefined,
      progress: Math.min(100, Math.round((totalMinutes / 300) * 100))
    },
    {
      id: 'ach-10-workouts',
      title: 'S-Rank Conditioning',
      description: 'Complete 10 verified workout sessions.',
      icon: 'Trophy',
      category: 'Milestones',
      xpReward: 750,
      isUnlocked: totalWorkouts >= 10,
      unlockedAt: totalWorkouts >= 10 ? history[0].completedAt : undefined,
      progress: Math.min(100, Math.round((totalWorkouts / 10) * 100))
    }
  ];

  const totalXp =
    totalWorkouts * 50 +
    catalog.filter((a) => a.isUnlocked).reduce((sum, a) => sum + a.xpReward, 0);

  let rank = 'E-Rank Hunter';
  if (totalXp >= 2500) rank = 'S-Rank Hunter';
  else if (totalXp >= 1500) rank = 'A-Rank Hunter';
  else if (totalXp >= 900) rank = 'B-Rank Hunter';
  else if (totalXp >= 400) rank = 'C-Rank Hunter';
  else if (totalXp >= 150) rank = 'D-Rank Hunter';

  return {
    achievements: catalog,
    xpSummary: { totalXp, rank, totalWorkouts, uniqueDays, totalVolumeKg: totalVolume, totalMinutes }
  };
}

export const fitnessRepository = {
  async listExercises(ctx: VerifiedDbContext, muscleGroup?: string, pagination?: PaginationParams) {
    const userId = assertUserContext(ctx);
    const { limit, offset } = normalizePagination(pagination);
    return withDbContext({ userId, gymId: null }, async (db) => {
      const params: unknown[] = [];
      let where = '';
      if (muscleGroup) {
        params.push(muscleGroup);
        where = 'WHERE LOWER(muscle_group) = LOWER($1)';
      }
      params.push(limit, offset);
      const res = await db.query(
        `SELECT * FROM public.exercises ${where} ORDER BY name ASC LIMIT $${params.length - 1} OFFSET $${params.length}`,
        params
      );
      return res.rows.map(mapExerciseRow);
    });
  },

  async getExerciseById(ctx: VerifiedDbContext, id: string) {
    const userId = assertUserContext(ctx);
    return withDbContext({ userId, gymId: null }, async (db) => {
      const res = await db.query(`SELECT * FROM public.exercises WHERE id = $1 LIMIT 1`, [id]);
      return res.rows[0] ? mapExerciseRow(res.rows[0]) : null;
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
        where = 'WHERE LOWER(category) = LOWER($1)';
      }
      params.push(limit, offset);
      const res = await db.query(
        `SELECT * FROM public.workout_programs ${where} ORDER BY created_at DESC LIMIT $${params.length - 1} OFFSET $${params.length}`,
        params
      );
      return res.rows.map(mapProgramRow);
    });
  },

  async getWorkoutProgramById(ctx: VerifiedDbContext, id: string) {
    const userId = assertUserContext(ctx);
    return withDbContext({ userId, gymId: null }, async (db) => {
      const res = await db.query(`SELECT * FROM public.workout_programs WHERE id = $1 LIMIT 1`, [id]);
      if (!res.rows[0]) return null;
      const program = mapProgramRow(res.rows[0]);
      const exRes = await db.query(`SELECT * FROM public.exercises`);
      const exMap = new Map(exRes.rows.map((e: any) => [e.id, mapExerciseRow(e)]));
      return {
        ...program,
        detailedExercises: program.exercises.map((item: any) => ({
          ...item,
          exercise: exMap.get(item.exerciseId) || null
        }))
      };
    });
  },

  async listDynamicMissions(ctx: VerifiedDbContext) {
    const userId = assertUserContext(ctx);
    return withDbContext({ userId, gymId: null }, async (db) => {
      const res = await db.query(
        `SELECT id, title, description, category, points, is_active, created_at
         FROM public.dynamic_missions
         WHERE is_active = TRUE
         ORDER BY created_at DESC`
      );
      return res.rows.map((m: any) => ({
        id: m.id,
        title: m.title,
        description: m.description || '',
        discipline: 'General Fitness',
        frequency: m.category || 'daily',
        difficulty: 'Intermediate',
        xpPoints: Number(m.points) || 100,
        badgeName: `${m.title} Crest`,
        isActive: Boolean(m.is_active),
        createdAt: m.created_at,
        userStatus: 'not_started',
        userProgressValue: 0,
        userProgressPercent: 0
      }));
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
      return res.rows.map(mapWorkoutHistoryRow);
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
