import React from 'react';
import {
  Home,
  Dumbbell,
  TrendingUp,
  UserRound,
  UsersRound,
  Landmark,
  Crown,
  CreditCard,
  LayoutGrid,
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
          { id: 'admin', label: 'Admin', icon: LayoutGrid },
          { id: 'admin-users', label: 'Users', icon: UsersRound },
          { id: 'admin-gyms', label: 'Gyms', icon: Landmark },
          { id: 'subscriptions', label: 'Plans', icon: Crown },
          { id: 'profile', label: 'Profile', icon: UserRound }
        ]
      : hasGymOwnerAccess
      ? [
          { id: 'gym-manage', label: 'Gym', icon: Landmark },
          { id: 'gym-members', label: 'Members', icon: UsersRound },
          { id: 'gym-billing', label: 'Billing', icon: CreditCard },
          { id: 'gym-trainers', label: 'Trainers', icon: UserCheck },
          { id: 'profile', label: 'Profile', icon: UserRound }
        ]
      : isTrainer
      ? [
          { id: 'home', label: 'Home', icon: Home },
          { id: 'trainer-dashboard', label: 'Coach', icon: GraduationCap },
          { id: 'workouts', label: 'Workouts', icon: Dumbbell },
          { id: 'progress', label: 'Progress', icon: TrendingUp },
          { id: 'profile', label: 'Profile', icon: UserRound }
        ]
      : [
          { id: 'home', label: 'Home', icon: Home },
          { id: 'workouts', label: 'Workouts', icon: Dumbbell },
          { id: 'progress', label: 'Progress', icon: TrendingUp },
          { id: 'profile', label: 'Profile', icon: UserRound }
        ];

  return (
    <div
      className="md:hidden fixed left-0 right-0 bottom-0 z-40 px-2.5 pt-1 pointer-events-none"
      style={{ paddingBottom: 'max(0.5rem, env(safe-area-inset-bottom))' }}
    >
      <nav
        aria-label="Primary mobile navigation"
        className="sh-bottom-nav pointer-events-auto mx-auto w-full max-w-md rounded-2xl px-1.5 py-1.5 transition-colors duration-200"
      >
        <div className="flex items-center justify-between gap-1">
          {items.map((item) => {
            const Icon = item.icon;
            const isActive = currentScreen === item.id;
            const isAdminEntry = item.id === 'admin' && role === 'super_admin';
            return (
              <button
                key={item.id}
                type="button"
                aria-label={item.label}
                aria-current={isActive ? 'page' : undefined}
                onClick={() => onNavigate(item.id)}
                className={`relative flex-1 min-w-0 flex flex-col items-center justify-center min-h-[50px] py-1.5 px-1 rounded-xl transition-all duration-200 active:scale-[0.96] ${
                  isAdminEntry
                    ? isActive
                      ? 'sh-bottom-nav-admin-active font-bold'
                      : 'sh-bottom-nav-admin font-semibold opacity-95 hover:opacity-100'
                    : isActive
                    ? 'sh-bottom-nav-item-active font-bold'
                    : 'text-[#5C5852] dark:text-[#9A9590] hover:text-[#202124] dark:hover:text-[#E5E2DD] hover:bg-black/[0.03] dark:hover:bg-white/[0.04]'
                }`}
              >
                {/* Refined Champagne Gold / Bronze top indicator */}
                <span
                  aria-hidden="true"
                  className={`absolute top-0 left-1/2 -translate-x-1/2 h-[2px] rounded-full bg-gradient-to-r from-[#A66B3F] via-[#D6B15E] to-[#A66B3F] transition-all duration-200 ${
                    isActive ? 'w-6 opacity-100' : 'w-0 opacity-0'
                  }`}
                />
                <Icon
                  size={19}
                  strokeWidth={isActive ? 2.1 : 1.65}
                  className={`transition-transform duration-200 ${
                    isAdminEntry
                      ? 'text-[#D6B15E] ' + (isActive ? 'scale-105' : '')
                      : isActive
                      ? 'scale-105 text-[#8C562E] dark:text-[#D6B15E]'
                      : ''
                  }`}
                />
                <span
                  className={`font-ui text-[10px] mt-1 tracking-wide leading-none truncate max-w-full transition-colors duration-200 ${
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
