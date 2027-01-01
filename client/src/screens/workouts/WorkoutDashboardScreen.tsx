import React, { useEffect, useState } from 'react';
import { Dumbbell, Library, Flame, History, Play, ArrowRight, Clock, Target } from 'lucide-react';
import { api } from '../../services/api';
import { WorkoutProgram, Exercise } from '../../types';
import { FITNESS_PHOTOS, FitnessImage } from '../../components/ui/BrandLogo';

interface WorkoutDashboardScreenProps {
  onNavigate: (screen: string, param?: string) => void;
}

export const WorkoutDashboardScreen: React.FC<WorkoutDashboardScreenProps> = ({ onNavigate }) => {
  const [programs, setPrograms] = useState<WorkoutProgram[]>([]);
  const [exercises, setExercises] = useState<Exercise[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    const loadData = async () => {
      try {
        const [progRes, exRes] = await Promise.all([
          api.getPrograms(),
          api.getExercises()
        ]);
        setPrograms(progRes.programs || []);
        setExercises(exRes.exercises || []);
      } catch (err) {
        console.error('Failed to load workouts data:', err);
      } finally {
        setLoading(false);
      }
    };
    loadData();
  }, []);

  return (
    <div className="space-y-6">
      {/* Header Banner with Athletic Photography */}
      <div className="relative overflow-hidden rounded-2xl bg-[#202124] border border-[#34383E] text-white p-5 sm:p-6">
        <FitnessImage
          src={FITNESS_PHOTOS.strengthBarbell}
          alt="Strength training workout"
          className="absolute right-0 top-0 h-full w-3/5 sm:w-1/2 object-cover opacity-32 sm:opacity-42"
        />
        <div
          className="absolute inset-0"
          style={{
            background:
              'linear-gradient(95deg, #202124 0%, rgba(32,33,36,0.92) 52%, rgba(56,40,32,0.52) 100%)'
          }}
        />
        <div className="relative z-10 flex flex-col md:flex-row justify-between md:items-center gap-4">
          <div>
            <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-md bg-[#16A878]/18 border border-[#16A878]/35 text-[#5ED8AD] text-[10px] font-bold uppercase tracking-wider mb-2">
              <Dumbbell size={11} />
              <span>Training Hub</span>
            </span>
            <h2 className="sh-page-title text-white">
              Workout Training Hub
            </h2>
            <p className="text-xs sm:text-sm text-[#D5D2CE] mt-1 max-w-lg">
              Personalized periodized training splits, interactive exercise demonstrations, and session tracking.
            </p>
          </div>
          <div className="flex items-center space-x-2 shrink-0">
            <button
              onClick={() => onNavigate('workout-player')}
              className="sh-press px-4 py-2.5 rounded-lg gradient-btn-primary text-white text-xs sm:text-sm font-semibold flex items-center space-x-1.5 whitespace-nowrap"
            >
              <Play size={14} fill="currentColor" />
              <span>Launch Player</span>
            </button>
          </div>
        </div>
      </div>

      {/* Module Shortcuts */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <div
          onClick={() => onNavigate('exercises')}
          className="p-5 rounded-3xl bg-white dark:bg-[#202124] border border-surface-borderLight dark:border-[#34383E] hover:border-primary cursor-pointer transition-all shadow-sm group"
        >
          <div className="w-10 h-10 rounded-2xl bg-primary/10 text-primary dark:text-primary-light flex items-center justify-center mb-3 group-hover:scale-110 transition-transform">
            <Library size={20} />
          </div>
          <h3 className="text-sm font-black text-textPrimary-light dark:text-textPrimary-dark">
            Exercise Library
          </h3>
          <p className="text-xs text-surface-mutedLight dark:text-[#9A9590] mt-1">
            Browse {exercises.length}+ muscle-targeted exercises with form cues and safety tips.
          </p>
        </div>

        <div
          onClick={() => onNavigate('programs')}
          className="p-5 rounded-3xl bg-white dark:bg-[#202124] border border-surface-borderLight dark:border-[#34383E] hover:border-primary cursor-pointer transition-all shadow-sm group"
        >
          <div className="w-10 h-10 rounded-2xl bg-primary-hover/10 text-primary-hover flex items-center justify-center mb-3 group-hover:scale-110 transition-transform">
            <Flame size={20} />
          </div>
          <h3 className="text-sm font-black text-textPrimary-light dark:text-textPrimary-dark">
            Training Programs
          </h3>
          <p className="text-xs text-surface-mutedLight dark:text-[#9A9590] mt-1">
            Structured 4 to 12-week splits for Hypertrophy, Strength, and Fat Loss.
          </p>
        </div>

        <div
          onClick={() => onNavigate('workout-history')}
          className="p-5 rounded-3xl bg-white dark:bg-[#202124] border border-surface-borderLight dark:border-[#34383E] hover:border-primary cursor-pointer transition-all shadow-sm group"
        >
          <div className="w-10 h-10 rounded-2xl bg-emerald-500/10 text-emerald-500 flex items-center justify-center mb-3 group-hover:scale-110 transition-transform">
            <History size={20} />
          </div>
          <h3 className="text-sm font-black text-textPrimary-light dark:text-textPrimary-dark">
            Workout History
          </h3>
          <p className="text-xs text-surface-mutedLight dark:text-[#9A9590] mt-1">
            Review completed workouts, tonnage volume, and duration trends.
          </p>
        </div>
      </div>

      {/* Featured Programs Section */}
      <div className="space-y-4">
        <div className="flex justify-between items-center">
          <h3 className="text-base font-black text-textPrimary-light dark:text-textPrimary-dark">
            Recommended Programs
          </h3>
          <button
            onClick={() => onNavigate('programs')}
            className="text-xs font-bold text-primary dark:text-primary-light hover:underline flex items-center space-x-1"
          >
            <span>View All Programs</span>
            <ArrowRight size={14} />
          </button>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {programs.slice(0, 3).map((p) => (
            <div
              key={p.id}
              className="p-5 rounded-3xl bg-white dark:bg-[#202124] border border-surface-borderLight dark:border-[#34383E] shadow-sm flex flex-col justify-between"
            >
              <div>
                <div className="flex justify-between items-center mb-2">
                  <span className="px-2.5 py-0.5 rounded-full text-[10px] font-bold bg-primary/10 text-primary dark:text-primary-light uppercase">
                    {p.category}
                  </span>
                  <span className="text-[11px] font-semibold text-surface-mutedLight dark:text-[#9A9590]">
                    {p.durationWeeks} Weeks
                  </span>
                </div>
                <h4 className="text-sm font-black text-textPrimary-light dark:text-textPrimary-dark">
                  {p.title}
                </h4>
                <p className="text-xs text-surface-mutedLight dark:text-[#9A9590] mt-1 line-clamp-2">
                  {p.description}
                </p>
              </div>

              <div className="mt-5 pt-4 border-t border-surface-borderLight dark:border-[#34383E] flex items-center justify-between">
                <span className="text-[11px] font-bold text-surface-mutedLight dark:text-[#9A9590]">
                  {p.daysPerWeek} Days / Week
                </span>
                <button
                  onClick={() => onNavigate('workout-player')}
                  className="px-3 py-1.5 rounded-xl bg-primary text-white text-xs font-bold hover:bg-primary-hover transition-colors"
                >
                  Start Routine
                </button>
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
};
