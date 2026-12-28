import crypto from 'crypto';

export type PaymentType =
  | 'individual_subscription'
  | 'gym_owner_subscription'
  | 'gym_member_membership';

export type PlanAudience = 'individual' | 'gym_owner';

export interface CanonicalPlatformPlan {
  id: string;
  name: string;
  planAudience: PlanAudience;
  type: 'individual' | 'gym_collaboration';
  billingCycle: 'monthly' | 'quarterly' | 'annual';
  priceInr: number;
  description: string;
  features: string[];
  entitlements: Record<string, boolean | number | string>;
  isActive: boolean;
  popular?: boolean;
}

export const CANONICAL_THREE_TIER_PLANS: CanonicalPlatformPlan[] = [
  {
    id: 'plan-ind-basic',
    name: 'Basic',
    planAudience: 'individual',
    type: 'individual',
    billingCycle: 'monthly',
    priceInr: 99,
    description: 'Standard workout access, basic fitness tracking, and standard dashboard.',
    features: [
      'Standard workout access',
      'Basic fitness tracking',
      'Standard dashboard'
    ],
    entitlements: {
      aiAssistant: false,
      advancedProgress: false,
      personalizedRecommendations: false,
      premiumInsights: false
    },
    isActive: true
  },
  {
    id: 'plan-ind-pro',
    name: 'Pro',
    planAudience: 'individual',
    type: 'individual',
    billingCycle: 'monthly',
    priceInr: 199,
    description: 'Everything in Basic plus AI fitness assistance, personalized workout recommendations, and advanced progress tracking.',
    features: [
      'Everything in Basic',
      'AI fitness assistance',
      'Personalized workout recommendations',
      'Advanced progress tracking'
    ],
    entitlements: {
      aiAssistant: true,
      advancedProgress: true,
      personalizedRecommendations: true,
      premiumInsights: false
    },
    isActive: true,
    popular: true
  },
  {
    id: 'plan-ind-premium',
    name: 'Premium',
    planAudience: 'individual',
    type: 'individual',
    billingCycle: 'monthly',
    priceInr: 299,
    description: 'Everything in Pro plus advanced AI assistance, personalized fitness insights, and premium fitness features.',
    features: [
      'Everything in Pro',
      'Advanced AI assistance',
      'Personalized fitness insights',
      'Premium fitness features'
    ],
    entitlements: {
      aiAssistant: true,
      advancedProgress: true,
      personalizedRecommendations: true,
      premiumInsights: true
    },
    isActive: true
  },
  {
    id: 'plan-gym-owner-standard',
    name: 'Gym Owner Standard',
    planAudience: 'gym_owner',
    type: 'gym_collaboration',
    billingCycle: 'monthly',
    priceInr: 999,
    description: 'Shadow Hunter gym management platform for growing single-location gyms.',
    features: [
      'Up to 150 active gym members',
      'SH ID member onboarding',
      'Gym-specific UPI QR memberships',
      'Branding & member dashboard'
    ],
    entitlements: {
      maxMembers: 150,
      maxStaff: 10,
      whiteLabel: true
    },
    isActive: true
  },
  {
    id: 'plan-gym-owner-pro',
    name: 'Gym Owner Pro',
    planAudience: 'gym_owner',
    type: 'gym_collaboration',
    billingCycle: 'monthly',
    priceInr: 2499,
    description: 'Full commercial gym management platform with unlimited staff & advanced analytics.',
    features: [
      'Up to 1000 active gym members',
      'SH ID member onboarding',
      'Gym-specific UPI QR memberships',
      'Trainer matrix & revenue reports',
      'Custom branding'
    ],
    entitlements: {
      maxMembers: 1000,
      maxStaff: 50,
      whiteLabel: true
    },
    isActive: true
  }
];

export const UPI_ID_REGEX = /^[a-zA-Z0-9._-]{2,256}@[a-zA-Z]{2,64}$/;

export function isValidUpiId(upiId: unknown): upiId is string {
  return typeof upiId === 'string' && UPI_ID_REGEX.test(upiId.trim());
}

export function generateGymQrPaymentReference(gymId: string): string {
  const shortGym = gymId.replace(/[^a-zA-Z0-9]/g, '').slice(-6).toUpperCase() || 'GYM';
  const rand = crypto.randomBytes(4).toString('hex').toUpperCase();
  return `SH-${shortGym}-${Date.now().toString(36).toUpperCase()}-${rand}`;
}

export function buildDynamicUpiUri(params: {
  upiId: string;
  payeeName: string;
  amountInr: number;
  transactionRef: string;
  note: string;
}): string {
  const cleanAmount = Number(params.amountInr).toFixed(2);
  const query = new URLSearchParams({
    pa: params.upiId.trim(),
    pn: params.payeeName.trim().slice(0, 60),
    tr: params.transactionRef.trim(),
    tn: params.note.trim().slice(0, 80),
    am: cleanAmount,
    cu: 'INR'
  });
  return `upi://pay?${query.toString()}`;
}

export function classifyPaymentType(planId: string, planAudience?: string): PaymentType {
  const idLower = (planId || '').toLowerCase();
  if (planAudience === 'gym_owner' || idLower.includes('gym-owner') || idLower.includes('gym-standard') || idLower.includes('gym-premium') || idLower.includes('collab')) {
    return 'gym_owner_subscription';
  }
  return 'individual_subscription';
}

export function isSubscriptionExpired(expiresAt?: string | null): boolean {
  if (!expiresAt) return false;
  const ts = new Date(expiresAt).getTime();
  return Number.isFinite(ts) && ts < Date.now();
}

const SAFE_IMAGE_DATA_URL_REGEX = /^data:image\/(png|jpe?g|webp|gif);base64,[A-Za-z0-9+/=]+$/i;

export function isSafeQrImageUrl(value: unknown): boolean {
  if (value === undefined || value === null || value === '') return true;
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (!trimmed) return true;
  if (trimmed.length > 500_000) return false;
  if (SAFE_IMAGE_DATA_URL_REGEX.test(trimmed)) return true;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'https:';
  } catch {
    return false;
  }
}
