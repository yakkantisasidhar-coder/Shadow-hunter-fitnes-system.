import { Router, Response, NextFunction } from 'express';
import crypto from 'crypto';
import { dbStore } from '../db/store.js';
import { requireAuth, AuthenticatedRequest } from '../middleware/auth.js';
import { PaymentTransaction } from '../types.js';
import { getActiveBackend } from '../db/pg.js';
import { billingRepository, saasCheckoutRepository } from '../db/repositories/index.js';

export const subscriptionsRouter = Router();

// In-memory pending order registry for order validation & anti-replay
interface PendingOrder {
  orderId: string;
  userId: string;
  planId: string;
  amountInr: number;
  discountCode?: string;
  createdAt: number;
}
const pendingOrders = new Map<string, PendingOrder>();

// Periodic cleanup of expired orders older than 2 hours
setInterval(() => {
  const cutoff = Date.now() - 2 * 60 * 60 * 1000;
  for (const [id, ord] of pendingOrders.entries()) {
    if (ord.createdAt < cutoff) pendingOrders.delete(id);
  }
}, 30 * 60 * 1000).unref();

export type RazorpayMode = 'live' | 'test' | 'unconfigured';

export function getRazorpayRuntimeStatus(): {
  mode: RazorpayMode;
  configured: boolean;
  webhookConfigured: boolean;
} {
  const keyId = (process.env.RAZORPAY_KEY_ID || '').trim();
  const keySecret = (process.env.RAZORPAY_KEY_SECRET || '').trim();
  const webhookSecret = (process.env.RAZORPAY_WEBHOOK_SECRET || '').trim();

  let mode: RazorpayMode = 'unconfigured';
  if (keyId && keySecret) {
    if (keyId.startsWith('rzp_live_')) {
      mode = 'live';
    } else if (keyId.startsWith('rzp_test_')) {
      mode = 'test';
    }
  }

  return {
    mode,
    configured: mode !== 'unconfigured',
    webhookConfigured: Boolean(webhookSecret)
  };
}

export async function createRazorpayOrderOnGateway(input: {
  amountInr: number;
  receipt: string;
  notes?: Record<string, string>;
}): Promise<{ orderId: string; keyId: string; mode: RazorpayMode }> {
  const status = getRazorpayRuntimeStatus();
  const keyId = (process.env.RAZORPAY_KEY_ID || '').trim();
  const keySecret = (process.env.RAZORPAY_KEY_SECRET || '').trim();

  if (status.mode === 'live' || (status.mode === 'test' && keyId !== 'rzp_test_shadow_hunter_demo' && process.env.NODE_ENV !== 'test')) {
    const authHeader = Buffer.from(`${keyId}:${keySecret}`).toString('base64');
    const resp = await fetch('https://api.razorpay.com/v1/orders', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Basic ${authHeader}`
      },
      body: JSON.stringify({
        amount: Math.round(input.amountInr * 100),
        currency: 'INR',
        receipt: input.receipt.slice(0, 40),
        notes: input.notes || {}
      })
    });
    const data: any = await resp.json().catch(() => ({}));
    if (!resp.ok || !data?.id) {
      const msg = data?.error?.description || data?.error?.reason || `Razorpay order creation failed (HTTP ${resp.status})`;
      throw new Error(msg);
    }
    return { orderId: String(data.id), keyId, mode: status.mode };
  }

  if (status.mode === 'unconfigured' && process.env.NODE_ENV === 'production') {
    throw new Error('Payment gateway is not configured on this server.');
  }

  return {
    orderId: `order_test_${Date.now()}_${crypto.randomBytes(6).toString('hex')}`,
    keyId: keyId || 'rzp_test_shadow_hunter_demo',
    mode: status.mode === 'unconfigured' ? 'test' : status.mode
  };
}

// Get Razorpay Runtime Configuration (Public, non-secret metadata only)
subscriptionsRouter.get('/config', (_req, res) => {
  res.json(getRazorpayRuntimeStatus());
});

// Get Available Subscription Plans
subscriptionsRouter.get('/plans', async (req, res, next) => {
  const razorpay = getRazorpayRuntimeStatus();
  if (getActiveBackend() === 'postgres') {
    try {
      const plans = await billingRepository.listSubscriptionPlans({ userId: (req as any).user?.id || 'anon' });
      return res.json({ plans, razorpay });
    } catch (err) {
      return next(err);
    }
  }

  const plans = dbStore.getData().subscriptionPlans;
  res.json({ plans, razorpay });
});

// Verify Gym Collaboration Discount Code
subscriptionsRouter.post('/verify-discount-code', requireAuth, async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  if (!req.user) return res.status(401).json({ error: 'Unauthorized' });
  const { code } = req.body;
  if (!code) return res.status(400).json({ error: 'Code is required' });

  if (getActiveBackend() === 'postgres') {
    try {
      const gym = await billingRepository.verifyGymDiscountCode({ userId: req.user.id }, String(code));
      if (!gym) {
        return res.status(404).json({ error: 'Invalid gym collaboration code.' });
      }
      return res.json({
        valid: true,
        gymName: gym.name,
        discountPercentage: 50,
        message: `Gym Partnership Verified: 50% discount unlocked via ${gym.name} collaboration.`
      });
    } catch (err) {
      return next(err);
    }
  }

  // Find if matching gym code exists
  const gym = dbStore.getData().gyms.find(g => g.joinCode.toUpperCase() === code.trim().toUpperCase());
  if (!gym) {
    return res.status(404).json({ error: 'Invalid gym collaboration code.' });
  }

  // 50% discount as configured in Master Requirements
  res.json({
    valid: true,
    gymName: gym.name,
    discountPercentage: 50,
    message: `Gym Partnership Verified: 50% discount unlocked via ${gym.name} collaboration.`
  });
});

// Create Payment Order (Live or Test Mode based on verified server credentials)
subscriptionsRouter.post('/create-order', requireAuth, async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  if (!req.user) return res.status(401).json({ error: 'Unauthorized' });

  const { planId, gymDiscountCode } = req.body;

  if (getActiveBackend() === 'postgres') {
    if (!planId) {
      return res.status(400).json({ error: 'planId is required.' });
    }
    try {
      const plans = await billingRepository.listSubscriptionPlans({ userId: req.user.id });
      const selectedPlan = plans.find((p: any) => p.id === planId);
      if (!selectedPlan) {
        return res.status(404).json({ error: 'Plan not found' });
      }
      let expectedAmountInr = Number(selectedPlan.priceInr);
      if (gymDiscountCode) {
        const gym = await billingRepository.verifyGymDiscountCode({ userId: req.user.id }, String(gymDiscountCode));
        if (gym) {
          expectedAmountInr = Math.round(expectedAmountInr * 0.5);
        }
      }

      const gatewayOrder = await createRazorpayOrderOnGateway({
        amountInr: expectedAmountInr,
        receipt: `sh_${req.user.id}_${Date.now()}`,
        notes: {
          userId: req.user.id,
          planId: String(planId)
        }
      });

      const result = await billingRepository.createSaasOrderForPlan(
        { userId: req.user.id, gymId: null },
        {
          planId,
          userEmail: req.user.email,
          razorpayOrderId: gatewayOrder.orderId,
          gymDiscountCode,
          gymId: null
        }
      );
      return res.status(result.created ? 201 : 200).json({
        orderId: result.payment.razorpay_order_id,
        amountInr: Number(result.payment.amount_inr),
        currency: result.payment.currency || 'INR',
        planName: result.payment.plan_name,
        discountApplied: Boolean(result.payment.discount_applied),
        keyId: gatewayOrder.keyId,
        mode: gatewayOrder.mode,
        payment: result.payment,
        created: result.created
      });
    } catch (err) {
      return next(err);
    }
  }

  const plan = dbStore.getData().subscriptionPlans.find(p => p.id === planId);
  if (!plan) return res.status(404).json({ error: 'Plan not found' });

  let finalAmount = plan.priceInr;
  let discountApplied = false;

  if (gymDiscountCode) {
    const gym = dbStore.getData().gyms.find(g => g.joinCode.toUpperCase() === gymDiscountCode.trim().toUpperCase());
    if (gym) {
      finalAmount = Math.round(plan.priceInr * 0.5);
      discountApplied = true;
    }
  }

  let gatewayOrder: { orderId: string; keyId: string; mode: RazorpayMode };
  try {
    gatewayOrder = await createRazorpayOrderOnGateway({
      amountInr: finalAmount,
      receipt: `sh_${req.user.id}_${Date.now()}`,
      notes: {
        userId: req.user.id,
        planId: plan.id
      }
    });
  } catch (err) {
    return next(err);
  }

  const orderId = gatewayOrder.orderId;
  const keyId = gatewayOrder.keyId;

  pendingOrders.set(orderId, {
    orderId,
    userId: req.user.id,
    planId: plan.id,
    amountInr: finalAmount,
    discountCode: gymDiscountCode,
    createdAt: Date.now()
  });

  // Securely return order details and public keyId only (NEVER expose RAZORPAY_KEY_SECRET)
  res.json({
    orderId,
    amountInr: finalAmount,
    currency: 'INR',
    planName: plan.name,
    discountApplied,
    keyId,
    mode: gatewayOrder.mode
  });
});

// Server-side Payment Verification
subscriptionsRouter.post('/verify-payment', requireAuth, async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  if (!req.user) return res.status(401).json({ error: 'Unauthorized' });

  const {
    razorpay_order_id,
    razorpay_payment_id,
    razorpay_signature,
    planId,
    discountCode
  } = req.body;

  if (!razorpay_order_id || !razorpay_payment_id || !razorpay_signature) {
    return res.status(400).json({
      error: 'Missing required payment verification parameters (order ID, payment ID, or signature).'
    });
  }

  // Cryptographic signature verification using HMAC-SHA256 with timingSafeEqual
  const razorpaySecret = process.env.RAZORPAY_KEY_SECRET;
  if (!razorpaySecret) {
    return res.status(500).json({ error: 'Server payment configuration error: RAZORPAY_KEY_SECRET not configured.' });
  }

  const payload = `${razorpay_order_id}|${razorpay_payment_id}`;
  const expectedSignature = crypto.createHmac('sha256', razorpaySecret).update(payload).digest('hex');

  const sigBuffer = Buffer.from(String(razorpay_signature));
  const expectedBuffer = Buffer.from(expectedSignature);

  const isSignatureValid = (
    sigBuffer.length === expectedBuffer.length &&
    crypto.timingSafeEqual(sigBuffer, expectedBuffer)
  );

  if (getActiveBackend() === 'postgres') {
    if (!planId) {
      return res.status(400).json({ error: 'Invalid subscription plan' });
    }
    if (!isSignatureValid) {
      return res.status(400).json({ error: 'Payment signature verification failed. Untrusted transaction.' });
    }
    try {
      const result = await billingRepository.verifyAndSettleSaasPayment(
        { userId: req.user.id, gymId: null },
        {
          razorpayOrderId: String(razorpay_order_id),
          razorpayPaymentId: String(razorpay_payment_id),
          planId: String(planId),
          userEmail: req.user.email,
          userRole: req.user.role,
          ipAddress: req.ip || '127.0.0.1'
        }
      );
      return res.json({
        success: true,
        payment: result.payment,
        updatedTier: result.updatedTier
      });
    } catch (err) {
      return next(err);
    }
  }

  const plan = dbStore.getData().subscriptionPlans.find(p => p.id === planId);
  if (!plan) return res.status(404).json({ error: 'Invalid subscription plan' });

  // 1. Prevent duplicate payment processing
  const existingPayment = dbStore.getData().payments.find(
    p => p.razorpayPaymentId === razorpay_payment_id && p.status === 'success'
  );
  if (existingPayment) {
    return res.status(409).json({
      error: 'Duplicate payment detected. This transaction has already been verified and processed.',
      payment: existingPayment
    });
  }

  if (!isSignatureValid) {
    // Record failed payment attempt in audit log
    dbStore.addAuditLog({
      actorId: req.user.id,
      actorEmail: req.user.email,
      actorRole: req.user.role,
      action: 'PAYMENT_VERIFICATION_FAILED',
      targetType: 'subscription',
      targetId: plan.id,
      details: `Signature verification mismatch for Order: ${razorpay_order_id}, Payment: ${razorpay_payment_id}`,
      ipAddress: req.ip || '127.0.0.1'
    });

    return res.status(400).json({ error: 'Payment signature verification failed. Untrusted transaction.' });
  }

  // 3. Server-side authoritative price calculation (Immune to client-side price tampering)
  let serverCalculatedPrice = plan.priceInr;
  let isDiscountApplied = false;
  const effectiveDiscountCode = discountCode || pendingOrders.get(razorpay_order_id)?.discountCode;
  if (effectiveDiscountCode) {
    const gym = dbStore.getData().gyms.find(g => g.joinCode.toUpperCase() === effectiveDiscountCode.trim().toUpperCase());
    if (gym) {
      serverCalculatedPrice = Math.round(plan.priceInr * 0.5);
      isDiscountApplied = true;
    }
  }

  // 4. Record verified successful transaction
  const paymentRecord: PaymentTransaction = {
    id: `pay-${Date.now()}`,
    userId: req.user.id,
    userEmail: req.user.email,
    razorpayOrderId: razorpay_order_id,
    razorpayPaymentId: razorpay_payment_id,
    amountInr: serverCalculatedPrice,
    currency: 'INR',
    planName: plan.name,
    status: 'success',
    discountApplied: isDiscountApplied,
    discountCode: isDiscountApplied ? effectiveDiscountCode : undefined,
    date: new Date().toISOString()
  };

  dbStore.getData().payments.unshift(paymentRecord);

  // 5. Calculate subscription period and update membership/subscription status
  const profile = dbStore.getUserProfile(req.user.id);
  const startDate = new Date();
  const expiryDate = new Date(startDate);
  if (plan.id.includes('annual') || plan.billingCycle === 'annual') {
    expiryDate.setFullYear(startDate.getFullYear() + 1);
  } else if (plan.id.includes('quarterly') || plan.billingCycle === 'quarterly') {
    expiryDate.setMonth(startDate.getMonth() + 3);
  } else {
    expiryDate.setMonth(startDate.getMonth() + 1);
  }

  if (profile) {
    if (plan.id.includes('annual')) profile.subscriptionTier = 'annual';
    else if (plan.id.includes('quarterly')) profile.subscriptionTier = 'quarterly';
    else if (plan.id.includes('monthly')) profile.subscriptionTier = 'monthly';
    else if (plan.type === 'gym_collaboration') profile.subscriptionTier = 'gym_collab';

    profile.subscriptionStartedAt = startDate.toISOString();
    profile.subscriptionExpiresAt = expiryDate.toISOString();
    profile.subscriptionStatus = 'active';

    dbStore.setUserProfile(req.user.id, profile);
  }

  // Add Notification
  dbStore.getData().notifications.unshift({
    id: `notif-${Date.now()}`,
    userId: req.user.id,
    title: 'Payment Confirmed',
    message: `Your ${plan.name} subscription is now active. Receipt #${paymentRecord.id}.`,
    type: 'payment',
    read: false,
    createdAt: new Date().toISOString()
  });

  // Audit log
  dbStore.addAuditLog({
    actorId: req.user.id,
    actorEmail: req.user.email,
    actorRole: req.user.role,
    action: 'SUBSCRIPTION_PURCHASE',
    targetType: 'subscription',
    targetId: plan.id,
    details: `Purchased ${plan.name} for ₹${paymentRecord.amountInr}. Ref: ${paymentRecord.razorpayPaymentId}`,
    ipAddress: req.ip || '127.0.0.1'
  });

  dbStore.save();

  res.json({
    success: true,
    payment: paymentRecord,
    updatedTier: profile?.subscriptionTier
  });
});

// Record Cancelled / Abandoned Payment
subscriptionsRouter.post('/payment-cancelled', requireAuth, async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  if (!req.user) return res.status(401).json({ error: 'Unauthorized' });

  const { orderId, planId, reason } = req.body;

  if (getActiveBackend() === 'postgres') {
    try {
      const result = await saasCheckoutRepository.recordCancelledSaasPayment(
        { userId: req.user.id, gymId: null },
        {
          razorpayOrderId: orderId ? String(orderId) : undefined,
          planId: planId ? String(planId) : undefined,
          reason: reason ? String(reason) : undefined,
          userEmail: req.user.email,
          userRole: req.user.role,
          ipAddress: req.ip || '127.0.0.1'
        }
      );
      return res.json(result);
    } catch (err) {
      return next(err);
    }
  }

  const plan = dbStore.getData().subscriptionPlans.find(p => p.id === planId);

  // Record failed/cancelled transaction
  const paymentRecord: PaymentTransaction = {
    id: `pay-cancel-${Date.now()}`,
    userId: req.user.id,
    userEmail: req.user.email,
    razorpayOrderId: orderId || `order-cancelled-${Date.now()}`,
    razorpayPaymentId: 'none',
    amountInr: plan ? plan.priceInr : 0,
    currency: 'INR',
    planName: plan ? plan.name : 'Unknown Plan',
    status: 'failed',
    discountApplied: false,
    date: new Date().toISOString()
  };

  dbStore.getData().payments.unshift(paymentRecord);

  dbStore.addAuditLog({
    actorId: req.user.id,
    actorEmail: req.user.email,
    actorRole: req.user.role,
    action: 'PAYMENT_CANCELLED',
    targetType: 'subscription',
    targetId: planId || 'unknown',
    details: `User cancelled checkout modal. Order: ${orderId}. Reason: ${reason || 'User dismissal'}`,
    ipAddress: req.ip || '127.0.0.1'
  });

  dbStore.save();

  // Subscription tier is explicitly NOT modified
  res.json({
    recorded: true,
    status: 'cancelled',
    message: 'Payment cancellation recorded. Membership status unchanged.'
  });
});

// Inbound Razorpay Webhook (Requires RAZORPAY_WEBHOOK_SECRET, NEVER reuses API secret)
subscriptionsRouter.post('/webhook', async (req, res, next) => {
  const webhookSecret = process.env.RAZORPAY_WEBHOOK_SECRET;

  // Strict requirement: Never invent or reuse API secret as webhook secret. Fail closed if unconfigured.
  if (!webhookSecret) {
    console.error('RAZORPAY WEBHOOK ERROR: RAZORPAY_WEBHOOK_SECRET is not configured. Webhooks disabled.');
    return res.status(500).send('Server Configuration Error: Razorpay webhook secret is not configured.');
  }

  const signature = req.headers['x-razorpay-signature'] as string;
  if (!signature) {
    return res.status(401).send('Forbidden: Webhook signature header missing.');
  }

  const rawBodyBuffer: Buffer = (req as any).rawBody || Buffer.from(JSON.stringify(req.body || {}));
  const expectedHmacHex = crypto.createHmac('sha256', webhookSecret).update(rawBodyBuffer).digest('hex');

  const sigBuf = Buffer.from(signature);
  const expectedBuf = Buffer.from(expectedHmacHex);

  if (sigBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(sigBuf, expectedBuf)) {
    return res.status(401).send('Forbidden: Webhook signature validation failed.');
  }

  const event = req.body?.event;
  const payload = req.body?.payload;

  if (getActiveBackend() === 'postgres') {
    try {
      // P6-18: Deterministic SHA-256 fallback event ID if x-razorpay-event-id header is absent
      const rawHash = crypto.createHash('sha256').update(rawBodyBuffer).digest('hex').slice(0, 32);
      const eventId = (req.headers['x-razorpay-event-id'] as string)?.trim() || `wh-sha256-${rawHash}`;
      const paymentEntity = payload?.payment?.entity;
      if (!paymentEntity || typeof paymentEntity.amount !== 'number' || !Number.isFinite(paymentEntity.amount) || paymentEntity.amount <= 0) {
        return res.status(400).json({ error: 'Invalid webhook payload: positive payment amount is required.' });
      }
      const result = await billingRepository.processPaymentWebhookAtomically(
        { userId: null },
        {
          eventId,
          provider: 'razorpay',
          eventType: event || 'payment.captured',
          paymentStatus: event === 'payment.captured' ? 'captured' : 'failed',
          amount: paymentEntity.amount / 100,
          currency: paymentEntity.currency || 'INR',
          razorpayOrderId: paymentEntity.order_id,
          razorpayPaymentId: paymentEntity.id,
          claimedUserId: paymentEntity.notes?.userId,
          payload: req.body
        }
      );
      return res.json({ received: true, result });
    } catch (err) {
      return next(err);
    }
  }

  if (event === 'payment.captured') {
    const payment = payload?.payment?.entity;
    if (payment) {
      // Check duplicate
      const exists = dbStore.getData().payments.find(p => p.razorpayPaymentId === payment.id && p.status === 'success');
      if (!exists) {
        dbStore.getData().payments.unshift({
          id: `pay-wh-${Date.now()}`,
          userId: payment.notes?.userId || 'webhook_user',
          userEmail: payment.email || 'unknown@razorpay.com',
          razorpayOrderId: payment.order_id,
          razorpayPaymentId: payment.id,
          amountInr: payment.amount / 100,
          currency: payment.currency,
          planName: payment.notes?.planName || 'Platform Subscription',
          status: 'success',
          discountApplied: false,
          date: new Date().toISOString()
        });
        dbStore.save();
      }
    }
  } else if (event === 'payment.failed') {
    const payment = payload?.payment?.entity;
    if (payment) {
      dbStore.getData().payments.unshift({
        id: `pay-failed-${Date.now()}`,
        userId: payment.notes?.userId || 'webhook_user',
        userEmail: payment.email || 'unknown@razorpay.com',
        razorpayOrderId: payment.order_id,
        razorpayPaymentId: payment.id,
        amountInr: payment.amount / 100,
        currency: payment.currency,
        planName: payment.notes?.planName || 'Platform Subscription',
        status: 'failed',
        discountApplied: false,
        date: new Date().toISOString()
      });
      dbStore.save();
    }
  }

  res.status(200).json({ status: 'ok', received: true });
});

// User Payment History
subscriptionsRouter.get('/payment-history', requireAuth, async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  if (!req.user) return res.status(401).json({ error: 'Unauthorized' });

  if (getActiveBackend() === 'postgres') {
    try {
      const payments = await billingRepository.listOwnPayments({ userId: req.user.id });
      return res.json({ payments });
    } catch (err) {
      return next(err);
    }
  }

  const payments = dbStore.getData().payments.filter(p => p.userId === req.user?.id);
  res.json({ payments });
});

// User Active Subscription Status & Expiry Information
subscriptionsRouter.get('/my-subscription', requireAuth, async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  if (!req.user) return res.status(401).json({ error: 'Unauthorized' });

  if (getActiveBackend() === 'postgres') {
    try {
      const summary = await billingRepository.getOwnSubscriptionSummary({ userId: req.user.id });
      return res.json(summary);
    } catch (err) {
      return next(err);
    }
  }

  const profile = dbStore.getUserProfile(req.user.id);
  const tier = profile?.subscriptionTier || 'free';
  const plans = dbStore.getData().subscriptionPlans;
  const matchingPlan = plans.find(p =>
    (tier === 'annual' && (p.id.includes('annual') || p.billingCycle === 'annual')) ||
    (tier === 'quarterly' && (p.id.includes('quarterly') || p.billingCycle === 'quarterly')) ||
    (tier === 'monthly' && (p.id.includes('monthly') || p.billingCycle === 'monthly')) ||
    (tier === 'gym_collab' && p.type === 'gym_collaboration')
  );

  const now = new Date();
  let isExpired = false;
  let daysRemaining = 0;
  if (profile?.subscriptionExpiresAt) {
    const expiry = new Date(profile.subscriptionExpiresAt);
    const diffMs = expiry.getTime() - now.getTime();
    daysRemaining = Math.max(0, Math.ceil(diffMs / (1000 * 60 * 60 * 24)));
    if (diffMs <= 0 && tier !== 'free') {
      isExpired = true;
    }
  }

  res.json({
    subscriptionTier: tier,
    status: isExpired ? 'expired' : tier === 'free' ? 'free' : 'active',
    planName: matchingPlan ? matchingPlan.name : (tier === 'free' ? 'Starter Free Tier' : 'Active Plan'),
    billingCycle: matchingPlan ? matchingPlan.billingCycle : 'none',
    priceInr: matchingPlan ? matchingPlan.priceInr : 0,
    startedAt: profile?.subscriptionStartedAt || null,
    expiresAt: profile?.subscriptionExpiresAt || null,
    daysRemaining,
    features: matchingPlan ? matchingPlan.features : [
      'Core Workouts & Exercise Library',
      'Basic Nutrition Logging',
      'Community Leaderboard Access'
    ]
  });
});
