import { Router, Response, NextFunction } from 'express';
import crypto from 'crypto';
import { dbStore } from '../db/store.js';
import { requireAuth, requireRole, requireGymPermission, AuthenticatedRequest } from '../middleware/auth.js';
import { getActiveBackend } from '../db/pg.js';
import { withDbContext } from '../db/context.js';
import { createRazorpayOrderOnGateway, getRazorpayRuntimeStatus } from './subscriptions.js';
import {
  CANONICAL_THREE_TIER_PLANS,
  CanonicalPlatformPlan,
  isValidUpiId,
  isSafeQrImageUrl,
  generateGymQrPaymentReference,
  buildDynamicUpiUri,
  isSubscriptionExpired
} from '../utils/paymentArchitecture.js';

export const threeTierPaymentsRouter = Router();

interface InMemoryDestination {
  gymId: string;
  upiId: string;
  accountHolderName: string;
  qrImageUrl?: string;
  isVerified: boolean;
  isActive: boolean;
  verifiedAt?: string;
  verifiedBy?: string;
  updatedBy?: string;
  updatedAt: string;
}

interface InMemoryQrPayment {
  id: string;
  gymId: string;
  memberId: string;
  userId: string;
  shId?: string;
  planId: string;
  planName: string;
  durationMonths: number;
  amountInr: number;
  currency: 'INR';
  paymentReference: string;
  upiId: string;
  upiUri: string;
  status: 'pending_reconciliation' | 'verified' | 'rejected' | 'expired';
  utrReference?: string;
  submittedNote?: string;
  reconciledBy?: string;
  verifiedAt?: string;
  createdAt: string;
  updatedAt: string;
}

function ensureJsonStores() {
  const data = dbStore.getData() as any;
  if (!data.threeTierPlans) {
    data.threeTierPlans = CANONICAL_THREE_TIER_PLANS.map((p) => ({ ...p }));
  }
  if (!data.gymPaymentDestinations) {
    data.gymPaymentDestinations = {};
  }
  if (!data.gymMemberQrPayments) {
    data.gymMemberQrPayments = [];
  }
  return data as {
    threeTierPlans: CanonicalPlatformPlan[];
    gymPaymentDestinations: Record<string, InMemoryDestination>;
    gymMemberQrPayments: InMemoryQrPayment[];
    [key: string]: any;
  };
}

function mapPgPlanRow(r: any): CanonicalPlatformPlan {
  const id = String(r.id);
  const audience = (r.plan_audience === 'gym_owner' || id.includes('gym-owner') || id.includes('gym-standard') || id.includes('gym-premium') || id.includes('collab'))
    ? 'gym_owner'
    : 'individual';
  return {
    id,
    name: r.name,
    planAudience: audience,
    type: audience === 'gym_owner' ? 'gym_collaboration' : 'individual',
    billingCycle: (r.billing_cycle || 'monthly') as CanonicalPlatformPlan['billingCycle'],
    priceInr: Number(r.price_inr),
    description: r.description || '',
    features: Array.isArray(r.features) ? r.features : [],
    entitlements: r.entitlements_json && typeof r.entitlements_json === 'object' ? r.entitlements_json : {},
    isActive: r.is_active !== false,
    popular: id === 'plan-ind-pro' || id === 'plan-quarterly'
  };
}

// ============================================================
// FLOW A: INDIVIDUAL SUBSCRIPTIONS (Basic ₹99 / Pro ₹199 / Premium ₹299)
// Recipient: SHADOW HUNTER platform Razorpay account
// ============================================================

threeTierPaymentsRouter.get('/individual/plans', async (_req, res, next) => {
  const razorpay = getRazorpayRuntimeStatus();
  if (getActiveBackend() === 'postgres') {
    try {
      const plans = await withDbContext({ userId: 'anon', gymId: null }, async (db) => {
        const r = await db.query(
          `SELECT id, name, price_inr, billing_cycle, plan_audience, description, features, entitlements_json, is_active
           FROM public.subscription_plans
           WHERE is_active = TRUE AND (plan_audience = 'individual' OR id LIKE 'plan-ind-%')
           ORDER BY price_inr ASC`
        );
        return r.rows.map(mapPgPlanRow);
      });
      return res.json({ plans, razorpay, recipient: 'platform_razorpay' });
    } catch (err) {
      return next(err);
    }
  }
  const data = ensureJsonStores();
  const plans = data.threeTierPlans.filter((p) => p.planAudience === 'individual' && p.isActive);
  return res.json({ plans, razorpay, recipient: 'platform_razorpay' });
});

threeTierPaymentsRouter.post('/individual/create-order', requireAuth, async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  if (!req.user) return res.status(401).json({ error: 'Unauthorized' });
  const { planId } = req.body;
  if (!planId) return res.status(400).json({ error: 'planId is required.' });

  try {
    let plan: CanonicalPlatformPlan | undefined;
    if (getActiveBackend() === 'postgres') {
      plan = await withDbContext({ userId: req.user.id, gymId: null }, async (db) => {
        const r = await db.query(
          `SELECT id, name, price_inr, billing_cycle, plan_audience, description, features, entitlements_json, is_active
           FROM public.subscription_plans
           WHERE id = $1 AND is_active = TRUE AND (plan_audience = 'individual' OR id LIKE 'plan-ind-%')
           LIMIT 1`,
          [planId]
        );
        return r.rows[0] ? mapPgPlanRow(r.rows[0]) : undefined;
      });
    } else {
      plan = ensureJsonStores().threeTierPlans.find(
        (p) => p.id === planId && p.planAudience === 'individual' && p.isActive
      );
    }

    if (!plan) {
      return res.status(404).json({ error: 'Active individual subscription plan not found.' });
    }

    const gatewayOrder = await createRazorpayOrderOnGateway({
      amountInr: plan.priceInr,
      receipt: `ind_${req.user.id}_${Date.now()}`,
      notes: {
        userId: req.user.id,
        planId: plan.id,
        paymentType: 'individual_subscription',
        recipient: 'platform_razorpay'
      }
    });

    if (getActiveBackend() === 'postgres') {
      await withDbContext({ userId: req.user.id, gymId: null }, async (db) => {
        await db.query(
          `INSERT INTO public.payments (
             id, user_id, gym_id, user_email, razorpay_order_id, amount_inr, currency,
             plan_id, plan_name, status, discount_applied, payment_type, payment_provider, payment_destination
           ) VALUES ($1, $2, NULL, $3, $4, $5, 'INR', $6, $7, 'created', FALSE, 'individual_subscription', 'razorpay', 'platform_razorpay')
           ON CONFLICT (razorpay_order_id) DO NOTHING`,
          [
            `pay-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`,
            req.user!.id,
            req.user!.email.toLowerCase(),
            gatewayOrder.orderId,
            plan!.priceInr,
            plan!.id,
            plan!.name
          ]
        );
      });
    } else {
      const store = dbStore.getData() as any;
      store.payments.unshift({
        id: `pay-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`,
        userId: req.user.id,
        userEmail: req.user.email,
        razorpayOrderId: gatewayOrder.orderId,
        razorpayPaymentId: '',
        amountInr: plan.priceInr,
        currency: 'INR',
        planId: plan.id,
        planName: plan.name,
        status: 'created',
        paymentType: 'individual_subscription',
        paymentProvider: 'razorpay',
        paymentDestination: 'platform_razorpay',
        discountApplied: false,
        date: new Date().toISOString()
      });
      dbStore.save();
    }

    return res.status(201).json({
      orderId: gatewayOrder.orderId,
      keyId: gatewayOrder.keyId,
      mode: gatewayOrder.mode,
      amountInr: plan.priceInr,
      currency: 'INR',
      plan,
      paymentType: 'individual_subscription',
      paymentDestination: 'platform_razorpay'
    });
  } catch (err) {
    return next(err);
  }
});

// Strict separation: Gym membership NEVER automatically grants individual paid AI subscription entitlements.
threeTierPaymentsRouter.get('/individual/entitlements', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
  if (!req.user) return res.status(401).json({ error: 'Unauthorized' });

  let tier = 'free';
  let expiresAt: string | null = null;

  if (getActiveBackend() === 'postgres') {
    const row = await withDbContext({ userId: req.user.id, gymId: null }, async (db) => {
      const r = await db.query(
        `SELECT subscription_tier, subscription_expires_at
         FROM public.user_profiles
         WHERE user_id = $1
         LIMIT 1`,
        [req.user!.id]
      );
      return r.rows[0];
    });
    tier = row?.subscription_tier || 'free';
    expiresAt = row?.subscription_expires_at
      ? new Date(row.subscription_expires_at).toISOString()
      : null;
  } else {
    const profile = dbStore.getUserProfile(req.user.id);
    tier = profile?.subscriptionTier || 'free';
    expiresAt = profile?.subscriptionExpiresAt || null;
  }

  const expired = tier !== 'free' && isSubscriptionExpired(expiresAt);
  const effectiveTier = expired ? 'free' : tier;

  const isProOrAbove = ['pro', 'premium', 'quarterly', 'annual'].includes(effectiveTier);
  const isPremium = ['premium', 'annual'].includes(effectiveTier);

  return res.json({
    subscriptionTier: effectiveTier,
    status: expired ? 'expired' : effectiveTier === 'free' ? 'free' : 'active',
    expiresAt,
    entitlements: {
      aiAssistant: isProOrAbove,
      personalizedRecommendations: isProOrAbove,
      advancedProgress: isProOrAbove,
      premiumInsights: isPremium
    }
  });
});

// ============================================================
// FLOW C: GYM OWNER PLATFORM SUBSCRIPTIONS
// Recipient: SHADOW HUNTER platform Razorpay account
// ============================================================

threeTierPaymentsRouter.get('/gym-owner/plans', async (_req, res, next) => {
  const razorpay = getRazorpayRuntimeStatus();
  if (getActiveBackend() === 'postgres') {
    try {
      const plans = await withDbContext({ userId: 'anon', gymId: null }, async (db) => {
        const r = await db.query(
          `SELECT id, name, price_inr, billing_cycle, plan_audience, description, features, entitlements_json, is_active
           FROM public.subscription_plans
           WHERE is_active = TRUE AND (plan_audience = 'gym_owner' OR id LIKE 'plan-gym-owner-%')
           ORDER BY price_inr ASC`
        );
        return r.rows.map(mapPgPlanRow);
      });
      return res.json({ plans, razorpay, recipient: 'platform_razorpay' });
    } catch (err) {
      return next(err);
    }
  }
  const data = ensureJsonStores();
  const plans = data.threeTierPlans.filter((p) => p.planAudience === 'gym_owner' && p.isActive);
  return res.json({ plans, razorpay, recipient: 'platform_razorpay' });
});

threeTierPaymentsRouter.post('/gym-owner/create-order', requireAuth, async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  if (!req.user) return res.status(401).json({ error: 'Unauthorized' });
  const { planId } = req.body;
  if (!planId) return res.status(400).json({ error: 'planId is required.' });

  let serverGymId: string | null = null;
  if (getActiveBackend() === 'postgres') {
    try {
      serverGymId = await withDbContext({ userId: req.user.id, gymId: null }, async (db) => {
        const r = await db.query(
          `SELECT gym_id
           FROM public.user_gym_access
           WHERE user_id = $1
             AND status = 'active'
             AND role IN ('gym_owner', 'manager')
           ORDER BY CASE WHEN role = 'gym_owner' THEN 0 ELSE 1 END, created_at ASC
           LIMIT 1`,
          [req.user!.id]
        );
        return r.rows[0]?.gym_id || null;
      });
    } catch (err) {
      return next(err);
    }
  } else {
    const profile = dbStore.getUserProfile(req.user.id);
    serverGymId = profile?.gymId || null;
  }

  try {
    let plan: CanonicalPlatformPlan | undefined;
    if (getActiveBackend() === 'postgres') {
      plan = await withDbContext({ userId: req.user.id, gymId: null }, async (db) => {
        const r = await db.query(
          `SELECT id, name, price_inr, billing_cycle, plan_audience, description, features, entitlements_json, is_active
           FROM public.subscription_plans
           WHERE id = $1 AND is_active = TRUE AND (plan_audience = 'gym_owner' OR id LIKE 'plan-gym-owner-%')
           LIMIT 1`,
          [planId]
        );
        return r.rows[0] ? mapPgPlanRow(r.rows[0]) : undefined;
      });
    } else {
      plan = ensureJsonStores().threeTierPlans.find(
        (p) => p.id === planId && p.planAudience === 'gym_owner' && p.isActive
      );
    }

    if (!plan) {
      return res.status(404).json({ error: 'Active gym owner platform subscription plan not found.' });
    }

    const gatewayOrder = await createRazorpayOrderOnGateway({
      amountInr: plan.priceInr,
      receipt: `gowner_${req.user.id}_${Date.now()}`,
      notes: {
        userId: req.user.id,
        gymId: serverGymId || '',
        planId: plan.id,
        paymentType: 'gym_owner_subscription',
        recipient: 'platform_razorpay'
      }
    });

    if (getActiveBackend() === 'postgres') {
      await withDbContext({ userId: req.user.id, gymId: serverGymId }, async (db) => {
        await db.query(
          `INSERT INTO public.payments (
             id, user_id, gym_id, user_email, razorpay_order_id, amount_inr, currency,
             plan_id, plan_name, status, discount_applied, payment_type, payment_provider, payment_destination
           ) VALUES ($1, $2, $3, $4, $5, $6, 'INR', $7, $8, 'created', FALSE, 'gym_owner_subscription', 'razorpay', 'platform_razorpay')
           ON CONFLICT (razorpay_order_id) DO NOTHING`,
          [
            `pay-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`,
            req.user!.id,
            serverGymId,
            req.user!.email.toLowerCase(),
            gatewayOrder.orderId,
            plan!.priceInr,
            plan!.id,
            plan!.name
          ]
        );
      });
    } else {
      const store = dbStore.getData() as any;
      store.payments.unshift({
        id: `pay-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`,
        userId: req.user.id,
        gymId: serverGymId || undefined,
        userEmail: req.user.email,
        razorpayOrderId: gatewayOrder.orderId,
        razorpayPaymentId: '',
        amountInr: plan.priceInr,
        currency: 'INR',
        planId: plan.id,
        planName: plan.name,
        status: 'created',
        paymentType: 'gym_owner_subscription',
        paymentProvider: 'razorpay',
        paymentDestination: 'platform_razorpay',
        discountApplied: false,
        date: new Date().toISOString()
      });
      dbStore.save();
    }

    return res.status(201).json({
      orderId: gatewayOrder.orderId,
      keyId: gatewayOrder.keyId,
      mode: gatewayOrder.mode,
      amountInr: plan.priceInr,
      currency: 'INR',
      plan,
      paymentType: 'gym_owner_subscription',
      paymentDestination: 'platform_razorpay'
    });
  } catch (err) {
    return next(err);
  }
});

// ============================================================
// FLOW B: GYM PAYMENT DESTINATIONS & DYNAMIC UPI QR PAYMENTS
// Recipient: Respective Gym Owner ONLY (never platform Razorpay)
// ============================================================

threeTierPaymentsRouter.get('/gyms/:gymId/payment-destination', requireAuth, async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  if (!req.user) return res.status(401).json({ error: 'Unauthorized' });
  const gymId = String(req.params.gymId);

  if (getActiveBackend() === 'postgres') {
    try {
      const dest = await withDbContext({ userId: req.user.id, gymId }, async (db) => {
        const r = await db.query(
          `SELECT gym_id, upi_id, account_holder_name, qr_image_url, is_verified, is_active, verified_at, updated_at
           FROM public.gym_payment_destinations WHERE gym_id = $1 LIMIT 1`,
          [gymId]
        );
        return r.rows[0] || null;
      });
      return res.json({ destination: dest });
    } catch (err) {
      return next(err);
    }
  }

  const profile = dbStore.getUserProfile(req.user.id);
  const isAuthorized =
    req.user.role === 'super_admin' ||
    profile?.gymId === gymId ||
    Boolean(profile?.gymAccess?.[gymId]?.status === 'active');
  if (!isAuthorized) {
    return res.status(403).json({ error: 'Forbidden: You do not belong to this gym.' });
  }

  const dest = ensureJsonStores().gymPaymentDestinations[gymId] || null;
  return res.json({ destination: dest });
});

threeTierPaymentsRouter.put('/gyms/:gymId/payment-destination', requireAuth, requireGymPermission('manage_memberships', 'gymId'), async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  const gymId = String(req.params.gymId);
  const { upiId, accountHolderName, qrImageUrl, isActive } = req.body;

  if (!isValidUpiId(upiId)) {
    return res.status(400).json({ error: 'Valid UPI ID is required (e.g. gymname@upi).' });
  }
  if (!accountHolderName || typeof accountHolderName !== 'string' || !accountHolderName.trim()) {
    return res.status(400).json({ error: 'Account holder or business name is required.' });
  }
  if (!isSafeQrImageUrl(qrImageUrl)) {
    return res.status(400).json({ error: 'qrImageUrl must be a valid HTTPS URL or PNG/JPEG/WEBP/GIF image data URL.' });
  }

  const cleanUpi = upiId.trim();
  const cleanHolder = accountHolderName.trim();
  const cleanQrImageUrl = typeof qrImageUrl === 'string' && qrImageUrl.trim() ? qrImageUrl.trim() : null;
  const activeFlag = isActive !== undefined ? Boolean(isActive) : true;

  if (getActiveBackend() === 'postgres') {
    try {
      const dest = await withDbContext({ userId: req.user!.id, gymId }, async (db) => {
        const curRes = await db.query(`SELECT upi_id, is_verified FROM public.gym_payment_destinations WHERE gym_id = $1`, [gymId]);
        const sameUpi = curRes.rows[0]?.upi_id === cleanUpi;
        const nextVerified = sameUpi ? Boolean(curRes.rows[0]?.is_verified) : false;

        const upd = await db.query(
          `INSERT INTO public.gym_payment_destinations (gym_id, upi_id, account_holder_name, qr_image_url, is_verified, is_active, updated_by, updated_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, NOW())
           ON CONFLICT (gym_id) DO UPDATE SET
             upi_id = EXCLUDED.upi_id,
             account_holder_name = EXCLUDED.account_holder_name,
             qr_image_url = COALESCE(EXCLUDED.qr_image_url, public.gym_payment_destinations.qr_image_url),
             is_verified = EXCLUDED.is_verified,
             is_active = EXCLUDED.is_active,
             updated_by = EXCLUDED.updated_by,
             updated_at = NOW()
           RETURNING gym_id, upi_id, account_holder_name, qr_image_url, is_verified, is_active, verified_at, updated_at`,
          [gymId, cleanUpi, cleanHolder, cleanQrImageUrl, nextVerified, activeFlag, req.user!.id]
        );
        return upd.rows[0];
      });
      return res.json({ destination: dest });
    } catch (err) {
      return next(err);
    }
  }

  const data = ensureJsonStores();
  const existing = data.gymPaymentDestinations[gymId];
  const sameUpi = existing?.upiId === cleanUpi;
  const nextDest: InMemoryDestination = {
    gymId,
    upiId: cleanUpi,
    accountHolderName: cleanHolder,
    qrImageUrl: qrImageUrl !== undefined ? (cleanQrImageUrl || '') : existing?.qrImageUrl,
    isVerified: sameUpi ? Boolean(existing?.isVerified) : false,
    isActive: activeFlag,
    verifiedAt: sameUpi ? existing?.verifiedAt : undefined,
    verifiedBy: sameUpi ? existing?.verifiedBy : undefined,
    updatedBy: req.user!.id,
    updatedAt: new Date().toISOString()
  };
  data.gymPaymentDestinations[gymId] = nextDest;
  dbStore.addAuditLog({
    actorId: req.user!.id,
    actorEmail: req.user!.email,
    actorRole: req.user!.role,
    action: 'GYM_UPI_DESTINATION_UPDATED',
    targetType: 'gym',
    targetId: gymId,
    details: `Updated UPI payment destination for gym '${gymId}' (verified=${nextDest.isVerified}).`,
    ipAddress: req.ip || '127.0.0.1'
  });
  dbStore.save();
  return res.json({ destination: nextDest });
});

threeTierPaymentsRouter.post('/gyms/:gymId/payment-destination/verify', requireAuth, requireRole('super_admin'), async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  const gymId = String(req.params.gymId);
  const nowIso = new Date().toISOString();

  if (getActiveBackend() === 'postgres') {
    try {
      const dest = await withDbContext({ userId: req.user!.id, gymId }, async (db) => {
        const r = await db.query(
          `UPDATE public.gym_payment_destinations
           SET is_verified = TRUE, verified_at = NOW(), verified_by = $2, updated_at = NOW()
           WHERE gym_id = $1
           RETURNING gym_id, upi_id, account_holder_name, qr_image_url, is_verified, is_active, verified_at`,
          [gymId, req.user!.id]
        );
        return r.rows[0] || null;
      });
      if (!dest) return res.status(404).json({ error: 'Payment destination not configured for this gym.' });
      return res.json({ destination: dest });
    } catch (err) {
      return next(err);
    }
  }

  const data = ensureJsonStores();
  const dest = data.gymPaymentDestinations[gymId];
  if (!dest) return res.status(404).json({ error: 'Payment destination not configured for this gym.' });
  dest.isVerified = true;
  dest.verifiedAt = nowIso;
  dest.verifiedBy = req.user!.id;
  dest.updatedAt = nowIso;
  dbStore.save();
  return res.json({ destination: dest });
});

function mapPgQrPaymentRow(r: any): InMemoryQrPayment {
  return {
    id: String(r.id),
    gymId: String(r.gym_id),
    memberId: String(r.member_id),
    userId: String(r.user_id),
    shId: r.sh_id || undefined,
    planId: String(r.plan_id),
    planName: String(r.plan_name),
    durationMonths: Number(r.duration_months),
    amountInr: Number(r.amount_inr),
    currency: 'INR',
    paymentReference: String(r.payment_reference),
    upiId: String(r.upi_id),
    upiUri: String(r.upi_uri),
    status: r.status as InMemoryQrPayment['status'],
    utrReference: r.utr_reference || undefined,
    submittedNote: r.submitted_note || undefined,
    reconciledBy: r.reconciled_by || undefined,
    verifiedAt: r.verified_at ? new Date(r.verified_at).toISOString() : undefined,
    createdAt: r.created_at ? new Date(r.created_at).toISOString() : new Date().toISOString(),
    updatedAt: r.updated_at ? new Date(r.updated_at).toISOString() : new Date().toISOString()
  };
}

// Module 4: Add Existing Individual User to Gym by Exact 10-Digit SH ID (prevents accidental multi-gym association)
threeTierPaymentsRouter.post('/gyms/:gymId/members/add-by-shid', requireAuth, requireGymPermission('manage_memberships', 'gymId'), async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  const gymId = String(req.params.gymId);
  const shId = String(req.body?.shId || '').trim();
  if (!/^[0-9]{10}$/.test(shId)) {
    return res.status(400).json({ error: 'A valid 10-digit SH ID is required.' });
  }

  if (getActiveBackend() === 'postgres') {
    try {
      const result = await withDbContext({ userId: req.user!.id, gymId }, async (db) => {
        const userRes = await db.query(
          `SELECT id, sh_id, email, full_name, role, is_verified, is_active
           FROM app.auth_lookup_by_sh_id($1)`,
          [shId]
        );
        const found = userRes.rows[0];
        if (!found) {
          return { status: 404 as const, body: { error: 'No user found with that exact SH ID.' } };
        }

        const existingRes = await db.query(
          `SELECT id, gym_id, user_id, user_name, user_email, status, applied_at
           FROM public.gym_members
           WHERE user_id = $1 AND status = 'active'
           LIMIT 1`,
          [found.id]
        );
        const existingActive = existingRes.rows[0];
        if (existingActive && existingActive.gym_id !== gymId) {
          return {
            status: 409 as const,
            body: { error: 'This member already belongs to another gym. Explicit authorized transfer is required.' }
          };
        }
        if (existingActive && existingActive.gym_id === gymId) {
          return {
            status: 200 as const,
            body: {
              alreadyMember: true,
              member: {
                id: existingActive.id,
                gymId: existingActive.gym_id,
                userId: existingActive.user_id,
                userName: existingActive.user_name,
                userEmail: existingActive.user_email,
                status: existingActive.status,
                paymentStatus: 'pending',
                joinedAt: existingActive.applied_at ? new Date(existingActive.applied_at).toISOString() : undefined
              }
            }
          };
        }

        const newId = `mem-${gymId}-${Date.now()}-${crypto.randomBytes(2).toString('hex')}`;
        const insRes = await db.query(
          `INSERT INTO public.gym_members (
             id, gym_id, user_id, user_name, user_email, status, approved_at, updated_at
           ) VALUES ($1, $2, $3, $4, $5, 'active', NOW(), NOW())
           RETURNING id, gym_id, user_id, user_name, user_email, status, applied_at`,
          [newId, gymId, found.id, found.full_name || 'Fitness Member', found.email]
        );
        const row = insRes.rows[0];
        return {
          status: 201 as const,
          body: {
            member: {
              id: row.id,
              gymId: row.gym_id,
              userId: row.user_id,
              userName: row.user_name,
              userEmail: row.user_email,
              status: row.status,
              paymentStatus: 'pending',
              joinedAt: row.applied_at ? new Date(row.applied_at).toISOString() : new Date().toISOString()
            }
          }
        };
      });
      return res.status(result.status).json(result.body);
    } catch (err: any) {
      if (err?.code === '23505') {
        return res.status(409).json({
          error: 'This member already belongs to another gym. Explicit authorized transfer is required.'
        });
      }
      return next(err);
    }
  }

  const data = dbStore.getData();
  const user = (data.users || []).find((u) => u.shId === shId);
  if (!user) {
    return res.status(404).json({ error: 'No user found with that exact SH ID.' });
  }

  const existingActive = (data.gymMembers || []).find((m) => m.userId === user.id && m.status === 'active');
  if (existingActive && existingActive.gymId !== gymId) {
    return res.status(409).json({
      error: 'This member already belongs to another gym. Explicit authorized transfer is required.'
    });
  }
  if (existingActive && existingActive.gymId === gymId) {
    return res.json({ member: existingActive, alreadyMember: true });
  }

  const profile = dbStore.getUserProfile(user.id);
  const newMember = {
    id: `mem-${gymId}-${Date.now()}`,
    gymId,
    userId: user.id,
    userName: profile?.fullName || 'Fitness Member',
    userEmail: user.email,
    status: 'active' as const,
    paymentStatus: 'pending' as const,
    joinedAt: new Date().toISOString()
  };
  if (!data.gymMembers) data.gymMembers = [];
  data.gymMembers.push(newMember as any);
  if (profile) {
    profile.gymId = gymId;
    profile.gymStatus = 'approved';
    dbStore.setUserProfile(user.id, profile);
  }
  dbStore.save();
  return res.status(201).json({ member: newMember });
});

// Create Dynamic UPI QR Payment Instruction (ALWAYS pending_reconciliation; NEVER activates membership)
threeTierPaymentsRouter.post('/gyms/:gymId/qr-payments/create', requireAuth, async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  if (!req.user) return res.status(401).json({ error: 'Unauthorized' });
  const gymId = String(req.params.gymId);
  const { planId } = req.body;
  if (!planId) return res.status(400).json({ error: 'planId is required.' });

  if (getActiveBackend() === 'postgres') {
    try {
      const result = await withDbContext({ userId: req.user.id, gymId }, async (db) => {
        const memberRes = await db.query(
          `SELECT id, user_id, status
           FROM public.gym_members
           WHERE gym_id = $1 AND user_id = $2 AND status = 'active'
           LIMIT 1`,
          [gymId, req.user!.id]
        );
        const memberRecord = memberRes.rows[0];
        if (!memberRecord && req.user!.role !== 'super_admin') {
          return {
            status: 403 as const,
            body: { error: 'Forbidden: You must be a verified member of this gym to generate a membership QR payment.' }
          };
        }

        const destRes = await db.query(
          `SELECT gym_id, upi_id, account_holder_name, is_verified, is_active
           FROM public.gym_payment_destinations
           WHERE gym_id = $1
           LIMIT 1`,
          [gymId]
        );
        const dest = destRes.rows[0];
        if (!dest || !dest.is_active || !dest.is_verified) {
          return {
            status: 400 as const,
            body: { error: 'This gym does not have a verified active UPI payment destination configured.' }
          };
        }

        const planRes = await db.query(
          `SELECT id, gym_id, name, monthly_fee, duration_months, is_active
           FROM public.gym_plans
           WHERE id = $1 AND gym_id = $2 AND is_active = TRUE
           LIMIT 1`,
          [planId, gymId]
        );
        const plan = planRes.rows[0];
        if (!plan) {
          return { status: 404 as const, body: { error: 'Active gym membership plan not found.' } };
        }

        const gymRes = await db.query(`SELECT name FROM public.gyms WHERE id = $1 LIMIT 1`, [gymId]);
        const gymName = gymRes.rows[0]?.name || dest.account_holder_name;

        const shRes = await db.query(`SELECT sh_id FROM public.user_profiles WHERE user_id = $1 LIMIT 1`, [req.user!.id]);
        const shId = shRes.rows[0]?.sh_id || null;

        const amountInr = Number(plan.monthly_fee);
        const durationMonths = Math.max(1, Number(plan.duration_months) || 1);
        const paymentReference = generateGymQrPaymentReference(gymId);
        const upiUri = buildDynamicUpiUri({
          upiId: dest.upi_id,
          payeeName: dest.account_holder_name || gymName,
          amountInr,
          transactionRef: paymentReference,
          note: `${gymName} - ${plan.name} (${durationMonths}m)`
        });

        const qrId = `qrpay-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
        const insRes = await db.query(
          `INSERT INTO public.gym_member_qr_payments (
             id, gym_id, member_id, user_id, sh_id, plan_id, plan_name,
             duration_months, amount_inr, currency, payment_reference,
             upi_id, upi_uri, status, created_at, updated_at
           ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'INR', $10, $11, $12, 'pending_reconciliation', NOW(), NOW())
           RETURNING *`,
          [
            qrId,
            gymId,
            memberRecord?.id || req.user!.id,
            req.user!.id,
            shId,
            plan.id,
            plan.name,
            durationMonths,
            amountInr,
            paymentReference,
            dest.upi_id,
            upiUri
          ]
        );
        return {
          status: 201 as const,
          body: {
            payment: mapPgQrPaymentRow(insRes.rows[0]),
            gymName,
            paymentDestination: dest.upi_id,
            recipient: 'gym_owner_direct_upi',
            note: 'Payment is pending verification. Membership will activate ONLY after authorized reconciliation.'
          }
        };
      });
      return res.status(result.status).json(result.body);
    } catch (err) {
      return next(err);
    }
  }

  const data = ensureJsonStores();
  const profile = dbStore.getUserProfile(req.user.id);
  const isMember =
    (data.gymMembers || []).some((m: any) => m.gymId === gymId && m.userId === req.user!.id && m.status === 'active') ||
    profile?.gymId === gymId;
  if (!isMember && req.user.role !== 'super_admin') {
    return res.status(403).json({ error: 'Forbidden: You must be a verified member of this gym to generate a membership QR payment.' });
  }

  const dest = data.gymPaymentDestinations[gymId];
  if (!dest || !dest.isActive || !dest.isVerified) {
    return res.status(400).json({
      error: 'This gym does not have a verified active UPI payment destination configured.'
    });
  }

  const plan = (data.gymPlans || []).find((p: any) => p.id === planId && p.gymId === gymId && p.isActive !== false);
  if (!plan) {
    return res.status(404).json({ error: 'Active gym membership plan not found.' });
  }

  const gym = (data.gyms || []).find((g: any) => g.id === gymId);
  const gymName = gym?.name || dest.accountHolderName;
  const amountInr = Number(plan.monthlyFee);
  const durationMonths = Math.max(1, Number(plan.durationMonths) || 1);
  const paymentReference = generateGymQrPaymentReference(gymId);
  const upiUri = buildDynamicUpiUri({
    upiId: dest.upiId,
    payeeName: dest.accountHolderName || gymName,
    amountInr,
    transactionRef: paymentReference,
    note: `${gymName} - ${plan.name} (${durationMonths}m)`
  });

  const nowIso = new Date().toISOString();
  const memberRecord = (data.gymMembers || []).find((m: any) => m.gymId === gymId && m.userId === req.user!.id);
  const qrPayment: InMemoryQrPayment = {
    id: `qrpay-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`,
    gymId,
    memberId: memberRecord?.id || req.user.id,
    userId: req.user.id,
    shId: profile?.shId,
    planId: plan.id,
    planName: plan.name,
    durationMonths,
    amountInr,
    currency: 'INR',
    paymentReference,
    upiId: dest.upiId,
    upiUri,
    status: 'pending_reconciliation',
    createdAt: nowIso,
    updatedAt: nowIso
  };
  data.gymMemberQrPayments.unshift(qrPayment);
  dbStore.save();

  return res.status(201).json({
    payment: qrPayment,
    gymName,
    paymentDestination: dest.upiId,
    recipient: 'gym_owner_direct_upi',
    note: 'Payment is pending verification. Membership will activate ONLY after authorized reconciliation.'
  });
});

// Member submits UTR reference (still stays pending_reconciliation; NEVER auto-activates)
threeTierPaymentsRouter.post('/gyms/:gymId/qr-payments/:paymentId/submit-utr', requireAuth, async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  if (!req.user) return res.status(401).json({ error: 'Unauthorized' });
  const gymId = String(req.params.gymId);
  const paymentId = String(req.params.paymentId);
  const utr = String(req.body?.utrReference || '').trim();
  if (!utr || utr.length < 6) {
    return res.status(400).json({ error: 'Valid UTR / transaction reference is required.' });
  }
  const cleanNote = typeof req.body?.note === 'string' ? req.body.note.slice(0, 200) : null;

  if (getActiveBackend() === 'postgres') {
    try {
      const result = await withDbContext({ userId: req.user.id, gymId }, async (db) => {
        const updRes = await db.query(
          `SELECT * FROM app.submit_own_gym_qr_utr($1, $2, $3, $4)`,
          [paymentId, gymId, utr, cleanNote]
        );
        if (!updRes.rows[0]) {
          return { status: 404 as const, body: { error: 'Pending QR payment not found.' } };
        }
        return {
          status: 200 as const,
          body: {
            payment: mapPgQrPaymentRow(updRes.rows[0]),
            message: 'Reference submitted for verification. Your membership remains inactive until verified by the gym owner.'
          }
        };
      });
      return res.status(result.status).json(result.body);
    } catch (err: any) {
      if (err?.code === 'SH049') {
        return res.status(409).json({ error: err.message || 'Payment is already reconciled.' });
      }
      if (err?.code === '42501') {
        return res.status(403).json({ error: 'Forbidden: Authentication required to submit UTR reference.' });
      }
      if (err?.code === '22023') {
        return res.status(400).json({ error: err.message || 'Valid UTR / transaction reference is required.' });
      }
      return next(err);
    }
  }

  const data = ensureJsonStores();
  const payment = data.gymMemberQrPayments.find((p) => p.id === paymentId && p.gymId === gymId && p.userId === req.user!.id);
  if (!payment) return res.status(404).json({ error: 'Pending QR payment not found.' });
  if (payment.status !== 'pending_reconciliation') {
    return res.status(409).json({ error: `Payment is already ${payment.status}.` });
  }

  payment.utrReference = utr;
  payment.submittedNote = cleanNote || undefined;
  payment.updatedAt = new Date().toISOString();
  dbStore.save();

  return res.json({
    payment,
    message: 'Reference submitted for verification. Your membership remains inactive until verified by the gym owner.'
  });
});

threeTierPaymentsRouter.get('/gyms/:gymId/qr-payments', requireAuth, requireGymPermission('record_payments', 'gymId'), async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  const gymId = String(req.params.gymId);
  if (getActiveBackend() === 'postgres') {
    try {
      const payments = await withDbContext({ userId: req.user!.id, gymId }, async (db) => {
        const r = await db.query(
          `SELECT * FROM public.gym_member_qr_payments
           WHERE gym_id = $1
           ORDER BY created_at DESC`,
          [gymId]
        );
        return r.rows.map(mapPgQrPaymentRow);
      });
      return res.json({ payments });
    } catch (err) {
      return next(err);
    }
  }

  const payments = ensureJsonStores().gymMemberQrPayments.filter((p) => p.gymId === gymId);
  return res.json({ payments });
});

threeTierPaymentsRouter.post('/gyms/:gymId/qr-payments/:paymentId/reconcile', requireAuth, requireGymPermission('record_payments', 'gymId'), async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  const gymId = String(req.params.gymId);
  const paymentId = String(req.params.paymentId);
  const action = req.body?.action === 'reject' ? 'reject' : req.body?.action === 'verify' ? 'verify' : null;
  if (!action) return res.status(400).json({ error: "action must be 'verify' or 'reject'." });

  if (getActiveBackend() === 'postgres') {
    try {
      const result = await withDbContext({ userId: req.user!.id, gymId }, async (db) => {
        const curRes = await db.query(
          `SELECT * FROM public.gym_member_qr_payments
           WHERE id = $1 AND gym_id = $2
           FOR UPDATE`,
          [paymentId, gymId]
        );
        const payment = curRes.rows[0];
        if (!payment) {
          return { status: 404 as const, body: { error: 'QR payment record not found for this gym.' } };
        }
        if (payment.status !== 'pending_reconciliation') {
          return { status: 409 as const, body: { error: `Payment already reconciled (${payment.status}).` } };
        }

        if (action === 'reject') {
          const rejRes = await db.query(
            `UPDATE public.gym_member_qr_payments
             SET status = 'rejected', reconciled_by = $3, updated_at = NOW()
             WHERE id = $1 AND gym_id = $2 AND status = 'pending_reconciliation'
             RETURNING *`,
            [paymentId, gymId, req.user!.id]
          );
          return { status: 200 as const, body: { payment: mapPgQrPaymentRow(rejRes.rows[0]) } };
        }

        const verRes = await db.query(
          `UPDATE public.gym_member_qr_payments
           SET status = 'verified', reconciled_by = $3, verified_at = NOW(), updated_at = NOW()
           WHERE id = $1 AND gym_id = $2 AND status = 'pending_reconciliation'
           RETURNING *`,
          [paymentId, gymId, req.user!.id]
        );
        const verifiedRow = verRes.rows[0];

        const memRes = await db.query(
          `SELECT id, user_name, expiry_date
           FROM public.gym_members
           WHERE gym_id = $1 AND user_id = $2
           FOR UPDATE`,
          [gymId, payment.user_id]
        );
        const member = memRes.rows[0];
        if (member) {
          const base = member.expiry_date && new Date(member.expiry_date).getTime() > Date.now()
            ? new Date(member.expiry_date)
            : new Date();
          base.setMonth(base.getMonth() + Math.max(1, Number(payment.duration_months) || 1));
          const nextExpiry = base.toISOString().slice(0, 10);

          await db.query(
            `UPDATE public.gym_members
             SET status = 'active',
                 plan_id = $3,
                 plan_name = $4,
                 monthly_fee = $5,
                 expiry_date = $6::date,
                 approved_at = COALESCE(approved_at, NOW()),
                 updated_at = NOW()
             WHERE id = $1 AND gym_id = $2`,
            [member.id, gymId, payment.plan_id, payment.plan_name, Number(payment.amount_inr), nextExpiry]
          );
        }

        const gpayId = `gpay-${Date.now()}-${crypto.randomBytes(2).toString('hex')}`;
        await db.query(
          `INSERT INTO public.gym_payments (
             id, gym_id, member_id, member_name, amount, payment_method,
             receipt_number, recorded_by, notes, paid_at
           ) VALUES ($1, $2, $3, $4, $5, 'upi', $6, $7, $8, NOW())`,
          [
            gpayId,
            gymId,
            payment.member_id,
            member?.user_name || payment.user_id,
            Number(payment.amount_inr),
            payment.payment_reference,
            req.user!.id,
            `Verified direct UPI QR payment (${payment.plan_name}, ${payment.duration_months}m)`
          ]
        );

        return {
          status: 200 as const,
          body: {
            payment: mapPgQrPaymentRow(verifiedRow),
            membershipActivated: Boolean(member)
          }
        };
      });
      return res.status(result.status).json(result.body);
    } catch (err) {
      return next(err);
    }
  }

  const data = ensureJsonStores();
  const payment = data.gymMemberQrPayments.find((p) => p.id === paymentId && p.gymId === gymId);
  if (!payment) return res.status(404).json({ error: 'QR payment record not found for this gym.' });
  if (payment.status !== 'pending_reconciliation') {
    return res.status(409).json({ error: `Payment already reconciled (${payment.status}).` });
  }

  const nowIso = new Date().toISOString();
  payment.reconciledBy = req.user!.id;
  payment.updatedAt = nowIso;

  if (action === 'reject') {
    payment.status = 'rejected';
    dbStore.save();
    return res.json({ payment });
  }

  payment.status = 'verified';
  payment.verifiedAt = nowIso;

  // Activate / renew gym membership (separate from individual paid AI subscription!)
  const member = (data.gymMembers || []).find((m: any) => m.gymId === gymId && m.userId === payment.userId);
  if (member) {
    member.status = 'active';
    member.paymentStatus = 'paid';
    member.planName = payment.planName;
    member.monthlyFee = payment.amountInr;
    const base = member.expiryDate && new Date(member.expiryDate).getTime() > Date.now()
      ? new Date(member.expiryDate)
      : new Date();
    base.setMonth(base.getMonth() + payment.durationMonths);
    member.expiryDate = base.toISOString();
  }

  if (!data.gymPayments) data.gymPayments = [];
  data.gymPayments.unshift({
    id: `gpay-${Date.now()}`,
    gymId,
    memberId: payment.memberId,
    memberName: member?.userName || payment.userId,
    amount: payment.amountInr,
    paymentMethod: 'upi',
    transactionRef: payment.utrReference || payment.paymentReference,
    notes: `Verified direct UPI QR payment (${payment.planName}, ${payment.durationMonths}m)`,
    recordedBy: req.user!.id,
    recordedAt: nowIso,
    receiptNumber: payment.paymentReference
  });

  dbStore.addAuditLog({
    actorId: req.user!.id,
    actorEmail: req.user!.email,
    actorRole: req.user!.role,
    action: 'GYM_QR_PAYMENT_VERIFIED',
    targetType: 'payment',
    targetId: payment.id,
    details: `Verified direct UPI payment ${payment.paymentReference} (₹${payment.amountInr}) for gym '${gymId}', member '${payment.userId}'.`,
    ipAddress: req.ip || '127.0.0.1'
  });
  dbStore.save();

  return res.json({ payment, membershipActivated: Boolean(member) });
});

// ============================================================
// SUPER ADMIN PAYMENT & PLAN MANAGEMENT
// ============================================================

threeTierPaymentsRouter.get('/admin/overview', requireAuth, requireRole('super_admin'), async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  if (getActiveBackend() === 'postgres') {
    try {
      const overview = await withDbContext({ userId: req.user!.id, gymId: null }, async (db) => {
        const aggRes = await db.query(
          `SELECT
             COALESCE(SUM(CASE WHEN COALESCE(payment_type, 'individual_subscription') = 'individual_subscription' AND status = 'success' THEN amount_inr ELSE 0 END), 0)::numeric AS individual_revenue,
             COALESCE(SUM(CASE WHEN payment_type = 'gym_owner_subscription' AND status = 'success' THEN amount_inr ELSE 0 END), 0)::numeric AS gym_owner_revenue,
             COUNT(*) FILTER (WHERE COALESCE(payment_type, 'individual_subscription') = 'individual_subscription' AND status = 'success')::int AS individual_sub_count
           FROM public.payments`
        );
        const entRes = await db.query(
          `SELECT
             COUNT(*) FILTER (WHERE status = 'active')::int AS active_subs,
             COUNT(*) FILTER (WHERE status = 'expired')::int AS expired_subs
           FROM public.gym_entitlements`
        );
        const recentRes = await db.query(
          `SELECT id, user_id, gym_id, user_email, razorpay_order_id, razorpay_payment_id,
                  amount_inr, currency, plan_id, plan_name, status, payment_type,
                  payment_provider, payment_destination, created_at
           FROM public.payments
           ORDER BY created_at DESC
           LIMIT 30`
        );
        const failedRes = await db.query(
          `SELECT id, user_id, gym_id, user_email, razorpay_order_id, razorpay_payment_id,
                  amount_inr, currency, plan_id, plan_name, status, payment_type,
                  payment_provider, payment_destination, created_at
           FROM public.payments
           WHERE status = 'failed'
           ORDER BY created_at DESC
           LIMIT 30`
        );
        const mapPay = (r: any) => ({
          id: r.id,
          userId: r.user_id,
          gymId: r.gym_id,
          userEmail: r.user_email,
          razorpayOrderId: r.razorpay_order_id,
          razorpayPaymentId: r.razorpay_payment_id || '',
          amountInr: Number(r.amount_inr || 0),
          currency: r.currency || 'INR',
          planId: r.plan_id,
          planName: r.plan_name,
          status: r.status,
          paymentType: r.payment_type || 'individual_subscription',
          paymentProvider: r.payment_provider || 'razorpay',
          paymentDestination: r.payment_destination || 'platform_razorpay',
          date: r.created_at ? new Date(r.created_at).toISOString() : undefined
        });

        const indRev = Number(aggRes.rows[0]?.individual_revenue || 0);
        const goRev = Number(aggRes.rows[0]?.gym_owner_revenue || 0);
        return {
          individualRevenueInr: indRev,
          gymOwnerRevenueInr: goRev,
          totalPlatformRevenueInr: indRev + goRev,
          individualSubscriptionCount: Number(aggRes.rows[0]?.individual_sub_count || 0),
          activeGymOwnerSubscriptions: Number(entRes.rows[0]?.active_subs || 0),
          expiredSubscriptions: Number(entRes.rows[0]?.expired_subs || 0),
          recentTransactions: recentRes.rows.map(mapPay),
          failedTransactions: failedRes.rows.map(mapPay)
        };
      });
      return res.json(overview);
    } catch (err) {
      return next(err);
    }
  }

  const data = ensureJsonStores();
  const payments: any[] = data.payments || [];
  const individualPayments = payments.filter((p) => (p.paymentType || 'individual_subscription') === 'individual_subscription');
  const gymOwnerPayments = payments.filter((p) => p.paymentType === 'gym_owner_subscription');

  const indRev = individualPayments.filter((p) => p.status === 'success').reduce((s, p) => s + Number(p.amountInr || 0), 0);
  const goRev = gymOwnerPayments.filter((p) => p.status === 'success').reduce((s, p) => s + Number(p.amountInr || 0), 0);

  const entitlements = Object.values(data.gymEntitlements || {}) as any[];
  const activeGymOwnerSubs = entitlements.filter((e) => e.status === 'active').length;
  const expiredGymOwnerSubs = entitlements.filter((e) => e.status === 'expired').length;

  return res.json({
    individualRevenueInr: indRev,
    gymOwnerRevenueInr: goRev,
    totalPlatformRevenueInr: indRev + goRev,
    individualSubscriptionCount: individualPayments.filter((p) => p.status === 'success').length,
    activeGymOwnerSubscriptions: activeGymOwnerSubs,
    expiredSubscriptions: expiredGymOwnerSubs,
    recentTransactions: payments.slice(0, 30),
    failedTransactions: payments.filter((p) => p.status === 'failed').slice(0, 30)
  });
});

threeTierPaymentsRouter.get('/admin/plans', requireAuth, requireRole('super_admin'), async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  if (getActiveBackend() === 'postgres') {
    try {
      const plans = await withDbContext({ userId: req.user!.id, gymId: null }, async (db) => {
        const r = await db.query(
          `SELECT id, name, price_inr, billing_cycle, plan_audience, description, features, entitlements_json, is_active
           FROM public.subscription_plans
           ORDER BY plan_audience ASC, price_inr ASC`
        );
        return r.rows.map(mapPgPlanRow);
      });
      return res.json({ plans });
    } catch (err) {
      return next(err);
    }
  }
  return res.json({ plans: ensureJsonStores().threeTierPlans });
});

threeTierPaymentsRouter.put('/admin/plans/:planId', requireAuth, requireRole('super_admin'), async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  const planId = String(req.params.planId);
  const { name, priceInr, description, features, entitlements, isActive } = req.body;

  if (priceInr !== undefined && (!Number.isFinite(Number(priceInr)) || Number(priceInr) < 0)) {
    return res.status(400).json({ error: 'priceInr must be a non-negative finite number.' });
  }
  if (name !== undefined && !String(name).trim()) {
    return res.status(400).json({ error: 'Plan name cannot be empty.' });
  }

  if (getActiveBackend() === 'postgres') {
    try {
      const updated = await withDbContext({ userId: req.user!.id, gymId: null }, async (db) => {
        const r = await db.query(
          `SELECT id, name, price_inr, billing_cycle, plan_audience, description, features, entitlements_json, is_active
           FROM app.admin_update_subscription_plan($1, $2, $3, $4, $5::jsonb, $6::jsonb, $7)`,
          [
            planId,
            name !== undefined ? String(name).trim() : null,
            priceInr !== undefined ? Number(priceInr) : null,
            description !== undefined ? String(description) : null,
            Array.isArray(features) ? JSON.stringify(features.map(String)) : null,
            entitlements && typeof entitlements === 'object' ? JSON.stringify(entitlements) : null,
            isActive !== undefined ? Boolean(isActive) : null
          ]
        );
        return r.rows[0] ? mapPgPlanRow(r.rows[0]) : null;
      });
      if (!updated) return res.status(404).json({ error: 'Platform subscription plan not found.' });
      return res.json({ plan: updated });
    } catch (err: any) {
      if (err?.code === '42501') {
        return res.status(403).json({ error: 'Forbidden: Super Admin clearance required.' });
      }
      if (err?.code === '23505') {
        return res.status(409).json({ error: 'Another active plan already uses that name.' });
      }
      return next(err);
    }
  }

  const data = ensureJsonStores();
  const plan = data.threeTierPlans.find((p) => p.id === planId);
  if (!plan) return res.status(404).json({ error: 'Platform subscription plan not found.' });

  const oldPrice = plan.priceInr;
  if (name !== undefined && String(name).trim()) plan.name = String(name).trim();
  if (priceInr !== undefined && Number.isFinite(Number(priceInr)) && Number(priceInr) >= 0) plan.priceInr = Number(priceInr);
  if (description !== undefined) plan.description = String(description);
  if (Array.isArray(features)) plan.features = features.map(String);
  if (entitlements && typeof entitlements === 'object') plan.entitlements = { ...plan.entitlements, ...entitlements };
  if (isActive !== undefined) plan.isActive = Boolean(isActive);

  dbStore.addAuditLog({
    actorId: req.user!.id,
    actorEmail: req.user!.email,
    actorRole: req.user!.role,
    action: 'PLATFORM_PLAN_UPDATED',
    targetType: 'subscription',
    targetId: plan.id,
    details: `Updated platform plan '${plan.name}' (${plan.planAudience}): oldPrice=₹${oldPrice}, newPrice=₹${plan.priceInr}, active=${plan.isActive}.`,
    ipAddress: req.ip || '127.0.0.1'
  });
  dbStore.save();
  return res.json({ plan });
});
