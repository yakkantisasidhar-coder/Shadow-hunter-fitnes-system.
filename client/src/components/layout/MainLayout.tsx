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
      className="flex h-[100dvh] w-full max-w-full overflow-hidden bg-[#F6F4F0] dark:bg-[#151719] sh-ambient-bg text-[#202124] dark:text-white"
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

        <main
          id="sh-main-scroll"
          className="sh-main-scroll flex-1 overflow-y-auto overflow-x-hidden px-3 py-3.5 sm:px-5 md:px-7 md:py-5 pb-[calc(5.25rem+env(safe-area-inset-bottom))] md:pb-7 bg-[#F6F4F0] dark:bg-[#151719]"
        >
          <div
            key={currentScreen}
            className="sh-screen-transition w-full max-w-7xl mx-auto min-w-0"
          >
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
