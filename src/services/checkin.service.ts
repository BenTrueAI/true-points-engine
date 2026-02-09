import { Pool } from 'pg';
import { POINTS } from '../config/constants';
import { getTodayInTimezone, getPayoutWeekMonday, dayDiff } from '../utils';

export interface CheckInResult {
  success: boolean;
  streak_day: number;
  multiplier: number;
  points: number;
  already_checked_in?: boolean;
}

export class CheckInService {
  constructor(private pool: Pool) {}

  async checkIn(userId: string): Promise<CheckInResult> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');

      // Get user with row lock
      const { rows } = await client.query(
        `SELECT id, current_streak, last_checkin_date, user_timezone, tier
         FROM point_users WHERE id = $1 FOR UPDATE`,
        [userId]
      );

      if (rows.length === 0) throw new Error('User not found');

      const user = rows[0];
      const tz = user.user_timezone || 'UTC';
      const todayStr = getTodayInTimezone(tz);

      // Already checked in today?
      if (user.last_checkin_date === todayStr) {
        await client.query('ROLLBACK');
        return {
          success: false,
          streak_day: user.current_streak,
          multiplier: Math.min(user.current_streak, POINTS.STREAK_MAX_MULTIPLIER),
          points: 0,
          already_checked_in: true,
        };
      }

      // Calculate new streak
      let newStreak: number;
      if (user.last_checkin_date) {
        const diff = dayDiff(user.last_checkin_date, todayStr);
        newStreak = diff === 1 ? user.current_streak + 1 : 1;
      } else {
        newStreak = 1;
      }

      const multiplier = Math.min(newStreak, POINTS.STREAK_MAX_MULTIPLIER);
      const points = POINTS.DAILY_CHECKIN_BASE * multiplier;

      // Update user streak
      await client.query(
        `UPDATE point_users 
         SET current_streak = $1, last_checkin_date = $2, updated_at = NOW()
         WHERE id = $3`,
        [newStreak, todayStr, userId]
      );

      // Log streak record
      await client.query(
        `INSERT INTO user_streaks (user_id, checkin_date, streak_day, multiplier, points_earned)
         VALUES ($1, $2, $3, $4, $5)`,
        [userId, todayStr, newStreak, multiplier, points]
      );

      // Log point event (pending until weekly payout)
      await client.query(
        `INSERT INTO point_events (user_id, event_type, points, metadata, payout_week)
         VALUES ($1, 'daily_checkin', $2, $3, $4)`,
        [
          userId,
          points,
          JSON.stringify({ streak_day: newStreak, multiplier }),
          getPayoutWeekMonday(),
        ]
      );

      await client.query('COMMIT');
      return { success: true, streak_day: newStreak, multiplier, points };
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  /**
   * Get streak details for a user (for dashboard).
   */
  async getStreakInfo(userId: string) {
    const { rows: userRows } = await this.pool.query(
      `SELECT current_streak, last_checkin_date, user_timezone FROM point_users WHERE id = $1`,
      [userId]
    );
    if (userRows.length === 0) throw new Error('User not found');

    const user = userRows[0];
    const tz = user.user_timezone || 'UTC';
    const todayStr = getTodayInTimezone(tz);

    // Last 14 days of check-ins for the calendar
    const { rows: calRows } = await this.pool.query(
      `SELECT checkin_date::text FROM user_streaks
       WHERE user_id = $1 AND checkin_date >= CURRENT_DATE - INTERVAL '14 days'
       ORDER BY checkin_date`,
      [userId]
    );

    const checkedDates = new Set(calRows.map((r) => r.checkin_date));
    const calendar: Array<{ date: string; checked_in: boolean }> = [];

    for (let i = 13; i >= 0; i--) {
      const d = new Date();
      d.setDate(d.getDate() - i);
      const dateStr = d.toISOString().split('T')[0];
      calendar.push({ date: dateStr, checked_in: checkedDates.has(dateStr) });
    }

    // Streak percentile
    const { rows: percRows } = await this.pool.query(
      `SELECT 
         COUNT(*) FILTER (WHERE current_streak > 0) AS active_users,
         COUNT(*) FILTER (
           WHERE current_streak >= (SELECT current_streak FROM point_users WHERE id = $1)
         ) AS users_at_or_above
       FROM point_users`,
      [userId]
    );

    const activeUsers = parseInt(percRows[0].active_users) || 1;
    const usersAtOrAbove = parseInt(percRows[0].users_at_or_above) || 1;
    const topPercent = Math.max(1, Math.round((usersAtOrAbove / activeUsers) * 100));

    return {
      current: user.current_streak,
      multiplier: Math.min(user.current_streak, POINTS.STREAK_MAX_MULTIPLIER),
      checkin_available: user.last_checkin_date !== todayStr,
      next_checkin_at: user.last_checkin_date === todayStr ? todayStr + 'T00:00:00' : null,
      weekly_calendar: calendar,
      top_percent: topPercent,
    };
  }
}
