import React, { useEffect, useState } from 'react';
import { CheckCircle2, XCircle, ArrowLeft, Loader2 } from 'lucide-react';
import { api } from '../../services/api';

interface VerifyEmailScreenProps {
  onNavigate: (screen: string) => void;
  token?: string;
}

export const VerifyEmailScreen: React.FC<VerifyEmailScreenProps> = ({ onNavigate, token: initialToken }) => {
  const [token, setToken] = useState(initialToken || '');
  const [status, setStatus] = useState<'idle' | 'loading' | 'success' | 'error'>('idle');
  const [message, setMessage] = useState('');

  useEffect(() => {
    // Check if token is in URL query parameters
    const params = new URLSearchParams(window.location.search);
    const queryToken = params.get('token');
    const activeToken = queryToken || initialToken;

    if (activeToken) {
      setToken(activeToken);
      performVerification(activeToken);
    }
  }, [initialToken]);

  const performVerification = async (verifyToken: string) => {
    setStatus('loading');
    setMessage('');
    try {
      const res = await api.verifyEmail(verifyToken);
      setStatus('success');
      setMessage(res.message || 'Your email address has been verified!');
    } catch (err: any) {
      setStatus('error');
      setMessage(err.message || 'Verification token is invalid or expired.');
    }
  };

  const handleManualSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!token.trim()) return;
    performVerification(token.trim());
  };

  return (
    <div className="min-h-[80vh] flex flex-col justify-center max-w-md mx-auto px-4">
      <div className="bg-white dark:bg-[#252330] rounded-3xl p-6 md:p-8 shadow-sm border border-surface-borderLight dark:border-surface-borderDark text-center">
        <button
          onClick={() => onNavigate('login')}
          className="flex items-center space-x-1 text-xs text-surface-mutedLight dark:text-surface-mutedDark hover:text-primary mb-6 transition-colors"
        >
          <ArrowLeft size={16} />
          <span>Back to Sign In</span>
        </button>

        <h2 className="text-2xl font-black text-textPrimary-light dark:text-textPrimary-dark mb-2">
          Verify Your Email
        </h2>
        <p className="text-xs text-surface-mutedLight dark:text-surface-mutedDark mb-6">
          Confirming your email unlocks all features, challenges, and gym entitlements.
        </p>

        {status === 'loading' && (
          <div className="py-8 flex flex-col items-center space-y-3">
            <Loader2 className="animate-spin text-primary" size={40} />
            <p className="text-xs font-bold text-surface-mutedLight dark:text-surface-mutedDark">
              Verifying security token...
            </p>
          </div>
        )}

        {status === 'success' && (
          <div className="p-5 rounded-2xl bg-emerald-500/10 border border-emerald-500/20 space-y-3">
            <CheckCircle2 size={44} className="text-emerald-500 mx-auto" />
            <h4 className="text-sm font-bold text-textPrimary-light dark:text-textPrimary-dark">
              Email Verified!
            </h4>
            <p className="text-xs text-surface-mutedLight dark:text-surface-mutedDark">
              {message}
            </p>
            <button
              onClick={() => onNavigate('login')}
              className="mt-3 w-full py-2.5 rounded-xl gradient-btn-primary text-white text-xs font-bold"
            >
              Proceed to Sign In
            </button>
          </div>
        )}

        {status === 'error' && (
          <div className="p-5 rounded-2xl bg-red-500/10 border border-red-500/20 space-y-3">
            <XCircle size={44} className="text-red-500 mx-auto" />
            <h4 className="text-sm font-bold text-red-500">
              Verification Failed
            </h4>
            <p className="text-xs text-surface-mutedLight dark:text-surface-mutedDark">
              {message}
            </p>
            <button
              onClick={() => setStatus('idle')}
              className="mt-2 text-xs font-bold text-primary hover:underline"
            >
              Try entering token manually
            </button>
          </div>
        )}

        {status === 'idle' && (
          <form onSubmit={handleManualSubmit} className="space-y-4 text-left">
            <div>
              <label className="block text-xs font-bold mb-1.5 text-textPrimary-light dark:text-textPrimary-dark">
                Verification Token
              </label>
              <input
                type="text"
                value={token}
                onChange={(e) => setToken(e.target.value)}
                placeholder="Paste token from verification email"
                className="w-full px-4 py-2.5 rounded-xl bg-surface-light dark:bg-[#1b1926] border border-surface-borderLight dark:border-surface-borderDark text-xs focus:outline-none focus:ring-2 focus:ring-primary"
                required
              />
            </div>

            <button
              type="submit"
              className="w-full py-3 rounded-xl gradient-btn-primary text-white font-bold text-xs transition-transform active:scale-95"
            >
              Verify Account
            </button>
          </form>
        )}
      </div>
    </div>
  );
};
