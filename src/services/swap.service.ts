import { Pool, PoolClient } from 'pg';
import { POINTS, SWAP_TIERED_ENABLED } from '../config/constants';
import { getPayoutWeekMonday, getSecondsUntilNextMonday } from '../utils';

export interface RecordSwapParams {
  userId: string;
  txHash: string;
  fromToken: string;
  toToken: string;
  notionalUsd: number;
  isCrossChain: boolean;
  isAiRecommended: boolean;
  executedAt: Date;
}

export interface SwapResult {
  points: number;
  weekly_total: number;
  cap_reached: boolean;
}

export class SwapRewardService {
  constructor(private pool: Pool) {}

  async recordSwap(params: RecordSwapParams): Promise<SwapResult> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');

      const weekMonday = getPayoutWeekMonday(params.executedAt);

      // Get weekly totals (swap points + count + daily count)
      const { rows: weeklyRows } = await client.query(
        `SELECT 
           COALESCE(SUM(points_awarded), 0)::int AS weekly_points,
           COUNT(*)::int AS weekly_count,
           COUNT(*) FILTER (WHERE executed_at::date = $3::date)::int AS daily_count
         FROM swap_events
         WHERE user_id = $1
           AND status = 'executed'
           AND DATE_TRUNC('week', executed_at) = DATE_TRUNC('week', $2::timestamptz)`,
        [params.userId, params.executedAt.toISOString(), params.executedAt.toISOString()]
      );

      const weeklyPoints = weeklyRows[0].weekly_points;
      const dailyCount = weeklyRows[0].daily_count;
      const remainingCap = POINTS.SWAP_WEEKLY_CAP_POINTS - weeklyPoints;

      // Cap already reached
      if (remainingCap <= 0) {
        await this._insertSwap(client, params, 0);
        await client.query('COMMIT');
        return { points: 0, weekly_total: weeklyPoints, cap_reached: true };
      }

      // Daily swap limit (tiered model anti-abuse)
      if (SWAP_TIERED_ENABLED && dailyCount >= POINTS.SWAP_MAX_PER_DAY) {
        await this._insertSwap(client, params, 0);
        await client.query('COMMIT');
        return { points: 0, weekly_total: weeklyPoints, cap_reached: false };
      }

      // Anti-abuse: A→B→A pattern detection (same day reverse)
      const { rows: reverseRows } = await client.query(
        `SELECT id FROM swap_events
         WHERE user_id = $1
           AND from_token = $2 AND to_token = $3
           AND executed_at::date = $4::date
           AND status = 'executed'
         LIMIT 1`,
        [params.userId, params.toToken, params.fromToken, params.executedAt.toISOString().split('T')[0]]
      );

      if (reverseRows.length > 0) {
        await this._insertSwap(client, params, 0);
        await client.query('COMMIT');
        return { points: 0, weekly_total: weeklyPoints, cap_reached: false };
      }

      // Calculate points
      let points: number;
      if (SWAP_TIERED_ENABLED) {
        points = this._calcTieredPoints(params.notionalUsd, params.isCrossChain);
      } else {
        points = Math.floor(params.notionalUsd / POINTS.SWAP_USD_PER_POINT);
      }

      // Apply remaining cap
      points = Math.min(points, remainingCap);

      // Record swap
      await this._insertSwap(client, params, points);

      // Log point event (pending)
      if (points > 0) {
        await client.query(
          `INSERT INTO point_events (user_id, event_type, points, metadata, payout_week)
           VALUES ($1, 'swap_reward', $2, $3, $4)`,
          [
            params.userId,
            points,
            JSON.stringify({
              tx_hash: params.txHash,
              notional_usd: params.notionalUsd,
              is_cross_chain: params.isCrossChain,
              is_ai_recommended: params.isAiRecommended,
            }),
            weekMonday,
          ]
        );
      }

      await client.query('COMMIT');
      return {
        points,
        weekly_total: weeklyPoints + points,
        cap_reached: weeklyPoints + points >= POINTS.SWAP_WEEKLY_CAP_POINTS,
      };
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  /**
   * Get swap progress for the current week (for dashboard).
   */
  async getWeeklyProgress(userId: string) {
    const { rows } = await this.pool.query(
      `SELECT 
         COALESCE(SUM(notional_usd), 0)::numeric AS total_notional,
         COALESCE(SUM(points_awarded), 0)::int AS total_points
       FROM swap_events
       WHERE user_id = $1
         AND status = 'executed'
         AND DATE_TRUNC('week', executed_at) = DATE_TRUNC('week', NOW())`,
      [userId]
    );

    return {
      weekly_notional_usd: parseFloat(rows[0].total_notional),
      weekly_cap_usd: POINTS.SWAP_WEEKLY_CAP_USD,
      weekly_points: rows[0].total_points,
      weekly_cap_points: POINTS.SWAP_WEEKLY_CAP_POINTS,
      time_left_seconds: getSecondsUntilNextMonday(),
    };
  }

  // ---- Private ----

  private _calcTieredPoints(usd: number, crossChain: boolean): number {
    for (const tier of POINTS.SWAP_TIERS) {
      if (usd >= tier.min && usd <= tier.max) {
        return crossChain ? tier.cross_chain : tier.points;
      }
    }
    return 0;
  }

  private async _insertSwap(client: PoolClient, params: RecordSwapParams, points: number) {
    await client.query(
      `INSERT INTO swap_events 
       (user_id, tx_hash, from_token, to_token, notional_usd, is_cross_chain,
        is_ai_recommended, points_awarded, status, executed_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'executed', $9)`,
      [
        params.userId,
        params.txHash,
        params.fromToken,
        params.toToken,
        params.notionalUsd,
        params.isCrossChain,
        params.isAiRecommended,
        points,
        params.executedAt.toISOString(),
      ]
    );
  }
}
