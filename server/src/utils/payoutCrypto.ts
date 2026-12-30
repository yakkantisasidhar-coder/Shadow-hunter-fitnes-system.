// server/src/utils/payoutCrypto.ts
import crypto from 'crypto';

const ALGORITHM = 'aes-256-gcm';
const IV_LENGTH = 12;

// Ephemeral fallback strictly for local dev/test when PAYOUT_ENCRYPTION_KEY is unset.
// In production, PAYOUT_ENCRYPTION_KEY (32-byte base64 or 64-char hex or passphrase) is required.
let devFallbackKey: Buffer | null = null;

function resolveEncryptionKey(): Buffer {
  const configured = process.env.PAYOUT_ENCRYPTION_KEY?.trim();
  if (configured) {
    if (/^[0-9a-fA-F]{64}$/.test(configured)) {
      return Buffer.from(configured, 'hex');
    }
    const asB64 = Buffer.from(configured, 'base64');
    if (asB64.length === 32) {
      return asB64;
    }
    return crypto.createHash('sha256').update(configured).digest();
  }

  if (process.env.NODE_ENV === 'production') {
    throw new Error('PAYOUT_ENCRYPTION_KEY is required in production to encrypt bank account details.');
  }

  if (!devFallbackKey) {
    devFallbackKey = crypto.createHash('sha256').update('shadow-hunter-dev-payout-key-not-for-prod').digest();
  }
  return devFallbackKey;
}

export interface EncryptedField {
  ciphertext: string; // base64
  iv: string; // base64
  tag: string; // base64
}

export function encryptSensitiveValue(plaintext: string): EncryptedField {
  const key = resolveEncryptionKey();
  const iv = crypto.randomBytes(IV_LENGTH);
  const cipher = crypto.createCipheriv(ALGORITHM, key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return {
    ciphertext: encrypted.toString('base64'),
    iv: iv.toString('base64'),
    tag: tag.toString('base64')
  };
}

export function maskAccountNumber(last4: string): string {
  const clean = String(last4 || '').replace(/\D/g, '').slice(-4);
  if (!clean) return '••••••••';
  return `••••••••${clean}`;
}

export function validateBankDetailsInput(input: {
  accountHolderName?: unknown;
  accountNumber?: unknown;
  confirmAccountNumber?: unknown;
  ifscCode?: unknown;
  bankName?: unknown;
  branchName?: unknown;
  upiId?: unknown;
}): {
  valid: boolean;
  error?: string;
  normalized?: {
    accountHolderName: string;
    accountNumber: string;
    last4: string;
    ifscCode: string;
    bankName: string;
    branchName: string;
    upiId: string | null;
  };
} {
  const accountHolderName = String(input.accountHolderName || '').trim();
  const accountNumber = String(input.accountNumber || '').replace(/\s+/g, '');
  const confirmAccountNumber = String(input.confirmAccountNumber || '').replace(/\s+/g, '');
  const ifscCode = String(input.ifscCode || '').trim().toUpperCase();
  const bankName = String(input.bankName || '').trim();
  const branchName = String(input.branchName || '').trim();
  const upiRaw = String(input.upiId || '').trim();

  if (accountHolderName.length < 2 || accountHolderName.length > 120) {
    return { valid: false, error: 'Account holder name is required (2–120 characters).' };
  }
  if (!/^[0-9]{9,18}$/.test(accountNumber)) {
    return { valid: false, error: 'Bank account number must be 9 to 18 digits.' };
  }
  if (accountNumber !== confirmAccountNumber) {
    return { valid: false, error: 'Bank account number and confirmation do not match.' };
  }
  if (!/^[A-Z]{4}0[A-Z0-9]{6}$/.test(ifscCode)) {
    return { valid: false, error: 'Enter a valid 11-character IFSC code (e.g., HDFC0001234).' };
  }
  if (bankName.length < 2 || bankName.length > 120) {
    return { valid: false, error: 'Bank name is required.' };
  }
  if (branchName.length < 2 || branchName.length > 120) {
    return { valid: false, error: 'Branch name is required.' };
  }
  if (upiRaw && !/^[a-zA-Z0-9._-]{2,256}@[a-zA-Z]{2,64}$/.test(upiRaw)) {
    return { valid: false, error: 'Enter a valid UPI ID (e.g., gymname@okhdfcbank) or leave it blank.' };
  }

  return {
    valid: true,
    normalized: {
      accountHolderName,
      accountNumber,
      last4: accountNumber.slice(-4),
      ifscCode,
      bankName,
      branchName,
      upiId: upiRaw || null
    }
  };
}

export function getPayoutProviderStatus() {
  const hasRazorpayGateway = Boolean(
    process.env.RAZORPAY_KEY_ID?.trim() && process.env.RAZORPAY_KEY_SECRET?.trim()
  );
  const razorpayXConfigured = Boolean(
    process.env.RAZORPAYX_KEY_ID?.trim() &&
      process.env.RAZORPAYX_KEY_SECRET?.trim() &&
      process.env.RAZORPAYX_ACCOUNT_NUMBER?.trim()
  );
  const razorpayRouteEnabled = process.env.RAZORPAY_ROUTE_ENABLED === 'true' && hasRazorpayGateway;
  const automatedTransfersAvailable = razorpayXConfigured || razorpayRouteEnabled;

  return {
    gatewayConfigured: hasRazorpayGateway,
    razorpayXConfigured,
    razorpayRouteEnabled,
    automatedTransfersAvailable,
    activeProvider: razorpayXConfigured
      ? 'razorpayx'
      : razorpayRouteEnabled
      ? 'razorpay_route'
      : 'manual_bank_transfer',
    notice: automatedTransfersAvailable
      ? 'Automated payout provider is configured.'
      : 'Automated bank transfers via Razorpay Route / RazorpayX are not yet enabled. Standard Razorpay Payment Gateway collects incoming payments only; payouts must be reconciled as manual bank transfers until RazorpayX or Razorpay Route is enabled and verified.'
  };
}
