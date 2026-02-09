import { Request, Response, NextFunction } from 'express';
import { RateLimiterMemory } from 'rate-limiter-flexible';
import { config } from '../config';

// General API rate limiter (per user)
const generalLimiter = new RateLimiterMemory({
  points: config.rateLimit.burst,        // max requests
  duration: 1,                            // per second
  keyPrefix: 'points_api',
});

// Check-in rate limiter (1 per 10 seconds per user — prevent spam clicks)
const checkinLimiter = new RateLimiterMemory({
  points: 1,
  duration: 10,
  keyPrefix: 'points_checkin',
});

// Swap recording rate limiter (5 per minute per user)
const swapLimiter = new RateLimiterMemory({
  points: 5,
  duration: 60,
  keyPrefix: 'points_swap',
});

/**
 * General rate limit middleware.
 */
export async function rateLimit(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const key = req.pointsUser?.id || req.ip || 'anonymous';
    await generalLimiter.consume(key);
    next();
  } catch {
    res.status(429).json({
      success: false,
      error: { message: 'Too many requests', code: 'RATE_LIMITED' },
    });
  }
}

/**
 * Check-in specific rate limiter.
 */
export async function checkinRateLimit(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const key = req.pointsUser?.id || req.ip || 'anonymous';
    await checkinLimiter.consume(key);
    next();
  } catch {
    res.status(429).json({
      success: false,
      error: { message: 'Check-in rate limited. Try again in a few seconds.', code: 'CHECKIN_RATE_LIMITED' },
    });
  }
}

/**
 * Swap recording rate limiter.
 */
export async function swapRateLimit(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const key = req.pointsUser?.id || req.ip || 'anonymous';
    await swapLimiter.consume(key);
    next();
  } catch {
    res.status(429).json({
      success: false,
      error: { message: 'Swap recording rate limited', code: 'SWAP_RATE_LIMITED' },
    });
  }
}
