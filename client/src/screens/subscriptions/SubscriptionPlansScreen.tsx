import React, { useEffect, useState } from 'react';
import {
  CreditCard, Check, Sparkles, Building2, ShieldCheck, Tag,
  CheckCircle2, ArrowRight, Clock, Calendar, AlertCircle, History,
  Receipt, RefreshCw, X, ChevronDown, ChevronUp, Lock
} from 'lucide-react';
import { api } from '../../services/api';
import { useAuth } from '../../context/AuthContext';
import { SubscriptionPlan, PaymentTransaction } from '../../types';

interface SubscriptionPlansScreenProps {
  onNavigate: (screen: string) => void;
}

export const SubscriptionPlansScreen: React.FC<SubscriptionPlansScreenProps> = ({ onNavigate }) => {
  const { user, refreshUser } = useAuth();
  const [plans, setPlans] = useState<SubscriptionPlan[]>([]);
  const [planCategory, setPlanCategory] = useState<'individual' | 'gym_collaboration'>('individual');
  const [discountCode, setDiscountCode] = useState('');
  const [discountInfo, setDiscountInfo] = useState<any>(null);
  const [discountError, setDiscountError] = useState('');
  const [loading, setLoading] = useState(true);
  const [checkoutLoading, setCheckoutLoading] = useState(false);
  const [paymentSuccess, setPaymentSuccess] = useState<PaymentTransaction | null>(null);
  const [cancellationNotice, setCancellationNotice] = useState<string | null>(null);
  const [paymentError, setPaymentError] = useState<string | null>(null);

  // Active Subscription & History State
  const [mySubscription, setMySubscription] = useState<any>(null);
  const [paymentHistory, setPaymentHistory] = useState<PaymentTransaction[]>([]);
  const [showHistory, setShowHistory] = useState(false);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [razorpayMode, setRazorpayMode] = useState<'live' | 'test' | 'unconfigured'>('unconfigured');
  const [lastOrderMode, setLastOrderMode] = useState<'live' | 'test' | 'unconfigured'>('unconfigured');

  useEffect(() => {
    loadScreenData();
  }, []);

  const loadScreenData = async () => {
    setLoading(true);
    try {
      const [plansRes, subRes] = await Promise.allSettled([
        api.getSubscriptionPlans(),
        api.getMySubscription()
      ]);

      if (plansRes.status === 'fulfilled') {
        setPlans(plansRes.value.plans || []);
        const detectedMode = plansRes.value.razorpay?.mode;
        if (detectedMode === 'live' || detectedMode === 'test' || detectedMode === 'unconfigured') {
          setRazorpayMode(detectedMode);
        }
      } else {
        setPaymentError(plansRes.reason?.message || 'Unable to load subscription plans from server.');
      }
      if (subRes.status === 'fulfilled') {
        setMySubscription(subRes.value);
      }
    } catch (err: any) {
      console.error('Failed to load subscription data:', err);
      setPaymentError(err?.message || 'Unable to load subscription data.');
    } finally {
      setLoading(false);
    }
  };

  const fetchPaymentHistory = async () => {
    setHistoryLoading(true);
    try {
      const res = await api.getPaymentHistory();
      setPaymentHistory(res.payments || []);
    } catch (err: any) {
      console.error('Failed to fetch payment history:', err);
      setPaymentError(err?.message || 'Unable to load payment history.');
    } finally {
      setHistoryLoading(false);
    }
  };

  const toggleHistory = () => {
    if (!showHistory && paymentHistory.length === 0) {
      fetchPaymentHistory();
    }
    setShowHistory(!showHistory);
  };

  const handleApplyDiscount = async () => {
    if (!discountCode.trim()) return;
    setDiscountError('');
    try {
      const res = await api.verifyDiscountCode(discountCode.trim(), 'plan-quarterly');
      setDiscountInfo(res);
    } catch (err: any) {
      setDiscountError(err.message || 'Invalid collaboration code.');
      setDiscountInfo(null);
    }
  };

  const loadRazorpayScript = (): Promise<boolean> => {
    return new Promise((resolve) => {
      if ((window as any).Razorpay) {
        resolve(true);
        return;
      }
      const script = document.createElement('script');
      script.src = 'https://checkout.razorpay.com/v1/checkout.js';
      script.async = true;
      script.onload = () => resolve(true);
      script.onerror = () => resolve(false);
      document.body.appendChild(script);
    });
  };

  const handleCheckout = async (plan: SubscriptionPlan) => {
    if (plan.priceInr === 0) {
      alert('You are already eligible for the Free Starter plan.');
      return;
    }

    setCheckoutLoading(true);
    setCancellationNotice(null);
    setPaymentError(null);

    try {
      // 1. Create order on server (Authenticated, Test-Mode verified)
      const order = await api.createPaymentOrder(plan.id, discountInfo?.valid ? discountCode : undefined);

      if (!order || !order.orderId) {
        throw new Error('Order creation was not acknowledged by the server.');
      }

      // 2. Load and verify Razorpay Checkout SDK
      const scriptLoaded = await loadRazorpayScript();

      if (!scriptLoaded || !(window as any).Razorpay) {
        throw new Error(
          'Razorpay Checkout SDK could not be loaded. Please ensure an active internet connection.'
        );
      }

      if (!order.keyId) {
        throw new Error('Server did not supply a valid Razorpay key ID.');
      }

      // 3. Launch Razorpay Interactive Checkout Modal
      const orderMode = order.mode === 'live' ? 'live' : order.mode === 'test' ? 'test' : razorpayMode;
      setLastOrderMode(orderMode);
      const options = {
        key: order.keyId,
        amount: order.amountInr * 100, // Amount in paise
        currency: 'INR',
        name: 'SHADOW HUNTER FITNESS SYSTEM',
        description: `${plan.name} (${plan.billingCycle} Billing)${orderMode === 'test' ? ' — TEST MODE' : ''}`,
        order_id: order.orderId,
        handler: async (response: any) => {
          try {
            setCheckoutLoading(true);
            const verification = await api.verifyPayment({
              razorpay_order_id: response.razorpay_order_id,
              razorpay_payment_id: response.razorpay_payment_id,
              razorpay_signature: response.razorpay_signature,
              planId: plan.id,
              amountInr: order.amountInr,
              discountCode: discountInfo?.valid ? discountCode : undefined
            });

            setPaymentSuccess(verification.payment);
            await refreshUser();
            await loadScreenData();
            if (showHistory) fetchPaymentHistory();
          } catch (verErr: any) {
            setPaymentError(verErr.message || 'Payment signature verification failed. Transaction rejected.');
          } finally {
            setCheckoutLoading(false);
          }
        },
        prefill: {
          name: user?.fullName || 'Athlete',
          email: user?.email || 'alex@shadowhunter.com',
        },
        theme: {
          color: '#7651D5'
        },
        modal: {
          ondismiss: async () => {
            setCheckoutLoading(false);
            setCancellationNotice('Checkout was cancelled. Your account has not been charged.');
            try {
              await api.recordPaymentCancelled({
                orderId: order.orderId,
                planId: plan.id,
                reason: 'User dismissed Razorpay checkout window'
              });
              if (showHistory) fetchPaymentHistory();
            } catch (e) {
              console.warn('Could not record checkout dismissal:', e);
            }
          }
        }
      };

      const rzp = new (window as any).Razorpay(options);
      rzp.on('payment.failed', function (resp: any) {
        setCheckoutLoading(false);
        setPaymentError(`Payment failed: ${resp.error?.description || 'Transaction declined by bank.'}`);
      });
      rzp.open();
    } catch (err: any) {
      setPaymentError(err.message || 'Payment initiation failed.');
      setCheckoutLoading(false);
    }
  };

  const filteredPlans = plans.filter(p => p.type === planCategory);

  return (
    <div className="space-y-6 max-w-6xl mx-auto pb-12">
      {/* Active Subscription Status Banner */}
      <div className="p-6 rounded-3xl bg-white dark:bg-[#252330] border border-surface-borderLight dark:border-surface-borderDark shadow-sm flex flex-col md:flex-row items-start md:items-center justify-between gap-4">
        <div className="space-y-1">
          <div className="flex items-center space-x-2">
            <span className="text-[10px] font-black uppercase tracking-widest text-primary dark:text-primary-light">
              Current Membership Entitlement
            </span>
            <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-wider ${
              mySubscription?.status === 'active'
                ? 'bg-emerald-500/10 text-emerald-500 border border-emerald-500/20'
                : mySubscription?.status === 'expired'
                ? 'bg-rose-500/10 text-rose-500 border border-rose-500/20'
                : 'bg-primary/10 text-primary border border-primary/20'
            }`}>
              {mySubscription?.status === 'active' ? '● Active Tier' : mySubscription?.status === 'expired' ? 'Expired' : 'Free Starter Tier'}
            </span>
            <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold border ${
              razorpayMode === 'live'
                ? 'bg-emerald-500/10 text-emerald-500 border-emerald-500/20'
                : razorpayMode === 'test'
                ? 'bg-amber-500/10 text-amber-500 border-amber-500/20'
                : 'bg-rose-500/10 text-rose-500 border-rose-500/20'
            }`}>
              {razorpayMode === 'live'
                ? 'Razorpay Live Mode'
                : razorpayMode === 'test'
                ? 'Razorpay Test Mode'
                : 'Razorpay Unconfigured'}
            </span>
          </div>

          <h3 className="text-xl font-black text-textPrimary-light dark:text-textPrimary-dark">
            {mySubscription?.planName || (user?.subscriptionTier ? `${user.subscriptionTier.toUpperCase()} Plan` : 'Free Starter')}
          </h3>

          <div className="flex flex-wrap items-center gap-3 text-xs text-surface-mutedLight dark:text-surface-mutedDark pt-1">
            {mySubscription?.expiresAt && (
              <span className="flex items-center space-x-1">
                <Calendar size={13} className="text-primary" />
                <span>Renewal / Expiry: <strong>{new Date(mySubscription.expiresAt).toLocaleDateString()}</strong></span>
              </span>
            )}
            {mySubscription?.daysRemaining !== undefined && mySubscription?.daysRemaining > 0 && (
              <span className="flex items-center space-x-1">
                <Clock size={13} className="text-emerald-500" />
                <span className="text-emerald-500 font-bold">{mySubscription.daysRemaining} days remaining</span>
              </span>
            )}
            <span className="flex items-center space-x-1">
              <ShieldCheck size={13} className="text-primary" />
              <span>HMAC SHA-256 Verified Ledger</span>
            </span>
          </div>
        </div>

        <div className="flex items-center space-x-3 w-full md:w-auto">
          <button
            onClick={toggleHistory}
            className="flex-1 md:flex-initial px-4 py-2.5 rounded-2xl bg-surface-light dark:bg-[#1b1926] border border-surface-borderLight dark:border-surface-borderDark text-xs font-bold text-textPrimary-light dark:text-textPrimary-dark hover:border-primary transition-all flex items-center justify-center space-x-1.5"
          >
            <History size={14} className="text-primary" />
            <span>{showHistory ? 'Hide Ledger' : 'Payment History'}</span>
            {showHistory ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
          </button>
        </div>
      </div>

      {/* Cancellation Notice Alert */}
      {cancellationNotice && (
        <div className="p-4 rounded-2xl bg-amber-500/10 border border-amber-500/20 text-amber-500 text-xs font-bold flex items-center justify-between">
          <div className="flex items-center space-x-2">
            <AlertCircle size={16} />
            <span>{cancellationNotice}</span>
          </div>
          <button
            onClick={() => setCancellationNotice(null)}
            className="text-amber-500 hover:text-amber-600"
          >
            <X size={16} />
          </button>
        </div>
      )}

      {/* Payment Error Alert */}
      {paymentError && (
        <div className="p-4 rounded-2xl bg-rose-500/10 border border-rose-500/20 text-rose-500 text-xs font-bold flex items-center justify-between">
          <div className="flex items-center space-x-2">
            <AlertCircle size={16} />
            <span>{paymentError}</span>
          </div>
          <button
            onClick={() => setPaymentError(null)}
            className="text-rose-500 hover:text-rose-600"
          >
            <X size={16} />
          </button>
        </div>
      )}

      {/* Payment History Accordion Table */}
      {showHistory && (
        <div className="p-6 rounded-3xl bg-white dark:bg-[#252330] border border-surface-borderLight dark:border-surface-borderDark shadow-sm space-y-4">
          <div className="flex items-center justify-between">
            <div className="flex items-center space-x-2">
              <Receipt size={18} className="text-primary" />
              <h4 className="text-sm font-black text-textPrimary-light dark:text-textPrimary-dark">
                Verified Payment Transactions Ledger
              </h4>
            </div>
            <button
              onClick={fetchPaymentHistory}
              disabled={historyLoading}
              className="text-xs text-primary font-bold hover:underline flex items-center space-x-1"
            >
              <RefreshCw size={12} className={historyLoading ? 'animate-spin' : ''} />
              <span>Refresh</span>
            </button>
          </div>

          {historyLoading ? (
            <div className="py-8 text-center text-xs text-surface-mutedLight dark:text-surface-mutedDark">
              Loading payment ledger...
            </div>
          ) : paymentHistory.length === 0 ? (
            <div className="py-8 text-center text-xs text-surface-mutedLight dark:text-surface-mutedDark">
              No transactions recorded yet for this account.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-surface-borderLight dark:border-surface-borderDark text-[10px] font-black uppercase tracking-wider text-surface-mutedLight dark:text-surface-mutedDark">
                    <th className="py-2.5 px-3">Date</th>
                    <th className="py-2.5 px-3">Plan / Description</th>
                    <th className="py-2.5 px-3">Order / Payment ID</th>
                    <th className="py-2.5 px-3">Amount</th>
                    <th className="py-2.5 px-3">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-surface-borderLight dark:divide-surface-borderDark">
                  {paymentHistory.map((tx) => {
                    const txDate = tx.date || (tx as any).createdAt;
                    return (
                    <tr key={tx.id} className="hover:bg-surface-light dark:hover:bg-[#1b1926]/50">
                      <td className="py-3 px-3 text-surface-mutedLight dark:text-surface-mutedDark whitespace-nowrap">
                        {txDate ? `${new Date(txDate).toLocaleDateString()} ${new Date(txDate).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}` : '—'}
                      </td>
                      <td className="py-3 px-3 font-bold text-textPrimary-light dark:text-textPrimary-dark">
                        {tx.planName}
                        {tx.discountApplied && (
                          <span className="block text-[10px] text-emerald-500 font-semibold">
                            Code: {tx.discountCode || '50% Gym Collaboration'}
                          </span>
                        )}
                      </td>
                      <td className="py-3 px-3 font-mono text-[11px] text-surface-mutedLight dark:text-surface-mutedDark">
                        <div>{tx.razorpayPaymentId || 'Pending'}</div>
                        <div className="text-[10px] opacity-75">{tx.razorpayOrderId}</div>
                      </td>
                      <td className="py-3 px-3 font-black text-textPrimary-light dark:text-textPrimary-dark whitespace-nowrap">
                        ₹{tx.amountInr} {tx.currency}
                      </td>
                      <td className="py-3 px-3">
                        <span className={`inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-black uppercase tracking-wider ${
                          tx.status === 'success'
                            ? 'bg-emerald-500/10 text-emerald-500 border border-emerald-500/20'
                            : 'bg-rose-500/10 text-rose-500 border border-rose-500/20'
                        }`}>
                          {tx.status}
                        </span>
                      </td>
                    </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* Plans Header & Switcher */}
      <div className="text-center max-w-2xl mx-auto space-y-2 pt-4">
        <span className="text-[10px] font-black tracking-widest text-primary dark:text-primary-light uppercase">
          Commercial Tier Architecture
        </span>
        <h2 className="text-3xl font-black text-textPrimary-light dark:text-textPrimary-dark">
          Subscription Memberships
        </h2>
        <p className="text-xs text-surface-mutedLight dark:text-surface-mutedDark">
          Invest in your physical peak performance. Transparent billing with zero virtual coins or hidden microtransactions.
        </p>

        {/* Category Switcher */}
        <div className="inline-flex p-1 rounded-2xl bg-white dark:bg-[#252330] border border-surface-borderLight dark:border-surface-borderDark mt-3">
          <button
            onClick={() => setPlanCategory('individual')}
            className={`px-4 py-1.5 rounded-xl text-xs font-bold transition-all ${
              planCategory === 'individual'
                ? 'bg-primary text-white shadow-sm'
                : 'text-surface-mutedLight dark:text-surface-mutedDark hover:text-textPrimary-light dark:hover:text-textPrimary-dark'
            }`}
          >
            Individual Athlete Plans
          </button>
          <button
            onClick={() => setPlanCategory('gym_collaboration')}
            className={`px-4 py-1.5 rounded-xl text-xs font-bold transition-all ${
              planCategory === 'gym_collaboration'
                ? 'bg-primary text-white shadow-sm'
                : 'text-surface-mutedLight dark:text-surface-mutedDark hover:text-textPrimary-light dark:hover:text-textPrimary-dark'
            }`}
          >
            Commercial Gym Partnerships
          </button>
        </div>
      </div>

      {/* Gym Collaboration 50% Discount Voucher Dock */}
      {planCategory === 'individual' && (
        <div className="max-w-xl mx-auto p-4 rounded-3xl bg-white dark:bg-[#252330] border border-surface-borderLight dark:border-surface-borderDark shadow-sm flex flex-col sm:flex-row items-center justify-between gap-3">
          <div className="flex items-center space-x-2 text-xs">
            <Tag size={16} className="text-primary" />
            <span className="font-bold text-textPrimary-light dark:text-textPrimary-dark">
              Affiliated Gym Code (50% Off):
            </span>
          </div>

          <div className="flex w-full sm:w-auto space-x-2">
            <input
              type="text"
              value={discountCode}
              onChange={(e) => setDiscountCode(e.target.value.toUpperCase())}
              placeholder="e.g. APEX50"
              className="px-3 py-1.5 rounded-xl bg-surface-light dark:bg-[#1b1926] border border-surface-borderLight dark:border-surface-borderDark text-xs font-bold uppercase w-32 focus:outline-none focus:border-primary"
            />
            <button
              onClick={handleApplyDiscount}
              className="px-3 py-1.5 rounded-xl bg-primary text-white text-xs font-bold hover:bg-primary-hover transition-colors"
            >
              Apply
            </button>
          </div>
        </div>
      )}

      {discountInfo && (
        <div className="max-w-xl mx-auto p-3 rounded-2xl bg-emerald-500/10 border border-emerald-500/20 text-emerald-500 text-xs font-bold flex items-center justify-center space-x-2">
          <CheckCircle2 size={16} />
          <span>{discountInfo.message}</span>
        </div>
      )}

      {discountError && (
        <div className="max-w-xl mx-auto p-3 rounded-2xl bg-rose-500/10 border border-rose-500/20 text-rose-500 text-xs text-center font-bold">
          {discountError}
        </div>
      )}

      {/* Plans Grid */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-6 max-w-6xl mx-auto">
        {filteredPlans.map((plan) => {
          let price = plan.priceInr;
          let isDiscounted = false;

          if (discountInfo?.valid && plan.priceInr > 0) {
            price = Math.round(plan.priceInr * 0.5);
            isDiscounted = true;
          }

          const isCurrentTier =
            (plan.id.includes('annual') && user?.subscriptionTier === 'annual') ||
            (plan.id.includes('quarterly') && user?.subscriptionTier === 'quarterly') ||
            (plan.id.includes('monthly') && user?.subscriptionTier === 'monthly') ||
            (plan.id.includes('free') && (!user?.subscriptionTier || user?.subscriptionTier === 'free'));

          return (
            <div
              key={plan.id}
              className={`p-6 md:p-8 rounded-3xl bg-white dark:bg-[#252330] border flex flex-col justify-between relative transition-all shadow-sm ${
                plan.popular
                  ? 'border-primary ring-2 ring-primary/40 shadow-xl'
                  : 'border-surface-borderLight dark:border-surface-borderDark'
              }`}
            >
              {plan.popular && (
                <span className="absolute -top-3 left-1/2 -translate-x-1/2 px-3 py-0.5 rounded-full text-[10px] font-black uppercase tracking-wider bg-primary text-white shadow-sm">
                  Most Popular
                </span>
              )}

              <div>
                <span className="text-[10px] font-black uppercase tracking-widest text-surface-mutedLight dark:text-surface-mutedDark block">
                  {plan.billingCycle} Billing
                </span>
                <h3 className="text-xl font-black text-textPrimary-light dark:text-textPrimary-dark mt-1">
                  {plan.name}
                </h3>

                <div className="my-4">
                  {isDiscounted && (
                    <span className="text-xs line-through text-surface-mutedLight dark:text-surface-mutedDark block">
                      ₹{plan.priceInr}
                    </span>
                  )}
                  <div className="flex items-baseline space-x-1">
                    <span className="text-3xl font-black text-textPrimary-light dark:text-textPrimary-dark">
                      ₹{price}
                    </span>
                    <span className="text-xs text-surface-mutedLight dark:text-surface-mutedDark">
                      / {plan.billingCycle}
                    </span>
                  </div>
                  {isDiscounted && (
                    <span className="inline-block mt-1 text-[10px] font-black px-2 py-0.5 rounded bg-emerald-500/10 text-emerald-500">
                      50% Gym Collaboration Applied
                    </span>
                  )}
                </div>

                <div className="space-y-2.5 pt-4 border-t border-surface-borderLight dark:border-surface-borderDark">
                  {plan.features.map((feat, idx) => (
                    <div key={idx} className="flex items-start space-x-2 text-xs">
                      <Check size={15} className="text-primary dark:text-primary-light flex-shrink-0 mt-0.5" />
                      <span className="text-surface-mutedLight dark:text-surface-mutedDark font-medium leading-relaxed">
                        {feat}
                      </span>
                    </div>
                  ))}
                </div>
              </div>

              <button
                onClick={() => handleCheckout(plan)}
                disabled={checkoutLoading || isCurrentTier}
                className={`w-full mt-6 py-3 rounded-2xl text-xs font-bold flex items-center justify-center space-x-1.5 transition-transform active:scale-95 disabled:opacity-50 disabled:cursor-not-allowed ${
                  isCurrentTier
                    ? 'bg-surface-light dark:bg-[#1b1926] text-surface-mutedLight dark:text-surface-mutedDark border border-surface-borderLight dark:border-surface-borderDark'
                    : 'gradient-btn-primary text-white shadow-lg'
                }`}
              >
                {isCurrentTier ? (
                  <>
                    <Lock size={14} />
                    <span>Active Current Tier</span>
                  </>
                ) : checkoutLoading ? (
                  <>
                    <RefreshCw size={14} className="animate-spin" />
                    <span>Initializing Test Gateway...</span>
                  </>
                ) : (
                  <>
                    <CreditCard size={15} />
                    <span>Select {plan.name}</span>
                  </>
                )}
              </button>
            </div>
          );
        })}
      </div>

      {/* Payment Success Receipt Modal */}
      {paymentSuccess && (
        <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-white dark:bg-[#252330] rounded-3xl p-6 md:p-8 max-w-md w-full shadow-2xl border border-surface-borderLight dark:border-surface-borderDark space-y-4 text-center">
            <div className="w-16 h-16 rounded-full bg-emerald-500/10 text-emerald-500 flex items-center justify-center mx-auto">
              <CheckCircle2 size={36} />
            </div>
            <h3 className="text-xl font-black text-textPrimary-light dark:text-textPrimary-dark">
              Payment Confirmed & Verified
            </h3>
            <p className="text-xs text-surface-mutedLight dark:text-surface-mutedDark">
              Your transaction was verified via Razorpay HMAC SHA-256 server-side verification.
            </p>

            <div className="p-4 rounded-2xl bg-surface-light dark:bg-[#1b1926] text-xs space-y-2 text-left border border-surface-borderLight dark:border-surface-borderDark">
              <div className="flex justify-between">
                <span className="text-surface-mutedLight dark:text-surface-mutedDark">Invoice Ref:</span>
                <span className="font-mono font-bold text-textPrimary-light dark:text-textPrimary-dark">{paymentSuccess.id}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-surface-mutedLight dark:text-surface-mutedDark">Razorpay Payment ID:</span>
                <span className="font-mono font-bold text-primary dark:text-primary-light">{paymentSuccess.razorpayPaymentId}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-surface-mutedLight dark:text-surface-mutedDark">Order Ref:</span>
                <span className="font-mono text-surface-mutedLight dark:text-surface-mutedDark">{paymentSuccess.razorpayOrderId}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-surface-mutedLight dark:text-surface-mutedDark">Plan:</span>
                <span className="font-bold text-textPrimary-light dark:text-textPrimary-dark">{paymentSuccess.planName}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-surface-mutedLight dark:text-surface-mutedDark">Amount Paid:</span>
                <span className="font-black text-emerald-500">₹{paymentSuccess.amountInr} {paymentSuccess.currency}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-surface-mutedLight dark:text-surface-mutedDark">Mode:</span>
                <span className={`font-bold uppercase text-[10px] ${
                  lastOrderMode === 'live' ? 'text-emerald-500' : 'text-amber-500'
                }`}>
                  {lastOrderMode === 'live' ? 'Live Mode' : 'Test Mode'}
                </span>
              </div>
            </div>

            <button
              onClick={() => {
                setPaymentSuccess(null);
                onNavigate('home');
              }}
              className="w-full py-3 rounded-2xl gradient-btn-primary text-white text-xs font-bold"
            >
              Return to Dashboard
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
