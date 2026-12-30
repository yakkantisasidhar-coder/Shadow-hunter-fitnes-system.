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
import { BrandLogo, FITNESS_PHOTOS, FitnessImage } from '../../components/ui/BrandLogo';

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
      // Email/password login never forces email OTP verification.
      setError(msg);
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
      const msg = err?.message || 'Account creation failed. Please try again.';
      // If the account was created but OTP email delivery failed transiently, move to OTP screen so user can retry Resend.
      if (msg.toLowerCase().includes('account created') && msg.toLowerCase().includes('verification email')) {
        setMode('verify-otp');
        setResendCooldown(0);
      }
      setError(msg);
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
    <div className="min-h-screen w-full bg-[#F3F7FF] text-[#101C32] flex items-center justify-center p-0 sm:p-6">
      <div className="w-full max-w-5xl bg-white sm:rounded-3xl sm:border sm:border-[#E2E8F5] sm:shadow-elevated overflow-hidden grid grid-cols-1 lg:grid-cols-12 min-h-screen sm:min-h-[640px]">
        {/* Left Athletic Hero Panel (Desktop) */}
        <div className="hidden lg:flex lg:col-span-6 relative flex-col justify-between p-10 bg-[#10294D] text-white overflow-hidden">
          <FitnessImage
            src={FITNESS_PHOTOS.heroAthlete}
            alt="Shadow Hunter athlete training"
            className="absolute inset-0 w-full h-full object-cover opacity-45"
          />
          <div className="absolute inset-0 bg-gradient-to-t from-[#0C1628] via-[#10294D]/60 to-[#10294D]/30" />

          <div className="relative z-10 flex items-center space-x-3">
            <div className="w-11 h-11 rounded-xl bg-white/10 backdrop-blur-md border border-white/20 flex items-center justify-center">
              <BrandLogo size={32} variant="inverted" />
            </div>
            <div>
              <span className="font-black text-base tracking-wider block leading-none">
                SHADOW HUNTER
              </span>
              <span className="text-[10px] font-bold tracking-[0.22em] text-[#559BFF] uppercase">
                FITNESS SYSTEM
              </span>
            </div>
          </div>

          <div className="relative z-10 space-y-4">
            <div className="inline-flex items-center space-x-1.5 px-3 py-1 rounded-full bg-[#0878F9]/25 border border-[#559BFF]/40 text-white text-[10px] font-bold uppercase tracking-widest">
              <Sparkles size={12} />
              <span>Train • Track • Transform</span>
            </div>
            <h2 className="text-3xl font-black tracking-tight leading-tight">
              Stronger Than Yesterday.
            </h2>
            <p className="text-sm text-[#C4D1E6] max-w-sm leading-relaxed">
              Manage workouts, track real progress, connect with your gym, and keep every membership and payment secure.
            </p>
          </div>
        </div>

        {/* Right Clean White Auth Panel */}
        <div className="lg:col-span-6 flex flex-col justify-center px-6 py-8 sm:px-10 sm:py-10 bg-white">
          <div className="w-full max-w-sm mx-auto animate-sh-slide-up">
            {/* Brand Header */}
            <div className="text-center mb-6">
              <div className="w-16 h-16 rounded-2xl bg-[#F3F7FF] border border-[#E2E8F5] flex items-center justify-center mx-auto mb-3 shadow-card">
                <BrandLogo size={46} />
              </div>
              <div className="font-black text-xs tracking-[0.2em] text-[#10294D] uppercase">
                Shadow Hunter
              </div>
              <div className="text-[9px] font-bold tracking-[0.28em] text-[#0878F9] uppercase mb-4">
                Fitness System
              </div>
              <h1 className="text-2xl font-black tracking-tight text-[#101C32]">
                {mode === 'signin'
                  ? 'Welcome Back'
                  : mode === 'signup'
                  ? 'Create Account'
                  : 'Verify Your Email'}
              </h1>
              <p className="text-xs text-[#5B6B82] mt-1">
                {mode === 'signin'
                  ? 'Sign in to continue your fitness journey'
                  : mode === 'signup'
                  ? 'Start tracking workouts, progress & goals'
                  : 'Enter the 6-digit code sent to your email'}
              </p>
            </div>

            {mode !== 'verify-otp' && (
              <div className="grid grid-cols-2 gap-1 p-1 rounded-xl bg-[#F3F7FF] border border-[#E2E8F5] mb-5">
                <button
                  type="button"
                  onClick={() => {
                    setMode('signin');
                    setError('');
                    setSuccessMsg('');
                  }}
                  className={`sh-press py-2 rounded-lg text-xs font-bold transition-all ${
                    mode === 'signin'
                      ? 'bg-white text-[#0878F9] shadow-card'
                      : 'text-[#5B6B82] hover:text-[#101C32]'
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
                  className={`sh-press py-2 rounded-lg text-xs font-bold transition-all ${
                    mode === 'signup'
                      ? 'bg-white text-[#0878F9] shadow-card'
                      : 'text-[#5B6B82] hover:text-[#101C32]'
                  }`}
                >
                  Create Account
                </button>
              </div>
            )}

            {error && (
              <div className="mb-4 p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 text-xs font-medium">
                {error}
              </div>
            )}

            {successMsg && (
              <div className="mb-4 p-3 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-700 text-xs font-medium flex items-start space-x-2">
                <CheckCircle2 size={16} className="shrink-0 mt-0.5" />
                <span>{successMsg}</span>
              </div>
            )}

            {mode === 'signin' && (
              <form onSubmit={handleSignIn} className="space-y-4">
                <div>
                  <label className="block text-xs font-semibold text-[#10294D] mb-1.5">
                    Email Address
                  </label>
                  <div className="relative">
                    <Mail className="absolute left-3.5 top-3 text-[#5B6B82]" size={17} />
                    <input
                      type="email"
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      placeholder="Email Address"
                      autoComplete="email"
                      className="w-full pl-10 pr-4 py-2.5 rounded-xl bg-[#F3F7FF] border border-[#E2E8F5] text-sm text-[#101C32] placeholder-[#7C8CA4] focus:bg-white focus:outline-none focus:ring-2 focus:ring-[#0878F9]/30 focus:border-[#0878F9]"
                      required
                    />
                  </div>
                </div>

                <div>
                  <div className="flex items-center justify-between mb-1.5">
                    <label className="text-xs font-semibold text-[#10294D]">Password</label>
                    <button
                      type="button"
                      onClick={() => onNavigate('forgot-password')}
                      className="text-[11px] font-bold text-[#0878F9] hover:underline"
                    >
                      Forgot Password?
                    </button>
                  </div>
                  <div className="relative">
                    <Lock className="absolute left-3.5 top-3 text-[#5B6B82]" size={17} />
                    <input
                      type={showPassword ? 'text' : 'password'}
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      placeholder="Password"
                      autoComplete="current-password"
                      className="w-full pl-10 pr-10 py-2.5 rounded-xl bg-[#F3F7FF] border border-[#E2E8F5] text-sm text-[#101C32] placeholder-[#7C8CA4] focus:bg-white focus:outline-none focus:ring-2 focus:ring-[#0878F9]/30 focus:border-[#0878F9]"
                      required
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword(!showPassword)}
                      className="absolute right-3 top-2.5 text-[#5B6B82] hover:text-[#10294D]"
                      aria-label="Toggle password visibility"
                    >
                      {showPassword ? <EyeOff size={17} /> : <Eye size={17} />}
                    </button>
                  </div>
                </div>

                <button
                  type="submit"
                  disabled={loading || googleLoading}
                  className="sh-press w-full py-3 rounded-xl bg-[#0878F9] hover:bg-[#0666D6] text-white font-bold text-sm flex items-center justify-center space-x-2 shadow-blue-sm transition-all disabled:opacity-50"
                >
                  {loading ? <Loader2 size={17} className="animate-spin" /> : null}
                  <span>{loading ? 'Signing In...' : 'Sign In'}</span>
                  {!loading && <ArrowRight size={16} />}
                </button>
              </form>
            )}

            {mode === 'signup' && (
              <form onSubmit={handleCreateAccount} className="space-y-3.5">
                <div>
                  <label className="block text-xs font-semibold text-[#10294D] mb-1">
                    Full Name
                  </label>
                  <div className="relative">
                    <User className="absolute left-3.5 top-3 text-[#5B6B82]" size={17} />
                    <input
                      type="text"
                      value={fullName}
                      onChange={(e) => setFullName(e.target.value)}
                      placeholder="Your full name"
                      autoComplete="name"
                      className="w-full pl-10 pr-4 py-2.5 rounded-xl bg-[#F3F7FF] border border-[#E2E8F5] text-sm text-[#101C32] placeholder-[#7C8CA4] focus:bg-white focus:outline-none focus:ring-2 focus:ring-[#0878F9]/30 focus:border-[#0878F9]"
                      required
                    />
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-[#10294D] mb-1">
                    Email Address
                  </label>
                  <div className="relative">
                    <Mail className="absolute left-3.5 top-3 text-[#5B6B82]" size={17} />
                    <input
                      type="email"
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      placeholder="Email Address"
                      autoComplete="email"
                      className="w-full pl-10 pr-4 py-2.5 rounded-xl bg-[#F3F7FF] border border-[#E2E8F5] text-sm text-[#101C32] placeholder-[#7C8CA4] focus:bg-white focus:outline-none focus:ring-2 focus:ring-[#0878F9]/30 focus:border-[#0878F9]"
                      required
                    />
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-[#10294D] mb-1">
                    Password (min. 10 characters)
                  </label>
                  <div className="relative">
                    <Lock className="absolute left-3.5 top-3 text-[#5B6B82]" size={17} />
                    <input
                      type={showPassword ? 'text' : 'password'}
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      placeholder="At least 10 characters"
                      autoComplete="new-password"
                      className="w-full pl-10 pr-10 py-2.5 rounded-xl bg-[#F3F7FF] border border-[#E2E8F5] text-sm text-[#101C32] placeholder-[#7C8CA4] focus:bg-white focus:outline-none focus:ring-2 focus:ring-[#0878F9]/30 focus:border-[#0878F9]"
                      required
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword(!showPassword)}
                      className="absolute right-3 top-2.5 text-[#5B6B82] hover:text-[#10294D]"
                      aria-label="Toggle password visibility"
                    >
                      {showPassword ? <EyeOff size={17} /> : <Eye size={17} />}
                    </button>
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-[#10294D] mb-1">
                    Confirm Password
                  </label>
                  <div className="relative">
                    <Lock className="absolute left-3.5 top-3 text-[#5B6B82]" size={17} />
                    <input
                      type={showPassword ? 'text' : 'password'}
                      value={confirmPassword}
                      onChange={(e) => setConfirmPassword(e.target.value)}
                      placeholder="Re-enter password"
                      autoComplete="new-password"
                      className="w-full pl-10 pr-4 py-2.5 rounded-xl bg-[#F3F7FF] border border-[#E2E8F5] text-sm text-[#101C32] placeholder-[#7C8CA4] focus:bg-white focus:outline-none focus:ring-2 focus:ring-[#0878F9]/30 focus:border-[#0878F9]"
                      required
                    />
                  </div>
                </div>

                <button
                  type="submit"
                  disabled={loading || googleLoading}
                  className="sh-press w-full py-3 rounded-xl bg-[#0878F9] hover:bg-[#0666D6] text-white font-bold text-sm flex items-center justify-center space-x-2 shadow-blue-sm transition-all disabled:opacity-50"
                >
                  {loading ? <Loader2 size={17} className="animate-spin" /> : null}
                  <span>{loading ? 'Creating Account...' : 'Create Account'}</span>
                  {!loading && <ArrowRight size={16} />}
                </button>
              </form>
            )}

            {mode === 'verify-otp' && (
              <form onSubmit={handleVerifyOtp} className="space-y-4">
                <div className="text-center mb-1">
                  <ShieldCheck size={36} className="text-[#0878F9] mx-auto mb-2" />
                  <p className="text-xs text-[#5B6B82]">
                    Code sent to <span className="text-[#0878F9] font-bold">{email}</span>
                  </p>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-[#10294D] mb-1.5">
                    6-Digit Verification Code
                  </label>
                  <input
                    type="text"
                    inputMode="numeric"
                    maxLength={6}
                    value={otp}
                    onChange={(e) => setOtp(e.target.value.replace(/\D/g, '').slice(0, 6))}
                    placeholder="000000"
                    className="w-full px-4 py-3 rounded-xl bg-[#F3F7FF] border border-[#E2E8F5] text-center text-2xl font-black tracking-[0.45em] text-[#10294D] placeholder-[#94A6C2] focus:bg-white focus:outline-none focus:ring-2 focus:ring-[#0878F9]/30 focus:border-[#0878F9]"
                    required
                  />
                </div>

                <button
                  type="submit"
                  disabled={loading}
                  className="sh-press w-full py-3 rounded-xl bg-[#0878F9] hover:bg-[#0666D6] text-white font-bold text-sm flex items-center justify-center space-x-2 shadow-blue-sm disabled:opacity-50"
                >
                  {loading ? <Loader2 size={17} className="animate-spin" /> : null}
                  <span>{loading ? 'Verifying...' : 'Verify & Activate Account'}</span>
                </button>

                <div className="flex items-center justify-between pt-1 text-xs">
                  <button
                    type="button"
                    onClick={handleResendOtp}
                    disabled={resendCooldown > 0 || loading}
                    className="inline-flex items-center space-x-1.5 font-bold text-[#0878F9] hover:underline disabled:text-[#7C8CA4]"
                  >
                    <RefreshCw size={13} />
                    <span>
                      {resendCooldown > 0 ? `Resend in ${resendCooldown}s` : 'Resend 6-digit code'}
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
                    className="text-[#5B6B82] hover:text-[#10294D] font-semibold"
                  >
                    Back to Sign In
                  </button>
                </div>
              </form>
            )}

            {mode !== 'verify-otp' && (
              <>
                <div className="relative my-5">
                  <div className="absolute inset-0 flex items-center">
                    <div className="w-full border-t border-[#E2E8F5]" />
                  </div>
                  <div className="relative flex justify-center text-[11px] uppercase tracking-wider">
                    <span className="px-3 bg-white text-[#7C8CA4] font-semibold">or</span>
                  </div>
                </div>

                <button
                  type="button"
                  onClick={handleGoogleAuth}
                  disabled={loading || googleLoading}
                  className="sh-press w-full py-2.5 px-4 rounded-xl bg-white hover:bg-[#F3F7FF] border border-[#E2E8F5] text-[#101C32] font-semibold text-xs flex items-center justify-center space-x-2.5 shadow-card transition-all disabled:opacity-50"
                >
                  {googleLoading ? (
                    <Loader2 size={16} className="animate-spin text-[#0878F9]" />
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

            <p className="mt-5 text-center text-[11px] text-[#7C8CA4]">
              Protected by server-verified identity &amp; tenant isolation.
            </p>
          </div>
        </div>
      </div>
    </div>
  );
};
