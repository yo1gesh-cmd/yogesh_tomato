import { ipKeyGenerator, rateLimit } from 'express-rate-limit';
import { ApiError } from './errors.js';

// Limit requests per minute. Counts per user when logged in, otherwise per IP.
// Counts are kept in memory, so each running copy of the app counts on its own.
export const limit = (perMinute) =>
  rateLimit({
    windowMs: 60_000,
    limit: perMinute,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    keyGenerator: (req) => req.user?.id || ipKeyGenerator(req.ip),
    handler: (req, res, next) =>
      next(new ApiError(429, 'TOO_MANY_REQUESTS', 'Too many requests. Please wait a little and try again')),
  });
