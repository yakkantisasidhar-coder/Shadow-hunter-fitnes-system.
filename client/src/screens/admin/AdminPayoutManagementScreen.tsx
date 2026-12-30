import React, { useEffect, useState } from 'react';
import { Landmark, CheckCircle2, XCircle, AlertTriangle, Ban, RefreshCw } from 'lucide-react';
import { api } from '../../services/api';

interface AdminPayoutManagementScreenProps {
  onNavigate: (screen: string) => void;
}

export const AdminPayoutManagementScreen: React.FC<AdminPayoutManagementScreenProps> = () => {
  const [accounts, setAccounts] = useState<any[]>([]);
  const [transfers, setTransfers] = useState<any[]>([]);
  const [providerStatus, setProviderStatus] = useState<any>(null);
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true);
  const [msg, setMsg] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  const loadAll = async () => {
    try {
      setLoading(true);
      const [accRes, trRes] = await Promise.all([
        api.getAdminPayoutAccounts(),
        api.getAdminPayoutTransfers()
      ]);
      setAccounts(accRes.accounts || []);
      setTransfers(trRes.transfers || []);
      setProviderStatus(accRes.providerStatus || trRes.providerStatus || null);
    } catch (err: any) {
      setMsg({ type: 'error', text: err?.message || 'Failed to load payout management data.' });
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadAll();
  }, []);

  const handleReview = async (
    gymId: string,
    status: 'approved' | 'rejected' | 'correction_required' | 'suspended'
  ) => {
    setMsg(null);
    try {
      await api.reviewAdminPayoutAccount(gymId, status, notes[gymId] || undefined);
      setMsg({ type: 'success', text: `Updated payout status for ${gymId} to ${status}.` });
      await loadAll();
    } catch (err: any) {
      setMsg({ type: 'error', text: err?.message || 'Failed to review payout account.' });
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-2xl font-black text-textPrimary-light dark:text-textPrimary-dark flex items-center gap-2">
            <Landmark className="text-primary" size={24} />
            <span>Gym Payout Management</span>
          </h2>
          <p className="text-xs text-surface-mutedLight dark:text-[#94A6C2] mt-1">
            Review masked gym bank registrations, approve payout eligibility, and audit settlement transfers.
          </p>
        </div>
        <button
          onClick={loadAll}
          className="px-4 py-2 rounded-xl border border-surface-borderLight dark:border-[#1E3459] text-xs font-bold flex items-center gap-1.5 hover:border-primary"
        >
          <RefreshCw size={14} />
          <span>Refresh</span>
        </button>
      </div>

      {providerStatus && (
        <div className="p-4 rounded-2xl bg-[#F3F7FF] dark:bg-[#10294D] border border-[#0878F9]/25 text-xs">
          <strong className="text-[#10294D] dark:text-white">Active Settlement Mode:</strong>{' '}
          <span className="uppercase font-mono text-[#0878F9] font-bold">{providerStatus.activeProvider}</span>
          <p className="text-[#5B6B82] dark:text-[#94A6C2] mt-1">{providerStatus.notice}</p>
        </div>
      )}

      {msg && (
        <div
          className={`p-3.5 rounded-2xl text-xs font-bold border ${
            msg.type === 'success'
              ? 'bg-emerald-500/10 text-emerald-600 border-emerald-500/20'
              : 'bg-rose-500/10 text-rose-600 border-rose-500/20'
          }`}
        >
          {msg.text}
        </div>
      )}

      {/* Review Queue */}
      <div className="p-5 sm:p-6 rounded-3xl bg-white dark:bg-[#11203A] border border-surface-borderLight dark:border-[#1E3459] shadow-sm space-y-4">
        <h3 className="text-sm font-black">Gym Bank Account Verification Queue ({accounts.length})</h3>
        {loading ? (
          <p className="text-xs text-surface-mutedLight">Loading accounts...</p>
        ) : accounts.length === 0 ? (
          <p className="text-xs text-surface-mutedLight dark:text-[#94A6C2]">
            No gym payout bank accounts have been submitted yet.
          </p>
        ) : (
          <div className="space-y-3">
            {accounts.map((acc) => (
              <div
                key={acc.gymId}
                className="p-4 rounded-2xl bg-surface-light dark:bg-[#10294D] border border-surface-borderLight dark:border-[#1E3459] space-y-3"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <p className="text-sm font-black">{acc.gymName || acc.gymId}</p>
                    <p className="text-[11px] text-surface-mutedLight dark:text-[#94A6C2]">
                      {acc.accountHolderName} &bull; <span className="font-mono">{acc.maskedAccountNumber}</span> &bull; IFSC <span className="font-mono">{acc.ifscCode}</span>
                    </p>
                    <p className="text-[11px] text-surface-mutedLight dark:text-[#94A6C2]">
                      {acc.bankName} ({acc.branchName}){acc.upiId ? ` • UPI: ${acc.upiId}` : ''}
                    </p>
                  </div>
                  <span className="px-2.5 py-1 rounded-full text-[10px] font-extrabold uppercase bg-primary/10 text-primary">
                    {String(acc.verificationStatus).replace(/_/g, ' ')}
                  </span>
                </div>

                <input
                  type="text"
                  placeholder="Optional review note or correction request..."
                  value={notes[acc.gymId] || ''}
                  onChange={(e) => setNotes({ ...notes, [acc.gymId]: e.target.value })}
                  className="w-full px-3 py-2 rounded-xl bg-white dark:bg-[#11203A] border border-surface-borderLight dark:border-[#1E3459] text-xs"
                />

                <div className="flex flex-wrap gap-2">
                  <button
                    onClick={() => handleReview(acc.gymId, 'approved')}
                    className="px-3 py-1.5 rounded-lg bg-emerald-600 text-white text-xs font-bold flex items-center gap-1"
                  >
                    <CheckCircle2 size={13} />
                    <span>Approve</span>
                  </button>
                  <button
                    onClick={() => handleReview(acc.gymId, 'correction_required')}
                    className="px-3 py-1.5 rounded-lg bg-amber-500 text-white text-xs font-bold flex items-center gap-1"
                  >
                    <AlertTriangle size={13} />
                    <span>Request Corrections</span>
                  </button>
                  <button
                    onClick={() => handleReview(acc.gymId, 'rejected')}
                    className="px-3 py-1.5 rounded-lg bg-rose-600 text-white text-xs font-bold flex items-center gap-1"
                  >
                    <XCircle size={13} />
                    <span>Reject</span>
                  </button>
                  <button
                    onClick={() => handleReview(acc.gymId, 'suspended')}
                    className="px-3 py-1.5 rounded-lg border border-rose-500/40 text-rose-600 text-xs font-bold flex items-center gap-1"
                  >
                    <Ban size={13} />
                    <span>Suspend</span>
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Platform Transfer Ledger */}
      <div className="p-5 sm:p-6 rounded-3xl bg-white dark:bg-[#11203A] border border-surface-borderLight dark:border-[#1E3459] shadow-sm space-y-3">
        <h3 className="text-sm font-black">Platform Payout Transfer Ledger ({transfers.length})</h3>
        {transfers.length === 0 ? (
          <p className="text-xs text-surface-mutedLight dark:text-[#94A6C2]">No transfers recorded.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-surface-borderLight dark:border-[#1E3459] text-[10px] uppercase text-surface-mutedLight">
                  <th className="py-2 pr-3">Gym</th>
                  <th className="py-2 pr-3">Date</th>
                  <th className="py-2 pr-3">Amount</th>
                  <th className="py-2 pr-3">Provider</th>
                  <th className="py-2 pr-3">Reference</th>
                  <th className="py-2">Status</th>
                </tr>
              </thead>
              <tbody>
                {transfers.map((t) => (
                  <tr key={t.id} className="border-b border-surface-borderLight/50 dark:border-[#1E3459]/50">
                    <td className="py-2.5 pr-3 font-bold whitespace-nowrap">{t.gymName || t.gymId}</td>
                    <td className="py-2.5 pr-3 whitespace-nowrap">{new Date(t.initiatedAt).toLocaleDateString()}</td>
                    <td className="py-2.5 pr-3 font-bold whitespace-nowrap">₹{Number(t.amountInr).toLocaleString('en-IN')}</td>
                    <td className="py-2.5 pr-3 capitalize whitespace-nowrap">{String(t.provider).replace(/_/g, ' ')}</td>
                    <td className="py-2.5 pr-3 font-mono">{t.transferReference || '—'}</td>
                    <td className="py-2.5 uppercase font-bold text-primary">{t.status}</td>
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
