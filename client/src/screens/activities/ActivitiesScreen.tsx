import React, { useEffect, useMemo, useState } from 'react';
import {
  Activity,
  Dumbbell,
  Award,
  Zap,
  Building2,
  RefreshCw,
  Clock,
  Trophy,
  Flame
} from 'lucide-react';
import { api } from '../../services/api';
import { useAuth } from '../../context/AuthContext';

interface ActivitiesScreenProps {
  onNavigate: (screen: string) => void;
}

interface ActivityItem {
  id: string;
  type: string;
  title: string;
  description: string;
  xpEarned?: number;
  actorEmail?: string;
  timestamp: string;
}

export const ActivitiesScreen: React.FC<ActivitiesScreenProps> = ({ onNavigate }) => {
  const { user } = useAuth();
  const canViewGymActivities = Boolean(
    user?.gymId && (user.role === 'gym_owner' || user.role === 'super_admin')
  );

  const [tab, setTab] = useState<'personal' | 'gym'>('personal');
  const [filter, setFilter] = useState<'all' | 'workout' | 'achievement'>('all');
  const [activities, setActivities] = useState<ActivityItem[]>([]);
  const [gymActivities, setGymActivities] = useState<ActivityItem[]>([]);
  const [xpSummary, setXpSummary] = useState<{
    totalXp: number;
    rank: string;
    totalWorkouts: number;
    uniqueDays: number;
    totalVolumeKg: number;
    totalMinutes: number;
  } | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadActivities = async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await api.getActivities();
      setActivities(res.activities || []);
      setXpSummary(res.xpSummary || null);

      if (canViewGymActivities && user?.gymId) {
        const gymRes = await api.getGymActivities(user.gymId).catch(() => ({ activities: [] }));
        setGymActivities(gymRes.activities || []);
      }
    } catch (err: any) {
      setError(err?.message || 'Unable to load activities.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadActivities();
  }, [user?.id, user?.gymId]);

  const visibleActivities = useMemo(() => {
    if (tab === 'gym') return gymActivities;
    if (filter === 'all') return activities;
    return activities.filter((a) => a.type === filter);
  }, [tab, filter, activities, gymActivities]);

  return (
    <div className="space-y-6 max-w-5xl mx-auto pb-10">
      {/* Header */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <h2 className="text-2xl font-black text-textPrimary-light dark:text-textPrimary-dark">
            Activities &amp; Progress Feed
          </h2>
          <p className="text-xs text-surface-mutedLight dark:text-surface-mutedDark mt-1">
            Real-time log of your completed workouts, unlocked achievements, XP, and rank progression.
          </p>
        </div>
        <button
          onClick={loadActivities}
          disabled={loading}
          className="px-4 py-2 rounded-xl bg-white dark:bg-[#252330] border border-surface-borderLight dark:border-surface-borderDark text-xs font-bold flex items-center space-x-1.5 hover:border-primary"
        >
          <RefreshCw size={14} className={loading ? 'animate-spin text-primary' : 'text-primary'} />
          <span>Refresh</span>
        </button>
      </div>

      {/* XP & Rank Summary */}
      {xpSummary && (
        <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
          <div className="p-4 rounded-3xl bg-white dark:bg-[#252330] border border-surface-borderLight dark:border-surface-borderDark">
            <span className="text-[10px] font-bold uppercase text-surface-mutedLight dark:text-surface-mutedDark block">
              Current Rank
            </span>
            <span className="text-lg font-black text-primary flex items-center space-x-1.5 mt-1">
              <Trophy size={18} />
              <span>{xpSummary.rank}</span>
            </span>
          </div>
          <div className="p-4 rounded-3xl bg-white dark:bg-[#252330] border border-surface-borderLight dark:border-surface-borderDark">
            <span className="text-[10px] font-bold uppercase text-surface-mutedLight dark:text-surface-mutedDark block">
              Verified XP
            </span>
            <span className="text-xl font-black text-amber-500 flex items-center space-x-1 mt-1">
              <Zap size={18} />
              <span>{xpSummary.totalXp.toLocaleString()} XP</span>
            </span>
          </div>
          <div className="p-4 rounded-3xl bg-white dark:bg-[#252330] border border-surface-borderLight dark:border-surface-borderDark">
            <span className="text-[10px] font-bold uppercase text-surface-mutedLight dark:text-surface-mutedDark block">
              Workouts Logged
            </span>
            <span className="text-xl font-black text-emerald-500 mt-1 block">
              {xpSummary.totalWorkouts}
            </span>
          </div>
          <div className="p-4 rounded-3xl bg-white dark:bg-[#252330] border border-surface-borderLight dark:border-surface-borderDark">
            <span className="text-[10px] font-bold uppercase text-surface-mutedLight dark:text-surface-mutedDark block">
              Active Training Days
            </span>
            <span className="text-xl font-black text-indigo-500 flex items-center space-x-1 mt-1">
              <Flame size={18} />
              <span>{xpSummary.uniqueDays}</span>
            </span>
          </div>
        </div>
      )}

      {/* Tabs & Filters */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="inline-flex p-1 rounded-2xl bg-white dark:bg-[#252330] border border-surface-borderLight dark:border-surface-borderDark">
          <button
            onClick={() => setTab('personal')}
            className={`px-4 py-1.5 rounded-xl text-xs font-bold transition-all ${
              tab === 'personal' ? 'bg-primary text-white' : 'text-surface-mutedLight dark:text-surface-mutedDark'
            }`}
          >
            My Activities
          </button>
          {canViewGymActivities && (
            <button
              onClick={() => setTab('gym')}
              className={`px-4 py-1.5 rounded-xl text-xs font-bold transition-all flex items-center space-x-1 ${
                tab === 'gym' ? 'bg-primary text-white' : 'text-surface-mutedLight dark:text-surface-mutedDark'
              }`}
            >
              <Building2 size={13} />
              <span>Gym Activities</span>
            </button>
          )}
        </div>

        {tab === 'personal' && (
          <div className="flex items-center space-x-2">
            {(['all', 'workout', 'achievement'] as const).map((f) => (
              <button
                key={f}
                onClick={() => setFilter(f)}
                className={`px-3 py-1.5 rounded-xl text-xs font-bold capitalize border transition-all ${
                  filter === f
                    ? 'bg-primary/10 text-primary border-primary/30'
                    : 'bg-white dark:bg-[#252330] border-surface-borderLight dark:border-surface-borderDark text-surface-mutedLight'
                }`}
              >
                {f}
              </button>
            ))}
          </div>
        )}
      </div>

      {error && (
        <div className="p-4 rounded-2xl bg-rose-500/10 border border-rose-500/20 text-rose-500 text-xs font-bold">
          {error}
        </div>
      )}

      {/* Feed List */}
      <div className="space-y-3">
        {loading ? (
          <div className="p-10 rounded-3xl bg-white dark:bg-[#252330] border border-surface-borderLight dark:border-surface-borderDark text-center text-xs text-surface-mutedLight">
            Loading activities...
          </div>
        ) : visibleActivities.length === 0 ? (
          <div className="p-10 rounded-3xl bg-white dark:bg-[#252330] border border-surface-borderLight dark:border-surface-borderDark text-center space-y-3">
            <Activity size={32} className="mx-auto text-surface-mutedLight opacity-50" />
            <p className="text-sm font-bold text-textPrimary-light dark:text-textPrimary-dark">
              No activities recorded yet
            </p>
            <p className="text-xs text-surface-mutedLight dark:text-surface-mutedDark">
              Complete a workout to earn verified XP, unlock achievements, and populate your activity feed.
            </p>
            <button
              onClick={() => onNavigate('workouts')}
              className="px-4 py-2 rounded-xl gradient-btn-primary text-white text-xs font-bold"
            >
              Go to Workout Hub
            </button>
          </div>
        ) : (
          visibleActivities.map((item) => {
            const Icon =
              item.type === 'workout'
                ? Dumbbell
                : item.type === 'achievement'
                ? Award
                : Building2;
            const iconBg =
              item.type === 'workout'
                ? 'bg-emerald-500/10 text-emerald-500'
                : item.type === 'achievement'
                ? 'bg-amber-500/10 text-amber-500'
                : 'bg-primary/10 text-primary';

            return (
              <div
                key={item.id}
                className="p-4 rounded-2xl bg-white dark:bg-[#252330] border border-surface-borderLight dark:border-surface-borderDark flex items-start justify-between gap-4"
              >
                <div className="flex items-start space-x-3">
                  <div className={`w-10 h-10 rounded-xl flex items-center justify-center flex-shrink-0 ${iconBg}`}>
                    <Icon size={18} />
                  </div>
                  <div>
                    <h4 className="text-sm font-black text-textPrimary-light dark:text-textPrimary-dark">
                      {item.title}
                    </h4>
                    <p className="text-xs text-surface-mutedLight dark:text-surface-mutedDark mt-0.5">
                      {item.description}
                    </p>
                    <div className="flex items-center space-x-2 text-[10px] text-surface-mutedLight dark:text-surface-mutedDark mt-1.5">
                      <Clock size={11} />
                      <span>{new Date(item.timestamp).toLocaleString()}</span>
                      {item.actorEmail && <span>• {item.actorEmail}</span>}
                    </div>
                  </div>
                </div>

                {item.xpEarned ? (
                  <span className="px-2.5 py-1 rounded-full bg-amber-500/10 text-amber-500 border border-amber-500/20 text-[10px] font-black whitespace-nowrap">
                    +{item.xpEarned} XP
                  </span>
                ) : null}
              </div>
            );
          })
        )}
      </div>
    </div>
  );
};
