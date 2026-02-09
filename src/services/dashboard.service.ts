import { Pool } from 'pg';
import { POINTS } from '../config/constants';
import { DashboardData, LeaderboardResponse } from '../types';
import { CheckInService } from './checkin.service';
import { SwapRewardService } from './swap.service';
import { ReferralService } from './referral.service';

export class DashboardService {
  private checkinService: CheckInService;
  private swapService: SwapRewardService;
  private referralService: ReferralService;

  constructor(private pool: Pool) {
    this.checkinService = new CheckInService(pool);
    this.swapService = new SwapRewardService(pool);
    this.referralService = new ReferralService(pool);
  }

  /**
   * Full dashboard data for a user — single API call.
   */
  async getDashboard(userId: string): Promise<DashboardData> {
    const [user, rank, streak, swapProgress, referrals, history] = await Promise.all([
      this._getUser(userId),
      this._getRank(userId),
      this.checkinService.getStreakInfo(userId),
      this.swapService.getWeeklyProgress(userId),
      this.referralService.getReferralData(userId),
      this._getPointsHistory(userId),
    ]);

    // Last week earned
    const { rows: payoutRows } = await this.pool.query(
      `SELECT total_points FROM weekly_payouts
       WHERE user_id = $1 ORDER BY payout_week DESC LIMIT 1`,
      [userId]
    );

    return {
      total_points: user.total_points,
      activity_points: user.activity_points,
      referral_points: user.referral_points,
      last_week_earned: payoutRows[0]?.total_points || 0,
      rank,
      streak,
      swap_progress: swapProgress,
      referrals,
      points_history: history,
    };
  }

  /**
   * Leaderboard with pagination and user's own entry pinned.
   */
  async getLeaderboard(params: {
    page: number;
    limit: number;
    period: 'all_time' | 'last_week';
    userId: string;
  }): Promise<LeaderboardResponse> {
    const offset = (params.page - 1) * params.limit;

    if (params.period === 'all_time') {
      return this._allTimeLeaderboard(params.userId, params.limit, offset, params.page);
    } else {
      return this._lastWeekLeaderboard(params.userId, params.limit, offset, params.page);
    }
  }

  // ---- Private helpers ----

  private async _getUser(userId: string) {
    const { rows } = await this.pool.query(
      `SELECT * FROM point_users WHERE id = $1`,
      [userId]
    );
    if (rows.length === 0) throw new Error('User not found');
    return rows[0];
  }

  private async _getRank(userId: string): Promise<number> {
    const { rows } = await this.pool.query(
      `SELECT COUNT(*)::int + 1 AS rank FROM point_users
       WHERE total_points > (SELECT total_points FROM point_users WHERE id = $1)`,
      [userId]
    );
    return rows[0].rank;
  }

  private async _getPointsHistory(userId: string, limit = 50) {
    const { rows } = await this.pool.query(
      `SELECT 
         TO_CHAR(event_at, 'DD.MM.YYYY | HH24:MI') AS date,
         event_type,
         points AS amount
       FROM point_events
       WHERE user_id = $1 AND payout_id IS NOT NULL
       ORDER BY event_at DESC
       LIMIT $2`,
      [userId, limit]
    );

    return rows.map((r: any) => ({
      date: r.date,
      type: POINTS.EVENT_LABELS[r.event_type] || r.event_type,
      amount: r.amount,
    }));
  }

  private async _allTimeLeaderboard(
    userId: string, limit: number, offset: number, page: number
  ): Promise<LeaderboardResponse> {
    // Main leaderboard
    const { rows: entries } = await this.pool.query(
      `WITH ranked AS (
         SELECT id, wallet_address, total_points,
                ROW_NUMBER() OVER (ORDER BY total_points DESC) AS rank
         FROM point_users
       )
       SELECT r.*, COALESCE(wp.total_points, 0)::int AS last_week_points
       FROM ranked r
       LEFT JOIN (
         SELECT user_id, total_points FROM weekly_payouts
         WHERE payout_week = (SELECT MAX(payout_week) FROM weekly_payouts)
       ) wp ON wp.user_id = r.id
       ORDER BY r.rank
       LIMIT $1 OFFSET $2`,
      [limit, offset]
    );

    // User's own entry
    const { rows: userRows } = await this.pool.query(
      `WITH ranked AS (
         SELECT id, wallet_address, total_points,
                ROW_NUMBER() OVER (ORDER BY total_points DESC) AS rank
         FROM point_users
       )
       SELECT r.*, COALESCE(wp.total_points, 0)::int AS last_week_points
       FROM ranked r
       LEFT JOIN (
         SELECT user_id, total_points FROM weekly_payouts
         WHERE payout_week = (SELECT MAX(payout_week) FROM weekly_payouts)
       ) wp ON wp.user_id = r.id
       WHERE r.id = $1`,
      [userId]
    );

    // Total count
    const { rows: countRows } = await this.pool.query(`SELECT COUNT(*)::int AS c FROM point_users`);

    return {
      entries: entries.map((r: any) => ({
        rank: parseInt(r.rank),
        user_id: r.id,
        wallet_address: r.wallet_address,
        total_points: r.total_points,
        last_week_points: r.last_week_points,
      })),
      user_entry: {
        rank: parseInt(userRows[0]?.rank || '0'),
        user_id: userId,
        wallet_address: userRows[0]?.wallet_address || '',
        total_points: userRows[0]?.total_points || 0,
        last_week_points: userRows[0]?.last_week_points || 0,
      },
      total_users: countRows[0].c,
      page,
      total_pages: Math.ceil(countRows[0].c / limit),
    };
  }

  private async _lastWeekLeaderboard(
    userId: string, limit: number, offset: number, page: number
  ): Promise<LeaderboardResponse> {
    const { rows: entries } = await this.pool.query(
      `WITH last_week AS (
         SELECT user_id, total_points,
                ROW_NUMBER() OVER (ORDER BY total_points DESC) AS rank
         FROM weekly_payouts
         WHERE payout_week = (SELECT MAX(payout_week) FROM weekly_payouts)
       )
       SELECT lw.*, pu.wallet_address, pu.total_points AS lifetime_points
       FROM last_week lw
       JOIN point_users pu ON pu.id = lw.user_id
       ORDER BY lw.rank
       LIMIT $1 OFFSET $2`,
      [limit, offset]
    );

    const { rows: userRows } = await this.pool.query(
      `WITH last_week AS (
         SELECT user_id, total_points,
                ROW_NUMBER() OVER (ORDER BY total_points DESC) AS rank
         FROM weekly_payouts
         WHERE payout_week = (SELECT MAX(payout_week) FROM weekly_payouts)
       )
       SELECT lw.*, pu.wallet_address, pu.total_points AS lifetime_points
       FROM last_week lw
       JOIN point_users pu ON pu.id = lw.user_id
       WHERE lw.user_id = $1`,
      [userId]
    );

    const { rows: countRows } = await this.pool.query(
      `SELECT COUNT(*)::int AS c FROM weekly_payouts
       WHERE payout_week = (SELECT MAX(payout_week) FROM weekly_payouts)`
    );

    return {
      entries: entries.map((r: any) => ({
        rank: parseInt(r.rank),
        user_id: r.user_id,
        wallet_address: r.wallet_address,
        total_points: r.lifetime_points,
        last_week_points: r.total_points,
      })),
      user_entry: {
        rank: parseInt(userRows[0]?.rank || '0'),
        user_id: userId,
        wallet_address: userRows[0]?.wallet_address || '',
        total_points: userRows[0]?.lifetime_points || 0,
        last_week_points: userRows[0]?.total_points || 0,
      },
      total_users: countRows[0].c,
      page,
      total_pages: Math.ceil(countRows[0].c / limit),
    };
  }
}
