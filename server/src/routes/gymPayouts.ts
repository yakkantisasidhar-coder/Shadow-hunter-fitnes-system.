// server/src/routes/gymPayouts.ts
import { Router, Response, NextFunction } from 'express';
import crypto from 'crypto';
import { requireAuth, requireSuperAdmin, AuthenticatedRequest } from '../middleware/auth.js';
import { getActiveBackend } from '../db/pg.js';
import { withDbContext } from '../db/context.js';
import { dbStore } from '../db/store.js';
import { authorizationRepository } from '../db/repositories/index.js';
import {
  encryptSensitiveValue,
  getPayoutProviderStatus,
  maskAccountNumber,
  validateBankDetailsInput
} from '../utils/payoutCrypto.js';

export const gymPayoutsRouter = Router();

export type PayoutVerificationStatus =
  | 'pending_review'
  | 'approved'
  | 'rejected'
  | 'correction_required'
  | 'suspended';

export interface PayoutAccountRecord {
  gymId: string;
  gymName?: string;
  accountHolderName: string;
  accountNumberEncrypted: string;
  accountNumberIv: string;
  accountNumberTag: string;
  accountLast4: string;
  ifscCode: string;
  bankName: string;
  branchName: string;
  upiId: string | null;
  verificationStatus: PayoutVerificationStatus;
  adminNote: string | null;
  reviewedBy: string | null;
  reviewedAt: string | null;
  updatedBy: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface PayoutTransferRecord {
  id: string;
  gymId: string;
  gymName?: string;
  amountInr: number;
  currency: string;
  status: 'pending' | 'completed' | 'failed' | 'cancelled';
  transferReference: string | null;
  provider: 'manual_bank_transfer' | 'razorpay_route' | 'razorpayx';
  providerPayoutId: string | null;
  failureReason: string | null;
  note: string | null;
  initiatedBy: string | null;
  initiatedAt: string;
  completedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

// In-memory store strictly for JSON dev/test mode (never writes plaintext account numbers).
const jsonPayoutAccounts = new Map<string, PayoutAccountRecord>();
const jsonPayoutTransfers: PayoutTransferRecord[] = [];

function toSafeAccountDto(row: PayoutAccountRecord) {
  return {
    gymId: row.gymId,
    gymName: row.gymName || undefined,
    accountHolderName: row.accountHolderName,
    maskedAccountNumber: maskAccountNumber(row.accountLast4),
    accountLast4: row.accountLast4,
    ifscCode: row.ifscCode,
    bankName: row.bankName,
    branchName: row.branchName,
    upiId: row.upiId || null,
    verificationStatus: row.verificationStatus,
    adminNote: row.adminNote || null,
    reviewedAt: row.reviewedAt || null,
    updatedAt: row.updatedAt
  };
}

function mapPgAccountRow(r: any): PayoutAccountRecord {
  return {
    gymId: String(r.gym_id),
    gymName: r.gym_name || undefined,
    accountHolderName: String(r.account_holder_name),
    accountNumberEncrypted: '', // Never returned outside DB
    accountNumberIv: '',
    accountNumberTag: '',
    accountLast4: String(r.account_last4 || '').trim(),
    ifscCode: String(r.ifsc_code),
    bankName: String(r.bank_name),
    branchName: String(r.branch_name),
    upiId: r.upi_id || null,
    verificationStatus: r.verification_status as PayoutVerificationStatus,
    adminNote: r.admin_note || null,
    reviewedBy: r.reviewed_by || null,
    reviewedAt: r.reviewed_at ? new Date(r.reviewed_at).toISOString() : null,
    updatedBy: r.updated_by || null,
    createdAt: r.created_at ? new Date(r.created_at).toISOString() : new Date().toISOString(),
    updatedAt: r.updated_at ? new Date(r.updated_at).toISOString() : new Date().toISOString()
  };
}

function mapPgTransferRow(r: any): PayoutTransferRecord {
  return {
    id: String(r.id),
    gymId: String(r.gym_id),
    gymName: r.gym_name || undefined,
    amountInr: Number(r.amount_inr || 0),
    currency: String(r.currency || 'INR'),
    status: r.status as PayoutTransferRecord['status'],
    transferReference: r.transfer_reference || null,
    provider: r.provider as PayoutTransferRecord['provider'],
    providerPayoutId: r.provider_payout_id || null,
    failureReason: r.failure_reason || null,
    note: r.note || null,
    initiatedBy: r.initiated_by || null,
    initiatedAt: r.initiated_at ? new Date(r.initiated_at).toISOString() : new Date().toISOString(),
    completedAt: r.completed_at ? new Date(r.completed_at).toISOString() : null,
    createdAt: r.created_at ? new Date(r.created_at).toISOString() : new Date().toISOString(),
    updatedAt: r.updated_at ? new Date(r.updated_at).toISOString() : new Date().toISOString()
  };
}

/**
 * Authorizes strictly:
 * - active `super_admin`
 * - active `gym_owner` of `gymId` (via `user_gym_access` or `gyms.owner_id`)
 */
async function authorizeGymOwnerOrSuperAdmin(
  req: AuthenticatedRequest,
  gymId: string
): Promise<{ allowed: boolean; status: number; error?: string }> {
  const user = req.user;
  if (!user) return { allowed: false, status: 401, error: 'Unauthorized' };
  if (!gymId || !gymId.trim()) return { allowed: false, status: 400, error: 'Gym ID is required.' };
  if (user.role === 'super_admin') return { allowed: true, status: 200 };

  if (getActiveBackend() === 'postgres') {
    const authRes = await authorizationRepository.getGymAuthorization({ userId: user.id }, gymId);
    if (authRes.status === 'suspended' || authRes.status === 'revoked') {
      return { allowed: false, status: 403, error: 'Access Denied: Your privileges for this gym are inactive.' };
    }
    if (authRes.isSuperAdmin || (authRes.authorized && authRes.gymRole === 'gym_owner')) {
      return { allowed: true, status: 200 };
    }
    const ownsInTable = await withDbContext({ userId: user.id, gymId }, async (db) => {
      const r = await db.query(`SELECT id FROM public.gyms WHERE id = $1 AND owner_id = $2 LIMIT 1`, [gymId, user.id]);
      return Boolean(r.rows[0]);
    }).catch(() => false);
    if (ownsInTable) return { allowed: true, status: 200 };
    return { allowed: false, status: 403, error: 'Forbidden: Gym Owner access for this facility is required.' };
  }

  const gym = dbStore.getData().gyms.find((g) => g.id === gymId);
  const profile = dbStore.getUserProfile(user.id);
  const access = profile?.gymAccess?.[gymId];
  if (access && (access.status === 'suspended' || access.status === 'revoked')) {
    return { allowed: false, status: 403, error: 'Access Denied: Your privileges for this gym are inactive.' };
  }
  if (gym?.ownerId === user.id || (access?.status === 'active' && access.role === 'gym_owner')) {
    return { allowed: true, status: 200 };
  }
  return { allowed: false, status: 403, error: 'Forbidden: Gym Owner access for this facility is required.' };
}

// 1. Payout Provider Status (authenticated)
gymPayoutsRouter.get('/provider-status', requireAuth, (_req: AuthenticatedRequest, res: Response) => {
  res.json(getPayoutProviderStatus());
});

// 2. Get Gym Owner's Masked Bank Account Details
gymPayoutsRouter.get('/gyms/:gymId/account', requireAuth, async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  try {
    const gymId = String(req.params.gymId);
    const auth = await authorizeGymOwnerOrSuperAdmin(req, gymId);
    if (!auth.allowed) return res.status(auth.status).json({ error: auth.error });

    if (getActiveBackend() === 'postgres') {
      const account = await withDbContext({ userId: req.user!.id, gymId }, async (db) => {
        const r = await db.query(
          `SELECT a.gym_id, a.account_holder_name, a.account_last4, a.ifsc_code, a.bank_name,
                  a.branch_name, a.upi_id, a.verification_status, a.admin_note, a.reviewed_by,
                  a.reviewed_at, a.updated_by, a.created_at, a.updated_at, g.name AS gym_name
           FROM public.gym_payout_accounts a
           LEFT JOIN public.gyms g ON g.id = a.gym_id
           WHERE a.gym_id = $1
           LIMIT 1`,
          [gymId]
        );
        return r.rows[0] ? toSafeAccountDto(mapPgAccountRow(r.rows[0])) : null;
      });
      return res.json({ account, providerStatus: getPayoutProviderStatus() });
    }

    const existing = jsonPayoutAccounts.get(gymId);
    return res.json({
      account: existing ? toSafeAccountDto(existing) : null,
      providerStatus: getPayoutProviderStatus()
    });
  } catch (err) {
    return next(err);
  }
});

// 3. Register or Update Gym Owner Bank Account Details (encrypted at rest, never returned plaintext)
gymPayoutsRouter.put('/gyms/:gymId/account', requireAuth, async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  try {
    const gymId = String(req.params.gymId);
    const auth = await authorizeGymOwnerOrSuperAdmin(req, gymId);
    if (!auth.allowed) return res.status(auth.status).json({ error: auth.error });

    const validation = validateBankDetailsInput(req.body || {});
    if (!validation.valid || !validation.normalized) {
      return res.status(400).json({ error: validation.error });
    }

    const data = validation.normalized;
    const encrypted = encryptSensitiveValue(data.accountNumber);

    if (getActiveBackend() === 'postgres') {
      const saved = await withDbContext({ userId: req.user!.id, gymId }, async (db) => {
        const gymCheck = await db.query(`SELECT id, name FROM public.gyms WHERE id = $1 LIMIT 1`, [gymId]);
        if (!gymCheck.rows[0]) return null;

        const existingRes = await db.query(`SELECT gym_id FROM public.gym_payout_accounts WHERE gym_id = $1 LIMIT 1`, [gymId]);
        const isUpdate = Boolean(existingRes.rows[0]);

        const r = await db.query(
          `INSERT INTO public.gym_payout_accounts (
             gym_id, account_holder_name, account_number_encrypted, account_number_iv,
             account_number_tag, account_last4, ifsc_code, bank_name, branch_name, upi_id,
             verification_status, admin_note, reviewed_by, reviewed_at, updated_by, updated_at
           ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'pending_review', NULL, NULL, NULL, $11, NOW())
           ON CONFLICT (gym_id) DO UPDATE SET
             account_holder_name = EXCLUDED.account_holder_name,
             account_number_encrypted = EXCLUDED.account_number_encrypted,
             account_number_iv = EXCLUDED.account_number_iv,
             account_number_tag = EXCLUDED.account_number_tag,
             account_last4 = EXCLUDED.account_last4,
             ifsc_code = EXCLUDED.ifsc_code,
             bank_name = EXCLUDED.bank_name,
             branch_name = EXCLUDED.branch_name,
             upi_id = EXCLUDED.upi_id,
             verification_status = 'pending_review',
             admin_note = NULL,
             reviewed_by = NULL,
             reviewed_at = NULL,
             updated_by = EXCLUDED.updated_by,
             updated_at = NOW()
           RETURNING gym_id, account_holder_name, account_last4, ifsc_code, bank_name,
                     branch_name, upi_id, verification_status, admin_note, reviewed_by,
                     reviewed_at, updated_by, created_at, updated_at`,
          [
            gymId,
            data.accountHolderName,
            encrypted.ciphertext,
            encrypted.iv,
            encrypted.tag,
            data.last4,
            data.ifscCode,
            data.bankName,
            data.branchName,
            data.upiId,
            req.user!.id
          ]
        );

        await db.query(
          `INSERT INTO public.audit_logs (id, actor_id, actor_email, actor_role, action, target_type, target_id, gym_id, details)
           VALUES ($1, $2, $3, $4, $5, 'gym', $6, $6, $7)`,
          [
            `audit-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
            req.user!.id,
            req.user!.email,
            req.user!.role,
            isUpdate ? 'PAYOUT_BANK_UPDATED' : 'PAYOUT_BANK_REGISTERED',
            gymId,
            `${isUpdate ? 'Updated' : 'Registered'} payout bank details (${maskAccountNumber(data.last4)}, IFSC ${data.ifscCode})`
          ]
        );

        return { ...mapPgAccountRow(r.rows[0]), gymName: gymCheck.rows[0].name };
      });

      if (!saved) return res.status(404).json({ error: 'Gym facility not found.' });
      return res.json({ account: toSafeAccountDto(saved), message: 'Bank details saved securely and submitted for Super Admin verification.' });
    }

    const gym = dbStore.getData().gyms.find((g) => g.id === gymId);
    if (!gym) return res.status(404).json({ error: 'Gym facility not found.' });
    const now = new Date().toISOString();
    const isUpdate = jsonPayoutAccounts.has(gymId);
    const record: PayoutAccountRecord = {
      gymId,
      gymName: gym.name,
      accountHolderName: data.accountHolderName,
      accountNumberEncrypted: encrypted.ciphertext,
      accountNumberIv: encrypted.iv,
      accountNumberTag: encrypted.tag,
      accountLast4: data.last4,
      ifscCode: data.ifscCode,
      bankName: data.bankName,
      branchName: data.branchName,
      upiId: data.upiId,
      verificationStatus: 'pending_review',
      adminNote: null,
      reviewedBy: null,
      reviewedAt: null,
      updatedBy: req.user!.id,
      createdAt: jsonPayoutAccounts.get(gymId)?.createdAt || now,
      updatedAt: now
    };
    jsonPayoutAccounts.set(gymId, record);

    dbStore.addAuditLog({
      actorId: req.user!.id,
      actorEmail: req.user!.email,
      actorRole: req.user!.role,
      action: isUpdate ? 'PAYOUT_BANK_UPDATED' : 'PAYOUT_BANK_REGISTERED',
      targetType: 'gym',
      targetId: gymId,
      details: `${isUpdate ? 'Updated' : 'Registered'} payout bank details (${maskAccountNumber(data.last4)}, IFSC ${data.ifscCode})`,
      ipAddress: req.ip || '127.0.0.1'
    });

    return res.json({
      account: toSafeAccountDto(record),
      message: 'Bank details saved securely and submitted for Super Admin verification.'
    });
  } catch (err) {
    return next(err);
  }
});

// 4. Gym Revenue & Payout Dashboard
gymPayoutsRouter.get('/gyms/:gymId/dashboard', requireAuth, async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  try {
    const gymId = String(req.params.gymId);
    const auth = await authorizeGymOwnerOrSuperAdmin(req, gymId);
    if (!auth.allowed) return res.status(auth.status).json({ error: auth.error });

    if (getActiveBackend() === 'postgres') {
      const payload = await withDbContext({ userId: req.user!.id, gymId }, async (db) => {
        const revRes = await db.query(
          `SELECT COALESCE(SUM(amount_paid), 0) AS total
           FROM public.gym_payments
           WHERE gym_id = $1 AND status IN ('paid', 'completed', 'success')`,
          [gymId]
        ).catch(() => ({ rows: [{ total: 0 }] }));

        const transfersRes = await db.query(
          `SELECT * FROM public.gym_payout_transfers
           WHERE gym_id = $1
           ORDER BY created_at DESC`,
          [gymId]
        ).catch(() => ({ rows: [] }));

        const accountRes = await db.query(
          `SELECT a.gym_id, a.account_holder_name, a.account_last4, a.ifsc_code, a.bank_name,
                  a.branch_name, a.upi_id, a.verification_status, a.admin_note, a.reviewed_by,
                  a.reviewed_at, a.updated_by, a.created_at, a.updated_at, g.name AS gym_name
           FROM public.gym_payout_accounts a
           LEFT JOIN public.gyms g ON g.id = a.gym_id
           WHERE a.gym_id = $1
           LIMIT 1`,
          [gymId]
        ).catch(() => ({ rows: [] }));

        const transfers = transfersRes.rows.map(mapPgTransferRow);
        const totalRevenueInr = Number(revRes.rows[0]?.total || 0);
        const completedTransfersInr = transfers.filter((t) => t.status === 'completed').reduce((s, t) => s + t.amountInr, 0);
        const pendingTransfersInr = transfers.filter((t) => t.status === 'pending').reduce((s, t) => s + t.amountInr, 0);
        const failedTransfersInr = transfers.filter((t) => t.status === 'failed').reduce((s, t) => s + t.amountInr, 0);
        const availableBalanceInr = Math.max(0, totalRevenueInr - completedTransfersInr - pendingTransfersInr);

        return {
          gymId,
          totalRevenueInr,
          availableBalanceInr,
          pendingTransfersInr,
          completedTransfersInr,
          failedTransfersInr,
          account: accountRes.rows[0] ? toSafeAccountDto(mapPgAccountRow(accountRes.rows[0])) : null,
          transfers,
          providerStatus: getPayoutProviderStatus()
        };
      });
      return res.json(payload);
    }

    const totalRevenueInr = (dbStore.getData().gymPayments || [])
      .filter((p: any) => p.gymId === gymId && (p.status === 'paid' || p.status === 'completed' || p.status === 'success'))
      .reduce((sum: number, p: any) => sum + Number(p.amountPaid || p.amountInr || 0), 0);
    const transfers = jsonPayoutTransfers
      .filter((t) => t.gymId === gymId)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    const completedTransfersInr = transfers.filter((t) => t.status === 'completed').reduce((s, t) => s + t.amountInr, 0);
    const pendingTransfersInr = transfers.filter((t) => t.status === 'pending').reduce((s, t) => s + t.amountInr, 0);
    const failedTransfersInr = transfers.filter((t) => t.status === 'failed').reduce((s, t) => s + t.amountInr, 0);
    const availableBalanceInr = Math.max(0, totalRevenueInr - completedTransfersInr - pendingTransfersInr);
    const acc = jsonPayoutAccounts.get(gymId);

    return res.json({
      gymId,
      totalRevenueInr,
      availableBalanceInr,
      pendingTransfersInr,
      completedTransfersInr,
      failedTransfersInr,
      account: acc ? toSafeAccountDto(acc) : null,
      transfers,
      providerStatus: getPayoutProviderStatus()
    });
  } catch (err) {
    return next(err);
  }
});

// 5. Super Admin: List All Gym Payout Account Requests
gymPayoutsRouter.get('/admin/accounts', requireAuth, requireSuperAdmin, async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  try {
    if (getActiveBackend() === 'postgres') {
      const accounts = await withDbContext({ userId: req.user!.id, gymId: null }, async (db) => {
        const r = await db.query(
          `SELECT a.gym_id, a.account_holder_name, a.account_last4, a.ifsc_code, a.bank_name,
                  a.branch_name, a.upi_id, a.verification_status, a.admin_note, a.reviewed_by,
                  a.reviewed_at, a.updated_by, a.created_at, a.updated_at, g.name AS gym_name
           FROM public.gym_payout_accounts a
           LEFT JOIN public.gyms g ON g.id = a.gym_id
           ORDER BY a.updated_at DESC`
        );
        return r.rows.map((row) => toSafeAccountDto(mapPgAccountRow(row)));
      });
      return res.json({ accounts, providerStatus: getPayoutProviderStatus() });
    }

    const accounts = Array.from(jsonPayoutAccounts.values())
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .map(toSafeAccountDto);
    return res.json({ accounts, providerStatus: getPayoutProviderStatus() });
  } catch (err) {
    return next(err);
  }
});

// 6. Super Admin: Approve / Reject / Request Corrections / Suspend Gym Payout Account
gymPayoutsRouter.post('/admin/accounts/:gymId/review', requireAuth, requireSuperAdmin, async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  try {
    const gymId = String(req.params.gymId);
    const status = String(req.body?.status || '').trim() as PayoutVerificationStatus;
    const adminNote = req.body?.adminNote ? String(req.body.adminNote).trim().slice(0, 500) : null;

    if (!['approved', 'rejected', 'correction_required', 'suspended'].includes(status)) {
      return res.status(400).json({ error: 'Invalid review status.' });
    }

    if (getActiveBackend() === 'postgres') {
      const updated = await withDbContext({ userId: req.user!.id, gymId }, async (db) => {
        const r = await db.query(
          `UPDATE public.gym_payout_accounts
           SET verification_status = $2,
               admin_note = $3,
               reviewed_by = $4,
               reviewed_at = NOW(),
               updated_at = NOW()
           WHERE gym_id = $1
           RETURNING gym_id, account_holder_name, account_last4, ifsc_code, bank_name,
                     branch_name, upi_id, verification_status, admin_note, reviewed_by,
                     reviewed_at, updated_by, created_at, updated_at`,
          [gymId, status, adminNote, req.user!.id]
        );
        if (!r.rows[0]) return null;

        await db.query(
          `INSERT INTO public.audit_logs (id, actor_id, actor_email, actor_role, action, target_type, target_id, gym_id, details)
           VALUES ($1, $2, $3, 'super_admin', 'PAYOUT_BANK_REVIEWED', 'gym', $4, $4, $5)`,
          [
            `audit-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
            req.user!.id,
            req.user!.email,
            gymId,
            `Set payout verification status to ${status}${adminNote ? `: ${adminNote}` : ''}`
          ]
        );
        return toSafeAccountDto(mapPgAccountRow(r.rows[0]));
      });
      if (!updated) return res.status(404).json({ error: 'Payout account not found for this gym.' });
      return res.json({ account: updated });
    }

    const existing = jsonPayoutAccounts.get(gymId);
    if (!existing) return res.status(404).json({ error: 'Payout account not found for this gym.' });
    existing.verificationStatus = status;
    existing.adminNote = adminNote;
    existing.reviewedBy = req.user!.id;
    existing.reviewedAt = new Date().toISOString();
    existing.updatedAt = existing.reviewedAt;

    dbStore.addAuditLog({
      actorId: req.user!.id,
      actorEmail: req.user!.email,
      actorRole: 'super_admin',
      action: 'PAYOUT_BANK_REVIEWED',
      targetType: 'gym',
      targetId: gymId,
      details: `Set payout verification status to ${status}${adminNote ? `: ${adminNote}` : ''}`,
      ipAddress: req.ip || '127.0.0.1'
    });

    return res.json({ account: toSafeAccountDto(existing) });
  } catch (err) {
    return next(err);
  }
});

// 7. Super Admin: List All Transfers
gymPayoutsRouter.get('/admin/transfers', requireAuth, requireSuperAdmin, async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  try {
    if (getActiveBackend() === 'postgres') {
      const transfers = await withDbContext({ userId: req.user!.id, gymId: null }, async (db) => {
        const r = await db.query(
          `SELECT t.*, g.name AS gym_name
           FROM public.gym_payout_transfers t
           LEFT JOIN public.gyms g ON g.id = t.gym_id
           ORDER BY t.created_at DESC`
        );
        return r.rows.map(mapPgTransferRow);
      });
      return res.json({ transfers, providerStatus: getPayoutProviderStatus() });
    }

    return res.json({
      transfers: [...jsonPayoutTransfers].sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
      providerStatus: getPayoutProviderStatus()
    });
  } catch (err) {
    return next(err);
  }
});

// 8. Super Admin: Initiate Manual Reconciled Transfer (fails closed for automated RazorpayX/Route if unconfigured)
gymPayoutsRouter.post('/admin/transfers', requireAuth, requireSuperAdmin, async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  try {
    const gymId = String(req.body?.gymId || '').trim();
    const amountInr = Number(req.body?.amountInr);
    const provider = String(req.body?.provider || 'manual_bank_transfer').trim() as PayoutTransferRecord['provider'];
    const transferReference = req.body?.transferReference ? String(req.body.transferReference).trim().slice(0, 120) : null;
    const note = req.body?.note ? String(req.body.note).trim().slice(0, 400) : null;

    if (!gymId || !Number.isFinite(amountInr) || amountInr <= 0) {
      return res.status(400).json({ error: 'Valid gymId and positive amountInr are required.' });
    }

    const providerStatus = getPayoutProviderStatus();
    if ((provider === 'razorpayx' || provider === 'razorpay_route') && !providerStatus.automatedTransfersAvailable) {
      return res.status(503).json({
        error: 'Automated bank transfers are unavailable: RazorpayX / Razorpay Route is not configured or verified on this server.'
      });
    }

    const id = `pyt-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
    const status: PayoutTransferRecord['status'] =
      provider === 'manual_bank_transfer' && transferReference ? 'completed' : 'pending';

    if (getActiveBackend() === 'postgres') {
      const result = await withDbContext({ userId: req.user!.id, gymId }, async (db) => {
        const accRes = await db.query(
          `SELECT verification_status FROM public.gym_payout_accounts WHERE gym_id = $1 LIMIT 1`,
          [gymId]
        );
        if (!accRes.rows[0] || accRes.rows[0].verification_status !== 'approved') {
          return { error: 'Gym payout bank account must be approved before initiating transfers.', status: 400 as const };
        }

        const r = await db.query(
          `INSERT INTO public.gym_payout_transfers (
             id, gym_id, amount_inr, currency, status, transfer_reference, provider, note,
             initiated_by, initiated_at, completed_at, updated_at
           ) VALUES ($1, $2, $3, 'INR', $4, $5, $6, $7, $8, NOW(), $9, NOW())
           RETURNING *`,
          [id, gymId, amountInr, status, transferReference, provider, note, req.user!.id, status === 'completed' ? new Date().toISOString() : null]
        );
        return { status: 201 as const, transfer: mapPgTransferRow(r.rows[0]) };
      });
      if ('error' in result) return res.status(result.status).json({ error: result.error });
      return res.status(201).json({ transfer: result.transfer });
    }

    const acc = jsonPayoutAccounts.get(gymId);
    if (!acc || acc.verificationStatus !== 'approved') {
      return res.status(400).json({ error: 'Gym payout bank account must be approved before initiating transfers.' });
    }

    const now = new Date().toISOString();
    const record: PayoutTransferRecord = {
      id,
      gymId,
      gymName: acc.gymName,
      amountInr,
      currency: 'INR',
      status,
      transferReference,
      provider,
      providerPayoutId: null,
      failureReason: null,
      note,
      initiatedBy: req.user!.id,
      initiatedAt: now,
      completedAt: status === 'completed' ? now : null,
      createdAt: now,
      updatedAt: now
    };
    jsonPayoutTransfers.unshift(record);
    return res.status(201).json({ transfer: record });
  } catch (err) {
    return next(err);
  }
});
