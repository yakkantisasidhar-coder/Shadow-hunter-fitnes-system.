import React, { useEffect, useState } from 'react';
import {
  ShieldCheck,
  Users,
  Building2,
  CreditCard,
  TrendingUp,
  FileText,
  ArrowRight,
  Key,
  Globe,
  UserPlus,
  Activity,
  Landmark,
  IndianRupee
} from 'lucide-react';
import { api } from '../../services/api';
import { useAuth } from '../../context/AuthContext';
import { RoleBadge } from '../../components/common/RoleBadge';

interface SuperAdminDashboardScreenProps {
  onNavigate: (screen: string) => void;
}

export const SuperAdminDashboardScreen: React.FC<SuperAdminDashboardScreenProps> = ({ onNavigate }) => {
  const { user } = useAuth();
  const [metrics, setMetrics] = useState<any>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    const fetchMetrics = async () => {
      try {
        const res = await api.getAdminMetrics();
        setMetrics(res);
      } catch (err) {
        console.error('Failed to load admin metrics:', err);
      } finally {
        setLoading(false);
      }
    };
    fetchMetrics();
  }, [user]);

  const totalUsers = Number(metrics?.totalUsers ?? 0);
  const activeGyms = Number(metrics?.activeGyms ?? 0);
  const totalRevenueInr = Number(metrics?.totalRevenueInr ?? 0);
  const totalWorkouts = Number(metrics?.totalWorkoutsLogged ?? 0);

  const kpiCards = [
    {
      label: 'Platform Users',
      value: loading ? null : `${totalUsers.toLocaleString('en-IN')}`,
      sub: loading ? '' : 'Registered accounts',
      action: 'Manage Accounts',
      screen: 'admin-users',
      icon: Users,
      iconBg: 'bg-[#0878F9]/12 text-[#0878F9]',
      accent: 'text-[#0878F9]',
      barColor: 'from-[#0878F9] to-[#559BFF]',
      barWidth: totalUsers > 0 ? 'w-[78%]' : 'w-[12%]'
    },
    {
      label: 'Approved Gyms',
      value: loading ? null : `${activeGyms.toLocaleString('en-IN')}`,
      sub: loading ? '' : 'Commercial clubs',
      action: 'Inspect Gyms',
      screen: 'admin-gyms',
      icon: Building2,
      iconBg: 'bg-[#10294D]/10 dark:bg-white/10 text-[#10294D] dark:text-[#7BC0FF]',
      accent: 'text-[#101C32] dark:text-white',
      barColor: 'from-[#10294D] to-[#0878F9]',
      barWidth: activeGyms > 0 ? 'w-[62%]' : 'w-[12%]'
    },
    {
      label: 'Verified Gross Revenue',
      value: loading ? null : `₹${totalRevenueInr.toLocaleString('en-IN')}`,
      sub: loading ? '' : 'INR settled ledger',
      action: 'Revenue Analytics',
      screen: 'admin-analytics',
      icon: IndianRupee,
      iconBg: 'bg-emerald-500/12 text-emerald-600 dark:text-emerald-400',
      accent: 'text-emerald-600 dark:text-emerald-400',
      barColor: 'from-emerald-500 to-teal-400',
      barWidth: totalRevenueInr > 0 ? 'w-[84%]' : 'w-[12%]'
    },
    {
      label: 'Verified Sessions',
      value: loading ? null : `${totalWorkouts.toLocaleString('en-IN')}`,
      sub: loading ? '' : 'Logged workouts',
      action: 'View Telemetry',
      screen: 'admin-audit-logs',
      icon: Activity,
      iconBg: 'bg-sky-500/12 text-sky-600 dark:text-sky-400',
      accent: 'text-[#0878F9] dark:text-sky-400',
      barColor: 'from-sky-500 to-[#0878F9]',
      barWidth: totalWorkouts > 0 ? 'w-[70%]' : 'w-[12%]'
    }
  ];

  const modules = [
    {
      title: 'Gym Access Control',
      desc: 'Grant, audit, suspend, and revoke Gym Owner access with granular permissions across multiple facilities.',
      screen: 'admin-gym-access',
      icon: Key,
      color: 'text-[#0878F9]'
    },
    {
      title: 'Payout Management',
      desc: 'Review encrypted bank details, approve payout eligibility, and audit reconciled gym transfers.',
      screen: 'admin-payouts',
      icon: Landmark,
      color: 'text-amber-600 dark:text-amber-400'
    },
    {
      title: 'User Administration',
      desc: 'Search, review athlete profiles, suspend non-compliant users, and restore account access.',
      screen: 'admin-users',
      icon: Users,
      color: 'text-[#0878F9]'
    },
    {
      title: 'Gym Facility Management',
      desc: 'Review submitted gym applications, approve partnerships, and suspend non-compliant facilities.',
      screen: 'admin-gyms',
      icon: Building2,
      color: 'text-[#10294D] dark:text-[#7BC0FF]'
    },
    {
      title: 'Subscription & Entitlement Centre',
      desc: 'Search gyms by ID or email, manage SaaS plan tiers, adjust limits, and enforce entitlements.',
      screen: 'admin-subscription-centre',
      icon: CreditCard,
      color: 'text-emerald-600 dark:text-emerald-400'
    },
    {
      title: 'Role & RBAC Matrix',
      desc: 'Assign Gym Leader, Moderator, Manager, and Editor roles scoped to individual facilities.',
      screen: 'admin-permissions',
      icon: ShieldCheck,
      color: 'text-emerald-600 dark:text-emerald-400'
    },
    {
      title: 'Platform Analytics',
      desc: 'Examine retention cohorts, subscription revenue curves, and daily active training volumes.',
      screen: 'admin-analytics',
      icon: TrendingUp,
      color: 'text-amber-600 dark:text-amber-400'
    },
    {
      title: 'Immutable Audit Security Logs',
      desc: 'Inspect tamper-evident records of all administrator actions, credential changes, and grants.',
      screen: 'admin-audit-logs',
      icon: FileText,
      color: 'text-rose-600 dark:text-rose-400'
    },
    {
      title: 'Gym Network & Claims',
      desc: 'View platform gyms, review ownership claims, verify requests, and manage ownership transfers.',
      screen: 'admin-gym-network',
      icon: Globe,
      color: 'text-sky-600 dark:text-sky-400'
    },
    {
      title: 'Platform Team Management',
      desc: 'Invite team members, assign platform roles, manage permissions, and view the team audit log.',
      screen: 'admin-team',
      icon: UserPlus,
      color: 'text-cyan-600 dark:text-cyan-400'
    }
  ];

  return (
    <div className="space-y-6 pb-2">
      {/* Premium Hero Banner — Abstract gradients only (zero 3D characters/mascots) */}
      <div
        className="relative overflow-hidden rounded-[28px] p-5 sm:p-7 md:p-8 text-white shadow-[0_20px_50px_-16px_rgba(16,41,77,0.45)] border border-white/15"
        style={{
          background:
            'linear-gradient(135deg, #071226 0%, #10294D 48%, #0878F9 100%)'
        }}
      >
        {/* Subtle abstract light orbs */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -top-16 -right-12 w-56 h-56 rounded-full bg-[#559BFF]/25 blur-3xl"
        />
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -bottom-20 left-1/3 w-64 h-64 rounded-full bg-[#0878F9]/20 blur-3xl"
        />

        <div className="relative z-10 flex flex-col lg:flex-row justify-between lg:items-center gap-5">
          <div className="min-w-0 max-w-2xl">
            <div className="flex flex-wrap items-center gap-2 mb-3">
              <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-white/12 backdrop-blur-md text-[10px] font-bold uppercase tracking-widest border border-white/20">
                <ShieldCheck size={13} className="text-[#7BC0FF]" />
                <span>Platform Master Clearance</span>
              </div>
              <RoleBadge role="super_admin" size="sm" />
            </div>

            <h2 className="text-xl sm:text-2xl md:text-3xl font-black tracking-tight leading-tight">
              Central Super Administrator Control Panel
            </h2>
            <p className="text-xs sm:text-sm text-white/80 mt-2 leading-relaxed max-w-xl">
              Full platform oversight: User accounts, commercial gym facility authorizations, payout approvals, RBAC grants, and security telemetry.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <button
              type="button"
              onClick={() => onNavigate('admin-gym-access')}
              className="sh-press px-4 py-2.5 rounded-2xl bg-white text-[#0878F9] font-extrabold text-xs hover:bg-white/95 transition-all shadow-[0_8px_20px_-6px_rgba(0,0,0,0.28)] flex items-center gap-1.5 whitespace-nowrap"
            >
              <Key size={14} />
              <span>Gym Access Control</span>
            </button>
            <button
              type="button"
              onClick={() => onNavigate('admin-payouts')}
              className="sh-press px-4 py-2.5 rounded-2xl bg-white/15 backdrop-blur-md border border-white/25 text-white font-bold text-xs hover:bg-white/25 transition-all whitespace-nowrap flex items-center gap-1.5"
            >
              <Landmark size={14} />
              <span>Payouts</span>
            </button>
            <button
              type="button"
              onClick={() => onNavigate('admin-permissions')}
              className="sh-press px-4 py-2.5 rounded-2xl bg-white/10 backdrop-blur-md border border-white/15 text-white font-bold text-xs hover:bg-white/20 transition-all whitespace-nowrap flex items-center gap-1.5"
            >
              <ShieldCheck size={14} />
              <span>Role Matrix</span>
            </button>
          </div>
        </div>
      </div>

      {/* Interactive KPI Statistic Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
        {kpiCards.map((kpi) => {
          const Icon = kpi.icon;
          return (
            <button
              key={kpi.label}
              type="button"
              onClick={() => onNavigate(kpi.screen)}
              className="text-left p-4 sm:p-5 rounded-3xl sh-neu-card sh-card-3d sh-press group flex flex-col justify-between gap-3 w-full"
            >
              <div className="flex items-start justify-between gap-2 w-full">
                <span className="text-[10px] sm:text-[11px] uppercase font-bold tracking-wider text-surface-mutedLight dark:text-[#94A6C2] leading-snug">
                  {kpi.label}
                </span>
                <div className={`w-9 h-9 rounded-2xl flex items-center justify-center shrink-0 ${kpi.iconBg}`}>
                  <Icon size={17} />
                </div>
              </div>

              <div>
                {kpi.value === null ? (
                  <div className="h-7 w-20 rounded-lg sh-skeleton" />
                ) : (
                  <span className={`text-xl sm:text-2xl font-black tracking-tight tabular-nums block ${kpi.accent}`}>
                    {kpi.value}
                  </span>
                )}
                <span className="text-[11px] text-surface-mutedLight dark:text-[#94A6C2] block mt-0.5">
                  {kpi.sub || '\u00A0'}
                </span>
              </div>

              {/* Subtle animated progress indicator */}
              <div className="space-y-2 w-full">
                <div className="h-1.5 w-full rounded-full bg-[#E6EEFF] dark:bg-white/10 overflow-hidden">
                  <div
                    className={`sh-progress-fill h-full rounded-full bg-gradient-to-r ${kpi.barColor} ${kpi.barWidth}`}
                  />
                </div>
                <div className="flex items-center justify-between text-[11px] font-bold text-[#0878F9] dark:text-[#7BC0FF]">
                  <span className="truncate">{kpi.action}</span>
                  <ArrowRight size={13} className="shrink-0 group-hover:translate-x-1 transition-transform" />
                </div>
              </div>
            </button>
          );
        })}
      </div>

      {/* Console Modules Section */}
      <div className="space-y-3">
        <div className="flex items-center justify-between px-1">
          <h3 className="text-xs font-black uppercase tracking-wider text-[#5B6B82] dark:text-[#94A6C2]">
            Administration Consoles
          </h3>
          <span className="text-[11px] font-semibold text-[#7C8CA4]">
            {modules.length} Modules
          </span>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3.5 sm:gap-4">
          {modules.map((mod) => {
            const Icon = mod.icon;
            return (
              <button
                key={mod.screen}
                type="button"
                onClick={() => onNavigate(mod.screen)}
                className="text-left p-5 rounded-3xl sh-glass sh-card-3d sh-press cursor-pointer flex flex-col justify-between group w-full"
              >
                <div>
                  <div className={`w-11 h-11 rounded-2xl sh-icon-3d flex items-center justify-center mb-3.5 group-hover:scale-105 transition-transform ${mod.color}`}>
                    <Icon size={21} />
                  </div>
                  <h4 className="text-sm sm:text-base font-black text-textPrimary-light dark:text-textPrimary-dark group-hover:text-primary transition-colors">
                    {mod.title}
                  </h4>
                  <p className="text-xs text-surface-mutedLight dark:text-[#94A6C2] mt-1.5 leading-relaxed">
                    {mod.desc}
                  </p>
                </div>

                <div className="mt-4 pt-3 border-t border-surface-borderLight/70 dark:border-white/10 flex items-center justify-between text-xs font-bold text-[#0878F9] dark:text-[#7BC0FF] w-full">
                  <span>Open Console</span>
                  <ArrowRight size={15} className="group-hover:translate-x-1 transition-transform" />
                </div>
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
};
