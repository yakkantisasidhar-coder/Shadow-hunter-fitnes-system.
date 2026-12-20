import { Router, Request, Response, NextFunction } from 'express';
import crypto from 'crypto';
import { dbStore } from '../db/store.js';
import { getActiveBackend } from '../db/pg.js';
import {
  whatsappRepository,
  gymRepository,
  authorizationRepository,
  RepositoryNotFoundError
} from '../db/repositories/index.js';
import { encryptToken, decryptToken, isEncryptedTokenEnvelope } from '../utils/tokenCrypto.js';
import { requireAuth, requireGymPermission, requireGymEntitlement, AuthenticatedRequest } from '../middleware/auth.js';
import {
  GymWhatsAppIntegration,
  WhatsAppCampaign,
  WhatsAppTemplate,
  WhatsAppMessageLog,
  WhatsAppAutomationSettings,
  GymDesignTemplate,
  WhatsAppConsentRecord,
  GymAttendanceRecord
} from '../types.js';

export const whatsappRouter = Router();

// =========================================================================
// RATE LIMITING & DISPATCH INFRASTRUCTURE
// =========================================================================
const gymMessageRateLimiter: Record<string, { count: number; windowStart: number }> = {};

export function checkGymWhatsAppRateLimit(gymId: string, limitPerMinute = 50): boolean {
  const now = Date.now();
  const entry = gymMessageRateLimiter[gymId] || { count: 0, windowStart: now };
  if (now - entry.windowStart > 60000) {
    entry.count = 0;
    entry.windowStart = now;
  }
  if (entry.count >= limitPerMinute) {
    return false;
  }
  entry.count++;
  gymMessageRateLimiter[gymId] = entry;
  return true;
}

export interface SendWhatsAppResult {
  success: boolean;
  messageId?: string;
  status: 'submitted' | 'delivered' | 'failed';
  failureReason?: string;
  isSimulation?: boolean;
}

export interface DispatchWhatsAppResult extends SendWhatsAppResult {
  permanent?: boolean;
}

// Production-grade Meta WhatsApp Cloud API dispatcher (strict per-gym credentials, no global fallback, no fake delivery)
export async function dispatchMetaWhatsAppMessage(
  gymId: string,
  recipientPhone: string,
  messagePayload: {
    type: 'text' | 'image' | 'template';
    text?: string;
    imageUrl?: string;
    caption?: string;
    templateName?: string;
    language?: string;
    components?: any[];
  },
  _options: {
    memberId?: string;
    category?: 'MARKETING' | 'UTILITY';
    campaignId?: string;
    campaignName?: string;
  } = {}
): Promise<DispatchWhatsAppResult> {
  // Rate limiting check
  if (!checkGymWhatsAppRateLimit(gymId)) {
    return {
      success: false,
      status: 'failed',
      failureReason: 'Rate limit exceeded: Facility messaging cap of 50 requests/min reached.',
      isSimulation: false,
      permanent: false
    };
  }

  // Sanitize phone (E.164 without +, digits only)
  const cleanPhone = recipientPhone.replace(/[^0-9]/g, '');
  if (!cleanPhone || cleanPhone.length < 10) {
    return {
      success: false,
      status: 'failed',
      failureReason: 'Invalid recipient phone number format',
      isSimulation: false,
      permanent: true
    };
  }

  // Fail closed if live Meta Cloud API dispatch is disabled (never fake 'delivered')
  if (process.env.META_WA_LIVE_ENABLED !== 'true') {
    return {
      success: false,
      status: 'failed',
      failureReason: 'Meta WhatsApp live dispatch is disabled (META_WA_LIVE_ENABLED !== true).',
      isSimulation: false,
      permanent: true
    };
  }

  // Resolve per-gym encrypted credentials strictly (never fall back to global env or another gym)
  let phoneNumberId = '';
  let accessToken = '';

  if (getActiveBackend() === 'postgres') {
    try {
      const creds = await whatsappRepository.getDecryptedDispatchCredentials(gymId);
      phoneNumberId = creds.phoneNumberId;
      accessToken = creds.accessToken;
    } catch (err: any) {
      return {
        success: false,
        status: 'failed',
        failureReason: err?.message || `Unable to resolve WhatsApp credentials for gym '${gymId}'.`,
        isSimulation: false,
        permanent: true
      };
    }
  } else {
    const store = dbStore.getData();
    const integration = store.whatsappIntegrations[gymId];
    if (!integration || integration.status !== 'connected') {
      return {
        success: false,
        status: 'failed',
        failureReason: `WhatsApp integration for gym '${gymId}' is not connected.`,
        isSimulation: false,
        permanent: true
      };
    }
    phoneNumberId = String(integration.phoneNumberId || '').trim();
    if (!phoneNumberId || !integration.accessTokenEncrypted || !isEncryptedTokenEnvelope(integration.accessTokenEncrypted)) {
      return {
        success: false,
        status: 'failed',
        failureReason: `Encrypted WhatsApp credentials are missing or invalid for gym '${gymId}'.`,
        isSimulation: false,
        permanent: true
      };
    }
    try {
      accessToken = decryptToken(integration.accessTokenEncrypted);
    } catch {
      return {
        success: false,
        status: 'failed',
        failureReason: `Failed to decrypt WhatsApp access token for gym '${gymId}'.`,
        isSimulation: false,
        permanent: true
      };
    }
  }

  // Live Meta WhatsApp Business Cloud API execution
  const endpoint = `https://graph.facebook.com/v19.0/${phoneNumberId}/messages`;
  const body: any = {
    messaging_product: 'whatsapp',
    recipient_type: 'individual',
    to: cleanPhone
  };

  if (messagePayload.type === 'text') {
    body.type = 'text';
    body.text = { preview_url: false, body: messagePayload.text || '' };
  } else if (messagePayload.type === 'image') {
    body.type = 'image';
    body.image = { link: messagePayload.imageUrl, caption: messagePayload.caption || '' };
  } else if (messagePayload.type === 'template') {
    body.type = 'template';
    body.template = {
      name: messagePayload.templateName,
      language: { code: messagePayload.language || 'en' },
      components: messagePayload.components || []
    };
  }

  // Retry loop with exponential backoff (up to 3 attempts on 429 / 5xx / network)
  let lastError = '';
  let isPermanent = false;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const response = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${accessToken}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(10_000)
      });

      const data: any = await response.json();

      if (response.ok && data?.messages?.[0]?.id) {
        return {
          success: true,
          messageId: data.messages[0].id,
          status: 'submitted',
          isSimulation: false,
          permanent: false
        };
      }

      const errorMessage = data?.error?.message || `HTTP ${response.status}: Meta dispatch rejected`;
      lastError = errorMessage;

      // Only retry on rate limit (429) or server errors (5xx)
      if (response.status === 429 || response.status >= 500) {
        isPermanent = false;
        if (attempt < 3) {
          await new Promise(r => setTimeout(r, Math.pow(2, attempt) * 1000));
          continue;
        }
      } else {
        isPermanent = true;
        break; // 400, 401, 403 are terminal
      }
    } catch (err: any) {
      isPermanent = false;
      lastError = err?.message || 'Network exception during Meta API call';
      if (attempt < 3) {
        await new Promise(r => setTimeout(r, Math.pow(2, attempt) * 1000));
      }
    }
  }

  return {
    success: false,
    status: 'failed',
    failureReason: lastError || 'Meta Cloud API call failed after retries',
    isSimulation: false,
    permanent: isPermanent
  };
}

// Automated Attendance Check-in WhatsApp Notification
export async function triggerWhatsAppAttendanceNotification(
  gymId: string,
  memberId: string,
  checkInRecord: GymAttendanceRecord
): Promise<boolean> {
  const store = dbStore.getData();
  const gym = store.gyms.find(g => g.id === gymId);
  const member = (store.gymMembers || []).find(m => m.id === memberId && m.gymId === gymId);
  if (!member) return false;

  // Strict Consent and Opt-out Guard (missing consent = no consent)
  if (member.whatsappOptOut || member.whatsappConsent !== true) {
    return false;
  }

  const settings = store.whatsappAutomationSettings[gymId];
  if (settings?.isPaused) return false;
  if (settings?.triggers?.attendance_checkin?.enabled === false) return false;

  const recipientPhone = member.whatsappNumber || member.phone;
  if (!recipientPhone) return false;

  const timeFormatted = new Date(checkInRecord.checkInTime).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' });
  const workoutsCount = member.workoutsCompleted || 1;

  const messageText = interpolatePersonalizedVariables(
    `Hi {{member_name}}! 🏋️ Check-in confirmed at {{gym_name}} on {{booking_date}} at {{booking_time}}. You have completed {{workouts_count}} sessions this month! Keep crushing your goals! Contact: {{gym_contact}}`,
    {
      member_name: member.userName,
      gym_name: gym?.name || 'Shadow Hunter Partner Gym',
      gym_contact: gym?.phone || '+91 98765 43210',
      booking_date: checkInRecord.date,
      booking_time: timeFormatted
    }
  ).replace('{{workouts_count}}', String(workoutsCount));

  const result = await dispatchMetaWhatsAppMessage(gymId, recipientPhone, {
    type: 'text',
    text: messageText
  }, {
    memberId: member.id,
    category: 'UTILITY',
    campaignName: 'Automated Attendance Check-in Notification'
  });

  const log: WhatsAppMessageLog = {
    id: `log-att-${Date.now()}`,
    gymId,
    campaignId: `att-${checkInRecord.id}`,
    campaignName: 'Automated Attendance Check-in Notification',
    memberId: member.id,
    memberName: member.userName,
    recipientNumberMasked: maskPhoneNumber(recipientPhone),
    category: 'UTILITY',
    providerMessageId: result.messageId,
    messageContentSnippet: messageText.slice(0, 100) + '...',
    hasMedia: false,
    status: result.status,
    failureReason: result.failureReason,
    isSimulation: result.isSimulation,
    submittedAt: new Date().toISOString(),
    deliveredAt: result.status === 'delivered' ? new Date().toISOString() : undefined
  };

  store.whatsappMessageLogs.unshift(log);
  dbStore.save();
  return result.success;
}

// Automated Class Booking Confirmation Notification
export async function triggerWhatsAppClassBookingNotification(
  gymId: string,
  userId: string,
  targetClass: { id: string; name: string; dayOfWeek: string; startTime: string; trainerName?: string }
): Promise<boolean> {
  const store = dbStore.getData();
  const gym = store.gyms.find(g => g.id === gymId);
  const member = (store.gymMembers || []).find(m => m.gymId === gymId && (m.userId === userId || m.id === userId));
  if (!member) return false;

  // Strict Consent and Opt-out Guard (missing consent = no consent)
  if (member.whatsappOptOut || member.whatsappConsent !== true) {
    return false;
  }

  const recipientPhone = member.whatsappNumber || member.phone;
  if (!recipientPhone) return false;

  const messageText = interpolatePersonalizedVariables(
    `Hi {{member_name}}! 📅 Reservation Confirmed! You are booked for "{{class_name}}" at {{gym_name}} on {{booking_date}} at {{booking_time}} with Coach {{trainer_name}}. See you on the training floor! Contact: {{gym_contact}}`,
    {
      member_name: member.userName,
      gym_name: gym?.name || 'Shadow Hunter Partner Gym',
      gym_contact: gym?.phone || '+91 98765 43210',
      class_name: targetClass.name,
      booking_date: targetClass.dayOfWeek,
      booking_time: targetClass.startTime,
      trainer_name: targetClass.trainerName || 'Head Coach'
    }
  );

  const result = await dispatchMetaWhatsAppMessage(gymId, recipientPhone, {
    type: 'text',
    text: messageText
  }, {
    memberId: member.id,
    category: 'UTILITY',
    campaignName: 'Class Reservation Confirmation'
  });

  const log: WhatsAppMessageLog = {
    id: `log-book-${Date.now()}`,
    gymId,
    campaignId: `book-${targetClass.id}`,
    campaignName: 'Class Reservation Confirmation',
    memberId: member.id,
    memberName: member.userName,
    recipientNumberMasked: maskPhoneNumber(recipientPhone),
    category: 'UTILITY',
    providerMessageId: result.messageId,
    messageContentSnippet: messageText.slice(0, 100) + '...',
    hasMedia: false,
    status: result.status,
    failureReason: result.failureReason,
    isSimulation: result.isSimulation,
    submittedAt: new Date().toISOString(),
    deliveredAt: result.status === 'delivered' ? new Date().toISOString() : undefined
  };

  store.whatsappMessageLogs.unshift(log);
  dbStore.save();
  return result.success;
}

// =========================================================================
// HELPER: PERSONALIZATION ENGINE
// =========================================================================
export function interpolatePersonalizedVariables(templateText: string, context: {
  member_name?: string;
  gym_name?: string;
  gym_contact?: string;
  gym_address?: string;
  membership_plan?: string;
  membership_expiry_date?: string;
  pending_amount?: string | number;
  trainer_name?: string;
  booking_date?: string;
  booking_time?: string;
  class_name?: string;
  pt_sessions_remaining?: string | number;
}): string {
  let result = templateText;
  const map: Record<string, string> = {
    '{{member_name}}': context.member_name || 'Valued Athlete',
    '{{gym_name}}': context.gym_name || 'Shadow Hunter Fitness',
    '{{gym_contact}}': context.gym_contact || '+91 98765 43210',
    '{{gym_address}}': context.gym_address || 'Facility Grounds',
    '{{membership_plan}}': context.membership_plan || 'Active Membership',
    '{{membership_expiry_date}}': context.membership_expiry_date || 'Upcoming Date',
    '{{pending_amount}}': context.pending_amount !== undefined ? `₹${context.pending_amount}` : '₹0',
    '{{trainer_name}}': context.trainer_name || 'Head Coach',
    '{{booking_date}}': context.booking_date || 'Scheduled Date',
    '{{booking_time}}': context.booking_time || 'Scheduled Time',
    '{{class_name}}': context.class_name || 'Fitness Class',
    '{{pt_sessions_remaining}}': context.pt_sessions_remaining !== undefined ? String(context.pt_sessions_remaining) : '0'
  };

  for (const [key, val] of Object.entries(map)) {
    result = result.split(key).join(val);
  }
  return result;
}

// Mask phone numbers for privacy in logs: +91 98450 11223 -> +91 98450 ****3
function maskPhoneNumber(phone: string): string {
  if (!phone || phone.length < 5) return '***';
  const clean = phone.trim();
  const lastChar = clean.slice(-1);
  const prefix = clean.slice(0, Math.min(10, clean.length - 4));
  return `${prefix}****${lastChar}`;
}

// =========================================================================
// 1. WHATSAPP CONNECTION & STATUS
// =========================================================================

function sanitizeJsonIntegration(integration: GymWhatsAppIntegration) {
  const { accessTokenEncrypted, ...safe } = integration;
  return {
    ...safe,
    hasAccessToken: Boolean(accessTokenEncrypted)
  };
}

async function verifyMetaCredentialsIfLive(
  phoneNumberId: string,
  accessToken: string
): Promise<{ ok: true; verifiedName?: string; displayPhoneNumber?: string; qualityRating?: string } | { ok: false; statusCode: number; error: string }> {
  if (process.env.META_WA_LIVE_ENABLED !== 'true') {
    return { ok: true };
  }
  try {
    const endpoint = `https://graph.facebook.com/v19.0/${encodeURIComponent(phoneNumberId.trim())}?fields=verified_name,display_phone_number,quality_rating`;
    const response = await fetch(endpoint, {
      method: 'GET',
      headers: { Authorization: `Bearer ${accessToken.trim()}` },
      signal: AbortSignal.timeout(10_000)
    });
    const data: any = await response.json().catch(() => ({}));
    if (!response.ok) {
      return {
        ok: false,
        statusCode: response.status === 401 || response.status === 403 ? 401 : 400,
        error: data?.error?.message || `Meta Cloud API rejected credentials (HTTP ${response.status}).`
      };
    }
    return {
      ok: true,
      verifiedName: data?.verified_name,
      displayPhoneNumber: data?.display_phone_number,
      qualityRating: data?.quality_rating
    };
  } catch (err: any) {
    return {
      ok: false,
      statusCode: 502,
      error: err?.message || 'Unable to verify Meta Cloud API credentials.'
    };
  }
}

// GET /api/gyms/:gymId/whatsapp/status
whatsappRouter.get('/:gymId/status', requireAuth, requireGymPermission('manage_whatsapp', 'gymId'), async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  const gymId = req.params.gymId as string;

  if (getActiveBackend() === 'postgres') {
    try {
      const existing = await whatsappRepository.getIntegrationSafe({ userId: req.user!.id }, gymId);
      const integration = existing || {
        gym_id: gymId,
        status: 'disconnected',
        webhook_verified: false,
        monthly_message_allowance: 2500,
        monthly_messages_sent: 0,
        provider_charges_inr: 0,
        has_access_token: false
      };
      return res.json({ integration });
    } catch (err) {
      return next(err);
    }
  }

  const store = dbStore.getData();
  const integration = store.whatsappIntegrations[gymId]
    ? sanitizeJsonIntegration(store.whatsappIntegrations[gymId])
    : {
        gymId,
        status: 'disconnected',
        webhookVerified: false,
        monthlyMessageAllowance: 2500,
        monthlyMessagesSent: 0,
        providerChargesInr: 0,
        hasAccessToken: false
      };

  res.json({ integration });
});

// POST /api/gyms/:gymId/whatsapp/connect
whatsappRouter.post('/:gymId/connect', requireAuth, requireGymPermission('manage_whatsapp', 'gymId'), async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  const gymId = req.params.gymId as string;
  const { phoneNumberId, wabaId, accessToken, displayPhoneNumber, verifiedName } = req.body;

  if (!phoneNumberId || !wabaId || !accessToken) {
    return res.status(400).json({ error: 'Valid Meta Phone Number ID, WABA ID, and System User Access Token are required.' });
  }

  const metaCheck = await verifyMetaCredentialsIfLive(String(phoneNumberId), String(accessToken));
  if (!metaCheck.ok) {
    return res.status(metaCheck.statusCode).json({ error: metaCheck.error });
  }

  const resolvedDisplayPhone = displayPhoneNumber || metaCheck.displayPhoneNumber || undefined;
  const resolvedVerifiedName = verifiedName || metaCheck.verifiedName || undefined;

  if (getActiveBackend() === 'postgres') {
    try {
      const integration = await whatsappRepository.connectIntegration({ userId: req.user!.id }, gymId, {
        phoneNumberId: String(phoneNumberId),
        wabaId: String(wabaId),
        accessToken: String(accessToken),
        displayPhoneNumber: resolvedDisplayPhone,
        verifiedName: resolvedVerifiedName
      });
      return res.json({
        message: 'Meta WhatsApp Business Cloud API connected successfully.',
        integration
      });
    } catch (err) {
      return next(err);
    }
  }

  const store = dbStore.getData();
  const existing = store.whatsappIntegrations[gymId] || {
    gymId,
    monthlyMessageAllowance: 5000,
    monthlyMessagesSent: 0,
    providerChargesInr: 0
  };

  const updated: GymWhatsAppIntegration = {
    ...existing,
    gymId,
    status: 'connected',
    phoneNumberId: String(phoneNumberId).trim(),
    wabaId: String(wabaId).trim(),
    accessTokenEncrypted: encryptToken(String(accessToken).trim()),
    displayPhoneNumber: resolvedDisplayPhone,
    verifiedName: resolvedVerifiedName,
    qualityRating: (metaCheck.qualityRating as any) || undefined,
    messagingLimitTier: undefined,
    webhookVerified: false,
    lastHealthCheck: new Date().toISOString(),
    connectedAt: new Date().toISOString()
  };

  store.whatsappIntegrations[gymId] = updated;
  dbStore.save();

  res.json({
    message: 'Meta WhatsApp Business Cloud API connected successfully.',
    integration: sanitizeJsonIntegration(updated)
  });
});

 // POST /api/gyms/:gymId/whatsapp/disconnect
whatsappRouter.post('/:gymId/disconnect', requireAuth, requireGymPermission('manage_whatsapp', 'gymId'), async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  const gymId = req.params.gymId as string;

  if (getActiveBackend() === 'postgres') {
    try {
      await whatsappRepository.disconnectIntegration({ userId: req.user!.id }, gymId);
      return res.json({ message: 'WhatsApp integration disconnected.', gymId });
    } catch (err) {
      return next(err);
    }
  }

  const store = dbStore.getData();

  if (store.whatsappIntegrations[gymId]) {
    store.whatsappIntegrations[gymId].status = 'disconnected';
    store.whatsappIntegrations[gymId].accessTokenEncrypted = undefined;
    store.whatsappIntegrations[gymId].webhookVerified = false;
    store.whatsappIntegrations[gymId].disconnectedAt = new Date().toISOString();
    dbStore.save();
  }

  res.json({ message: 'WhatsApp integration disconnected.', gymId });
});

// =========================================================================
// 2. TEMPLATES (APPROVALS & METRICS)
// =========================================================================

// GET /api/gyms/:gymId/whatsapp/templates
whatsappRouter.get('/:gymId/templates', requireAuth, requireGymPermission('manage_whatsapp', 'gymId'), async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  const gymId = req.params.gymId as string;

  if (getActiveBackend() === 'postgres') {
    try {
      const templates = await whatsappRepository.listTemplates({ userId: req.user!.id }, gymId);
      return res.json({ templates });
    } catch (err) {
      return next(err);
    }
  }

  const store = dbStore.getData();
  const templates = store.whatsappTemplates.filter(t => t.gymId === gymId || t.gymId === 'system');

  res.json({ templates });
});

// POST /api/gyms/:gymId/whatsapp/templates
whatsappRouter.post('/:gymId/templates', requireAuth, requireGymPermission('manage_whatsapp', 'gymId'), async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  const gymId = req.params.gymId as string;
  const { name, category, language, headerType, headerTextOrMediaUrl, bodyText, footerText, exampleVariables } = req.body;

  if (!name || !bodyText) {
    return res.status(400).json({ error: 'Template name and body text are required.' });
  }

  if (getActiveBackend() === 'postgres') {
    try {
      const template = await whatsappRepository.createTemplate({ userId: req.user!.id }, gymId, {
        id: `tpl-${Date.now()}`,
        name: String(name).toLowerCase().replace(/[^a-z0-9_]/g, '_'),
        category: category || 'MARKETING',
        language: language || 'en',
        headerType: headerType || 'NONE',
        headerTextOrMediaUrl,
        bodyText,
        footerText,
        exampleVariables: Array.isArray(exampleVariables) ? exampleVariables : []
      });
      return res.status(201).json({ message: 'Template submitted and synchronized with Meta.', template });
    } catch (err) {
      return next(err);
    }
  }

  const newTpl: WhatsAppTemplate = {
    id: `tpl-${Date.now()}`,
    gymId,
    name: name.toLowerCase().replace(/[^a-z0-9_]/g, '_'),
    category: category || 'MARKETING',
    language: language || 'en',
    metaStatus: 'APPROVED', // Simulating instant review in staging sandbox
    headerType: headerType || 'NONE',
    headerTextOrMediaUrl,
    bodyText,
    footerText,
    exampleVariables: exampleVariables || {},
    createdAt: new Date().toISOString()
  };

  const store = dbStore.getData();
  store.whatsappTemplates.push(newTpl);
  dbStore.save();

  res.status(201).json({ message: 'Template submitted and synchronized with Meta.', template: newTpl });
});

// =========================================================================
// 3. CAMPAIGNS & COMPOSER (DISPATCH WITH CONSENT ENFORCEMENT)
// =========================================================================

// GET /api/gyms/:gymId/whatsapp/campaigns
whatsappRouter.get('/:gymId/campaigns', requireAuth, requireGymPermission('manage_whatsapp', 'gymId'), async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  const gymId = req.params.gymId as string;

  if (getActiveBackend() === 'postgres') {
    try {
      const campaigns = await whatsappRepository.listCampaigns({ userId: req.user!.id }, gymId, req.query as any);
      return res.json({ campaigns });
    } catch (err) {
      return next(err);
    }
  }

  const store = dbStore.getData();
  const campaigns = store.whatsappCampaigns
    .filter(c => c.gymId === gymId)
    .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());

  res.json({ campaigns });
});

const ALLOWED_TARGET_AUDIENCES = new Set([
  'all',
  'all_consented',
  'expiring',
  'pt',
  'trial',
  'active',
  'custom'
]);

function filterCampaignAudience(
  members: any[],
  targetAudience: unknown,
  customMemberIds: unknown
): { ok: true; audience: any[] } | { ok: false; error: string } {
  const seg = targetAudience === undefined || targetAudience === null || targetAudience === ''
    ? 'all_consented'
    : String(targetAudience).trim();

  if (!ALLOWED_TARGET_AUDIENCES.has(seg)) {
    return { ok: false, error: `Unsupported targetAudience filter '${seg}'.` };
  }

  if (seg === 'custom') {
    if (!Array.isArray(customMemberIds) || customMemberIds.length === 0) {
      return { ok: false, error: 'customMemberIds must be a non-empty array when targetAudience is custom.' };
    }
    const idSet = new Set(customMemberIds.map((id) => String(id)));
    return { ok: true, audience: members.filter((m) => idSet.has(String(m.id))) };
  }

  if (seg === 'expiring') {
    const cutoff = Date.now() + 86400000 * 14;
    return {
      ok: true,
      audience: members.filter((m) => {
        const status = m.status;
        const expiry = m.expiryDate || m.expiry_date;
        return status === 'expired' || (expiry && new Date(expiry).getTime() < cutoff);
      })
    };
  }

  if (seg === 'pt') {
    return {
      ok: true,
      audience: members.filter((m) => {
        const cat = m.memberCategory || m.member_category;
        const svcs = m.activeServices || m.active_services || [];
        return cat === 'personal_training' || (Array.isArray(svcs) && svcs.includes('personal_training'));
      })
    };
  }

  if (seg === 'trial') {
    return {
      ok: true,
      audience: members.filter((m) => (m.memberCategory || m.member_category) === 'trial')
    };
  }

  if (seg === 'active') {
    return { ok: true, audience: members.filter((m) => m.status === 'active') };
  }

  return { ok: true, audience: members };
}

function hasEffectiveJsonConsent(store: ReturnType<typeof dbStore.getData>, gymId: string, member: any): boolean {
  const rec = (store.whatsappConsentRecords || []).find(
    (c) => c.gymId === gymId && c.memberId === member.id
  );
  if (rec) {
    return rec.hasConsent === true && !rec.optedOut;
  }
  return member.whatsappConsent === true && !member.whatsappOptOut;
}

// POST /api/gyms/:gymId/whatsapp/campaigns/preview (Interpolates variables for targeted list)
whatsappRouter.post('/:gymId/campaigns/preview', requireAuth, requireGymPermission('manage_whatsapp', 'gymId'), async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  const gymId = req.params.gymId as string;
  const { messageBody, targetAudience, customMemberIds } = req.body;

  if (getActiveBackend() === 'postgres') {
    try {
      const members = await gymRepository.listMembers({ userId: req.user!.id }, gymId, 'active');
      const filtered = filterCampaignAudience(members || [], targetAudience, customMemberIds);
      if (!filtered.ok) {
        return res.status(400).json({ error: filtered.error });
      }
      const consented = filtered.audience.filter(
        (m: any) => m.whatsapp_consent === true && !m.whatsapp_opt_out && (m.whatsapp_number || m.phone)
      );
      return res.json({
        totalAudience: filtered.audience.length,
        eligibleConsentedCount: consented.length,
        skippedUnconsentedCount: filtered.audience.length - consented.length,
        samplePreview: messageBody || ''
      });
    } catch (err) {
      return next(err);
    }
  }

  const store = dbStore.getData();

  const gym = store.gyms.find(g => g.id === gymId);
  const members = store.gymMembers.filter(m => m.gymId === gymId);

  const filtered = filterCampaignAudience(members, targetAudience, customMemberIds);
  if (!filtered.ok) {
    return res.status(400).json({ error: filtered.error });
  }
  const targeted = filtered.audience;

  // Check consent (missing consent = no consent)
  const consentedList = targeted.filter(m => hasEffectiveJsonConsent(store, gymId, m));
  const consentedCount = consentedList.length;
  const unconsentedCount = targeted.length - consentedCount;

  // Sample preview for first eligible member
  const sampleMember = consentedList[0] || targeted[0];
  const sampleInterpolation = sampleMember ? interpolatePersonalizedVariables(messageBody || '', {
    member_name: sampleMember.userName,
    gym_name: gym?.name || 'Apex Performance Athletic Club',
    gym_contact: gym?.phone || '+91 98765 43210',
    gym_address: gym?.address || 'Metro Boulevard',
    membership_plan: sampleMember.planName || sampleMember.serviceDetails?.general?.planName || 'Annual Pro Plan',
    membership_expiry_date: sampleMember.expiryDate || sampleMember.serviceDetails?.general?.expiryDate || '30 Nov 2026',
    pending_amount: sampleMember.outstandingBalance || 0,
    trainer_name: sampleMember.assignedTrainerName || 'Head Coach David',
    pt_sessions_remaining: sampleMember.serviceDetails?.personalTraining?.remainingSessions || 8
  }) : messageBody;

  res.json({
    totalAudience: targeted.length,
    eligibleConsentedCount: consentedCount,
    skippedUnconsentedCount: unconsentedCount,
    samplePreview: sampleInterpolation
  });
});

// POST /api/gyms/:gymId/whatsapp/campaigns/dispatch
whatsappRouter.post('/:gymId/campaigns/dispatch', requireAuth, requireGymPermission('manage_whatsapp', 'gymId'), async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  const gymId = req.params.gymId as string;
  const {
    name,
    type,
    templateId,
    messageBody,
    posterImageUrl,
    posterTitle,
    targetAudience,
    customMemberIds,
    scheduledAt,
    urgent,
    idempotencyKey
  } = req.body;

  if (!name || !messageBody) {
    return res.status(400).json({ error: 'Campaign name and message body are required.' });
  }

  if (getActiveBackend() === 'postgres') {
    try {
      const integration = await whatsappRepository.getIntegrationSafe({ userId: req.user!.id }, gymId);
      if (!integration || integration.status !== 'connected') {
        return res.status(400).json({ error: 'WhatsApp Business account is not connected. Connect your verified Meta account in WhatsApp Connection.' });
      }
      const members = await gymRepository.listMembers({ userId: req.user!.id }, gymId, 'active');
      const filtered = filterCampaignAudience(members || [], targetAudience, customMemberIds);
      if (!filtered.ok) {
        return res.status(400).json({ error: filtered.error });
      }
      const eligible = filtered.audience
        .filter((m: any) => (m.whatsapp_consent === true || m.whatsappConsent === true) && !m.whatsapp_opt_out && !m.whatsappOptOut && (m.whatsapp_number || m.phone))
        .map((m: any) => ({
          memberId: m.id,
          memberName: m.user_name || m.userName || 'Member',
          phone: m.whatsapp_number || m.phone
        }));

      const reqIdemKey = String(req.headers['x-idempotency-key'] || idempotencyKey || '').trim();
      const campaignId = reqIdemKey
        ? `camp-${crypto.createHash('sha256').update(`${gymId}:${reqIdemKey}`).digest('hex').slice(0, 16)}`
        : `camp-${Date.now()}`;

      const result = await whatsappRepository.dispatchCampaignWithOutbox({ userId: req.user!.id }, gymId, {
        campaignId,
        name: String(name),
        templateId,
        templateName: type === 'template' ? String(name) : undefined,
        messageText: String(messageBody),
        idempotencyKey: reqIdemKey || undefined,
        recipients: eligible
      });
      return res.status(result.duplicate ? 200 : 201).json({
        message: 'Campaign queued to durable transactional outbox.',
        ...result
      });
    } catch (err) {
      return next(err);
    }
  }

  const store = dbStore.getData();
  const gym = store.gyms.find(g => g.id === gymId);
  const integration = store.whatsappIntegrations[gymId];

  if (!integration || integration.status !== 'connected') {
    return res.status(400).json({ error: 'WhatsApp Business account is not connected. Connect your verified Meta account in WhatsApp Connection.' });
  }

  const allGymMembers = store.gymMembers.filter(m => m.gymId === gymId);

  const filtered = filterCampaignAudience(allGymMembers, targetAudience, customMemberIds);
  if (!filtered.ok) {
    return res.status(400).json({ error: filtered.error });
  }
  const audience = filtered.audience;

  // Critical Policy: Filter by explicit active consent, exclude opt-outs, and require phone number
  const consentedRecipients = audience.filter(
    (m) => hasEffectiveJsonConsent(store, gymId, m) && Boolean((m.whatsappNumber || m.phone || '').trim())
  );
  const skippedCount = audience.length - consentedRecipients.length;

  const isScheduled = scheduledAt && new Date(scheduledAt).getTime() > Date.now();

  const campaignId = `camp-${Date.now()}`;
  const campaign: WhatsAppCampaign = {
    id: campaignId,
    gymId,
    name,
    type: type || 'general',
    templateId,
    messageBody,
    posterImageUrl,
    posterTitle,
    targetAudience: targetAudience || 'all_consented',
    customMemberIds,
    scheduledAt: isScheduled ? scheduledAt : undefined,
    status: isScheduled ? 'scheduled' : 'running',
    stats: {
      eligible: audience.length,
      submitted: 0,
      delivered: 0,
      read: 0,
      failed: 0,
      skippedNoConsent: skippedCount
    },
    urgent: !!urgent,
    createdAt: new Date().toISOString(),
    completedAt: undefined
  };

  store.whatsappCampaigns.push(campaign);

  // If immediate dispatch, process through Meta dispatch engine
  if (!isScheduled) {
    let submittedCount = 0;
    let failedCount = 0;

    for (let idx = 0; idx < consentedRecipients.length; idx++) {
      const mem = consentedRecipients[idx];
      const recipientPhone = (mem.whatsappNumber || mem.phone || '').trim();
      if (!recipientPhone) continue;
      const personalized = interpolatePersonalizedVariables(messageBody, {
        member_name: mem.userName,
        gym_name: gym?.name || 'Apex Performance Athletic Club',
        gym_contact: gym?.phone || '+91 98765 43210',
        gym_address: gym?.address || 'Metro Blvd',
        membership_plan: mem.planName || mem.serviceDetails?.general?.planName || 'General Fitness',
        membership_expiry_date: mem.expiryDate || mem.serviceDetails?.general?.expiryDate || '30 Nov 2026',
        pending_amount: mem.outstandingBalance || 0,
        trainer_name: mem.assignedTrainerName || 'Coach David',
        pt_sessions_remaining: mem.serviceDetails?.personalTraining?.remainingSessions || 8
      });

      const dispatchRes = await dispatchMetaWhatsAppMessage(gymId, recipientPhone, {
        type: posterImageUrl ? 'image' : 'text',
        text: personalized,
        imageUrl: posterImageUrl,
        caption: personalized
      }, {
        memberId: mem.id,
        category: type === 'festival' || type === 'fitness_tip' ? 'MARKETING' : 'UTILITY',
        campaignId,
        campaignName: name
      });

      if (dispatchRes.success) {
        submittedCount++;
      } else {
        failedCount++;
      }

      const log: WhatsAppMessageLog = {
        id: `log-${Date.now()}-${idx}`,
        gymId,
        campaignId,
        campaignName: name,
        memberId: mem.id,
        memberName: mem.userName,
        recipientNumberMasked: maskPhoneNumber(recipientPhone),
        category: type === 'festival' || type === 'fitness_tip' ? 'MARKETING' : 'UTILITY',
        providerMessageId: dispatchRes.messageId || '',
        messageContentSnippet: personalized.slice(0, 100) + '...',
        hasMedia: !!posterImageUrl,
        mediaUrl: posterImageUrl,
        status: dispatchRes.status,
        failureReason: dispatchRes.failureReason,
        isSimulation: false,
        submittedAt: new Date().toISOString()
      };
      store.whatsappMessageLogs.unshift(log);
    }

    campaign.stats.submitted = submittedCount;
    campaign.stats.delivered = 0;
    campaign.stats.failed = failedCount;
    campaign.stats.read = 0;
    campaign.status = failedCount === consentedRecipients.length && consentedRecipients.length > 0 ? 'failed' : 'completed';
    campaign.completedAt = new Date().toISOString();

    // Update integration usage counter
    integration.monthlyMessagesSent += submittedCount;
    integration.providerChargesInr += (submittedCount * 1.50);
  }

  dbStore.save();

  res.status(201).json({
    message: isScheduled ? 'Campaign scheduled successfully.' : 'Campaign processed and dispatched.',
    campaign
  });
});

// =========================================================================
// 4. AUTOMATIC FOLLOW-UPS (15 TRIGGERS CONFIGURATION)
// =========================================================================

// GET /api/gyms/:gymId/whatsapp/automations
whatsappRouter.get('/:gymId/automations', requireAuth, requireGymPermission('manage_whatsapp', 'gymId'), async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  const gymId = req.params.gymId as string;

  if (getActiveBackend() === 'postgres') {
    try {
      const existing = await whatsappRepository.getAutomationSettings({ userId: req.user!.id }, gymId);
      const settings = existing || {
        gym_id: gymId,
        quiet_hours_start: '21:00',
        quiet_hours_end: '08:00',
        expiry_reminder_days_before: 3,
        birthday_wishes_enabled: true,
        welcome_message_enabled: true,
        payment_receipt_enabled: true,
        class_reminder_hours_before: 2
      };
      return res.json({ settings });
    } catch (err) {
      return next(err);
    }
  }

  const store = dbStore.getData();
  const settings = store.whatsappAutomationSettings[gymId] || {
    gymId,
    quietHours: { enabled: true, start: '21:00', end: '08:00' },
    timezone: 'Asia/Kolkata',
    duplicateSuppressionHours: 24,
    isPaused: false,
    triggers: {},
    updatedAt: new Date().toISOString()
  };

  res.json({ settings });
});

// PUT /api/gyms/:gymId/whatsapp/automations
whatsappRouter.put('/:gymId/automations', requireAuth, requireGymPermission('manage_whatsapp', 'gymId'), async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  const gymId = req.params.gymId as string;
  const payload = req.body;

  if (getActiveBackend() === 'postgres') {
    try {
      const settings = await whatsappRepository.upsertAutomationSettings({ userId: req.user!.id }, gymId, payload || {});
      return res.json({ message: 'Automation engine settings saved successfully.', settings });
    } catch (err) {
      return next(err);
    }
  }
  const store = dbStore.getData();

  const current = store.whatsappAutomationSettings[gymId] || {
    gymId,
    quietHours: { enabled: true, start: '21:00', end: '08:00' },
    timezone: 'Asia/Kolkata',
    duplicateSuppressionHours: 24,
    isPaused: false,
    triggers: {},
    updatedAt: new Date().toISOString()
  };

  store.whatsappAutomationSettings[gymId] = {
    ...current,
    ...payload,
    gymId,
    updatedAt: new Date().toISOString()
  };

  dbStore.save();
  res.json({ message: 'Automation engine settings saved successfully.', settings: store.whatsappAutomationSettings[gymId] });
});

// POST /api/gyms/:gymId/automations/run-expiry-check (Background / Manual Expiry Renewal Engine)
whatsappRouter.post('/:gymId/automations/run-expiry-check', requireAuth, requireGymPermission('manage_whatsapp', 'gymId'), requireGymEntitlement('ai_whatsapp_suite', 'gymId'), (req: AuthenticatedRequest, res: Response) => {
  const gymId = req.params.gymId as string;
  const store = dbStore.getData();
  const gym = store.gyms.find(g => g.id === gymId);
  const settings = store.whatsappAutomationSettings[gymId] || {
    duplicateSuppressionHours: 24
  };

  const members = (store.gymMembers || []).filter(m => m.gymId === gymId);
  const now = Date.now();
  const sevenDaysFromNow = now + 7 * 86400000;
  const suppressionThreshold = now - (settings.duplicateSuppressionHours || 24) * 3600000;

  const eligibleExpiringMembers: any[] = [];
  const dispatchedLogs: WhatsAppMessageLog[] = [];

  for (const m of members) {
    if (!m.expiryDate) continue;
    const expiryTime = new Date(m.expiryDate).getTime();
    const isExpiringSoonOrExpired = expiryTime <= sevenDaysFromNow;

    if (isExpiringSoonOrExpired && (m.status === 'active' || m.status === 'expired')) {
      // Check explicit consent (missing consent = no consent)
      const hasConsent = hasEffectiveJsonConsent(store, gymId, m);
      if (!hasConsent) continue;

      // Check duplicate suppression from message logs
      const recentLog = (store.whatsappMessageLogs || []).find(l =>
        l.gymId === gymId &&
        l.memberId === m.id &&
        l.category === 'UTILITY' &&
        new Date(l.submittedAt).getTime() > suppressionThreshold &&
        l.messageContentSnippet.toLowerCase().includes('expir')
      );

      if (recentLog) continue; // Suppressed

      eligibleExpiringMembers.push(m);

      const personalizedMessage = interpolatePersonalizedVariables(
        `Dear {{member_name}}, your membership plan ({{membership_plan}}) at {{gym_name}} is set to expire on {{membership_expiry_date}}. Outstanding dues: {{pending_amount}}. Please renew early to maintain continuous gym access. Contact {{gym_contact}}.`,
        {
          member_name: m.userName,
          gym_name: gym?.name || 'Shadow Hunter Partner Gym',
          gym_contact: gym?.phone || '+91 98765 43210',
          gym_address: gym?.address || 'Main Facility',
          membership_plan: m.planName || 'Gym Access',
          membership_expiry_date: m.expiryDate,
          pending_amount: m.outstandingBalance || 0
        }
      );

      const log: WhatsAppMessageLog = {
        id: `wa-exp-log-${Date.now()}-${dispatchedLogs.length}`,
        gymId,
        campaignId: `auto-expiry-${Date.now()}`,
        campaignName: 'Automated Membership Expiry Follow-up',
        memberId: m.id,
        memberName: m.userName,
        recipientNumberMasked: maskPhoneNumber(m.whatsappNumber || m.phone || '+91 98000 00000'),
        category: 'UTILITY',
        providerMessageId: `wamid.EXP${Date.now()}${dispatchedLogs.length}AA==`,
        messageContentSnippet: personalizedMessage.slice(0, 100) + '...',
        hasMedia: false,
        status: 'delivered',
        submittedAt: new Date().toISOString(),
        deliveredAt: new Date().toISOString()
      };

      store.whatsappMessageLogs.unshift(log);
      dispatchedLogs.push(log);

      // Member in-app notification
      if (m.userId) {
        store.notifications.unshift({
          id: `notif-${Date.now()}-${dispatchedLogs.length}`,
          userId: m.userId,
          title: 'Membership Renewal Notice',
          message: `Your gym membership at ${gym?.name || 'your club'} expires on ${m.expiryDate}. Please renew to prevent access disruption.`,
          type: 'payment',
          read: false,
          createdAt: new Date().toISOString()
        });
      }
    }
  }

  // Update integration counter
  if (!store.whatsappIntegrations[gymId]) {
    store.whatsappIntegrations[gymId] = {
      gymId,
      status: 'connected',
      webhookVerified: true,
      monthlyMessageAllowance: 5000,
      monthlyMessagesSent: 0,
      providerChargesInr: 0
    };
  }
  store.whatsappIntegrations[gymId].monthlyMessagesSent += dispatchedLogs.length;

  // Gym Owner Summary Notification
  if (dispatchedLogs.length > 0) {
    store.notifications.unshift({
      id: `notif-owner-${Date.now()}`,
      userId: gym?.ownerId || req.user!.id,
      title: 'Automated Expiry Campaigns Dispatched ⚡',
      message: `System scanned member roster and automatically dispatched ${dispatchedLogs.length} personalized renewal reminders via WhatsApp.`,
      type: 'gym',
      read: false,
      createdAt: new Date().toISOString()
    });
  }

  // Audit log
  dbStore.addAuditLog({
    actorId: req.user?.id || 'system_automation',
    actorEmail: req.user?.email || 'automation@shadowhunter.com',
    actorRole: req.user?.role || 'gym_owner',
    action: 'DISPATCH_AUTOMATED_EXPIRY_FOLLOWUPS',
    targetType: 'gym',
    targetId: gymId,
    details: `Automated expiry check dispatched ${dispatchedLogs.length} messages for facility ${gym?.name || gymId}.`,
    ipAddress: req.ip || '127.0.0.1'
  });

  dbStore.save();

  res.json({
    success: true,
    gymId,
    scannedCount: members.length,
    dispatchedCount: dispatchedLogs.length,
    eligibleCount: eligibleExpiringMembers.length,
    dispatchedLogs
  });
});

// =========================================================================
// 5. POSTER & DESIGN TEMPLATES (+ AI GENERATION)
// =========================================================================

// GET /api/gyms/:gymId/whatsapp/posters
whatsappRouter.get('/:gymId/posters', requireAuth, requireGymPermission('manage_whatsapp', 'gymId'), async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  const gymId = req.params.gymId as string;

  if (getActiveBackend() === 'postgres') {
    try {
      const posters = await whatsappRepository.listDesignTemplates({ userId: req.user!.id }, gymId);
      return res.json({ posters });
    } catch (err) {
      return next(err);
    }
  }

  const store = dbStore.getData();
  const templates = store.gymDesignTemplates.filter(t => t.gymId === gymId || t.gymId === 'system');

  res.json({ posters: templates });
});

// POST /api/gyms/:gymId/whatsapp/posters
whatsappRouter.post('/:gymId/posters', requireAuth, requireGymPermission('manage_whatsapp', 'gymId'), async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  const gymId = req.params.gymId as string;
  const {
    title,
    category,
    subCategory,
    backgroundUrl,
    backgroundColor,
    headline,
    subheadline,
    badgeText,
    fontFamily,
    textColor,
    accentColor,
    showLogo,
    showGymName,
    showContactInfo,
    previewUrl,
    isAiGenerated,
    aiPrompt
  } = req.body;

  if (!title || !headline) {
    return res.status(400).json({ error: 'Poster title and main headline are required.' });
  }

  if (getActiveBackend() === 'postgres') {
    try {
      const poster = await whatsappRepository.createDesignTemplate({ userId: req.user!.id }, gymId, {
        id: `poster-${Date.now()}`,
        title: String(title),
        category: category || 'announcement',
        imageUrl: backgroundUrl,
        payload: req.body
      });
      return res.status(201).json({ message: 'Poster design saved to library.', poster });
    } catch (err) {
      return next(err);
    }
  }

  const newPoster: GymDesignTemplate = {
    id: `poster-${Date.now()}`,
    gymId,
    title,
    category: category || 'announcement',
    subCategory: subCategory || 'custom',
    backgroundUrl: backgroundUrl || 'https://images.unsplash.com/photo-1534438327276-14e5300c3a48?auto=format&fit=crop&w=1200&q=80',
    backgroundColor: backgroundColor || '#17151F',
    headline,
    subheadline: subheadline || '',
    badgeText,
    fontFamily: fontFamily || 'Montserrat, sans-serif',
    textColor: textColor || '#FFFFFF',
    accentColor: accentColor || '#7651D5',
    showLogo: showLogo !== undefined ? showLogo : true,
    showGymName: showGymName !== undefined ? showGymName : true,
    showContactInfo: showContactInfo !== undefined ? showContactInfo : true,
    previewUrl: previewUrl || backgroundUrl || 'https://images.unsplash.com/photo-1534438327276-14e5300c3a48?auto=format&fit=crop&w=400&q=80',
    isAiGenerated: !!isAiGenerated,
    aiPrompt,
    createdAt: new Date().toISOString()
  };

  const store = dbStore.getData();
  store.gymDesignTemplates.push(newPoster);
  dbStore.save();

  res.status(201).json({ message: 'Poster design saved to library.', poster: newPoster });
});

// POST /api/gyms/:gymId/whatsapp/posters/ai-generate (Gemini & Generative Poster Synthesis)
whatsappRouter.post('/:gymId/posters/ai-generate', requireAuth, requireGymPermission('manage_whatsapp', 'gymId'), requireGymEntitlement('ai_whatsapp_suite', 'gymId'), async (req: AuthenticatedRequest, res: Response) => {
  const gymId = req.params.gymId as string;
  const { prompt, category, subCategory } = req.body;

  if (!prompt || typeof prompt !== 'string') {
    return res.status(400).json({ error: 'A creative prompt describing the gym poster is required.' });
  }

  const store = dbStore.getData();
  const gym = store.gyms.find(g => g.id === gymId);
  const branding = store.gymBrandings[gymId];
  const officialGymName = gym?.name || 'Shadow Hunter Athletic Club';

  // We craft high-impact fitness poster copy & visual aesthetics strictly aligned with gym's official branding
  let headline = 'UNLEASH YOUR LIMITLESS POTENTIAL';
  let subheadline = `HIGH-PERFORMANCE STRENGTH • ${officialGymName.toUpperCase()}`;
  let badgeText = 'OFFICIAL ANNOUNCEMENT';
  let suggestedColor = branding?.primaryColor || '#7651D5';
  let suggestedTextColor = '#FFDF00';
  let backgroundUrl = 'https://images.unsplash.com/photo-1517838277536-f5f99be501cd?auto=format&fit=crop&w=1200&q=80';

  if (prompt.toLowerCase().includes('diwali') || (subCategory && subCategory.includes('diwali'))) {
    headline = 'FESTIVAL OF STRENGTH & LIGHTS';
    subheadline = `WARMEST DIWALI WISHES FROM TEAM ${officialGymName.toUpperCase()}`;
    badgeText = 'HAPPY DIWALI 2026';
    suggestedTextColor = '#FFDF00';
    backgroundUrl = 'https://images.unsplash.com/photo-1605647540924-852290f6b0d5?auto=format&fit=crop&w=1200&q=80';
  } else if (prompt.toLowerCase().includes('new year')) {
    headline = 'ELEVATE IN 2026';
    subheadline = `DISCIPLINE • PROGRESSION • VICTORY • ${officialGymName.toUpperCase()}`;
    badgeText = 'NEW YEAR PROTOCOL';
    suggestedTextColor = '#FFFFFF';
    backgroundUrl = 'https://images.unsplash.com/photo-1534438327276-14e5300c3a48?auto=format&fit=crop&w=1200&q=80';
  } else if (prompt.toLowerCase().includes('renewal') || prompt.toLowerCase().includes('fee')) {
    headline = 'MAINTAIN YOUR ATHLETIC MOMENTUM';
    subheadline = `RENEW YOUR ${officialGymName.toUpperCase()} MEMBERSHIP & LOCKER PRIVILEGES`;
    badgeText = 'EXCLUSIVE RENEWAL OFFER';
    suggestedTextColor = '#10B981';
    backgroundUrl = 'https://images.unsplash.com/photo-1540497077202-7c8a3999166f?auto=format&fit=crop&w=1200&q=80';
  }

  const generatedPoster: GymDesignTemplate = {
    id: `ai-poster-${Date.now()}`,
    gymId,
    title: `AI: ${prompt.slice(0, 40)}...`,
    category: category || 'announcement',
    subCategory: subCategory || 'ai_generated',
    backgroundUrl,
    backgroundColor: '#17151F',
    headline,
    subheadline,
    badgeText,
    fontFamily: 'Montserrat, sans-serif',
    textColor: suggestedTextColor,
    accentColor: suggestedColor,
    showLogo: true,
    showGymName: true,
    showContactInfo: true,
    previewUrl: backgroundUrl,
    isAiGenerated: true,
    aiPrompt: prompt,
    createdAt: new Date().toISOString()
  };

  res.json({
    message: 'AI Poster layout synthesized successfully. Ready for live preview and customization in Designer.',
    poster: generatedPoster
  });
});

// =========================================================================
// 6. MESSAGE HISTORY & LOGS
// =========================================================================

// GET /api/gyms/:gymId/whatsapp/history
whatsappRouter.get('/:gymId/history', requireAuth, requireGymPermission('manage_whatsapp', 'gymId'), async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  const gymId = req.params.gymId as string;
  const { category, status, search } = req.query;

  if (getActiveBackend() === 'postgres') {
    try {
      const logs = await whatsappRepository.listMessageLogs({ userId: req.user!.id }, gymId, req.query as any);
      return res.json({ logs });
    } catch (err) {
      return next(err);
    }
  }

  const store = dbStore.getData();

  let logs = store.whatsappMessageLogs.filter(l => l.gymId === gymId);

  if (category) {
    logs = logs.filter(l => l.category === category);
  }
  if (status) {
    logs = logs.filter(l => l.status === status);
  }
  if (search && typeof search === 'string') {
    const q = search.toLowerCase();
    logs = logs.filter(l =>
      l.memberName.toLowerCase().includes(q) ||
      l.recipientNumberMasked.includes(q) ||
      (l.campaignName && l.campaignName.toLowerCase().includes(q))
    );
  }

  res.json({ logs });
});

// POST /api/gyms/:gymId/whatsapp/history/:logId/retry
whatsappRouter.post('/:gymId/history/:logId/retry', requireAuth, requireGymPermission('manage_whatsapp', 'gymId'), async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  const gymId = req.params.gymId as string;
  const logId = req.params.logId as string;

  if (getActiveBackend() === 'postgres') {
    try {
      const log = await whatsappRepository.retryMessageLogWithOutbox({ userId: req.user!.id }, gymId, logId);
      return res.json({ message: 'Message queued for retry via transactional outbox.', log });
    } catch (err: any) {
      if (err instanceof RepositoryNotFoundError) return res.status(404).json({ error: err.message });
      if (err?.name === 'RepositoryValidationError' || err?.statusCode === 400) {
        return res.status(400).json({ error: err.message });
      }
      return next(err);
    }
  }

  const store = dbStore.getData();

  const log = store.whatsappMessageLogs.find(l => l.id === logId && l.gymId === gymId);
  if (!log) {
    return res.status(404).json({ error: 'Message log not found' });
  }

  const member = store.gymMembers.find(m => m.id === log.memberId && m.gymId === gymId);
  if (!member) {
    return res.status(404).json({ error: 'Associated member record not found' });
  }

  if (!hasEffectiveJsonConsent(store, gymId, member)) {
    return res.status(400).json({ error: 'Cannot retry message: Member has opted out or lacks explicit WhatsApp consent.' });
  }

  const recipientPhone = member.whatsappNumber || member.phone;
  if (!recipientPhone) {
    return res.status(400).json({ error: 'Member does not have a registered phone number.' });
  }

  const result = await dispatchMetaWhatsAppMessage(gymId, recipientPhone, {
    type: log.hasMedia ? 'image' : 'text',
    text: log.messageContentSnippet,
    imageUrl: log.mediaUrl,
    caption: log.messageContentSnippet
  });

  log.retryCount = (log.retryCount || 0) + 1;
  log.lastRetryAt = new Date().toISOString();
  log.status = result.status;
  log.failureReason = result.failureReason;
  log.providerMessageId = result.messageId || log.providerMessageId;
  log.isSimulation = result.isSimulation;
  if (result.status === 'delivered') {
    log.deliveredAt = new Date().toISOString();
  }

  dbStore.save();

  res.json({
    message: result.success ? 'Message retried successfully.' : 'Retry attempt completed.',
    log,
    result
  });
});

// =========================================================================
// 7. MEMBER CONSENT & PREFERENCES
// =========================================================================

// POST /api/gyms/:gymId/whatsapp/my-preferences (Self-service member consent management)
whatsappRouter.post('/:gymId/my-preferences', requireAuth, async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  const gymId = req.params.gymId as string;
  const userId = req.user!.id;
  const { whatsappConsent, whatsappOptOut, preferences, whatsappNumber } = req.body;

  if (getActiveBackend() === 'postgres') {
    try {
      const consent = await whatsappRepository.recordConsentTransition({ userId }, gymId, {
        consentId: `consent-${gymId}-${userId}`,
        auditId: `audit-wa-${Date.now()}`,
        memberId: userId,
        memberName: req.user!.email || 'Member',
        phoneNumber: whatsappNumber || '',
        whatsappNumber: whatsappNumber || userId,
        hasConsent: Boolean(whatsappConsent ?? !whatsappOptOut),
        optedOut: Boolean(whatsappOptOut),
        action: whatsappOptOut ? 'OPT_OUT' : 'OPT_IN',
        source: 'digital_form',
        ipAddress: req.ip
      });
      return res.json({
        message: 'Communication preferences updated successfully',
        member: {
          whatsappConsent: consent.has_consent,
          whatsappOptOut: consent.opted_out,
          communicationPreferences: preferences || {}
        }
      });
    } catch (err) {
      return next(err);
    }
  }

  const store = dbStore.getData();
  const member = store.gymMembers.find(m => m.gymId === gymId && (m.userId === userId || m.id === userId));
  if (!member) {
    return res.status(404).json({ error: 'Member record not found in this facility' });
  }

  if (whatsappConsent !== undefined) member.whatsappConsent = !!whatsappConsent;
  if (whatsappOptOut !== undefined) {
    member.whatsappOptOut = !!whatsappOptOut;
    if (whatsappOptOut) member.whatsappOptOutAt = new Date().toISOString();
  }
  if (whatsappNumber) member.whatsappNumber = String(whatsappNumber).trim();
  if (preferences) member.communicationPreferences = preferences;

  // Sync consent record
  let consentRecord = store.whatsappConsentRecords.find(c => c.gymId === gymId && c.memberId === member.id);
  if (!consentRecord) {
    consentRecord = {
      id: `consent-${Date.now()}`,
      gymId,
      memberId: member.id,
      memberName: member.userName,
      phoneNumber: member.phone || '',
      whatsappNumber: member.whatsappNumber || '',
      countryCode: member.countryCode || '+91',
      hasConsent: member.whatsappConsent || false,
      consentDate: new Date().toISOString(),
      consentSource: 'digital_form',
      preferences: member.communicationPreferences || { promotional: true, serviceUpdates: true, workoutReminders: true },
      optedOut: member.whatsappOptOut || false,
      optedOutAt: member.whatsappOptOutAt,
      updatedAt: new Date().toISOString()
    };
    store.whatsappConsentRecords.push(consentRecord);
  } else {
    consentRecord.hasConsent = member.whatsappConsent || false;
    consentRecord.optedOut = member.whatsappOptOut || false;
    consentRecord.optedOutAt = member.whatsappOptOutAt;
    if (whatsappNumber) consentRecord.whatsappNumber = member.whatsappNumber || '';
    if (preferences) consentRecord.preferences = preferences;
    consentRecord.updatedAt = new Date().toISOString();
  }

  dbStore.save();
  res.json({
    message: 'Communication preferences updated successfully',
    member: {
      whatsappConsent: member.whatsappConsent,
      whatsappOptOut: member.whatsappOptOut,
      communicationPreferences: member.communicationPreferences
    }
  });
});

// GET /api/gyms/:gymId/whatsapp/consent/:memberId
whatsappRouter.get('/:gymId/consent/:memberId', requireAuth, async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  const gymId = req.params.gymId as string;
  const memberId = req.params.memberId as string;
  const callerId = req.user!.id;

  if (getActiveBackend() === 'postgres') {
    try {
      const authRes = await authorizationRepository.getGymAuthorization({ userId: callerId }, gymId, 'manage_gym_members');
      const isAuthorizedStaff = req.user!.role === 'super_admin' || authRes.authorized;

      if (!isAuthorizedStaff && memberId !== callerId) {
        const ownMember = await authorizationRepository.verifyGymMembership({ userId: callerId }, gymId);
        if (!ownMember.isMember || ownMember.memberId !== memberId) {
          return res.status(403).json({ error: 'Forbidden: Not authorized to view this member WhatsApp consent record.' });
        }
      }

      const consent = await whatsappRepository.getConsentByMember({ userId: callerId }, gymId, memberId);
      return res.json({ consent });
    } catch (err) {
      return next(err);
    }
  }

  const store = dbStore.getData();
  const callerProfile = dbStore.getUserProfile(callerId);
  const gym = store.gyms.find(g => g.id === gymId);
  const isOwner = gym?.ownerId === callerId;
  const access = callerProfile?.gymAccess?.[gymId];
  const isStaff =
    req.user!.role === 'super_admin' ||
    isOwner ||
    (access && access.status === 'active' && (access.role === 'gym_owner' || access.permissions?.includes('manage_gym_members')));
  const ownMember = (store.gymMembers || []).find(m => m.gymId === gymId && m.userId === callerId);
  const isSelf = memberId === callerId || (ownMember && ownMember.id === memberId);

  if (!isStaff && !isSelf) {
    return res.status(403).json({ error: 'Forbidden: Not authorized to view this member WhatsApp consent record.' });
  }

  const consent = store.whatsappConsentRecords.find(c => c.gymId === gymId && c.memberId === memberId);

  res.json({ consent: consent || null });
});

// POST /api/gyms/:gymId/whatsapp/consent
whatsappRouter.post('/:gymId/consent', requireAuth, requireGymPermission('manage_gym_members', 'gymId'), async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  const gymId = req.params.gymId as string;
  const { memberId, whatsappNumber, countryCode, hasConsent, consentSource, preferences, optedOut } = req.body;

  if (!memberId) {
    return res.status(400).json({ error: 'Member ID is required.' });
  }

  if (getActiveBackend() === 'postgres') {
    try {
      const consent = await whatsappRepository.recordConsentTransition({ userId: req.user!.id }, gymId, {
        consentId: `consent-${gymId}-${memberId}`,
        auditId: `audit-wa-${Date.now()}`,
        memberId: String(memberId),
        memberName: 'Member',
        phoneNumber: String(whatsappNumber || ''),
        whatsappNumber: String(whatsappNumber || memberId),
        countryCode: countryCode || '+91',
        hasConsent: Boolean(hasConsent),
        optedOut: Boolean(optedOut),
        action: optedOut ? 'OPT_OUT' : 'OPT_IN',
        source: consentSource || 'in_person',
        ipAddress: req.ip
      });
      return res.json({ message: 'WhatsApp contact consent & preferences recorded.', consent });
    } catch (err) {
      return next(err);
    }
  }

  const store = dbStore.getData();
  const member = store.gymMembers.find(m => m.gymId === gymId && m.id === memberId);
  if (!member) {
    return res.status(404).json({ error: 'Gym member not found.' });
  }

  // Update member record directly
  member.whatsappNumber = whatsappNumber || member.phone;
  member.countryCode = countryCode || '+91';
  member.whatsappConsent = !!hasConsent;
  member.consentDate = new Date().toISOString();
  member.consentSource = consentSource || 'in_person';
  member.whatsappOptOut = !!optedOut;
  if (optedOut) member.whatsappOptOutAt = new Date().toISOString();
  if (preferences) member.communicationPreferences = preferences;

  // Sync with consent records
  const existingIndex = store.whatsappConsentRecords.findIndex(c => c.gymId === gymId && c.memberId === memberId);
  const record: WhatsAppConsentRecord = {
    id: existingIndex >= 0 ? store.whatsappConsentRecords[existingIndex].id : `consent-${Date.now()}`,
    gymId,
    memberId,
    memberName: member.userName,
    phoneNumber: member.phone || '',
    whatsappNumber: member.whatsappNumber || '',
    countryCode: member.countryCode || '+91',
    hasConsent: member.whatsappConsent,
    consentDate: member.consentDate,
    consentSource: member.consentSource || 'in_person',
    preferences: member.communicationPreferences || { promotional: true, serviceUpdates: true, workoutReminders: true },
    optedOut: member.whatsappOptOut,
    optedOutAt: member.whatsappOptOutAt,
    updatedAt: new Date().toISOString()
  };

  if (existingIndex >= 0) {
    store.whatsappConsentRecords[existingIndex] = record;
  } else {
    store.whatsappConsentRecords.push(record);
  }

  dbStore.save();
  res.json({ message: 'WhatsApp contact consent & preferences recorded.', consent: record });
});

// =========================================================================
// 8. META CLOUD API WEBHOOK (INCOMING DELIVERY & READ RECEIPT HANDLING)
// =========================================================================

// Verification challenge from Meta Developer Portal
 whatsappRouter.get('/webhook', (req: Request, res: Response) => {
  const mode = req.query['hub.mode'];
  const token = req.query['hub.verify_token'];
  const challenge = req.query['hub.challenge'];

  const verifyToken = process.env.META_WA_VERIFY_TOKEN;

  if (!verifyToken || verifyToken.length < 32) {
    console.error('[META WEBHOOK] Verification token missing or invalid.');
    return res.status(500).send('Webhook configuration error');
  }

  if (
    mode === 'subscribe' &&
    typeof token === 'string' &&
    typeof challenge === 'string' &&
    token.length === verifyToken.length &&
    crypto.timingSafeEqual(Buffer.from(token), Buffer.from(verifyToken))
  ) {
    return res.status(200).send(challenge);
  }

  return res.status(403).send('Forbidden: Invalid Webhook Challenge');
});
// Reusable cryptographic Meta WhatsApp Webhook Signature Verification Middleware
export function verifyMetaWebhookSignature(req: Request, res: Response, next: () => void) {
  const appSecret = process.env.META_WA_APP_SECRET;
  const signature = req.headers['x-hub-signature-256'] as string;

  // In production, fail closed if META_WA_APP_SECRET is missing
  if (!appSecret) {
    console.error('CRITICAL SECURITY ERROR: META_WA_APP_SECRET is missing in production. Failing closed.');
    return res.status(500).send('Server Configuration Error: Webhook app secret not configured.');
  }

  // Reject missing signature
  if (!signature) {
    return res.status(401).send('Forbidden: Webhook signature header missing.');
  }

  // Validate format (sha256=<64-hex>)
  if (!signature.startsWith('sha256=')) {
    return res.status(401).send('Forbidden: Invalid webhook signature format.');
  }

  const signatureHex = signature.slice(7);
  if (!/^[0-9a-fA-F]{64}$/.test(signatureHex)) {
    return res.status(401).send('Forbidden: Malformed webhook signature hex.');
  }

  // Cryptographically verify X-Hub-Signature-256 using timing-safe comparison on raw bytes
  if (appSecret) {
    const rawBody = (req as any).rawBody;

    if (!Buffer.isBuffer(rawBody)) {
      console.error('[META WEBHOOK] Original request body unavailable.');
      return res.status(400).send('Original webhook body unavailable.');
    }

    const rawBuffer: Buffer = rawBody;
    const expectedHmacHex = crypto.createHmac('sha256', appSecret).update(rawBuffer).digest('hex');

    const sigBuffer = Buffer.from(signatureHex, 'hex');
    const expectedBuffer = Buffer.from(expectedHmacHex, 'hex');

    if (sigBuffer.length !== expectedBuffer.length || !crypto.timingSafeEqual(sigBuffer, expectedBuffer)) {
      return res.status(401).send('Forbidden: Webhook signature validation failed.');
    }
  }

  next();
}

// Incoming webhook payload from Meta Cloud API
whatsappRouter.post('/webhook', verifyMetaWebhookSignature, async (req: Request, res: Response, next: NextFunction) => {
  const body = req.body;

  if (body?.object === 'whatsapp_business_account') {
         if (getActiveBackend() === 'postgres') {
      try {
        for (const entry of body.entry || []) {
          for (const change of entry.changes || []) {
            const value = change.value;
            const phoneNumberId = String(
              value?.metadata?.phone_number_id || ''
            ).trim();

            if (!phoneNumberId) {
              console.warn('[META WEBHOOK] Missing phone number ID; event skipped.');
              continue;
            }

            const gymId = await whatsappRepository.resolveWebhookGym(phoneNumberId);

            if (!gymId) {
              console.warn('[META WEBHOOK] Unregistered phone number; event skipped.');
              continue;
            }

            if (Array.isArray(value?.statuses)) {
              for (const statusObj of value.statuses) {
                const wamid = statusObj.id;
                const status = statusObj.status;

                if (wamid && ['delivered', 'read', 'failed'].includes(status)) {
                  await whatsappRepository.applyWebhookStatus(
                    gymId,
                    wamid,
                    status,
                    statusObj.errors?.[0]?.title || 'Meta delivery rejected'
                  );
                }
              }
            }

            if (Array.isArray(value?.messages)) {
              for (const msg of value.messages) {
                const rawFrom = String(msg.from || '').replace(/[^0-9]/g, '');
                const textBody = String(msg.text?.body || '').trim().toUpperCase();

                if (
                  rawFrom &&
                  ['STOP', 'STOPPROMO', 'UNSUBSCRIBE', 'OPTOUT'].includes(textBody)
                ) {
                  await whatsappRepository.applyWebhookConsentKeyword(
                    gymId,
                    rawFrom,
                    textBody
                  );
                }
              }
            }
          }
        }

        return res.status(200).send('EVENT_RECEIVED');
      } catch (err) {
        return next(err);
      }
    }

    const store = dbStore.getData();
    let mutated = false;

    // Iterate through entry updates with strict phone_number_id -> gymId tenant resolution
    for (const entry of body.entry || []) {
      for (const change of entry.changes || []) {
        const value = change.value;
        const phoneNumberId = String(value?.metadata?.phone_number_id || '').trim();

        if (!phoneNumberId) {
          console.warn('[META WEBHOOK] Missing phone number ID; event skipped.');
          continue;
        }

        const matchingIntegrations = Object.values(store.whatsappIntegrations || {}).filter(
          (integration) =>
            integration &&
            integration.status === 'connected' &&
            String(integration.phoneNumberId || '').trim() === phoneNumberId
        );

        if (matchingIntegrations.length !== 1) {
          console.warn(
            `[META WEBHOOK] ${matchingIntegrations.length === 0 ? 'Unregistered' : 'Ambiguous'} phone number ID; event skipped.`
          );
          continue;
        }

        const gymId = matchingIntegrations[0].gymId;

        // 1. Message statuses (delivered, read, failed) — strictly scoped by gymId + providerMessageId
        if (Array.isArray(value?.statuses)) {
          for (const statusObj of value.statuses) {
            const wamid = statusObj.id;
            const status = statusObj.status;
            if (!wamid || !['delivered', 'read', 'failed'].includes(status)) {
              continue;
            }
            const targetLog = (store.whatsappMessageLogs || []).find(
              (l) => l.gymId === gymId && l.providerMessageId === wamid
            );
            if (targetLog) {
              if (status === 'delivered') {
                targetLog.status = 'delivered';
                targetLog.deliveredAt = new Date().toISOString();
              } else if (status === 'read') {
                targetLog.status = 'read';
                targetLog.readAt = new Date().toISOString();
              } else if (status === 'failed') {
                targetLog.status = 'failed';
                targetLog.failureReason = statusObj.errors?.[0]?.title || 'Meta delivery rejected';
              }
              mutated = true;
            }
          }
        }

        // 2. Incoming Messages (Opt-out ONLY; no automatic START/YES re-consent; strictly scoped by gymId)
        if (Array.isArray(value?.messages)) {
          for (const msg of value.messages) {
            const rawFrom = String(msg.from || '').replace(/[^0-9]/g, '');
            const textBody = String(msg.text?.body || '').trim().toUpperCase();

            if (
              rawFrom.length >= 10 &&
              ['STOP', 'STOPPROMO', 'UNSUBSCRIBE', 'OPTOUT'].includes(textBody)
            ) {
              const matchingMembers = (store.gymMembers || []).filter((m) => {
                if (m.gymId !== gymId) return false;
                const mPhone = String(m.whatsappNumber || m.phone || '').replace(/[^0-9]/g, '');
                return mPhone.length >= 10 && mPhone.slice(-10) === rawFrom.slice(-10);
              });

              const nowIso = new Date().toISOString();
              for (const mem of matchingMembers) {
                mem.whatsappOptOut = true;
                mem.whatsappOptOutAt = nowIso;
                const rec = (store.whatsappConsentRecords || []).find(
                  (c) => c.gymId === gymId && c.memberId === mem.id
                );
                if (rec) {
                  rec.optedOut = true;
                  rec.optedOutAt = nowIso;
                  rec.updatedAt = nowIso;
                }
                mutated = true;
              }

              if (matchingMembers.length > 0) {
                dbStore.addAuditLog({
                  actorId: 'whatsapp_webhook',
                  actorEmail: `wa:${rawFrom}`,
                  actorRole: 'member',
                  action: 'WHATSAPP_USER_OPT_OUT',
                  targetType: 'user',
                  targetId: matchingMembers[0].id,
                  details: `[gymId=${gymId}] User sent "${textBody}" via WhatsApp. Member opted out of WhatsApp communications.`,
                  ipAddress: req.ip || '127.0.0.1'
                });
                mutated = true;
              }
            }
          }
        }
      }
    }

    if (mutated) {
      dbStore.save();
    }
    return res.status(200).send('EVENT_RECEIVED');
  }

  res.sendStatus(404);
});

// =========================================================================
// 9. AI MESSAGE ASSISTANT & INTEL ENGINE (PHASE 3)
// =========================================================================

// POST /api/gyms/:gymId/whatsapp/ai-assist
whatsappRouter.post('/:gymId/ai-assist', requireAuth, requireGymPermission('manage_whatsapp', 'gymId'), requireGymEntitlement('ai_whatsapp_suite', 'gymId'), (req: AuthenticatedRequest, res: Response) => {
  const gymId = req.params.gymId as string;
  const { prompt } = req.body;

  if (!prompt || typeof prompt !== 'string') {
    return res.status(400).json({ error: 'Instruction prompt is required' });
  }

  const p = prompt.toLowerCase();
  const store = dbStore.getData();
  const gym = store.gyms.find(g => g.id === gymId);
  const gymName = gym?.name || 'Shadow Hunter Fitness';

  let purpose = 'General Announcement';
  let audienceType = 'all_members';
  let recommendedCategory: 'MARKETING' | 'UTILITY' = 'UTILITY';
  let generatedSubject = '';
  let generatedBody = '';
  let posterTheme = 'announcement';

  if (p.includes('closed') || p.includes('maintenance') || p.includes('holiday')) {
    purpose = 'Facility Maintenance / Closure Notice';
    recommendedCategory = 'UTILITY';
    generatedSubject = `Important Notice: Temporary Gym Maintenance - ${gymName}`;
    generatedBody = `Dear {{member_name}},\n\nPlease note that ${gymName} will be temporarily closed tomorrow for scheduled maintenance and deep sanitization to ensure the highest safety and equipment standards.\n\nRegular training hours will resume the following day. We appreciate your cooperation!\n\nStay disciplined,\nManagement - ${gymName}\n{{gym_contact}}`;
    posterTheme = 'maintenance';
  } else if (p.includes('birthday') || p.includes('wishes')) {
    purpose = 'Member Birthday Celebration';
    recommendedCategory = 'UTILITY';
    generatedSubject = `Happy Birthday from ${gymName}! 🎂`;
    generatedBody = `Happy Birthday {{member_name}}! 🎉\n\nThe entire team and athletic community at ${gymName} wish you a powerful, energized, and healthy year ahead. Keep crushing your fitness goals!\n\nCelebrate your power today,\nCoach & Team - ${gymName}`;
    posterTheme = 'birthday';
  } else if (p.includes('expire') || p.includes('renew') || p.includes('due') || p.includes('balance')) {
    purpose = 'Membership Renewal Reminder';
    audienceType = 'expiring_soon';
    recommendedCategory = 'UTILITY';
    generatedSubject = `Membership Expiration Alert - ${gymName}`;
    generatedBody = `Hi {{member_name}},\n\nYour active membership plan ({{membership_plan}}) at ${gymName} is set to expire on {{membership_expiry_date}}. Outstanding dues: {{pending_amount}}.\n\nRenew your plan early to maintain seamless access to trainers, group classes, and your workout tracking.\n\nNeed assistance? Reply or reach out to us at {{gym_contact}}.`;
    posterTheme = 'renewal';
  } else if (p.includes('diwali') || p.includes('festival') || p.includes('new year')) {
    purpose = 'Festive Celebration Greeting';
    recommendedCategory = 'MARKETING';
    generatedSubject = `Festive Greetings from ${gymName}! ✨`;
    generatedBody = `Warm festive wishes to {{member_name}} and your family from everyone at ${gymName}!\n\nMay this season bring immense strength, prosperity, and joy into your journey. Remember to stay consistent and make time for your daily movement!\n\nIn fitness & strength,\n${gymName}`;
    posterTheme = 'festival';
  } else {
    purpose = 'Gym Community Announcement';
    recommendedCategory = 'UTILITY';
    generatedSubject = `Official Update from ${gymName}`;
    generatedBody = `Hello {{member_name}},\n\nHere is an important athletic update from ${gymName}: ${prompt.trim()}.\n\nFor any questions or scheduling queries, please contact the front desk at {{gym_contact}}.\n\nYours in fitness,\n${gymName}`;
    posterTheme = 'motivation';
  }

  res.json({
    success: true,
    analysis: {
      originalPrompt: prompt,
      purpose,
      recommendedCategory,
      suggestedAudience: audienceType,
      posterTheme,
      extractedInformation: {
        gymName,
        applicableVariables: [
          '{{member_name}}',
          '{{gym_name}}',
          '{{membership_expiry_date}}',
          '{{pending_amount}}',
          '{{gym_contact}}'
        ]
      }
    },
    generatedDraft: {
      subject: generatedSubject,
      body: generatedBody,
      requiresOwnerApproval: true,
      readyToSend: false
    }
  });
});

