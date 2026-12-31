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
        className={`inline-flex items-center rounded-md font-bold uppercase tracking-wider border border-[#D6B15E]/50 bg-[#382820] text-[#D6B15E] whitespace-nowrap ${sizeClasses} ${className}`}
      >
        <ShieldCheck size={iconSize} className="text-[#D6B15E] shrink-0" />
        <span>Super Admin</span>
      </span>
    );
  }

  if (normalized === 'gym_owner') {
    return (
      <span
        className={`inline-flex items-center rounded-md font-bold uppercase tracking-wider border border-[#C47A45]/55 bg-gradient-to-r from-[#382820] to-[#1D2F2A] text-[#F4D9B0] whitespace-nowrap ${sizeClasses} ${className}`}
      >
        <Crown size={iconSize} className="text-[#16A878] shrink-0" />
        <span>Gym Owner</span>
      </span>
    );
  }

  if (normalized === 'trainer') {
    return (
      <span
        className={`inline-flex items-center rounded-md font-bold uppercase tracking-wider border border-[#2787F5]/45 bg-[#1B2533] text-[#7BB8FF] whitespace-nowrap ${sizeClasses} ${className}`}
      >
        <Dumbbell size={iconSize} className="text-[#8055D9] shrink-0" />
        <span>Trainer</span>
      </span>
    );
  }

  if (normalized === 'gym_member') {
    return (
      <span
        className={`inline-flex items-center rounded-md font-bold uppercase tracking-wider border border-[#16A878]/45 bg-[#162924] text-[#5ED8AD] whitespace-nowrap ${sizeClasses} ${className}`}
      >
        <UserCheck size={iconSize} className="text-[#2787F5] shrink-0" />
        <span>Gym Member</span>
      </span>
    );
  }

  return (
    <span
      className={`inline-flex items-center rounded-md font-bold uppercase tracking-wider border border-[#8055D9]/45 bg-[#251E33] text-[#C8B2F5] whitespace-nowrap ${sizeClasses} ${className}`}
    >
      <User size={iconSize} className="text-[#F07862] shrink-0" />
      <span>Individual</span>
    </span>
  );
};
