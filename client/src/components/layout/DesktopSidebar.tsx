import React, { useEffect, useState } from 'react';
import { 
  Home, 
  Dumbbell, 
  Library, 
  Flame, 
  History, 
  Apple, 
  CalendarDays, 
  PlusCircle, 
  Sparkles, 
  TrendingUp, 
  Ruler, 
  Camera, 
  Activity, 
  Trophy, 
  Award, 
  Building2, 
  Users, 
  ShieldCheck, 
  CreditCard, 
  Bell, 
  Settings, 
  Lock, 
  LayoutDashboard, 
  FileText,
  UserCheck,
  MessageSquare,
  DollarSign,
  Clock,
  Key,
  Palette,
  Globe,
  UserPlus,
  GraduationCap
} from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { api } from '../../services/api';
import { BrandLogo, FITNESS_PHOTOS } from '../ui/BrandLogo';
import { RoleBadge, resolveVerifiedBadgeRole } from '../common/RoleBadge';

interface DesktopSidebarProps {
  currentScreen: string;
  onNavigate: (screen: string, param?: string) => void;
  collapsed: boolean;
  onToggleCollapse: () => void;
}

export const DesktopSidebar: React.FC<DesktopSidebarProps> = ({
  currentScreen,
  onNavigate,
  collapsed
}) => {
  const { user } = useAuth();
  const hasActiveGymOwnerAccess = Object.values(user?.gymAccess || {}).some(
    (g) => g.status === 'active' && g.role === 'gym_owner'
  );
  const isGymOwner = user?.role === 'gym_owner' || user?.role === 'super_admin' || hasActiveGymOwnerAccess;
  const isSuperAdmin = user?.role === 'super_admin';
  const shouldApplyGymBranding = Boolean(
    user?.gymId && user.role !== 'super_admin' && (user.role !== 'individual' || hasActiveGymOwnerAccess)
  );
  const [gymBrand, setGymBrand] = useState<{ name: string; logoUrl?: string } | null>(null);

  useEffect(() => {
    if (!shouldApplyGymBranding || !user?.gymId) {
      setGymBrand(null);
      return;
    }
    let active = true;
    api.getGymBranding(user.gymId)
      .then((res) => {
        if (!active || !res?.branding) return;
        setGymBrand({
          name: res.branding.gymName || user.gymName || 'Partner Gym',
          logoUrl: res.branding.logoUrl || undefined
        });
      })
      .catch(() => {
        if (active && user.gymName) {
          setGymBrand({ name: user.gymName });
        }
      });
    return () => { active = false; };
  }, [shouldApplyGymBranding, user?.gymId, user?.gymName]);

  const navSections = [
    {
      title: 'TRAINING & FITNESS',
      items: [
        { id: 'home', label: 'Home Dashboard', icon: Home },
        { id: 'workouts', label: 'Workout Hub', icon: Dumbbell },
        { id: 'exercises', label: 'Exercise Library', icon: Library },
        { id: 'programs', label: 'Workout Programs', icon: Flame },
        { id: 'workout-history', label: 'Session History', icon: History }
      ]
    },
    {
      title: 'NUTRITION & MACROS',
      items: [
        { id: 'nutrition', label: 'Nutrition Tracker', icon: Apple },
        { id: 'meal-planner', label: 'Meal Planner', icon: CalendarDays },
        { id: 'food-log', label: 'Log Food', icon: PlusCircle }
      ]
    },
    {
      title: 'AI COACHING',
      items: [
        { id: 'ai-coach', label: 'AI Fitness Coach', icon: Sparkles }
      ]
    },
    {
      title: 'PROGRESS & BODY',
      items: [
        { id: 'progress', label: 'Progress Analytics', icon: TrendingUp },
        { id: 'measurements', label: 'Body Measurements', icon: Ruler },
        { id: 'progress-photos', label: 'Progress Photos', icon: Camera },
        { id: 'body-visualizer', label: 'Body Visualization', icon: Activity }
      ]
    },
    {
      title: 'COMMUNITY & CHALLENGES',
      items: [
        { id: 'challenges', label: 'Fitness Challenges', icon: Trophy },
        { id: 'achievements', label: 'Achievements', icon: Award },
        { id: 'activities', label: 'All Activities', icon: Activity },
        { id: 'leaderboards', label: 'Rankings & Boards', icon: Activity },
        { id: 'gym', label: 'Connected Gym', icon: Building2 },
        { id: 'gym-community', label: 'Trainer & Member Chat', icon: MessageSquare }
      ]
    },
    ...(isGymOwner
      ? [
          {
            title: 'GYM MANAGEMENT',
            items: [
              { id: 'gym-manage', label: 'Gym Portal Hub', icon: Building2 },
              { id: 'gym-members', label: 'Member Roster', icon: Users },
              { id: 'gym-billing', label: 'Monthly Billing & Dues', icon: DollarSign },
              { id: 'gym-payment-management', label: 'Payment Management', icon: CreditCard },
              { id: 'gym-payouts', label: 'Payment & Bank Details', icon: DollarSign },
              { id: 'gym-financials', label: 'Financial Analytics', icon: TrendingUp },
              { id: 'gym-operations', label: 'Facility Operations', icon: Clock },
              { id: 'gym-trainers', label: 'Trainer Staff', icon: UserCheck },
              { id: 'gym-competitions', label: 'Gym Tournaments', icon: Trophy },
              { id: 'gym-pt', label: 'Personal Training', icon: Dumbbell },
              { id: 'gym-branding', label: 'Gym Branding', icon: Palette },
              { id: 'gym-whatsapp', label: 'WhatsApp & Follow-ups', icon: MessageSquare }
            ]
          }
        ]
      : [
          {
            title: 'COMMERCIAL GYM',
            items: [
              { id: 'gym-register', label: 'Register Gym Facility', icon: Building2 }
            ]
          }
        ]),
    ...(user?.subRoles?.includes('trainer') || user?.role === 'gym_owner' || user?.role === 'super_admin'
      ? [{
          title: 'TRAINER',
          items: [
            { id: 'trainer-dashboard', label: 'Trainer Dashboard', icon: GraduationCap }
          ]
        }]
      : []),
    {
      title: 'PLANS & BILLING',
      items: [
        { id: 'subscriptions', label: 'Membership Plans', icon: CreditCard },
        { id: 'payment-history', label: 'Payment Receipts', icon: FileText }
      ]
    },
    ...(isSuperAdmin
      ? [
          {
            title: 'SUPER HOST CONTROL',
            items: [
              { id: 'admin', label: 'Super Host Dashboard', icon: LayoutDashboard },
              { id: 'admin-gym-access', label: 'Gym Access Control', icon: Key },
              { id: 'admin-users', label: 'User Management', icon: Users },
              { id: 'admin-gyms', label: 'Gym Facility Approvals', icon: Building2 },
              { id: 'admin-permissions', label: 'Role & RBAC Matrix', icon: ShieldCheck },
              { id: 'admin-analytics', label: 'Platform Analytics', icon: TrendingUp },
              { id: 'admin-audit-logs', label: 'Audit Security Logs', icon: FileText },
              { id: 'admin-gym-network', label: 'Gym Network & Claims', icon: Globe },
              { id: 'admin-subscription-centre', label: 'Subscription Centre', icon: CreditCard },
              { id: 'admin-payouts', label: 'Payout Management', icon: DollarSign },
              { id: 'admin-team', label: 'My Team', icon: UserPlus }
            ]
          }
        ]
      : []),
    {
      title: 'SETTINGS',
      items: [
        { id: 'notifications', label: 'Notifications', icon: Bell },
        { id: 'settings', label: 'Account Settings', icon: Settings },
        { id: 'privacy-security', label: 'Privacy & Security', icon: Lock }
      ]
    }
  ];

  return (
    <aside
      aria-label="Desktop navigation"
      className={`hidden md:flex flex-col flex-shrink-0 bg-[#FFFEFC] dark:bg-[#1B1D20] border-r border-[#E3DDD4] dark:border-[#2E3136] transition-all duration-300 ${
        collapsed ? 'w-20' : 'w-64'
      }`}
    >
      {/* Brand logo */}
      <div className="h-14 flex items-center px-4 border-b border-[#E3DDD4] dark:border-[#2E3136] justify-between">
        <div
          onClick={() => onNavigate('home')}
          className="flex items-center space-x-2.5 cursor-pointer group min-w-0"
        >
          {gymBrand?.logoUrl ? (
            <img
              src={gymBrand.logoUrl}
              alt={gymBrand.name}
              className="w-9 h-9 rounded-lg object-cover ring-1 ring-[#E3DDD4] dark:ring-[#34383E] flex-shrink-0"
            />
          ) : (
            <div className="w-9 h-9 rounded-lg bg-[#EFEBE4] dark:bg-[#26292E] border border-[#E3DDD4] dark:border-[#34383E] flex items-center justify-center flex-shrink-0">
              <BrandLogo size={26} />
            </div>
          )}
          {!collapsed && (
            <div className="leading-tight overflow-hidden">
              <span className="font-display font-bold text-sm tracking-wide text-[#202124] dark:text-white block truncate">
                {gymBrand?.name ? gymBrand.name.toUpperCase() : 'SHADOW HUNTER'}
              </span>
              <span className="font-ui text-[10px] font-bold text-[#A66B3F] dark:text-[#D6B15E] uppercase tracking-widest block truncate">
                {gymBrand?.name ? 'GYM PORTAL' : 'FITNESS SYSTEM'}
              </span>
            </div>
          )}
        </div>
      </div>

      {/* Nav items list */}
      <div className="flex-1 overflow-y-auto py-4 px-3 space-y-5">
        {navSections.map((sec, idx) => (
          <div key={idx} className="space-y-0.5">
            {!collapsed && (
              <h4 className="px-3 mb-1 text-[10px] font-bold tracking-wider text-[#77736E] uppercase">
                {sec.title}
              </h4>
            )}
            {sec.items.map((item) => {
              const Icon = item.icon;
              const isActive = currentScreen === item.id;
              return (
                <button
                  key={item.id}
                  onClick={() => onNavigate(item.id)}
                  title={collapsed ? item.label : undefined}
                  aria-current={isActive ? 'page' : undefined}
                  style={
                    isActive
                      ? {
                          backgroundColor: 'var(--role-accent-soft)',
                          borderColor: 'var(--role-accent-border)',
                          color: 'var(--role-accent)'
                        }
                      : undefined
                  }
                  className={`sh-press font-ui w-full flex items-center space-x-3 px-3 py-2 rounded-lg text-[13px] border transition-colors duration-150 ${
                    isActive
                      ? 'font-semibold'
                      : 'border-transparent font-medium text-[#57534E] dark:text-[#B5B0AA] hover:text-[#202124] dark:hover:text-white hover:bg-[#F3EFE9] dark:hover:bg-[#25282C]'
                  } ${collapsed ? 'justify-center px-0' : ''}`}
                >
                  <Icon
                    size={16}
                    style={isActive ? { color: 'var(--role-accent)' } : undefined}
                    className={isActive ? '' : 'text-[#77736E] dark:text-[#8E8983]'}
                  />
                  {!collapsed && <span className="truncate">{item.label}</span>}
                </button>
              );
            })}
          </div>
        ))}
      </div>

      {/* User profile compact banner at bottom */}
      <div className="p-3 border-t border-[#E3DDD4] dark:border-[#2E3136] bg-[#F6F4F0] dark:bg-[#151719]">
        <div
          onClick={() => onNavigate('profile')}
          className="flex items-center space-x-3 p-2 rounded-lg hover:bg-[#ECE7DF] dark:hover:bg-[#202124] cursor-pointer transition-colors"
        >
          <img
            src={user?.avatarUrl || FITNESS_PHOTOS.defaultAvatar}
            alt="User avatar"
            className="w-8 h-8 rounded-full object-cover ring-1 ring-[#C47A45]/45 flex-shrink-0"
          />
          {!collapsed && (
            <div className="flex-1 min-w-0">
              <p className="text-xs font-bold text-[#202124] dark:text-white truncate">
                {user?.fullName || 'Fitness Athlete'}
              </p>
              <RoleBadge role={resolveVerifiedBadgeRole(user)} size="sm" className="mt-1" />
            </div>
          )}
        </div>
      </div>
    </aside>
  );
};
