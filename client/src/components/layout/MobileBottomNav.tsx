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
    <nav
      aria-label="Primary mobile navigation"
      className="md:hidden fixed bottom-0 left-0 right-0 z-40 sh-glass-nav border-t border-white/80 dark:border-white/10 px-2 pt-1.5 safe-area-pb"
    >
      <div className="flex items-center justify-around gap-0.5 w-full max-w-lg mx-auto">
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
              className={`sh-press flex-1 min-w-0 max-w-[84px] flex flex-col items-center justify-center min-h-[48px] py-1 px-1 rounded-xl transition-all duration-150 ${
                isActive
                  ? 'text-[#0878F9] font-bold'
                  : 'text-[#5B6B82] dark:text-[#94A6C2] hover:text-[#10294D] dark:hover:text-white'
              }`}
            >
              <div
                className={`p-1.5 rounded-xl transition-all duration-150 ${
                  isActive ? 'bg-[#0878F9]/10 text-[#0878F9]' : ''
                }`}
              >
                <Icon size={20} strokeWidth={isActive ? 2.4 : 1.9} />
              </div>
              <span className="text-[10px] mt-0.5 tracking-tight leading-none truncate max-w-full">{item.label}</span>
            </button>
          );
        })}
      </div>
    </nav>
  );
};
