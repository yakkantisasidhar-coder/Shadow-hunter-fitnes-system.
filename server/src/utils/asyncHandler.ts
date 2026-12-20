// server/src/utils/asyncHandler.ts
import { Request, Response, NextFunction, RequestHandler } from 'express';

export type AsyncRequestHandler<TReq extends Request = Request> = (
  req: TReq,
  res: Response,
  next: NextFunction
) => Promise<unknown> | unknown;

/**
 * Wraps async Express 4 route handlers so any rejected promise is forwarded
 * to the global Express error-handling middleware via `next(err)`.
 */
export function asyncHandler<TReq extends Request = Request>(
  fn: AsyncRequestHandler<TReq>
): RequestHandler {
  return (req: Request, res: Response, next: NextFunction) => {
    Promise.resolve(fn(req as TReq, res, next)).catch(next);
  };
}
