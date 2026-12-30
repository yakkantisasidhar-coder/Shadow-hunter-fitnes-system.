// client/src/config/firebase.ts
// Firebase Client SDK Configuration for Shadow Hunter Fitness System
//
// This file initializes the Firebase client app and exports auth helpers.
// All Firebase credentials here are PUBLIC client-side keys (safe to expose).
// The PRIVATE key (service account) is ONLY on the server — never here.

import { initializeApp, FirebaseApp, getApps } from 'firebase/app';
import {
  getAuth,
  Auth,
  GoogleAuthProvider,
  signInWithPopup,
  signInWithEmailAndPassword,
  createUserWithEmailAndPassword,
  signOut as firebaseSignOut,
  onAuthStateChanged,
  User as FirebaseUser,
  sendPasswordResetEmail,
  sendEmailVerification,
  getIdToken
} from 'firebase/auth';

// Firebase client configuration from environment variables
// These are PUBLIC keys — safe to include in client bundles
const env = (import.meta as any).env || {};
const firebaseConfig = {
  apiKey: env.VITE_FIREBASE_API_KEY || '',
  authDomain: env.VITE_FIREBASE_AUTH_DOMAIN || '',
  projectId: env.VITE_FIREBASE_PROJECT_ID || '',
  storageBucket: env.VITE_FIREBASE_STORAGE_BUCKET || '',
  messagingSenderId: env.VITE_FIREBASE_MESSAGING_SENDER_ID || '',
  appId: env.VITE_FIREBASE_APP_ID || ''
};

let firebaseApp: FirebaseApp | null = null;
let firebaseAuth: Auth | null = null;
let firebaseReady = false;

/**
 * Check if Firebase client is properly configured.
 * Returns false if required environment variables are missing.
 */
export function isFirebaseClientConfigured(): boolean {
  return !!(
    firebaseConfig.apiKey &&
    firebaseConfig.authDomain &&
    firebaseConfig.projectId &&
    firebaseConfig.appId
  );
}

/**
 * Initialize Firebase client SDK.
 * Safe to call multiple times — only initializes once.
 */
export function initializeFirebaseClient(): { app: FirebaseApp; auth: Auth } | null {
  if (firebaseReady && firebaseApp && firebaseAuth) {
    return { app: firebaseApp, auth: firebaseAuth };
  }

  if (!isFirebaseClientConfigured()) {
    console.warn(
      '[FIREBASE CLIENT] Firebase configuration is incomplete. ' +
      'Set VITE_FIREBASE_API_KEY, VITE_FIREBASE_AUTH_DOMAIN, VITE_FIREBASE_PROJECT_ID, and VITE_FIREBASE_APP_ID in client/.env'
    );
    return null;
  }

  try {
    // Don't re-initialize if already initialized
    if (getApps().length === 0) {
      firebaseApp = initializeApp(firebaseConfig);
    } else {
      firebaseApp = getApps()[0];
    }
    firebaseAuth = getAuth(firebaseApp);
    firebaseReady = true;
    console.log('[FIREBASE CLIENT] Initialized successfully.');
    return { app: firebaseApp, auth: firebaseAuth };
  } catch (err: any) {
    console.error('[FIREBASE CLIENT] Initialization error:', err.message);
    return null;
  }
}

/**
 * Get the Firebase Auth instance (initializes if needed).
 */
export function getFirebaseAuth(): Auth | null {
  if (firebaseAuth) return firebaseAuth;
  const result = initializeFirebaseClient();
  return result?.auth || null;
}

/**
 * Sign in with email and password via Firebase.
 * Returns the Firebase User on success.
 */
export async function firebaseSignIn(email: string, password: string): Promise<FirebaseUser> {
  const auth = getFirebaseAuth();
  if (!auth) {
    throw new Error('Firebase is not configured. Please use standard login.');
  }
  const credential = await signInWithEmailAndPassword(auth, email, password);
  return credential.user;
}

/**
 * Sign in or sign up with Google via Firebase Auth popup.
 * Never falls back to password auth on failure or cancellation.
 */
export async function firebaseSignInWithGoogle(): Promise<{ user: FirebaseUser; idToken: string }> {
  const auth = getFirebaseAuth();
  if (!auth) {
    throw new Error('Google authentication is not configured on this environment.');
  }
  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({ prompt: 'select_account' });
  try {
    const credential = await signInWithPopup(auth, provider);
    const idToken = await getIdToken(credential.user, true);
    if (!idToken) {
      throw new Error('Unable to retrieve verified Google authentication token.');
    }
    return { user: credential.user, idToken };
  } catch (err: any) {
    if (err?.code === 'auth/popup-closed-by-user' || err?.code === 'auth/cancelled-popup-request') {
      throw new Error('Google sign-in was cancelled.');
    }
    if (err?.code === 'auth/popup-blocked') {
      throw new Error('Sign-in popup was blocked by your browser. Please allow popups and try again.');
    }
    if (err?.code === 'auth/unauthorized-domain') {
      const host = typeof window !== 'undefined' ? window.location.hostname : 'this domain';
      throw new Error(
        `Domain '${host}' is not authorized in Firebase Authentication. Add it under Firebase Console → Authentication → Settings → Authorized domains.`
      );
    }
    throw new Error(err?.message || 'Google authentication failed.');
  }
}

/**
 * Register a new user with email and password via Firebase.
 * Returns the Firebase User on success.
 */
export async function firebaseRegister(email: string, password: string): Promise<FirebaseUser> {
  const auth = getFirebaseAuth();
  if (!auth) {
    throw new Error('Firebase is not configured. Please use standard registration.');
  }
  const credential = await createUserWithEmailAndPassword(auth, email, password);
  // Send email verification
  if (credential.user) {
    try {
      await sendEmailVerification(credential.user);
    } catch (e) {
      console.warn('[FIREBASE CLIENT] Email verification send failed:', e);
    }
  }
  return credential.user;
}

/**
 * Get the current Firebase ID token for the authenticated user.
 * This token is sent to our backend for server-side verification.
 */
export async function getFirebaseIdToken(forceRefresh = false): Promise<string | null> {
  const auth = getFirebaseAuth();
  if (!auth || !auth.currentUser) return null;
  try {
    return await getIdToken(auth.currentUser, forceRefresh);
  } catch (err) {
    console.error('[FIREBASE CLIENT] Failed to get ID token:', err);
    return null;
  }
}

/**
 * Sign out from Firebase.
 */
export async function firebaseLogout(): Promise<void> {
  const auth = getFirebaseAuth();
  if (auth) {
    await firebaseSignOut(auth);
  }
}

/**
 * Send password reset email via Firebase.
 */
export async function firebaseResetPassword(email: string): Promise<void> {
  const auth = getFirebaseAuth();
  if (!auth) {
    throw new Error('Firebase is not configured.');
  }
  await sendPasswordResetEmail(auth, email);
}

/**
 * Subscribe to Firebase auth state changes.
 * Returns an unsubscribe function.
 */
export function onFirebaseAuthStateChanged(
  callback: (user: FirebaseUser | null) => void
): (() => void) | null {
  const auth = getFirebaseAuth();
  if (!auth) return null;
  return onAuthStateChanged(auth, callback);
}

// Re-export types for convenience
export type { FirebaseUser };
