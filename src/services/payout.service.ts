import { Pool } from 'pg';
import { POINTS } from '../config/constants';
import { getPayoutWeekMonday } from '../utils';

export interface PayoutResult {
  users_processed: number;
  users_failed: number;
  total_points_distributed: number;
  referral_points_distributed: number;
  payout_week: string;
  duration_ms: number;
}

export class PayoutService {
  constructor(private pool: Pool) {}

  /**
   * Run the weekly payout batch.
   * Settles all pending point_events for the current week,
   * calculates referral kickbacks, and updates user totals.
   *
   * Should run every Monday at 00:00 UTC via cron.
   */
  async runWeeklyPayout(): Promise<PayoutResult> {
    const startTime = Date.now();
    const payoutWeek = getPayoutWeekMonday();

    console.log(`🔄 Starting weekly payout for week ${payoutWeek}...`);

    let usersProcessed = 0;
    let usersFailed = 0;
    let totalDistributed = 0;
    let referralDistributed = 0;

    // Get all users with pending events for this week
    const { rows: pendingUsers } = await this.pool.query(
      `SELECT DISTINCT user_id FROM point_events
       WHERE payout_id IS NULL AND payout_week = $1`,
      [payoutWeek]
    );

    console.log(`  Found ${pendingUsers.length} users with pending events`);

    for (const { user_id: userId } of pendingUsers) {
      const client = await this.pool.connect();
      try {
        await client.query('BEGIN');

        // Lock user row
        await client.query(
          `SELECT id FROM point_users WHERE id = $1 FOR UPDATE`,
          [userId]
        );

        // Aggregate pending events by type
        const { rows: pendingRows } = await client.query(
          `SELECT event_type, SUM(points)::int AS total
           FROM point_events
           WHERE user_id = $1 AND payout_id IS NULL AND payout_week = $2
           GROUP BY event_type`,
          [userId, payoutWeek]
        );

        const breakdown: Record<string, number> = {};
        let weekTotal = 0;
        for (const row of pendingRows) {
          breakdown[row.event_type] = row.total;
          weekTotal += row.total;
        }

        // ---- Calculate referral kickback for this user's referrer ----
        const activityPoints =
          (breakdown['daily_checkin'] || 0) +
          (breakdown['swap_reward'] || 0) +
          (breakdown['one_time_achievement'] || 0);

        const refKickback = await this._processReferralKickback(
          client, userId, activityPoints, weekTotal, payoutWeek
        );
        referralDistributed += refKickback;

        // ---- Create payout record ----
        const { rows: payoutRows } = await client.query(
          `INSERT INTO weekly_payouts 
           (user_id, payout_week, checkin_points, swap_points, referral_earned,
            referral_bonus, achievement_points, social_points, total_points, lifetime_total)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9,
                   (SELECT total_points FROM point_users WHERE id = $1) + $9)
           RETURNING id, lifetime_total`,
          [
            userId,
            payoutWeek,
            breakdown['daily_checkin'] || 0,
            breakdown['swap_reward'] || 0,
            breakdown['referral_earning'] || 0,
            breakdown['referral_bonus'] || 0,
            breakdown['one_time_achievement'] || 0,
            (breakdown['social_share'] || 0) + (breakdown['social_content'] || 0),
            weekTotal,
          ]
        );

        const payoutId = payoutRows[0].id;
        const newLifetime = payoutRows[0].lifetime_total;

        // Mark events as settled
        await client.query(
          `UPDATE point_events SET payout_id = $1
           WHERE user_id = $2 AND payout_id IS NULL AND payout_week = $3`,
          [payoutId, userId, payoutWeek]
        );

        // Update user totals
        await client.query(
          `UPDATE point_users SET
             total_points = $1,
             activity_points = activity_points + $2,
             referral_points = referral_points + $3,
             updated_at = NOW()
           WHERE id = $4`,
          [
            newLifetime,
            activityPoints,
            (breakdown['referral_earning'] || 0) + (breakdown['referral_bonus'] || 0),
            userId,
          ]
        );

        await client.query('COMMIT');
        usersProcessed++;
        totalDistributed += weekTotal;
      } catch (err) {
        await client.query('ROLLBACK');
        usersFailed++;
        console.error(`  ❌ Payout failed for user ${userId}:`, err);
      } finally {
        client.release();
      }
    }

    // Post-payout: anti-abuse checks
    await this._runAbuseChecks(payoutWeek);

    const duration = Date.now() - startTime;

    console.log(`✅ Payout complete:
  Users processed: ${usersProcessed}
  Users failed: ${usersFailed}
  Total points: ${totalDistributed}
  Referral points: ${referralDistributed}
  Duration: ${duration}ms`);

    return {
      users_processed: usersProcessed,
      users_failed: usersFailed,
      total_points_distributed: totalDistributed,
      referral_points_distributed: referralDistributed,
      payout_week: payoutWeek,
      duration_ms: duration,
    };
  }

  // ---- Private ----

  /**
   * Calculate and insert referral kickback for the referrer of this user.
   * Returns the kickback amount.
   */
  private async _processReferralKickback(
    client: any,
    userId: string,
    activityPoints: number,
    weekTotal: number,
    payoutWeek: string
  ): Promise<number> {
    if (activityPoints === 0) return 0;

    // Find referral relationship
    const { rows } = await client.query(
      `SELECT r.referrer_id, r.is_activated, pu.total_points AS referred_lifetime
       FROM referrals r
       JOIN point_users pu ON pu.id = r.referred_id
       WHERE r.referred_id = $1`,
      [userId]
    );

    if (rows.length === 0) return 0;

    const ref = rows[0];
    const projectedLifetime = ref.referred_lifetime + weekTotal;

    // Activate if threshold reached
    if (!ref.is_activated && projectedLifetime >= POINTS.REFERRAL_ACTIVATION_THRESHOLD) {
      await client.query(
        `UPDATE referrals SET is_activated = TRUE, activated_at = NOW()
         WHERE referred_id = $1`,
        [userId]
      );
    }

    // Only pay kickback if activated
    const isNowActive = ref.is_activated || projectedLifetime >= POINTS.REFERRAL_ACTIVATION_THRESHOLD;
    if (!isNowActive) return 0;

    // floor(activityPoints / 10) — 10% kickback
    const kickback = Math.floor(activityPoints / POINTS.REFERRAL_KICKBACK_DIVISOR);
    if (kickback === 0) return 0;

    // Create referral earning event for the REFERRER
    await client.query(
      `INSERT INTO point_events (user_id, event_type, points, metadata, payout_week)
       VALUES ($1, 'referral_earning', $2, $3, $4)`,
      [
        ref.referrer_id,
        kickback,
        JSON.stringify({
          referred_user_id: userId,
          source_activity_points: activityPoints,
        }),
        payoutWeek,
      ]
    );

    // Update referral aggregate
    await client.query(
      `UPDATE referrals SET total_referral_points = total_referral_points + $1
       WHERE referred_id = $2`,
      [kickback, userId]
    );

    return kickback;
  }

  /**
   * Flag suspicious accounts for manual review.
   */
  private async _runAbuseChecks(payoutWeek: string): Promise<void> {
    console.log('  🔍 Running anti-abuse checks...');

    // Flag top 1% weekly earners
    const { rows } = await this.pool.query(
      `WITH weekly_totals AS (
         SELECT user_id, SUM(points)::int AS week_points
         FROM point_events WHERE payout_week = $1
         GROUP BY user_id
       ),
       threshold AS (
         SELECT PERCENTILE_CONT(0.99) WITHIN GROUP (ORDER BY week_points) AS p99
         FROM weekly_totals
       )
       SELECT wt.user_id, wt.week_points
       FROM weekly_totals wt, threshold t
       WHERE wt.week_points > t.p99`,
      [payoutWeek]
    );

    for (const row of rows) {
      await this.pool.query(
        `INSERT INTO abuse_flags (user_id, flag_type, severity, details)
         VALUES ($1, 'top_1_percent', 'medium', $2)`,
        [row.user_id, JSON.stringify({ week_points: row.week_points, payout_week: payoutWeek })]
      );
    }

    // Flag abnormal swap velocity (>5 swaps/day average over the week)
    const { rows: swapFlags } = await this.pool.query(
      `SELECT user_id, COUNT(*)::int AS swap_count
       FROM swap_events
       WHERE DATE_TRUNC('week', executed_at) = DATE_TRUNC('week', $1::date)
         AND status = 'executed'
       GROUP BY user_id
       HAVING COUNT(*) > 15`,
      [payoutWeek]
    );

    for (const row of swapFlags) {
      await this.pool.query(
        `INSERT INTO abuse_flags (user_id, flag_type, severity, details)
         VALUES ($1, 'abnormal_swap_velocity', 'high', $2)`,
        [row.user_id, JSON.stringify({ swap_count: row.swap_count, payout_week: payoutWeek })]
      );
    }

    console.log(`  🔍 Flagged ${rows.length + swapFlags.length} accounts`);
  }
}
