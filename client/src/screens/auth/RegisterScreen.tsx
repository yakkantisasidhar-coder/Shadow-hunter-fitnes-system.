import React from 'react';
import { AuthScreen } from './AuthScreen';

interface RegisterScreenProps {
  onNavigate: (screen: string, param?: string) => void;
}

export const RegisterScreen: React.FC<RegisterScreenProps> = ({ onNavigate }) => {
  return <AuthScreen onNavigate={onNavigate} initialMode="signup" />;
};
