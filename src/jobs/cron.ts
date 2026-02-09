import cron from 'node-cron';
import { Pool } from 'pg';
import { config } from '../config';
import { PayoutService } from '../services';

/**
 * Initialize all scheduled jobs.
 */
export function initCronJobs(pool: Pool): void {
  const payoutService = new PayoutService(pool);

  // ---- Weekly Payout ----
  // Default: Every Monday at 00:00 UTC
  // Configured via PAYOUT_CRON env variable
  const payoutJob = cron.schedule(
    config.payout.cron,
    async () => {
      console.log(`\n${'='.repeat(60)}`);
      console.log(`⏰ Weekly payout cron triggered at ${new Date().toISOString()}`);
      console.log(`${'='.repeat(60)}\n`);

      try {
        const result = await payoutService.runWeeklyPayout();
        console.log('📊 Payout result:', JSON.stringify(result, null, 2));
      } catch (err) {
        console.error('💥 Payout cron failed:', err);
        // In production, send an alert to your monitoring system:
        // await alertService.send('PAYOUT_FAILED', err);
      }
    },
    {
      timezone: 'UTC',
      scheduled: true,
    }
  );

  console.log(`⏰ Weekly payout cron scheduled: ${config.payout.cron} (UTC)`);

  // ---- Streak Reset Warning (optional) ----
  // Runs daily at 22:00 UTC — could trigger push notifications
  // to users about to lose their streak
  const streakWarningJob = cron.schedule(
    '0 22 * * *',
    async () => {
      try {
        const { rows } = await pool.query(
          `SELECT id, wallet_address, current_streak, user_timezone
           FROM point_users
           WHERE current_streak >= 7
             AND last_checkin_date < CURRENT_DATE
             AND last_checkin_date >= CURRENT_DATE - INTERVAL '1 day'`
        );

        if (rows.length > 0) {
          console.log(`⚠️ ${rows.length} users at risk of losing streaks >= 7 days`);
          // In production: trigger push notifications or emails
          // for (const user of rows) {
          //   await notificationService.send(user.id, 'STREAK_WARNING', {
          //     streak: user.current_streak,
          //   });
          // }
        }
      } catch (err) {
        console.error('Streak warning cron error:', err);
      }
    },
    {
      timezone: 'UTC',
      scheduled: true,
    }
  );

  console.log(`⏰ Streak warning cron scheduled: daily at 22:00 UTC`);

  // ---- Anti-abuse daily scan (optional) ----
  // Quick daily check for suspicious patterns
  const abuseScanJob = cron.schedule(
    '0 6 * * *',
    async () => {
      try {
        // Check for users with >3 swaps today (if tiered model)
        const { rows } = await pool.query(
          `SELECT user_id, COUNT(*) AS count
           FROM swap_events
           WHERE executed_at::date = CURRENT_DATE AND status = 'executed'
           GROUP BY user_id
           HAVING COUNT(*) > 5`
        );

        for (const row of rows) {
          await pool.query(
            `INSERT INTO abuse_flags (user_id, flag_type, severity, details)
             VALUES ($1, 'daily_swap_spike', 'low', $2)`,
            [row.user_id, JSON.stringify({ count: row.count, date: new Date().toISOString() })]
          );
        }

        if (rows.length > 0) {
          console.log(`🔍 Daily scan: flagged ${rows.length} users for swap volume`);
        }
      } catch (err) {
        console.error('Abuse scan cron error:', err);
      }
    },
    {
      timezone: 'UTC',
      scheduled: true,
    }
  );

  console.log(`⏰ Anti-abuse scan cron scheduled: daily at 06:00 UTC`);

  // Graceful shutdown
  process.on('SIGTERM', () => {
    payoutJob.stop();
    streakWarningJob.stop();
    abuseScanJob.stop();
    console.log('🛑 Cron jobs stopped');
  });
}
