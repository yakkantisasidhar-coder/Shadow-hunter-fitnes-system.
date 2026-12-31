import React, { useState } from 'react';
import { DesktopSidebar } from './DesktopSidebar';
import { TopHeader } from './TopHeader';
import { MobileBottomNav } from './MobileBottomNav';
import { useAuth } from '../../context/AuthContext';
import { resolveVerifiedBadgeRole } from '../common/RoleBadge';

interface MainLayoutProps {
  currentScreen: string;
  onNavigate: (screen: string) => void;
  children: React.ReactNode;
}

export const MainLayout: React.FC<MainLayoutProps> = ({
  currentScreen,
  onNavigate,
  children
}) => {
  const [collapsed, setCollapsed] = useState(false);
  const { user } = useAuth();
  const rolePersona = resolveVerifiedBadgeRole(user);

  return (
    <div
      data-role-persona={rolePersona}
      className="flex h-[100dvh] w-full max-w-full overflow-hidden bg-[#F3F7FF] dark:bg-[#091426] sh-ambient-bg text-[#101C32] dark:text-[#E5EAF2]"
    >
      <DesktopSidebar
        currentScreen={currentScreen}
        onNavigate={onNavigate}
        collapsed={collapsed}
        onToggleCollapse={() => setCollapsed(!collapsed)}
      />

      <div className="flex-1 flex flex-col min-w-0 h-full overflow-hidden">
        <TopHeader
          currentScreen={currentScreen}
          onNavigate={onNavigate}
          collapsed={collapsed}
          onToggleCollapse={() => setCollapsed(!collapsed)}
        />

        <main className="flex-1 overflow-y-auto overflow-x-hidden px-3.5 py-4 sm:px-6 md:px-8 md:py-6 pb-[calc(6.5rem+env(safe-area-inset-bottom))] md:pb-8">
          <div key={currentScreen} className="w-full max-w-7xl mx-auto min-w-0 animate-sh-enter">
            {children}
          </div>
        </main>

        <MobileBottomNav
          currentScreen={currentScreen}
          onNavigate={onNavigate}
        />
      </div>
    </div>
  );
};
