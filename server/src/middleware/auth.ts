import { Request, Response, NextFunction } from 'express';
import crypto from 'crypto';
import jwt from 'jsonwebtoken';
import bcrypt from 'bcryptjs';
import { dbStore } from '../db/store.js';
import { getActiveBackend } from '../db/pg.js';
import { resolveFirebaseIdentity, resolveVerifiedJwtIdentity } from '../db/repositories/authResolver.js';
import { authorizationRepository } from '../db/repositories/authorizationRepository.js';
import { billingRepository } from '../db/repositories/billingRepository.js';
import { UserRole, GymPermission } from '../types.js';
import { verifyFirebaseIdToken } from '../config/firebase.js';

export interface AuthenticatedRequest extends Request {
  user?: {
    id: string;
    email: string;
    role: UserRole;
  };
}

if (process.env.NODE_ENV === 'production' && (!process.env.JWT_SECRET || process.env.JWT_SECRET.trim().length < 32)) {
  throw new Error('FATAL SECURITY ERROR: Strong customized JWT_SECRET environment variable (min 32 chars) is mandatory for commercial production.');
}

// P6-20: Never embed a hardcoded static JWT secret in source code
const JWT_SECRET = process.env.JWT_SECRET?.trim() || crypto.randomBytes(32).toString('hex');

export function signUserToken(user: { id: string; email: string; role: UserRole; tokenVersion?: number }): string {
  const profile = dbStore.getUserProfile(user.id);
  const currentVersion = profile?.tokenVersion || user.tokenVersion || 1;
  return jwt.sign(
    { id: user.id, email: user.email, role: user.role, tokenVersion: currentVersion },
    JWT_SECRET,
    { expiresIn: '7d' }
  );
}

/**
 * Dual-Auth Middleware: Supports both Firebase ID Tokens and Custom JWTs.
 * 1. Checks and verifies Firebase ID Token if present.
 * 2. Falls back seamlessly to Custom JWT verification.
 * 3. Enforces server-side identity, suspension, and role verification from dbStore.
 */
export async function requireAuth(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  const authHeader = req.headers.authorization;

  if (authHeader && authHeader.startsWith('Bearer ')) {
    const token = authHeader.split(' ')[1];

    // 1️⃣ Attempt Firebase ID Token verification
    try {
      const fbDecoded = await verifyFirebaseIdToken(token);
      if (fbDecoded) {
        if (getActiveBackend() === 'postgres') {
          const emailVerified = fbDecoded.email_verified === true;
          const verifiedEmail = emailVerified ? fbDecoded.email : null;
          const resolved = await resolveFirebaseIdentity(fbDecoded.uid, verifiedEmail, emailVerified);
          if (resolved) {
            if (!resolved.isActive || resolved.isSuspended) {
              return res.status(403).json({ error: 'Account suspended by platform administration.' });
            }
            req.user = {
              id: resolved.id,
              email: resolved.email,
              role: resolved.role
            };
            return next();
          }
        } else {
          // Resolve internal user identity from dbStore using immutable ID, firebaseUid, or verified email
          const internalUser = dbStore.getData().users.find(
            u => (u as any).firebaseUid === fbDecoded.uid ||
                 u.id === fbDecoded.uid ||
                 (fbDecoded.email_verified === true && fbDecoded.email && u.email.toLowerCase() === fbDecoded.email.toLowerCase())
          );

          if (internalUser) {
            const profile = dbStore.getUserProfile(internalUser.id);
            if (profile?.isSuspended) {
              return res.status(403).json({ error: 'Account suspended by platform administration.' });
            }
            req.user = {
              id: internalUser.id,
              email: internalUser.email,
              role: internalUser.role
            };
            return next();
          }
        }
      }
    } catch (_fbErr) {
      // Not a valid Firebase token; fall through to Custom JWT check
    }

    // 2️⃣ Attempt Custom JWT verification (backward compatible with all active sessions)
    try {
      const decoded = jwt.verify(token, JWT_SECRET) as { id: string; email: string; role: UserRole; iat?: number; tokenVersion?: number };

      if (getActiveBackend() === 'postgres') {
        const resolved = await resolveVerifiedJwtIdentity(decoded.id);
        if (!resolved || !resolved.isActive || resolved.isSuspended) {
          return res.status(403).json({ error: 'Account suspended or deactivated by platform administration.' });
        }
        if (resolved.sessionsRevokedAt && decoded.iat) {
          const revokedTimeSec = Math.floor(new Date(resolved.sessionsRevokedAt).getTime() / 1000);
          if (decoded.iat < revokedTimeSec) {
            return res.status(401).json({ error: 'Session has been revoked. Please log in again.' });
          }
        }
        if (resolved.tokenVersion && (!decoded.tokenVersion || decoded.tokenVersion < resolved.tokenVersion)) {
          return res.status(401).json({ error: 'Session has been revoked. Please log in again.' });
        }
        req.user = {
          id: resolved.id,
          email: resolved.email,
          role: resolved.role
        };
        return next();
      }

      const profile = dbStore.getUserProfile(decoded.id);
      const userRecord = dbStore.findUserById(decoded.id);

      // Check account suspension / deactivation
      if (profile?.isSuspended || (userRecord as any)?.isSuspended) {
        return res.status(403).json({ error: 'Account suspended or deactivated by platform administration.' });
      }

      // Enforce session revocation verification
      if (profile?.sessionsRevokedAt && decoded.iat) {
        const revokedTimeSec = Math.floor(new Date(profile.sessionsRevokedAt).getTime() / 1000);
        if (decoded.iat < revokedTimeSec) {
          return res.status(401).json({ error: 'Session has been revoked. Please log in again.' });
        }
      }

      if (profile?.tokenVersion && (!decoded.tokenVersion || decoded.tokenVersion < profile.tokenVersion)) {
        return res.status(401).json({ error: 'Session has been revoked. Please log in again.' });
      }

      req.user = decoded;
      return next();
    } catch (_err) {
      // Custom JWT failed
    }
  }

  // 3️⃣ No valid auth credentials provided
  return res.status(401).json({ error: 'Authentication credentials required' });
}

export function requireRole(...allowedRoles: UserRole[]) {
  return (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    if (!req.user) {
      return res.status(401).json({ error: 'Unauthorized: Authentication required' });
    }

    if (!allowedRoles.includes(req.user.role)) {
      return res.status(403).json({
        error: `Forbidden: Role '${req.user.role}' does not possess clearance for this operation.`
      });
    }

    next();
  };
}

export function requireSuperAdmin(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  if (!req.user || req.user.role !== 'super_admin') {
    return res.status(403).json({ error: 'Restricted: Super Administrator clearance required.' });
  }
  next();
}

/**
 * Enforces server‑side granular gym permission and facility isolation.
 * Super Host (super_admin) retains platform‑level override.
 * Gym Owners must have active gymAccess for the target gymId with the specific permission.
 */
export function requireGymPermission(permission: GymPermission, gymIdParam = 'id') {
  return async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    try {
      if (!req.user) {
        return res.status(401).json({ error: 'Authentication required' });
      }

      // Super Host has complete authority over all facilities
      if (req.user.role === 'super_admin') {
        return next();
      }

      const gymId = (req.params[gymIdParam] || req.body?.gymId || req.query?.gymId) as string;
      if (!gymId) {
        return res.status(400).json({ error: 'Gym facility ID is required for this operation.' });
      }

      if (getActiveBackend() === 'postgres') {
        const authz = await authorizationRepository.getGymAuthorization(
          { userId: req.user.id },
          gymId,
          permission
        );
        if (!authz.authorized) {
          return res.status(403).json({
            error: authz.denialReason || `Forbidden: You do not possess authorized clearance for gym facility '${gymId}'.`
          });
        }
        return next();
      }

    const profile = dbStore.getUserProfile(req.user.id);
    if (!profile) {
      return res.status(403).json({ error: 'User profile not found.' });
    }

    if (profile.isSuspended) {
      return res.status(403).json({ error: 'Account is suspended by platform administration.' });
    }

    // Check gymAccess map
    const accessRecord = profile.gymAccess ? profile.gymAccess[gymId] : undefined;

    // Fallback: If user.gymId matches and user is gym_owner, grant default base access
    const isOwnerLegacy = profile.role === 'gym_owner' && profile.gymId === gymId && profile.gymStatus === 'approved';

    if (!accessRecord && !isOwnerLegacy) {
      return res.status(403).json({
        error: `Forbidden: You do not possess authorized clearance for gym facility '${gymId}'.`
      });
    }

    if (accessRecord) {
      if (accessRecord.status === 'suspended') {
        return res.status(403).json({
          error: `Access Denied: Your privileges for this gym have been temporarily suspended by the Super Host.`
        });
      }
      if (accessRecord.status === 'revoked') {
        return res.status(403).json({
          error: `Access Denied: Your privileges for this gym have been revoked by the Super Host.`
        });
      }
      if (!accessRecord.permissions || !accessRecord.permissions.includes(permission)) {
        return res.status(403).json({
          error: `Permission Denied: Missing required permission '${permission}' for this facility.`
        });
      }
    }

    next();
    } catch (err) {
      next(err);
    }
  };
}

/**
 * Enforces server-side subscription entitlement verification for gym facilities.
 * Verifies that the facility holds an active subscription and that the specific
 * requested feature key is included in the gym's plan tier entitlements.
 */
export function requireGymEntitlement(featureKey: string, gymIdParam = 'id') {
  return async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    try {
      // Super Host has complete system-wide override
      if (req.user?.role === 'super_admin') {
        return next();
      }

      const gymId = (req.params[gymIdParam] || req.body?.gymId || req.query?.gymId) as string;
      if (!gymId) {
        return res.status(400).json({ error: 'Facility ID is required for entitlement verification.' });
      }

      if (getActiveBackend() === 'postgres') {
        if (!req.user?.id) {
          return res.status(401).json({ error: 'Authentication credentials required' });
        }
        const ent = await billingRepository.getGymEntitlement({ userId: req.user.id }, gymId);
        if (!ent) {
          return res.status(403).json({
            error: `Entitlement Required: No active subscription entitlement found for facility '${gymId}'.`
          });
        }
        if (ent.status === 'suspended') {
          return res.status(403).json({
            error: `Entitlement Restricted: Subscription for facility '${gymId}' is currently suspended. Please contact Super Host administration.`
          });
        }
        const expiryDateStr = ent.expiry_date || ent.expiryDate;
        if (ent.status === 'expired' || (expiryDateStr && new Date(expiryDateStr).getTime() < Date.now())) {
          return res.status(403).json({
            error: `Entitlement Expired: Subscription for facility '${gymId}' has expired. Subscription renewal required.`
          });
        }
        const features: string[] = Array.isArray(ent.enabled_features)
          ? ent.enabled_features
          : (Array.isArray(ent.enabledFeatures) ? ent.enabledFeatures : []);
        if (!features.includes(featureKey)) {
          return res.status(403).json({
            error: `Feature Gated: Facility '${gymId}' plan tier (${ent.plan_name || ent.planName || 'Standard'}) does not include entitlement for '${featureKey}'. Please upgrade subscription tier.`
          });
        }
        return next();
      }

      const store = dbStore.getData();
    if (!store.gymEntitlements) store.gymEntitlements = {};

    let entitlement = store.gymEntitlements[gymId];
    if (!entitlement) {
      // Default initial partner tier entitlement for existing approved facilities
      entitlement = {
        gymId,
        planId: 'plan-pro',
        planName: 'Shadow Hunter Pro Partner',
        status: 'active',
        startDate: new Date().toISOString(),
        expiryDate: new Date(Date.now() + 86400000 * 180).toISOString(),
        maxMembers: 500,
        maxStaff: 20,
        currentMembers: 120,
        currentStaff: 5,
        enabledFeatures: [
          'ai_whatsapp_suite',
          'dynamic_missions_engine',
          'automated_financials',
          'verified_public_profile'
        ],
        updatedAt: new Date().toISOString(),
        updatedBy: 'system_auto_entitle'
      };
      store.gymEntitlements[gymId] = entitlement;
      dbStore.save();
    }

    if (entitlement.status === 'suspended') {
      return res.status(403).json({
        error: `Entitlement Restricted: Subscription for facility '${gymId}' is currently suspended. Please contact Super Host administration.`
      });
    }

    if (entitlement.status === 'expired' || new Date(entitlement.expiryDate).getTime() < Date.now()) {
      return res.status(403).json({
        error: `Entitlement Expired: Subscription for facility '${gymId}' expired on ${entitlement.expiryDate.split('T')[0]}. Subscription renewal required.`
      });
    }

    if (!entitlement.enabledFeatures || !entitlement.enabledFeatures.includes(featureKey)) {
      return res.status(403).json({
        error: `Feature Gated: Facility '${gymId}' plan tier (${entitlement.planName}) does not include entitlement for '${featureKey}'. Please upgrade subscription tier.`
      });
    }

      next();
    } catch (err) {
      next(err);
    }
  };
}
