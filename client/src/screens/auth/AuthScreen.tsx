import React, { useEffect, useState } from 'react';
import {
  Mail,
  Lock,
  User,
  ArrowRight,
  ShieldCheck,
  Sparkles,
  Loader2,
  CheckCircle2,
  RefreshCw,
  Eye,
  EyeOff
} from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { api } from '../../services/api';
import { UserProfile } from '../../types';

interface AuthScreenProps {
  onNavigate: (screen: string, param?: string) => void;
  initialMode?: 'signin' | 'signup';
  onAuthenticated?: (user: UserProfile) => void;
}

export const AuthScreen: React.FC<AuthScreenProps> = ({
  onNavigate,
  initialMode = 'signin',
  onAuthenticated
}) => {
  const { login, register, loginWithGoogle, refreshUser } = useAuth();
  const [mode, setMode] = useState<'signin' | 'signup' | 'verify-otp'>(initialMode);
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [otp, setOtp] = useState('');
  const [resendCooldown, setResendCooldown] = useState(0);
  const [error, setError] = useState('');
  const [successMsg, setSuccessMsg] = useState('');
  const [loading, setLoading] = useState(false);
  const [googleLoading, setGoogleLoading] = useState(false);

  useEffect(() => {
    setMode(initialMode);
    setError('');
    setSuccessMsg('');
  }, [initialMode]);

  useEffect(() => {
    if (resendCooldown <= 0) return;
    const timer = setInterval(() => {
      setResendCooldown((prev) => (prev > 0 ? prev - 1 : 0));
    }, 1000);
    return () => clearInterval(timer);
  }, [resendCooldown]);

  const finishAuth = (authedUser: UserProfile) => {
    if (onAuthenticated) {
      onAuthenticated(authedUser);
    } else if (authedUser.role === 'super_admin') {
      onNavigate('admin');
    } else if (authedUser.role === 'gym_owner') {
      onNavigate('gym-manage');
    } else if (authedUser.subRoles?.includes('trainer')) {
      onNavigate('trainer-dashboard');
    } else {
      onNavigate('home');
    }
  };

  const handleSignIn = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!email.trim() || !password) {
      setError('Please enter your email address and password.');
      return;
    }

    setLoading(true);
    setError('');
    setSuccessMsg('');
    try {
      const authedUser = await login(email.trim(), password);
      finishAuth(authedUser);
    } catch (err: any) {
      const msg = err?.message || 'Authentication failed. Please check your credentials.';
      if (msg.toLowerCase().includes('verify your email') || msg.toLowerCase().includes('otp')) {
        setMode('verify-otp');
        setSuccessMsg('Please enter the 6-digit verification code sent to your email.');
      } else {
        setError(msg);
      }
    } finally {
      setLoading(false);
    }
  };

  const handleCreateAccount = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!fullName.trim() || !email.trim() || !password || !confirmPassword) {
      setError('All fields are required to create your account.');
      return;
    }
    if (password.length < 10) {
      setError('Password must be at least 10 characters long.');
      return;
    }
    if (password !== confirmPassword) {
      setError('Passwords do not match.');
      return;
    }

    setLoading(true);
    setError('');
    setSuccessMsg('');
    try {
      const res = await register({
        fullName: fullName.trim(),
        email: email.trim(),
        password
      });
      if (res.requiresOtpVerification) {
        setMode('verify-otp');
        setResendCooldown(60);
        setSuccessMsg(`A 6-digit verification code has been sent to ${email.trim()}.`);
      } else if (res.user) {
        finishAuth(res.user);
      }
    } catch (err: any) {
      setError(err?.message || 'Account creation failed. Please try again.');
    } finally {
      setLoading(false);
    }
  };

  const handleVerifyOtp = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = otp.replace(/\D/g, '');
    if (cleaned.length !== 6) {
      setError('Please enter the 6-digit numeric verification code.');
      return;
    }

    setLoading(true);
    setError('');
    setSuccessMsg('');
    try {
      const res = await api.verifyEmailOtp(email.trim(), cleaned);
      if (res.token && res.user) {
        api.setToken(res.token, res.user.id);
        const refreshed = await refreshUser();
        finishAuth(refreshed || res.user);
      } else {
        setSuccessMsg('Email verified! You can now sign in.');
        setMode('signin');
      }
    } catch (err: any) {
      setError(err?.message || 'Invalid or expired verification code.');
    } finally {
      setLoading(false);
    }
  };

  const handleResendOtp = async () => {
    if (resendCooldown > 0 || !email.trim()) return;
    setLoading(true);
    setError('');
    setSuccessMsg('');
    try {
      await api.resendEmailOtp(email.trim());
      setResendCooldown(60);
      setSuccessMsg('A new 6-digit verification code has been dispatched to your email.');
    } catch (err: any) {
      setError(err?.message || 'Unable to resend verification code right now.');
    } finally {
      setLoading(false);
    }
  };

  const handleGoogleAuth = async () => {
    setGoogleLoading(true);
    setError('');
    setSuccessMsg('');
    try {
      const authedUser = await loginWithGoogle();
      finishAuth(authedUser);
    } catch (err: any) {
      setError(err?.message || 'Google authentication failed.');
    } finally {
      setGoogleLoading(false);
    }
  };

  return (
    <div className="min-h-screen w-full bg-[#09080f] text-slate-100 flex items-center justify-center px-4 py-10 relative overflow-hidden">
      {/* Solo Leveling Violet Energy Aura */}
      <div className="pointer-events-none fixed inset-0 overflow-hidden">
        <div className="absolute -top-40 -left-32 w-[480px] h-[480px] rounded-full bg-violet-700/20 blur-[130px]" />
        <div className="absolute -bottom-44 -right-32 w-[520px] h-[520px] rounded-full bg-indigo-600/20 blur-[140px]" />
      </div>

      <div className="w-full max-w-md relative z-10">
        {/* Brand Header */}
        <div className="text-center mb-7">
          <div className="w-16 h-16 rounded-2xl bg-gradient-to-br from-violet-600 via-purple-600 to-indigo-600 flex items-center justify-center text-white text-2xl font-black mx-auto mb-4 shadow-2xl shadow-violet-600/40 ring-1 ring-violet-400/30">
            SH
          </div>
          <div className="inline-flex items-center space-x-1.5 px-3 py-1 rounded-full bg-violet-500/10 border border-violet-500/25 text-violet-300 text-[10px] font-bold uppercase tracking-widest mb-3">
            <Sparkles size={12} />
            <span>System Awakening Portal</span>
          </div>
          <h1 className="text-2xl sm:text-3xl font-black tracking-tight text-white">
            Shadow Hunter Fitness
          </h1>
          <p className="text-xs text-slate-400 mt-1.5">
            Commercial Multi-Tenant Athletic &amp; Performance Platform
          </p>
        </div>

        {/* Auth Card */}
        <div className="bg-[#13111c]/90 backdrop-blur-xl rounded-3xl p-6 sm:p-8 border border-violet-500/20 shadow-2xl shadow-black/60">
          {mode !== 'verify-otp' && (
            <div className="grid grid-cols-2 gap-1.5 p-1 rounded-2xl bg-[#0b0a12] border border-white/5 mb-6">
              <button
                type="button"
                onClick={() => {
                  setMode('signin');
                  setError('');
                  setSuccessMsg('');
                }}
                className={`py-2.5 rounded-xl text-xs font-bold transition-all ${
                  mode === 'signin'
                    ? 'bg-gradient-to-r from-violet-600 to-indigo-600 text-white shadow-lg shadow-violet-600/30'
                    : 'text-slate-400 hover:text-white'
                }`}
              >
                Sign In
              </button>
              <button
                type="button"
                onClick={() => {
                  setMode('signup');
                  setError('');
                  setSuccessMsg('');
                }}
                className={`py-2.5 rounded-xl text-xs font-bold transition-all ${
                  mode === 'signup'
                    ? 'bg-gradient-to-r from-violet-600 to-indigo-600 text-white shadow-lg shadow-violet-600/30'
                    : 'text-slate-400 hover:text-white'
                }`}
              >
                Create Account
              </button>
            </div>
          )}

          {error && (
            <div className="mb-5 p-3.5 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-300 text-xs font-medium">
              {error}
            </div>
          )}

          {successMsg && (
            <div className="mb-5 p-3.5 rounded-xl bg-emerald-500/10 border border-emerald-500/30 text-emerald-300 text-xs font-medium flex items-start space-x-2">
              <CheckCircle2 size={16} className="shrink-0 mt-0.5" />
              <span>{successMsg}</span>
            </div>
          )}

          {mode === 'signin' && (
            <form onSubmit={handleSignIn} className="space-y-4">
              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1.5">
                  Email Address
                </label>
                <div className="relative">
                  <Mail className="absolute left-3.5 top-3 text-slate-500" size={17} />
                  <input
                    type="email"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="hunter@shadowfitness.com"
                    autoComplete="email"
                    className="w-full pl-10 pr-4 py-2.5 rounded-xl bg-[#0b0a12] border border-white/10 text-sm text-white placeholder-slate-500 focus:outline-none focus:ring-2 focus:ring-violet-500 focus:border-transparent"
                    required
                  />
                </div>
              </div>

              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <label className="text-xs font-semibold text-slate-300">Password</label>
                  <button
                    type="button"
                    onClick={() => onNavigate('forgot-password')}
                    className="text-[11px] font-semibold text-violet-400 hover:text-violet-300 hover:underline"
                  >
                    Forgot Password?
                  </button>
                </div>
                <div className="relative">
                  <Lock className="absolute left-3.5 top-3 text-slate-500" size={17} />
                  <input
                    type={showPassword ? 'text' : 'password'}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="••••••••••••"
                    autoComplete="current-password"
                    className="w-full pl-10 pr-10 py-2.5 rounded-xl bg-[#0b0a12] border border-white/10 text-sm text-white placeholder-slate-500 focus:outline-none focus:ring-2 focus:ring-violet-500 focus:border-transparent"
                    required
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword(!showPassword)}
                    className="absolute right-3 top-2.5 text-slate-500 hover:text-slate-300"
                    aria-label="Toggle password visibility"
                  >
                    {showPassword ? <EyeOff size={17} /> : <Eye size={17} />}
                  </button>
                </div>
              </div>

              <button
                type="submit"
                disabled={loading || googleLoading}
                className="w-full py-3 rounded-xl bg-gradient-to-r from-violet-600 to-indigo-600 hover:from-violet-500 hover:to-indigo-500 text-white font-bold text-sm flex items-center justify-center space-x-2 shadow-lg shadow-violet-600/25 transition-all active:scale-[0.99] disabled:opacity-50"
              >
                {loading ? <Loader2 size={17} className="animate-spin" /> : null}
                <span>{loading ? 'Signing In...' : 'Sign In'}</span>
                {!loading && <ArrowRight size={16} />}
              </button>
            </form>
          )}

          {mode === 'signup' && (
            <form onSubmit={handleCreateAccount} className="space-y-4">
              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1.5">
                  Full Name
                </label>
                <div className="relative">
                  <User className="absolute left-3.5 top-3 text-slate-500" size={17} />
                  <input
                    type="text"
                    value={fullName}
                    onChange={(e) => setFullName(e.target.value)}
                    placeholder="Sung Jin-Woo"
                    autoComplete="name"
                    className="w-full pl-10 pr-4 py-2.5 rounded-xl bg-[#0b0a12] border border-white/10 text-sm text-white placeholder-slate-500 focus:outline-none focus:ring-2 focus:ring-violet-500 focus:border-transparent"
                    required
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1.5">
                  Email Address
                </label>
                <div className="relative">
                  <Mail className="absolute left-3.5 top-3 text-slate-500" size={17} />
                  <input
                    type="email"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="hunter@shadowfitness.com"
                    autoComplete="email"
                    className="w-full pl-10 pr-4 py-2.5 rounded-xl bg-[#0b0a12] border border-white/10 text-sm text-white placeholder-slate-500 focus:outline-none focus:ring-2 focus:ring-violet-500 focus:border-transparent"
                    required
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1.5">
                  Password (min. 10 characters)
                </label>
                <div className="relative">
                  <Lock className="absolute left-3.5 top-3 text-slate-500" size={17} />
                  <input
                    type={showPassword ? 'text' : 'password'}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="At least 10 characters"
                    autoComplete="new-password"
                    className="w-full pl-10 pr-10 py-2.5 rounded-xl bg-[#0b0a12] border border-white/10 text-sm text-white placeholder-slate-500 focus:outline-none focus:ring-2 focus:ring-violet-500 focus:border-transparent"
                    required
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword(!showPassword)}
                    className="absolute right-3 top-2.5 text-slate-500 hover:text-slate-300"
                    aria-label="Toggle password visibility"
                  >
                    {showPassword ? <EyeOff size={17} /> : <Eye size={17} />}
                  </button>
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1.5">
                  Confirm Password
                </label>
                <div className="relative">
                  <Lock className="absolute left-3.5 top-3 text-slate-500" size={17} />
                  <input
                    type={showPassword ? 'text' : 'password'}
                    value={confirmPassword}
                    onChange={(e) => setConfirmPassword(e.target.value)}
                    placeholder="Re-enter password"
                    autoComplete="new-password"
                    className="w-full pl-10 pr-4 py-2.5 rounded-xl bg-[#0b0a12] border border-white/10 text-sm text-white placeholder-slate-500 focus:outline-none focus:ring-2 focus:ring-violet-500 focus:border-transparent"
                    required
                  />
                </div>
              </div>

              <button
                type="submit"
                disabled={loading || googleLoading}
                className="w-full py-3 rounded-xl bg-gradient-to-r from-violet-600 to-indigo-600 hover:from-violet-500 hover:to-indigo-500 text-white font-bold text-sm flex items-center justify-center space-x-2 shadow-lg shadow-violet-600/25 transition-all active:scale-[0.99] disabled:opacity-50"
              >
                {loading ? <Loader2 size={17} className="animate-spin" /> : null}
                <span>{loading ? 'Creating Account...' : 'Create Account'}</span>
                {!loading && <ArrowRight size={16} />}
              </button>
            </form>
          )}

          {mode === 'verify-otp' && (
            <form onSubmit={handleVerifyOtp} className="space-y-4">
              <div className="text-center mb-2">
                <ShieldCheck size={34} className="text-violet-400 mx-auto mb-2" />
                <h2 className="text-lg font-extrabold text-white">Verify Your Email</h2>
                <p className="text-xs text-slate-400 mt-1">
                  Enter the 6-digit security code sent to <span className="text-violet-300 font-semibold">{email}</span>
                </p>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1.5">
                  6-Digit Verification Code
                </label>
                <input
                  type="text"
                  inputMode="numeric"
                  maxLength={6}
                  value={otp}
                  onChange={(e) => setOtp(e.target.value.replace(/\D/g, '').slice(0, 6))}
                  placeholder="000000"
                  className="w-full px-4 py-3 rounded-xl bg-[#0b0a12] border border-violet-500/30 text-center text-2xl font-black tracking-[0.5em] text-white placeholder-slate-600 focus:outline-none focus:ring-2 focus:ring-violet-500"
                  required
                />
              </div>

              <button
                type="submit"
                disabled={loading}
                className="w-full py-3 rounded-xl bg-gradient-to-r from-violet-600 to-indigo-600 hover:from-violet-500 hover:to-indigo-500 text-white font-bold text-sm flex items-center justify-center space-x-2 disabled:opacity-50"
              >
                {loading ? <Loader2 size={17} className="animate-spin" /> : null}
                <span>{loading ? 'Verifying...' : 'Verify & Activate Account'}</span>
              </button>

              <div className="flex items-center justify-between pt-2 text-xs">
                <button
                  type="button"
                  onClick={handleResendOtp}
                  disabled={resendCooldown > 0 || loading}
                  className="inline-flex items-center space-x-1.5 font-semibold text-violet-400 hover:text-violet-300 disabled:text-slate-500"
                >
                  <RefreshCw size={13} />
                  <span>
                    {resendCooldown > 0 ? `Resend code in ${resendCooldown}s` : 'Resend 6-digit code'}
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setMode('signin');
                    setOtp('');
                    setError('');
                    setSuccessMsg('');
                  }}
                  className="text-slate-400 hover:text-white font-semibold"
                >
                  Back to Sign In
                </button>
              </div>
            </form>
          )}

          {mode !== 'verify-otp' && (
            <>
              <div className="relative my-6">
                <div className="absolute inset-0 flex items-center">
                  <div className="w-full border-t border-white/10" />
                </div>
                <div className="relative flex justify-center text-[11px] uppercase tracking-wider">
                  <span className="px-3 bg-[#13111c] text-slate-500 font-semibold">or</span>
                </div>
              </div>

              <button
                type="button"
                onClick={handleGoogleAuth}
                disabled={loading || googleLoading}
                className="w-full py-2.5 px-4 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-white font-semibold text-xs flex items-center justify-center space-x-2.5 transition-all disabled:opacity-50"
              >
                {googleLoading ? (
                  <Loader2 size={16} className="animate-spin text-violet-400" />
                ) : (
                  <svg className="w-4 h-4" viewBox="0 0 24 24" aria-hidden="true">
                    <path
                      fill="#EA4335"
                      d="M12 5.04c1.94 0 3.68.67 5.05 1.98l3.77-3.77C18.54 1.19 15.54 0 12 0 7.31 0 3.25 2.69 1.27 6.61l4.39 3.41C6.71 6.86 9.14 5.04 12 5.04z"
                    />
                    <path
                      fill="#4285F4"
                      d="M23.49 12.27c0-.79-.07-1.54-.2-2.27H12v4.51h6.47c-.29 1.48-1.14 2.73-2.4 3.58l3.71 2.88c2.17-2 3.71-4.94 3.71-8.7z"
                    />
                    <path
                      fill="#FBBC05"
                      d="M5.66 14.98A7.18 7.18 0 0 1 5.28 12c0-1.04.19-2.04.51-2.98L1.4 5.61A11.97 11.97 0 0 0 0 12c0 1.94.46 3.77 1.27 5.39l4.39-3.41z"
                    />
                    <path
                      fill="#34A853"
                      d="M12 24c3.24 0 5.95-1.07 7.94-2.91l-3.71-2.88c-1.07.72-2.44 1.15-4.23 1.15-2.86 0-5.29-1.82-6.34-4.38L1.27 18.39C3.25 22.31 7.31 24 12 24z"
                    />
                  </svg>
                )}
                <span>
                  {mode === 'signin' ? 'Continue with Google' : 'Sign up with Google'}
                </span>
              </button>
            </>
          )}
        </div>

        <p className="mt-5 text-center text-[11px] text-slate-500">
          Protected by server-verified identity, encrypted sessions &amp; tenant isolation.
        </p>
      </div>
    </div>
  );
};
