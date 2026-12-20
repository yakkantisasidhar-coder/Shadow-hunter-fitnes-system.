// server/src/db/repositories/whatsappRepository.ts
import { withDbContext, VerifiedDbContext } from '../context.js';
import { outboxRepository } from './outboxRepository.js';
import { encryptToken, decryptToken, isEncryptedTokenEnvelope } from '../../utils/tokenCrypto.js';
import {
  assertGymContext,
  mapPgError,
  normalizePagination,
  PaginationParams,
  RepositoryNotFoundError,
  RepositoryValidationError
} from './repoUtils.js';

/**
 * WhatsApp & Creative Studio Repository.
 *
 * Security Notes:
 * - All queries run inside `withDbContext(ctx)` (RLS-enforced across all 7 WhatsApp tables
 *   and `gym_design_templates`).
 * - `access_token_encrypted` is NEVER returned in read queries (`getIntegrationSafe`).
 * - Token encryption MUST use authenticated encryption (AES-256-GCM with a separately
 *   stored server secret key), NEVER Base64 encoding.
 */
export const whatsappRepository = {
  async getIntegrationSafe(ctx: VerifiedDbContext, gymId: string) {
    const { userId } = assertGymContext(ctx, gymId);
    return withDbContext({ userId, gymId }, async (db) => {
      const res = await db.query(
        `SELECT gym_id, status, phone_number_id, waba_id, display_phone_number,
                verified_name, quality_rating, messaging_limit_tier, webhook_verified,
                monthly_message_allowance, monthly_messages_sent, provider_charges_inr,
                (access_token_encrypted IS NOT NULL AND access_token_encrypted != '') AS has_access_token,
                updated_at
         FROM public.whatsapp_integrations
         WHERE gym_id = $1
         LIMIT 1`,
        [gymId]
      );
      return res.rows[0] || null;
    });
  },

  /**
   * Server-internal only: fetches and decrypts a single gym's own Meta WhatsApp credentials.
   * Never exposed to HTTP responses and never falls back to another gym or global env credentials.
   */
  async getDecryptedDispatchCredentials(gymId: string): Promise<{
    gymId: string;
    phoneNumberId: string;
    accessToken: string;
  }> {
    if (!gymId || !gymId.trim()) {
      throw new RepositoryValidationError('Gym ID is required to resolve WhatsApp dispatch credentials.');
    }
    return withDbContext({ userId: 'system_dispatcher', gymId }, async (db) => {
      const res = await db.query<{
        gym_id: string;
        status: string;
        phone_number_id: string | null;
        access_token_encrypted: string | null;
      }>(
        `SELECT gym_id, status, phone_number_id, access_token_encrypted
         FROM public.whatsapp_integrations
         WHERE gym_id = $1
         LIMIT 1`,
        [gymId]
      );
      const row = res.rows[0];
      if (!row || row.status !== 'connected') {
        throw new RepositoryValidationError(`WhatsApp integration for gym '${gymId}' is not connected.`);
      }
      const phoneNumberId = row.phone_number_id?.trim();
      if (!phoneNumberId || !row.access_token_encrypted || !isEncryptedTokenEnvelope(row.access_token_encrypted)) {
        throw new RepositoryValidationError(`Encrypted WhatsApp credentials are missing or invalid for gym '${gymId}'.`);
      }
      const accessToken = decryptToken(row.access_token_encrypted);
      return {
        gymId: row.gym_id,
        phoneNumberId,
        accessToken
      };
    });
  },

  async isMemberConsentedForDispatch(gymId: string, memberId: string): Promise<boolean> {
    if (!gymId || !memberId) return false;
    return withDbContext({ userId: 'system_outbox', gymId }, async (db) => {
      const res = await db.query<{
        has_consent: boolean | null;
        opted_out: boolean | null;
        m_consent: boolean | null;
        m_opt_out: boolean | null;
      }>(
        `SELECT c.has_consent, c.opted_out, m.whatsapp_consent AS m_consent, m.whatsapp_opt_out AS m_opt_out
         FROM public.gym_members m
         LEFT JOIN public.whatsapp_consent_records c
           ON c.gym_id = m.gym_id AND c.member_id = m.id
         WHERE m.gym_id = $1 AND m.id = $2
         LIMIT 1`,
        [gymId, memberId]
      );
      const row = res.rows[0];
      if (!row) return false;
      const hasConsent = row.has_consent !== null && row.has_consent !== undefined
        ? row.has_consent === true
        : row.m_consent === true;
      const optedOut = row.opted_out !== null && row.opted_out !== undefined
        ? row.opted_out === true
        : row.m_opt_out === true;
      return hasConsent && !optedOut;
    });
  },

  async updateMessageLogDispatchResult(
    gymId: string,
    logId: string,
    update: { status: 'submitted' | 'failed'; providerMessageId?: string | null; failureReason?: string | null }
  ) {
    if (!gymId || !logId) return null;
    return withDbContext({ userId: 'system_outbox', gymId }, async (db) => {
      const res = await db.query(
        `UPDATE public.whatsapp_message_logs
         SET status = $3,
             provider_message_id = COALESCE($4, provider_message_id),
             failure_reason = $5,
             submitted_at = CASE WHEN $3 = 'submitted' THEN NOW() ELSE submitted_at END
         WHERE id = $1 AND gym_id = $2
         RETURNING *`,
        [logId, gymId, update.status, update.providerMessageId ?? null, update.failureReason ?? null]
      );
      return res.rows[0] || null;
    });
  },

  async listTemplates(ctx: VerifiedDbContext, gymId: string) {
    const { userId } = assertGymContext(ctx, gymId);
    return withDbContext({ userId, gymId }, async (db) => {
      const res = await db.query(
        `SELECT * FROM public.whatsapp_templates WHERE gym_id = $1 ORDER BY created_at DESC`,
        [gymId]
      );
      return res.rows;
    });
  },

  async listCampaigns(ctx: VerifiedDbContext, gymId: string, pagination?: PaginationParams) {
    const { userId } = assertGymContext(ctx, gymId);
    const { limit, offset } = normalizePagination(pagination);
    return withDbContext({ userId, gymId }, async (db) => {
      const res = await db.query(
        `SELECT * FROM public.whatsapp_campaigns
         WHERE gym_id = $1
         ORDER BY created_at DESC
         LIMIT $2 OFFSET $3`,
        [gymId, limit, offset]
      );
      return res.rows;
    });
  },

  async listMessageLogs(ctx: VerifiedDbContext, gymId: string, pagination?: PaginationParams) {
    const { userId } = assertGymContext(ctx, gymId);
    const { limit, offset } = normalizePagination(pagination);
    return withDbContext({ userId, gymId }, async (db) => {
      const res = await db.query(
        `SELECT * FROM public.whatsapp_message_logs
         WHERE gym_id = $1
         ORDER BY submitted_at DESC
         LIMIT $2 OFFSET $3`,
        [gymId, limit, offset]
      );
      return res.rows;
    });
  },

  async getAutomationSettings(ctx: VerifiedDbContext, gymId: string) {
    const { userId } = assertGymContext(ctx, gymId);
    return withDbContext({ userId, gymId }, async (db) => {
      const res = await db.query(
        `SELECT * FROM public.whatsapp_automation_settings WHERE gym_id = $1 LIMIT 1`,
        [gymId]
      );
      return res.rows[0] || null;
    });
  },

  /**
   * Transactionally updates consent state in `whatsapp_consent_records` and appends
   * an immutable compliance record to `whatsapp_consent_audit`.
   */
  async recordConsentTransition(
    ctx: VerifiedDbContext,
    gymId: string,
    input: {
      consentId: string;
      auditId: string;
      memberId?: string;
      memberName: string;
      phoneNumber: string;
      whatsappNumber: string;
      countryCode?: string;
      hasConsent: boolean;
      optedOut: boolean;
      action: string;
      source: string;
      ipAddress?: string;
      reason?: string;
    }
  ) {
    const { userId } = assertGymContext(ctx, gymId);
    try {
      return await withDbContext({ userId, gymId }, async (db) => {
        const prevRes = await db.query<{ has_consent: boolean; opted_out: boolean }>(
          `SELECT has_consent, opted_out FROM public.whatsapp_consent_records
           WHERE gym_id = $1 AND whatsapp_number = $2
           FOR UPDATE`,
          [gymId, input.whatsappNumber]
        );
        const prevState = prevRes.rows[0]
          ? { hasConsent: prevRes.rows[0].has_consent, optedOut: prevRes.rows[0].opted_out }
          : null;

        const consentRes = await db.query(
          `INSERT INTO public.whatsapp_consent_records (
             id, gym_id, member_id, member_name, phone_number, whatsapp_number,
             country_code, has_consent, opted_out, consent_date, consent_source, updated_at
           ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, NOW(), $10, NOW())
           ON CONFLICT (gym_id, whatsapp_number) DO UPDATE SET
             has_consent = EXCLUDED.has_consent,
             opted_out = EXCLUDED.opted_out,
             consent_source = EXCLUDED.consent_source,
             updated_at = NOW()
           RETURNING *`,
          [
            input.consentId,
            gymId,
            input.memberId ?? null,
            input.memberName,
            input.phoneNumber,
            input.whatsappNumber,
            input.countryCode ?? '+91',
            input.hasConsent,
            input.optedOut,
            input.source
          ]
        );

        await db.query(
          `INSERT INTO public.whatsapp_consent_audit (
             id, gym_id, member_id, whatsapp_number, previous_state, new_state,
             action, source, ip_address, reason
           ) VALUES ($1, $2, $3, $4, $5::jsonb, $6::jsonb, $7, $8, $9, $10)`,
          [
            input.auditId,
            gymId,
            input.memberId ?? null,
            input.whatsappNumber,
            JSON.stringify(prevState),
            JSON.stringify({ hasConsent: input.hasConsent, optedOut: input.optedOut }),
            input.action,
            input.source,
            input.ipAddress ?? null,
            input.reason ?? null
          ]
        );

        return consentRes.rows[0];
      });
    } catch (err) {
      throw mapPgError(err);
    }
  },

  async listDesignTemplates(ctx: VerifiedDbContext, gymId: string) {
    const { userId } = assertGymContext(ctx, gymId);
    return withDbContext({ userId, gymId }, async (db) => {
      const res = await db.query(
        `SELECT * FROM public.gym_design_templates WHERE gym_id = $1 ORDER BY created_at DESC`,
        [gymId]
      );
      return res.rows;
    });
  },

  async connectIntegration(
    ctx: VerifiedDbContext,
    gymId: string,
    input: {
      phoneNumberId: string;
      wabaId: string;
      accessToken: string;
      displayPhoneNumber?: string;
      verifiedName?: string;
    }
  ) {
    const { userId } = assertGymContext(ctx, gymId);
    const encryptedToken = encryptToken(input.accessToken);
    try {
      return await withDbContext({ userId, gymId }, async (db) => {
        const res = await db.query(
          `INSERT INTO public.whatsapp_integrations (
             gym_id, status, phone_number_id, waba_id, access_token_encrypted,
             display_phone_number, verified_name, quality_rating, messaging_limit_tier,
             webhook_verified, monthly_message_allowance, monthly_messages_sent,
             provider_charges_inr, last_health_check, connected_at, updated_at
           ) VALUES (
             $1, 'connected', $2, $3, $4,
             $5, $6, NULL, NULL,
             FALSE, 5000, 0,
             0, NOW(), NOW(), NOW()
           )
           ON CONFLICT (gym_id) DO UPDATE SET
             status = 'connected',
             phone_number_id = EXCLUDED.phone_number_id,
             waba_id = EXCLUDED.waba_id,
             access_token_encrypted = EXCLUDED.access_token_encrypted,
             display_phone_number = EXCLUDED.display_phone_number,
             verified_name = EXCLUDED.verified_name,
             webhook_verified = FALSE,
             last_health_check = NOW(),
             connected_at = COALESCE(whatsapp_integrations.connected_at, NOW()),
             updated_at = NOW()
           RETURNING gym_id, status, phone_number_id, waba_id, display_phone_number,
                     verified_name, quality_rating, messaging_limit_tier, webhook_verified,
                     monthly_message_allowance, monthly_messages_sent, provider_charges_inr,
                     TRUE AS has_access_token, connected_at, updated_at`,
          [
            gymId,
            input.phoneNumberId.trim(),
            input.wabaId.trim(),
            encryptedToken,
            input.displayPhoneNumber || null,
            input.verifiedName || null
          ]
        );
        return res.rows[0];
      });
    } catch (err) {
      throw mapPgError(err);
    }
  },

  async disconnectIntegration(ctx: VerifiedDbContext, gymId: string) {
    const { userId } = assertGymContext(ctx, gymId);
    return withDbContext({ userId, gymId }, async (db) => {
      const res = await db.query(
        `UPDATE public.whatsapp_integrations
         SET status = 'disconnected',
             access_token_encrypted = NULL,
             webhook_verified = FALSE,
             disconnected_at = NOW(),
             updated_at = NOW()
         WHERE gym_id = $1
         RETURNING gym_id, status, webhook_verified, disconnected_at, updated_at`,
        [gymId]
      );
      return res.rows[0] || { gym_id: gymId, status: 'disconnected' };
    });
  },

  async createTemplate(
    ctx: VerifiedDbContext,
    gymId: string,
    input: {
      id: string;
      name: string;
      category: string;
      language?: string;
      headerType?: string;
      headerTextOrMediaUrl?: string;
      bodyText: string;
      footerText?: string;
      exampleVariables?: unknown[];
    }
  ) {
    const { userId } = assertGymContext(ctx, gymId);
    try {
      return await withDbContext({ userId, gymId }, async (db) => {
        const res = await db.query(
          `INSERT INTO public.whatsapp_templates (
             id, gym_id, name, category, language, header_type,
             header_text_or_media_url, body_text, footer_text, example_variables,
             status, created_at
           ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::jsonb, 'APPROVED', NOW())
           RETURNING *`,
          [
            input.id,
            gymId,
            input.name,
            input.category || 'MARKETING',
            input.language || 'en',
            input.headerType || 'NONE',
            input.headerTextOrMediaUrl ?? null,
            input.bodyText,
            input.footerText ?? null,
            JSON.stringify(input.exampleVariables ?? [])
          ]
        );
        return res.rows[0];
      });
    } catch (err) {
      throw mapPgError(err);
    }
  },

  async upsertAutomationSettings(
    ctx: VerifiedDbContext,
    gymId: string,
    input: Record<string, unknown>
  ) {
    const { userId } = assertGymContext(ctx, gymId);
    try {
      return await withDbContext({ userId, gymId }, async (db) => {
        const res = await db.query(
          `INSERT INTO public.whatsapp_automation_settings (
             gym_id, expiry_reminder_days_before, birthday_wishes_enabled,
             welcome_message_enabled, payment_receipt_enabled,
             class_reminder_hours_before, quiet_hours_start, quiet_hours_end,
             settings_json, updated_at
           ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, NOW())
           ON CONFLICT (gym_id) DO UPDATE SET
             expiry_reminder_days_before = EXCLUDED.expiry_reminder_days_before,
             birthday_wishes_enabled = EXCLUDED.birthday_wishes_enabled,
             welcome_message_enabled = EXCLUDED.welcome_message_enabled,
             payment_receipt_enabled = EXCLUDED.payment_receipt_enabled,
             class_reminder_hours_before = EXCLUDED.class_reminder_hours_before,
             quiet_hours_start = EXCLUDED.quiet_hours_start,
             quiet_hours_end = EXCLUDED.quiet_hours_end,
             settings_json = EXCLUDED.settings_json,
             updated_at = NOW()
           RETURNING *`,
          [
            gymId,
            Number(input.expiryReminderDaysBefore ?? 3),
            Boolean(input.birthdayWishesEnabled ?? true),
            Boolean(input.welcomeMessageEnabled ?? true),
            Boolean(input.paymentReceiptEnabled ?? true),
            Number(input.classReminderHoursBefore ?? 2),
            String(input.quietHoursStart ?? '21:00'),
            String(input.quietHoursEnd ?? '08:00'),
            JSON.stringify(input)
          ]
        );
        return res.rows[0];
      });
    } catch (err) {
      throw mapPgError(err);
    }
  },

  async createDesignTemplate(
    ctx: VerifiedDbContext,
    gymId: string,
    input: { id: string; title: string; category: string; imageUrl?: string; payload?: Record<string, unknown> }
  ) {
    const { userId } = assertGymContext(ctx, gymId);
    try {
      return await withDbContext({ userId, gymId }, async (db) => {
        const res = await db.query(
          `INSERT INTO public.gym_design_templates (id, gym_id, title, category, image_url, design_json, created_at)
           VALUES ($1, $2, $3, $4, $5, $6::jsonb, NOW())
           RETURNING *`,
          [input.id, gymId, input.title, input.category || 'poster', input.imageUrl ?? null, JSON.stringify(input.payload ?? {})]
        );
        return res.rows[0];
      });
    } catch (err) {
      throw mapPgError(err);
    }
  },

  async getConsentByMember(ctx: VerifiedDbContext, gymId: string, memberId: string) {
    const { userId } = assertGymContext(ctx, gymId);
    return withDbContext({ userId, gymId }, async (db) => {
      const res = await db.query(
        `SELECT * FROM public.whatsapp_consent_records
         WHERE gym_id = $1 AND member_id = $2
         LIMIT 1`,
        [gymId, memberId]
      );
      return res.rows[0] || null;
    });
  },

  async dispatchCampaignWithOutbox(
    ctx: VerifiedDbContext,
    gymId: string,
    input: {
      campaignId: string;
      name: string;
      templateId?: string;
      templateName?: string;
      messageText?: string;
      idempotencyKey?: string;
      recipients: Array<{ memberId?: string; memberName?: string; phone: string }>;
    }
  ) {
    const { userId } = assertGymContext(ctx, gymId);
    try {
      return await withDbContext({ userId, gymId }, async (db) => {
        // Re-verify consent & gym membership inside the transaction immediately before enqueueing
        const requestedIds = input.recipients
          .map((r) => r.memberId)
          .filter((id): id is string => typeof id === 'string' && id.trim().length > 0);

        let verifiedRecipients: Array<{ memberId: string; memberName: string; phone: string }> = [];
        if (requestedIds.length > 0) {
          const memberRes = await db.query<{
            id: string;
            user_name: string | null;
            whatsapp_number: string | null;
            phone: string | null;
            whatsapp_consent: boolean | null;
            whatsapp_opt_out: boolean | null;
            rec_has_consent: boolean | null;
            rec_opted_out: boolean | null;
          }>(
            `SELECT m.id,
                    m.user_name,
                    m.whatsapp_number,
                    m.phone,
                    m.whatsapp_consent,
                    m.whatsapp_opt_out,
                    c.has_consent AS rec_has_consent,
                    c.opted_out AS rec_opted_out
             FROM public.gym_members m
             LEFT JOIN public.whatsapp_consent_records c
               ON c.gym_id = m.gym_id AND c.member_id = m.id
             WHERE m.gym_id = $1
               AND m.id = ANY($2::varchar[])`,
            [gymId, requestedIds]
          );

          const verifiedById = new Map<string, { memberId: string; memberName: string; phone: string }>();
          for (const row of memberRes.rows) {
            const hasConsent = row.rec_has_consent !== null && row.rec_has_consent !== undefined
              ? row.rec_has_consent === true
              : row.whatsapp_consent === true;
            const optedOut = row.rec_opted_out !== null && row.rec_opted_out !== undefined
              ? row.rec_opted_out === true
              : row.whatsapp_opt_out === true;
            const phone = (row.whatsapp_number || row.phone || '').trim();
            if (hasConsent && !optedOut && phone.length >= 10) {
              verifiedById.set(row.id, {
                memberId: row.id,
                memberName: row.user_name || 'Member',
                phone
              });
            }
          }

          verifiedRecipients = requestedIds
            .map((id) => verifiedById.get(id))
            .filter((v): v is { memberId: string; memberName: string; phone: string } => Boolean(v));
        }

        const campRes = await db.query(
          `INSERT INTO public.whatsapp_campaigns (
             id, gym_id, name, template_id, total_recipients, status, created_by, created_at
           ) VALUES ($1, $2, $3, $4, $5, 'queued', $6, NOW())
           ON CONFLICT (id) DO NOTHING
           RETURNING *`,
          [input.campaignId, gymId, input.name, input.templateId ?? null, verifiedRecipients.length, userId]
        );

        if (!campRes.rows[0]) {
          // Idempotent replay of an already-created campaign ID
          const existingCamp = await db.query(
            `SELECT * FROM public.whatsapp_campaigns WHERE id = $1 AND gym_id = $2 LIMIT 1`,
            [input.campaignId, gymId]
          );
          if (!existingCamp.rows[0]) {
            throw new RepositoryValidationError('Campaign ID conflict across gyms.');
          }
          return { campaign: existingCamp.rows[0], queuedCount: 0, logs: [], duplicate: true };
        }

        const logs = [];
        for (let i = 0; i < verifiedRecipients.length; i++) {
          const rec = verifiedRecipients[i];
          const logId = `wa-log-${input.campaignId}-${i}`;
          const logRes = await db.query(
            `INSERT INTO public.whatsapp_message_logs (
               id, gym_id, campaign_id, member_id, member_name, recipient_phone,
               template_name, status, submitted_at
             ) VALUES ($1, $2, $3, $4, $5, $6, $7, 'queued', NOW())
             RETURNING *`,
            [logId, gymId, input.campaignId, rec.memberId, rec.memberName, rec.phone, input.templateName ?? null]
          );
          logs.push(logRes.rows[0]);

          await outboxRepository.insertOutboxEvent(db, {
            idempotencyKey: `wa-campaign-${input.idempotencyKey || input.campaignId}-${i}`,
            eventType: input.templateName ? 'whatsapp.send_template' : 'whatsapp.send_message',
            aggregateType: 'whatsapp_message_log',
            aggregateId: logId,
            payload: {
              messageId: logId,
              campaignId: input.campaignId,
              gymId,
              memberId: rec.memberId,
              recipientPhone: rec.phone,
              templateName: input.templateName ?? null,
              messageText: input.messageText ?? null
            },
            gymId,
            userId
          });
        }

        return { campaign: campRes.rows[0], queuedCount: logs.length, logs };
      });
    } catch (err) {
      throw mapPgError(err);
    }
  },

  async retryMessageLogWithOutbox(ctx: VerifiedDbContext, gymId: string, logId: string) {
    const { userId } = assertGymContext(ctx, gymId);
    try {
      return await withDbContext({ userId, gymId }, async (db) => {
        const logRes = await db.query<{
          id: string;
          gym_id: string;
          member_id: string | null;
          recipient_phone: string | null;
          template_name: string | null;
          status: string;
        }>(
          `SELECT id, gym_id, member_id, recipient_phone, template_name, status
           FROM public.whatsapp_message_logs
           WHERE id = $1 AND gym_id = $2
           FOR UPDATE`,
          [logId, gymId]
        );
        const existingLog = logRes.rows[0];
        if (!existingLog) {
          throw new RepositoryNotFoundError(`WhatsApp message log '${logId}' not found.`);
        }

        if (!existingLog.member_id) {
          throw new RepositoryValidationError('Cannot retry message: Associated member record is missing.');
        }

        // Recheck current consent & opt-out state in both whatsapp_consent_records and gym_members
        const consentRes = await db.query<{
          has_consent: boolean | null;
          opted_out: boolean | null;
          m_consent: boolean | null;
          m_opt_out: boolean | null;
        }>(
          `SELECT c.has_consent,
                  c.opted_out,
                  m.whatsapp_consent AS m_consent,
                  m.whatsapp_opt_out AS m_opt_out
           FROM public.gym_members m
           LEFT JOIN public.whatsapp_consent_records c
             ON c.gym_id = m.gym_id AND c.member_id = m.id
           WHERE m.gym_id = $1 AND m.id = $2
           LIMIT 1`,
          [gymId, existingLog.member_id]
        );

        const consentRow = consentRes.rows[0];
        if (!consentRow) {
          throw new RepositoryValidationError('Cannot retry message: Associated gym member not found.');
        }

        const hasConsent = consentRow.has_consent !== null && consentRow.has_consent !== undefined
          ? consentRow.has_consent === true
          : consentRow.m_consent === true;
        const optedOut = consentRow.opted_out !== null && consentRow.opted_out !== undefined
          ? consentRow.opted_out === true
          : consentRow.m_opt_out === true;

        if (!hasConsent || optedOut) {
          throw new RepositoryValidationError('Cannot retry message: Member has opted out or lacks explicit WhatsApp consent.');
        }

        if (existingLog.status === 'queued') {
          return existingLog;
        }

        const res = await db.query(
          `UPDATE public.whatsapp_message_logs
           SET status = 'queued', failure_reason = NULL, submitted_at = NOW()
           WHERE id = $1 AND gym_id = $2
           RETURNING *`,
          [logId, gymId]
        );

        await outboxRepository.insertOutboxEvent(db, {
          idempotencyKey: `wa-retry-${logId}-${res.rows[0].submitted_at instanceof Date ? res.rows[0].submitted_at.getTime() : Date.now()}`,
          eventType: existingLog.template_name ? 'whatsapp.send_template' : 'whatsapp.send_message',
          aggregateType: 'whatsapp_message_log',
          aggregateId: logId,
          payload: {
            messageId: logId,
            gymId,
            memberId: existingLog.member_id,
            recipientPhone: existingLog.recipient_phone ?? null,
            templateName: existingLog.template_name ?? null,
            retry: true
          },
          gymId,
          userId
        });
        return res.rows[0];
      });
    } catch (err) {
      throw mapPgError(err);
    }
  },
    async resolveWebhookGym(phoneNumberId: string): Promise<string | null> {
    const normalizedId = phoneNumberId.trim();
    if (!normalizedId) return null;

    return withDbContext(
      { userId: 'system_webhook', gymId: null },
      async (db) => {
        const result = await db.query<{ gym_id: string | null }>(
          `SELECT app.resolve_whatsapp_webhook_gym($1) AS gym_id`,
          [normalizedId]
        );

        return result.rows[0]?.gym_id ?? null;
      }
    );
  },
    async applyWebhookStatus(
    gymId: string,
    providerMessageId: string,
    status: 'delivered' | 'read' | 'failed',
    failureReason?: string
  ) {
    if (!gymId || !providerMessageId) return null;

    return withDbContext(
      { userId: 'system_webhook', gymId },
      async (db) => {
        const res = await db.query(
          `UPDATE public.whatsapp_message_logs
           SET status = CASE
                 WHEN status = 'read' THEN 'read'
                 WHEN status = 'delivered' AND $3 = 'failed' THEN 'delivered'
                 ELSE $3
               END,
               delivered_at = CASE
                 WHEN $3 = 'delivered' THEN COALESCE(delivered_at, NOW())
                 ELSE delivered_at
               END,
               read_at = CASE
                 WHEN $3 = 'read' THEN COALESCE(read_at, NOW())
                 ELSE read_at
               END,
               failure_reason = CASE
                 WHEN $3 = 'failed' AND status NOT IN ('delivered', 'read')
                 THEN $4
                 ELSE failure_reason
               END
           WHERE gym_id = $1
             AND provider_message_id = $2
           RETURNING *`,
          [gymId, providerMessageId, status, failureReason ?? null]
        );

        return res.rows[0] || null;
      }
    );
  },
    async applyWebhookConsentKeyword(
    gymId: string,
    phoneDigits: string,
    keyword: string
  ) {
    const normalizedPhone = phoneDigits.replace(/[^0-9]/g, '');

    if (!gymId || !normalizedPhone || !['STOP', 'STOPPROMO', 'UNSUBSCRIBE', 'OPTOUT'].includes(keyword)) {
      return null;
    }

    return withDbContext(
      { userId: 'system_webhook', gymId },
      async (db) => {
        const found = await db.query(
          `SELECT id, gym_id, member_id, whatsapp_number, has_consent, opted_out
           FROM public.whatsapp_consent_records
           WHERE gym_id = $1
             AND REGEXP_REPLACE(whatsapp_number, '[^0-9]', '', 'g') = $2
           FOR UPDATE`,
          [gymId, normalizedPhone]
        );

        if (found.rows.length !== 1) {
          if (found.rows.length > 1) {
            throw new Error('Ambiguous WhatsApp consent record; update rejected.');
          }
          return null;
        }

        const row = found.rows[0];
        if (row.opted_out) return row;

        await db.query(
          `UPDATE public.whatsapp_consent_records
           SET opted_out = TRUE,
               opted_out_at = COALESCE(opted_out_at, NOW()),
               updated_at = NOW()
           WHERE id = $1 AND gym_id = $2`,
          [row.id, gymId]
        );

        await db.query(
          `INSERT INTO public.whatsapp_consent_audit (
             id, gym_id, member_id, whatsapp_number,
             previous_state, new_state, action, source, reason
           ) VALUES ($1, $2, $3, $4, $5::jsonb, $6::jsonb,
                     'OPT_OUT', 'whatsapp_webhook', $7)`,
          [
            `audit-wa-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
            gymId,
            row.member_id,
            row.whatsapp_number,
            JSON.stringify({
              hasConsent: row.has_consent,
              optedOut: row.opted_out
            }),
            JSON.stringify({
              hasConsent: row.has_consent,
              optedOut: true
            }),
            `Webhook keyword: ${keyword}`
          ]
        );

        return { ...row, opted_out: true };
      }
    );
  }
};
