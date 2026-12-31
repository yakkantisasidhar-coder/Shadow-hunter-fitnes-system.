import React from 'react';
import {
  Home,
  Dumbbell,
  TrendingUp,
  User,
  Users,
  Building2,
  CreditCard,
  LayoutDashboard,
  GraduationCap,
  UserCheck
} from 'lucide-react';
import { useAuth } from '../../context/AuthContext';

interface MobileBottomNavProps {
  currentScreen: string;
  onNavigate: (screen: string) => void;
}

export const MobileBottomNav: React.FC<MobileBottomNavProps> = ({ currentScreen, onNavigate }) => {
  const { user } = useAuth();
  const role = user?.role;
  const isTrainer = user?.subRoles?.includes('trainer');
  const hasGymOwnerAccess =
    role === 'gym_owner' ||
    Object.values(user?.gymAccess || {}).some((g) => g.status === 'active' && g.role === 'gym_owner');

  const items =
    role === 'super_admin'
      ? [
          { id: 'admin', label: 'Admin', icon: LayoutDashboard },
          { id: 'admin-users', label: 'Users', icon: Users },
          { id: 'admin-gyms', label: 'Gyms', icon: Building2 },
          { id: 'subscriptions', label: 'Plans', icon: CreditCard },
          { id: 'profile', label: 'Profile', icon: User }
        ]
      : hasGymOwnerAccess
      ? [
          { id: 'gym-manage', label: 'Gym', icon: Building2 },
          { id: 'gym-members', label: 'Members', icon: Users },
          { id: 'gym-billing', label: 'Billing', icon: CreditCard },
          { id: 'gym-trainers', label: 'Trainers', icon: UserCheck },
          { id: 'profile', label: 'Profile', icon: User }
        ]
      : isTrainer
      ? [
          { id: 'home', label: 'Home', icon: Home },
          { id: 'trainer-dashboard', label: 'Coach', icon: GraduationCap },
          { id: 'workouts', label: 'Workouts', icon: Dumbbell },
          { id: 'progress', label: 'Progress', icon: TrendingUp },
          { id: 'profile', label: 'Profile', icon: User }
        ]
      : [
          { id: 'home', label: 'Home', icon: Home },
          { id: 'workouts', label: 'Workouts', icon: Dumbbell },
          { id: 'progress', label: 'Progress', icon: TrendingUp },
          { id: 'profile', label: 'Profile', icon: User }
        ];

  return (
    <div
      className="md:hidden fixed left-0 right-0 bottom-0 z-40 px-3 pointer-events-none"
      style={{ paddingBottom: 'max(0.65rem, env(safe-area-inset-bottom))' }}
    >
      <nav
        aria-label="Primary mobile navigation"
        className="pointer-events-auto mx-auto w-full max-w-md rounded-[26px] sh-glass-nav border border-white/85 dark:border-white/15 px-2 py-1.5 shadow-[0_14px_38px_-10px_rgba(16,41,77,0.22),0_2px_10px_rgba(8,120,249,0.10)]"
      >
        <div className="flex items-center justify-between gap-1">
          {items.map((item) => {
            const Icon = item.icon;
            const isActive = currentScreen === item.id;
            return (
              <button
                key={item.id}
                type="button"
                aria-label={item.label}
                aria-current={isActive ? 'page' : undefined}
                onClick={() => onNavigate(item.id)}
                className={`sh-press relative flex-1 min-w-0 flex flex-col items-center justify-center min-h-[52px] py-1.5 px-1 rounded-[20px] transition-all duration-200 ${
                  isActive
                    ? 'bg-gradient-to-b from-[#0878F9] to-[#0666D6] text-white shadow-[0_6px_18px_-4px_rgba(8,120,249,0.58),inset_0_1px_0_rgba(255,255,255,0.35)] -translate-y-0.5'
                    : 'text-[#5B6B82] dark:text-[#94A6C2] hover:text-[#10294D] dark:hover:text-white hover:bg-[#0878F9]/5'
                }`}
              >
                <Icon
                  size={19}
                  strokeWidth={isActive ? 2.4 : 1.9}
                  className={`transition-transform duration-200 ${isActive ? 'scale-105' : ''}`}
                />
                <span
                  className={`font-ui text-[10px] mt-1 tracking-tight leading-none truncate max-w-full ${
                    isActive ? 'font-bold text-white' : 'font-semibold'
                  }`}
                >
                  {item.label}
                </span>
              </button>
            );
          })}
        </div>
      </nav>
    </div>
  );
};
