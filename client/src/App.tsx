import React, { useEffect, useRef, useState } from 'react';
import { AuthProvider, useAuth } from './context/AuthContext';
import { ThemeProvider } from './context/ThemeContext';
import { MainLayout } from './components/layout/MainLayout';
import { BrandLogo } from './components/ui/BrandLogo';
import { UserProfile } from './types';

// Auth Screens (1-4 + verification/reset)
import { AuthScreen } from './screens/auth/AuthScreen';
import { LoginScreen } from './screens/auth/LoginScreen';
import { RegisterScreen } from './screens/auth/RegisterScreen';
import { ForgotPasswordScreen } from './screens/auth/ForgotPasswordScreen';
import { ResetPasswordScreen } from './screens/auth/ResetPasswordScreen';
import { VerifyEmailScreen } from './screens/auth/VerifyEmailScreen';
import { OnboardingScreen } from './screens/auth/OnboardingScreen';

// Home & Workouts (5-11)
import { HomeScreen } from './screens/dashboard/HomeScreen';
import { WorkoutDashboardScreen } from './screens/workouts/WorkoutDashboardScreen';
import { ExerciseLibraryScreen } from './screens/workouts/ExerciseLibraryScreen';
import { ExerciseDetailsScreen } from './screens/workouts/ExerciseDetailsScreen';
import { WorkoutProgramsScreen } from './screens/workouts/WorkoutProgramsScreen';
import { WorkoutPlayerScreen } from './screens/workouts/WorkoutPlayerScreen';
import { WorkoutHistoryScreen } from './screens/workouts/WorkoutHistoryScreen';

// Nutrition (12-14)
import { NutritionDashboardScreen } from './screens/nutrition/NutritionDashboardScreen';
import { MealPlannerScreen } from './screens/nutrition/MealPlannerScreen';
import { FoodLoggingScreen } from './screens/nutrition/FoodLoggingScreen';

// AI Coach (15)
import { AiCoachScreen } from './screens/ai/AiCoachScreen';

// Progress & Body (16-22)
import { ProgressDashboardScreen } from './screens/progress/ProgressDashboardScreen';
import { BodyMeasurementsScreen } from './screens/progress/BodyMeasurementsScreen';
import { ProgressPhotosScreen } from './screens/progress/ProgressPhotosScreen';
import { FitnessChallengesScreen } from './screens/challenges/FitnessChallengesScreen';
import { AchievementsScreen } from './screens/challenges/AchievementsScreen';
import { ActivitiesScreen } from './screens/activities/ActivitiesScreen';
import { ProfileScreen } from './screens/profile/ProfileScreen';
import { BodyVisualizerScreen } from './screens/progress/BodyVisualizerScreen';

// Gym & Community (23-30)
import { GymDashboardScreen } from './screens/gym/GymDashboardScreen';
import { GymRegistrationScreen } from './screens/gym/GymRegistrationScreen';
import { GymManagementScreen } from './screens/gym/GymManagementScreen';
import { GymMemberManagementScreen } from './screens/gym/GymMemberManagementScreen';
import { GymTrainerManagementScreen } from './screens/gym/GymTrainerManagementScreen';
import { GymCompetitionsScreen } from './screens/gym/GymCompetitionsScreen';
import { LeaderboardsScreen } from './screens/gym/LeaderboardsScreen';
import { GymCommunityScreen } from './screens/gym/GymCommunityScreen';
import { GymBillingScreen } from './screens/gym/GymBillingScreen';
import { GymPaymentManagementScreen } from './screens/gym/GymPaymentManagementScreen';
import { GymPayoutDetailsScreen } from './screens/gym/GymPayoutDetailsScreen';
import { GymFinancialsScreen } from './screens/gym/GymFinancialsScreen';
import { GymOperationsScreen } from './screens/gym/GymOperationsScreen';
import { GymPersonalTrainingScreen } from './screens/gym/GymPersonalTrainingScreen';
import { GymBrandingScreen } from './screens/gym/GymBrandingScreen';
import { GymWhatsAppCommunicationScreen } from './screens/gym/GymWhatsAppCommunicationScreen';

// Trainer Dashboard
import { TrainerDashboardScreen } from './screens/trainer/TrainerDashboardScreen';

// Subscriptions & Payments (30-31)
import { SubscriptionPlansScreen } from './screens/subscriptions/SubscriptionPlansScreen';
import { PaymentHistoryScreen } from './screens/subscriptions/PaymentHistoryScreen';

// Settings & Notifications (32-34)
import { NotificationsScreen } from './screens/settings/NotificationsScreen';
import { AccountSettingsScreen } from './screens/settings/AccountSettingsScreen';
import { PrivacySecurityScreen } from './screens/settings/PrivacySecurityScreen';

// Super Admin (35-41)
import { SuperAdminDashboardScreen } from './screens/admin/SuperAdminDashboardScreen';
import { AdminPayoutManagementScreen } from './screens/admin/AdminPayoutManagementScreen';
import { UserAdministrationScreen } from './screens/admin/UserAdministrationScreen';
import { GymAdministrationScreen } from './screens/admin/GymAdministrationScreen';
import { PermissionManagementScreen } from './screens/admin/PermissionManagementScreen';
import { PlatformAnalyticsScreen } from './screens/admin/PlatformAnalyticsScreen';
import { AuditLogsScreen } from './screens/admin/AuditLogsScreen';
import { GymAccessControlScreen } from './screens/admin/GymAccessControlScreen';
import { AdminGymNetworkScreen } from './screens/admin/AdminGymNetworkScreen';
import { AdminMyTeamScreen } from './screens/admin/AdminMyTeamScreen';
import { SuperHostSubscriptionCentreScreen } from './screens/admin/SuperHostSubscriptionCentreScreen';

// Public Profiles
import { PublicGymProfileScreen } from './screens/public/PublicGymProfileScreen';
import { PublicTrainerProfileScreen } from './screens/public/PublicTrainerProfileScreen';
import { PublicMemberProfileScreen } from './screens/public/PublicMemberProfileScreen';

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
        setCurrentScreen(resolveDefaultDashboard(user));
      }
    } else if (!user) {
      prevUserIdRef.current = null;
    }
  }, [user]);

  React.useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const token = params.get('token');
    const path = window.location.pathname;

    if (path.includes('verify-email') || params.get('screen') === 'verify-email') {
      setCurrentScreen('verify-email');
      if (token) setScreenParam(token);
    } else if (path.includes('reset-password') || params.get('screen') === 'reset-password') {
      setCurrentScreen('reset-password');
      if (token) setScreenParam(token);
    }
  }, []);

  const navigate = (screen: string, param?: string) => {
    setCurrentScreen(screen);
    setScreenParam(param);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  if (isLoading) {
    return (
      <div
        role="status"
        aria-live="polite"
        className="relative min-h-[100dvh] w-full overflow-hidden flex flex-col items-center justify-center bg-[#060D1A] text-white select-none"
        style={{
          paddingTop: 'max(1.5rem, env(safe-area-inset-top))',
          paddingBottom: 'max(1.5rem, env(safe-area-inset-bottom))',
          paddingLeft: 'max(1.5rem, env(safe-area-inset-left))',
          paddingRight: 'max(1.5rem, env(safe-area-inset-right))',
          backgroundImage:
            'radial-gradient(circle at 50% 38%, rgba(8, 120, 249, 0.22) 0%, rgba(16, 41, 77, 0.28) 38%, rgba(6, 13, 26, 1) 76%)'
        }}
      >
        {/* Subtle ambient glow ring behind logo */}
        <div
          aria-hidden="true"
          className="sh-splash-glow pointer-events-none absolute top-[38%] left-1/2 -translate-x-1/2 -translate-y-1/2 w-56 h-56 sm:w-72 sm:h-72 rounded-full bg-[#0878F9]/20 blur-3xl"
        />

        {/* Perfectly centered splash composition */}
        <div className="sh-splash-enter relative z-10 w-full max-w-xs sm:max-w-sm flex flex-col items-center text-center">
          {/* Logo emblem container */}
          <div className="relative mb-6 flex items-center justify-center">
            <div className="absolute inset-0 rounded-[28px] bg-[#0878F9]/30 blur-xl" aria-hidden="true" />
            <div className="relative w-20 h-20 sm:w-24 sm:h-24 rounded-[26px] bg-gradient-to-br from-[#10294D] via-[#0E3A7A] to-[#0878F9] border border-white/15 shadow-[0_18px_48px_rgba(8,120,249,0.42)] flex items-center justify-center">
              <BrandLogo size={52} variant="inverted" />
            </div>
          </div>

          {/* Application Title */}
          <h1 className="text-xl sm:text-2xl font-black tracking-[0.14em] text-white leading-tight break-words">
            SHADOW HUNTER
          </h1>
          <p className="mt-1.5 text-[11px] sm:text-xs font-extrabold uppercase tracking-[0.26em] text-[#559BFF]">
            Fitness System
          </p>

          {/* Animated sleek loading bar */}
          <div className="mt-8 w-44 sm:w-52 h-1 rounded-full bg-white/10 overflow-hidden relative">
            <div className="sh-splash-bar absolute inset-y-0 left-0 w-1/2 rounded-full bg-gradient-to-r from-[#0878F9] via-[#559BFF] to-[#0878F9]" />
          </div>

          {/* Status caption safely contained inside mobile bounds */}
          <p className="mt-4 max-w-[260px] text-[11px] sm:text-xs font-medium text-[#94A6C2] tracking-wide leading-relaxed">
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
    return <LoginScreen onNavigate={navigate} />;
  }
  if (currentScreen === 'register') {
    return <RegisterScreen onNavigate={navigate} />;
  }
  if (currentScreen === 'forgot-password') {
    return <ForgotPasswordScreen onNavigate={navigate} />;
  }
  if (currentScreen === 'reset-password') {
    return <ResetPasswordScreen onNavigate={navigate} token={screenParam} />;
  }
  if (currentScreen === 'verify-email') {
    return <VerifyEmailScreen onNavigate={navigate} token={screenParam} />;
  }
  if (currentScreen === 'onboarding') {
    return <OnboardingScreen onNavigate={navigate} />;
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
        return <PublicGymProfileScreen gymId={screenParam || 'gym-apex-1'} onNavigate={navigate} />;
      case 'public-trainer':
        return <PublicTrainerProfileScreen trainerId={screenParam || 'trainer-1'} onNavigate={navigate} />;
      case 'public-member':
        return <PublicMemberProfileScreen memberId={screenParam || 'user-athlete-1'} onNavigate={navigate} />;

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
      {renderScreen()}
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
