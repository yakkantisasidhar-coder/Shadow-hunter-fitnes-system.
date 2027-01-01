import React, { useEffect, useState } from 'react';
import { Sun, Moon, Bell, Menu, Shield } from 'lucide-react';
import { useTheme } from '../../context/ThemeContext';
import { useAuth } from '../../context/AuthContext';
import { api } from '../../services/api';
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
  unreadCount: unreadCountProp
}) => {
  const { theme, toggleTheme } = useTheme();
  const { user } = useAuth();
  const [liveUnreadCount, setLiveUnreadCount] = useState<number>(0);

  useEffect(() => {
    if (!user?.id) {
      setLiveUnreadCount(0);
      return;
    }
    let active = true;
    const loadUnread = () => {
      api.getNotifications()
        .then((res) => {
          if (!active) return;
          const count =
            typeof res.unreadCount === 'number'
              ? res.unreadCount
              : (res.notifications || []).filter((n: any) => !n.read).length;
          setLiveUnreadCount(count);
        })
        .catch(() => {});
    };
    loadUnread();
    const onUpdated = () => loadUnread();
    window.addEventListener('sh:notifications-updated', onUpdated);
    const interval = window.setInterval(loadUnread, 60000);
    return () => {
      active = false;
      window.removeEventListener('sh:notifications-updated', onUpdated);
      window.clearInterval(interval);
    };
  }, [user?.id]);

  const unreadCount = unreadCountProp !== undefined ? unreadCountProp : liveUnreadCount;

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
      className="min-h-14 sh-glass-nav border-b border-[#E3DDD4] dark:border-[#2E3136] px-3 sm:px-5 py-2 flex items-center justify-between gap-2 sticky top-0 z-30"
      style={{ paddingTop: 'max(0.5rem, env(safe-area-inset-top))' }}
    >
      <div className="flex items-center space-x-2.5 sm:space-x-3 min-w-0">
        <button
          onClick={onToggleCollapse}
          aria-label="Toggle Navigation Menu"
          className="hidden md:inline-flex p-2 rounded-lg text-[#77736E] dark:text-[#9A9590] hover:bg-[#EFEBE4] dark:hover:bg-[#2A2D32] hover:text-[#202124] dark:hover:text-white transition-colors"
          title="Toggle Navigation Menu"
        >
          <Menu size={19} />
        </button>
        <div
          onClick={() => onNavigate('home')}
          className="md:hidden w-8 h-8 rounded-lg bg-[#EFEBE4] dark:bg-[#26292E] border border-[#E3DDD4] dark:border-[#34383E] flex items-center justify-center flex-shrink-0 cursor-pointer"
        >
          <BrandLogo size={24} />
        </div>
        <div className="min-w-0">
          <h1 className="font-display text-sm md:text-[15px] font-bold text-[#202124] dark:text-white truncate tracking-tight">
            {getScreenTitle(currentScreen)}
          </h1>
          <p className="font-ui text-[10px] text-[#77736E] dark:text-[#9A9590] hidden sm:block truncate tracking-wide">
            {user?.gymName && (resolveVerifiedBadgeRole(user) === 'gym_owner' || (user.role !== 'super_admin' && user.role !== 'individual'))
              ? `${user.gymName} • Powered by Shadow Hunter`
              : 'SHADOW HUNTER FITNESS SYSTEM'}
          </p>
        </div>
      </div>

      {/* Verified Identity & Quick Controls */}
      <div className="flex items-center space-x-1.5 sm:space-x-2 flex-shrink-0">
        {user?.shId && (
          <div className="hidden md:flex items-center space-x-1.5 px-2.5 py-1 rounded-lg bg-[#EFEBE4] dark:bg-[#26292E] border border-[#E3DDD4] dark:border-[#34383E] text-xs font-semibold text-[#A66B3F] dark:text-[#D6B15E]">
            <Shield size={13} />
            <span className="sh-id">SH ID: {user.shId}</span>
          </div>
        )}
        {user && (
          <RoleBadge role={resolveVerifiedBadgeRole(user)} size="sm" className="hidden sm:inline-flex" />
        )}

        {/* Theme Toggle Button */}
        <button
          onClick={toggleTheme}
          aria-label="Toggle theme"
          className="p-2 rounded-lg text-[#77736E] dark:text-[#9A9590] hover:bg-[#EFEBE4] dark:hover:bg-[#2A2D32] transition-colors"
          title={`Switch to ${theme === 'dark' ? 'Light' : 'Dark'} Mode`}
        >
          {theme === 'dark' ? (
            <Sun size={18} className="text-[#D6B15E]" />
          ) : (
            <Moon size={18} className="text-[#382820]" />
          )}
        </button>

        {/* Notifications Icon Button */}
        <button
          onClick={() => onNavigate('notifications')}
          aria-label="Notifications"
          className="p-2 rounded-lg text-[#77736E] dark:text-[#9A9590] hover:bg-[#EFEBE4] dark:hover:bg-[#2A2D32] transition-colors relative"
          title="Notification Center"
        >
          <Bell size={18} />
          {unreadCount > 0 && (
            <span className="absolute -top-0.5 -right-0.5 min-w-[16px] h-4 px-1 rounded-full bg-[#C47A45] text-white text-[9px] font-bold flex items-center justify-center leading-none">
              {unreadCount > 99 ? '99+' : unreadCount}
            </span>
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
            className="w-8 h-8 rounded-full object-cover ring-1 ring-[#C47A45]/40 group-hover:ring-[#D6B15E] transition-all"
          />
        </button>
      </div>
    </header>
  );
};
