import { Pool } from 'pg';
import { POINTS } from '../config/constants';
import { getPayoutWeekMonday } from '../utils';

export class AchievementService {
  constructor(private pool: Pool) {}

  /**
   * Claim a one-time achievement for a user.
   * Idempotent: returns already_claimed if duplicate.
   */
  async claim(
    userId: string,
    achievementKey: string,
    metadata: Record<string, any> = {},
    customPoints?: number
  ): Promise<{ success: boolean; points: number; already_claimed?: boolean }> {
    const achievement = POINTS.ACHIEVEMENTS[achievementKey];
    if (!achievement) throw new Error(`Unknown achievement: ${achievementKey}`);

    // Allow custom points for variable-reward achievements (e.g. bug_report: 20-500)
    const points = customPoints ?? achievement.points;

    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');

      // Check for existing claim
      const { rows } = await client.query(
        `SELECT id FROM user_achievements WHERE user_id = $1 AND achievement = $2`,
        [userId, achievementKey]
      );

      if (rows.length > 0) {
        await client.query('ROLLBACK');
        return { success: false, points: 0, already_claimed: true };
      }

      // Record achievement
      await client.query(
        `INSERT INTO user_achievements (user_id, achievement, points_awarded, metadata)
         VALUES ($1, $2, $3, $4)`,
        [userId, achievementKey, points, JSON.stringify(metadata)]
      );

      // Log point event (pending)
      await client.query(
        `INSERT INTO point_events (user_id, event_type, points, metadata, payout_week)
         VALUES ($1, 'one_time_achievement', $2, $3, $4)`,
        [
          userId,
          points,
          JSON.stringify({ achievement: achievementKey, ...metadata }),
          getPayoutWeekMonday(),
        ]
      );

      await client.query('COMMIT');
      return { success: true, points };
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  /**
   * Get all achievements for a user.
   */
  async getUserAchievements(userId: string) {
    const { rows } = await this.pool.query(
      `SELECT achievement, points_awarded, metadata, claimed_at
       FROM user_achievements WHERE user_id = $1
       ORDER BY claimed_at DESC`,
      [userId]
    );

    // Build full list with claimed status
    const claimed = new Set(rows.map((r) => r.achievement));
    const all = Object.entries(POINTS.ACHIEVEMENTS).map(([key, val]) => ({
      key,
      description: val.description,
      points: val.points,
      claimed: claimed.has(key),
      claimed_at: rows.find((r) => r.achievement === key)?.claimed_at || null,
    }));

    return all;
  }
}
