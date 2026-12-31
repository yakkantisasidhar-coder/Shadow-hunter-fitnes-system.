import React from 'react';
import { Crown, ShieldCheck, Dumbbell, UserCheck, User } from 'lucide-react';
import { UserProfile } from '../../types';

export type VerifiedBadgeRole = 'super_admin' | 'gym_owner' | 'trainer' | 'gym_member' | 'individual';

interface RoleBadgeProps {
  role?: VerifiedBadgeRole | string | null;
  size?: 'sm' | 'md' | 'lg';
  className?: string;
}

/**
 * Resolves the authoritative display badge role from a UserProfile.
 * Prefers server-computed `verifiedBadgeRole` and active `gymAccess` records.
 * Display-only: never grants authorization or permissions.
 */
export function resolveVerifiedBadgeRole(
  user?: Pick<UserProfile, 'verifiedBadgeRole' | 'role' | 'subRoles' | 'gymAccess' | 'gymId'> | null
): VerifiedBadgeRole {
  if (!user) return 'individual';

  const valid: VerifiedBadgeRole[] = ['super_admin', 'gym_owner', 'trainer', 'gym_member', 'individual'];
  if (user.verifiedBadgeRole && valid.includes(user.verifiedBadgeRole)) {
    return user.verifiedBadgeRole;
  }

  if (user.role === 'super_admin') return 'super_admin';

  const activeAccess = Object.values(user.gymAccess || {}).filter((g) => g.status === 'active');
  if (user.role === 'gym_owner' || activeAccess.some((g) => g.role === 'gym_owner')) {
    return 'gym_owner';
  }
  if (
    activeAccess.some((g) => g.role === 'gym_trainer' || (g.role as string) === 'trainer') ||
    user.subRoles?.includes('trainer')
  ) {
    return 'trainer';
  }
  if (user.role === 'gym_member' || Boolean(user.gymId)) {
    return 'gym_member';
  }
  return 'individual';
}

export const RoleBadge: React.FC<RoleBadgeProps> = ({ role, size = 'md', className = '' }) => {
  const normalized = (role || 'individual').toLowerCase() as VerifiedBadgeRole;

  const sizeClasses =
    size === 'sm'
      ? 'font-ui px-2 py-0.5 text-[9px] gap-1'
      : size === 'lg'
      ? 'font-ui px-3.5 py-1.5 text-xs gap-1.5'
      : 'font-ui px-2.5 py-1 text-[10px] gap-1.5';

  const iconSize = size === 'sm' ? 11 : size === 'lg' ? 15 : 13;

  if (normalized === 'super_admin') {
    return (
      <span
        className={`inline-flex items-center rounded-full font-black uppercase tracking-wider border border-[#D6B15E]/65 bg-gradient-to-r from-[#091426] via-[#152238] to-[#091426] text-[#D6B15E] shadow-[0_0_14px_rgba(214,177,94,0.28)] whitespace-nowrap ${sizeClasses} ${className}`}
      >
        <ShieldCheck size={iconSize} className="text-[#D6B15E] shrink-0" />
        <span>Super Admin</span>
      </span>
    );
  }

  if (normalized === 'gym_owner') {
    return (
      <span
        className={`inline-flex items-center rounded-full font-black uppercase tracking-wider border border-[#D6B15E]/75 bg-gradient-to-r from-[#155EEF] via-[#10294D] to-[#9E7C2F] text-[#E5EAF2] shadow-[0_2px_14px_rgba(21,94,239,0.40),0_0_10px_rgba(214,177,94,0.32)] whitespace-nowrap ${sizeClasses} ${className}`}
      >
        <Crown size={iconSize} className="text-[#D6B15E] fill-[#D6B15E]/30 shrink-0" />
        <span>Gym Owner</span>
      </span>
    );
  }

  if (normalized === 'trainer') {
    return (
      <span
        className={`inline-flex items-center rounded-full font-extrabold uppercase tracking-wider border border-[#C5D0DF]/45 bg-gradient-to-r from-[#0878F9] to-[#155EEF] text-[#E5EAF2] shadow-[0_2px_12px_rgba(8,120,249,0.35)] whitespace-nowrap ${sizeClasses} ${className}`}
      >
        <Dumbbell size={iconSize} className="text-[#C5D0DF] shrink-0" />
        <span>Trainer</span>
      </span>
    );
  }

  if (normalized === 'gym_member') {
    return (
      <span
        className={`inline-flex items-center rounded-full font-bold uppercase tracking-wider border border-[#C5D0DF]/30 bg-[#10294D] text-[#E5EAF2] whitespace-nowrap ${sizeClasses} ${className}`}
      >
        <UserCheck size={iconSize} className="text-[#C5D0DF] shrink-0" />
        <span>Gym Member</span>
      </span>
    );
  }

  return (
    <span
      className={`inline-flex items-center rounded-full font-bold uppercase tracking-wider border border-[#0878F9]/35 bg-[#152238] text-[#C5D0DF] whitespace-nowrap ${sizeClasses} ${className}`}
    >
      <User size={iconSize} className="text-[#0878F9] shrink-0" />
      <span>Individual</span>
    </span>
  );
};
