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
      className="md:hidden fixed left-0 right-0 bottom-0 z-40 bg-[#FFFEFC] dark:bg-[#1B1D20] border-t border-[#E3DDD4] dark:border-[#2E3136]"
      style={{ paddingBottom: 'max(0.35rem, env(safe-area-inset-bottom))' }}
    >
      <nav
        aria-label="Primary mobile navigation"
        className="mx-auto w-full max-w-lg px-2 py-1"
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
                style={
                  isActive
                    ? {
                        color: 'var(--role-accent)',
                        backgroundColor: 'var(--role-accent-soft)'
                      }
                    : undefined
                }
                className={`sh-press relative flex-1 min-w-0 flex flex-col items-center justify-center min-h-[48px] py-1.5 px-1 rounded-lg transition-colors duration-150 ${
                  isActive
                    ? 'font-bold'
                    : 'text-[#77736E] dark:text-[#9A9590] hover:text-[#202124] dark:hover:text-white'
                }`}
              >
                <Icon
                  size={18}
                  strokeWidth={isActive ? 2.3 : 1.85}
                />
                <span
                  className={`font-ui text-[10px] mt-1 tracking-tight leading-none truncate max-w-full ${
                    isActive ? 'font-bold' : 'font-medium'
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
