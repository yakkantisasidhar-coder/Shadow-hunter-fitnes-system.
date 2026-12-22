import React from 'react';
import { AuthScreen } from './AuthScreen';

interface LoginScreenProps {
  onNavigate: (screen: string, param?: string) => void;
}

export const LoginScreen: React.FC<LoginScreenProps> = ({ onNavigate }) => {
  return <AuthScreen onNavigate={onNavigate} initialMode="signin" />;
};
