import React, { Suspense, lazy, useEffect, useRef, useState } from 'react';
import { AuthProvider, useAuth } from './context/AuthContext';
import { ThemeProvider } from './context/ThemeContext';
import { MainLayout } from './components/layout/MainLayout';
import { BrandLogo } from './components/ui/BrandLogo';
import { UserProfile } from './types';

// Keep primary AuthScreen eager for fastest initial sign-in render
import { AuthScreen } from './screens/auth/AuthScreen';

// Lazy-loaded Auth secondary screens
const LoginScreen = lazy(() => import('./screens/auth/LoginScreen').then((m) => ({ default: m.LoginScreen })));
const RegisterScreen = lazy(() => import('./screens/auth/RegisterScreen').then((m) => ({ default: m.RegisterScreen })));
const ForgotPasswordScreen = lazy(() => import('./screens/auth/ForgotPasswordScreen').then((m) => ({ default: m.ForgotPasswordScreen })));
const ResetPasswordScreen = lazy(() => import('./screens/auth/ResetPasswordScreen').then((m) => ({ default: m.ResetPasswordScreen })));
const VerifyEmailScreen = lazy(() => import('./screens/auth/VerifyEmailScreen').then((m) => ({ default: m.VerifyEmailScreen })));
const OnboardingScreen = lazy(() => import('./screens/auth/OnboardingScreen').then((m) => ({ default: m.OnboardingScreen })));

// Home & Workouts (lazy-loaded chunks)
const HomeScreen = lazy(() => import('./screens/dashboard/HomeScreen').then((m) => ({ default: m.HomeScreen })));
const WorkoutDashboardScreen = lazy(() => import('./screens/workouts/WorkoutDashboardScreen').then((m) => ({ default: m.WorkoutDashboardScreen })));
const ExerciseLibraryScreen = lazy(() => import('./screens/workouts/ExerciseLibraryScreen').then((m) => ({ default: m.ExerciseLibraryScreen })));
const ExerciseDetailsScreen = lazy(() => import('./screens/workouts/ExerciseDetailsScreen').then((m) => ({ default: m.ExerciseDetailsScreen })));
const WorkoutProgramsScreen = lazy(() => import('./screens/workouts/WorkoutProgramsScreen').then((m) => ({ default: m.WorkoutProgramsScreen })));
const WorkoutPlayerScreen = lazy(() => import('./screens/workouts/WorkoutPlayerScreen').then((m) => ({ default: m.WorkoutPlayerScreen })));
const WorkoutHistoryScreen = lazy(() => import('./screens/workouts/WorkoutHistoryScreen').then((m) => ({ default: m.WorkoutHistoryScreen })));

// Nutrition
const NutritionDashboardScreen = lazy(() => import('./screens/nutrition/NutritionDashboardScreen').then((m) => ({ default: m.NutritionDashboardScreen })));
const MealPlannerScreen = lazy(() => import('./screens/nutrition/MealPlannerScreen').then((m) => ({ default: m.MealPlannerScreen })));
const FoodLoggingScreen = lazy(() => import('./screens/nutrition/FoodLoggingScreen').then((m) => ({ default: m.FoodLoggingScreen })));

// AI Coach
const AiCoachScreen = lazy(() => import('./screens/ai/AiCoachScreen').then((m) => ({ default: m.AiCoachScreen })));

// Progress & Body
const ProgressDashboardScreen = lazy(() => import('./screens/progress/ProgressDashboardScreen').then((m) => ({ default: m.ProgressDashboardScreen })));
const BodyMeasurementsScreen = lazy(() => import('./screens/progress/BodyMeasurementsScreen').then((m) => ({ default: m.BodyMeasurementsScreen })));
const ProgressPhotosScreen = lazy(() => import('./screens/progress/ProgressPhotosScreen').then((m) => ({ default: m.ProgressPhotosScreen })));
const FitnessChallengesScreen = lazy(() => import('./screens/challenges/FitnessChallengesScreen').then((m) => ({ default: m.FitnessChallengesScreen })));
const AchievementsScreen = lazy(() => import('./screens/challenges/AchievementsScreen').then((m) => ({ default: m.AchievementsScreen })));
const ActivitiesScreen = lazy(() => import('./screens/activities/ActivitiesScreen').then((m) => ({ default: m.ActivitiesScreen })));
const ProfileScreen = lazy(() => import('./screens/profile/ProfileScreen').then((m) => ({ default: m.ProfileScreen })));
const BodyVisualizerScreen = lazy(() => import('./screens/progress/BodyVisualizerScreen').then((m) => ({ default: m.BodyVisualizerScreen })));

// Gym & Community
const GymDashboardScreen = lazy(() => import('./screens/gym/GymDashboardScreen').then((m) => ({ default: m.GymDashboardScreen })));
const GymRegistrationScreen = lazy(() => import('./screens/gym/GymRegistrationScreen').then((m) => ({ default: m.GymRegistrationScreen })));
const GymManagementScreen = lazy(() => import('./screens/gym/GymManagementScreen').then((m) => ({ default: m.GymManagementScreen })));
const GymMemberManagementScreen = lazy(() => import('./screens/gym/GymMemberManagementScreen').then((m) => ({ default: m.GymMemberManagementScreen })));
const GymTrainerManagementScreen = lazy(() => import('./screens/gym/GymTrainerManagementScreen').then((m) => ({ default: m.GymTrainerManagementScreen })));
const GymCompetitionsScreen = lazy(() => import('./screens/gym/GymCompetitionsScreen').then((m) => ({ default: m.GymCompetitionsScreen })));
const LeaderboardsScreen = lazy(() => import('./screens/gym/LeaderboardsScreen').then((m) => ({ default: m.LeaderboardsScreen })));
const GymCommunityScreen = lazy(() => import('./screens/gym/GymCommunityScreen').then((m) => ({ default: m.GymCommunityScreen })));
const GymBillingScreen = lazy(() => import('./screens/gym/GymBillingScreen').then((m) => ({ default: m.GymBillingScreen })));
const GymPaymentManagementScreen = lazy(() => import('./screens/gym/GymPaymentManagementScreen').then((m) => ({ default: m.GymPaymentManagementScreen })));
const GymPayoutDetailsScreen = lazy(() => import('./screens/gym/GymPayoutDetailsScreen').then((m) => ({ default: m.GymPayoutDetailsScreen })));
const GymFinancialsScreen = lazy(() => import('./screens/gym/GymFinancialsScreen').then((m) => ({ default: m.GymFinancialsScreen })));
const GymOperationsScreen = lazy(() => import('./screens/gym/GymOperationsScreen').then((m) => ({ default: m.GymOperationsScreen })));
const GymPersonalTrainingScreen = lazy(() => import('./screens/gym/GymPersonalTrainingScreen').then((m) => ({ default: m.GymPersonalTrainingScreen })));
const GymBrandingScreen = lazy(() => import('./screens/gym/GymBrandingScreen').then((m) => ({ default: m.GymBrandingScreen })));
const GymWhatsAppCommunicationScreen = lazy(() => import('./screens/gym/GymWhatsAppCommunicationScreen').then((m) => ({ default: m.GymWhatsAppCommunicationScreen })));

// Trainer Dashboard
const TrainerDashboardScreen = lazy(() => import('./screens/trainer/TrainerDashboardScreen').then((m) => ({ default: m.TrainerDashboardScreen })));

// Subscriptions & Payments
const SubscriptionPlansScreen = lazy(() => import('./screens/subscriptions/SubscriptionPlansScreen').then((m) => ({ default: m.SubscriptionPlansScreen })));
const PaymentHistoryScreen = lazy(() => import('./screens/subscriptions/PaymentHistoryScreen').then((m) => ({ default: m.PaymentHistoryScreen })));

// Settings & Notifications
const NotificationsScreen = lazy(() => import('./screens/settings/NotificationsScreen').then((m) => ({ default: m.NotificationsScreen })));
const AccountSettingsScreen = lazy(() => import('./screens/settings/AccountSettingsScreen').then((m) => ({ default: m.AccountSettingsScreen })));
const PrivacySecurityScreen = lazy(() => import('./screens/settings/PrivacySecurityScreen').then((m) => ({ default: m.PrivacySecurityScreen })));

// Super Admin
const SuperAdminDashboardScreen = lazy(() => import('./screens/admin/SuperAdminDashboardScreen').then((m) => ({ default: m.SuperAdminDashboardScreen })));
const AdminPayoutManagementScreen = lazy(() => import('./screens/admin/AdminPayoutManagementScreen').then((m) => ({ default: m.AdminPayoutManagementScreen })));
const UserAdministrationScreen = lazy(() => import('./screens/admin/UserAdministrationScreen').then((m) => ({ default: m.UserAdministrationScreen })));
const GymAdministrationScreen = lazy(() => import('./screens/admin/GymAdministrationScreen').then((m) => ({ default: m.GymAdministrationScreen })));
const PermissionManagementScreen = lazy(() => import('./screens/admin/PermissionManagementScreen').then((m) => ({ default: m.PermissionManagementScreen })));
const PlatformAnalyticsScreen = lazy(() => import('./screens/admin/PlatformAnalyticsScreen').then((m) => ({ default: m.PlatformAnalyticsScreen })));
const AuditLogsScreen = lazy(() => import('./screens/admin/AuditLogsScreen').then((m) => ({ default: m.AuditLogsScreen })));
const GymAccessControlScreen = lazy(() => import('./screens/admin/GymAccessControlScreen').then((m) => ({ default: m.GymAccessControlScreen })));
const AdminGymNetworkScreen = lazy(() => import('./screens/admin/AdminGymNetworkScreen').then((m) => ({ default: m.AdminGymNetworkScreen })));
const AdminMyTeamScreen = lazy(() => import('./screens/admin/AdminMyTeamScreen').then((m) => ({ default: m.AdminMyTeamScreen })));
const SuperHostSubscriptionCentreScreen = lazy(() => import('./screens/admin/SuperHostSubscriptionCentreScreen').then((m) => ({ default: m.SuperHostSubscriptionCentreScreen })));

// Public Profiles
const PublicGymProfileScreen = lazy(() => import('./screens/public/PublicGymProfileScreen').then((m) => ({ default: m.PublicGymProfileScreen })));
const PublicTrainerProfileScreen = lazy(() => import('./screens/public/PublicTrainerProfileScreen').then((m) => ({ default: m.PublicTrainerProfileScreen })));
const PublicMemberProfileScreen = lazy(() => import('./screens/public/PublicMemberProfileScreen').then((m) => ({ default: m.PublicMemberProfileScreen })));

const ScreenLoadingFallback: React.FC = () => (
  <div className="sh-screen-transition space-y-4 py-2 min-h-[45vh]" role="status" aria-label="Loading screen">
    <div className="h-24 w-full rounded-[24px] sh-skeleton" />
    <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
      <div className="h-20 rounded-[20px] sh-skeleton" />
      <div className="h-20 rounded-[20px] sh-skeleton" />
      <div className="h-20 rounded-[20px] sh-skeleton" />
      <div className="h-20 rounded-[20px] sh-skeleton" />
    </div>
    <div className="h-36 w-full rounded-[20px] sh-skeleton" />
  </div>
);

function resolveDefaultDashboard(u: UserProfile): string {
  if (u.role === 'super_admin') return 'admin';
  const hasGymOwnerAccess =
    u.role === 'gym_owner' ||
    Object.values(u.gymAccess || {}).some((g) => g.status === 'active' && g.role === 'gym_owner');
  if (hasGymOwnerAccess) return 'gym-manage';
  if (u.subRoles?.includes('trainer')) return 'trainer-dashboard';
  return 'home';
}

function AppContent() {
  const { user, isLoading } = useAuth();
  const [currentScreen, setCurrentScreen] = useState<string>('home');
  const [screenParam, setScreenParam] = useState<string | undefined>(undefined);
  const prevUserIdRef = useRef<string | null>(null);

  useEffect(() => {
    if (user && prevUserIdRef.current !== user.id) {
      prevUserIdRef.current = user.id;
      if (['login', 'register', 'verify-email', 'home'].includes(currentScreen)) {
        const defaultScreen = resolveDefaultDashboard(user);
        setCurrentScreen(defaultScreen);
        window.history.replaceState({ shScreen: defaultScreen }, '');
      }
    } else if (!user) {
      prevUserIdRef.current = null;
    }
  }, [user]);

  React.useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const token = params.get('token');
    const path = window.location.pathname;

    let initialScreen = 'home';
    let initialParam: string | undefined;

    if (path.includes('verify-email') || params.get('screen') === 'verify-email') {
      initialScreen = 'verify-email';
      initialParam = token || undefined;
      setCurrentScreen(initialScreen);
      if (initialParam) setScreenParam(initialParam);
    } else if (path.includes('reset-password') || params.get('screen') === 'reset-password') {
      initialScreen = 'reset-password';
      initialParam = token || undefined;
      setCurrentScreen(initialScreen);
      if (initialParam) setScreenParam(initialParam);
    }

    // Seed initial history entry so Android system back stays inside the app safely
    if (!window.history.state?.shScreen) {
      window.history.replaceState({ shScreen: initialScreen, shParam: initialParam }, '');
    }

    const handlePopState = (event: PopStateEvent) => {
      const state = event.state;
      if (state && typeof state.shScreen === 'string') {
        setCurrentScreen(state.shScreen);
        setScreenParam(typeof state.shParam === 'string' ? state.shParam : undefined);
      }
    };

    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, []);

  const navigate = (screen: string, param?: string) => {
    if (screen !== currentScreen || param !== screenParam) {
      window.history.pushState({ shScreen: screen, shParam: param }, '');
    }
    setCurrentScreen(screen);
    setScreenParam(param);
    const scrollEl = document.getElementById('sh-main-scroll');
    if (scrollEl) {
      scrollEl.scrollTo({ top: 0, behavior: 'auto' });
    } else {
      window.scrollTo({ top: 0, behavior: 'auto' });
    }
  };

  if (isLoading) {
    return (
      <div
        role="status"
        aria-live="polite"
        className="relative min-h-[100dvh] w-full overflow-hidden flex flex-col items-center justify-center bg-[#151719] text-white select-none"
        style={{
          paddingTop: 'max(1.5rem, env(safe-area-inset-top))',
          paddingBottom: 'max(1.5rem, env(safe-area-inset-bottom))',
          paddingLeft: 'max(1.5rem, env(safe-area-inset-left))',
          paddingRight: 'max(1.5rem, env(safe-area-inset-right))',
          backgroundImage:
            'radial-gradient(circle at 50% 38%, rgba(166, 107, 63, 0.16) 0%, rgba(56, 40, 32, 0.28) 38%, rgba(21, 23, 25, 1) 76%)'
        }}
      >
        {/* Subtle ambient bronze ring behind logo */}
        <div
          aria-hidden="true"
          className="sh-splash-glow pointer-events-none absolute top-[38%] left-1/2 -translate-x-1/2 -translate-y-1/2 w-56 h-56 sm:w-72 sm:h-72 rounded-full bg-[#A66B3F]/15 blur-3xl"
        />

        {/* Perfectly centered splash composition */}
        <div className="sh-splash-enter relative z-10 w-full max-w-xs sm:max-w-sm flex flex-col items-center text-center">
          {/* Logo emblem container */}
          <div className="relative mb-6 flex items-center justify-center">
            <div className="relative w-20 h-20 sm:w-24 sm:h-24 rounded-2xl bg-gradient-to-br from-[#202124] via-[#2C241E] to-[#382820] border border-[#D6B15E]/35 flex items-center justify-center">
              <BrandLogo size={52} variant="inverted" />
            </div>
          </div>

          {/* Application Title */}
          <h1 className="font-display text-xl sm:text-2xl font-bold tracking-[0.14em] text-white leading-tight break-words">
            SHADOW HUNTER
          </h1>
          <p className="mt-1.5 font-ui text-[11px] sm:text-xs font-bold uppercase tracking-[0.26em] text-[#D6B15E]">
            Fitness System
          </p>

          {/* Animated sleek loading bar */}
          <div className="mt-8 w-44 sm:w-52 h-1 rounded-full bg-white/10 overflow-hidden relative">
            <div className="sh-splash-bar absolute inset-y-0 left-0 w-1/2 rounded-full bg-gradient-to-r from-[#A66B3F] via-[#D6B15E] to-[#A66B3F]" />
          </div>

          {/* Status caption safely contained inside mobile bounds */}
          <p className="mt-4 max-w-[260px] text-[11px] sm:text-xs font-medium text-[#9A9590] tracking-wide leading-relaxed">
            Preparing your training environment...
          </p>
        </div>

        {/* Subtle bottom tagline pinned to safe-area bottom so logo stays dead-center */}
        <p className="pointer-events-none absolute left-0 right-0 bottom-0 px-6 pb-[max(1.75rem,env(safe-area-inset-bottom))] text-[10px] font-semibold uppercase tracking-[0.22em] text-white/35 text-center">
          Train &bull; Track &bull; Transform
        </p>
      </div>
    );
  }

  // Unauthenticated gate: users must authenticate via the unified AuthScreen
  const publicScreens = new Set(['login', 'register', 'forgot-password', 'reset-password', 'verify-email', 'public-gym', 'public-trainer', 'public-member']);
  if (!user && !publicScreens.has(currentScreen)) {
    return (
      <AuthScreen
        onNavigate={navigate}
        initialMode="signin"
        onAuthenticated={(authedUser) => navigate(resolveDefaultDashboard(authedUser))}
      />
    );
  }

  // Standalone Fullscreen Auth Routes (Screens 1 to 4 + verification/reset)
  if (currentScreen === 'login') {
    return <Suspense fallback={<ScreenLoadingFallback />}><LoginScreen onNavigate={navigate} /></Suspense>;
  }
  if (currentScreen === 'register') {
    return <Suspense fallback={<ScreenLoadingFallback />}><RegisterScreen onNavigate={navigate} /></Suspense>;
  }
  if (currentScreen === 'forgot-password') {
    return <Suspense fallback={<ScreenLoadingFallback />}><ForgotPasswordScreen onNavigate={navigate} /></Suspense>;
  }
  if (currentScreen === 'reset-password') {
    return <Suspense fallback={<ScreenLoadingFallback />}><ResetPasswordScreen onNavigate={navigate} token={screenParam} /></Suspense>;
  }
  if (currentScreen === 'verify-email') {
    return <Suspense fallback={<ScreenLoadingFallback />}><VerifyEmailScreen onNavigate={navigate} token={screenParam} /></Suspense>;
  }
  if (currentScreen === 'onboarding') {
    return <Suspense fallback={<ScreenLoadingFallback />}><OnboardingScreen onNavigate={navigate} /></Suspense>;
  }

  // Active Screen Switcher for Main App
  const renderScreen = () => {
    switch (currentScreen) {
      // Training & Workouts
      case 'home':
        return <HomeScreen onNavigate={navigate} />;
      case 'workouts':
        return <WorkoutDashboardScreen onNavigate={navigate} />;
      case 'exercises':
        return <ExerciseLibraryScreen onNavigate={navigate} />;
      case 'exercise-details':
        return <ExerciseDetailsScreen exerciseId={screenParam} onNavigate={navigate} />;
      case 'programs':
        return <WorkoutProgramsScreen onNavigate={navigate} />;
      case 'workout-player':
        return <WorkoutPlayerScreen programId={screenParam} onNavigate={navigate} />;
      case 'workout-history':
        return <WorkoutHistoryScreen onNavigate={navigate} />;

      // Nutrition
      case 'nutrition':
        return <NutritionDashboardScreen onNavigate={navigate} />;
      case 'meal-planner':
        return <MealPlannerScreen onNavigate={navigate} />;
      case 'food-log':
        return <FoodLoggingScreen onNavigate={navigate} />;

      // AI Coach
      case 'ai-coach':
        return <AiCoachScreen onNavigate={navigate} />;

      // Progress & Body
      case 'progress':
        return <ProgressDashboardScreen onNavigate={navigate} />;
      case 'measurements':
        return <BodyMeasurementsScreen onNavigate={navigate} />;
      case 'progress-photos':
        return <ProgressPhotosScreen onNavigate={navigate} />;
      case 'body-visualizer':
        return <BodyVisualizerScreen onNavigate={navigate} />;

      // Challenges & Achievements
      case 'challenges':
        return <FitnessChallengesScreen onNavigate={navigate} />;
      case 'achievements':
        return <AchievementsScreen onNavigate={navigate} />;
      case 'activities':
        return <ActivitiesScreen onNavigate={navigate} />;
      case 'profile':
        return <ProfileScreen onNavigate={navigate} />;

      // Gym & Community
      case 'gym':
        return <GymDashboardScreen onNavigate={navigate} />;
      case 'gym-register':
        return <GymRegistrationScreen onNavigate={navigate} />;
      case 'gym-manage':
        return <GymManagementScreen onNavigate={navigate} />;
      case 'gym-members':
        return <GymMemberManagementScreen onNavigate={navigate} />;
      case 'gym-billing':
        return <GymBillingScreen onNavigate={navigate} />;
      case 'gym-payment-management':
        return <GymPaymentManagementScreen onNavigate={navigate} />;
      case 'gym-payouts':
        return <GymPayoutDetailsScreen onNavigate={navigate} />;
      case 'gym-financials':
        return <GymFinancialsScreen onNavigate={navigate} />;
      case 'gym-operations':
        return <GymOperationsScreen onNavigate={navigate} />;
      case 'gym-pt':
        return <GymPersonalTrainingScreen onNavigate={navigate} />;
      case 'gym-branding':
        return <GymBrandingScreen onNavigate={navigate} />;
      case 'gym-whatsapp':
        return <GymWhatsAppCommunicationScreen onNavigate={navigate} />;
      case 'gym-trainers':
        return <GymTrainerManagementScreen onNavigate={navigate} />;
      case 'gym-competitions':
        return <GymCompetitionsScreen onNavigate={navigate} />;
      case 'gym-community':
        return <GymCommunityScreen onNavigate={navigate} />;
      case 'leaderboards':
        return <LeaderboardsScreen onNavigate={navigate} />;

      // Public Profiles
      case 'public-gym':
        return <PublicGymProfileScreen gymId={screenParam || ''} onNavigate={navigate} />;
      case 'public-trainer':
        return <PublicTrainerProfileScreen trainerId={screenParam || ''} onNavigate={navigate} />;
      case 'public-member':
        return <PublicMemberProfileScreen memberId={screenParam || ''} onNavigate={navigate} />;

      // Trainer Dashboard
      case 'trainer-dashboard':
        return <TrainerDashboardScreen onNavigate={navigate} />;

      // Subscriptions & Payments
      case 'subscriptions':
        return <SubscriptionPlansScreen onNavigate={navigate} />;
      case 'payment-history':
        return <PaymentHistoryScreen onNavigate={navigate} />;

      // Settings & Notifications
      case 'notifications':
        return <NotificationsScreen onNavigate={navigate} />;
      case 'settings':
        return <AccountSettingsScreen onNavigate={navigate} />;
      case 'privacy-security':
        return <PrivacySecurityScreen onNavigate={navigate} />;

      // Super Admin Control Panel (server-verified role guard)
      case 'admin':
      case 'admin-users':
      case 'admin-gyms':
      case 'admin-permissions':
      case 'admin-gym-access':
      case 'admin-analytics':
      case 'admin-audit-logs':
      case 'admin-gym-network':
      case 'admin-team':
      case 'admin-payouts':
      case 'admin-subscription-centre':
        if (user?.role !== 'super_admin') {
          return <HomeScreen onNavigate={navigate} />;
        }
        if (currentScreen === 'admin') return <SuperAdminDashboardScreen onNavigate={navigate} />;
        if (currentScreen === 'admin-users') return <UserAdministrationScreen onNavigate={navigate} />;
        if (currentScreen === 'admin-gyms') return <GymAdministrationScreen onNavigate={navigate} />;
        if (currentScreen === 'admin-permissions') return <PermissionManagementScreen onNavigate={navigate} />;
        if (currentScreen === 'admin-gym-access') return <GymAccessControlScreen onNavigate={navigate} />;
        if (currentScreen === 'admin-analytics') return <PlatformAnalyticsScreen onNavigate={navigate} />;
        if (currentScreen === 'admin-audit-logs') return <AuditLogsScreen onNavigate={navigate} />;
        if (currentScreen === 'admin-gym-network') return <AdminGymNetworkScreen onNavigate={navigate} />;
        if (currentScreen === 'admin-team') return <AdminMyTeamScreen onNavigate={navigate} />;
        if (currentScreen === 'admin-payouts') return <AdminPayoutManagementScreen onNavigate={navigate} />;
        return <SuperHostSubscriptionCentreScreen onNavigate={navigate} />;

      default:
        return <HomeScreen onNavigate={navigate} />;
    }
  };

  return (
    <MainLayout currentScreen={currentScreen} onNavigate={navigate}>
      <Suspense fallback={<ScreenLoadingFallback />}>
        {renderScreen()}
      </Suspense>
    </MainLayout>
  );
}

export default function App() {
  return (
    <ThemeProvider>
      <AuthProvider>
        <AppContent />
      </AuthProvider>
    </ThemeProvider>
  );
}
