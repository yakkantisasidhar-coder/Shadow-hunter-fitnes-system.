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
      iconBg: 'bg-[#2787F5]/12 text-[#2787F5] border border-[#2787F5]/20',
      accent: 'text-[#202124] dark:text-white',
      barColor: 'from-[#2787F5] to-[#5AA4FA]',
      barWidth: totalUsers > 0 ? 'w-[78%]' : 'w-[12%]'
    },
    {
      label: 'Approved Gyms',
      value: loading ? null : `${activeGyms.toLocaleString('en-IN')}`,
      sub: loading ? '' : 'Commercial clubs',
      action: 'Inspect Gyms',
      screen: 'admin-gyms',
      icon: Building2,
      iconBg: 'bg-[#C47A45]/12 text-[#A66B3F] dark:text-[#D6B15E] border border-[#C47A45]/25',
      accent: 'text-[#202124] dark:text-white',
      barColor: 'from-[#A66B3F] to-[#D6B15E]',
      barWidth: activeGyms > 0 ? 'w-[62%]' : 'w-[12%]'
    },
    {
      label: 'Verified Gross Revenue',
      value: loading ? null : `₹${totalRevenueInr.toLocaleString('en-IN')}`,
      sub: loading ? '' : 'INR settled ledger',
      action: 'Revenue Analytics',
      screen: 'admin-analytics',
      icon: IndianRupee,
      iconBg: 'bg-[#16A878]/12 text-[#16A878] border border-[#16A878]/25',
      accent: 'text-[#16A878]',
      barColor: 'from-[#16A878] to-[#3CC596]',
      barWidth: totalRevenueInr > 0 ? 'w-[84%]' : 'w-[12%]'
    },
    {
      label: 'Verified Sessions',
      value: loading ? null : `${totalWorkouts.toLocaleString('en-IN')}`,
      sub: loading ? '' : 'Logged workouts',
      action: 'View Telemetry',
      screen: 'admin-audit-logs',
      icon: Activity,
      iconBg: 'bg-[#D6B15E]/14 text-[#A66B3F] dark:text-[#D6B15E] border border-[#D6B15E]/28',
      accent: 'text-[#202124] dark:text-[#D6B15E]',
      barColor: 'from-[#C47A45] to-[#D6B15E]',
      barWidth: totalWorkouts > 0 ? 'w-[70%]' : 'w-[12%]'
    }
  ];

  const modules = [
    {
      title: 'Gym Access Control',
      desc: 'Grant, audit, suspend, and revoke Gym Owner access with granular permissions across multiple facilities.',
      screen: 'admin-gym-access',
      icon: Key,
      color: 'text-[#C47A45]'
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
      color: 'text-[#C47A45]'
    },
    {
      title: 'Gym Facility Management',
      desc: 'Review submitted gym applications, approve partnerships, and suspend non-compliant facilities.',
      screen: 'admin-gyms',
      icon: Building2,
      color: 'text-[#26292E] dark:text-[#7BC0FF]'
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
      {/* Executive Super Admin Hero — Metallic Charcoal, Dark Chocolate & Champagne Gold */}
      <div
        className="relative overflow-hidden rounded-2xl p-5 sm:p-6 md:p-7 text-white border border-[#D6B15E]/28"
        style={{
          background:
            'linear-gradient(135deg, #1B1D20 0%, #242220 42%, #382820 100%)'
        }}
      >
        {/* Fine metallic top edge rule */}
        <div
          aria-hidden="true"
          className="absolute inset-x-0 top-0 h-[1px]"
          style={{
            background:
              'linear-gradient(90deg, transparent 0%, rgba(214,177,94,0.65) 45%, rgba(196,122,69,0.35) 75%, transparent 100%)'
          }}
        />
        <div className="relative z-10 flex flex-col lg:flex-row justify-between lg:items-center gap-4">
          <div className="min-w-0 max-w-2xl">
            <div className="flex flex-wrap items-center gap-2 mb-2.5">
              <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-[#D6B15E]/15 text-[10px] font-bold uppercase tracking-widest border border-[#D6B15E]/35 text-[#D6B15E]">
                <ShieldCheck size={13} className="text-[#D6B15E]" />
                <span>Platform Master Clearance</span>
              </div>
              <RoleBadge role="super_admin" size="sm" />
            </div>

            <h2 className="sh-page-title text-white">
              Central Super Administrator Control Panel
            </h2>
            <p className="text-xs sm:text-sm text-[#D5D2CE] mt-1.5 leading-relaxed max-w-xl">
              Full platform oversight: User accounts, commercial gym facility authorizations, payout approvals, RBAC grants, and security telemetry.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => onNavigate('admin-gym-access')}
              className="sh-press px-4 py-2 rounded-lg bg-[#D6B15E] text-[#151719] font-bold text-xs hover:bg-[#E0BE71] transition-colors flex items-center gap-1.5 whitespace-nowrap"
            >
              <Key size={14} />
              <span>Gym Access Control</span>
            </button>
            <button
              type="button"
              onClick={() => onNavigate('admin-payouts')}
              className="sh-press px-4 py-2 rounded-lg bg-[#202124]/80 border border-[#A66B3F]/45 text-white font-semibold text-xs hover:bg-[#2C2E33] transition-colors whitespace-nowrap flex items-center gap-1.5"
            >
              <Landmark size={14} className="text-[#D6B15E]" />
              <span>Payouts</span>
            </button>
            <button
              type="button"
              onClick={() => onNavigate('admin-permissions')}
              className="sh-press px-4 py-2 rounded-lg bg-[#202124]/60 border border-white/15 text-[#E5E2DD] font-semibold text-xs hover:bg-[#2C2E33] transition-colors whitespace-nowrap flex items-center gap-1.5"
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
              className="sh-exec-panel sh-press text-left p-4 group flex flex-col justify-between gap-2.5 w-full hover:border-[#D6B15E]/40 transition-colors"
            >
              <div className="flex items-start justify-between gap-2 w-full">
                <span className="font-ui text-[10px] sm:text-[11px] uppercase font-semibold tracking-wider text-[#77736E] dark:text-[#9A9590] leading-snug">
                  {kpi.label}
                </span>
                <div className={`w-8 h-8 rounded-lg flex items-center justify-center shrink-0 ${kpi.iconBg}`}>
                  <Icon size={16} strokeWidth={1.75} />
                </div>
              </div>

              <div>
                {kpi.value === null ? (
                  <div className="h-7 w-20 rounded-md sh-skeleton" />
                ) : (
                  <span className={`font-display text-2xl sm:text-[28px] font-bold tracking-tight tabular-nums leading-tight block ${kpi.accent}`}>
                    {kpi.value}
                  </span>
                )}
                <span className="text-[11px] text-[#77736E] dark:text-[#9A9590] block mt-0.5">
                  {kpi.sub || '\u00A0'}
                </span>
              </div>

              {/* Refined thin progress indicator */}
              <div className="space-y-2 w-full">
                <div className="h-1 w-full rounded-full bg-[#ECE7DF] dark:bg-[#2E3136] overflow-hidden">
                  <div
                    className={`sh-progress-fill h-full rounded-full bg-gradient-to-r ${kpi.barColor} ${kpi.barWidth}`}
                  />
                </div>
                <div className="flex items-center justify-between text-[11px] font-semibold text-[#A66B3F] dark:text-[#D6B15E]">
                  <span className="truncate">{kpi.action}</span>
                  <ArrowRight size={13} strokeWidth={1.85} className="shrink-0 group-hover:translate-x-0.5 transition-transform" />
                </div>
              </div>
            </button>
          );
        })}
      </div>

      {/* Executive Section Divider */}
      <div className="sh-exec-divider" />

      {/* Console Modules Section */}
      <div className="space-y-3">
        <div className="flex items-center justify-between px-0.5">
          <h3 className="font-heading text-xs font-semibold uppercase tracking-[0.14em] text-[#77736E] dark:text-[#B5B0AA]">
            Administration Consoles
          </h3>
          <span className="font-mono text-[11px] font-semibold text-[#A66B3F] dark:text-[#D6B15E]">
            {modules.length} Modules
          </span>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 sm:gap-3.5">
          {modules.map((mod) => {
            const Icon = mod.icon;
            return (
              <button
                key={mod.screen}
                type="button"
                onClick={() => onNavigate(mod.screen)}
                className="sh-exec-panel sh-press text-left p-4 sm:p-5 cursor-pointer flex flex-col justify-between group w-full hover:border-[#D6B15E]/38 transition-colors"
              >
                <div>
                  <div className={`w-10 h-10 rounded-lg sh-icon-3d flex items-center justify-center mb-3 ${mod.color}`}>
                    <Icon size={19} strokeWidth={1.75} />
                  </div>
                  <h4 className="sh-card-title text-[#202124] dark:text-white group-hover:text-[#A66B3F] dark:group-hover:text-[#D6B15E] transition-colors">
                    {mod.title}
                  </h4>
                  <p className="text-xs text-[#77736E] dark:text-[#9A9590] mt-1.5 leading-relaxed">
                    {mod.desc}
                  </p>
                </div>

                <div className="mt-4 pt-3 border-t border-[#E3DDD4] dark:border-[#2E3136] flex items-center justify-between text-xs font-semibold text-[#A66B3F] dark:text-[#D6B15E] w-full">
                  <span>Open Console</span>
                  <ArrowRight size={14} strokeWidth={1.85} className="group-hover:translate-x-0.5 transition-transform" />
                </div>
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
};
