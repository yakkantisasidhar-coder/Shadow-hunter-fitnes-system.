import React, { createContext, useContext, useEffect, useState, useCallback, useRef } from 'react';
import { UserProfile, UserRole } from '../types';
import { api } from '../services/api';
import {
  isFirebaseClientConfigured,
  initializeFirebaseClient,
  firebaseSignInWithGoogle,
  firebaseLogout
} from '../config/firebase';

interface AuthContextType {
  user: UserProfile | null;
  isLoading: boolean;
  isFirebaseEnabled: boolean;
  login: (email: string, pass: string) => Promise<UserProfile>;
  register: (payload: { fullName: string; email: string; password: string }) => Promise<{ user: UserProfile; requiresOtpVerification?: boolean }>;
  loginWithGoogle: () => Promise<UserProfile>;
  logout: () => void;
  refreshUser: () => Promise<UserProfile | null>;
  updateProfile: (data: Partial<UserProfile>) => Promise<void>;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [user, setUser] = useState<UserProfile | null>(null);
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [isFirebaseEnabled, setIsFirebaseEnabled] = useState<boolean>(false);
  const firebaseUnsubRef = useRef<(() => void) | null>(null);

  // Initialize Firebase client on mount (if configured)
  useEffect(() => {
    if (isFirebaseClientConfigured()) {
      const result = initializeFirebaseClient();
      if (result) {
        setIsFirebaseEnabled(true);
      }
    }
  }, []);
  const initAuth = async () => {
  try {
    const token = api.getToken();

    if (token) {
      const res = await api.getMe();
      setUser(res.user);
    } else {
      setUser(null);
    }
  } catch (err) {
    console.warn('[AUTH] Session validation failed:', err);
    api.setToken(null, null);
    setUser(null);
  } finally {
    setIsLoading(false);
  }
};

  useEffect(() => {
    initAuth();
  }, []);

  const login = useCallback(async (email: string, pass: string): Promise<UserProfile> => {
    setIsLoading(true);
    try {
      const res = await api.login(email, pass);
      api.setToken(res.token, res.user.id);
      setUser(res.user);
      return res.user;
    } finally {
      setIsLoading(false);
    }
  }, []);

  const register = useCallback(async (payload: { fullName: string; email: string; password: string }) => {
    setIsLoading(true);
    try {
      const res = await api.register({
        fullName: payload.fullName,
        email: payload.email,
        password: payload.password
      });
      if (res.token && res.user && !res.requiresOtpVerification) {
        api.setToken(res.token, res.user.id);
        setUser(res.user);
      } else if (res.token && res.user) {
        api.setToken(res.token, res.user.id);
      }
      return { user: res.user, requiresOtpVerification: Boolean(res.requiresOtpVerification) };
    } finally {
      setIsLoading(false);
    }
  }, []);

  const loginWithGoogle = useCallback(async (): Promise<UserProfile> => {
    setIsLoading(true);
    try {
      const { idToken } = await firebaseSignInWithGoogle();
      const res = await api.firebaseLogin(idToken);
      api.setToken(res.token, res.user.id);
      setUser(res.user);
      return res.user;
    } finally {
      setIsLoading(false);
    }
  }, []);

  const logout = useCallback(() => {
    if (isFirebaseEnabled) {
      firebaseLogout().catch(err => console.warn('[AUTH] Firebase logout error:', err));
    }
    api.setToken(null, null);
    setUser(null);
  }, [isFirebaseEnabled]);

  const refreshUser = async (): Promise<UserProfile | null> => {
    try {
      const res = await api.getMe();
      setUser(res.user);
      return res.user;
    } catch (err) {
      console.error('Failed to refresh user:', err);
      return null;
    }
  };

  const updateProfile = async (data: Partial<UserProfile>) => {
    const res = await api.updateProfile(data);
    setUser(res.user);
  };

  // Cleanup Firebase auth listener on unmount
  useEffect(() => {
    return () => {
      if (firebaseUnsubRef.current) {
        firebaseUnsubRef.current();
      }
    };
  }, []);

  return (
    <AuthContext.Provider
      value={{
        user,
        isLoading,
        isFirebaseEnabled,
        login,
        register,
        loginWithGoogle,
        logout,
        refreshUser,
        updateProfile
      }}
    >
      {children}
    </AuthContext.Provider>
  );
};

export const useAuth = () => {
  const context = useContext(AuthContext);
  if (!context) throw new Error('useAuth must be used within AuthProvider');
  return context;
};
