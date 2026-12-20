// server/src/db/repositories/saasCheckoutRepository.ts
import { withDbContext, VerifiedDbContext } from '../context.js';
import {
  assertUserContext,
  mapPgError,
  RepositoryAuthorizationError,
  RepositoryConflictError
} from './repoUtils.js';

export const saasCheckoutRepository = {
  async recordCancelledSaasPayment(
    ctx: VerifiedDbContext,
    input: {
      razorpayOrderId?: string;
      planId?: string;
      reason?: string;
      userEmail: string;
      userRole: string;
      ipAddress?: string;
    }
  ) {
    const userId = assertUserContext(ctx);
    try {
      return await withDbContext({ userId, gymId: null }, async (db) => {
        if (input.razorpayOrderId) {
          const existingRes = await db.query<{ id: string; user_id: string; status: string }>(
            `SELECT id, user_id, status
             FROM public.payments
             WHERE razorpay_order_id = $1
             FOR UPDATE`,
            [input.razorpayOrderId]
          );
          const existing = existingRes.rows[0];
          if (existing) {
            if (existing.user_id !== userId) {
              throw new RepositoryAuthorizationError('Forbidden: You do not own this payment order.');
            }
            if (existing.status === 'success' || existing.status === 'captured') {
              throw new RepositoryConflictError('Cannot cancel an already verified or captured payment.');
            }
            await db.query(
              `UPDATE public.payments SET status = 'failed', updated_at = NOW() WHERE id = $1`,
              [existing.id]
            );
          } else {
            const matchedPlan = input.planId
              ? (
                  await db.query<{ id: string; name: string }>(
                    `SELECT id, name FROM public.subscription_plans WHERE id = $1 LIMIT 1`,
                    [input.planId]
                  )
                ).rows[0] ?? null
              : null;
            await db.query(
              `INSERT INTO public.payments (
                 id, user_id, gym_id, user_email, razorpay_order_id, razorpay_payment_id,
                 amount_inr, currency, plan_id, plan_name, status, discount_applied
               ) VALUES ($1, $2, NULL, $3, $4, 'none', 0, 'INR', $5, $6, 'failed', FALSE)`,
              [
                `pay-cancel-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
                userId,
                input.userEmail,
                input.razorpayOrderId,
                matchedPlan?.id ?? null,
                matchedPlan?.name ?? input.planId ?? 'Unknown Plan'
              ]
            );
          }
        } else {
          const matchedPlan = input.planId
            ? (
                await db.query<{ id: string; name: string }>(
                  `SELECT id, name FROM public.subscription_plans WHERE id = $1 LIMIT 1`,
                  [input.planId]
                )
              ).rows[0] ?? null
            : null;
          await db.query(
            `INSERT INTO public.payments (
               id, user_id, gym_id, user_email, razorpay_order_id, razorpay_payment_id,
               amount_inr, currency, plan_id, plan_name, status, discount_applied
             ) VALUES ($1, $2, NULL, $3, $4, 'none', 0, 'INR', $5, $6, 'failed', FALSE)`,
            [
              `pay-cancel-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
              userId,
              input.userEmail,
              `order-cancelled-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
              matchedPlan?.id ?? null,
              matchedPlan?.name ?? input.planId ?? 'Unknown Plan'
            ]
          );
        }

        await db.query(
          `INSERT INTO public.audit_logs (
             id, actor_id, actor_email, actor_role, action, target_type, target_id, details, ip_address, timestamp
           ) VALUES ($1, $2, $3, $4, 'PAYMENT_CANCELLED', 'subscription', $5, $6, $7, NOW())`,
          [
            `audit-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
            userId,
            input.userEmail,
            input.userRole,
            input.planId || 'unknown',
            `User cancelled checkout modal. Order: ${input.razorpayOrderId || 'none'}. Reason: ${input.reason || 'User dismissal'}`,
            input.ipAddress || '127.0.0.1'
          ]
        );

        return {
          recorded: true,
          status: 'cancelled',
          message: 'Payment cancellation recorded. Membership status unchanged.'
        };
      });
    } catch (err) {
      throw mapPgError(err);
    }
  }
};
