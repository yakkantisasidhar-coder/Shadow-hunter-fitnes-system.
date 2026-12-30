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
  const [nutrition, setNutrition] = useState<any>(null);
  const [recentWorkouts, setRecentWorkouts] = useState<any[]>([]);
  const [waterAmount, setWaterAmount] = useState<number>(2250);
  const [loading, setLoading] = useState<boolean>(true);

  useEffect(() => {
    const fetchData = async () => {
      try {
        const [nutrRes, workRes] = await Promise.all([
          api.getTodayNutrition(),
          api.getWorkoutHistory()
        ]);
        setNutrition(nutrRes);
        setWaterAmount(nutrRes.totals?.waterMl || 2000);
        setRecentWorkouts(workRes.history || []);
      } catch (err) {
        console.warn('Dashboard fetch fallback:', err);
      } finally {
        setLoading(false);
      }
    };
    fetchData();
  }, [user]);

  const handleQuickAddWater = async (amount: number) => {
    try {
      const res = await api.logWater(amount, 'add');
      setWaterAmount(res.waterCurrentMl);
    } catch (err) {
      setWaterAmount(prev => prev + amount);
    }
  };

  const caloriesBurnedToday = 480;
  const calorieGoal = 2500;
  const caloriesConsumed = nutrition?.totals?.calories || 1750;
  const currentWeight = user?.currentWeight || 84.0;
  const targetWeight = user?.targetWeight || 80.0;
  const weightDifference = (currentWeight - targetWeight).toFixed(1);

  return (
    <div className="space-y-6">
      {/* Featured Hero Banner — Deep Navy Athletic Card matching White & Electric Blue reference */}
      <div className="relative overflow-hidden rounded-3xl bg-[#10294D] text-white p-5 sm:p-7 md:p-8 shadow-elevated">
        <FitnessImage
          src={FITNESS_PHOTOS.heroAthlete}
          alt="Athletic training"
          className="absolute right-0 top-0 h-full w-3/5 sm:w-1/2 object-cover opacity-35 sm:opacity-50"
        />
        <div className="absolute inset-0 bg-gradient-to-r from-[#10294D] via-[#10294D]/90 to-[#10294D]/25" />

        <div className="relative z-10 flex flex-col md:flex-row justify-between md:items-center gap-5">
          <div className="space-y-2 max-w-lg">
            <div className="inline-flex items-center space-x-1.5 px-3 py-1 rounded-full bg-[#0878F9]/25 border border-[#559BFF]/35 text-white text-[10px] font-bold tracking-widest uppercase">
              <Crown size={12} className="text-amber-300" />
              <span>{user?.subscriptionTier ? `${user.subscriptionTier.toUpperCase()} MEMBER` : 'ACTIVE ATHLETE'}</span>
            </div>
            <h2 className="text-2xl sm:text-3xl font-black tracking-tight text-white">
              Stronger Than Yesterday
            </h2>
            <p className="text-xs md:text-sm text-[#C4D1E6]">
              Welcome back, {user?.fullName?.split(' ')[0] || 'Athlete'}. You are {weightDifference} kg away from your target goal.
            </p>
          </div>

          <div className="flex items-center">
            <button
              onClick={() => onNavigate('workout-player')}
              className="sh-press px-5 py-3 rounded-xl bg-[#0878F9] hover:bg-[#0666D6] text-white font-bold text-xs md:text-sm flex items-center justify-center space-x-2 shadow-blue transition-all"
            >
              <Play size={15} fill="currentColor" />
              <span>Start Workout</span>
            </button>
          </div>
        </div>
      </div>

      {/* Quick Action Dock */}
      <div className="grid grid-cols-2 sm:grid-cols-5 gap-2.5 sm:gap-3">
        {[
          { label: 'Start Workout', icon: Dumbbell, screen: 'workout-player', color: 'text-[#0878F9]' },
          { label: 'Log Food', icon: Plus, screen: 'food-log', color: 'text-emerald-600' },
          { label: 'Record Weight', icon: Scale, screen: 'measurements', color: 'text-[#10294D]' },
          { label: 'View Progress', icon: TrendingUp, screen: 'progress', color: 'text-[#0878F9]' },
          { label: 'Ask AI Coach', icon: Sparkles, screen: 'ai-coach', color: 'text-amber-500' }
        ].map((action, idx) => {
          const Icon = action.icon;
          return (
            <button
              key={idx}
              onClick={() => onNavigate(action.screen)}
              className="sh-press p-3.5 rounded-2xl bg-white dark:bg-[#11203A] border border-[#E2E8F5] dark:border-[#1E3459] shadow-card hover:border-[#0878F9]/45 flex flex-col items-center justify-center space-y-1.5 transition-all text-center group"
            >
              <div className={`p-2 rounded-xl bg-[#F3F7FF] dark:bg-[#162947] group-hover:bg-[#0878F9]/15 transition-colors ${action.color}`}>
                <Icon size={18} />
              </div>
              <span className="text-[11px] font-bold text-[#101C32] dark:text-white">
                {action.label}
              </span>
            </button>
          );
        })}
      </div>

      {/* Core Vitals Grid — Selective CSS 3D Tilt Cards */}
      <div className="sh-perspective grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5 sm:gap-4">
        {/* Calories Card */}
        <TiltCard className="p-5 flex flex-col justify-between">
          <div className="flex justify-between items-center">
            <span className="text-xs font-bold text-surface-mutedLight dark:text-[#94A6C2] uppercase tracking-wider">
              Calorie Balance
            </span>
            <div className="p-2 rounded-xl bg-orange-500/10 text-orange-500">
              <Flame size={16} />
            </div>
          </div>
          <div className="my-3">
            <div className="text-2xl font-black text-textPrimary-light dark:text-textPrimary-dark">
              <AnimatedCounter value={caloriesConsumed} /> <span className="text-xs font-normal text-surface-mutedLight dark:text-[#94A6C2]">/ {calorieGoal} kcal</span>
            </div>
            <div className="w-full bg-surface-light dark:bg-[#10294D] h-2 rounded-full overflow-hidden mt-2">
              <div
                className="bg-orange-500 h-full rounded-full transition-all"
                style={{ width: `${Math.min(100, (caloriesConsumed / calorieGoal) * 100)}%` }}
              />
            </div>
          </div>
          <p className="text-[11px] text-surface-mutedLight dark:text-[#94A6C2]">
            Burned ~{caloriesBurnedToday} kcal in physical output
          </p>
        </TiltCard>

        {/* Water Tracker Card */}
        <TiltCard className="p-5 flex flex-col justify-between">
          <div className="flex justify-between items-center">
            <span className="text-xs font-bold text-surface-mutedLight dark:text-[#94A6C2] uppercase tracking-wider">
              Hydration Intake
            </span>
            <div className="p-2 rounded-xl bg-blue-500/10 text-blue-500">
              <Droplet size={16} />
            </div>
          </div>
          <div className="my-3">
            <div className="text-2xl font-black text-textPrimary-light dark:text-textPrimary-dark">
              <AnimatedCounter value={waterAmount / 1000} decimals={2} /> <span className="text-xs font-normal text-surface-mutedLight dark:text-[#94A6C2]">/ 3.00 L</span>
            </div>
            <div className="w-full bg-surface-light dark:bg-[#10294D] h-2 rounded-full overflow-hidden mt-2">
              <div
                className="bg-blue-500 h-full rounded-full transition-all"
                style={{ width: `${Math.min(100, (waterAmount / 3000) * 100)}%` }}
              />
            </div>
          </div>
          <div className="flex items-center space-x-2">
            <button
              onClick={() => handleQuickAddWater(250)}
              className="flex-1 py-1 text-[11px] font-bold rounded-lg bg-blue-500/10 text-blue-500 hover:bg-blue-500/20 transition-colors"
            >
              +250 ml
            </button>
            <button
              onClick={() => handleQuickAddWater(500)}
              className="flex-1 py-1 text-[11px] font-bold rounded-lg bg-blue-500/10 text-blue-500 hover:bg-blue-500/20 transition-colors"
            >
              +500 ml
            </button>
          </div>
        </TiltCard>

        {/* Body Weight Progress Card */}
        <div className="p-5 rounded-3xl bg-white dark:bg-[#11203A] border border-surface-borderLight dark:border-[#1E3459] shadow-sm flex flex-col justify-between">
          <div className="flex justify-between items-center">
            <span className="text-xs font-bold text-surface-mutedLight dark:text-[#94A6C2] uppercase tracking-wider">
              Current Weight
            </span>
            <div className="p-2 rounded-xl bg-primary-hover/10 text-primary-hover">
              <Scale size={16} />
            </div>
          </div>
          <div className="my-3">
            <div className="text-2xl font-black text-textPrimary-light dark:text-textPrimary-dark">
              {currentWeight} <span className="text-xs font-normal text-surface-mutedLight dark:text-[#94A6C2]">kg</span>
            </div>
            <div className="flex items-center space-x-1.5 text-xs text-emerald-500 font-bold mt-1">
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
        <div className="p-5 rounded-3xl bg-white dark:bg-[#11203A] border border-surface-borderLight dark:border-[#1E3459] shadow-sm flex flex-col justify-between">
          <div className="flex justify-between items-center">
            <span className="text-xs font-bold text-surface-mutedLight dark:text-[#94A6C2] uppercase tracking-wider">
              Weekly Activity
            </span>
            <div className="p-2 rounded-xl bg-emerald-500/10 text-emerald-500">
              <CheckCircle2 size={16} />
            </div>
          </div>
          <div className="my-3">
            <div className="text-2xl font-black text-textPrimary-light dark:text-textPrimary-dark">
              4 of 5 <span className="text-xs font-normal text-surface-mutedLight dark:text-[#94A6C2]">Sessions</span>
            </div>
            <div className="flex justify-between space-x-1 mt-2">
              {['M', 'T', 'W', 'T', 'F', 'S', 'S'].map((d, i) => (
                <div
                  key={i}
                  className={`w-6 h-6 rounded-lg flex items-center justify-center text-[10px] font-bold ${
                    i < 4
                      ? 'bg-primary text-white'
                      : i === 4
                      ? 'border border-primary text-primary dark:text-primary-light'
                      : 'bg-surface-light dark:bg-[#10294D] text-surface-mutedLight dark:text-[#94A6C2]'
                  }`}
                >
                  {d}
                </div>
              ))}
            </div>
          </div>
          <p className="text-[11px] text-surface-mutedLight dark:text-[#94A6C2]">
            Next: Upper Body Hypertrophy Split
          </p>
        </div>
      </div>

      {/* Today's Workout Feature Card & Upcoming Challenges */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Today's Workout Module */}
        <div className="lg:col-span-2 p-6 rounded-3xl bg-white dark:bg-[#11203A] border border-surface-borderLight dark:border-[#1E3459] shadow-sm">
          <div className="flex justify-between items-center mb-4">
            <div>
              <span className="text-[10px] font-bold tracking-widest text-primary dark:text-primary-light uppercase">
                Scheduled Today
              </span>
              <h3 className="text-lg font-black text-textPrimary-light dark:text-textPrimary-dark">
                Upper / Lower Hypertrophy Split
              </h3>
            </div>
            <span className="px-3 py-1 rounded-full text-xs font-bold bg-primary/10 text-primary dark:text-primary-light">
              45 Mins • 5 Exercises
            </span>
          </div>

          <div className="space-y-2.5">
            {[
              { name: 'Barbell Flat Bench Press', sets: '4 Sets', reps: '8 Reps', muscle: 'Chest' },
              { name: 'Bent-Over Barbell Row', sets: '4 Sets', reps: '8 Reps', muscle: 'Back' },
              { name: 'Incline Dumbbell Press (30°)', sets: '3 Sets', reps: '10 Reps', muscle: 'Upper Chest' },
              { name: 'Standing Barbell Bicep Curl', sets: '3 Sets', reps: '12 Reps', muscle: 'Biceps' }
            ].map((ex, idx) => (
              <div
                key={idx}
                className="p-3 rounded-2xl bg-surface-light dark:bg-[#10294D] flex items-center justify-between"
              >
                <div className="flex items-center space-x-3">
                  <span className="w-6 h-6 rounded-lg bg-primary/20 text-primary dark:text-primary-light text-xs font-black flex items-center justify-center">
                    {idx + 1}
                  </span>
                  <div>
                    <h4 className="text-xs font-bold text-textPrimary-light dark:text-textPrimary-dark">{ex.name}</h4>
                    <span className="text-[10px] text-surface-mutedLight dark:text-[#94A6C2]">{ex.muscle}</span>
                  </div>
                </div>
                <div className="text-right text-xs font-semibold text-surface-mutedLight dark:text-[#94A6C2]">
                  {ex.sets} &bull; {ex.reps}
                </div>
              </div>
            ))}
          </div>

          <button
            onClick={() => onNavigate('workout-player')}
            className="w-full mt-4 py-3 rounded-2xl gradient-btn-primary text-white text-xs font-bold flex items-center justify-center space-x-2"
          >
            <Play size={16} fill="currentColor" />
            <span>Launch Interactive Workout Player</span>
          </button>
        </div>

        {/* Active Challenges & Connected Gym */}
        <div className="space-y-4">
          {/* Active Challenge */}
          <div className="p-6 rounded-3xl bg-white dark:bg-[#11203A] border border-surface-borderLight dark:border-[#1E3459] shadow-sm">
            <div className="flex justify-between items-center mb-3">
              <h4 className="text-xs font-black uppercase tracking-wider text-surface-mutedLight dark:text-[#94A6C2]">
                Active Challenge
              </h4>
              <Award size={18} className="text-amber-500" />
            </div>
            <h3 className="text-sm font-black text-textPrimary-light dark:text-textPrimary-dark">
              30-Day Training Streak
            </h3>
            <p className="text-xs text-surface-mutedLight dark:text-[#94A6C2] mt-1">
              Log 20 verified sessions this month. Earn the Iron Consistency badge.
            </p>
            <div className="mt-3">
              <div className="flex justify-between text-[11px] font-bold mb-1">
                <span>Progress: 13/20 Days</span>
                <span className="text-primary dark:text-primary-light">65%</span>
              </div>
              <div className="w-full bg-surface-light dark:bg-[#10294D] h-2 rounded-full overflow-hidden">
                <div className="bg-primary h-full rounded-full" style={{ width: '65%' }} />
              </div>
            </div>
            <button
              onClick={() => onNavigate('challenges')}
              className="mt-4 w-full py-2 rounded-xl border border-surface-borderLight dark:border-[#1E3459] text-xs font-bold hover:bg-black/5 dark:hover:bg-white/5 transition-colors"
            >
              View All Challenges
            </button>
          </div>

          {/* Connected Gym Quick Status */}
          <div className="p-6 rounded-3xl bg-white dark:bg-[#11203A] border border-surface-borderLight dark:border-[#1E3459] shadow-sm">
            <h4 className="text-xs font-black uppercase tracking-wider text-surface-mutedLight dark:text-[#94A6C2] mb-2">
              Facility Affiliation
            </h4>
            <div className="p-3 rounded-2xl bg-surface-light dark:bg-[#10294D] flex items-center justify-between">
              <div>
                <p className="text-xs font-bold text-textPrimary-light dark:text-textPrimary-dark">
                  {user?.gymName || 'Apex Performance Club'}
                </p>
                <p className="text-[10px] text-surface-mutedLight dark:text-[#94A6C2]">
                  Status: Verified Member
                </p>
              </div>
              <button
                onClick={() => onNavigate('gym')}
                className="px-3 py-1.5 rounded-xl bg-primary text-white text-[11px] font-bold"
              >
                Gym Hub
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
