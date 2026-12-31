// server/src/routes/auth.ts
import { Router } from 'express';
import crypto from 'crypto';
import bcrypt from 'bcryptjs';
import { dbStore } from '../db/store.js';
import { signUserToken, requireAuth, AuthenticatedRequest } from '../middleware/auth.js';
import { UserProfile } from '../types.js';
import { sendMail, buildOtpEmailTemplate, isEmailProviderConfigured } from '../utils/email.js';
import { verifyFirebaseIdToken, isFirebaseConfigured, initializeFirebaseAdmin } from '../config/firebase.js';
import { getActiveBackend } from '../db/pg.js';
import {
  userProfileRepository,
  authRepository,
  resolveFirebaseIdentity,
  RepositoryConflictError
} from '../db/repositories/index.js';

export const authRouter = Router();

// CSPRNG token & 6-digit OTP generators for email verification & password resets
function generateVerificationToken(): string {
  return crypto.randomBytes(32).toString('hex');
}

function generateSixDigitOtp(): string {
  return String(crypto.randomInt(100000, 1000000));
}

function hashToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

const OTP_EXPIRY_MS = 10 * 60 * 1000;
const OTP_MAX_ATTEMPTS = 5;
const OTP_RESEND_COOLDOWN_MS = 60 * 1000;

// Login
authRouter.post('/login', async (req, res, next) => {
  const { email, password } = req.body;

  if (!email || !password) {
    return res.status(400).json({ error: 'Email and password are required' });
  }

  if (getActiveBackend() === 'postgres') {
    try {
      const user = await authRepository.loginLookupByEmail(String(email));
      if (!user) {
        return res.status(401).json({ error: 'Invalid credentials. Please verify your email and password.' });
      }
      const passwordMatches = await bcrypt.compare(String(password), user.passwordHash);
      if (!passwordMatches) {
        return res.status(401).json({ error: 'Invalid credentials. Please verify your email and password.' });
      }
      if (!user.isActive || user.isSuspended) {
        return res.status(403).json({ error: 'Account suspended. Please contact platform administration.' });
      }

      const token = signUserToken({
        id: user.id,
        email: user.email,
        role: user.role,
        tokenVersion: user.tokenVersion
      });

      await authRepository.recordLoginAudit(
        { userId: user.id },
        {
          email: user.email,
          role: user.role,
          action: 'USER_LOGIN',
          details: 'User authenticated successfully.',
          ipAddress: req.ip || '127.0.0.1'
        }
      );

      const profile = await userProfileRepository.getOwnProfile({ userId: user.id });
      return res.json({
        token,
        user: profile || {
          id: user.id,
          email: user.email,
          role: user.role,
          fullName: user.fullName || 'Fitness User',
          subscriptionTier: user.subscriptionTier || 'free'
        }
      });
    } catch (err) {
      return next(err);
    }
  }

  const user = dbStore.findUserByEmail(email);
  if (!user) {
    return res.status(401).json({ error: 'Invalid credentials. Please verify your email and password.' });
  }

  const passwordMatches = await bcrypt.compare(password, user.passwordHash);
  if (!passwordMatches) {
    return res.status(401).json({ error: 'Invalid credentials. Please verify your email and password.' });
  }

  const profile = dbStore.getUserProfile(user.id);
  if (profile?.isSuspended) {
    return res.status(403).json({ error: 'Account suspended. Please contact platform administration.' });
  }

  const token = signUserToken({ id: user.id, email: user.email, role: user.role });

  dbStore.addAuditLog({
    actorId: user.id,
    actorEmail: user.email,
    actorRole: user.role,
    action: 'USER_LOGIN',
    targetType: 'user',
    targetId: user.id,
    details: 'User authenticated successfully.',
    ipAddress: req.ip || '127.0.0.1'
  });

  return res.json({
    token,
    user: profile || {
      id: user.id,
      email: user.email,
      role: user.role,
      fullName: 'Fitness User',
      subscriptionTier: 'free',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString()
    }
  });
});

/**
 * Firebase Login / Sync Endpoint
 *
 * Accepts a Firebase ID Token from the client, verifies it server-side,
 * and either links to an existing account or creates a new one.
 * Returns a custom JWT for backward compatibility with the existing session system.
 *
 * Flow:
 * 1. Verify Firebase ID Token via Admin SDK (or mock in dev).
 * 2. Look up existing user by firebaseUid, then by verified email.
 * 3. If found: link firebaseUid if not set, return custom JWT + profile.
 * 4. If not found: create a new user account linked to the Firebase UID.
 * 5. Always audit-log the event.
 */
authRouter.post('/firebase-login', async (req, res) => {
  const { idToken, fullName } = req.body;

  if (!idToken || typeof idToken !== 'string') {
    return res.status(400).json({ error: 'Firebase ID token is required.' });
  }

  try {
    const fbDecoded = await verifyFirebaseIdToken(idToken);
    if (!fbDecoded || !fbDecoded.uid) {
      return res.status(401).json({ error: 'Invalid or expired Firebase token.' });
    }

    const firebaseUid = fbDecoded.uid;
    const firebaseEmail = fbDecoded.email?.toLowerCase();
    const emailVerified = fbDecoded.email_verified || false;

    if (!firebaseEmail) {
      return res.status(400).json({ error: 'Firebase account must have an email address.' });
    }

    if (getActiveBackend() === 'postgres') {
      const existing = await resolveFirebaseIdentity(
        firebaseUid,
        emailVerified === true ? firebaseEmail : null,
        emailVerified === true
      );

      if (existing) {
        if (!existing.isActive || existing.isSuspended) {
          return res.status(403).json({ error: 'Account suspended by platform administration.' });
        }
        if (!existing.firebaseUid) {
          if (emailVerified !== true) {
            return res.status(403).json({ error: 'Verified email ownership is required to link an existing account.' });
          }
          await authRepository.linkFirebaseUid({
            firebaseUid,
            verifiedEmail: firebaseEmail
         });
        }

        const loginInfo = await authRepository.loginLookupByEmail(existing.email);
        const token = signUserToken({
          id: existing.id,
          email: existing.email,
          role: existing.role,
          tokenVersion: loginInfo?.tokenVersion || 1
        });

        await authRepository.recordLoginAudit(
          { userId: existing.id },
          {
            email: existing.email,
            role: existing.role,
            action: 'FIREBASE_LOGIN',
            details: `Firebase authentication successful. UID: ${firebaseUid}.`,
            ipAddress: req.ip || '127.0.0.1'
          }
        );

        const profile = await userProfileRepository.getOwnProfile({ userId: existing.id });
        return res.json({
          token,
          firebaseUid,
          user: profile || {
            id: existing.id,
            email: existing.email,
            role: existing.role,
            fullName: fullName || fbDecoded.name || 'Fitness User',
            subscriptionTier: loginInfo?.subscriptionTier || 'free'
          },
          isNewAccount: false,
          message: 'Firebase authentication successful. Existing account linked.'
        });
      }

      if (emailVerified !== true) {
        // Also check if an unverified email matches an existing unlinked account -> reject hijacking
        const emailOwner = await authRepository.loginLookupByEmail(firebaseEmail);
        if (emailOwner) {
          return res.status(403).json({ error: 'Verified email ownership is required to link an existing account.' });
        }
      }

      const newUserId = `user-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`;
      const randomPassword = `firebase_managed_${crypto.randomBytes(32).toString('hex')}`;
      const passwordHash = await bcrypt.hash(randomPassword, 10);

      let created;
      try {
        created = await authRepository.registerIndividual({
          id: newUserId,
          email: firebaseEmail,
          passwordHash,
          fullName: fullName || fbDecoded.name || 'Fitness User',
          firebaseUid,
          isVerified: emailVerified === true,
          ipAddress: req.ip || '127.0.0.1',
          auditAction: 'FIREBASE_REGISTER',
          auditDetails: `New account created via Firebase authentication. UID: ${firebaseUid}.`
        });
      } catch (regErr: any) {
        if (regErr instanceof RepositoryConflictError) {
          return res.status(409).json({ error: 'This email is already linked to another authentication identity.' });
        }
        throw regErr;
      }

      const token = signUserToken({
        id: created.id,
        email: created.email,
        role: 'individual',
        tokenVersion: 1
      });

      return res.status(201).json({
        token,
        firebaseUid,
        user: created,
        isNewAccount: true,
        message: 'New account created via Firebase authentication.'
      });
    }

    const store = dbStore.getData();

    // 1. Look up by firebaseUid first (already linked)
    let existingUser = store.users.find((u: any) => u.firebaseUid === firebaseUid);

    // 2. If not linked yet, try by email ONLY when Firebase confirms email_verified === true
    if (!existingUser && emailVerified === true && firebaseEmail) {
      const emailCandidate = store.users.find(
        (u: any) => u.email.toLowerCase() === firebaseEmail
      );
      if (emailCandidate) {
        if ((emailCandidate as any).firebaseUid && (emailCandidate as any).firebaseUid !== firebaseUid) {
          return res.status(409).json({ error: 'This email is already linked to another authentication identity.' });
        }
        existingUser = emailCandidate;
      }
    }

    // 3. If still not found, check by permanent user ID
    if (!existingUser && firebaseUid) {
      existingUser = store.users.find((u: any) => u.id === firebaseUid);
    }

    if (existingUser) {
      // Link firebaseUid to existing account if not already set (only when email is verified)
      if (!(existingUser as any).firebaseUid) {
        if (emailVerified !== true) {
          return res.status(403).json({ error: 'Verified email ownership is required to link an existing account.' });
        }
        dbStore.updateUser(existingUser.id, { firebaseUid } as any);
      }

      const profile = dbStore.getUserProfile(existingUser.id);
      if (profile?.isSuspended) {
        return res.status(403).json({ error: 'Account suspended by platform administration.' });
      }

      // Issue a custom JWT for backward session compatibility
      const token = signUserToken({
        id: existingUser.id,
        email: existingUser.email,
        role: existingUser.role
      });

      dbStore.addAuditLog({
        actorId: existingUser.id,
        actorEmail: existingUser.email,
        actorRole: existingUser.role,
        action: 'FIREBASE_LOGIN',
        targetType: 'user',
        targetId: existingUser.id,
        details: `Firebase authentication successful. UID: ${firebaseUid}. Account linked: true.`,
        ipAddress: req.ip || '127.0.0.1'
      });

      return res.json({
        token,
        firebaseUid,
        user: profile || {
          id: existingUser.id,
          email: existingUser.email,
          role: existingUser.role,
          fullName: (profile as any)?.fullName || fullName || 'Fitness User',
          subscriptionTier: 'free',
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString()
        },
        isNewAccount: false,
        message: 'Firebase authentication successful. Existing account linked.'
      });
    }

    // 3. No existing user found — create a new account
    const newUserId = `user-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`;
    const shId = dbStore.generateUniqueShId();
    const randomPassword = `firebase_managed_${crypto.randomBytes(32).toString('hex')}`;
    const passwordHash = await bcrypt.hash(randomPassword, 10);

    const newProfile: UserProfile = {
      id: newUserId,
      shId,
      email: firebaseEmail,
      fullName: fullName || fbDecoded.name || 'Fitness User',
      role: 'individual',
      subscriptionTier: 'free',
      fitnessExperience: 'beginner',
      fitnessGoal: 'general_fitness',
      workoutLocation: 'home',
      activityLevel: 'moderately_active',
      dietaryPreferences: [],
      availableWorkoutTime: 45,
      isVerified: emailVerified,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString()
    };

    dbStore.addUser(
      {
        id: newUserId,
        shId,
        email: firebaseEmail,
        passwordHash,
        role: 'individual',
        isVerified: emailVerified,
        firebaseUid
      } as any,
      newProfile
    );

    const token = signUserToken({
      id: newUserId,
      email: firebaseEmail,
      role: 'individual'
    });

    dbStore.addAuditLog({
      actorId: newUserId,
      actorEmail: firebaseEmail,
      actorRole: 'individual',
      action: 'FIREBASE_REGISTER',
      targetType: 'user',
      targetId: newUserId,
      details: `New account created via Firebase authentication. UID: ${firebaseUid}.`,
      ipAddress: req.ip || '127.0.0.1'
    });

    return res.status(201).json({
      token,
      firebaseUid,
      user: newProfile,
      isNewAccount: true,
      message: 'New account created via Firebase authentication.'
    });

  } catch (err: any) {
    console.error('[FIREBASE LOGIN] Error:', err.message);
    return res.status(500).json({ error: 'Firebase authentication failed. Please try again.' });
  }
});

// Firebase status check endpoint
authRouter.get('/firebase-status', (_req, res) => {
  initializeFirebaseAdmin();

  const configured = isFirebaseConfigured();

  return res.json({
    firebaseConfigured: configured,
    authMethods: ['custom_jwt', ...(configured ? ['firebase'] : [])]
  });
});

// Register
authRouter.post('/register', async (req, res) => {
  const {
    email,
    password,
    fullName,
    age,
    gender,
    height,
    currentWeight,
    targetWeight,
    fitnessExperience,
    fitnessGoal,
    workoutLocation,
    activityLevel,
    dietaryPreferences,
    availableWorkoutTime,
    role = 'individual'
  } = req.body;

  if (!email || !password || !fullName) {
    return res.status(400).json({ error: 'Full name, email, and password are required' });
  }

  const normalizedEmail = String(email).trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail)) {
    return res.status(400).json({ error: 'Please enter a valid email address.' });
  }

  // P6-01: Prevent self-assigned privileged roles on public registration
  if (role !== undefined && role !== 'individual') {
    return res.status(403).json({ error: 'Forbidden: Public registration is restricted to individual accounts.' });
  }
  const assignedRole: UserProfile['role'] = 'individual';

  // Fail fast before creating orphaned unverified accounts if production has no email provider configured
  if (process.env.NODE_ENV === 'production' && !isEmailProviderConfigured()) {
    return res.status(503).json({
      error: 'Email verification service is not configured on this server. Please contact support.',
      emailProviderUnavailable: true
    });
  }

  if (getActiveBackend() === 'postgres') {
    try {
      const newUserId = `user-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`;
      const otp = generateSixDigitOtp();
      const otpHash = hashToken(otp);
      const passwordHash = await bcrypt.hash(String(password), 10);

      const created = await authRepository.registerIndividual({
        id: newUserId,
        email: normalizedEmail,
        passwordHash,
        fullName: String(fullName).trim(),
        verificationToken: otpHash,
        isVerified: false,
        ipAddress: req.ip || '127.0.0.1',
        auditAction: 'USER_REGISTERED',
        auditDetails: 'New account registered with role: individual'
      });

      await authRepository.issueEmailOtp({
        userId: created.id,
        email: created.email,
        otpHash,
        cooldownSeconds: 0
      });

      const token = signUserToken({
        id: created.id,
        email: created.email,
        role: 'individual',
        tokenVersion: 1
      });

      const otpMail = buildOtpEmailTemplate(otp, false);
      const emailSent = await sendMail(created.email, otpMail.subject, otpMail.text, otpMail.html);
      if (!emailSent) {
        return res.status(503).json({
          error: 'Account created, but we could not deliver the verification email right now. Please try resending the code shortly.',
          emailDeliveryFailed: true,
          requiresOtpVerification: true,
          email: created.email
        });
      }

      return res.status(201).json({
        token,
        user: created,
        requiresOtpVerification: true,
        message: 'A 6-digit verification code has been sent to your email.'
      });
    } catch (err: any) {
      console.error('[AUTH REGISTER ERROR]', err);
      if (err instanceof RepositoryConflictError) {
        const msg = String(err.message || '').toLowerCase();
        const isEmailConflict = msg.includes('email') || msg.includes('uq_users_email_lower');
        if (isEmailConflict) {
          return res.status(409).json({
            error: 'An account with this email address already exists. Please sign in or resend your verification code.',
            code: 'EMAIL_EXISTS'
          });
        }
        return res.status(409).json({
          error: 'A temporary registration conflict occurred. Please try again.',
          code: 'REGISTRATION_CONFLICT'
        });
      }

      return res.status(500).json({
        error: 'Registration failed. Please try again.'
      });
    }
  }

  const existing = dbStore.findUserByEmail(normalizedEmail);
  if (existing) {
    return res.status(409).json({
      error: 'An account with this email address already exists. Please sign in or resend your verification code.',
      code: 'EMAIL_EXISTS'
    });
  }

  const newUserId = `user-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`;
  const shId = dbStore.generateUniqueShId();
  const otp = generateSixDigitOtp();
  const otpHash = hashToken(otp);

  const newProfile: UserProfile = {
    id: newUserId,
    shId,
    email,
    fullName,
    age: age ? Number(age) : undefined,
    gender,
    height: height ? Number(height) : undefined,
    currentWeight: currentWeight ? Number(currentWeight) : undefined,
    targetWeight: targetWeight ? Number(targetWeight) : undefined,
    fitnessExperience: fitnessExperience || 'beginner',
    fitnessGoal: fitnessGoal || 'general_fitness',
    workoutLocation: workoutLocation || 'home',
    activityLevel: activityLevel || 'moderately_active',
    dietaryPreferences: dietaryPreferences || [],
    availableWorkoutTime: availableWorkoutTime ? Number(availableWorkoutTime) : 45,
    role: assignedRole,
    subscriptionTier: 'free',
    isVerified: false,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString()
  };

  const passwordHash = await bcrypt.hash(password, 10);
  dbStore.addUser(
    { id: newUserId, shId, email, passwordHash, role: assignedRole, isVerified: false, verificationToken: otpHash },
    newProfile
  );

  const data = dbStore.getData();
  if (!data.emailOtps) data.emailOtps = [];
  const nowIso = new Date().toISOString();
  data.emailOtps.push({
    id: `otp-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`,
    userId: newUserId,
    email: String(email).trim().toLowerCase(),
    otpHash,
    expiresAt: new Date(Date.now() + OTP_EXPIRY_MS).toISOString(),
    attempts: 0,
    maxAttempts: OTP_MAX_ATTEMPTS,
    createdAt: nowIso
  });
  dbStore.save();

  const token = signUserToken({ id: newUserId, email, role: assignedRole });

  dbStore.addAuditLog({
    actorId: newUserId,
    actorEmail: email,
    actorRole: newProfile.role,
    action: 'USER_REGISTERED',
    targetType: 'user',
    targetId: newUserId,
    details: `New account registered with role: ${newProfile.role}`,
    ipAddress: req.ip || '127.0.0.1'
  });

  const otpMail = buildOtpEmailTemplate(otp, false);
  const emailSent = await sendMail(email, otpMail.subject, otpMail.text, otpMail.html);
  if (!emailSent) {
    return res.status(503).json({
      error: 'Account created, but we could not deliver the verification email right now. Please try resending the code shortly.',
      emailDeliveryFailed: true,
      requiresOtpVerification: true
    });
  }

  return res.status(201).json({
    token,
    user: newProfile,
    requiresOtpVerification: true,
    message: 'A 6-digit verification code has been sent to your email.'
  });
});

// 6-Digit Email OTP Verification
authRouter.post('/verify-email-otp', async (req, res, next) => {
  const { email, otp } = req.body;
  const cleanEmail = typeof email === 'string' ? email.trim().toLowerCase() : '';
  const cleanOtp = typeof otp === 'string' ? otp.replace(/\D/g, '') : '';

  if (!cleanEmail || cleanOtp.length !== 6) {
    return res.status(400).json({ error: 'Valid email and 6-digit verification code are required.' });
  }

  const otpHash = hashToken(cleanOtp);

  if (getActiveBackend() === 'postgres') {
    try {
      const result = await authRepository.verifyEmailOtp({ email: cleanEmail, otpHash });
      if (result.status === 'not_found') {
        return res.status(400).json({ error: 'Invalid or expired verification code.' });
      }
      if (result.status === 'expired') {
        return res.status(400).json({ error: 'Verification code has expired. Please request a new code.' });
      }
      if (result.status === 'max_attempts_exceeded') {
        return res.status(429).json({ error: 'Maximum verification attempts exceeded. Please request a new code.' });
      }
      if (result.status === 'invalid_otp') {
        return res.status(400).json({
          error: `Incorrect verification code. ${result.attemptsRemaining} attempt(s) remaining.`
        });
      }

      const profile = result.userId ? await userProfileRepository.getOwnProfile({ userId: result.userId }) : null;
      const loginInfo = await authRepository.loginLookupByEmail(cleanEmail);
      const token = result.userId
        ? signUserToken({
            id: result.userId,
            email: cleanEmail,
            role: loginInfo?.role || profile?.role || 'individual',
            tokenVersion: loginInfo?.tokenVersion || 1
          })
        : undefined;

      return res.json({
        success: true,
        isVerified: true,
        shId: result.shId || profile?.shId,
        token,
        user: profile,
        message: 'Email verified successfully!'
      });
    } catch (err) {
      return next(err);
    }
  }

  const data = dbStore.getData();
  if (!data.emailOtps) data.emailOtps = [];
  const activeOtp = [...data.emailOtps]
    .reverse()
    .find(o => o.email.toLowerCase() === cleanEmail && !o.consumedAt && !o.invalidatedAt);

  if (!activeOtp) {
    return res.status(400).json({ error: 'Invalid or expired verification code.' });
  }
  if (new Date(activeOtp.expiresAt).getTime() <= Date.now()) {
    activeOtp.invalidatedAt = new Date().toISOString();
    dbStore.save();
    return res.status(400).json({ error: 'Verification code has expired. Please request a new code.' });
  }
  if (activeOtp.attempts >= activeOtp.maxAttempts) {
    return res.status(429).json({ error: 'Maximum verification attempts exceeded. Please request a new code.' });
  }
  if (activeOtp.otpHash !== otpHash) {
    activeOtp.attempts += 1;
    if (activeOtp.attempts >= activeOtp.maxAttempts) {
      activeOtp.invalidatedAt = new Date().toISOString();
    }
    dbStore.save();
    const remaining = Math.max(0, activeOtp.maxAttempts - activeOtp.attempts);
    if (remaining === 0) {
      return res.status(429).json({ error: 'Maximum verification attempts exceeded. Please request a new code.' });
    }
    return res.status(400).json({ error: `Incorrect verification code. ${remaining} attempt(s) remaining.` });
  }

  const nowIso = new Date().toISOString();
  activeOtp.consumedAt = nowIso;

  const user = dbStore.findUserById(activeOtp.userId);
  if (!user) {
    return res.status(404).json({ error: 'Account not found.' });
  }

  const assignedShId = user.shId || dbStore.generateUniqueShId();
  dbStore.updateUser(user.id, {
    isVerified: true,
    verificationToken: undefined,
    shId: assignedShId
  });

  const profile = dbStore.getUserProfile(user.id);
  if (profile) {
    dbStore.setUserProfile(user.id, {
      ...profile,
      shId: profile.shId || assignedShId,
      isVerified: true,
      updatedAt: nowIso
    });
  }

  dbStore.addAuditLog({
    actorId: user.id,
    actorEmail: user.email,
    actorRole: user.role,
    action: 'EMAIL_VERIFIED',
    targetType: 'user',
    targetId: user.id,
    details: 'User email verified via 6-digit OTP.',
    ipAddress: req.ip || '127.0.0.1'
  });

  const updatedProfile = dbStore.getUserProfile(user.id);
  const token = signUserToken({ id: user.id, email: user.email, role: user.role, tokenVersion: (updatedProfile?.tokenVersion || 1) });

  return res.json({
    success: true,
    isVerified: true,
    shId: assignedShId,
    token,
    user: updatedProfile,
    message: 'Email verified successfully!'
  });
});

// Resend 6-Digit Email Verification OTP (with cooldown & account-enumeration protection)
authRouter.post('/resend-verification-otp', async (req, res, next) => {
  const cleanEmail = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
  if (!cleanEmail) {
    return res.status(400).json({ error: 'Email address is required.' });
  }

  const genericResponse = {
    success: true,
    message: 'If an unverified account exists for this email, a new 6-digit verification code has been sent.'
  };

  const otp = generateSixDigitOtp();
  const otpHash = hashToken(otp);

  if (getActiveBackend() === 'postgres') {
    try {
      const user = await authRepository.loginLookupByEmail(cleanEmail);
      if (!user || user.isVerified) {
        return res.json(genericResponse);
      }
      await authRepository.issueEmailOtp({
        userId: user.id,
        email: cleanEmail,
        otpHash,
        cooldownSeconds: 60
      });
      const otpMail = buildOtpEmailTemplate(otp, true);
      const emailSent = await sendMail(cleanEmail, otpMail.subject, otpMail.text, otpMail.html);
      if (!emailSent) {
        return res.status(503).json({
          error: 'Unable to deliver verification email right now. Please contact support or try again later.'
        });
      }
      return res.json(genericResponse);
    } catch (err: any) {
      if (err?.code === 'SH031') {
        return res.status(429).json({ error: 'Please wait 60 seconds before requesting another verification code.' });
      }
      return next(err);
    }
  }

  const user = dbStore.findUserByEmail(cleanEmail);
  if (!user || user.isVerified) {
    return res.json(genericResponse);
  }

  const data = dbStore.getData();
  if (!data.emailOtps) data.emailOtps = [];
  const latestActive = [...data.emailOtps]
    .reverse()
    .find(o => o.userId === user.id && !o.consumedAt && !o.invalidatedAt);

  if (latestActive && Date.now() - new Date(latestActive.createdAt).getTime() < OTP_RESEND_COOLDOWN_MS) {
    return res.status(429).json({ error: 'Please wait 60 seconds before requesting another verification code.' });
  }

  const nowIso = new Date().toISOString();
  for (const o of data.emailOtps) {
    if (o.userId === user.id && !o.consumedAt && !o.invalidatedAt) {
      o.invalidatedAt = nowIso;
    }
  }
  data.emailOtps.push({
    id: `otp-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`,
    userId: user.id,
    email: cleanEmail,
    otpHash,
    expiresAt: new Date(Date.now() + OTP_EXPIRY_MS).toISOString(),
    attempts: 0,
    maxAttempts: OTP_MAX_ATTEMPTS,
    createdAt: nowIso
  });
  dbStore.save();

  const otpMail = buildOtpEmailTemplate(otp, true);
  const emailSent = await sendMail(cleanEmail, otpMail.subject, otpMail.text, otpMail.html);
  if (!emailSent) {
    return res.status(503).json({
      error: 'Unable to deliver verification email right now. Please contact support or try again later.'
    });
  }

  return res.json(genericResponse);
});

// Email verification endpoint
authRouter.get('/verify-email', async (req, res) => {
  const token = (req.query.token as string) || (req.body?.token as string);
  if (!token) {
    return res.status(400).json({ error: 'Verification token is required' });
  }

  const user = dbStore.findUserByVerificationToken(hashToken(token));
  if (!user) {
    return res.status(400).json({ error: 'Invalid or expired verification token.' });
  }

  dbStore.updateUser(user.id, {
    isVerified: true,
    verificationToken: undefined
  });

  const profile = dbStore.getUserProfile(user.id);
  if (profile) {
    dbStore.setUserProfile(user.id, {
      ...profile,
      isVerified: true,
      updatedAt: new Date().toISOString()
    });
  }

  dbStore.addAuditLog({
    actorId: user.id,
    actorEmail: user.email,
    actorRole: user.role,
    action: 'EMAIL_VERIFIED',
    targetType: 'user',
    targetId: user.id,
    details: 'User email address verified successfully.',
    ipAddress: req.ip || '127.0.0.1'
  });

  return res.json({ message: 'Email successfully verified! Your account is fully active.', isVerified: true });
});

// Forgot Password
authRouter.post('/forgot-password', async (req, res) => {
  const { email } = req.body;
  if (!email) {
    return res.status(400).json({ error: 'Email is required' });
  }
  const cleanEmail = String(email).trim().toLowerCase();

  if (getActiveBackend() === 'postgres') {
    try {
      const pgUser = await authRepository.loginLookupByEmail(cleanEmail);
      if (pgUser && pgUser.isActive && !pgUser.isSuspended) {
        await authRepository.recordLoginAudit(
          { userId: pgUser.id },
          {
            email: pgUser.email,
            role: pgUser.role || 'individual',
            action: 'PASSWORD_RESET_REQUESTED',
            details: 'Password reset requested.',
            ipAddress: req.ip || '127.0.0.1'
          }
        );
      }
    } catch {
      // Never leak account existence or internal errors on forgot-password
    }
    return res.json({ message: 'If an account exists, a secure reset email has been dispatched.' });
  }

  const user = dbStore.findUserByEmail(cleanEmail);
  if (!user) {
    // For security reasons, don't leak whether the email exists
    return res.json({ message: 'If an account exists, a secure reset email has been dispatched.' });
  }

  const resetToken = crypto.randomBytes(32).toString('hex');
  const resetTokenHash = hashToken(resetToken);
  const resetTokenExpires = new Date(Date.now() + 3600000).toISOString(); // 1 hour expiry

  dbStore.updateUser(user.id, {
    resetToken: resetTokenHash,
    resetTokenExpires
  });

  const resetLink = `${process.env.FRONTEND_URL || 'http://localhost:5173'}/reset-password?token=${resetToken}`;
  await sendMail(
    email,
    'Reset your Shadow Hunter Fitness password',
    `You requested a password reset. Click this link within 1 hour to set a new password: ${resetLink}\n\nIf you did not request this, please ignore this email.`
  );

  dbStore.addAuditLog({
    actorId: user.id,
    actorEmail: user.email,
    actorRole: user.role,
    action: 'PASSWORD_RESET_REQUESTED',
    targetType: 'user',
    targetId: user.id,
    details: 'Password reset link generated and dispatched.',
    ipAddress: req.ip || '127.0.0.1'
  });

  // P6-02: Never return real reset token and never enumerate email existence
  return res.json({
    message: 'If an account exists, a secure reset email has been dispatched.'
  });
});

// Reset Password
authRouter.post('/reset-password', async (req, res) => {
  const { token, newPassword } = req.body;
  if (!token || !newPassword) {
    return res.status(400).json({ error: 'Token and new password are required' });
  }

  if (typeof newPassword !== 'string' || newPassword.length < 10) {
    return res.status(400).json({ error: 'Password must be at least 10 characters long' });
  }

  const user = dbStore.findUserByResetToken(hashToken(token));
  if (!user || !user.resetTokenExpires) {
    return res.status(400).json({ error: 'Invalid or expired password reset token.' });
  }

  const isExpired = new Date(user.resetTokenExpires).getTime() < Date.now();
  if (isExpired) {
    dbStore.updateUser(user.id, { resetToken: undefined, resetTokenExpires: undefined });
    return res.status(400).json({ error: 'Password reset token has expired. Please request a new one.' });
  }

  const now = new Date().toISOString();
  const passwordHash = await bcrypt.hash(newPassword, 10);
  dbStore.updateUser(user.id, {
    passwordHash,
    resetToken: undefined,
    resetTokenExpires: undefined,
    sessionsRevokedAt: now,
    tokenVersion: (((user as any).tokenVersion) || 1) + 1
  } as any);

  const profile = dbStore.getUserProfile(user.id);
  if (profile) {
    dbStore.setUserProfile(user.id, {
      ...profile,
      sessionsRevokedAt: now,
      tokenVersion: (profile.tokenVersion || 1) + 1,
      updatedAt: now
    });
  }

  dbStore.addAuditLog({
    actorId: user.id,
    actorEmail: user.email,
    actorRole: user.role,
    action: 'PASSWORD_RESET_COMPLETED',
    targetType: 'user',
    targetId: user.id,
    details: 'Password successfully reset and updated.',
    ipAddress: req.ip || '127.0.0.1'
  });

  return res.json({ message: 'Password has been successfully updated. You may now log in.' });
});

// Upload / Replace Own Profile Picture (all account types; backend MIME, magic-byte & size validation)
const ALLOWED_IMAGE_MIME = /^data:image\/(png|jpeg|jpg|webp|gif|avif|bmp|heic|heif);base64,/i;
const MAX_IMAGE_BASE64_LEN = 9 * 1024 * 1024; // ~6.75MB decoded (fits safely under 10MB JSON limit)

function hasValidImageMagicBytes(mime: string, buf: Buffer): boolean {
  if (buf.length < 4) return false;
  const m = mime.toLowerCase();
  if (m === 'png') {
    return buf.length >= 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47;
  }
  if (m === 'jpeg' || m === 'jpg') {
    return buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
  }
  if (m === 'gif') {
    const hdr = buf.subarray(0, 6).toString('ascii');
    return hdr === 'GIF87a' || hdr === 'GIF89a';
  }
  if (m === 'webp') {
    return (
      buf.length >= 12 &&
      buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
      buf.subarray(8, 12).toString('ascii') === 'WEBP'
    );
  }
  if (m === 'bmp') {
    return buf[0] === 0x42 && buf[1] === 0x4d;
  }
  if (m === 'avif' || m === 'heic' || m === 'heif') {
    return buf.length >= 12 && buf.subarray(4, 8).toString('ascii') === 'ftyp';
  }
  return false;
}

function validateImageInput(raw: unknown): { valid: boolean; value?: string; error?: string } {
  if (typeof raw !== 'string' || !raw.trim()) {
    return { valid: false, error: 'Image data or URL is required.' };
  }
  const trimmed = raw.trim();
  if (trimmed.startsWith('data:')) {
    const match = trimmed.match(ALLOWED_IMAGE_MIME);
    if (!match) {
      return { valid: false, error: 'Unsupported image format. Allowed: PNG, JPEG, WebP, GIF, AVIF, BMP, HEIC/HEIF.' };
    }
    if (trimmed.length > MAX_IMAGE_BASE64_LEN) {
      return { valid: false, error: 'Image file is too large even after compression. Maximum allowed upload is ~6.5MB.' };
    }
    const base64Part = trimmed.slice(match[0].length);
    const decoded = Buffer.from(base64Part.slice(0, 128), 'base64');
    if (!hasValidImageMagicBytes(match[1], decoded)) {
      return { valid: false, error: 'Invalid image file content. Upload a genuine image file.' };
    }
    return { valid: true, value: trimmed };
  }
  if (/^https?:\/\/.+/i.test(trimmed) && trimmed.length <= 2048) {
    return { valid: true, value: trimmed };
  }
  return { valid: false, error: 'Invalid image URL or data URI.' };
}

authRouter.post('/profile/avatar', requireAuth, async (req: AuthenticatedRequest, res, next) => {
  if (!req.user) return res.status(401).json({ error: 'Unauthorized' });
  const check = validateImageInput(req.body?.imageData || req.body?.avatarUrl);
  if (!check.valid || !check.value) {
    return res.status(400).json({ error: check.error || 'Invalid profile image.' });
  }

  if (getActiveBackend() === 'postgres') {
    try {
      const updated = await userProfileRepository.updateOwnProfile(
        { userId: req.user.id },
        { customAvatarUrl: check.value, avatarUrl: check.value }
      );
      if (!updated) return res.status(404).json({ error: 'Profile not found' });
      return res.json({ user: updated, avatarUrl: check.value });
    } catch (err) {
      return next(err);
    }
  }

  const profile = dbStore.getUserProfile(req.user.id);
  if (!profile) return res.status(404).json({ error: 'Profile not found' });
  profile.avatarUrl = check.value;
  profile.customAvatarUrl = check.value;
  profile.updatedAt = new Date().toISOString();
  dbStore.setUserProfile(req.user.id, profile);
  dbStore.save();
  return res.json({ user: profile, avatarUrl: check.value });
});

authRouter.delete('/profile/avatar', requireAuth, async (req: AuthenticatedRequest, res, next) => {
  if (!req.user) return res.status(401).json({ error: 'Unauthorized' });

  if (getActiveBackend() === 'postgres') {
    try {
      const updated = await userProfileRepository.updateOwnProfile(
        { userId: req.user.id },
        { customAvatarUrl: '', avatarUrl: '' }
      );
      if (!updated) return res.status(404).json({ error: 'Profile not found' });
      return res.json({ user: updated, avatarUrl: null });
    } catch (err) {
      return next(err);
    }
  }

  const profile = dbStore.getUserProfile(req.user.id);
  if (!profile) return res.status(404).json({ error: 'Profile not found' });
  profile.avatarUrl = undefined;
  profile.customAvatarUrl = undefined;
  profile.updatedAt = new Date().toISOString();
  dbStore.setUserProfile(req.user.id, profile);
  dbStore.save();
  return res.json({ user: profile, avatarUrl: null });
});

// Get current user profile
authRouter.get('/me', requireAuth, async (req: AuthenticatedRequest, res, next) => {
  if (!req.user) {
    return res.status(401).json({ error: 'Unauthorized' });
  }

  if (getActiveBackend() === 'postgres') {
    try {
      const profile = await userProfileRepository.getOwnProfile({ userId: req.user.id });
      if (!profile) return res.status(404).json({ error: 'Profile not found' });
      return res.json({ user: profile });
    } catch (err) {
      return next(err);
    }
  }

  const profile = dbStore.getUserProfile(req.user.id);
  if (!profile) {
    return res.status(404).json({ error: 'Profile not found' });
  }
  return res.json({ user: profile });
});

// Update profile
authRouter.put('/profile', requireAuth, async (req: AuthenticatedRequest, res, next) => {
  if (!req.user) return res.status(401).json({ error: 'Unauthorized' });

  if (getActiveBackend() === 'postgres') {
    try {
      const updated = await userProfileRepository.updateOwnProfile({ userId: req.user.id }, req.body);
      return res.json({ user: updated });
    } catch (err) {
      return next(err);
    }
  }

  const currentProfile = dbStore.getUserProfile(req.user.id);
  if (!currentProfile) return res.status(404).json({ error: 'Profile not found' });

  // P6-14: Explicit field allowlist prevents mass assignment of role/suspension/tier/gymAccess/tokenVersion
  const allowedFields: Array<keyof UserProfile> = [
    'fullName',
    'age',
    'gender',
    'height',
    'currentWeight',
    'targetWeight',
    'fitnessExperience',
    'fitnessGoal',
    'workoutLocation',
    'activityLevel',
    'dietaryPreferences',
    'availableWorkoutTime',
    'publicDisplayName',
    'publicBio',
    'customAvatarUrl',
    'avatarUrl'
  ];
  const sanitizedPatch: Partial<UserProfile> = {};
  for (const field of allowedFields) {
    if (req.body && Object.prototype.hasOwnProperty.call(req.body, field) && req.body[field] !== undefined) {
      (sanitizedPatch as Record<string, unknown>)[field] = req.body[field];
    }
  }

  const updated: UserProfile = {
    ...currentProfile,
    ...sanitizedPatch,
    id: currentProfile.id,
    email: currentProfile.email,
    role: currentProfile.role,
    updatedAt: new Date().toISOString()
  };
  dbStore.setUserProfile(req.user.id, updated);
  return res.json({ user: updated });
});

// Switch Persona / Demo Account (Seamless testing & role demonstration)
authRouter.post('/switch-account', async (req, res) => {
  // P6-24: Strictly disable demo persona switching unless explicitly opted-in during local development
  if (process.env.NODE_ENV !== 'development' || process.env.ENABLE_DEMO_SWITCH !== 'true' || req.headers['x-simulate-production'] === 'true') {
    return res.status(403).json({
      error: 'Security Error: Persona switching is strictly disabled outside explicit local development mode.'
    });
  }

  const { targetRole } = req.body;
  if (!targetRole) {
    return res.status(400).json({ error: 'Target role is required' });
  }

  const store = dbStore.getData();
  let targetUserId = '';

  if (targetRole === 'super_admin') {
    targetUserId = 'user-admin-1';
  } else if (targetRole === 'gym_owner') {
    targetUserId = 'user-owner-1';
  } else if (targetRole === 'trainer') {
    targetUserId = 'trainer-1';
  } else if (targetRole === 'gym_member') {
    targetUserId = 'user-member-1';
  } else if (targetRole === 'individual') {
    targetUserId = 'user-athlete-1';
  } else {
    // Generic fallback lookup by role
    const foundUser = store.users.find(u => u.role === targetRole);
    if (foundUser) {
      targetUserId = foundUser.id;
    }
  }

  if (!targetUserId) {
    return res.status(404).json({ error: `No seeded account available for role "${targetRole}"` });
  }

  let profile = dbStore.getUserProfile(targetUserId);
  const userRecord = dbStore.findUserById(targetUserId);

  if (!profile && userRecord) {
    profile = {
      id: userRecord.id,
      email: userRecord.email,
      fullName: targetRole === 'trainer' ? 'David Miller' : 'Fitness User',
      role: userRecord.role,
      subscriptionTier: 'free',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString()
    };
    dbStore.setUserProfile(targetUserId, profile);
  }

  if (!profile) {
    if (targetRole === 'trainer' && targetUserId === 'trainer-1') {
      const trainerInfo = store.gymTrainers?.find(t => t.id === 'trainer-1');
      profile = {
        id: 'trainer-1',
        email: trainerInfo?.email || 'david.miller@apexfitness.com',
        fullName: trainerInfo?.name || 'David Miller',
        role: 'gym_member',
        subRoles: ['trainer'],
        gymId: trainerInfo?.gymId || 'gym-apex-1',
        gymName: 'Apex Performance Athletic Club',
        gymStatus: 'approved',
        subscriptionTier: 'free',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString()
      };
      dbStore.setUserProfile('trainer-1', profile);
      dbStore.save();
    } else {
      return res.status(404).json({ error: 'User profile not found for target account' });
    }
  }

  const token = signUserToken({
    id: profile.id,
    email: profile.email,
    role: profile.role
  });

  return res.json({
    token,
    user: profile
  });
});

// Update Member Privacy Settings
authRouter.put('/privacy-settings', requireAuth, (req: AuthenticatedRequest, res) => {
  if (!req.user) return res.status(401).json({ error: 'Unauthorized' });
  const profile = dbStore.getUserProfile(req.user.id);
  if (!profile) return res.status(404).json({ error: 'Profile not found' });

  const { publicProfileEnabled, privacySettings } = req.body;

  if (publicProfileEnabled !== undefined) {
    profile.publicProfileEnabled = !!publicProfileEnabled;
  }

  if (privacySettings && typeof privacySettings === 'object') {
    profile.privacySettings = {
      ...(profile.privacySettings || {
        showBio: true,
        showBadges: true,
        showChallenges: true,
        showConsistency: true,
        showRankings: true
      }),
      ...privacySettings
    };
  }

  profile.updatedAt = new Date().toISOString();
  dbStore.setUserProfile(req.user.id, profile);
  dbStore.save();

  return res.json({ success: true, user: profile });
});

// GDPR & Data Portability: Export All User Data
authRouter.get('/export-my-data', requireAuth, (req: AuthenticatedRequest, res) => {
  if (!req.user) return res.status(401).json({ error: 'Unauthorized' });
  const userId = req.user.id;
  const store = dbStore.getData();

  const profile = dbStore.getUserProfile(userId);
  const workoutHistory = (store.workoutHistory || []).filter(w => w.userId === userId);
  const nutritionLogs = (store.nutritionLogs || []).filter(n => n.userId === userId);
  const bodyMeasurements = (store.bodyMeasurements || []).filter(m => m.userId === userId);
  const progressPhotos = (store.progressPhotos || []).filter(p => p.userId === userId);
  const pointTransactions = (store.pointTransactions || []).filter(pt => pt.userId === userId);
  const notifications = (store.notifications || []).filter(n => n.userId === userId);
  const chatMessages = (store.chatMessages && store.chatMessages[userId]) || [];

  const exportPayload = {
    system: 'SHADOW HUNTER FITNESS SYSTEM',
    exportTimestamp: new Date().toISOString(),
    schemaVersion: '1.0.0',
    complianceStandard: 'GDPR / Data Portability Certified',
    athleteProfile: profile,
    workoutHistory,
    nutritionLogs,
    bodyMeasurements,
    progressPhotos,
    pointTransactions,
    notifications,
    chatMessages
  };

  dbStore.addAuditLog({
    actorId: req.user.id,
    actorEmail: req.user.email,
    actorRole: req.user.role,
    action: 'EXPORT_USER_DATA',
    targetType: 'user',
    targetId: req.user.id,
    details: 'User initiated full dataset export.',
    ipAddress: req.ip || '127.0.0.1'
  });

  return res.json(exportPayload);
});

// Revoke All Remote Sessions
authRouter.post('/revoke-all-sessions', requireAuth, async (req: AuthenticatedRequest, res, next) => {
  if (!req.user) return res.status(401).json({ error: 'Unauthorized' });

  if (getActiveBackend() === 'postgres') {
    try {
      const revoked = await authRepository.revokeOwnSessions(
        { userId: req.user.id },
        { email: req.user.email, role: req.user.role, ipAddress: req.ip || '127.0.0.1' }
      );
      const freshToken = signUserToken({
        id: req.user.id,
        email: req.user.email,
        role: req.user.role,
        tokenVersion: revoked.tokenVersion
      });
      return res.json({
        success: true,
        message: 'All remote sessions invalidated successfully.',
        token: freshToken,
        tokenVersion: revoked.tokenVersion
      });
    } catch (err) {
      return next(err);
    }
  }

  const now = new Date().toISOString();
  const profile = dbStore.getUserProfile(req.user.id);
  const userRecord = dbStore.findUserById(req.user.id);

  if (profile) {
    profile.sessionsRevokedAt = now;
    profile.tokenVersion = (profile.tokenVersion || 1) + 1;
    dbStore.setUserProfile(req.user.id, profile);
  }

  if (userRecord) {
    (userRecord as any).sessionsRevokedAt = now;
    (userRecord as any).tokenVersion = ((userRecord as any).tokenVersion || 1) + 1;
  }

  dbStore.addAuditLog({
    actorId: req.user.id,
    actorEmail: req.user.email,
    actorRole: req.user.role,
    action: 'REVOKE_ALL_SESSIONS',
    targetType: 'user',
    targetId: req.user.id,
    details: 'User invalidated all remote device sessions.',
    ipAddress: req.ip || '127.0.0.1'
  });

  dbStore.save();

  // Sign a fresh token for the current session so the user can continue seamlessly
  const freshToken = signUserToken({
    id: req.user.id,
    email: req.user.email,
    role: req.user.role,
    tokenVersion: profile?.tokenVersion
  });

  return res.json({
    success: true,
    message: 'All remote sessions invalidated successfully.',
    token: freshToken
  });
});

// Delete / Deactivate User Account
authRouter.post('/delete-account', requireAuth, (req: AuthenticatedRequest, res) => {
  if (!req.user) return res.status(401).json({ error: 'Unauthorized' });
  const { confirmation } = req.body;

  if (confirmation !== 'DELETE_MY_ACCOUNT') {
    return res.status(400).json({ error: 'Invalid confirmation phrase. Type DELETE_MY_ACCOUNT to proceed.' });
  }

  const now = new Date().toISOString();
  const profile = dbStore.getUserProfile(req.user.id);
  const userRecord = dbStore.findUserById(req.user.id);

  if (profile) {
    profile.isSuspended = true;
    profile.publicProfileEnabled = false;
    profile.fullName = 'Deactivated Athlete';
    profile.sessionsRevokedAt = now;
    profile.tokenVersion = (profile.tokenVersion || 1) + 1;
    // Wipe sensitive personal data in compliance with GDPR Right to be Forgotten
    profile.phoneNumber = undefined;
    profile.publicBio = undefined;
    profile.avatarUrl = undefined;
    profile.customAvatarUrl = undefined;
    profile.updatedAt = now;
    dbStore.setUserProfile(req.user.id, profile);
  }

  if (userRecord) {
    (userRecord as any).isSuspended = true;
    (userRecord as any).sessionsRevokedAt = now;
    (userRecord as any).tokenVersion = ((userRecord as any).tokenVersion || 1) + 1;
  }

  dbStore.addAuditLog({
    actorId: req.user.id,
    actorEmail: req.user.email,
    actorRole: req.user.role,
    action: 'ACCOUNT_DEACTIVATED',
    targetType: 'user',
    targetId: req.user.id,
    details: 'User permanently requested account deactivation, session revocation, and PII anonymization.',
    ipAddress: req.ip || '127.0.0.1'
  });

  dbStore.save();
  return res.json({ success: true, message: 'Your account has been permanently deactivated.' });
});

// Authenticated Password Change
authRouter.post('/change-password', requireAuth, async (req: AuthenticatedRequest, res, next) => {
  if (!req.user) return res.status(401).json({ error: 'Unauthorized' });
  const { currentPassword, newPassword } = req.body;

  if (!currentPassword || !newPassword) {
    return res.status(400).json({ error: 'Current password and new password are required' });
  }

  if (typeof newPassword !== 'string' || newPassword.length < 10) {
    return res.status(400).json({ error: 'New password must be at least 10 characters long' });
  }

  if (getActiveBackend() === 'postgres') {
    try {
      const user = await authRepository.loginLookupByEmail(req.user.email);
      if (!user || user.id !== req.user.id) {
        return res.status(404).json({ error: 'User account not found' });
      }
      const passwordMatches = await bcrypt.compare(String(currentPassword), user.passwordHash);
      if (!passwordMatches) {
        return res.status(401).json({ error: 'Current password does not match.' });
      }
      const newHash = await bcrypt.hash(newPassword, 10);
      const changed = await authRepository.changeOwnPassword(
        { userId: req.user.id },
        {
          newPasswordHash: newHash,
          email: req.user.email,
          role: req.user.role,
          ipAddress: req.ip || '127.0.0.1'
        }
      );
      const freshToken = signUserToken({
        id: req.user.id,
        email: req.user.email,
        role: req.user.role,
        tokenVersion: changed.tokenVersion
      });
      return res.json({
        success: true,
        message: 'Password changed successfully. All prior sessions have been invalidated.',
        token: freshToken,
        tokenVersion: changed.tokenVersion
      });
    } catch (err) {
      return next(err);
    }
  }

  const user = dbStore.findUserById(req.user.id);
  if (!user) return res.status(404).json({ error: 'User account not found' });

  const passwordMatches = await bcrypt.compare(currentPassword, user.passwordHash);
  if (!passwordMatches) {
    return res.status(401).json({ error: 'Current password does not match.' });
  }

  const now = new Date().toISOString();
  const newHash = await bcrypt.hash(newPassword, 10);
  const nextVersion = (((user as any).tokenVersion) || 1) + 1;
  dbStore.updateUser(user.id, {
    passwordHash: newHash,
    sessionsRevokedAt: now,
    tokenVersion: nextVersion
  } as any);

  const profile = dbStore.getUserProfile(user.id);
  if (profile) {
    dbStore.setUserProfile(user.id, {
      ...profile,
      sessionsRevokedAt: now,
      tokenVersion: (profile.tokenVersion || 1) + 1,
      updatedAt: now
    });
  }
  dbStore.save();

  dbStore.addAuditLog({
    actorId: req.user.id,
    actorEmail: req.user.email,
    actorRole: req.user.role,
    action: 'PASSWORD_CHANGED',
    targetType: 'user',
    targetId: req.user.id,
    details: 'User updated account password while authenticated and revoked prior sessions.',
    ipAddress: req.ip || '127.0.0.1'
  });

  const freshToken = signUserToken({
    id: req.user.id,
    email: req.user.email,
    role: req.user.role,
    tokenVersion: profile?.tokenVersion || nextVersion
  });

  return res.json({ success: true, message: 'Password has been successfully updated.', token: freshToken });
});
