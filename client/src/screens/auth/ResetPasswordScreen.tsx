import React, { useState } from 'react';
import { Lock, ArrowLeft, CheckCircle2, Eye, EyeOff } from 'lucide-react';
import { api } from '../../services/api';

interface ResetPasswordScreenProps {
  onNavigate: (screen: string) => void;
  token?: string;
}

export const ResetPasswordScreen: React.FC<ResetPasswordScreenProps> = ({ onNavigate, token: initialToken }) => {
  const [token, setToken] = useState(initialToken || '');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');

    if (!token) {
      setError('Password reset token is required.');
      return;
    }

    if (newPassword.length < 6) {
      setError('Password must be at least 6 characters long.');
      return;
    }

    if (newPassword !== confirmPassword) {
      setError('Passwords do not match.');
      return;
    }

    setLoading(true);
    try {
      await api.resetPassword(token, newPassword);
      setSubmitted(true);
    } catch (err: any) {
      setError(err.message || 'Failed to update password. The link or token may have expired.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-[80vh] flex flex-col justify-center max-w-md mx-auto px-4">
      <div className="bg-white dark:bg-[#252330] rounded-3xl p-6 md:p-8 shadow-sm border border-surface-borderLight dark:border-surface-borderDark">
        <button
          onClick={() => onNavigate('login')}
          className="flex items-center space-x-1 text-xs text-surface-mutedLight dark:text-surface-mutedDark hover:text-primary mb-6 transition-colors"
        >
          <ArrowLeft size={16} />
          <span>Back to Sign In</span>
        </button>

        <h2 className="text-2xl font-black text-textPrimary-light dark:text-textPrimary-dark">
          Set New Password
        </h2>
        <p className="text-xs text-surface-mutedLight dark:text-surface-mutedDark mt-1 mb-6">
          Enter your reset verification token and choose a new, secure password.
        </p>

        {submitted ? (
          <div className="p-5 rounded-2xl bg-emerald-500/10 border border-emerald-500/20 text-center space-y-3">
            <CheckCircle2 size={40} className="text-emerald-500 mx-auto" />
            <h4 className="text-sm font-bold text-textPrimary-light dark:text-textPrimary-dark">
              Password Updated Successfully
            </h4>
            <p className="text-xs text-surface-mutedLight dark:text-surface-mutedDark">
              Your password has been changed. You can now sign in using your new credentials.
            </p>
            <button
              onClick={() => onNavigate('login')}
              className="mt-3 w-full py-2.5 rounded-xl gradient-btn-primary text-white text-xs font-bold"
            >
              Sign In Now
            </button>
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="space-y-4">
            {error && (
              <div className="p-3 rounded-xl bg-red-500/10 border border-red-500/20 text-red-500 text-xs">
                {error}
              </div>
            )}

            <div>
              <label className="block text-xs font-bold mb-1.5 text-textPrimary-light dark:text-textPrimary-dark">
                Reset Token
              </label>
              <input
                type="text"
                value={token}
                onChange={(e) => setToken(e.target.value)}
                placeholder="Enter reset token from email"
                className="w-full px-4 py-2.5 rounded-xl bg-surface-light dark:bg-[#1b1926] border border-surface-borderLight dark:border-surface-borderDark text-xs focus:outline-none focus:ring-2 focus:ring-primary"
                required
              />
            </div>

            <div>
              <label className="block text-xs font-bold mb-1.5 text-textPrimary-light dark:text-textPrimary-dark">
                New Password
              </label>
              <div className="relative">
                <Lock className="absolute left-3 top-3 text-surface-mutedLight dark:text-surface-mutedDark" size={16} />
                <input
                  type={showPassword ? 'text' : 'password'}
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  placeholder="At least 6 characters"
                  className="w-full pl-10 pr-10 py-2.5 rounded-xl bg-surface-light dark:bg-[#1b1926] border border-surface-borderLight dark:border-surface-borderDark text-xs focus:outline-none focus:ring-2 focus:ring-primary"
                  required
                />
                <button
                  type="button"
                  onClick={() => setShowPassword(!showPassword)}
                  className="absolute right-3 top-3 text-surface-mutedLight dark:text-surface-mutedDark"
                >
                  {showPassword ? <EyeOff size={16} /> : <Eye size={16} />}
                </button>
              </div>
            </div>

            <div>
              <label className="block text-xs font-bold mb-1.5 text-textPrimary-light dark:text-textPrimary-dark">
                Confirm New Password
              </label>
              <div className="relative">
                <Lock className="absolute left-3 top-3 text-surface-mutedLight dark:text-surface-mutedDark" size={16} />
                <input
                  type={showPassword ? 'text' : 'password'}
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  placeholder="Re-enter new password"
                  className="w-full pl-10 pr-4 py-2.5 rounded-xl bg-surface-light dark:bg-[#1b1926] border border-surface-borderLight dark:border-surface-borderDark text-xs focus:outline-none focus:ring-2 focus:ring-primary"
                  required
                />
              </div>
            </div>

            <button
              type="submit"
              disabled={loading}
              className="w-full py-3 rounded-xl gradient-btn-primary text-white font-bold text-xs transition-transform active:scale-95 disabled:opacity-50"
            >
              {loading ? 'Updating Password...' : 'Update Password'}
            </button>
          </form>
        )}
      </div>
    </div>
  );
};
