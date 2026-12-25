import { Router, Response, NextFunction } from 'express';
import { dbStore } from '../db/store.js';
import { requireAuth, AuthenticatedRequest } from '../middleware/auth.js';
import { MuscleGroup, WorkoutHistoryItem } from '../types.js';
import { getActiveBackend } from '../db/pg.js';
import { fitnessRepository, buildVerifiedAchievementsFromHistory, RepositoryNotFoundError } from '../db/repositories/index.js';

export const workoutsRouter = Router();

// Get Exercises
workoutsRouter.get('/exercises', async (req, res, next) => {
  if (getActiveBackend() === 'postgres') {
    try {
      const muscleParam = typeof req.query.muscleGroup === 'string' && req.query.muscleGroup !== 'All' ? req.query.muscleGroup : undefined;
      const exercises = await fitnessRepository.listExercises(
        { userId: (req as any).user?.id || 'anon' },
        muscleParam,
        req.query
      );
      return res.json({ exercises });
    } catch (err) {
      return next(err);
    }
  }

  const { muscleGroup, search } = req.query;
  let exercises = dbStore.getData().exercises;

  if (muscleGroup && muscleGroup !== 'All') {
    exercises = exercises.filter(e => e.muscleGroup.toLowerCase() === (muscleGroup as string).toLowerCase());
  }

  if (search) {
    const term = (search as string).toLowerCase();
    exercises = exercises.filter(e =>
      e.name.toLowerCase().includes(term) ||
      e.description.toLowerCase().includes(term) ||
      e.equipment.toLowerCase().includes(term)
    );
  }

  res.json({ exercises });
});

// Get Single Exercise
workoutsRouter.get('/exercises/:id', async (req, res, next) => {
  if (getActiveBackend() === 'postgres') {
    try {
      const exercise = await fitnessRepository.getExerciseById(
        { userId: (req as any).user?.id || 'anon' },
        String(req.params.id)
      );
      if (!exercise) return res.status(404).json({ error: 'Exercise not found' });
      return res.json({ exercise });
    } catch (err) {
      return next(err);
    }
  }
  const exercise = dbStore.getData().exercises.find(e => e.id === req.params.id);
  if (!exercise) return res.status(404).json({ error: 'Exercise not found' });
  res.json({ exercise });
});

// Get Workout Programs
workoutsRouter.get('/programs', async (req, res, next) => {
  if (getActiveBackend() === 'postgres') {
    try {
      const categoryParam = typeof req.query.category === 'string' && req.query.category !== 'All' ? req.query.category : undefined;
      const programs = await fitnessRepository.listWorkoutPrograms(
        { userId: (req as any).user?.id || 'anon' },
        categoryParam,
        req.query
      );
      return res.json({ programs });
    } catch (err) {
      return next(err);
    }
  }

  const { category } = req.query;
  let programs = dbStore.getData().workoutPrograms;

  if (category && category !== 'All') {
    programs = programs.filter(p => p.category.toLowerCase() === (category as string).toLowerCase());
  }

  res.json({ programs });
});

// Get Single Program
workoutsRouter.get('/programs/:id', async (req, res, next) => {
  if (getActiveBackend() === 'postgres') {
    try {
      const program = await fitnessRepository.getWorkoutProgramById(
        { userId: (req as any).user?.id || 'anon' },
        String(req.params.id)
      );
      if (!program) return res.status(404).json({ error: 'Workout program not found' });
      return res.json({ program });
    } catch (err) {
      return next(err);
    }
  }
  const program = dbStore.getData().workoutPrograms.find(p => p.id === req.params.id);
  if (!program) return res.status(404).json({ error: 'Workout program not found' });

  // Populate exercises
  const allExercises = dbStore.getData().exercises;
  const detailedExercises = program.exercises.map(item => {
    const exData = allExercises.find(e => e.id === item.exerciseId);
    return {
      ...item,
      exercise: exData
    };
  });

  res.json({
    program: {
      ...program,
      detailedExercises
    }
  });
});

// Log Workout Session Completion
workoutsRouter.post('/history', requireAuth, async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  if (!req.user) return res.status(401).json({ error: 'Unauthorized' });

  const { programTitle, durationMinutes, caloriesBurned, exercisesCount, totalSets, totalVolumeKg } = req.body;

  if (getActiveBackend() === 'postgres') {
    try {
      const historyItem = await fitnessRepository.logWorkoutSession(
        { userId: req.user.id },
        {
          id: `hist-${Date.now()}`,
          programTitle: programTitle || 'Custom Workout Session',
          durationMinutes: typeof durationMinutes === 'number' ? Math.max(1, durationMinutes) : (Number(durationMinutes) || 45),
          caloriesBurned: typeof caloriesBurned === 'number' ? Math.max(0, caloriesBurned) : (Number(caloriesBurned) || 350),
          exercisesCount: typeof exercisesCount === 'number' ? Math.max(1, exercisesCount) : (Number(exercisesCount) || 4),
          totalSets: typeof totalSets === 'number' ? Math.max(1, totalSets) : (Number(totalSets) || 12),
          totalVolumeKg: typeof totalVolumeKg === 'number' ? Math.max(0, totalVolumeKg) : (Number(totalVolumeKg) || 0)
        }
      );
      return res.status(201).json({ historyItem });
    } catch (err) {
      return next(err);
    }
  }

  const newLog: WorkoutHistoryItem = {
    id: `hist-${Date.now()}`,
    userId: req.user.id,
    programTitle: programTitle || 'Custom Workout Session',
    completedAt: new Date().toISOString(),
    durationMinutes: typeof durationMinutes === 'number' ? Math.max(1, durationMinutes) : (Number(durationMinutes) || 45),
    caloriesBurned: typeof caloriesBurned === 'number' ? Math.max(0, caloriesBurned) : (Number(caloriesBurned) || 350),
    exercisesCount: typeof exercisesCount === 'number' ? Math.max(1, exercisesCount) : (Number(exercisesCount) || 4),
    totalSets: typeof totalSets === 'number' ? Math.max(1, totalSets) : (Number(totalSets) || 12),
    totalVolumeKg: typeof totalVolumeKg === 'number' ? Math.max(0, totalVolumeKg) : (Number(totalVolumeKg) || 0)
  };

  dbStore.getData().workoutHistory.unshift(newLog);
  dbStore.save();

  // Create notification
  dbStore.getData().notifications.unshift({
    id: `notif-${Date.now()}`,
    userId: req.user.id,
    title: 'Workout Logged!',
    message: `Great work! You crushed "${newLog.programTitle}" and burned ~${newLog.caloriesBurned} kcal.`,
    type: 'workout',
    read: false,
    createdAt: new Date().toISOString()
  });
  dbStore.save();

  res.status(201).json({ historyItem: newLog });
});

// Alias for logging workouts
workoutsRouter.post('/log', requireAuth, async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  if (!req.user) return res.status(401).json({ error: 'Unauthorized' });

  const { programTitle, durationMinutes, caloriesBurned, exercisesCount, totalSets, totalVolumeKg } = req.body;

  if (getActiveBackend() === 'postgres') {
    try {
      const historyItem = await fitnessRepository.logWorkoutSession(
        { userId: req.user.id },
        {
          id: `hist-${Date.now()}`,
          programTitle: programTitle || 'Custom Workout Session',
          durationMinutes: typeof durationMinutes === 'number' ? Math.max(1, durationMinutes) : (Number(durationMinutes) || 45),
          caloriesBurned: typeof caloriesBurned === 'number' ? Math.max(0, caloriesBurned) : (Number(caloriesBurned) || 350),
          exercisesCount: typeof exercisesCount === 'number' ? Math.max(1, exercisesCount) : (Number(exercisesCount) || 4),
          totalSets: typeof totalSets === 'number' ? Math.max(1, totalSets) : (Number(totalSets) || 12),
          totalVolumeKg: typeof totalVolumeKg === 'number' ? Math.max(0, totalVolumeKg) : (Number(totalVolumeKg) || 0)
        }
      );
      return res.status(201).json({ historyItem });
    } catch (err) {
      return next(err);
    }
  }

  const newLog: WorkoutHistoryItem = {
    id: `hist-${Date.now()}`,
    userId: req.user.id,
    programTitle: programTitle || 'Custom Workout Session',
    completedAt: new Date().toISOString(),
    durationMinutes: typeof durationMinutes === 'number' ? Math.max(1, durationMinutes) : (Number(durationMinutes) || 45),
    caloriesBurned: typeof caloriesBurned === 'number' ? Math.max(0, caloriesBurned) : (Number(caloriesBurned) || 350),
    exercisesCount: typeof exercisesCount === 'number' ? Math.max(1, exercisesCount) : (Number(exercisesCount) || 4),
    totalSets: typeof totalSets === 'number' ? Math.max(1, totalSets) : (Number(totalSets) || 12),
    totalVolumeKg: typeof totalVolumeKg === 'number' ? Math.max(0, totalVolumeKg) : (Number(totalVolumeKg) || 0)
  };

  dbStore.getData().workoutHistory.unshift(newLog);
  dbStore.save();

  dbStore.getData().notifications.unshift({
    id: `notif-${Date.now()}`,
    userId: req.user.id,
    title: 'Workout Logged!',
    message: `Great work! You crushed "${newLog.programTitle}" and burned ~${newLog.caloriesBurned} kcal.`,
    type: 'workout',
    read: false,
    createdAt: new Date().toISOString()
  });
  dbStore.save();

  res.status(201).json({ historyItem: newLog });
});

// Get User Workout History
workoutsRouter.get('/history', requireAuth, async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  if (!req.user) return res.status(401).json({ error: 'Unauthorized' });

  if (getActiveBackend() === 'postgres') {
    try {
      const history = await fitnessRepository.listOwnWorkoutHistory({ userId: req.user.id }, req.query);
      const totalWorkouts = history.length;
      const totalMinutes = history.reduce((sum: number, h: any) => sum + (Number(h.durationMinutes) || 0), 0);
      const totalCalories = history.reduce((sum: number, h: any) => sum + (Number(h.caloriesBurned) || 0), 0);
      const totalVolume = history.reduce((sum: number, h: any) => sum + (Number(h.totalVolumeKg) || 0), 0);
      return res.json({
        history,
        summary: { totalWorkouts, totalMinutes, totalCalories, totalVolume }
      });
    } catch (err) {
      return next(err);
    }
  }

  const history = dbStore.getData().workoutHistory.filter(h => h.userId === req.user?.id);

  // Calculate quick stats
  const totalWorkouts = history.length;
  const totalMinutes = history.reduce((sum, h) => sum + h.durationMinutes, 0);
  const totalCalories = history.reduce((sum, h) => sum + h.caloriesBurned, 0);
  const totalVolume = history.reduce((sum, h) => sum + h.totalVolumeKg, 0);

  res.json({
    history,
    summary: {
      totalWorkouts,
      totalMinutes,
      totalCalories,
      totalVolume
    }
  });
});

// Get Real User Activity Feed (Workouts + Verified Achievements + XP/Rank)
workoutsRouter.get('/activities', requireAuth, async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  if (!req.user) return res.status(401).json({ error: 'Unauthorized' });

  try {
    let history: any[] = [];
    if (getActiveBackend() === 'postgres') {
      history = await fitnessRepository.listOwnWorkoutHistory({ userId: req.user.id }, { limit: 50 });
    } else {
      history = (dbStore.getData().workoutHistory || []).filter((h) => h.userId === req.user!.id);
    }

    const { achievements, xpSummary } = buildVerifiedAchievementsFromHistory(history);
    const activities: Array<{
      id: string;
      type: 'workout' | 'achievement' | 'xp' | 'milestone';
      title: string;
      description: string;
      xpEarned: number;
      timestamp: string;
    }> = [];

    for (const h of history) {
      activities.push({
        id: `act-wo-${h.id}`,
        type: 'workout',
        title: `Completed: ${h.programTitle}`,
        description: `${h.durationMinutes} min • ${h.exercisesCount} exercises • ${h.totalSets} sets • ${h.totalVolumeKg} kg volume`,
        xpEarned: 50,
        timestamp: h.completedAt
      });
    }

    for (const a of achievements.filter((item) => item.isUnlocked)) {
      activities.push({
        id: `act-ach-${a.id}`,
        type: 'achievement',
        title: `Achievement Unlocked: ${a.title}`,
        description: a.description,
        xpEarned: a.xpReward,
        timestamp: a.unlockedAt || new Date().toISOString()
      });
    }

    activities.sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime());

    return res.json({ activities, xpSummary });
  } catch (err) {
    return next(err);
  }
});
