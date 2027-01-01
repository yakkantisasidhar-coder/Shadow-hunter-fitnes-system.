// server/src/db/repositories/communicationRepository.ts
import { withDbContext, VerifiedDbContext } from '../context.js';
import {
  assertGymContext,
  assertUserContext,
  mapPgError,
  normalizePagination,
  PaginationParams
} from './repoUtils.js';

export const communicationRepository = {
  async listOwnNotifications(ctx: VerifiedDbContext, pagination?: PaginationParams) {
    const userId = assertUserContext(ctx);
    const { limit, offset } = normalizePagination(pagination);
    return withDbContext({ userId, gymId: null }, async (db) => {
      const res = await db.query(
        `SELECT * FROM public.notifications
         WHERE user_id = $1
         ORDER BY created_at DESC
         LIMIT $2 OFFSET $3`,
        [userId, limit, offset]
      );
      return res.rows.map((r: any) => ({
        id: r.id,
        userId: r.user_id || userId,
        title: r.title,
        message: r.message,
        type: r.type || 'system',
        read: Boolean(r.read),
        createdAt: r.created_at,
        link: r.link || undefined
      }));
    });
  },

  async markNotificationRead(ctx: VerifiedDbContext, notificationId: string) {
    const userId = assertUserContext(ctx);
    return withDbContext({ userId, gymId: null }, async (db) => {
      const res = await db.query(
        `UPDATE public.notifications SET read = TRUE WHERE id = $1 AND user_id = $2 RETURNING *`,
        [notificationId, userId]
      );
      const r: any = res.rows[0];
      if (!r) return null;
      return {
        id: r.id,
        userId: r.user_id || userId,
        title: r.title,
        message: r.message,
        type: r.type || 'system',
        read: Boolean(r.read),
        createdAt: r.created_at
      };
    });
  },

  async markAllNotificationsRead(ctx: VerifiedDbContext) {
    const userId = assertUserContext(ctx);
    return withDbContext({ userId, gymId: null }, async (db) => {
      const res = await db.query(
        `UPDATE public.notifications SET read = TRUE WHERE user_id = $1 AND read = FALSE`,
        [userId]
      );
      return res.rowCount ?? 0;
    });
  },

  async deleteOwnNotification(ctx: VerifiedDbContext, notificationId: string) {
    const userId = assertUserContext(ctx);
    return withDbContext({ userId, gymId: null }, async (db) => {
      const res = await db.query(
        `DELETE FROM public.notifications WHERE id = $1 AND user_id = $2 RETURNING id`,
        [notificationId, userId]
      );
      return (res.rowCount ?? 0) > 0;
    });
  },

  async listOwnChatMessages(ctx: VerifiedDbContext, pagination?: PaginationParams) {
    const userId = assertUserContext(ctx);
    const { limit, offset } = normalizePagination(pagination);
    return withDbContext({ userId, gymId: null }, async (db) => {
      const res = await db.query(
        `SELECT * FROM public.chat_messages
         WHERE user_id = $1
         ORDER BY timestamp ASC
         LIMIT $2 OFFSET $3`,
        [userId, limit, offset]
      );
      return res.rows;
    });
  },

  async appendChatMessage(
    ctx: VerifiedDbContext,
    input: { id: string; role: 'user' | 'assistant' | 'system'; content: string }
  ) {
    const userId = assertUserContext(ctx);
    try {
      return await withDbContext({ userId, gymId: null }, async (db) => {
        const res = await db.query(
          `INSERT INTO public.chat_messages (id, user_id, role, content)
           VALUES ($1, $2, $3, $4)
           RETURNING *`,
          [input.id, userId, input.role, input.content]
        );
        return res.rows[0];
      });
    } catch (err) {
      throw mapPgError(err);
    }
  },

  async clearOwnChatHistory(ctx: VerifiedDbContext) {
    const userId = assertUserContext(ctx);
    return withDbContext({ userId, gymId: null }, async (db) => {
      const res = await db.query(`DELETE FROM public.chat_messages WHERE user_id = $1`, [userId]);
      return res.rowCount ?? 0;
    });
  },

  async listGymAnnouncements(ctx: VerifiedDbContext, gymId: string) {
    const { userId } = assertGymContext(ctx, gymId);
    return withDbContext({ userId, gymId }, async (db) => {
      const res = await db.query(
        `SELECT * FROM public.gym_announcements WHERE gym_id = $1 ORDER BY created_at DESC`,
        [gymId]
      );
      return res.rows;
    });
  },

  async createGymAnnouncement(
    ctx: VerifiedDbContext,
    gymId: string,
    input: { id: string; title: string; content: string; priority?: string; author?: string }
  ) {
    const { userId } = assertGymContext(ctx, gymId);
    try {
      return await withDbContext({ userId, gymId }, async (db) => {
        const res = await db.query(
          `INSERT INTO public.gym_announcements (id, gym_id, title, content, priority, author, created_at)
           VALUES ($1, $2, $3, $4, $5, $6, NOW())
           RETURNING *`,
          [input.id, gymId, input.title, input.content, input.priority || 'normal', input.author || 'Gym Administration']
        );
        await db.query(
          `UPDATE public.gyms SET announcements_count = COALESCE(announcements_count, 0) + 1 WHERE id = $1`,
          [gymId]
        );
        return res.rows[0];
      });
    } catch (err) {
      throw mapPgError(err);
    }
  },

  async listGymMessages(ctx: VerifiedDbContext, gymId: string, channel?: string) {
    const { userId } = assertGymContext(ctx, gymId);
    return withDbContext({ userId, gymId }, async (db) => {
      const params: unknown[] = [gymId];
      let where = 'WHERE gym_id = $1';
      if (channel) {
        params.push(channel);
        where += ` AND channel = $${params.length}`;
      }
      const res = await db.query(
        `SELECT * FROM public.gym_messages ${where} ORDER BY created_at ASC`,
        params
      );
      return res.rows;
    });
  },

  async appendGymMessage(
    ctx: VerifiedDbContext,
    gymId: string,
    input: {
      id: string;
      senderName: string;
      senderRole: string;
      channel: 'community' | 'trainer_qa';
      content: string;
      targetTrainerId?: string | null;
      targetTrainerName?: string | null;
    }
  ) {
    const { userId } = assertGymContext(ctx, gymId);
    try {
      return await withDbContext({ userId, gymId }, async (db) => {
        const res = await db.query(
          `INSERT INTO public.gym_messages (
             id, gym_id, sender_id, sender_name, sender_role, channel,
             target_trainer_id, target_trainer_name, content, created_at
           ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, NOW())
           RETURNING *`,
          [
            input.id,
            gymId,
            userId,
            input.senderName,
            input.senderRole,
            input.channel,
            input.targetTrainerId ?? null,
            input.targetTrainerName ?? null,
            input.content
          ]
        );
        return res.rows[0];
      });
    } catch (err) {
      throw mapPgError(err);
    }
  },

  async listDynamicMissions(ctx: VerifiedDbContext) {
    const userId = assertUserContext(ctx);
    return withDbContext({ userId, gymId: null }, async (db) => {
      const res = await db.query(
        `SELECT * FROM public.dynamic_missions WHERE is_active = TRUE ORDER BY created_at DESC`
      );
      return res.rows;
    });
  },

  async listOwnMissionProgress(ctx: VerifiedDbContext) {
    const userId = assertUserContext(ctx);
    return withDbContext({ userId, gymId: null }, async (db) => {
      const res = await db.query(
        `SELECT * FROM public.user_mission_progress WHERE user_id = $1`,
        [userId]
      );
      return res.rows;
    });
  },

  async listOwnPointTransactions(ctx: VerifiedDbContext, pagination?: PaginationParams) {
    const userId = assertUserContext(ctx);
    const { limit, offset } = normalizePagination(pagination);
    return withDbContext({ userId, gymId: null }, async (db) => {
      const res = await db.query(
        `SELECT * FROM public.point_transactions
         WHERE user_id = $1
         ORDER BY timestamp DESC
         LIMIT $2 OFFSET $3`,
        [userId, limit, offset]
      );
      return res.rows;
    });
  },

  async appendAuditLog(
    ctx: VerifiedDbContext,
    entry: {
      id: string;
      actorEmail: string;
      actorRole: string;
      action: string;
      targetType: string;
      targetId: string;
      gymId?: string | null;
      details: string;
      ipAddress?: string;
    }
  ) {
    const userId = assertUserContext(ctx);
    return withDbContext({ userId, gymId: entry.gymId ?? null }, async (db) => {
      const res = await db.query(
        `INSERT INTO public.audit_logs (
           id, actor_id, actor_email, actor_role, action, target_type,
           target_id, gym_id, details, ip_address
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
         RETURNING *`,
        [
          entry.id,
          userId,
          entry.actorEmail,
          entry.actorRole,
          entry.action,
          entry.targetType,
          entry.targetId,
          entry.gymId ?? null,
          entry.details,
          entry.ipAddress ?? null
        ]
      );
      return res.rows[0];
    });
  }
};
