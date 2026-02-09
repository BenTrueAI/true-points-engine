import { Router, Request, Response } from 'express';
import { Pool } from 'pg';
import { z } from 'zod';
import {
  CheckInService,
  SwapRewardService,
  ReferralService,
  AchievementService,
  PayoutService,
  DashboardService,
} from '../services';
import { createAuthMiddleware, adminOnly, checkinRateLimit, swapRateLimit } from '../middleware';
import { apiResponse, apiError } from '../utils';

// ============================================================
// Request validation schemas
// ============================================================

const RecordSwapSchema = z.object({
  userId: z.string().uuid(),
  txHash: z.string().min(1),
  fromToken: z.string().min(1),
  toToken: z.string().min(1),
  notionalUsd: z.number().positive(),
  isCrossChain: z.boolean(),
  isAiRecommended: z.boolean(),
  executedAt: z.string().datetime(),
});

const RegisterUserSchema = z.object({
  walletAddress: z.string().min(1),
  authUserId: z.string().min(1),
  referralCode: z.string().optional(),
  timezone: z.string().optional(),
});

const AddReferralCodeSchema = z.object({
  referralCode: z.string().min(1).max(20),
});

const ClaimAchievementSchema = z.object({
  achievementKey: z.string().min(1),
  metadata: z.record(z.any()).optional(),
  customPoints: z.number().int().positive().optional(),
});

const LeaderboardQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(10),
  period: z.enum(['all_time', 'last_week']).default('all_time'),
});

// ============================================================
// Router factory
// ============================================================

export function createPointsRouter(pool: Pool): Router {
  const router = Router();

  // Services
  const checkinService = new CheckInService(pool);
  const swapService = new SwapRewardService(pool);
  const referralService = new ReferralService(pool);
  const achievementService = new AchievementService(pool);
  const payoutService = new PayoutService(pool);
  const dashboardService = new DashboardService(pool);

  // Auth middleware
  const auth = createAuthMiddleware(pool);

  // ========================================================
  // PUBLIC ROUTES (no auth required)
  // ========================================================

  /**
   * POST /register
   * Register a new user in the points system.
   * Called by your main signup flow.
   */
  router.post('/register', async (req: Request, res: Response) => {
    try {
      const body = RegisterUserSchema.parse(req.body);
      const result = await referralService.registerUser(body);
      res.json(apiResponse(result));
    } catch (err: any) {
      if (err.name === 'ZodError') {
        res.status(400).json(apiError(err.errors[0].message, 'VALIDATION_ERROR'));
      } else if (err.code === '23505') {
        res.status(409).json(apiError('User already registered', 'DUPLICATE'));
      } else {
        console.error('Register error:', err);
        res.status(500).json(apiError(err.message));
      }
    }
  });

  // ========================================================
  // AUTHENTICATED ROUTES
  // ========================================================

  /**
   * GET /dashboard
   * Full dashboard data for the authenticated user.
   */
  router.get('/dashboard', auth, async (req: Request, res: Response) => {
    try {
      const data = await dashboardService.getDashboard(req.pointsUser!.id);
      res.json(apiResponse(data));
    } catch (err: any) {
      console.error('Dashboard error:', err);
      res.status(500).json(apiError(err.message));
    }
  });

  /**
   * POST /checkin
   * Daily check-in — fires automatically on authenticated session start.
   */
  router.post('/checkin', auth, checkinRateLimit, async (req: Request, res: Response) => {
    try {
      const result = await checkinService.checkIn(req.pointsUser!.id);
      res.json(apiResponse(result));
    } catch (err: any) {
      console.error('Check-in error:', err);
      res.status(500).json(apiError(err.message));
    }
  });

  /**
   * POST /swap
   * Record a successful chat-triggered swap.
   * Called internally by your swap execution service.
   */
  router.post('/swap', auth, swapRateLimit, async (req: Request, res: Response) => {
    try {
      const body = RecordSwapSchema.parse({
        ...req.body,
        userId: req.pointsUser!.id,
        executedAt: req.body.executedAt || new Date().toISOString(),
      });
      const result = await swapService.recordSwap({
        ...body,
        executedAt: new Date(body.executedAt),
      });
      res.json(apiResponse(result));
    } catch (err: any) {
      if (err.name === 'ZodError') {
        res.status(400).json(apiError(err.errors[0].message, 'VALIDATION_ERROR'));
      } else if (err.code === '23505') {
        res.status(409).json(apiError('Swap already recorded', 'DUPLICATE'));
      } else {
        console.error('Swap error:', err);
        res.status(500).json(apiError(err.message));
      }
    }
  });

  /**
   * GET /leaderboard
   * Paginated leaderboard with user's own entry pinned.
   */
  router.get('/leaderboard', auth, async (req: Request, res: Response) => {
    try {
      const query = LeaderboardQuerySchema.parse(req.query);
      const data = await dashboardService.getLeaderboard({
        ...query,
        userId: req.pointsUser!.id,
      });
      res.json(apiResponse(data));
    } catch (err: any) {
      if (err.name === 'ZodError') {
        res.status(400).json(apiError(err.errors[0].message, 'VALIDATION_ERROR'));
      } else {
        console.error('Leaderboard error:', err);
        res.status(500).json(apiError(err.message));
      }
    }
  });

  /**
   * POST /referral-code
   * Add a referral code after signup (before first payout).
   */
  router.post('/referral-code', auth, async (req: Request, res: Response) => {
    try {
      const body = AddReferralCodeSchema.parse(req.body);
      const result = await referralService.addReferralCode(req.pointsUser!.id, body.referralCode);
      if (!result.success) {
        res.status(400).json(apiError(result.error!, 'REFERRAL_ERROR'));
        return;
      }
      res.json(apiResponse(result));
    } catch (err: any) {
      if (err.name === 'ZodError') {
        res.status(400).json(apiError(err.errors[0].message, 'VALIDATION_ERROR'));
      } else {
        console.error('Referral code error:', err);
        res.status(500).json(apiError(err.message));
      }
    }
  });

  /**
   * POST /achievement
   * Claim a one-time achievement.
   * Can be called from frontend or internally.
   */
  router.post('/achievement', auth, async (req: Request, res: Response) => {
    try {
      const body = ClaimAchievementSchema.parse(req.body);
      const result = await achievementService.claim(
        req.pointsUser!.id,
        body.achievementKey,
        body.metadata || {},
        body.customPoints
      );
      res.json(apiResponse(result));
    } catch (err: any) {
      if (err.name === 'ZodError') {
        res.status(400).json(apiError(err.errors[0].message, 'VALIDATION_ERROR'));
      } else {
        console.error('Achievement error:', err);
        res.status(500).json(apiError(err.message));
      }
    }
  });

  /**
   * GET /achievements
   * List all achievements with claimed status.
   */
  router.get('/achievements', auth, async (req: Request, res: Response) => {
    try {
      const data = await achievementService.getUserAchievements(req.pointsUser!.id);
      res.json(apiResponse(data));
    } catch (err: any) {
      console.error('Achievements error:', err);
      res.status(500).json(apiError(err.message));
    }
  });

  /**
   * GET /referrals
   * Referral data for the authenticated user.
   */
  router.get('/referrals', auth, async (req: Request, res: Response) => {
    try {
      const data = await referralService.getReferralData(req.pointsUser!.id);
      res.json(apiResponse(data));
    } catch (err: any) {
      console.error('Referrals error:', err);
      res.status(500).json(apiError(err.message));
    }
  });

  // ========================================================
  // ADMIN / INTERNAL ROUTES
  // ========================================================

  /**
   * POST /admin/payout
   * Trigger weekly payout manually. Protected by admin key.
   */
  router.post('/admin/payout', adminOnly, async (_req: Request, res: Response) => {
    try {
      const result = await payoutService.runWeeklyPayout();
      res.json(apiResponse(result));
    } catch (err: any) {
      console.error('Payout error:', err);
      res.status(500).json(apiError(err.message));
    }
  });

  /**
   * POST /internal/swap
   * Internal endpoint for your swap service to record swaps.
   * Uses a service-to-service auth key instead of user auth.
   */
  router.post('/internal/swap', adminOnly, async (req: Request, res: Response) => {
    try {
      const body = RecordSwapSchema.parse(req.body);
      const result = await swapService.recordSwap({
        ...body,
        executedAt: new Date(body.executedAt),
      });
      res.json(apiResponse(result));
    } catch (err: any) {
      if (err.name === 'ZodError') {
        res.status(400).json(apiError(err.errors[0].message, 'VALIDATION_ERROR'));
      } else {
        console.error('Internal swap error:', err);
        res.status(500).json(apiError(err.message));
      }
    }
  });

  return router;
}
