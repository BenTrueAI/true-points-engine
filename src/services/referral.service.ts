import { Pool } from 'pg';
import { POINTS, APP_BASE_URL } from '../config/constants';
import { generateReferralCode, getPayoutWeekMonday } from '../utils';
import { PointUser } from '../types';

export class ReferralService {
  constructor(private pool: Pool) {}

  /**
   * Register a new user in the points system.
   * Called during your existing signup flow.
   */
  async registerUser(params: {
    walletAddress: string;
    authUserId: string;
    referralCode?: string;
    timezone?: string;
  }): Promise<{ user: PointUser; referral_bonus: number }> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');

      // Generate unique referral code (retry on collision)
      let code = generateReferralCode();
      let attempts = 0;
      while (attempts < 5) {
        const { rows } = await client.query(
          `SELECT id FROM point_users WHERE referral_code = $1`,
          [code]
        );
        if (rows.length === 0) break;
        code = generateReferralCode();
        attempts++;
      }

      // Create points user
      const { rows: userRows } = await client.query(
        `INSERT INTO point_users (wallet_address, auth_user_id, referral_code, user_timezone)
         VALUES ($1, $2, $3, $4)
         RETURNING *`,
        [params.walletAddress, params.authUserId, code, params.timezone || 'UTC']
      );
      const newUser = userRows[0] as PointUser;
      let referralBonus = 0;

      // Apply referral code if provided
      if (params.referralCode) {
        referralBonus = await this._applyReferral(client, newUser, params.referralCode);
      }

      await client.query('COMMIT');
      return { user: newUser, referral_bonus: referralBonus };
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  /**
   * Add a referral code after signup (allowed only before first weekly payout).
   */
  async addReferralCode(userId: string, referralCode: string): Promise<{
    success: boolean;
    error?: string;
    bonus?: number;
  }> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');

      const { rows: userRows } = await client.query(
        `SELECT id, referred_by, wallet_address FROM point_users WHERE id = $1 FOR UPDATE`,
        [userId]
      );

      if (userRows.length === 0) {
        await client.query('ROLLBACK');
        return { success: false, error: 'User not found' };
      }

      if (userRows[0].referred_by) {
        await client.query('ROLLBACK');
        return { success: false, error: 'Already has a referrer' };
      }

      // Check deadline: before first payout
      const { rows: payoutRows } = await client.query(
        `SELECT id FROM weekly_payouts WHERE user_id = $1 LIMIT 1`,
        [userId]
      );
      if (payoutRows.length > 0) {
        await client.query('ROLLBACK');
        return { success: false, error: 'Referral code can only be added before your first weekly payout' };
      }

      const bonus = await this._applyReferral(client, userRows[0] as PointUser, referralCode);
      if (bonus === 0) {
        await client.query('ROLLBACK');
        return { success: false, error: 'Invalid or same-wallet referral code' };
      }

      await client.query('COMMIT');
      return { success: true, bonus };
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  /**
   * Get referral data for dashboard.
   */
  async getReferralData(userId: string) {
    const { rows: userRows } = await this.pool.query(
      `SELECT referral_code, referred_by FROM point_users WHERE id = $1`,
      [userId]
    );
    if (userRows.length === 0) throw new Error('User not found');

    const user = userRows[0];

    // Counts
    const { rows: countRows } = await this.pool.query(
      `SELECT 
         COUNT(*)::int AS total,
         COUNT(*) FILTER (WHERE created_at >= NOW() - INTERVAL '7 days')::int AS new_last_week
       FROM referrals WHERE referrer_id = $1`,
      [userId]
    );

    // Points earned from referrals
    const currentWeek = getPayoutWeekMonday();
    const { rows: ptsRows } = await this.pool.query(
      `SELECT 
         COALESCE(SUM(points), 0)::int AS total,
         COALESCE(SUM(points) FILTER (WHERE payout_week = $2), 0)::int AS last_week
       FROM point_events
       WHERE user_id = $1 AND event_type = 'referral_earning'`,
      [userId, currentWeek]
    );

    // Top 5 referrals
    const { rows: topRows } = await this.pool.query(
      `SELECT pu.wallet_address, pu.total_points, r.is_activated, r.created_at
       FROM referrals r
       JOIN point_users pu ON pu.id = r.referred_id
       WHERE r.referrer_id = $1
       ORDER BY pu.total_points DESC
       LIMIT 5`,
      [userId]
    );

    // Referred by
    let referredBy: string | null = null;
    if (user.referred_by) {
      const { rows } = await this.pool.query(
        `SELECT wallet_address FROM point_users WHERE id = $1`,
        [user.referred_by]
      );
      referredBy = rows[0]?.wallet_address || null;
    }

    return {
      total_referred: countRows[0].total,
      new_last_week: countRows[0].new_last_week,
      earned_points: ptsRows[0].total,
      earned_last_week: ptsRows[0].last_week,
      referral_code: user.referral_code,
      referral_link: `${APP_BASE_URL}/r/${user.referral_code}`,
      referred_by: referredBy,
      top_referrals: topRows.map((r: any) => ({
        wallet_address: r.wallet_address,
        total_points: r.total_points,
        status: r.is_activated ? 'active' as const : 'pending' as const,
        joined_at: r.created_at,
      })),
    };
  }

  // ---- Private ----

  private async _applyReferral(
    client: any,
    user: PointUser,
    referralCode: string
  ): Promise<number> {
    // Find referrer
    const { rows: refRows } = await client.query(
      `SELECT id, wallet_address FROM point_users WHERE referral_code = $1`,
      [referralCode]
    );
    if (refRows.length === 0) return 0;

    const referrer = refRows[0];

    // Anti-abuse: no self-referral
    if (referrer.id === user.id) return 0;
    if (referrer.wallet_address === user.wallet_address) return 0;

    // Set referral relationship
    await client.query(
      `UPDATE point_users SET referred_by = $1, referred_at = NOW() WHERE id = $2`,
      [referrer.id, user.id]
    );

    // Create referral record
    await client.query(
      `INSERT INTO referrals (referrer_id, referred_id) VALUES ($1, $2)
       ON CONFLICT (referred_id) DO NOTHING`,
      [referrer.id, user.id]
    );

    // Award signup bonus (pending)
    await client.query(
      `INSERT INTO point_events (user_id, event_type, points, metadata, payout_week)
       VALUES ($1, 'referral_bonus', $2, $3, $4)`,
      [
        user.id,
        POINTS.REFERRAL_SIGNUP_BONUS,
        JSON.stringify({ referrer_id: referrer.id, referrer_wallet: referrer.wallet_address }),
        getPayoutWeekMonday(),
      ]
    );

    return POINTS.REFERRAL_SIGNUP_BONUS;
  }
}
