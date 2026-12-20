// server/src/config/firebase.ts
// Firebase Admin SDK v14 — Modular API
import { initializeApp, getApps, cert, App, applicationDefault } from 'firebase-admin/app';
import { getAuth, Auth, DecodedIdToken } from 'firebase-admin/auth';
import fs from 'fs';

let firebaseInitialized = false;
let firebaseApp: App | null = null;

export function initializeFirebaseAdmin(): boolean {
  if (firebaseInitialized && getApps().length > 0) {
    return true;
  }

  const projectId = process.env.FIREBASE_PROJECT_ID;
  const clientEmail = process.env.FIREBASE_CLIENT_EMAIL;
  let privateKey = process.env.FIREBASE_PRIVATE_KEY;
  const serviceAccountPath = process.env.FIREBASE_SERVICE_ACCOUNT_PATH;

  // 1. Try Service Account JSON file path if specified
  if (serviceAccountPath && fs.existsSync(serviceAccountPath)) {
    try {
      const serviceAccount = JSON.parse(fs.readFileSync(serviceAccountPath, 'utf8'));
      firebaseApp = initializeApp({
        credential: cert(serviceAccount),
        projectId: serviceAccount.project_id || projectId
      });
      firebaseInitialized = true;
      console.log('[FIREBASE ADMIN] Initialized via Service Account JSON.');
      return true;
    } catch (err: any) {
      console.error('[FIREBASE ADMIN] Failed to initialize via service account JSON:', err.message);
    }
  }

  // 2. Try direct environment variables
  if (projectId && clientEmail && privateKey) {
    try {
      // Format private key escaped newlines if needed
      if (privateKey.includes('\\n')) {
        privateKey = privateKey.replace(/\\n/g, '\n');
      }
      firebaseApp = initializeApp({
        credential: cert({ projectId, clientEmail, privateKey }),
        projectId
      });
      firebaseInitialized = true;
      console.log(`[FIREBASE ADMIN] Initialized via environment credentials (Project: ${projectId}).`);
      return true;
    } catch (err: any) {
      console.error('[FIREBASE ADMIN] Failed to initialize via environment credentials:', err.message);
    }
  }

  // 3. Fallback for test/development mode with explicit project ID
  if (projectId && process.env.NODE_ENV !== 'production') {
    try {
      if (getApps().length === 0) {
        firebaseApp = initializeApp({ projectId });
      }
      firebaseInitialized = true;
      console.log(`[FIREBASE ADMIN] Initialized in development mode (Project: ${projectId}).`);
      return true;
    } catch (err: any) {
      console.warn('[FIREBASE ADMIN] Dev initialization notice:', err.message);
    }
  }

  // Missing configuration
  if (process.env.NODE_ENV === 'production' && process.env.REQUIRE_FIREBASE === 'true') {
    throw new Error('FATAL SECURITY ERROR: Mandatory Firebase Admin credentials (FIREBASE_PROJECT_ID, FIREBASE_CLIENT_EMAIL, FIREBASE_PRIVATE_KEY) are missing in production.');
  }

  return false;
}

export function isFirebaseConfigured(): boolean {
  return firebaseInitialized && getApps().length > 0;
}

export async function verifyFirebaseIdToken(token: string): Promise<DecodedIdToken | null> {
  if (!token || typeof token !== 'string') return null;

  // Ensure Admin SDK is initialized
  if (!isFirebaseConfigured()) {
    initializeFirebaseAdmin();
  }

  // If initialized with valid credentials, verify with live Admin SDK
  if (isFirebaseConfigured()) {
    try {
      const auth = getAuth();
      // P6-12: Enforce revocation check in production
      const decoded = await auth.verifyIdToken(token, process.env.NODE_ENV === 'production');
      return decoded;
    } catch (err: any) {
      // P6-13: Mock Firebase tokens allowed ONLY in explicit test opt-in mode
      if (
        process.env.NODE_ENV === 'test' &&
        process.env.ALLOW_MOCK_FIREBASE === 'true' &&
        token.startsWith('mock_fb_token_')
      ) {
        return buildMockDecodedToken(token);
      }
      return null;
    }
  }

  // P6-13: Fallback for mock tokens strictly restricted to explicit test opt-in
  if (
    process.env.NODE_ENV === 'test' &&
    process.env.ALLOW_MOCK_FIREBASE === 'true' &&
    token.startsWith('mock_fb_token_')
  ) {
    return buildMockDecodedToken(token);
  }

  return null;
}

function buildMockDecodedToken(token: string): DecodedIdToken {
  const rest = token.substring('mock_fb_token_'.length);
  let uid = 'user-athlete-1';
  let email = 'alex@shadowhunter.com';
  let emailVerified = true;

  if (rest.includes(':::')) {
    const [u, e, v] = rest.split(':::');
    if (u) uid = u;
    if (e) email = e;
    if (v === 'false') emailVerified = false;
  } else {
    const parts = token.split('_');
    uid = parts[3] || 'user-athlete-1';
    email = parts[4] || 'alex@shadowhunter.com';
  }

  return {
    uid,
    email,
    auth_time: Math.floor(Date.now() / 1000),
    user_id: uid,
    sub: uid,
    iat: Math.floor(Date.now() / 1000),
    exp: Math.floor(Date.now() / 1000) + 3600,
    email_verified: emailVerified,
    firebase: { identities: {}, sign_in_provider: 'password' },
    aud: process.env.FIREBASE_PROJECT_ID || 'shadow-hunter-fitness',
    iss: `https://securetoken.google.com/${process.env.FIREBASE_PROJECT_ID || 'shadow-hunter-fitness'}`
  } as DecodedIdToken;
}

export function getAdminAuth(): Auth | null {
  if (!isFirebaseConfigured()) {
    initializeFirebaseAdmin();
  }
  return isFirebaseConfigured() ? getAuth() : null;
}
