import React from 'react';
import { Sun, Moon, Bell, Menu, Shield } from 'lucide-react';
import { useTheme } from '../../context/ThemeContext';
import { useAuth } from '../../context/AuthContext';
import { BrandLogo, FITNESS_PHOTOS } from '../ui/BrandLogo';
import { RoleBadge, resolveVerifiedBadgeRole } from '../common/RoleBadge';

interface TopHeaderProps {
  currentScreen: string;
  onNavigate: (screen: string) => void;
  collapsed: boolean;
  onToggleCollapse: () => void;
  unreadCount?: number;
}

export const TopHeader: React.FC<TopHeaderProps> = ({
  currentScreen,
  onNavigate,
  collapsed,
  onToggleCollapse,
  unreadCount = 2
}) => {
  const { theme, toggleTheme } = useTheme();
  const { user } = useAuth();

  const getScreenTitle = (screen: string) => {
    const titles: Record<string, string> = {
      'home': 'Fitness Dashboard',
      'workouts': 'Workout Hub',
      'exercises': 'Exercise Library',
      'exercise-details': 'Exercise Demonstration',
      'programs': 'Workout Programs',
      'workout-player': 'Live Workout Player',
      'workout-history': 'Training History',
      'nutrition': 'Daily Nutrition',
      'meal-planner': 'Meal Planner',
      'food-log': 'Food Logging',
      'ai-coach': 'AI Fitness Assistant',
      'progress': 'Progress & Analytics',
      'measurements': 'Body Measurements',
      'progress-photos': 'Progress Photos',
      'body-visualizer': 'Body Visualization',
      'challenges': 'Fitness Challenges',
      'achievements': 'Achievements & Badges',
      'activities': 'All Activities & Feed',
      'profile': 'Personal Profile',
      'gym': 'Connected Gym',
      'gym-register': 'Gym Facility Registration',
      'gym-manage': 'Gym Administration Portal',
      'gym-members': 'Member Roster & Approvals',
      'gym-trainers': 'Trainer Management',
      'gym-competitions': 'Gym Competitions',
      'leaderboards': 'Fair Activity Leaderboards',
      'subscriptions': 'Subscription Plans',
      'payment-history': 'Payment History & Receipts',
      'notifications': 'Notifications Center',
      'settings': 'Account Settings',
      'privacy-security': 'Privacy & Security Controls',
      'admin': 'Super Admin Dashboard',
      'admin-users': 'User Administration',
      'admin-gyms': 'Gym Facility Approvals',
      'admin-permissions': 'Role & RBAC Matrix',
      'admin-analytics': 'Platform Analytics',
      'admin-audit-logs': 'Immutable Audit Logs',
      'login': 'Account Login',
      'register': 'Account Registration',
      'forgot-password': 'Password Recovery',
      'onboarding': 'Fitness Onboarding'
    };
    return titles[screen] || 'Shadow Hunter Fitness';
  };

  return (
    <header
      className="min-h-16 bg-white/95 dark:bg-[#11203A]/95 backdrop-blur-md border-b border-[#E2E8F5] dark:border-[#1E3459] px-3.5 sm:px-5 py-2 flex items-center justify-between gap-2 sticky top-0 z-30 shadow-[0_2px_12px_-4px_rgba(16,41,77,0.06)]"
      style={{ paddingTop: 'max(0.5rem, env(safe-area-inset-top))' }}
    >
      <div className="flex items-center space-x-2.5 sm:space-x-3 min-w-0">
        <button
          onClick={onToggleCollapse}
          aria-label="Toggle Navigation Menu"
          className="hidden md:inline-flex p-2 rounded-xl text-[#5B6B82] dark:text-[#94A6C2] hover:bg-[#F3F7FF] dark:hover:bg-[#162947] hover:text-[#10294D] dark:hover:text-white transition-colors"
          title="Toggle Navigation Menu"
        >
          <Menu size={20} />
        </button>
        <div
          onClick={() => onNavigate('home')}
          className="md:hidden w-9 h-9 rounded-xl bg-[#F3F7FF] border border-[#E2E8F5] flex items-center justify-center flex-shrink-0 cursor-pointer"
        >
          <BrandLogo size={26} />
        </div>
        <div className="min-w-0">
          <h1 className="text-sm md:text-base font-extrabold text-[#101C32] dark:text-white truncate tracking-tight">
            {getScreenTitle(currentScreen)}
          </h1>
          <p className="text-[10px] text-[#5B6B82] dark:text-[#94A6C2] hidden sm:block truncate">
            {user?.gymName && (resolveVerifiedBadgeRole(user) === 'gym_owner' || (user.role !== 'super_admin' && user.role !== 'individual'))
              ? `${user.gymName} • Powered by Shadow Hunter`
              : 'SHADOW HUNTER FITNESS SYSTEM'}
          </p>
        </div>
      </div>

      {/* Verified Identity & Quick Controls */}
      <div className="flex items-center space-x-1.5 sm:space-x-2.5 flex-shrink-0">
        {user?.shId && (
          <div className="hidden md:flex items-center space-x-1.5 px-2.5 py-1 rounded-xl bg-[#F3F7FF] dark:bg-[#162947] border border-[#E2E8F5] dark:border-[#1E3459] text-xs font-bold text-[#0878F9]">
            <Shield size={13} />
            <span>SH ID: {user.shId}</span>
          </div>
        )}
        {user && (
          <RoleBadge role={resolveVerifiedBadgeRole(user)} size="sm" className="hidden sm:inline-flex" />
        )}

        {/* Theme Toggle Button */}
        <button
          onClick={toggleTheme}
          aria-label="Toggle theme"
          className="p-2 rounded-xl text-[#5B6B82] dark:text-[#94A6C2] hover:bg-[#F3F7FF] dark:hover:bg-[#162947] transition-colors"
          title={`Switch to ${theme === 'dark' ? 'Light' : 'Dark'} Mode`}
        >
          {theme === 'dark' ? (
            <Sun size={18} className="text-amber-400" />
          ) : (
            <Moon size={18} className="text-[#10294D]" />
          )}
        </button>

        {/* Notifications Icon Button */}
        <button
          onClick={() => onNavigate('notifications')}
          aria-label="Notifications"
          className="p-2 rounded-xl text-[#5B6B82] dark:text-[#94A6C2] hover:bg-[#F3F7FF] dark:hover:bg-[#162947] transition-colors relative"
          title="Notification Center"
        >
          <Bell size={18} />
          {unreadCount > 0 && (
            <span className="absolute top-1.5 right-1.5 w-2 h-2 rounded-full bg-[#0878F9]" />
          )}
        </button>

        {/* Avatar Profile Shortcut */}
        <button
          onClick={() => onNavigate('profile')}
          aria-label="Open profile"
          className="flex items-center pl-0.5 group"
        >
          <img
            src={user?.avatarUrl || FITNESS_PHOTOS.defaultAvatar}
            alt="User profile"
            className="w-8 h-8 rounded-full object-cover ring-2 ring-[#0878F9]/30 group-hover:ring-[#0878F9] transition-all"
          />
        </button>
      </div>
    </header>
  );
};
