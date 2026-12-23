// server/src/db/repositories/billingRepository.ts
import { withDbContext, VerifiedDbContext } from '../context.js';
import { outboxRepository } from './outboxRepository.js';
import {
  assertGymContext,
  assertUserContext,
  mapPgError,
  normalizePagination,
  PaginationParams,
  RepositoryAuthorizationError,
  RepositoryConflictError,
  RepositoryNotFoundError,
  RepositoryValidationError
} from './repoUtils.js';

export type SupportedSubscriptionTier = 'monthly' | 'quarterly' | 'annual' | 'gym_collab';

export function resolveSubscriptionTierFromPlan(
  planId: string,
  billingCycle: string
): SupportedSubscriptionTier | null {
  const idLower = (planId || '').trim().toLowerCase();
  const cycleLower = (billingCycle || '').trim().toLowerCase();
  if (!idLower || idLower === 'plan-free') {
    return null;
  }
  if (idLower.includes('collab') || idLower.includes('gym')) {
    return 'gym_collab';
  }
  if (idLower.includes('annual') || cycleLower === 'annual') {
    return 'annual';
  }
  if (idLower.includes('quarterly') || cycleLower === 'quarterly') {
    return 'quarterly';
  }
  if (idLower.includes('monthly') || cycleLower === 'monthly') {
    return 'monthly';
  }
  return null;
}

const PLAN_DISPLAY_META: Record<string, { originalPriceInr?: number; discountPercentage?: number; popular?: boolean }> = {
  'plan-monthly': { originalPriceInr: 1299, discountPercentage: 23 },
  'plan-quarterly': { originalPriceInr: 3897, discountPercentage: 35, popular: true },
  'plan-annual': { originalPriceInr: 15588, discountPercentage: 48 },
  'plan-gym-premium': { originalPriceInr: 59988 }
};

export const billingRepository = {
  async listSubscriptionPlans(ctx: VerifiedDbContext) {
    const userId = assertUserContext(ctx);
    return withDbContext({ userId, gymId: null }, async (db) => {
      const res = await db.query(
        `SELECT id, name, price_inr, billing_cycle, features, is_active, created_at
         FROM public.subscription_plans
         WHERE is_active = TRUE
         ORDER BY price_inr ASC`
      );
      return res.rows.map((p: any) => {
        const id = String(p.id || '');
        const meta = PLAN_DISPLAY_META[id] || {};
        return {
          id,
          name: p.name,
          type: id.includes('gym') || id.includes('collab') ? 'gym_collaboration' : 'individual',
          billingCycle: p.billing_cycle || 'monthly',
          priceInr: Number(p.price_inr),
          ...(meta.originalPriceInr !== undefined ? { originalPriceInr: meta.originalPriceInr } : {}),
          ...(meta.discountPercentage !== undefined ? { discountPercentage: meta.discountPercentage } : {}),
          ...(meta.popular !== undefined ? { popular: meta.popular } : {}),
          features: Array.isArray(p.features) ? p.features : [],
          isActive: Boolean(p.is_active)
        };
      });
    });
  },

  async listGymPlans(ctx: VerifiedDbContext, gymId: string) {
    const { userId } = assertGymContext(ctx, gymId);
    return withDbContext({ userId, gymId }, async (db) => {
      const res = await db.query(
        `SELECT id, gym_id, name, monthly_fee, billing_cycle, duration_months, features, is_active, created_at
         FROM public.gym_plans
         WHERE gym_id = $1
         ORDER BY monthly_fee ASC`,
        [gymId]
      );
      return res.rows.map((r: any) => ({
        id: r.id,
        gymId: r.gym_id,
        name: r.name,
        monthlyFee: Number(r.monthly_fee),
        billingCycle: r.billing_cycle,
        durationMonths: Number(r.duration_months),
        features: Array.isArray(r.features) ? r.features : [],
        isActive: r.is_active !== false,
        createdAt: r.created_at
      }));
    });
  },

  async createGymPlan(
    ctx: VerifiedDbContext,
    gymId: string,
    input: { id: string; name: string; monthlyFee: number; billingCycle: string; durationMonths: number; features?: string[]; actorEmail?: string; actorRole?: string; ipAddress?: string }
  ) {
    const { userId } = assertGymContext(ctx, gymId);
    const fee = Number(input.monthlyFee);
    if (!Number.isFinite(fee) || fee <= 0) {
      throw new RepositoryValidationError('Plan fee must be greater than zero.');
    }
    const allowedCycles = new Set(['monthly', 'quarterly', 'half_yearly', 'annual']);
    const cycle = allowedCycles.has(input.billingCycle) ? input.billingCycle : 'monthly';
    const duration = Math.max(1, Math.round(Number(input.durationMonths) || 1));
    try {
      return await withDbContext({ userId, gymId }, async (db) => {
        const res = await db.query(
          `INSERT INTO public.gym_plans (id, gym_id, name, monthly_fee, billing_cycle, duration_months, features, is_active)
           VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, TRUE)
           RETURNING id, gym_id, name, monthly_fee, billing_cycle, duration_months, features, is_active, created_at`,
          [input.id, gymId, input.name.trim(), fee, cycle, duration, JSON.stringify(input.features ?? [])]
        );
        const r = res.rows[0];
        await db.query(
          `INSERT INTO public.audit_logs (id, actor_id, actor_email, actor_role, action, target_type, target_id, details, ip_address)
           VALUES ($1, $2, $3, $4, 'GYM_PLAN_CREATED', 'gym_plan', $5, $6, $7)`,
          [
            `aud-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
            userId,
            input.actorEmail || null,
            input.actorRole || 'gym_owner',
            r.id,
            `Created gym plan '${r.name}' for gym '${gymId}' at ₹${fee} (${cycle}, ${duration}m).`,
            input.ipAddress || '127.0.0.1'
          ]
        );
        return {
          id: r.id,
          gymId: r.gym_id,
          name: r.name,
          monthlyFee: Number(r.monthly_fee),
          billingCycle: r.billing_cycle,
          durationMonths: Number(r.duration_months),
          features: Array.isArray(r.features) ? r.features : [],
          isActive: r.is_active !== false,
          createdAt: r.created_at
        };
      });
    } catch (err) {
      throw mapPgError(err);
    }
  },

  async updateGymPlan(
    ctx: VerifiedDbContext,
    gymId: string,
    planId: string,
    input: {
      name?: string;
      monthlyFee?: number;
      billingCycle?: string;
      durationMonths?: number;
      features?: string[];
      isActive?: boolean;
      actorEmail?: string;
      actorRole?: string;
      ipAddress?: string;
    }
  ) {
    const { userId } = assertGymContext(ctx, gymId);
    const allowedCycles = new Set(['monthly', 'quarterly', 'half_yearly', 'annual']);
    if (input.monthlyFee !== undefined && (!Number.isFinite(Number(input.monthlyFee)) || Number(input.monthlyFee) <= 0)) {
      throw new RepositoryValidationError('Plan fee must be greater than zero.');
    }
    if (input.billingCycle !== undefined && !allowedCycles.has(input.billingCycle)) {
      throw new RepositoryValidationError('Invalid billingCycle. Allowed: monthly, quarterly, half_yearly, annual.');
    }
    if (input.durationMonths !== undefined && (!Number.isFinite(Number(input.durationMonths)) || Number(input.durationMonths) < 1)) {
      throw new RepositoryValidationError('Duration months must be at least 1.');
    }

    try {
      return await withDbContext({ userId, gymId }, async (db) => {
        const existingRes = await db.query(
          `SELECT id, gym_id, name, monthly_fee, billing_cycle, duration_months, features, is_active
           FROM public.gym_plans
           WHERE id = $1 AND gym_id = $2
           FOR UPDATE`,
          [planId, gymId]
        );
        const oldPlan = existingRes.rows[0];
        if (!oldPlan) {
          throw new RepositoryNotFoundError(`Gym plan '${planId}' not found for gym '${gymId}'.`);
        }

        const nextName = input.name !== undefined ? input.name.trim() : oldPlan.name;
        const nextFee = input.monthlyFee !== undefined ? Number(input.monthlyFee) : Number(oldPlan.monthly_fee);
        const nextCycle = input.billingCycle !== undefined ? input.billingCycle : oldPlan.billing_cycle;
        const nextDuration = input.durationMonths !== undefined ? Math.round(Number(input.durationMonths)) : Number(oldPlan.duration_months);
        const nextFeatures = input.features !== undefined ? input.features : (Array.isArray(oldPlan.features) ? oldPlan.features : []);
        const nextActive = input.isActive !== undefined ? Boolean(input.isActive) : Boolean(oldPlan.is_active);

        const updRes = await db.query(
          `UPDATE public.gym_plans
           SET name = $3,
               monthly_fee = $4,
               billing_cycle = $5,
               duration_months = $6,
               features = $7::jsonb,
               is_active = $8
           WHERE id = $1 AND gym_id = $2
           RETURNING id, gym_id, name, monthly_fee, billing_cycle, duration_months, features, is_active, created_at`,
          [planId, gymId, nextName, nextFee, nextCycle, nextDuration, JSON.stringify(nextFeatures), nextActive]
        );
        const updated = updRes.rows[0];

        const oldFee = Number(oldPlan.monthly_fee);
        const priceChanged = oldFee !== nextFee;
        const changedAt = new Date().toISOString();
        await db.query(
          `INSERT INTO public.audit_logs (id, actor_id, actor_email, actor_role, action, target_type, target_id, details, ip_address)
           VALUES ($1, $2, $3, $4, $5, 'gym_plan', $6, $7, $8)`,
          [
            `aud-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
            userId,
            input.actorEmail || null,
            input.actorRole || 'gym_owner',
            priceChanged ? 'GYM_PLAN_PRICE_CHANGED' : 'GYM_PLAN_UPDATED',
            planId,
            priceChanged
              ? `Price changed by ${userId} at ${changedAt}: oldPrice=₹${oldFee}, newPrice=₹${nextFee}, plan='${updated.name}', gym='${gymId}'.`
              : `Updated gym plan '${updated.name}' (active=${nextActive}, cycle=${nextCycle}, duration=${nextDuration}m) for gym '${gymId}' at ${changedAt}.`,
            input.ipAddress || '127.0.0.1'
          ]
        );

        return {
          id: updated.id,
          gymId: updated.gym_id,
          name: updated.name,
          monthlyFee: Number(updated.monthly_fee),
          billingCycle: updated.billing_cycle,
          durationMonths: Number(updated.duration_months),
          features: Array.isArray(updated.features) ? updated.features : [],
          isActive: updated.is_active !== false,
          createdAt: updated.created_at
        };
      });
    } catch (err) {
      throw mapPgError(err);
    }
  },

  async listGymPayments(ctx: VerifiedDbContext, gymId: string, pagination?: PaginationParams) {
    const { userId } = assertGymContext(ctx, gymId);
    const { limit, offset } = normalizePagination(pagination);
    return withDbContext({ userId, gymId }, async (db) => {
      const res = await db.query(
        `SELECT gp.id, gp.gym_id, gp.member_id, gp.member_name, gp.amount, gp.payment_method,
                gp.receipt_number, gp.razorpay_payment_id, gp.invoice_id, gp.recorded_by, gp.notes, gp.paid_at,
                u.sh_id AS member_sh_id
         FROM public.gym_payments gp
         LEFT JOIN public.gym_members gm ON gm.id = gp.member_id AND gm.gym_id = gp.gym_id
         LEFT JOIN public.users u ON u.id = gm.user_id
         WHERE gp.gym_id = $1
         ORDER BY gp.paid_at DESC
         LIMIT $2 OFFSET $3`,
        [gymId, limit, offset]
      );
      return res.rows.map((p: any) => ({
        id: p.id,
        gymId: p.gym_id,
        memberId: p.member_id,
        memberName: p.member_name,
        shId: p.member_sh_id || null,
        amount: Number(p.amount),
        paymentMethod: p.payment_method,
        receiptNumber: p.receipt_number,
        razorpayPaymentId: p.razorpay_payment_id || null,
        invoiceId: p.invoice_id || null,
        notes: p.notes || null,
        status: 'success',
        paidAt: p.paid_at
      }));
    });
  },

  async getGymPaymentManagementOverview(ctx: VerifiedDbContext, gymId: string) {
    const { userId } = assertGymContext(ctx, gymId);
    return withDbContext({ userId, gymId }, async (db) => {
      const [plansRes, payRes, invRes, failedSaasRes] = await Promise.all([
        db.query(
          `SELECT id, gym_id, name, monthly_fee, billing_cycle, duration_months, features, is_active, created_at
           FROM public.gym_plans WHERE gym_id = $1 ORDER BY monthly_fee ASC`,
          [gymId]
        ),
        db.query(
          `SELECT gp.id, gp.gym_id, gp.member_id, gp.member_name, gp.amount, gp.payment_method,
                  gp.receipt_number, gp.razorpay_payment_id, gp.invoice_id, gp.notes, gp.paid_at,
                  u.sh_id AS member_sh_id
           FROM public.gym_payments gp
           LEFT JOIN public.gym_members gm ON gm.id = gp.member_id AND gm.gym_id = gp.gym_id
           LEFT JOIN public.users u ON u.id = gm.user_id
           WHERE gp.gym_id = $1
           ORDER BY gp.paid_at DESC
           LIMIT 200`,
          [gymId]
        ),
        db.query(
          `SELECT id, status, amount, paid_amount FROM public.gym_invoices WHERE gym_id = $1`,
          [gymId]
        ),
        db.query(
          `SELECT id, user_id, user_email, razorpay_order_id, razorpay_payment_id, amount_inr, plan_name, status, created_at
           FROM public.payments WHERE gym_id = $1 AND status = 'failed' ORDER BY created_at DESC LIMIT 50`,
          [gymId]
        )
      ]);

      const now = new Date();
      const monthStart = new Date(now.getFullYear(), now.getMonth(), 1);
      const transactions = payRes.rows.map((p: any) => ({
        id: p.id,
        gymId: p.gym_id,
        memberId: p.member_id,
        memberName: p.member_name,
        shId: p.member_sh_id || null,
        amount: Number(p.amount),
        paymentMethod: p.payment_method,
        receiptNumber: p.receipt_number,
        razorpayPaymentId: p.razorpay_payment_id || null,
        invoiceId: p.invoice_id || null,
        notes: p.notes || null,
        status: 'success' as const,
        paidAt: p.paid_at
      }));

      const failedTx = failedSaasRes.rows.map((p: any) => ({
        id: p.id,
        gymId,
        memberId: p.user_id,
        memberName: p.user_email,
        shId: null,
        amount: Number(p.amount_inr),
        paymentMethod: 'online',
        receiptNumber: p.razorpay_order_id,
        razorpayPaymentId: p.razorpay_payment_id || null,
        invoiceId: null,
        notes: p.plan_name,
        status: 'failed' as const,
        paidAt: p.created_at
      }));

      const totalRevenue = transactions.reduce((sum, t) => sum + t.amount, 0);
      const monthlyRevenue = transactions
        .filter((t) => new Date(t.paidAt) >= monthStart)
        .reduce((sum, t) => sum + t.amount, 0);
      const pendingInvoices = invRes.rows.filter((i: any) => ['pending', 'unpaid', 'partial', 'overdue'].includes(i.status));
      const pendingAmount = pendingInvoices.reduce((sum: number, i: any) => sum + Math.max(0, Number(i.amount) - Number(i.paid_amount || 0)), 0);

      return {
        overview: {
          totalRevenue,
          monthlyRevenue,
          successfulPayments: transactions.length,
          failedPayments: failedTx.length,
          pendingPayments: pendingInvoices.length,
          pendingAmount
        },
        plans: plansRes.rows.map((r: any) => ({
          id: r.id,
          gymId: r.gym_id,
          name: r.name,
          monthlyFee: Number(r.monthly_fee),
          billingCycle: r.billing_cycle,
          durationMonths: Number(r.duration_months),
          features: Array.isArray(r.features) ? r.features : [],
          isActive: r.is_active !== false,
          createdAt: r.created_at
        })),
        transactions: [...transactions, ...failedTx].sort(
          (a, b) => new Date(b.paidAt).getTime() - new Date(a.paidAt).getTime()
        )
      };
    });
  },

  async updateGymPaymentSettings(
    ctx: VerifiedDbContext,
    gymId: string,
    settings: {
      autoRenewalReminderDays: number;
      allowOnlineRazorpay: boolean;
      gracePeriodDays: number;
      updatedAt: string;
      updatedBy: string;
    },
    actor?: { email?: string; role?: string; ipAddress?: string }
  ) {
    const { userId } = assertGymContext(ctx, gymId);
    try {
      return await withDbContext({ userId, gymId }, async (db) => {
        const res = await db.query(
          `UPDATE public.gyms
           SET branding_json = jsonb_set(COALESCE(branding_json, '{}'::jsonb), '{paymentSettings}', $2::jsonb, true),
               updated_at = NOW()
           WHERE id = $1
           RETURNING id`,
          [gymId, JSON.stringify(settings)]
        );
        if (res.rowCount === 0) {
          throw new RepositoryNotFoundError(`Gym '${gymId}' not found.`);
        }
        await db.query(
          `INSERT INTO public.audit_logs (id, actor_id, actor_email, actor_role, action, target_type, target_id, details, ip_address)
           VALUES ($1, $2, $3, $4, 'GYM_PAYMENT_SETTINGS_UPDATED', 'gym', $5, $6, $7)`,
          [
            `aud-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
            userId,
            actor?.email || null,
            actor?.role || 'gym_owner',
            gymId,
            `Updated gym payment/renewal settings (reminder=${settings.autoRenewalReminderDays}d, grace=${settings.gracePeriodDays}d, online=${settings.allowOnlineRazorpay}).`,
            actor?.ipAddress || '127.0.0.1'
          ]
        );
        return settings;
      });
    } catch (err) {
      throw mapPgError(err);
    }
  },

  async getGymEntitlement(ctx: VerifiedDbContext, gymId: string) {
    const { userId } = assertGymContext(ctx, gymId);
    return withDbContext({ userId, gymId }, async (db) => {
      const res = await db.query(
        `SELECT * FROM public.gym_entitlements WHERE gym_id = $1 LIMIT 1`,
        [gymId]
      );
      return res.rows[0] || null;
    });
  },

  async listGymInvoices(ctx: VerifiedDbContext, gymId: string, pagination?: PaginationParams) {
    const { userId } = assertGymContext(ctx, gymId);
    const { limit, offset } = normalizePagination(pagination);
    return withDbContext({ userId, gymId }, async (db) => {
      const res = await db.query(
        `SELECT * FROM public.gym_invoices
         WHERE gym_id = $1
         ORDER BY generated_at DESC
         LIMIT $2 OFFSET $3`,
        [gymId, limit, offset]
      );
      return res.rows;
    });
  },

  async createGymInvoice(
    ctx: VerifiedDbContext,
    gymId: string,
    input: {
      id: string;
      memberId?: string;
      memberName: string;
      memberEmail?: string;
      amount: number;
      billingMonth: string;
      dueDate: string;
      receiptNumber?: string;
      items?: unknown[];
    }
  ) {
    const { userId } = assertGymContext(ctx, gymId);
    try {
      return await withDbContext({ userId, gymId }, async (db) => {
        const res = await db.query(
          `INSERT INTO public.gym_invoices (
             id, gym_id, member_id, member_name, member_email, amount,
             paid_amount, billing_month, due_date, status, receipt_number, items
           ) VALUES ($1, $2, $3, $4, $5, $6, 0.00, $7, $8::date, 'pending', $9, $10::jsonb)
           RETURNING *`,
          [
            input.id,
            gymId,
            input.memberId ?? null,
            input.memberName,
            input.memberEmail ?? null,
            input.amount,
            input.billingMonth,
            input.dueDate,
            input.receiptNumber ?? null,
            JSON.stringify(input.items ?? [])
          ]
        );
        return res.rows[0];
      });
    } catch (err) {
      throw mapPgError(err);
    }
  },

  /**
   * Transactionally records a gym payment and reconciles the target invoice's
   * `paid_amount` and `status` (`partial` vs `paid`) under row locking (`FOR UPDATE`).
   */
  async recordGymPayment(
    ctx: VerifiedDbContext,
    gymId: string,
    input: {
      id: string;
      memberId?: string;
      memberName: string;
      amount: number;
      paymentMethod: 'cash' | 'upi' | 'card' | 'bank_transfer' | 'online';
      receiptNumber: string;
      invoiceId?: string;
      notes?: string;
    }
  ) {
    const { userId } = assertGymContext(ctx, gymId);
    if (!Number.isFinite(input.amount) || input.amount <= 0) {
      throw new RepositoryValidationError('Payment amount must be a positive number.');
    }

    try {
      return await withDbContext({ userId, gymId }, async (db) => {
        if (input.invoiceId) {
          const invRes = await db.query<{ amount: string; paid_amount: string }>(
            `SELECT amount, paid_amount FROM public.gym_invoices
             WHERE id = $1 AND gym_id = $2
             FOR UPDATE`,
            [input.invoiceId, gymId]
          );
          const inv = invRes.rows[0];
          if (!inv) {
            throw new RepositoryNotFoundError(`Invoice '${input.invoiceId}' not found in gym '${gymId}'.`);
          }

          const totalAmount = Number(inv.amount);
          const currentPaid = Number(inv.paid_amount);
          const outstanding = Math.max(0, totalAmount - currentPaid);
          if (input.amount > outstanding) {
            throw new RepositoryValidationError(
              `Payment amount (${input.amount}) exceeds outstanding invoice balance (${outstanding}).`
            );
          }

          const newPaid = currentPaid + Number(input.amount);
          const newStatus = newPaid >= totalAmount ? 'paid' : 'partial';

          await db.query(
            `UPDATE public.gym_invoices
             SET paid_amount = $3, status = $4, updated_at = NOW()
             WHERE id = $1 AND gym_id = $2`,
            [input.invoiceId, gymId, newPaid, newStatus]
          );
        }

        const payRes = await db.query(
          `INSERT INTO public.gym_payments (
             id, gym_id, member_id, member_name, amount, payment_method,
             receipt_number, invoice_id, recorded_by, notes
           ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
           RETURNING *`,
          [
            input.id,
            gymId,
            input.memberId ?? null,
            input.memberName,
            input.amount,
            input.paymentMethod,
            input.receiptNumber,
            input.invoiceId ?? null,
            userId,
            input.notes ?? null
          ]
        );
        if (payRes.rows[0]) {
          await outboxRepository.insertOutboxEvent(db, {
            idempotencyKey: `payment-captured-${input.id}`,
            eventType: 'billing.payment_captured',
            aggregateType: 'gym_payment',
            aggregateId: input.id,
            payload: {
              paymentId: input.id,
              gymId,
              memberId: input.memberId ?? null,
              memberName: input.memberName,
              amount: input.amount,
              paymentMethod: input.paymentMethod,
              receiptNumber: input.receiptNumber,
              invoiceId: input.invoiceId ?? null
            },
            gymId,
            userId
          });
        }
        return payRes.rows[0];
      });
    } catch (err) {
      throw mapPgError(err);
    }
  },

  /**
   * Idempotent SaaS payment creation keyed on `razorpay_order_id`.
   */
  async createSaasPaymentOrder(
    ctx: VerifiedDbContext,
    input: {
      id: string;
      userEmail: string;
      razorpayOrderId: string;
      amountInr: number;
      currency?: string;
      planId: string;
      planName?: string;
      discountApplied?: boolean;
      gymId?: string | null;
    }
  ) {
    const userId = assertUserContext(ctx);
    const planId = input.planId?.trim();
    if (!planId) {
      throw new RepositoryValidationError('Subscription planId is required for SaaS payment order.');
    }
    if (!Number.isFinite(input.amountInr) || input.amountInr <= 0) {
      throw new RepositoryValidationError('SaaS payment order amount must be positive.');
    }
    const currency = (input.currency || 'INR').toUpperCase();
    if (currency !== 'INR') {
      throw new RepositoryValidationError(`Unsupported currency '${currency}'.`);
    }

    try {
      return await withDbContext({ userId, gymId: input.gymId ?? null }, async (db) => {
        const planRes = await db.query<{ id: string; name: string; is_active?: boolean }>(
          `SELECT id, name, is_active
           FROM public.subscription_plans
           WHERE id = $1
           LIMIT 1`,
          [planId]
        );
        const plan = planRes.rows[0];
        if (!plan) {
          throw new RepositoryNotFoundError(`Subscription plan '${planId}' not found.`);
        }
        if (plan.is_active === false) {
          throw new RepositoryValidationError(`Subscription plan '${planId}' is inactive.`);
        }
        const resolvedPlanName = input.planName || plan.name;

        const res = await db.query(
          `INSERT INTO public.payments (
             id, user_id, gym_id, user_email, razorpay_order_id, amount_inr, currency,
             plan_id, plan_name, status, discount_applied
           ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'created', $10)
           ON CONFLICT (razorpay_order_id) DO NOTHING
           RETURNING *`,
          [
            input.id,
            userId,
            input.gymId ?? null,
            input.userEmail.toLowerCase(),
            input.razorpayOrderId,
            input.amountInr,
            currency,
            plan.id,
            resolvedPlanName,
            Boolean(input.discountApplied)
          ]
        );
        if (res.rows[0]) return { payment: res.rows[0], created: true };

        const existing = await db.query(
          `SELECT * FROM public.payments WHERE razorpay_order_id = $1 LIMIT 1`,
          [input.razorpayOrderId]
        );
        const row = existing.rows[0];
        if (!row || row.user_id !== userId) {
          throw new RepositoryConflictError(`Conflicting SaaS payment order '${input.razorpayOrderId}'.`);
        }
        if (
          Number(row.amount_inr) !== Number(input.amountInr) ||
          row.plan_name !== resolvedPlanName ||
          row.plan_id !== plan.id
        ) {
          throw new RepositoryConflictError(`Conflicting parameters for SaaS payment order '${input.razorpayOrderId}'.`);
        }
        return { payment: row, created: false };
      });
    } catch (err) {
      throw mapPgError(err);
    }
  },

  /**
   * Resolves a subscription plan + optional gym collaboration discount in PostgreSQL
   * and persists the pending `public.payments` order atomically.
   */
  async createSaasOrderForPlan(
    ctx: VerifiedDbContext,
    input: {
      id?: string;
      planId: string;
      userEmail: string;
      razorpayOrderId: string;
      gymDiscountCode?: string;
      gymId?: string | null;
    }
  ) {
    const userId = assertUserContext(ctx);
    const resolvedGymContext = input.gymId ?? ctx.gymId ?? null;
    if (ctx.gymId && input.gymId && ctx.gymId !== input.gymId) {
      throw new RepositoryAuthorizationError('Cross-gym SaaS order creation rejected.');
    }

    try {
      return await withDbContext({ userId, gymId: resolvedGymContext }, async (db) => {
        const planRes = await db.query<{ id: string; name: string; price_inr: string }>(
          `SELECT id, name, price_inr
           FROM public.subscription_plans
           WHERE id = $1 AND is_active = TRUE
           LIMIT 1`,
          [input.planId]
        );
        const plan = planRes.rows[0];
        if (!plan) {
          throw new RepositoryNotFoundError(`Plan '${input.planId}' not found.`);
        }

        let finalAmount = Number(plan.price_inr);
        let discountApplied = false;
        let resolvedGymId: string | null = resolvedGymContext;

        if (input.gymDiscountCode && input.gymDiscountCode.trim().length > 0) {
          const gymRes = await db.query<{ id: string }>(
            `SELECT id FROM public.gyms
             WHERE UPPER(join_code) = UPPER(TRIM($1)) AND status = 'approved'
             LIMIT 1`,
            [input.gymDiscountCode]
          );
          if (gymRes.rows[0]) {
            if (resolvedGymId && resolvedGymId !== gymRes.rows[0].id) {
              throw new RepositoryAuthorizationError('Gym collaboration code does not match target gym.');
            }
            finalAmount = Math.round(finalAmount * 0.5);
            discountApplied = true;
            resolvedGymId = gymRes.rows[0].id;
          }
        }

        const paymentId = input.id || `pay-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`;
        const insertRes = await db.query(
          `INSERT INTO public.payments (
             id, user_id, gym_id, user_email, razorpay_order_id, amount_inr, currency,
             plan_id, plan_name, status, discount_applied
           ) VALUES ($1, $2, $3, $4, $5, $6, 'INR', $7, $8, 'created', $9)
           ON CONFLICT (razorpay_order_id) DO NOTHING
           RETURNING *`,
          [
            paymentId,
            userId,
            resolvedGymId,
            input.userEmail.toLowerCase(),
            input.razorpayOrderId,
            finalAmount,
            plan.id,
            plan.name,
            discountApplied
          ]
        );
        if (insertRes.rows[0]) {
          return { payment: insertRes.rows[0], created: true };
        }

        const existing = await db.query(
          `SELECT * FROM public.payments WHERE razorpay_order_id = $1 LIMIT 1`,
          [input.razorpayOrderId]
        );
        const row = existing.rows[0];
        if (!row || row.user_id !== userId) {
          throw new RepositoryConflictError(`Conflicting SaaS payment order '${input.razorpayOrderId}'.`);
        }
        if (row.plan_id && row.plan_id !== plan.id) {
          throw new RepositoryConflictError(`Conflicting plan for SaaS payment order '${input.razorpayOrderId}'.`);
        }
        return { payment: row, created: false };
      });
    } catch (err) {
      throw mapPgError(err);
    }
  },

  /**
   * Idempotent payment webhook ingestion using `app.claim_webhook_event` (`SECURITY DEFINER`).
   * Works safely for unauthenticated webhook requests without weakening RLS on `public.webhook_events`.
   */
  async recordWebhookEventIdempotent(
    ctx: VerifiedDbContext,
    input: { id: string; provider: string; eventType: string; payload: unknown }
  ) {
    const id = input.id?.trim();
    const provider = input.provider?.trim().toLowerCase();
    const eventType = input.eventType?.trim();
    if (!id || !eventType) {
      throw new RepositoryValidationError('Webhook event id and eventType are required.');
    }
    if (provider !== 'razorpay') {
      throw new RepositoryValidationError(`Unsupported webhook provider '${input.provider}'.`);
    }
    if (!input.payload || typeof input.payload !== 'object' || Array.isArray(input.payload)) {
      throw new RepositoryValidationError('Webhook payload must be a JSON object.');
    }

    const userId = ctx.userId ?? null;
    try {
      return await withDbContext({ userId, gymId: null }, async (db) => {
        const res = await db.query<{ inserted: boolean; event: unknown }>(
          `SELECT inserted, row_to_json(event_row) AS event
           FROM app.claim_webhook_event($1, $2, $3, 'created', $4::jsonb)`,
          [id, provider, eventType, JSON.stringify(input.payload)]
        );
        const row = res.rows[0];
        return {
          inserted: Boolean(row?.inserted),
          event: row?.inserted ? (row.event ?? null) : null
        };
      });
    } catch (err) {
      throw mapPgError(err);
    }
  },

  /**
   * Claims a payment webhook event and applies its financial effects inside a single
   * atomic transaction. Duplicate deliveries are safely ignored without crediting
   * invoices or activating subscriptions twice; failed/non-captured events never activate.
   */
  async processPaymentWebhookAtomically(
    ctx: VerifiedDbContext,
    input: {
      eventId: string;
      provider: string;
      eventType: string;
      paymentStatus: 'captured' | 'paid' | 'failed' | 'refunded';
      amount: number;
      currency: string;
      razorpayOrderId?: string;
      razorpayPaymentId?: string;
      claimedUserId?: string;
      gymId?: string;
      invoiceId?: string;
      paymentRecordId?: string;
      memberId?: string;
      memberName?: string;
      receiptNumber?: string;
      payload: unknown;
    }
  ) {
    if (!input.eventId?.trim() || !input.eventType?.trim()) {
      throw new RepositoryValidationError('Webhook eventId and eventType are required.');
    }
    if (input.provider?.trim().toLowerCase() !== 'razorpay') {
      throw new RepositoryValidationError(`Unsupported webhook provider '${input.provider}'.`);
    }
    if (!input.payload || typeof input.payload !== 'object' || Array.isArray(input.payload)) {
      throw new RepositoryValidationError('Webhook payload must be a JSON object.');
    }
    if (!Number.isFinite(input.amount) || input.amount <= 0) {
      throw new RepositoryValidationError('Webhook payment amount must be positive.');
    }
    if (input.currency.toUpperCase() !== 'INR') {
      throw new RepositoryValidationError(`Unsupported webhook currency '${input.currency}'.`);
    }
    if (input.razorpayOrderId && (!input.razorpayPaymentId || input.razorpayPaymentId.trim().length === 0)) {
      throw new RepositoryValidationError('Missing razorpayPaymentId for SaaS order settlement.');
    }
    if (ctx.gymId && input.gymId && ctx.gymId !== input.gymId) {
      throw new RepositoryAuthorizationError('Cross-gym webhook payment attempt rejected.');
    }

    try {
      return await withDbContext({ userId: ctx.userId ?? null, gymId: input.gymId ?? null }, async (db) => {
        // 1. Atomically claim webhook event via SECURITY DEFINER helper (PK uniqueness)
        const claimRes = await db.query<{ inserted: boolean; event: unknown }>(
          `SELECT inserted, row_to_json(event_row) AS event
           FROM app.claim_webhook_event($1, $2, $3, 'processing', $4::jsonb)`,
          [input.eventId, input.provider, input.eventType, JSON.stringify(input.payload)]
        );

        if (!claimRes.rows[0]?.inserted) {
          return { duplicate: true, processed: false, subscriptionActivated: false, status: 'duplicate_ignored' };
        }

        // 2. Failed or non-captured events must never activate subscriptions or credit invoices
        if (input.paymentStatus !== 'captured' && input.paymentStatus !== 'paid') {
          await db.query(
            `SELECT app.update_webhook_event_status($1, 'ignored')`,
            [input.eventId]
          );
          return { duplicate: false, processed: false, subscriptionActivated: false, status: 'ignored' };
        }

        // 3. Reconcile gym invoice under FOR UPDATE lock if invoiceId provided
        if (input.gymId && input.invoiceId) {
          const gymRazorpayPaymentId = input.razorpayPaymentId?.trim();
          if (!gymRazorpayPaymentId) {
            throw new RepositoryValidationError('Missing razorpayPaymentId for gym invoice webhook settlement.');
          }
          const invRes = await db.query<{ amount: string; paid_amount: string }>(
            `SELECT amount, paid_amount FROM public.gym_invoices
             WHERE id = $1 AND gym_id = $2
             FOR UPDATE`,
            [input.invoiceId, input.gymId]
          );
          const inv = invRes.rows[0];
          if (!inv) {
            throw new RepositoryNotFoundError(`Invoice '${input.invoiceId}' not found.`);
          }

          const total = Number(inv.amount);
          const paid = Number(inv.paid_amount);
          if (input.amount > Math.max(0, total - paid)) {
            throw new RepositoryValidationError('Webhook payment amount exceeds outstanding invoice balance.');
          }

          const newPaid = paid + input.amount;
          const newStatus = newPaid >= total ? 'paid' : 'partial';

          await db.query(
            `UPDATE public.gym_invoices SET paid_amount = $3, status = $4, updated_at = NOW()
             WHERE id = $1 AND gym_id = $2`,
            [input.invoiceId, input.gymId, newPaid, newStatus]
          );

          await db.query(
            `INSERT INTO public.gym_payments (
               id, gym_id, member_id, member_name, amount, payment_method,
               receipt_number, invoice_id, recorded_by, razorpay_payment_id
             ) VALUES ($1, $2, $3, $4, $5, 'online', $6, $7, $8, $9)`,
            [
              input.paymentRecordId || `gpay-${input.eventId}`,
              input.gymId,
              input.memberId ?? null,
              input.memberName || 'Online Member',
              input.amount,
              input.receiptNumber || `RCP-${input.eventId}`,
              input.invoiceId,
              ctx.userId ?? null,
              gymRazorpayPaymentId
            ]
          );

          await outboxRepository.insertSystemOutboxEvent(db, {
            idempotencyKey: `webhook-pay-captured-${input.eventId}`,
            eventType: 'billing.payment_captured',
            aggregateType: 'gym_payment',
            aggregateId: input.paymentRecordId || `gpay-${input.eventId}`,
            payload: {
              eventId: input.eventId,
              gymId: input.gymId,
              invoiceId: input.invoiceId,
              razorpayPaymentId: gymRazorpayPaymentId,
              amount: input.amount,
              paymentMethod: 'online',
              receiptNumber: input.receiptNumber || `RCP-${input.eventId}`
            },
            gymId: input.gymId,
            userId: ctx.userId ?? null
          });
        }

        // 4. Activate SaaS payment if razorpayOrderId provided using stored order ownership
        let subscriptionActivated = false;
        let resolvedOwnerUserId: string | null = null;
        let resolvedOrderGymId: string | null = input.gymId ?? null;
        if (input.razorpayOrderId) {
          const settleRes = await db.query<{
            found: boolean;
            activated: boolean;
            already_processed: boolean;
            resolved_user_id: string | null;
            resolved_gym_id: string | null;
            payment_id: string | null;
            mismatch_reason: string | null;
          }>(
            `SELECT found, activated, already_processed, resolved_user_id, resolved_gym_id, payment_id, mismatch_reason
             FROM app.settle_saas_payment_from_webhook($1, $2, $3, $4, $5, $6)`,
            [
              input.razorpayOrderId,
              input.razorpayPaymentId ?? null,
              input.amount,
              input.currency.toUpperCase(),
              input.claimedUserId ?? null,
              input.gymId ?? null
            ]
          );
          const settled = settleRes.rows[0];
          if (!settled || !settled.found) {
            const reason = settled?.mismatch_reason || `Payment order '${input.razorpayOrderId}' not found.`;
            if (reason.toLowerCase().includes('unknown')) {
              throw new RepositoryNotFoundError(reason);
            }
            throw new RepositoryValidationError(reason);
          }
          if (settled.mismatch_reason) {
            throw new RepositoryValidationError(settled.mismatch_reason);
          }
          if (!settled.resolved_user_id) {
            throw new RepositoryValidationError(`Stored payment order '${input.razorpayOrderId}' is missing owner user_id.`);
          }
          resolvedOwnerUserId = settled.resolved_user_id;
          resolvedOrderGymId = settled.resolved_gym_id ?? null;

          if (!settled.payment_id) {
            throw new RepositoryValidationError(
              `Settled SaaS payment '${input.razorpayOrderId}' is missing its internal payment id.`
            );
          }

             // Activate the tier even when the payment was already settled.
             // This also repairs previous successful payments whose tier was not activated.
          const activationRes = await db.query<{ activated_tier: string }>(
            `SELECT app.billing_activate_subscription_tier_from_webhook($1, $2, $3)
            AS activated_tier`,
           [
             settled.payment_id,
             resolvedOwnerUserId,
             resolvedOrderGymId
           ]
          );

          const activatedTier = activationRes.rows[0]?.activated_tier;

          if (!activatedTier) {
            throw new RepositoryValidationError(
             'Subscription tier activation did not return a tier.'
            );
         }

          if (settled.activated) {
            subscriptionActivated = true;

            await outboxRepository.insertSystemOutboxEvent(db, {
             idempotencyKey: `sub-activated-${settled.payment_id}`,
             eventType: 'billing.subscription_activated',
             aggregateType: 'subscription',
             aggregateId: input.razorpayOrderId,
             payload: {
              eventId: input.eventId,
              razorpayOrderId: input.razorpayOrderId,
              paymentId: settled.payment_id,
              subscriptionTier: activatedTier,
              amount: input.amount,
              currency: input.currency
             },
              gymId: resolvedOrderGymId,
              userId: resolvedOwnerUserId
            });
          }
        }

        await db.query(
          `SELECT app.update_webhook_event_status($1, 'processed')`,
          [input.eventId]
        );

        return {
          duplicate: false,
          processed: true,
          subscriptionActivated,
          status: 'processed'
        };
      });
    } catch (err) {
      throw mapPgError(err);
    }
  },

  async listOwnPayments(ctx: VerifiedDbContext, pagination?: PaginationParams) {
    const userId = assertUserContext(ctx);
    const { limit, offset } = normalizePagination(pagination);
    return withDbContext({ userId, gymId: null }, async (db) => {
      const res = await db.query(
        `SELECT id, user_id, gym_id, user_email, razorpay_order_id, razorpay_payment_id,
                amount_inr, currency, plan_id, plan_name, status, discount_applied, created_at, updated_at
         FROM public.payments
         WHERE user_id = $1
         ORDER BY created_at DESC
         LIMIT $2 OFFSET $3`,
        [userId, limit, offset]
      );
      return res.rows.map((p: any) => ({
        id: p.id,
        userId: p.user_id,
        gymId: p.gym_id,
        userEmail: p.user_email,
        razorpayOrderId: p.razorpay_order_id,
        razorpayPaymentId: p.razorpay_payment_id,
        amountInr: Number(p.amount_inr),
        currency: p.currency,
        planId: p.plan_id ?? null,
        planName: p.plan_name,
        status: p.status,
        discountApplied: Boolean(p.discount_applied),
        date: p.created_at,
        createdAt: p.created_at,
        updatedAt: p.updated_at
      }));
    });
  },

  async getOwnSubscriptionSummary(ctx: VerifiedDbContext) {
    const userId = assertUserContext(ctx);
    return withDbContext({ userId, gymId: null }, async (db) => {
      const profileRes = await db.query<{ subscription_tier: string }>(
        `SELECT subscription_tier FROM public.user_profiles WHERE user_id = $1 LIMIT 1`,
        [userId]
      );
      const tier = profileRes.rows[0]?.subscription_tier || 'free';

      const plansRes = await db.query<{
        id: string;
        name: string;
        price_inr: string | number;
        billing_cycle: string;
        features: string[];
      }>(
        `SELECT id, name, price_inr, billing_cycle, features
         FROM public.subscription_plans
         WHERE is_active = TRUE
         ORDER BY price_inr ASC`
      );

      const matchingPlan = plansRes.rows.find((p) =>
        (tier === 'annual' && (p.id.includes('annual') || p.billing_cycle === 'annual')) ||
        (tier === 'quarterly' && (p.id.includes('quarterly') || p.billing_cycle === 'quarterly')) ||
        (tier === 'monthly' && (p.id.includes('monthly') || p.billing_cycle === 'monthly')) ||
        (tier === 'gym_collab' && p.id.includes('collab'))
      );

      return {
        subscriptionTier: tier,
        status: tier === 'free' ? 'free' : 'active',
        planName: matchingPlan ? matchingPlan.name : (tier === 'free' ? 'Starter Free Tier' : 'Active Plan'),
        billingCycle: matchingPlan ? matchingPlan.billing_cycle : 'none',
        priceInr: matchingPlan ? Number(matchingPlan.price_inr) : 0,
        startedAt: null,
        expiresAt: null,
        daysRemaining: 0,
        features: matchingPlan && Array.isArray(matchingPlan.features) ? matchingPlan.features : [
          'Core Workouts & Exercise Library',
          'Basic Nutrition Logging',
          'Community Leaderboard Access'
        ]
      };
    });
  },

  async verifyGymDiscountCode(ctx: VerifiedDbContext, code: string) {
    const userId = assertUserContext(ctx);
    const trimmed = code?.trim();
    if (!trimmed) return null;
    return withDbContext({ userId, gymId: null }, async (db) => {
      const res = await db.query<{ id: string; name: string }>(
        `SELECT id, name FROM public.gyms
         WHERE UPPER(join_code) = UPPER(TRIM($1)) AND status = 'approved'
         LIMIT 1`,
        [trimmed]
      );
      return res.rows[0] || null;
    });
  },

  async verifyAndSettleSaasPayment(
    ctx: VerifiedDbContext,
    input: {
      razorpayOrderId: string;
      razorpayPaymentId: string;
      planId: string;
      userEmail: string;
      userRole: string;
      ipAddress?: string;
    }
  ) {
    const userId = assertUserContext(ctx);
    try {
      return await withDbContext({ userId, gymId: null }, async (db) => {
        const planRes = await db.query<{ id: string; name: string; billing_cycle: string }>(
          `SELECT id, name, billing_cycle
           FROM public.subscription_plans
           WHERE id = $1 AND is_active = TRUE
           LIMIT 1`,
          [input.planId]
        );
        const plan = planRes.rows[0];
        if (!plan) {
          throw new RepositoryNotFoundError('Invalid subscription plan.');
        }

        const orderRes = await db.query<{
          id: string;
          user_id: string;
          gym_id: string | null;
          razorpay_order_id: string;
          razorpay_payment_id: string | null;
          amount_inr: string | number;
          currency: string;
          plan_id: string | null;
          plan_name: string;
          status: string;
          discount_applied: boolean;
        }>(
          `SELECT id, user_id, gym_id, razorpay_order_id, razorpay_payment_id,
                  amount_inr, currency, plan_id, plan_name, status, discount_applied
           FROM public.payments
           WHERE razorpay_order_id = $1
           FOR UPDATE`,
          [input.razorpayOrderId]
        );
        const payment = orderRes.rows[0];
        if (!payment) {
          throw new RepositoryNotFoundError(`Payment order '${input.razorpayOrderId}' not found.`);
        }
        if (payment.user_id !== userId) {
          throw new RepositoryAuthorizationError('Forbidden: You do not own this payment order.');
        }
        if (payment.status === 'success') {
          throw new RepositoryConflictError('Duplicate payment detected. This transaction has already been verified and processed.');
        }
        if (payment.status !== 'created' && payment.status !== 'captured') {
          throw new RepositoryConflictError(`Cannot verify payment in status '${payment.status}'.`);
        }
        if (!payment.plan_id) {
          throw new RepositoryAuthorizationError('Payment order is missing an authoritative plan_id and cannot activate a subscription.');
        }
        if (payment.plan_id !== plan.id) {
          throw new RepositoryAuthorizationError('Requested subscription plan does not match payment order.');
        }

        const updatedTier = resolveSubscriptionTierFromPlan(plan.id, plan.billing_cycle);
        if (!updatedTier) {
          throw new RepositoryValidationError('Unsupported or unknown subscription plan.');
        }

        const dupPaymentRes = await db.query<{ id: string }>(
          `SELECT id FROM public.payments
           WHERE razorpay_payment_id = $1 AND status = 'success'
           LIMIT 1`,
          [input.razorpayPaymentId]
        );
        if (dupPaymentRes.rows[0]) {
          throw new RepositoryConflictError('Duplicate payment detected. This transaction has already been verified and processed.');
        }

        const settleRes = await db.query<{
          found: boolean;
          activated: boolean;
          already_processed: boolean;
          resolved_user_id: string | null;
          resolved_gym_id: string | null;
          payment_id: string | null;
          mismatch_reason: string | null;
        }>(
          `SELECT found, activated, already_processed, resolved_user_id, resolved_gym_id, payment_id, mismatch_reason
           FROM app.settle_saas_payment_from_webhook($1, $2, $3, $4, $5, $6)`,
          [
            input.razorpayOrderId,
            input.razorpayPaymentId,
            Number(payment.amount_inr),
            String(payment.currency || 'INR').toUpperCase(),
            userId,
            payment.gym_id ?? null
          ]
        );
        const settled = settleRes.rows[0];
        if (!settled || !settled.found) {
          throw new RepositoryNotFoundError(settled?.mismatch_reason || `Payment order '${input.razorpayOrderId}' not found.`);
        }
        if (settled.mismatch_reason) {
          throw new RepositoryValidationError(settled.mismatch_reason);
        }
        if (settled.already_processed && !settled.activated) {
          throw new RepositoryConflictError('Duplicate payment detected. This transaction has already been verified and processed.');
        }

        const updatedRes = await db.query(
          `SELECT id, user_id, gym_id, user_email, razorpay_order_id, razorpay_payment_id,
                  amount_inr, currency, plan_id, plan_name, status, discount_applied, created_at, updated_at
           FROM public.payments
           WHERE id = $1
           LIMIT 1`,
          [payment.id]
        );
        const updated = updatedRes.rows[0];

        await db.query(
          `SELECT app.billing_activate_own_subscription_tier($1, $2)`,
          [updated.id, updatedTier]
        );

        await db.query(
          `INSERT INTO public.notifications (id, user_id, title, message, type, read, created_at)
           VALUES ($1, $2, $3, $4, 'payment', FALSE, NOW())`,
          [
            `notif-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
            userId,
            'Payment Confirmed',
            `Your ${plan.name} subscription payment is verified. Receipt #${updated.id}.`
          ]
        );

        await db.query(
          `INSERT INTO public.audit_logs (
             id, actor_id, actor_email, actor_role, action, target_type, target_id, details, ip_address, timestamp
           ) VALUES ($1, $2, $3, $4, 'SUBSCRIPTION_PURCHASE', 'subscription', $5, $6, $7, NOW())`,
          [
            `audit-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
            userId,
            input.userEmail,
            input.userRole,
            plan.id,
            `Verified ${plan.name} for INR ${Number(updated.amount_inr)}. Ref: ${input.razorpayPaymentId}`,
            input.ipAddress || '127.0.0.1'
          ]
        );

        return {
          payment: {
            id: updated.id,
            userId: updated.user_id,
            gymId: updated.gym_id,
            userEmail: updated.user_email,
            razorpayOrderId: updated.razorpay_order_id,
            razorpayPaymentId: updated.razorpay_payment_id,
            amountInr: Number(updated.amount_inr),
            currency: updated.currency,
            planId: updated.plan_id ?? null,
            planName: updated.plan_name,
            status: updated.status,
            discountApplied: Boolean(updated.discount_applied),
            createdAt: updated.created_at,
            updatedAt: updated.updated_at
          },
          updatedTier
        };
      });
    } catch (err) {
      throw mapPgError(err);
    }
  }
};
