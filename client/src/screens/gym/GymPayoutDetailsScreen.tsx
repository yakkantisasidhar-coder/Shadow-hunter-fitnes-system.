import React, { useEffect, useState } from 'react';
import {
  ArrowLeft,
  Landmark,
  ShieldCheck,
  AlertCircle,
  CheckCircle2,
  Clock,
  Info,
  Edit3
} from 'lucide-react';
import { api } from '../../services/api';
import { useAuth } from '../../context/AuthContext';

interface GymPayoutDetailsScreenProps {
  onNavigate: (screen: string) => void;
}

const STATUS_BADGE: Record<string, { label: string; cls: string }> = {
  approved: { label: 'Verified & Approved', cls: 'bg-emerald-500/10 text-emerald-600 border-emerald-500/20' },
  pending_review: { label: 'Pending Review', cls: 'bg-amber-500/10 text-amber-600 border-amber-500/20' },
  correction_required: { label: 'Correction Required', cls: 'bg-orange-500/10 text-orange-600 border-orange-500/20' },
  rejected: { label: 'Rejected', cls: 'bg-rose-500/10 text-rose-600 border-rose-500/20' },
  suspended: { label: 'Suspended', cls: 'bg-rose-500/15 text-rose-700 border-rose-500/30' }
};

export const GymPayoutDetailsScreen: React.FC<GymPayoutDetailsScreenProps> = ({ onNavigate }) => {
  const { user } = useAuth();
  const gymId =
    user?.gymId ||
    Object.values(user?.gymAccess || {}).find((g) => g.status === 'active' && g.role === 'gym_owner')?.gymId ||
    Object.values(user?.gymAccess || {}).find((g) => g.status === 'active')?.gymId ||
    '';

  const [dashboard, setDashboard] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  const [form, setForm] = useState({
    accountHolderName: '',
    accountNumber: '',
    confirmAccountNumber: '',
    ifscCode: '',
    bankName: '',
    branchName: '',
    upiId: ''
  });

  const loadDashboard = async () => {
    if (!gymId) {
      setLoading(false);
      return;
    }
    try {
      setLoading(true);
      const res = await api.getGymPayoutDashboard(gymId);
      setDashboard(res);
      if (!res.account) {
        setEditing(true);
      } else {
        setForm({
          accountHolderName: res.account.accountHolderName || '',
          accountNumber: '',
          confirmAccountNumber: '',
          ifscCode: res.account.ifscCode || '',
          bankName: res.account.bankName || '',
          branchName: res.account.branchName || '',
          upiId: res.account.upiId || ''
        });
      }
    } catch (err: any) {
      setMsg({ type: 'error', text: err?.message || 'Unable to load payout dashboard.' });
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadDashboard();
  }, [gymId]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!gymId) return;
    if (form.accountNumber !== form.confirmAccountNumber) {
      setMsg({ type: 'error', text: 'Bank account number and confirmation do not match.' });
      return;
    }
    setSaving(true);
    setMsg(null);
    try {
      const res = await api.saveGymPayoutAccount(gymId, form);
      setMsg({ type: 'success', text: res.message || 'Bank details saved securely.' });
      setEditing(false);
      setForm((prev) => ({ ...prev, accountNumber: '', confirmAccountNumber: '' }));
      await loadDashboard();
    } catch (err: any) {
      setMsg({ type: 'error', text: err?.message || 'Failed to save bank details.' });
    } finally {
      setSaving(false);
    }
  };

  if (!gymId) {
    return (
      <div className="space-y-4">
        <button
          onClick={() => onNavigate('gym-manage')}
          className="flex items-center gap-1.5 text-xs font-bold text-surface-mutedLight hover:text-primary"
        >
          <ArrowLeft size={16} />
          <span>Back to Gym Portal</span>
        </button>
        <div className="p-6 rounded-2xl bg-white dark:bg-[#11203A] border border-surface-borderLight dark:border-[#1E3459] text-sm">
          No active gym facility is linked to your account. Contact Super Admin to link your gym before configuring bank details.
        </div>
      </div>
    );
  }

  const acc = dashboard?.account;
  const badge = acc ? STATUS_BADGE[acc.verificationStatus] || STATUS_BADGE.pending_review : null;
  const provider = dashboard?.providerStatus;

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row justify-between sm:items-center gap-3">
        <div>
          <button
            onClick={() => onNavigate('gym-manage')}
            className="flex items-center gap-1.5 text-xs font-bold text-surface-mutedLight dark:text-[#94A6C2] hover:text-primary mb-2"
          >
            <ArrowLeft size={16} />
            <span>Back to Gym Portal</span>
          </button>
          <h2 className="text-2xl font-black text-textPrimary-light dark:text-textPrimary-dark flex items-center gap-2">
            <Landmark className="text-primary" size={24} />
            <span>Payment & Bank Details</span>
          </h2>
          <p className="text-xs text-surface-mutedLight dark:text-[#94A6C2] mt-1">
            Securely manage settlement bank details, verification status, revenue balance, and payout history.
          </p>
        </div>

        {acc && !editing && (
          <button
            onClick={() => setEditing(true)}
            className="w-full sm:w-auto justify-center px-4 py-2.5 rounded-xl border border-primary/30 text-primary bg-primary/10 text-xs font-bold flex items-center gap-1.5 hover:bg-primary hover:text-white transition-colors"
          >
            <Edit3 size={14} />
            <span>Update Bank Details</span>
          </button>
        )}
      </div>

      {/* Honest Provider Status Banner */}
      {provider && !provider.automatedTransfersAvailable && (
        <div className="p-4 rounded-2xl bg-[#F3F7FF] dark:bg-[#10294D] border border-[#0878F9]/25 flex items-start gap-3 text-xs">
          <Info size={18} className="text-[#0878F9] shrink-0 mt-0.5" />
          <div className="space-y-1">
            <p className="font-extrabold text-[#10294D] dark:text-white">
              Settlement Mode: Manual Bank Transfer Reconciliation
            </p>
            <p className="text-[#5B6B82] dark:text-[#94A6C2] leading-relaxed">
              {provider.notice}
            </p>
          </div>
        </div>
      )}

      {msg && (
        <div
          className={`p-3.5 rounded-2xl text-xs font-bold flex items-center gap-2 border ${
            msg.type === 'success'
              ? 'bg-emerald-500/10 text-emerald-600 border-emerald-500/20'
              : 'bg-rose-500/10 text-rose-600 border-rose-500/20'
          }`}
        >
          {msg.type === 'success' ? <CheckCircle2 size={16} /> : <AlertCircle size={16} />}
          <span>{msg.text}</span>
        </div>
      )}

      {/* Revenue & Balance KPI Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
        {[
          { label: 'Total Gym Revenue', value: dashboard?.totalRevenueInr || 0, color: 'text-[#101C32] dark:text-white' },
          { label: 'Available Balance', value: dashboard?.availableBalanceInr || 0, color: 'text-[#0878F9]' },
          { label: 'Pending Transfers', value: dashboard?.pendingTransfersInr || 0, color: 'text-amber-500' },
          { label: 'Completed Transfers', value: dashboard?.completedTransfersInr || 0, color: 'text-emerald-500' },
          { label: 'Failed Transfers', value: dashboard?.failedTransfersInr || 0, color: 'text-rose-500' }
        ].map((kpi) => (
          <div
            key={kpi.label}
            className="p-4 rounded-2xl bg-white dark:bg-[#11203A] border border-surface-borderLight dark:border-[#1E3459] shadow-sm"
          >
            <span className="text-[10px] font-bold uppercase tracking-wide text-surface-mutedLight dark:text-[#94A6C2] block">
              {kpi.label}
            </span>
            <p className={`text-lg sm:text-xl font-black mt-1 ${kpi.color}`}>
              ₹{Number(kpi.value).toLocaleString('en-IN')}
            </p>
          </div>
        ))}
      </div>

      {/* Masked Registered Account Summary */}
      {acc && !editing && (
        <div className="p-5 sm:p-6 rounded-3xl bg-white dark:bg-[#11203A] border border-surface-borderLight dark:border-[#1E3459] shadow-sm space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-black flex items-center gap-2">
              <ShieldCheck size={18} className="text-emerald-500" />
              <span>Registered Payout Bank Account</span>
            </h3>
            {badge && (
              <span className={`px-3 py-1 rounded-full text-[10px] font-extrabold uppercase border ${badge.cls}`}>
                {badge.label}
              </span>
            )}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4 text-xs">
            <div>
              <span className="text-surface-mutedLight dark:text-[#94A6C2] block">Account Holder</span>
              <strong className="text-sm">{acc.accountHolderName}</strong>
            </div>
            <div>
              <span className="text-surface-mutedLight dark:text-[#94A6C2] block">Account Number (Masked)</span>
              <strong className="text-sm font-mono">{acc.maskedAccountNumber}</strong>
            </div>
            <div>
              <span className="text-surface-mutedLight dark:text-[#94A6C2] block">IFSC Code</span>
              <strong className="text-sm font-mono">{acc.ifscCode}</strong>
            </div>
            <div>
              <span className="text-surface-mutedLight dark:text-[#94A6C2] block">Bank Name</span>
              <strong className="text-sm">{acc.bankName}</strong>
            </div>
            <div>
              <span className="text-surface-mutedLight dark:text-[#94A6C2] block">Branch</span>
              <strong className="text-sm">{acc.branchName}</strong>
            </div>
            <div>
              <span className="text-surface-mutedLight dark:text-[#94A6C2] block">UPI ID</span>
              <strong className="text-sm">{acc.upiId || 'Not provided'}</strong>
            </div>
          </div>

          {acc.adminNote && (
            <div className="p-3 rounded-xl bg-amber-500/10 border border-amber-500/20 text-xs text-amber-700 dark:text-amber-300">
              <strong>Admin Note:</strong> {acc.adminNote}
            </div>
          )}
        </div>
      )}

      {/* Bank Registration / Update Form */}
      {editing && (
        <form
          onSubmit={handleSubmit}
          className="p-5 sm:p-6 rounded-3xl bg-white dark:bg-[#11203A] border border-surface-borderLight dark:border-[#1E3459] shadow-sm space-y-4"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-black">
              {acc ? 'Update Bank Account Details' : 'Register Payout Bank Account'}
            </h3>
            <span className="text-[10px] font-bold uppercase text-[#0878F9] bg-[#0878F9]/10 px-2.5 py-1 rounded-full">
              AES-256-GCM Encrypted
            </span>
          </div>
          <p className="text-[11px] text-surface-mutedLight dark:text-[#94A6C2]">
            Full account numbers are encrypted at rest and never displayed again after saving. Updating bank details submits them for Super Admin re-verification.
          </p>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
            <div>
              <label className="block text-[11px] font-bold mb-1">Account Holder Name *</label>
              <input
                type="text"
                required
                value={form.accountHolderName}
                onChange={(e) => setForm({ ...form, accountHolderName: e.target.value })}
                className="w-full px-3 py-2.5 rounded-xl bg-surface-light dark:bg-[#10294D] border border-surface-borderLight dark:border-[#1E3459] text-xs font-semibold"
              />
            </div>
            <div>
              <label className="block text-[11px] font-bold mb-1">IFSC Code *</label>
              <input
                type="text"
                required
                maxLength={11}
                placeholder="HDFC0001234"
                value={form.ifscCode}
                onChange={(e) => setForm({ ...form, ifscCode: e.target.value.toUpperCase() })}
                className="w-full px-3 py-2.5 rounded-xl bg-surface-light dark:bg-[#10294D] border border-surface-borderLight dark:border-[#1E3459] text-xs font-mono font-bold"
              />
            </div>
            <div>
              <label className="block text-[11px] font-bold mb-1">Bank Account Number *</label>
              <input
                type="password"
                inputMode="numeric"
                required
                autoComplete="off"
                placeholder="9–18 digits"
                value={form.accountNumber}
                onChange={(e) => setForm({ ...form, accountNumber: e.target.value.replace(/\D/g, '') })}
                className="w-full px-3 py-2.5 rounded-xl bg-surface-light dark:bg-[#10294D] border border-surface-borderLight dark:border-[#1E3459] text-xs font-mono font-bold"
              />
            </div>
            <div>
              <label className="block text-[11px] font-bold mb-1">Confirm Account Number *</label>
              <input
                type="text"
                inputMode="numeric"
                required
                autoComplete="off"
                placeholder="Re-enter account number"
                value={form.confirmAccountNumber}
                onChange={(e) => setForm({ ...form, confirmAccountNumber: e.target.value.replace(/\D/g, '') })}
                className="w-full px-3 py-2.5 rounded-xl bg-surface-light dark:bg-[#10294D] border border-surface-borderLight dark:border-[#1E3459] text-xs font-mono font-bold"
              />
            </div>
            <div>
              <label className="block text-[11px] font-bold mb-1">Bank Name *</label>
              <input
                type="text"
                required
                value={form.bankName}
                onChange={(e) => setForm({ ...form, bankName: e.target.value })}
                className="w-full px-3 py-2.5 rounded-xl bg-surface-light dark:bg-[#10294D] border border-surface-borderLight dark:border-[#1E3459] text-xs font-semibold"
              />
            </div>
            <div>
              <label className="block text-[11px] font-bold mb-1">Branch Name *</label>
              <input
                type="text"
                required
                value={form.branchName}
                onChange={(e) => setForm({ ...form, branchName: e.target.value })}
                className="w-full px-3 py-2.5 rounded-xl bg-surface-light dark:bg-[#10294D] border border-surface-borderLight dark:border-[#1E3459] text-xs font-semibold"
              />
            </div>
            <div className="sm:col-span-2">
              <label className="block text-[11px] font-bold mb-1">UPI ID (Optional)</label>
              <input
                type="text"
                placeholder="gymname@okhdfcbank"
                value={form.upiId}
                onChange={(e) => setForm({ ...form, upiId: e.target.value })}
                className="w-full px-3 py-2.5 rounded-xl bg-surface-light dark:bg-[#10294D] border border-surface-borderLight dark:border-[#1E3459] text-xs font-semibold"
              />
            </div>
          </div>

          <div className="flex flex-wrap gap-2 pt-2">
            {acc && (
              <button
                type="button"
                onClick={() => setEditing(false)}
                className="px-4 py-2.5 rounded-xl border border-surface-borderLight dark:border-[#1E3459] text-xs font-bold"
              >
                Cancel
              </button>
            )}
            <button
              type="submit"
              disabled={saving}
              className="px-5 py-2.5 rounded-xl gradient-btn-primary text-white text-xs font-bold disabled:opacity-50"
            >
              {saving ? 'Encrypting & Saving...' : 'Save & Submit for Approval'}
            </button>
          </div>
        </form>
      )}

      {/* Payout & Transfer History */}
      <div className="p-5 sm:p-6 rounded-3xl bg-white dark:bg-[#11203A] border border-surface-borderLight dark:border-[#1E3459] shadow-sm space-y-3">
        <h3 className="text-sm font-black flex items-center gap-2">
          <Clock size={16} className="text-primary" />
          <span>Payout & Transfer History</span>
        </h3>

        {loading ? (
          <p className="text-xs text-surface-mutedLight">Loading payout history...</p>
        ) : !dashboard?.transfers?.length ? (
          <p className="text-xs text-surface-mutedLight dark:text-[#94A6C2]">
            No payout transfers have been recorded yet.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-surface-borderLight dark:border-[#1E3459] text-[10px] uppercase text-surface-mutedLight">
                  <th className="py-2 pr-3">Date</th>
                  <th className="py-2 pr-3">Amount</th>
                  <th className="py-2 pr-3">Method</th>
                  <th className="py-2 pr-3">Reference</th>
                  <th className="py-2">Status</th>
                </tr>
              </thead>
              <tbody>
                {dashboard.transfers.map((t: any) => (
                  <tr key={t.id} className="border-b border-surface-borderLight/50 dark:border-[#1E3459]/50">
                    <td className="py-2.5 pr-3 whitespace-nowrap">{new Date(t.initiatedAt).toLocaleDateString()}</td>
                    <td className="py-2.5 pr-3 font-bold whitespace-nowrap">₹{Number(t.amountInr).toLocaleString('en-IN')}</td>
                    <td className="py-2.5 pr-3 capitalize whitespace-nowrap">{String(t.provider).replace(/_/g, ' ')}</td>
                    <td className="py-2.5 pr-3 font-mono">{t.transferReference || '—'}</td>
                    <td className="py-2.5">
                      <span className="px-2 py-0.5 rounded-full text-[10px] font-bold uppercase bg-primary/10 text-primary">
                        {t.status}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
};
