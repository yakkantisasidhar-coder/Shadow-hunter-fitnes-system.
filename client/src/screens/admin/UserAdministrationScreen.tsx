import React, { useEffect, useState } from 'react';
import { Users, Search, ShieldAlert, ArrowLeft, CheckCircle2, XCircle, Shield } from 'lucide-react';
import { api } from '../../services/api';
import { UserProfile } from '../../types';
import { RoleBadge, resolveVerifiedBadgeRole } from '../../components/common/RoleBadge';
import { GlassSectionHeader } from '../../components/ui/GlassSectionHeader';

interface UserAdministrationScreenProps {
  onNavigate: (screen: string) => void;
}

export const UserAdministrationScreen: React.FC<UserAdministrationScreenProps> = ({ onNavigate }) => {
  const [users, setUsers] = useState<UserProfile[]>([]);
  const [search, setSearch] = useState('');
  const [roleFilter, setRoleFilter] = useState('All');
  const [loading, setLoading] = useState(true);
  const [busyUserId, setBusyUserId] = useState<string | null>(null);
  const [confirmTarget, setConfirmTarget] = useState<UserProfile | null>(null);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  const fetchUsers = async () => {
    try {
      const res = await api.getAdminUsers({
        search: search || undefined,
        role: roleFilter !== 'All' ? roleFilter : undefined
      });
      setUsers(res.users || []);
    } catch (err: any) {
      console.error('Failed to load users:', err);
      setFeedback({ type: 'error', text: err?.message || 'Failed to load user directory.' });
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchUsers();
  }, [search, roleFilter]);

  const handleConfirmSuspendToggle = async () => {
    if (!confirmTarget) return;
    const targetId = confirmTarget.id;
    const nextSuspend = !confirmTarget.isSuspended;
    setBusyUserId(targetId);
    setFeedback(null);
    try {
      await api.suspendUser(targetId, nextSuspend);
      setFeedback({
        type: 'success',
        text: nextSuspend
          ? `Suspended account for ${confirmTarget.email}. Active sessions have been revoked.`
          : `Restored account access for ${confirmTarget.email}.`
      });
      setConfirmTarget(null);
      await fetchUsers();
      window.dispatchEvent(new Event('sh:notifications-updated'));
    } catch (err: any) {
      setFeedback({ type: 'error', text: err?.message || 'Failed to update account status.' });
    } finally {
      setBusyUserId(null);
    }
  };

  return (
    <div className="space-y-6">
      {/* Glassmorphism Admin Header */}
      <GlassSectionHeader
        eyebrow="Super Admin Console"
        title="User Administration & Moderation"
        subtitle="Search all registered platform athletes, gym leaders, and super administrators."
        variant="admin"
        actions={
          <button
            onClick={() => onNavigate('admin')}
            className="flex items-center space-x-1.5 px-3.5 py-2 rounded-[14px] border border-white/15 bg-white/10 text-xs font-semibold text-white hover:bg-white/15 transition-colors"
          >
            <ArrowLeft size={14} />
            <span>Dashboard</span>
          </button>
        }
      />

      {/* Search & Filter Controls */}
      <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5">
        <div className="relative flex-1 sm:min-w-[240px]">
          <Search className="absolute left-3.5 top-3 text-[#77736E] dark:text-[#9A9590]" size={15} strokeWidth={1.75} />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search user name, email, or SH ID..."
            className="w-full pl-10 pr-4 py-2.5 rounded-[14px] bg-[#FFFEFC] dark:bg-[#1C1E21] border border-[#E3DDD4] dark:border-[#34383E] text-xs focus:outline-none focus:ring-1 focus:ring-[#D6B15E] focus:border-[#D6B15E]"
          />
        </div>

        <select
          value={roleFilter}
          onChange={(e) => setRoleFilter(e.target.value)}
          className="px-3.5 py-2.5 rounded-[14px] bg-[#FFFEFC] dark:bg-[#1C1E21] border border-[#E3DDD4] dark:border-[#34383E] text-xs font-semibold"
        >
          <option value="All">All Roles</option>
          <option value="individual">Individual</option>
          <option value="gym_member">Gym Member</option>
          <option value="gym_owner">Gym Owner</option>
          <option value="super_admin">Super Admin</option>
        </select>
      </div>

      <div className="sh-exec-divider" />

      {feedback && (
        <div
          className={`p-3 rounded-xl text-xs font-semibold border ${
            feedback.type === 'success'
              ? 'bg-[#16A878]/10 text-[#16A878] border-[#16A878]/30'
              : 'bg-[#F07862]/10 text-[#F07862] border-[#F07862]/30'
          }`}
        >
          {feedback.text}
        </div>
      )}

      {/* Users Directory — Mobile Cards (zero clipping) + Desktop Table */}
      {loading ? (
        <div className="sh-exec-panel rounded-[20px] p-8 text-center text-xs text-[#77736E] dark:text-[#9A9590]">
          Loading user directory...
        </div>
      ) : (
        <>
          {/* Mobile Cards */}
          <div className="md:hidden space-y-3">
            {users.map((u) => (
              <div key={u.id} className="sh-exec-panel rounded-[20px] p-4 space-y-3">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="font-bold text-sm text-[#202124] dark:text-white truncate">
                      {u.fullName}
                    </div>
                    <div className="text-[11px] text-[#77736E] dark:text-[#9A9590] truncate">
                      {u.email}
                    </div>
                    {u.shId && (
                      <div className="sh-id text-[10px] text-[#A66B3F] dark:text-[#D6B15E] mt-0.5">
                        SH ID: {u.shId}
                      </div>
                    )}
                  </div>
                  {u.isSuspended ? (
                    <span className="shrink-0 px-2 py-0.5 rounded-full text-[10px] font-bold bg-[#F07862]/15 text-[#F07862] border border-[#F07862]/30">
                      Suspended
                    </span>
                  ) : (
                    <span className="shrink-0 px-2 py-0.5 rounded-full text-[10px] font-bold bg-[#16A878]/15 text-[#16A878] border border-[#16A878]/30">
                      Active
                    </span>
                  )}
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-[#E3DDD4] dark:border-[#2E3136]">
                  <div className="flex flex-wrap items-center gap-2">
                    <RoleBadge role={resolveVerifiedBadgeRole(u)} size="sm" />
                    <span className="text-[10px] font-bold uppercase text-[#A66B3F] dark:text-[#D6B15E]">
                      {u.subscriptionTier}
                    </span>
                  </div>
                  {u.role !== 'super_admin' && (
                    <button
                      type="button"
                      disabled={busyUserId === u.id}
                      onClick={() => setConfirmTarget(u)}
                      className={`sh-press px-3 py-1.5 rounded-[12px] text-[11px] font-semibold transition-colors disabled:opacity-50 ${
                        u.isSuspended
                          ? 'bg-[#16A878]/12 text-[#16A878] border border-[#16A878]/30'
                          : 'bg-[#F07862]/12 text-[#F07862] border border-[#F07862]/30'
                      }`}
                    >
                      {busyUserId === u.id ? 'Updating...' : u.isSuspended ? 'Restore Access' : 'Suspend Account'}
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>

          {/* Desktop Table */}
          <div className="hidden md:block sh-exec-panel rounded-[20px] overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="sh-exec-table-head font-ui font-semibold uppercase tracking-wider text-[10px]">
                    <th className="py-3 px-4">User</th>
                    <th className="py-3 px-4">Role Clearance</th>
                    <th className="py-3 px-4">Facility Scope</th>
                    <th className="py-3 px-4">Subscription</th>
                    <th className="py-3 px-4 text-center">Account Status</th>
                    <th className="py-3 px-4 text-right">Moderation Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#E3DDD4] dark:divide-[#2E3136]">
                  {users.map((u) => (
                    <tr key={u.id} className="hover:bg-black/5 dark:hover:bg-white/5 transition-colors">
                      <td className="py-3.5 px-4">
                        <div className="font-bold text-textPrimary-light dark:text-textPrimary-dark">
                          {u.fullName}
                        </div>
                        <span className="text-[11px] text-surface-mutedLight dark:text-[#9A9590]">
                          {u.email}
                        </span>
                      </td>
                      <td className="py-3.5 px-4 font-bold">
                        <RoleBadge role={resolveVerifiedBadgeRole(u)} size="sm" />
                      </td>
                      <td className="py-3.5 px-4 text-surface-mutedLight dark:text-[#9A9590] font-medium">
                        {u.gymName || 'Global Platform'}
                      </td>
                      <td className="py-3.5 px-4 uppercase font-bold text-primary dark:text-primary-light">
                        {u.subscriptionTier}
                      </td>
                      <td className="py-3.5 px-4 text-center">
                        {u.isSuspended ? (
                          <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-[#F07862]/15 text-[#F07862]">
                            Suspended
                          </span>
                        ) : (
                          <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-[#16A878]/15 text-[#16A878]">
                            Active
                          </span>
                        )}
                      </td>
                      <td className="py-3.5 px-4 text-right">
                        {u.role !== 'super_admin' && (
                          <button
                            type="button"
                            disabled={busyUserId === u.id}
                            onClick={() => setConfirmTarget(u)}
                            className={`sh-press px-3 py-1 rounded-[12px] text-xs font-semibold transition-colors disabled:opacity-50 ${
                              u.isSuspended
                                ? 'bg-[#16A878]/12 text-[#16A878] border border-[#16A878]/30 hover:bg-[#16A878]/20'
                                : 'bg-[#F07862]/12 text-[#F07862] border border-[#F07862]/30 hover:bg-[#F07862]/20'
                            }`}
                          >
                            {busyUserId === u.id ? 'Updating...' : u.isSuspended ? 'Restore Access' : 'Suspend Account'}
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}

      {/* Confirmation Modal */}
      {confirmTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
          <div className="sh-exec-panel w-full max-w-md p-5 space-y-4">
            <div className="flex items-start gap-3">
              <div className={`w-9 h-9 rounded-lg flex items-center justify-center shrink-0 ${
                confirmTarget.isSuspended
                  ? 'bg-[#16A878]/15 text-[#16A878]'
                  : 'bg-[#F07862]/15 text-[#F07862]'
              }`}>
                <ShieldAlert size={18} />
              </div>
              <div className="min-w-0">
                <h3 className="font-heading text-sm font-bold text-[#202124] dark:text-white">
                  {confirmTarget.isSuspended ? 'Restore Account Access?' : 'Suspend User Account?'}
                </h3>
                <p className="text-xs text-[#77736E] dark:text-[#9A9590] mt-1">
                  {confirmTarget.isSuspended
                    ? 'This user will regain access to permitted application features.'
                    : 'This will immediately revoke active sessions and block access to protected features until restored.'}
                </p>
              </div>
            </div>

            <div className="p-3 rounded-lg bg-[#F5F2EC] dark:bg-[#181A1D] border border-[#E3DDD4] dark:border-[#2E3136] text-xs space-y-1">
              <p className="font-bold text-[#202124] dark:text-white">{confirmTarget.fullName}</p>
              <p className="text-[#77736E] dark:text-[#9A9590]">{confirmTarget.email}</p>
              {confirmTarget.shId && (
                <p className="sh-id text-[11px] text-[#A66B3F] dark:text-[#D6B15E]">SH ID: {confirmTarget.shId}</p>
              )}
            </div>

            <div className="flex justify-end gap-2">
              <button
                type="button"
                disabled={busyUserId === confirmTarget.id}
                onClick={() => setConfirmTarget(null)}
                className="px-3.5 py-2 rounded-lg border border-[#E3DDD4] dark:border-[#34383E] text-xs font-semibold hover:bg-black/5 dark:hover:bg-white/5"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={busyUserId === confirmTarget.id}
                onClick={handleConfirmSuspendToggle}
                className={`sh-press px-4 py-2 rounded-lg text-white text-xs font-semibold disabled:opacity-50 ${
                  confirmTarget.isSuspended
                    ? 'bg-[#16A878] hover:bg-[#139168]'
                    : 'bg-[#F07862] hover:bg-[#DF6650]'
                }`}
              >
                {busyUserId === confirmTarget.id
                  ? 'Processing...'
                  : confirmTarget.isSuspended
                  ? 'Confirm Restore'
                  : 'Confirm Suspend'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
