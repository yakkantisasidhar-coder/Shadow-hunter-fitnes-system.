import React, { createContext, useContext, useEffect, useState, useCallback, useRef } from 'react';
import { UserProfile, UserRole } from '../types';
import { api } from '../services/api';
import {
  isFirebaseClientConfigured,
  initializeFirebaseClient,
  firebaseSignIn,
  getFirebaseIdToken,
  firebaseSignInWithGoogle,
  firebaseLogout,
  onFirebaseAuthStateChanged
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
  const initAuth = useCallback(async () => {
    try {
      const token = api.getToken();

      if (token) {
        try {
          const res = await api.getMe();
          setUser(res.user);
          return;
        } catch (err) {
          console.warn('[AUTH] Stored session token rejected; checking Firebase session:', err);
          api.setToken(null, null);
        }
      }

      // Restore session via active Firebase user if configured (handles expired JWT & browser restart)
      if (isFirebaseClientConfigured()) {
        initializeFirebaseClient();
        const fbToken = await getFirebaseIdToken(true);
        if (fbToken) {
          const res = await api.firebaseLogin(fbToken);
          api.setToken(res.token, res.user.id);
          setUser(res.user);
          return;
        }
      }

      setUser(null);
    } catch (err) {
      console.warn('[AUTH] Session validation failed:', err);
      api.setToken(null, null);
      setUser(null);
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    initAuth();
  }, [initAuth]);

  // Keep session synchronized with Firebase auth state changes (e.g. token refresh or external sign-out)
  useEffect(() => {
    if (!isFirebaseClientConfigured()) return;
    initializeFirebaseClient();
    const unsub = onFirebaseAuthStateChanged((fbUser) => {
      if (!fbUser && !api.getToken()) {
        setUser(null);
      }
    });
    firebaseUnsubRef.current = unsub;
    return () => {
      if (firebaseUnsubRef.current) {
        firebaseUnsubRef.current();
        firebaseUnsubRef.current = null;
      }
    };
  }, []);

  const login = useCallback(async (email: string, pass: string): Promise<UserProfile> => {
    const cleanEmail = email.trim();
    if (isFirebaseClientConfigured()) {
      let idToken: string | null = null;
      let fbAuthFailed = false;
      let fbAuthError: any = null;

      try {
        await firebaseSignIn(cleanEmail, pass);
        idToken = await getFirebaseIdToken(true);
      } catch (err: any) {
        fbAuthFailed = true;
        fbAuthError = err;
      }

      if (idToken) {
        const res = await api.firebaseLogin(idToken);
        api.setToken(res.token, res.user.id);
        setUser(res.user);
        return res.user;
      }

      if (!fbAuthFailed && !idToken) {
        throw new Error('Unable to retrieve Firebase ID token. Please try again.');
      }

      // Only fall back to backend password login for legacy/non-Firebase accounts
      const code = fbAuthError?.code;
      if (code === 'auth/user-not-found' || code === 'auth/invalid-credential') {
        try {
          const res = await api.login(cleanEmail, pass);
          api.setToken(res.token, res.user.id);
          setUser(res.user);
          return res.user;
        } catch (backendErr: any) {
          const bMsg = String(backendErr?.message || '');
          if (bMsg.toLowerCase().includes('suspended') || bMsg.toLowerCase().includes('disabled')) {
            throw backendErr;
          }
          throw new Error('Invalid email or password. Please check your credentials and try again.');
        }
      }
      if (code === 'auth/wrong-password') {
        throw new Error('Incorrect password. Please try again or use Forgot Password.');
      }
      if (code === 'auth/user-disabled') {
        throw new Error('This account has been disabled. Please contact platform administration.');
      }
      if (code === 'auth/too-many-requests') {
        throw new Error('Too many failed sign-in attempts. Please wait a moment and try again.');
      }
      if (code === 'auth/unauthorized-domain') {
        const host = typeof window !== 'undefined' ? window.location.hostname : 'this domain';
        throw new Error(`Domain '${host}' is not authorized in Firebase Authentication.`);
      }

      throw fbAuthError || new Error('Firebase authentication failed.');
    }

    const res = await api.login(cleanEmail, pass);
    api.setToken(res.token, res.user.id);
    setUser(res.user);
    return res.user;
  }, []);

  const register = useCallback(async (payload: { fullName: string; email: string; password: string }) => {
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
  }, []);

  const loginWithGoogle = useCallback(async (): Promise<UserProfile> => {
    try {
      const { idToken } = await firebaseSignInWithGoogle();
      if (!idToken) {
        throw new Error('Could not retrieve Google authentication token. Please try again.');
      }
      const res = await api.firebaseLogin(idToken);
      api.setToken(res.token, res.user.id);
      setUser(res.user);
      return res.user;
    } catch (err: any) {
      const code = err?.code;
      if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') {
        throw new Error('Google sign-in was cancelled. Please try again when ready.');
      }
      if (code === 'auth/popup-blocked') {
        throw new Error('Your browser blocked the Google sign-in popup. Please allow popups and try again.');
      }
      if (code === 'auth/unauthorized-domain') {
        const host = typeof window !== 'undefined' ? window.location.hostname : 'this domain';
        throw new Error(`Domain '${host}' is not authorized in Firebase Authentication.`);
      }
      if (code === 'auth/network-request-failed') {
        throw new Error('Network error during Google sign-in. Please check your connection and try again.');
      }
      if (code === 'auth/account-exists-with-different-credential') {
        throw new Error('An account already exists with this email using a different sign-in method. Please sign in with email and password.');
      }
      throw err;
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
