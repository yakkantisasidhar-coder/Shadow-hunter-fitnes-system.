import React, { useEffect, useMemo, useState } from 'react';
import {
  ArrowLeft,
  CreditCard,
  Plus,
  Edit3,
  Search,
  Calendar,
  CheckCircle2,
  XCircle,
  Clock,
  Settings,
  ShieldCheck,
  AlertCircle,
  Eye,
  X,
  IndianRupee,
  RefreshCw,
  Power
} from 'lucide-react';
import { api } from '../../services/api';
import { useAuth } from '../../context/AuthContext';
import { GymCustomPlan } from '../../types';

interface GymPaymentManagementScreenProps {
  onNavigate: (screen: string) => void;
}

interface GymTransactionItem {
  id: string;
  gymId: string;
  memberId?: string;
  memberName: string;
  shId?: string | null;
  amount: number;
  paymentMethod: string;
  receiptNumber: string;
  razorpayPaymentId?: string | null;
  invoiceId?: string | null;
  notes?: string | null;
  status: 'success' | 'failed' | 'pending';
  paidAt: string;
}

export const GymPaymentManagementScreen: React.FC<GymPaymentManagementScreenProps> = ({ onNavigate }) => {
  const { user, isLoading: authLoading } = useAuth();
  const gymId = user?.gymId || '';

  const [activeTab, setActiveTab] = useState<'overview' | 'plans' | 'transactions' | 'history' | 'settings'>('overview');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [overview, setOverview] = useState({
    totalRevenue: 0,
    monthlyRevenue: 0,
    successfulPayments: 0,
    failedPayments: 0,
    pendingPayments: 0,
    pendingAmount: 0
  });
  const [plans, setPlans] = useState<GymCustomPlan[]>([]);
  const [transactions, setTransactions] = useState<GymTransactionItem[]>([]);
  const [razorpay, setRazorpay] = useState<{ mode: 'live' | 'test' | 'unconfigured'; configured: boolean; webhookConfigured: boolean }>({
    mode: 'unconfigured',
    configured: false,
    webhookConfigured: false
  });
  const [settings, setSettings] = useState({
    autoRenewalReminderDays: 5,
    allowOnlineRazorpay: true,
    gracePeriodDays: 3
  });
  const [savingSettings, setSavingSettings] = useState(false);

  // Direct Gym Owner UPI Destination & Pending QR Payments (Flow B)
  const [upiForm, setUpiForm] = useState({ upiId: '', accountHolderName: '', isActive: true, isVerified: false });
  const [savingUpi, setSavingUpi] = useState(false);
  const [qrPayments, setQrPayments] = useState<any[]>([]);

  // Filters for Payment History
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | 'success' | 'failed' | 'pending'>('all');
  const [dateFilter, setDateFilter] = useState('');
  const [selectedTx, setSelectedTx] = useState<GymTransactionItem | null>(null);

  // Plan Modal State (Create / Edit)
  const [planModalOpen, setPlanModalOpen] = useState(false);
  const [editingPlan, setEditingPlan] = useState<GymCustomPlan | null>(null);
  const [planForm, setPlanForm] = useState({
    name: '',
    monthlyFee: '',
    billingCycle: 'monthly' as 'monthly' | 'quarterly' | 'half_yearly' | 'annual',
    durationMonths: '1',
    featuresText: 'Full Gym Access, Locker Room',
    isActive: true
  });
  const [savingPlan, setSavingPlan] = useState(false);

  const loadData = async () => {
    if (!gymId) {
      setLoading(false);
      return;
    }
    try {
      setLoading(true);
      setError(null);
      const res = await api.getGymPaymentManagement(gymId);
      setOverview(res.overview || overview);
      setPlans(res.plans || []);
      setTransactions(res.transactions || []);
      if (res.razorpay) setRazorpay(res.razorpay);
      if (res.settings) setSettings({
        autoRenewalReminderDays: res.settings.autoRenewalReminderDays ?? 5,
        allowOnlineRazorpay: res.settings.allowOnlineRazorpay !== false,
        gracePeriodDays: res.settings.gracePeriodDays ?? 3
      });
      api.getGymPaymentDestination(gymId)
        .then((d) => {
          const dest = d?.destination;
          if (dest) {
            setUpiForm({
              upiId: dest.upiId || dest.upi_id || '',
              accountHolderName: dest.accountHolderName || dest.account_holder_name || '',
              isActive: dest.isActive !== false && dest.is_active !== false,
              isVerified: Boolean(dest.isVerified || dest.is_verified)
            });
          }
        })
        .catch(() => {});
      api.getGymQrPayments(gymId)
        .then((q) => setQrPayments(q?.payments || []))
        .catch(() => {});
    } catch (err: any) {
      setError(err?.message || 'Unable to load gym payment management data.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (!gymId) {
      setLoading(false);
      return;
    }
    loadData();
  }, [gymId]);

  const openCreatePlan = () => {
    setEditingPlan(null);
    setPlanForm({
      name: '',
      monthlyFee: '',
      billingCycle: 'monthly',
      durationMonths: '1',
      featuresText: 'Full Gym Access, Locker Room',
      isActive: true
    });
    setPlanModalOpen(true);
  };

  const openEditPlan = (plan: GymCustomPlan) => {
    setEditingPlan(plan);
    setPlanForm({
      name: plan.name,
      monthlyFee: String(plan.monthlyFee),
      billingCycle: plan.billingCycle,
      durationMonths: String(plan.durationMonths),
      featuresText: (plan.features || []).join(', '),
      isActive: plan.isActive !== false
    });
    setPlanModalOpen(true);
  };

  const handleSavePlan = async (e: React.FormEvent) => {
    e.preventDefault();
    const fee = Number(planForm.monthlyFee);
    const duration = Math.max(1, Number(planForm.durationMonths) || 1);
    if (!planForm.name.trim() || !Number.isFinite(fee) || fee <= 0) {
      setError('Plan name and positive fee are required.');
      return;
    }

    setSavingPlan(true);
    setError(null);
    try {
      const features = planForm.featuresText
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);

      if (editingPlan) {
        await api.updateGymPlan(gymId, editingPlan.id, {
          name: planForm.name.trim(),
          monthlyFee: fee,
          billingCycle: planForm.billingCycle,
          durationMonths: duration,
          features,
          isActive: planForm.isActive
        });
        setNotice(`Updated plan "${planForm.name.trim()}" successfully.`);
      } else {
        await api.createGymPlan(gymId, {
          name: planForm.name.trim(),
          monthlyFee: fee,
          billingCycle: planForm.billingCycle,
          durationMonths: duration,
          features
        });
        setNotice(`Created plan "${planForm.name.trim()}" successfully.`);
      }
      setPlanModalOpen(false);
      await loadData();
    } catch (err: any) {
      setError(err?.message || 'Failed to save membership plan.');
    } finally {
      setSavingPlan(false);
    }
  };

  const handleTogglePlanActive = async (plan: GymCustomPlan) => {
    try {
      setError(null);
      await api.updateGymPlan(gymId, plan.id, { isActive: !(plan.isActive !== false) });
      setNotice(`Plan "${plan.name}" ${plan.isActive !== false ? 'deactivated' : 'activated'}.`);
      await loadData();
    } catch (err: any) {
      setError(err?.message || 'Failed to update plan status.');
    }
  };

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingSettings(true);
    setError(null);
    try {
      await api.updateGymPaymentSettings(gymId, settings);
      setNotice('Payment and renewal settings saved.');
      await loadData();
    } catch (err: any) {
      setError(err?.message || 'Failed to save payment settings.');
    } finally {
      setSavingSettings(false);
    }
  };

  const filteredHistory = useMemo(() => {
    return transactions.filter((tx) => {
      if (statusFilter !== 'all' && tx.status !== statusFilter) return false;
      if (dateFilter) {
        const txDate = new Date(tx.paidAt).toISOString().slice(0, 10);
        if (txDate !== dateFilter) return false;
      }
      if (searchQuery.trim()) {
        const q = searchQuery.trim().toLowerCase();
        const matchesName = (tx.memberName || '').toLowerCase().includes(q);
        const matchesSh = (tx.shId || '').toLowerCase().includes(q);
        const matchesId = (tx.id || '').toLowerCase().includes(q) || (tx.razorpayPaymentId || '').toLowerCase().includes(q);
        if (!matchesName && !matchesSh && !matchesId) return false;
      }
      return true;
    });
  }, [transactions, statusFilter, dateFilter, searchQuery]);

  if (authLoading) {
    return (
      <div className="max-w-3xl mx-auto py-16 text-center space-y-3">
        <RefreshCw size={24} className="animate-spin text-primary mx-auto" />
        <p className="text-sm font-bold text-textPrimary-light dark:text-textPrimary-dark">
          Loading gym payment workspace...
        </p>
      </div>
    );
  }

  if (!gymId) {
    return (
      <div className="max-w-2xl mx-auto py-16">
        <div className="p-6 rounded-2xl bg-rose-500/10 border border-rose-500/20 text-center space-y-3">
          <AlertCircle size={28} className="text-rose-500 mx-auto" />
          <h2 className="text-lg font-black text-textPrimary-light dark:text-textPrimary-dark">
            Gym Facility Unavailable
          </h2>
          <p className="text-xs text-surface-mutedLight dark:text-surface-mutedDark">
            No authorized gym facility is linked to your account. Please contact platform support or select a valid gym workspace.
          </p>
          <button
            onClick={() => onNavigate('gym-manage')}
            className="mt-2 px-4 py-2 rounded-xl bg-white dark:bg-[#252330] border border-surface-borderLight dark:border-surface-borderDark text-xs font-bold text-textPrimary-light dark:text-textPrimary-dark hover:border-primary"
          >
            Back to Gym Management
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6 max-w-6xl mx-auto pb-12">
      {/* Header */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div className="flex items-center space-x-3">
          <button
            onClick={() => onNavigate('gym-manage')}
            className="p-2.5 rounded-2xl bg-white dark:bg-[#252330] border border-surface-borderLight dark:border-surface-borderDark text-textPrimary-light dark:text-textPrimary-dark hover:border-primary"
          >
            <ArrowLeft size={16} />
          </button>
          <div>
            <h2 className="text-2xl font-black text-textPrimary-light dark:text-textPrimary-dark">
              Payment Management
            </h2>
            <p className="text-xs text-surface-mutedLight dark:text-surface-mutedDark">
              Manage gym membership plans, pricing, transactions, and renewal settings for this facility.
            </p>
          </div>
        </div>

        <div className="flex items-center space-x-2">
          <span
            className={`px-3 py-1.5 rounded-full text-[11px] font-bold border ${
              razorpay.mode === 'live'
                ? 'bg-emerald-500/10 text-emerald-500 border-emerald-500/20'
                : razorpay.mode === 'test'
                ? 'bg-amber-500/10 text-amber-500 border-amber-500/20'
                : 'bg-rose-500/10 text-rose-500 border-rose-500/20'
            }`}
          >
            {razorpay.mode === 'live'
              ? 'Razorpay Live Mode'
              : razorpay.mode === 'test'
              ? 'Razorpay Test Mode'
              : 'Razorpay Unconfigured'}
          </span>
          <button
            onClick={loadData}
            disabled={loading}
            className="p-2.5 rounded-2xl bg-white dark:bg-[#252330] border border-surface-borderLight dark:border-surface-borderDark text-xs font-bold hover:border-primary"
            title="Refresh"
          >
            <RefreshCw size={15} className={loading ? 'animate-spin text-primary' : 'text-primary'} />
          </button>
        </div>
      </div>

      {/* Notices & Errors */}
      {error && (
        <div className="p-4 rounded-2xl bg-rose-500/10 border border-rose-500/20 text-rose-500 text-xs font-bold flex items-center justify-between">
          <div className="flex items-center space-x-2">
            <AlertCircle size={16} />
            <span>{error}</span>
          </div>
          <button onClick={() => setError(null)}><X size={15} /></button>
        </div>
      )}
      {notice && (
        <div className="p-4 rounded-2xl bg-emerald-500/10 border border-emerald-500/20 text-emerald-500 text-xs font-bold flex items-center justify-between">
          <div className="flex items-center space-x-2">
            <CheckCircle2 size={16} />
            <span>{notice}</span>
          </div>
          <button onClick={() => setNotice(null)}><X size={15} /></button>
        </div>
      )}

      {/* Navigation Tabs */}
      <div className="flex flex-wrap gap-2 p-1.5 rounded-2xl bg-white dark:bg-[#252330] border border-surface-borderLight dark:border-surface-borderDark">
        {[
          { id: 'overview', label: 'Payment Overview' },
          { id: 'plans', label: `Membership Plans (${plans.length})` },
          { id: 'transactions', label: `Transactions (${transactions.length})` },
          { id: 'history', label: 'Payment History' },
          { id: 'settings', label: 'Payment Settings' }
        ].map((tab) => (
          <button
            key={tab.id}
            onClick={() => setActiveTab(tab.id as any)}
            className={`px-4 py-2 rounded-xl text-xs font-bold transition-all ${
              activeTab === tab.id
                ? 'bg-primary text-white shadow-sm'
                : 'text-surface-mutedLight dark:text-surface-mutedDark hover:text-textPrimary-light dark:hover:text-textPrimary-dark'
            }`}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {/* 1. Payment Overview */}
      {activeTab === 'overview' && (
        <div className="space-y-6">
          <div className="grid grid-cols-2 md:grid-cols-5 gap-4">
            <div className="p-5 rounded-3xl bg-white dark:bg-[#252330] border border-surface-borderLight dark:border-surface-borderDark">
              <span className="text-[10px] uppercase font-bold text-surface-mutedLight dark:text-surface-mutedDark block">
                Total Revenue
              </span>
              <span className="text-2xl font-black text-emerald-500 mt-1 block">
                ₹{overview.totalRevenue.toLocaleString()}
              </span>
            </div>
            <div className="p-5 rounded-3xl bg-white dark:bg-[#252330] border border-surface-borderLight dark:border-surface-borderDark">
              <span className="text-[10px] uppercase font-bold text-surface-mutedLight dark:text-surface-mutedDark block">
                Monthly Revenue
              </span>
              <span className="text-2xl font-black text-primary mt-1 block">
                ₹{overview.monthlyRevenue.toLocaleString()}
              </span>
            </div>
            <div className="p-5 rounded-3xl bg-white dark:bg-[#252330] border border-surface-borderLight dark:border-surface-borderDark">
              <span className="text-[10px] uppercase font-bold text-surface-mutedLight dark:text-surface-mutedDark block">
                Successful Payments
              </span>
              <span className="text-2xl font-black text-textPrimary-light dark:text-textPrimary-dark mt-1 block">
                {overview.successfulPayments}
              </span>
            </div>
            <div className="p-5 rounded-3xl bg-white dark:bg-[#252330] border border-surface-borderLight dark:border-surface-borderDark">
              <span className="text-[10px] uppercase font-bold text-surface-mutedLight dark:text-surface-mutedDark block">
                Failed Payments
              </span>
              <span className="text-2xl font-black text-rose-500 mt-1 block">
                {overview.failedPayments}
              </span>
            </div>
            <div className="p-5 rounded-3xl bg-white dark:bg-[#252330] border border-surface-borderLight dark:border-surface-borderDark">
              <span className="text-[10px] uppercase font-bold text-surface-mutedLight dark:text-surface-mutedDark block">
                Pending Payments
              </span>
              <span className="text-2xl font-black text-amber-500 mt-1 block">
                {overview.pendingPayments}
              </span>
              <span className="text-[10px] text-surface-mutedLight dark:text-surface-mutedDark">
                ₹{overview.pendingAmount.toLocaleString()} due
              </span>
            </div>
          </div>

          <div className="p-6 rounded-3xl bg-white dark:bg-[#252330] border border-surface-borderLight dark:border-surface-borderDark flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div>
              <h3 className="text-sm font-black text-textPrimary-light dark:text-textPrimary-dark">
                Quick Actions
              </h3>
              <p className="text-xs text-surface-mutedLight dark:text-surface-mutedDark">
                Create or update gym membership fees, inspect member transactions, or configure renewals.
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              <button
                onClick={openCreatePlan}
                className="px-4 py-2 rounded-xl gradient-btn-primary text-white text-xs font-bold flex items-center space-x-1.5"
              >
                <Plus size={14} />
                <span>Create Plan</span>
              </button>
              <button
                onClick={() => setActiveTab('history')}
                className="px-4 py-2 rounded-xl bg-surface-light dark:bg-[#1b1926] border border-surface-borderLight dark:border-surface-borderDark text-xs font-bold"
              >
                Search History
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 2. Membership Plans */}
      {activeTab === 'plans' && (
        <div className="space-y-4">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-black text-textPrimary-light dark:text-textPrimary-dark">
              Gym Membership Plans
            </h3>
            <button
              onClick={openCreatePlan}
              className="px-4 py-2 rounded-xl gradient-btn-primary text-white text-xs font-bold flex items-center space-x-1.5"
            >
              <Plus size={14} />
              <span>Create Plan</span>
            </button>
          </div>

          {plans.length === 0 ? (
            <div className="p-8 rounded-3xl bg-white dark:bg-[#252330] border border-surface-borderLight dark:border-surface-borderDark text-center text-xs text-surface-mutedLight dark:text-surface-mutedDark">
              No gym-specific membership plans created yet. Click "Create Plan" to add your first tier.
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
              {plans.map((plan) => (
                <div
                  key={plan.id}
                  className="p-5 rounded-3xl bg-white dark:bg-[#252330] border border-surface-borderLight dark:border-surface-borderDark flex flex-col justify-between space-y-4"
                >
                  <div className="space-y-2">
                    <div className="flex items-center justify-between">
                      <span className="text-sm font-black text-textPrimary-light dark:text-textPrimary-dark">
                        {plan.name}
                      </span>
                      <span
                        className={`px-2 py-0.5 rounded-full text-[10px] font-bold uppercase ${
                          plan.isActive !== false
                            ? 'bg-emerald-500/10 text-emerald-500'
                            : 'bg-surface-mutedLight/10 text-surface-mutedLight'
                        }`}
                      >
                        {plan.isActive !== false ? 'Active' : 'Inactive'}
                      </span>
                    </div>
                    <div className="flex items-baseline space-x-1">
                      <span className="text-2xl font-black text-primary">₹{plan.monthlyFee.toLocaleString()}</span>
                      <span className="text-xs text-surface-mutedLight dark:text-surface-mutedDark">
                        / {plan.billingCycle.replace('_', ' ')} ({plan.durationMonths}m)
                      </span>
                    </div>
                    <ul className="text-xs text-surface-mutedLight dark:text-surface-mutedDark space-y-1 pt-2">
                      {(plan.features || []).slice(0, 4).map((f, idx) => (
                        <li key={idx}>• {f}</li>
                      ))}
                    </ul>
                  </div>

                  <div className="flex items-center space-x-2 pt-3 border-t border-surface-borderLight dark:border-surface-borderDark">
                    <button
                      onClick={() => openEditPlan(plan)}
                      className="flex-1 py-2 rounded-xl bg-surface-light dark:bg-[#1b1926] border border-surface-borderLight dark:border-surface-borderDark text-xs font-bold flex items-center justify-center space-x-1 hover:border-primary"
                    >
                      <Edit3 size={13} />
                      <span>Edit</span>
                    </button>
                    <button
                      onClick={() => handleTogglePlanActive(plan)}
                      className="px-3 py-2 rounded-xl bg-surface-light dark:bg-[#1b1926] border border-surface-borderLight dark:border-surface-borderDark text-xs font-bold flex items-center space-x-1 hover:border-primary"
                    >
                      <Power size={13} />
                      <span>{plan.isActive !== false ? 'Deactivate' : 'Activate'}</span>
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* 3. Transactions */}
      {(activeTab === 'transactions' || activeTab === 'history') && (
        <div className="p-6 rounded-3xl bg-white dark:bg-[#252330] border border-surface-borderLight dark:border-surface-borderDark space-y-4">
          {activeTab === 'history' && (
            <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
              <div className="md:col-span-2 relative">
                <Search size={15} className="absolute left-3.5 top-3 text-surface-mutedLight" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search by member name, 10-digit SH ID, or payment ID..."
                  className="w-full pl-10 pr-4 py-2.5 rounded-xl bg-surface-light dark:bg-[#1b1926] border border-surface-borderLight dark:border-surface-borderDark text-xs"
                />
              </div>
              <div className="relative">
                <Calendar size={15} className="absolute left-3.5 top-3 text-surface-mutedLight" />
                <input
                  type="date"
                  value={dateFilter}
                  onChange={(e) => setDateFilter(e.target.value)}
                  className="w-full pl-10 pr-3 py-2.5 rounded-xl bg-surface-light dark:bg-[#1b1926] border border-surface-borderLight dark:border-surface-borderDark text-xs"
                />
              </div>
              <select
                value={statusFilter}
                onChange={(e) => setStatusFilter(e.target.value as any)}
                className="px-3 py-2.5 rounded-xl bg-surface-light dark:bg-[#1b1926] border border-surface-borderLight dark:border-surface-borderDark text-xs font-bold"
              >
                <option value="all">All Statuses</option>
                <option value="success">Successful</option>
                <option value="failed">Failed</option>
                <option value="pending">Pending</option>
              </select>
            </div>
          )}

          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-surface-borderLight dark:border-surface-borderDark text-[10px] uppercase font-black text-surface-mutedLight dark:text-surface-mutedDark">
                  <th className="py-2.5 px-3">Member</th>
                  <th className="py-2.5 px-3">SH ID</th>
                  <th className="py-2.5 px-3">Transaction / Razorpay ID</th>
                  <th className="py-2.5 px-3">Amount</th>
                  <th className="py-2.5 px-3">Date</th>
                  <th className="py-2.5 px-3">Status</th>
                  <th className="py-2.5 px-3">Details</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-surface-borderLight dark:divide-surface-borderDark">
                {(activeTab === 'history' ? filteredHistory : transactions).length === 0 ? (
                  <tr>
                    <td colSpan={7} className="py-8 text-center text-surface-mutedLight dark:text-surface-mutedDark">
                      No transactions match the current filter.
                    </td>
                  </tr>
                ) : (
                  (activeTab === 'history' ? filteredHistory : transactions).map((tx) => (
                    <tr key={tx.id} className="hover:bg-surface-light dark:hover:bg-[#1b1926]/50">
                      <td className="py-3 px-3 font-bold text-textPrimary-light dark:text-textPrimary-dark">
                        {tx.memberName}
                      </td>
                      <td className="py-3 px-3 font-mono text-[11px]">{tx.shId || '—'}</td>
                      <td className="py-3 px-3 font-mono text-[11px]">
                        <div>{tx.id}</div>
                        {tx.razorpayPaymentId && (
                          <div className="text-[10px] text-primary">{tx.razorpayPaymentId}</div>
                        )}
                      </td>
                      <td className="py-3 px-3 font-black">₹{tx.amount.toLocaleString()}</td>
                      <td className="py-3 px-3 whitespace-nowrap text-surface-mutedLight dark:text-surface-mutedDark">
                        {new Date(tx.paidAt).toLocaleDateString()}
                      </td>
                      <td className="py-3 px-3">
                        <span
                          className={`px-2 py-0.5 rounded-full text-[10px] font-black uppercase ${
                            tx.status === 'success'
                              ? 'bg-emerald-500/10 text-emerald-500'
                              : tx.status === 'failed'
                              ? 'bg-rose-500/10 text-rose-500'
                              : 'bg-amber-500/10 text-amber-500'
                          }`}
                        >
                          {tx.status}
                        </span>
                      </td>
                      <td className="py-3 px-3">
                        <button
                          onClick={() => setSelectedTx(tx)}
                          className="text-primary font-bold hover:underline flex items-center space-x-1"
                        >
                          <Eye size={13} />
                          <span>View</span>
                        </button>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* 5. Payment Settings */}
      {activeTab === 'settings' && (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
          <form
            onSubmit={handleSaveSettings}
            className="p-6 rounded-3xl bg-white dark:bg-[#252330] border border-surface-borderLight dark:border-surface-borderDark space-y-4"
          >
            <div className="flex items-center space-x-2">
              <Settings size={18} className="text-primary" />
              <h3 className="text-sm font-black text-textPrimary-light dark:text-textPrimary-dark">
                Membership Pricing & Renewal Settings
              </h3>
            </div>

            <div>
              <label className="block text-xs font-bold mb-1">Renewal Reminder Lead Time (Days)</label>
              <input
                type="number"
                min={1}
                max={30}
                value={settings.autoRenewalReminderDays}
                onChange={(e) => setSettings({ ...settings, autoRenewalReminderDays: Number(e.target.value) })}
                className="w-full px-3 py-2.5 rounded-xl bg-surface-light dark:bg-[#1b1926] border border-surface-borderLight dark:border-surface-borderDark text-xs"
              />
            </div>

            <div>
              <label className="block text-xs font-bold mb-1">Membership Grace Period (Days)</label>
              <input
                type="number"
                min={0}
                max={30}
                value={settings.gracePeriodDays}
                onChange={(e) => setSettings({ ...settings, gracePeriodDays: Number(e.target.value) })}
                className="w-full px-3 py-2.5 rounded-xl bg-surface-light dark:bg-[#1b1926] border border-surface-borderLight dark:border-surface-borderDark text-xs"
              />
            </div>

            <label className="flex items-center space-x-2 text-xs font-bold cursor-pointer">
              <input
                type="checkbox"
                checked={settings.allowOnlineRazorpay}
                onChange={(e) => setSettings({ ...settings, allowOnlineRazorpay: e.target.checked })}
              />
              <span>Enable Online Razorpay Membership Checkout</span>
            </label>

            <button
              type="submit"
              disabled={savingSettings}
              className="w-full py-2.5 rounded-xl gradient-btn-primary text-white text-xs font-bold disabled:opacity-50"
            >
              {savingSettings ? 'Saving Settings...' : 'Save Payment Settings'}
            </button>
          </form>

          <div className="p-6 rounded-3xl bg-white dark:bg-[#252330] border border-surface-borderLight dark:border-surface-borderDark space-y-4">
            <div className="flex items-center space-x-2">
              <ShieldCheck size={18} className="text-primary" />
              <h3 className="text-sm font-black text-textPrimary-light dark:text-textPrimary-dark">
                Direct Gym UPI Destination (Member Memberships)
              </h3>
            </div>
            <div className="space-y-3 text-xs">
              <div>
                <label className="block font-bold mb-1">Gym UPI ID</label>
                <input
                  type="text"
                  value={upiForm.upiId}
                  onChange={(e) => setUpiForm({ ...upiForm, upiId: e.target.value })}
                  placeholder="yourgym@upi"
                  className="w-full px-3 py-2.5 rounded-xl bg-surface-light dark:bg-[#1b1926] border border-surface-borderLight dark:border-surface-borderDark"
                />
              </div>
              <div>
                <label className="block font-bold mb-1">Account Holder / Business Name</label>
                <input
                  type="text"
                  value={upiForm.accountHolderName}
                  onChange={(e) => setUpiForm({ ...upiForm, accountHolderName: e.target.value })}
                  placeholder="Official Gym Name"
                  className="w-full px-3 py-2.5 rounded-xl bg-surface-light dark:bg-[#1b1926] border border-surface-borderLight dark:border-surface-borderDark"
                />
              </div>
              <div className="flex items-center justify-between p-3 rounded-xl bg-surface-light dark:bg-[#1b1926]">
                <span>Verification Status</span>
                <span className={upiForm.isVerified ? 'text-emerald-500 font-bold' : 'text-amber-500 font-bold'}>
                  {upiForm.isVerified ? 'Verified' : 'Pending Verification'}
                </span>
              </div>
              <button
                type="button"
                disabled={savingUpi}
                onClick={async () => {
                  setSavingUpi(true);
                  setError(null);
                  try {
                    await api.updateGymPaymentDestination(gymId, {
                      upiId: upiForm.upiId,
                      accountHolderName: upiForm.accountHolderName,
                      isActive: upiForm.isActive
                    });
                    setNotice('Direct UPI payment destination saved.');
                    await loadData();
                  } catch (err: any) {
                    setError(err?.message || 'Failed to save UPI destination.');
                  } finally {
                    setSavingUpi(false);
                  }
                }}
                className="w-full py-2.5 rounded-xl gradient-btn-primary text-white text-xs font-bold disabled:opacity-50"
              >
                {savingUpi ? 'Saving UPI...' : 'Save Direct UPI Destination'}
              </button>
            </div>
            {qrPayments.filter((q) => q.status === 'pending_reconciliation').length > 0 && (
              <div className="pt-3 border-t border-surface-borderLight dark:border-surface-borderDark space-y-2">
                <h4 className="text-xs font-black text-amber-500 uppercase">Pending UPI QR Reconciliations</h4>
                {qrPayments.filter((q) => q.status === 'pending_reconciliation').map((qp) => (
                  <div key={qp.id} className="p-3 rounded-xl bg-surface-light dark:bg-[#1b1926] flex items-center justify-between gap-2 text-xs">
                    <div>
                      <div className="font-bold">{qp.planName} • ₹{qp.amountInr}</div>
                      <div className="text-[10px] font-mono opacity-75">{qp.paymentReference} {qp.utrReference ? `• UTR: ${qp.utrReference}` : ''}</div>
                    </div>
                    <div className="flex gap-1.5">
                      <button
                        type="button"
                        onClick={async () => {
                          await api.reconcileGymQrPayment(gymId, qp.id, 'verify');
                          setNotice(`Verified ${qp.paymentReference}.`);
                          loadData();
                        }}
                        className="px-2.5 py-1 rounded-lg bg-emerald-500 text-white font-bold text-[10px]"
                      >
                        Verify
                      </button>
                      <button
                        type="button"
                        onClick={async () => {
                          await api.reconcileGymQrPayment(gymId, qp.id, 'reject');
                          setNotice(`Rejected ${qp.paymentReference}.`);
                          loadData();
                        }}
                        className="px-2.5 py-1 rounded-lg bg-rose-500 text-white font-bold text-[10px]"
                      >
                        Reject
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
            <p className="text-[11px] text-surface-mutedLight dark:text-surface-mutedDark">
              Member membership payments route directly to your gym&apos;s UPI destination. Memberships activate only after authorized reconciliation.
            </p>
          </div>
        </div>
      )}

      {/* Create / Edit Plan Modal */}
      {planModalOpen && (
        <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm flex items-center justify-center p-4">
          <form
            onSubmit={handleSavePlan}
            className="bg-white dark:bg-[#252330] rounded-3xl p-6 max-w-md w-full border border-surface-borderLight dark:border-surface-borderDark space-y-4"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-lg font-black text-textPrimary-light dark:text-textPrimary-dark">
                {editingPlan ? 'Edit Membership Plan' : 'Create Membership Plan'}
              </h3>
              <button type="button" onClick={() => setPlanModalOpen(false)}>
                <X size={18} />
              </button>
            </div>

            <div>
              <label className="block text-xs font-bold mb-1">Plan Name</label>
              <input
                type="text"
                required
                value={planForm.name}
                onChange={(e) => setPlanForm({ ...planForm, name: e.target.value })}
                placeholder="e.g., Gold Strength Membership"
                className="w-full px-3 py-2.5 rounded-xl bg-surface-light dark:bg-[#1b1926] border border-surface-borderLight dark:border-surface-borderDark text-xs"
              />
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-bold mb-1">Fee (INR)</label>
                <input
                  type="number"
                  min={1}
                  step="0.01"
                  required
                  value={planForm.monthlyFee}
                  onChange={(e) => setPlanForm({ ...planForm, monthlyFee: e.target.value })}
                  className="w-full px-3 py-2.5 rounded-xl bg-surface-light dark:bg-[#1b1926] border border-surface-borderLight dark:border-surface-borderDark text-xs"
                />
              </div>
              <div>
                <label className="block text-xs font-bold mb-1">Duration (Months)</label>
                <input
                  type="number"
                  min={1}
                  required
                  value={planForm.durationMonths}
                  onChange={(e) => setPlanForm({ ...planForm, durationMonths: e.target.value })}
                  className="w-full px-3 py-2.5 rounded-xl bg-surface-light dark:bg-[#1b1926] border border-surface-borderLight dark:border-surface-borderDark text-xs"
                />
              </div>
            </div>

            <div>
              <label className="block text-xs font-bold mb-1">Billing Cycle</label>
              <select
                value={planForm.billingCycle}
                onChange={(e) => setPlanForm({ ...planForm, billingCycle: e.target.value as any })}
                className="w-full px-3 py-2.5 rounded-xl bg-surface-light dark:bg-[#1b1926] border border-surface-borderLight dark:border-surface-borderDark text-xs font-bold"
              >
                <option value="monthly">Monthly</option>
                <option value="quarterly">Quarterly</option>
                <option value="half_yearly">Half-Yearly</option>
                <option value="annual">Annual</option>
              </select>
            </div>

            <div>
              <label className="block text-xs font-bold mb-1">Features (comma-separated)</label>
              <input
                type="text"
                value={planForm.featuresText}
                onChange={(e) => setPlanForm({ ...planForm, featuresText: e.target.value })}
                className="w-full px-3 py-2.5 rounded-xl bg-surface-light dark:bg-[#1b1926] border border-surface-borderLight dark:border-surface-borderDark text-xs"
              />
            </div>

            {editingPlan && (
              <label className="flex items-center space-x-2 text-xs font-bold cursor-pointer">
                <input
                  type="checkbox"
                  checked={planForm.isActive}
                  onChange={(e) => setPlanForm({ ...planForm, isActive: e.target.checked })}
                />
                <span>Plan Active</span>
              </label>
            )}

            <button
              type="submit"
              disabled={savingPlan}
              className="w-full py-3 rounded-xl gradient-btn-primary text-white text-xs font-bold disabled:opacity-50"
            >
              {savingPlan ? 'Saving...' : editingPlan ? 'Save Changes' : 'Create Plan'}
            </button>
          </form>
        </div>
      )}

      {/* Transaction Details Modal */}
      {selectedTx && (
        <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-white dark:bg-[#252330] rounded-3xl p-6 max-w-md w-full border border-surface-borderLight dark:border-surface-borderDark space-y-3 text-xs">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-black">Transaction Details</h3>
              <button onClick={() => setSelectedTx(null)}><X size={18} /></button>
            </div>
            <div className="space-y-2 p-4 rounded-2xl bg-surface-light dark:bg-[#1b1926]">
              <div className="flex justify-between"><span>Member:</span><strong>{selectedTx.memberName}</strong></div>
              <div className="flex justify-between"><span>SH ID:</span><strong className="font-mono">{selectedTx.shId || '—'}</strong></div>
              <div className="flex justify-between"><span>Transaction ID:</span><strong className="font-mono">{selectedTx.id}</strong></div>
              <div className="flex justify-between"><span>Razorpay ID:</span><strong className="font-mono">{selectedTx.razorpayPaymentId || '—'}</strong></div>
              <div className="flex justify-between"><span>Receipt #:</span><strong className="font-mono">{selectedTx.receiptNumber}</strong></div>
              <div className="flex justify-between"><span>Amount:</span><strong>₹{selectedTx.amount.toLocaleString()}</strong></div>
              <div className="flex justify-between"><span>Method:</span><strong className="uppercase">{selectedTx.paymentMethod}</strong></div>
              <div className="flex justify-between"><span>Status:</span><strong className="uppercase">{selectedTx.status}</strong></div>
              <div className="flex justify-between"><span>Date:</span><strong>{new Date(selectedTx.paidAt).toLocaleString()}</strong></div>
              {selectedTx.notes && <div className="pt-2 border-t border-surface-borderLight dark:border-surface-borderDark">{selectedTx.notes}</div>}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
