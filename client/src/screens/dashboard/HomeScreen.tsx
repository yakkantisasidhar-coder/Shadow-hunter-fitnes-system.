import React, { useEffect, useState } from 'react';
import { 
  Flame, 
  Droplet, 
  Dumbbell, 
  Plus, 
  Sparkles, 
  TrendingUp, 
  Calendar, 
  ChevronRight, 
  Award, 
  Play, 
  Scale, 
  Crown,
  CheckCircle2
} from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { api } from '../../services/api';
import { TiltCard, AnimatedCounter } from '../../components/ui/MotionPrimitives';
import { FITNESS_PHOTOS, FitnessImage } from '../../components/ui/BrandLogo';

interface HomeScreenProps {
  onNavigate: (screen: string) => void;
}

export const HomeScreen: React.FC<HomeScreenProps> = ({ onNavigate }) => {
  const { user } = useAuth();
  const getLocalDateKey = () => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  };
  const todayKey = getLocalDateKey();
  const waterStorageKey = `sh_water_${user?.id || 'guest'}_${todayKey}`;
  const stepsStorageKey = `sh_steps_${user?.id || 'guest'}_${todayKey}`;

  const [nutrition, setNutrition] = useState<any>(null);
  const [recentWorkouts, setRecentWorkouts] = useState<any[]>([]);
  const [waterAmount, setWaterAmount] = useState<number>(0);
  const [stepsToday, setStepsToday] = useState<number>(() => {
    try {
      return Number(localStorage.getItem(stepsStorageKey) || 0) || 0;
    } catch {
      return 0;
    }
  });
  const [stepInput, setStepInput] = useState<string>('');
  const [waterBusy, setWaterBusy] = useState(false);
  const [loading, setLoading] = useState<boolean>(true);
  const stepGoal = 10000;

  useEffect(() => {
    try {
      const savedSteps = Number(localStorage.getItem(stepsStorageKey) || 0);
      setStepsToday(Number.isFinite(savedSteps) && savedSteps >= 0 ? savedSteps : 0);
    } catch {
      setStepsToday(0);
    }
  }, [stepsStorageKey]);

  useEffect(() => {
    const fetchData = async () => {
      try {
        const [nutrRes, workRes] = await Promise.all([
          api.getTodayNutrition(),
          api.getWorkoutHistory()
        ]);
        setNutrition(nutrRes);
        const serverWater = Number(nutrRes.totals?.waterMl ?? 0);
        setWaterAmount(Number.isFinite(serverWater) && serverWater >= 0 ? serverWater : 0);
        try {
          localStorage.setItem(waterStorageKey, String(serverWater));
        } catch {
          // ignore
        }
        setRecentWorkouts(workRes.history || []);
      } catch (err) {
        console.warn('Dashboard fetch fallback:', err);
        try {
          const cachedWater = Number(localStorage.getItem(waterStorageKey) || 0);
          setWaterAmount(Number.isFinite(cachedWater) && cachedWater >= 0 ? cachedWater : 0);
        } catch {
          setWaterAmount(0);
        }
      } finally {
        setLoading(false);
      }
    };
    fetchData();
  }, [user, waterStorageKey]);

  const handleAdjustWater = async (delta: number) => {
    if (waterBusy) return;
    setWaterBusy(true);
    const nextLocal = Math.max(0, waterAmount + delta);
    try {
      const res = await api.logWater(nextLocal, 'set');
      const updated = Number(res.waterCurrentMl ?? nextLocal);
      setWaterAmount(updated);
      try {
        localStorage.setItem(waterStorageKey, String(updated));
      } catch {
        // ignore
      }
    } catch {
      setWaterAmount(nextLocal);
      try {
        localStorage.setItem(waterStorageKey, String(nextLocal));
      } catch {
        // ignore
      }
    } finally {
      setWaterBusy(false);
    }
  };

  const handleAddSteps = (e: React.FormEvent) => {
    e.preventDefault();
    const n = Math.floor(Number(stepInput));
    if (!Number.isFinite(n) || n <= 0) return;
    const next = Math.min(200000, stepsToday + n);
    setStepsToday(next);
    setStepInput('');
    try {
      localStorage.setItem(stepsStorageKey, String(next));
    } catch {
      // ignore
    }
  };

  const caloriesBurnedToday = 480;
  const calorieGoal = 2500;
  const caloriesConsumed = nutrition?.totals?.calories || 1750;
  const currentWeight = user?.currentWeight || 84.0;
  const targetWeight = user?.targetWeight || 80.0;
  const weightDifference = (currentWeight - targetWeight).toFixed(1);

  const hasGymOwnerAccess =
    user?.role === 'gym_owner' ||
    Object.values(user?.gymAccess || {}).some((g) => g.status === 'active' && g.role === 'gym_owner');
  const isPureGymOwner = hasGymOwnerAccess && user?.role !== 'super_admin';

  // Gym Owners manage commercial gym operations, not personal fitness shortcuts
  if (isPureGymOwner) {
    return (
      <div className="space-y-5">
        <div className="sh-hero-glass sh-hero-gym rounded-[24px] p-5 sm:p-6 md:p-7 text-white">
          <p className="font-ui text-[10px] font-bold uppercase tracking-[0.16em] text-[#D6B15E] mb-1.5">
            Gym Owner Command
          </p>
          <h2 className="sh-page-title sh-title-metallic">
            {user?.gymName || 'Commercial Gym Portal'}
          </h2>
          <p className="text-xs sm:text-sm text-[#D5D2CE] mt-1.5 max-w-xl">
            Manage members, trainers, workout programmes, billing, payouts, and gym operations from your business hub.
          </p>
          <div className="flex flex-wrap gap-2 mt-4">
            <button
              type="button"
              onClick={() => onNavigate('gym-manage')}
              className="sh-fx-liquid sh-fx-soft-press px-4 py-2 rounded-[14px] bg-[#C47A45] text-white text-xs font-bold"
            >
              Open Gym Portal
            </button>
            <button
              type="button"
              onClick={() => onNavigate('gym-members')}
              className="sh-fx-soft-press px-4 py-2 rounded-[14px] bg-white/10 border border-white/15 text-white text-xs font-semibold"
            >
              Member Roster
            </button>
            <button
              type="button"
              onClick={() => onNavigate('gym-trainers')}
              className="sh-fx-soft-press px-4 py-2 rounded-[14px] bg-white/10 border border-white/15 text-white text-xs font-semibold"
            >
              Trainer Staff
            </button>
          </div>
        </div>

        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
          {[
            { label: 'Member Roster', sub: 'Approvals & SH IDs', screen: 'gym-members', accent: 'text-[#16A878]' },
            { label: 'Trainer Staff', sub: 'Assignments & PT', screen: 'gym-trainers', accent: 'text-[#2787F5]' },
            { label: 'Billing & Revenue', sub: 'Payments & dues', screen: 'gym-billing', accent: 'text-[#D6B15E]' },
            { label: 'Workout Programmes', sub: 'Gym library & plans', screen: 'programs', accent: 'text-[#C47A45]' }
          ].map((tile) => (
            <button
              key={tile.screen}
              type="button"
              onClick={() => onNavigate(tile.screen)}
              className="sh-exec-panel sh-fx-shadow-lift sh-fx-soft-press rounded-[20px] p-4 text-left"
            >
              <span className={`font-heading text-sm font-bold block ${tile.accent}`}>{tile.label}</span>
              <span className="text-[11px] text-[#77736E] dark:text-[#9A9590] mt-1 block">{tile.sub}</span>
            </button>
          ))}
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-4 sm:space-y-5">
      {/* Featured Hero Banner — Glassmorphism Athletic Card */}
      <div className="sh-hero-glass sh-hero-individual rounded-2xl text-white p-4 sm:p-6">
        <FitnessImage
          src={FITNESS_PHOTOS.heroAthlete}
          alt="Athletic training"
          className="absolute right-0 top-0 h-full w-3/5 sm:w-1/2 object-cover opacity-28 sm:opacity-40"
        />
        <div
          className="absolute inset-0"
          style={{
            background:
              'linear-gradient(95deg, #202124 0%, rgba(32,33,36,0.92) 52%, rgba(128,85,217,0.22) 100%)'
          }}
        />

        <div className="relative z-10 flex flex-col sm:flex-row justify-between sm:items-center gap-3.5 sm:gap-5">
          <div className="space-y-1.5 max-w-lg min-w-0">
            <div className="inline-flex items-center space-x-1.5 px-2.5 py-1 rounded-md bg-[#8055D9]/20 border border-[#8055D9]/40 text-[#E5D9FF] text-[10px] font-bold tracking-widest uppercase">
              <Crown size={11} className="text-[#D6B15E] shrink-0" />
              <span>{user?.subscriptionTier ? `${user.subscriptionTier.toUpperCase()} MEMBER` : 'ACTIVE ATHLETE'}</span>
            </div>
            <h2 className="sh-page-title sh-title-metallic">
              Stronger Than Yesterday
            </h2>
            <p className="text-xs sm:text-sm text-[#D5D2CE] leading-snug">
              Welcome back, {user?.fullName?.split(' ')[0] || 'Athlete'}. You are {weightDifference} kg away from your target goal.
            </p>
          </div>

          <div className="flex items-center sm:shrink-0">
            <button
              onClick={() => onNavigate('workout-player')}
              className="sh-press w-full sm:w-auto px-5 py-2.5 rounded-lg bg-[#8055D9] hover:bg-[#6F44C8] text-white font-semibold text-xs sm:text-sm flex items-center justify-center space-x-2 border border-[#A583EB]/30 transition-colors whitespace-nowrap"
            >
              <Play size={14} fill="currentColor" />
              <span>Start Workout</span>
            </button>
          </div>
        </div>
      </div>

      {/* Quick Action Dock — Uniform 2-col mobile grid (5th spans full width cleanly), 5-col on sm+ */}
      <div className="grid grid-cols-2 sm:grid-cols-5 gap-2.5 sm:gap-3">
        {[
          { label: 'Start Workout', icon: Dumbbell, screen: 'workout-player', color: 'text-[#8055D9]' },
          { label: 'Log Food', icon: Plus, screen: 'food-log', color: 'text-[#16A878]' },
          { label: 'Record Weight', icon: Scale, screen: 'measurements', color: 'text-[#C47A45]' },
          { label: 'View Progress', icon: TrendingUp, screen: 'progress', color: 'text-[#2787F5]' },
          { label: 'Ask AI Coach', icon: Sparkles, screen: 'ai-coach', color: 'text-[#F07862]' }
        ].map((action, idx) => {
          const Icon = action.icon;
          const isFifth = idx === 4;
          return (
            <button
              key={action.screen}
              onClick={() => onNavigate(action.screen)}
              className={`sh-press sh-neu-card sh-card-3d h-full min-h-[70px] p-3 rounded-xl flex ${
                isFifth ? 'col-span-2 sm:col-span-1 flex-row sm:flex-col gap-2.5 sm:gap-1.5 min-h-[56px] sm:min-h-[76px]' : 'flex-col gap-1.5'
              } items-center justify-center transition-all text-center group`}
            >
              <div className={`w-9 h-9 rounded-xl sh-icon-3d flex items-center justify-center shrink-0 group-hover:scale-105 transition-transform ${action.color}`}>
                <Icon size={17} />
              </div>
              <span className="text-[11px] font-bold text-[#202124] dark:text-white leading-tight">
                {action.label}
              </span>
            </button>
          );
        })}
      </div>

      {/* Core Vitals Grid — Compact consistent padding & alignment */}
      <div className="sh-perspective grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-3.5">
        {/* Calories Card */}
        <TiltCard className="p-4 sm:p-5 sh-glass flex flex-col justify-between">
          <div className="flex justify-between items-center gap-2">
            <span className="text-[11px] font-bold text-surface-mutedLight dark:text-[#9A9590] uppercase tracking-wider">
              Calorie Balance
            </span>
            <div className="w-8 h-8 rounded-xl bg-orange-500/12 text-orange-500 flex items-center justify-center shrink-0">
              <Flame size={16} />
            </div>
          </div>
          <div className="my-2.5">
            <div className="text-2xl font-black text-textPrimary-light dark:text-textPrimary-dark tabular-nums">
              <AnimatedCounter value={caloriesConsumed} /> <span className="text-xs font-normal text-surface-mutedLight dark:text-[#9A9590]">/ {calorieGoal} kcal</span>
            </div>
            <div className="w-full bg-surface-light dark:bg-[#26292E] h-2 rounded-full overflow-hidden mt-2">
              <div
                className="sh-progress-fill bg-orange-500 h-full rounded-full transition-all"
                style={{ width: `${Math.min(100, (caloriesConsumed / calorieGoal) * 100)}%` }}
              />
            </div>
          </div>
          <p className="text-[11px] text-surface-mutedLight dark:text-[#9A9590]">
            Burned ~{caloriesBurnedToday} kcal in physical output
          </p>
        </TiltCard>

        {/* Water Tracker Card */}
        <TiltCard className="p-4 sm:p-5 sh-glass flex flex-col justify-between">
          <div className="flex justify-between items-center gap-2">
            <span className="text-[11px] font-bold text-surface-mutedLight dark:text-[#9A9590] uppercase tracking-wider">
              Hydration Intake
            </span>
            <div className="w-8 h-8 rounded-xl bg-blue-500/12 text-blue-500 flex items-center justify-center shrink-0">
              <Droplet size={16} />
            </div>
          </div>
          <div className="my-2.5">
            <div className="text-2xl font-black text-textPrimary-light dark:text-textPrimary-dark tabular-nums">
              <AnimatedCounter value={waterAmount / 1000} decimals={2} /> <span className="text-xs font-normal text-surface-mutedLight dark:text-[#9A9590]">/ 3.00 L</span>
            </div>
            <div className="w-full bg-surface-light dark:bg-[#26292E] h-2 rounded-full overflow-hidden mt-2">
              <div
                className="sh-progress-fill bg-blue-500 h-full rounded-full transition-all"
                style={{ width: `${Math.min(100, (waterAmount / 3000) * 100)}%` }}
              />
            </div>
          </div>
          <div className="grid grid-cols-4 gap-1.5">
            {[150, 250, 350, 500].map((ml) => (
              <button
                key={ml}
                type="button"
                disabled={waterBusy}
                onClick={() => handleAdjustWater(ml)}
                className="sh-press py-1.5 text-[10px] font-bold rounded-lg bg-[#2787F5]/12 text-[#2787F5] hover:bg-[#2787F5]/22 transition-colors disabled:opacity-50"
              >
                +{ml}
              </button>
            ))}
          </div>
          {waterAmount > 0 && (
            <button
              type="button"
              disabled={waterBusy}
              onClick={() => handleAdjustWater(-250)}
              className="mt-1.5 w-full py-1 text-[10px] font-semibold rounded-lg text-[#77736E] dark:text-[#9A9590] hover:text-[#F07862] hover:bg-[#F07862]/10 transition-colors"
            >
              Undo −250 ml
            </button>
          )}
        </TiltCard>

        {/* Daily Steps Card — Honest Sensor Notice + Manual Daily Log */}
        <div className="sh-exec-panel rounded-[20px] p-4 sm:p-5 flex flex-col justify-between">
          <div className="flex justify-between items-center gap-2">
            <span className="text-[11px] font-bold text-surface-mutedLight dark:text-[#9A9590] uppercase tracking-wider">
              Daily Steps
            </span>
            <span className="text-[9px] font-bold px-2 py-0.5 rounded-full bg-[#16A878]/12 text-[#16A878]">
              Manual
            </span>
          </div>
          <div className="my-2.5">
            <div className="font-display text-2xl font-bold text-textPrimary-light dark:text-textPrimary-dark tabular-nums">
              {stepsToday.toLocaleString()} <span className="text-xs font-normal text-surface-mutedLight dark:text-[#9A9590]">/ {stepGoal.toLocaleString()}</span>
            </div>
            <div className="w-full bg-surface-light dark:bg-[#26292E] h-2 rounded-full overflow-hidden mt-2">
              <div
                className="sh-progress-fill bg-[#16A878] h-full rounded-full transition-all"
                style={{ width: `${Math.min(100, (stepsToday / stepGoal) * 100)}%` }}
              />
            </div>
            <p className="text-[10px] text-[#77736E] dark:text-[#9A9590] mt-1">
              ~{(stepsToday * 0.00076).toFixed(2)} km &bull; ~{Math.round(stepsToday * 0.04)} kcal &bull; Browser step sensor unavailable
            </p>
          </div>
          <form onSubmit={handleAddSteps} className="flex gap-1.5">
            <input
              type="number"
              min={1}
              max={100000}
              value={stepInput}
              onChange={(e) => setStepInput(e.target.value)}
              placeholder="Add steps"
              className="flex-1 min-w-0 px-2.5 py-1.5 rounded-lg bg-[#F5F2EC] dark:bg-[#181A1D] border border-[#E3DDD4] dark:border-[#34383E] text-[11px]"
            />
            <button
              type="submit"
              className="sh-press px-3 py-1.5 rounded-lg bg-[#16A878] text-white text-[11px] font-bold"
            >
              Add
            </button>
          </form>
        </div>

        {/* Body Weight Progress Card */}
        <div className="p-4 sm:p-5 rounded-3xl sh-neu-card sh-card-3d flex flex-col justify-between">
          <div className="flex justify-between items-center gap-2">
            <span className="text-[11px] font-bold text-surface-mutedLight dark:text-[#9A9590] uppercase tracking-wider">
              Current Weight
            </span>
            <div className="w-8 h-8 rounded-xl bg-primary-hover/12 text-primary-hover flex items-center justify-center shrink-0">
              <Scale size={16} />
            </div>
          </div>
          <div className="my-2.5">
            <div className="text-2xl font-black text-textPrimary-light dark:text-textPrimary-dark tabular-nums">
              {currentWeight} <span className="text-xs font-normal text-surface-mutedLight dark:text-[#9A9590]">kg</span>
            </div>
            <div className="flex items-center gap-1.5 text-xs text-emerald-500 font-bold mt-1">
              <span>Target: {targetWeight} kg</span>
              <span className="text-[10px] px-1.5 py-0.5 rounded bg-emerald-500/10">On Track</span>
            </div>
          </div>
          <button
            onClick={() => onNavigate('measurements')}
            className="text-[11px] font-bold text-primary dark:text-primary-light hover:underline text-left"
          >
            Update Body Metrics &rarr;
          </button>
        </div>

        {/* Weekly Training Consistency */}
        <div className="p-4 sm:p-5 rounded-3xl sh-neu-card sh-card-3d flex flex-col justify-between">
          <div className="flex justify-between items-center gap-2">
            <span className="text-[11px] font-bold text-surface-mutedLight dark:text-[#9A9590] uppercase tracking-wider">
              Weekly Activity
            </span>
            <div className="w-8 h-8 rounded-xl bg-emerald-500/12 text-emerald-500 flex items-center justify-center shrink-0">
              <CheckCircle2 size={16} />
            </div>
          </div>
          <div className="my-2.5">
            <div className="text-2xl font-black text-textPrimary-light dark:text-textPrimary-dark tabular-nums">
              4 of 5 <span className="text-xs font-normal text-surface-mutedLight dark:text-[#9A9590]">Sessions</span>
            </div>
            <div className="flex justify-between gap-1 mt-2">
              {['M', 'T', 'W', 'T', 'F', 'S', 'S'].map((d, i) => (
                <div
                  key={i}
                  className={`w-6 h-6 rounded-lg flex items-center justify-center text-[10px] font-bold ${
                    i < 4
                      ? 'bg-primary text-white'
                      : i === 4
                      ? 'border border-primary text-primary dark:text-primary-light'
                      : 'bg-surface-light dark:bg-[#26292E] text-surface-mutedLight dark:text-[#9A9590]'
                  }`}
                >
                  {d}
                </div>
              ))}
            </div>
          </div>
          <p className="text-[11px] text-surface-mutedLight dark:text-[#9A9590]">
            Next: Upper Body Hypertrophy Split
          </p>
        </div>
      </div>

      {/* Today's Workout Feature Card & Upcoming Challenges */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4 sm:gap-5">
        {/* Today's Workout Module */}
        <div className="lg:col-span-2 p-4 sm:p-6 rounded-3xl sh-glass">
          <div className="flex flex-wrap justify-between items-center gap-2 mb-3.5">
            <div>
              <span className="text-[10px] font-bold tracking-widest text-primary dark:text-primary-light uppercase">
                Scheduled Today
              </span>
              <h3 className="text-base sm:text-lg font-black text-textPrimary-light dark:text-textPrimary-dark">
                Upper / Lower Hypertrophy Split
              </h3>
            </div>
            <span className="px-3 py-1 rounded-full text-[11px] font-bold bg-primary/10 text-primary dark:text-primary-light whitespace-nowrap">
              45 Mins • 5 Exercises
            </span>
          </div>

          <div className="space-y-2">
            {[
              { name: 'Barbell Flat Bench Press', sets: '4 Sets', reps: '8 Reps', muscle: 'Chest' },
              { name: 'Bent-Over Barbell Row', sets: '4 Sets', reps: '8 Reps', muscle: 'Back' },
              { name: 'Incline Dumbbell Press (30°)', sets: '3 Sets', reps: '10 Reps', muscle: 'Upper Chest' },
              { name: 'Standing Barbell Bicep Curl', sets: '3 Sets', reps: '12 Reps', muscle: 'Biceps' }
            ].map((ex, idx) => (
              <div
                key={idx}
                className="p-3 rounded-2xl bg-surface-light/90 dark:bg-[#26292E] flex items-center justify-between gap-2"
              >
                <div className="flex items-center space-x-3 min-w-0">
                  <span className="w-6 h-6 rounded-lg bg-primary/20 text-primary dark:text-primary-light text-xs font-black flex items-center justify-center shrink-0">
                    {idx + 1}
                  </span>
                  <div className="min-w-0">
                    <h4 className="text-xs font-bold text-textPrimary-light dark:text-textPrimary-dark truncate">{ex.name}</h4>
                    <span className="text-[10px] text-surface-mutedLight dark:text-[#9A9590]">{ex.muscle}</span>
                  </div>
                </div>
                <div className="text-right text-[11px] font-semibold text-surface-mutedLight dark:text-[#9A9590] whitespace-nowrap shrink-0">
                  {ex.sets} &bull; {ex.reps}
                </div>
              </div>
            ))}
          </div>

          <button
            onClick={() => onNavigate('workout-player')}
            className="sh-press w-full mt-3.5 py-2.5 sm:py-3 rounded-2xl gradient-btn-primary text-white text-xs font-bold flex items-center justify-center space-x-2"
          >
            <Play size={15} fill="currentColor" />
            <span>Launch Interactive Workout Player</span>
          </button>
        </div>

        {/* Active Challenges & Connected Gym */}
        <div className="space-y-3.5 sm:space-y-4">
          {/* Active Challenge */}
          <div className="p-4 sm:p-5 rounded-3xl sh-glass">
            <div className="flex justify-between items-center mb-2.5">
              <h4 className="text-xs font-black uppercase tracking-wider text-surface-mutedLight dark:text-[#9A9590]">
                Active Challenge
              </h4>
              <Award size={18} className="text-amber-500" />
            </div>
            <h3 className="text-sm font-black text-textPrimary-light dark:text-textPrimary-dark">
              30-Day Training Streak
            </h3>
            <p className="text-xs text-surface-mutedLight dark:text-[#9A9590] mt-1">
              Log 20 verified sessions this month. Earn the Iron Consistency badge.
            </p>
            <div className="mt-3">
              <div className="flex justify-between text-[11px] font-bold mb-1">
                <span>Progress: 13/20 Days</span>
                <span className="text-primary dark:text-primary-light">65%</span>
              </div>
              <div className="w-full bg-surface-light dark:bg-[#26292E] h-2 rounded-full overflow-hidden">
                <div className="sh-progress-fill bg-primary h-full rounded-full" style={{ width: '65%' }} />
              </div>
            </div>
            <button
              onClick={() => onNavigate('challenges')}
              className="sh-press mt-3.5 w-full py-2 rounded-xl border border-surface-borderLight dark:border-[#34383E] text-xs font-bold hover:bg-black/5 dark:hover:bg-white/5 transition-colors"
            >
              View All Challenges
            </button>
          </div>

          {/* Connected Gym Quick Status */}
          <div className="p-4 sm:p-5 rounded-3xl sh-glass">
            <h4 className="text-xs font-black uppercase tracking-wider text-surface-mutedLight dark:text-[#9A9590] mb-2">
              Facility Affiliation
            </h4>
            <div className="p-3 rounded-2xl bg-surface-light/90 dark:bg-[#26292E] flex items-center justify-between gap-2">
              <div className="min-w-0">
                <p className="text-xs font-bold text-textPrimary-light dark:text-textPrimary-dark truncate">
                  {user?.gymName || 'No Gym Connected'}
                </p>
                <p className="text-[10px] text-surface-mutedLight dark:text-[#9A9590]">
                  {user?.gymName ? 'Status: Verified Affiliation' : 'Join a partner gym via invite'}
                </p>
              </div>
              <button
                onClick={() => onNavigate(user?.gymName ? 'gym' : 'gym-register')}
                className="sh-press px-3 py-1.5 rounded-xl bg-primary text-white text-[11px] font-bold whitespace-nowrap shrink-0"
              >
                {user?.gymName ? 'Gym Hub' : 'Explore'}
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
