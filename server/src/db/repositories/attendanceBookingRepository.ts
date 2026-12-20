// server/src/db/repositories/attendanceBookingRepository.ts
import { withDbContext, VerifiedDbContext } from '../context.js';
import { outboxRepository } from './outboxRepository.js';
import {
  assertGymContext,
  mapPgError,
  normalizePagination,
  PaginationParams,
  RepositoryAuthorizationError,
  RepositoryNotFoundError,
  RepositoryValidationError
} from './repoUtils.js';

export interface BookGroupClassInput {
  gymId: string;
  classId: string;
  bookingType: 'registered' | 'guest';
  memberId?: string | null;
  guestName?: string | null;
  guestPhone?: string | null;
  guestEmail?: string | null;
}

export const attendanceBookingRepository = {
  async listAttendance(ctx: VerifiedDbContext, gymId: string, date?: string, pagination?: PaginationParams) {
    const { userId } = assertGymContext(ctx, gymId);
    const { limit, offset } = normalizePagination(pagination);
    return withDbContext({ userId, gymId }, async (db) => {
      const params: unknown[] = [gymId];
      let where = 'WHERE gym_id = $1';
      if (date) {
        params.push(date);
        where += ` AND date = $${params.length}::date`;
      }
      params.push(limit, offset);
      const res = await db.query(
        `SELECT * FROM public.gym_attendance
         ${where}
         ORDER BY check_in_time DESC
         LIMIT $${params.length - 1} OFFSET $${params.length}`,
        params
      );
      return res.rows;
    });
  },

  async checkInMember(
    ctx: VerifiedDbContext,
    gymId: string,
    input: { id: string; memberId: string; memberName: string; date?: string }
  ) {
    const { userId } = assertGymContext(ctx, gymId);
    try {
      return await withDbContext({ userId, gymId }, async (db) => {
        const res = await db.query(
          `INSERT INTO public.gym_attendance (id, gym_id, member_id, member_name, check_in_time, date)
           VALUES ($1, $2, $3, $4, NOW(), COALESCE($5::date, CURRENT_DATE))
           RETURNING *`,
          [input.id, gymId, input.memberId, input.memberName, input.date ?? null]
        );
        if (res.rows[0]) {
          await outboxRepository.insertOutboxEvent(db, {
            idempotencyKey: `attendance-checkin-${input.id}`,
            eventType: 'attendance.recorded',
            aggregateType: 'gym_attendance',
            aggregateId: input.id,
            payload: {
              attendanceId: input.id,
              gymId,
              memberId: input.memberId,
              memberName: input.memberName,
              date: input.date ?? null
            },
            gymId,
            userId: input.memberId
          });
        }
        return res.rows[0];
      });
    } catch (err) {
      throw mapPgError(err);
    }
  },

  async checkOutMember(ctx: VerifiedDbContext, gymId: string, attendanceId: string) {
    const { userId } = assertGymContext(ctx, gymId);
    return withDbContext({ userId, gymId }, async (db) => {
      const res = await db.query(
        `UPDATE public.gym_attendance
         SET check_out_time = NOW()
         WHERE id = $1 AND gym_id = $2
         RETURNING *`,
        [attendanceId, gymId]
      );
      if (!res.rows[0]) {
        throw new RepositoryNotFoundError(`Attendance record '${attendanceId}' not found.`);
      }
      return res.rows[0];
    });
  },

  async listGroupClasses(ctx: VerifiedDbContext, gymId: string) {
    const { userId } = assertGymContext(ctx, gymId);
    return withDbContext({ userId, gymId }, async (db) => {
      const res = await db.query(
        `SELECT * FROM public.gym_group_classes
         WHERE gym_id = $1 AND is_active = TRUE
         ORDER BY day_of_week ASC, start_time ASC`,
        [gymId]
      );
      return res.rows;
    });
  },

  /**
   * Executes concurrent row-locked booking via the Task 2 SECURITY DEFINER
   * stored procedure `app.book_group_class(...)` inside `withDbContext`.
   *
   * - Never trusts arbitrary `userId` for registered self-bookings; uses `ctx.userId`.
   * - Prevents capacity overruns (`SH001`) and duplicate enrollments (`SH002`, `SH003`).
   */
  async bookGroupClass(ctx: VerifiedDbContext, input: BookGroupClassInput) {
    const { userId, gymId } = assertGymContext(ctx, input.gymId);

    if (input.bookingType === 'guest' && !input.guestName && !input.guestPhone) {
      throw new RepositoryValidationError('Guest booking requires guestName and guestPhone.');
    }

    try {
      return await withDbContext({ userId, gymId }, async (db) => {
        const res = await db.query<{ result: Record<string, unknown> }>(
          `SELECT app.book_group_class($1, $2, $3, $4, $5, $6, $7, $8) AS result`,
          [
            gymId,
            input.classId,
            input.bookingType === 'registered' ? userId : null,
            input.bookingType === 'registered' ? (input.memberId ?? null) : null,
            input.bookingType === 'guest' ? (input.guestName ?? null) : null,
            input.bookingType === 'guest' ? (input.guestPhone ?? null) : null,
            input.bookingType === 'guest' ? (input.guestEmail ?? null) : null,
            input.bookingType
          ]
        );
        const result = res.rows[0]?.result as Record<string, unknown> | undefined;
        if (result && result.success && result.enrollmentId) {
          await outboxRepository.insertOutboxEvent(db, {
            idempotencyKey: `booking-confirmed-${result.enrollmentId}`,
            eventType: 'booking.class_confirmed',
            aggregateType: 'class_enrollment',
            aggregateId: String(result.enrollmentId),
            payload: {
              enrollmentId: result.enrollmentId,
              classId: input.classId,
              bookingType: input.bookingType,
              memberId: input.memberId ?? null,
              newBookedCount: result.newBookedCount
            },
            gymId,
            userId: input.bookingType === 'registered' ? userId : null
          });
        }
        return result;
      });
    } catch (err) {
      throw mapPgError(err);
    }
  },

  /**
   * Transactionally cancels an active class enrollment while:
   * 1. Locking `gym_group_classes` (`FOR UPDATE`) and `class_enrollments` (`FOR UPDATE`)
   *    in a consistent order to prevent concurrent double-decrement races.
   * 2. Verifying caller ownership (`enrollment.user_id === userId`) or authorized gym staff
   *    (`app.has_gym_role(gymId, 'gym_owner', 'manager', 'receptionist')`).
   * 3. Decrementing `booked_count` ONLY if the enrollment transitioned from `'confirmed'` to `'cancelled'`.
   * 4. Preventing negative `booked_count` (`GREATEST(0, booked_count - 1)`).
   */
  async cancelClassBooking(
    ctx: VerifiedDbContext,
    gymId: string,
    classId: string,
    enrollmentId: string
  ) {
    const { userId } = assertGymContext(ctx, gymId);
    try {
      return await withDbContext({ userId, gymId }, async (db) => {
        // 1. Lock class first (consistent global lock order with app.book_group_class)
        const clsRes = await db.query(
          `SELECT id, booked_count FROM public.gym_group_classes
           WHERE id = $1 AND gym_id = $2
           FOR UPDATE`,
          [classId, gymId]
        );
        if (!clsRes.rows[0]) {
          throw new RepositoryNotFoundError(`Group class '${classId}' not found in gym '${gymId}'.`);
        }

        // 2. Lock enrollment row and verify ownership or staff authorization
        const enrollLookup = await db.query<{
          id: string;
          user_id: string | null;
          status: string;
          is_staff: boolean;
        }>(
          `SELECT id, user_id, status,
                  app.has_gym_role($2, 'gym_owner', 'manager', 'receptionist') AS is_staff
           FROM public.class_enrollments
           WHERE id = $1 AND gym_id = $2 AND class_id = $3
           FOR UPDATE`,
          [enrollmentId, gymId, classId]
        );

        const existing = enrollLookup.rows[0];
        if (!existing) {
          throw new RepositoryNotFoundError(`Enrollment '${enrollmentId}' not found.`);
        }

        if (existing.user_id !== userId && !existing.is_staff) {
          throw new RepositoryAuthorizationError(
            'Forbidden: You are not authorized to cancel another member\'s class enrollment.'
          );
        }

        // 3. Idempotency guard: if already cancelled, do NOT decrement booked_count again
        if (existing.status !== 'confirmed') {
          return {
            cancelled: false,
            alreadyCancelled: existing.status === 'cancelled',
            enrollment: existing
          };
        }

        // 4. Transition confirmed -> cancelled and decrement booked_count atomically
        const enrollRes = await db.query(
          `UPDATE public.class_enrollments
           SET status = 'cancelled'
           WHERE id = $1 AND gym_id = $2 AND class_id = $3 AND status = 'confirmed'
           RETURNING *`,
          [enrollmentId, gymId, classId]
        );

        if (enrollRes.rows[0]) {
          await db.query(
            `UPDATE public.gym_group_classes
             SET booked_count = GREATEST(0, booked_count - 1)
             WHERE id = $1 AND gym_id = $2`,
            [classId, gymId]
          );

          await outboxRepository.insertOutboxEvent(db, {
            idempotencyKey: `booking-cancelled-${enrollmentId}`,
            eventType: 'booking.class_cancelled',
            aggregateType: 'class_enrollment',
            aggregateId: enrollmentId,
            payload: {
              enrollmentId,
              gymId,
              classId,
              cancelledBy: userId
            },
            gymId,
            userId: existing.user_id ?? userId
          });
        }

        return {
          cancelled: Boolean(enrollRes.rows[0]),
          alreadyCancelled: false,
          enrollment: enrollRes.rows[0] || existing
        };
      });
    } catch (err) {
      throw mapPgError(err);
    }
  },

  async listPtPackages(ctx: VerifiedDbContext, gymId: string) {
    const { userId } = assertGymContext(ctx, gymId);
    return withDbContext({ userId, gymId }, async (db) => {
      const res = await db.query(
        `SELECT * FROM public.pt_packages WHERE gym_id = $1 AND is_active = TRUE ORDER BY price_inr ASC`,
        [gymId]
      );
      return res.rows;
    });
  },

  async bookPtSession(
    ctx: VerifiedDbContext,
    gymId: string,
    input: {
      id: string;
      trainerId: string;
      trainerName: string;
      memberId: string;
      memberName: string;
      packageId?: string;
      packageName?: string;
      scheduledAt: string;
      durationMinutes?: number;
    }
  ) {
    const { userId } = assertGymContext(ctx, gymId);
    try {
      return await withDbContext({ userId, gymId }, async (db) => {
        const res = await db.query(
          `INSERT INTO public.pt_sessions (
             id, gym_id, trainer_id, trainer_name, member_id, member_name,
             package_id, package_name, scheduled_at, duration_minutes, status, logged_by
           ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::timestamptz, $10, 'scheduled', $11)
           RETURNING *`,
          [
            input.id,
            gymId,
            input.trainerId,
            input.trainerName,
            input.memberId,
            input.memberName,
            input.packageId ?? null,
            input.packageName ?? null,
            input.scheduledAt,
            input.durationMinutes ?? 60,
            userId
          ]
        );
        return res.rows[0];
      });
    } catch (err) {
      throw mapPgError(err);
    }
  },

  async completePtSession(
    ctx: VerifiedDbContext,
    gymId: string,
    sessionId: string,
    sessionNotes?: string
  ) {
    const { userId } = assertGymContext(ctx, gymId);
    return withDbContext({ userId, gymId }, async (db) => {
      const res = await db.query(
        `UPDATE public.pt_sessions
         SET status = 'completed',
             session_notes = COALESCE($3, session_notes),
             completed_at = NOW(),
             logged_by = $4
         WHERE id = $1 AND gym_id = $2
         RETURNING *`,
        [sessionId, gymId, sessionNotes ?? null, userId]
      );
      if (!res.rows[0]) {
        throw new RepositoryNotFoundError(`PT session '${sessionId}' not found in gym '${gymId}'.`);
      }
      return res.rows[0];
    });
  },

  async createPtPackage(
    ctx: VerifiedDbContext,
    gymId: string,
    input: {
      id: string;
      name: string;
      type?: 'one_on_one' | 'group';
      totalSessions: number;
      priceInr: number;
      validityDays?: number;
      description?: string;
      trainerSpecialtyRequired?: string;
    }
  ) {
    const { userId } = assertGymContext(ctx, gymId);
    try {
      return await withDbContext({ userId, gymId }, async (db) => {
        const res = await db.query(
          `INSERT INTO public.pt_packages (
             id, gym_id, name, type, total_sessions, price_inr, validity_days,
             description, trainer_specialty_required, is_active, created_at
           ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, TRUE, NOW())
           RETURNING *`,
          [
            input.id,
            gymId,
            input.name,
            input.type === 'group' ? 'group' : 'one_on_one',
            input.totalSessions,
            input.priceInr,
            input.validityDays ?? 30,
            input.description ?? '',
            input.trainerSpecialtyRequired ?? null
          ]
        );
        return res.rows[0];
      });
    } catch (err) {
      throw mapPgError(err);
    }
  },

  async updatePtPackage(
    ctx: VerifiedDbContext,
    gymId: string,
    pkgId: string,
    patch: {
      name?: string;
      type?: string;
      totalSessions?: number;
      priceInr?: number;
      validityDays?: number;
      description?: string;
      isActive?: boolean;
    }
  ) {
    const { userId } = assertGymContext(ctx, gymId);
    return withDbContext({ userId, gymId }, async (db) => {
      const res = await db.query(
        `UPDATE public.pt_packages
         SET name = COALESCE($3, name),
             type = COALESCE($4, type),
             total_sessions = COALESCE($5, total_sessions),
             price_inr = COALESCE($6, price_inr),
             validity_days = COALESCE($7, validity_days),
             description = COALESCE($8, description),
             is_active = COALESCE($9, is_active)
         WHERE id = $1 AND gym_id = $2
         RETURNING *`,
        [
          pkgId,
          gymId,
          patch.name ?? null,
          patch.type ?? null,
          patch.totalSessions ?? null,
          patch.priceInr ?? null,
          patch.validityDays ?? null,
          patch.description ?? null,
          patch.isActive ?? null
        ]
      );
      if (!res.rows[0]) {
        throw new RepositoryNotFoundError(`PT package '${pkgId}' not found in gym '${gymId}'.`);
      }
      return res.rows[0];
    });
  },

  async listPtSessions(
    ctx: VerifiedDbContext,
    gymId: string,
    filters?: { trainerId?: string; memberId?: string; status?: string }
  ) {
    const { userId } = assertGymContext(ctx, gymId);
    return withDbContext({ userId, gymId }, async (db) => {
      const params: unknown[] = [gymId];
      let where = 'WHERE gym_id = $1';
      if (filters?.trainerId && filters.trainerId !== 'all') {
        params.push(filters.trainerId);
        where += ` AND trainer_id = $${params.length}`;
      }
      if (filters?.memberId) {
        params.push(filters.memberId);
        where += ` AND member_id = $${params.length}`;
      }
      if (filters?.status && filters.status !== 'all') {
        params.push(filters.status);
        where += ` AND status = $${params.length}`;
      }
      const res = await db.query(
        `SELECT * FROM public.pt_sessions ${where} ORDER BY scheduled_at DESC`,
        params
      );
      return res.rows;
    });
  },

  async cancelPtSession(ctx: VerifiedDbContext, gymId: string, sessionId: string) {
    const { userId } = assertGymContext(ctx, gymId);
    return withDbContext({ userId, gymId }, async (db) => {
      const res = await db.query(
        `UPDATE public.pt_sessions
         SET status = 'cancelled',
             logged_by = $3
         WHERE id = $1 AND gym_id = $2
         RETURNING *`,
        [sessionId, gymId, userId]
      );
      if (!res.rows[0]) {
        throw new RepositoryNotFoundError(`PT session '${sessionId}' not found in gym '${gymId}'.`);
      }
      return res.rows[0];
    });
  }
};
