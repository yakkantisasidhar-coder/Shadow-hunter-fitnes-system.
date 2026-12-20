// server/src/db/repositories/repoUtils.ts
import { VerifiedDbContext } from '../context.js';

export interface PaginationParams {
  limit?: number;
  offset?: number;
}

export interface NormalizedPagination {
  limit: number;
  offset: number;
}

export function normalizePagination(params?: PaginationParams, maxLimit = 100): NormalizedPagination {
  const rawLimit = Number(params?.limit ?? 50);
  const rawOffset = Number(params?.offset ?? 0);
  const limit = Number.isFinite(rawLimit) ? Math.min(Math.max(1, Math.floor(rawLimit)), maxLimit) : 50;
  const offset = Number.isFinite(rawOffset) ? Math.max(0, Math.floor(rawOffset)) : 0;
  return { limit, offset };
}

export function toIsoString(val: unknown): string {
  if (val instanceof Date) return val.toISOString();
  if (typeof val === 'string') return val;
  return new Date().toISOString();
}

export function assertUserContext(ctx: VerifiedDbContext): string {
  if (!ctx?.userId || !ctx.userId.trim()) {
    throw new RepositoryAuthorizationError('Verified authenticated user context is required.');
  }
  return ctx.userId.trim();
}

export function assertGymContext(ctx: VerifiedDbContext, gymId: string): { userId: string; gymId: string } {
  const userId = assertUserContext(ctx);
  if (!gymId || !gymId.trim()) {
    throw new RepositoryValidationError('Gym facility ID is required.');
  }
  return { userId, gymId: gymId.trim() };
}

export class RepositoryError extends Error {
  public readonly statusCode: number;
  public readonly code: string;

  constructor(message: string, statusCode = 500, code = 'REPO_ERROR') {
    super(message);
    this.name = this.constructor.name;
    this.statusCode = statusCode;
    this.code = code;
  }
}

export class RepositoryValidationError extends RepositoryError {
  constructor(message: string, code = 'VALIDATION_ERROR') {
    super(message, 400, code);
  }
}

export class RepositoryAuthorizationError extends RepositoryError {
  constructor(message: string, code = 'FORBIDDEN') {
    super(message, 403, code);
  }
}

export class RepositoryNotFoundError extends RepositoryError {
  constructor(message: string, code = 'NOT_FOUND') {
    super(message, 404, code);
  }
}

export class RepositoryConflictError extends RepositoryError {
  constructor(message: string, code = 'CONFLICT') {
    super(message, 409, code);
  }
}

export function mapPgError(err: any): Error {
  if (err instanceof RepositoryError) return err;
  const pgCode = err?.code as string | undefined;

  if (pgCode === '42501') {
    return new RepositoryAuthorizationError(err?.message || 'Forbidden: Insufficient database privileges.', '42501');
  }
  if (pgCode === '23505') {
    return new RepositoryConflictError(err?.detail || 'Duplicate record violates uniqueness constraint.', '23505');
  }
  if (pgCode === '23503') {
    return new RepositoryValidationError(err?.detail || 'Referenced entity does not exist or belongs to another gym.', '23503');
  }
  if (pgCode === '23514') {
    return new RepositoryValidationError(err?.message || 'Check constraint violation.', '23514');
  }
  if (pgCode && pgCode.startsWith('SH')) {
    if (pgCode === 'SH001' || pgCode === 'SH002' || pgCode === 'SH003' || pgCode === 'SH014') {
      return new RepositoryConflictError(err.message, pgCode);
    }
    if (pgCode === 'SH004' || pgCode === 'SH013' || pgCode === 'SH016') {
      return new RepositoryNotFoundError(err.message, pgCode);
    }
    if (pgCode === 'SH010' || pgCode === 'SH011' || pgCode === 'SH012' || pgCode === 'SH015' || pgCode === 'SH017' || pgCode === 'SH018' || pgCode === 'SH020') {
      return new RepositoryAuthorizationError(err.message, pgCode);
    }
    return new RepositoryValidationError(err.message, pgCode);
  }

  return err instanceof Error ? err : new RepositoryError(String(err));
}
