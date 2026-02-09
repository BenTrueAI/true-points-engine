/**
 * Rollback the last migration.
 * Usage: npm run migrate:down
 */

import { pool, checkDbConnection, shutdownDb } from '../config/database';

async function migrateDown() {
  const ok = await checkDbConnection();
  if (!ok) process.exit(1);

  // Get last applied migration
  const { rows } = await pool.query(
    `SELECT filename FROM _migrations ORDER BY id DESC LIMIT 1`
  );

  if (rows.length === 0) {
    console.log('No migrations to rollback.');
    await shutdownDb();
    return;
  }

  const lastMigration = rows[0].filename;
  console.log(`Rolling back: ${lastMigration}`);

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    // For 001_initial_schema.sql, drop everything
    if (lastMigration.includes('001_initial_schema')) {
      await client.query(`
        DROP VIEW IF EXISTS user_weekly_swap_summary CASCADE;
        DROP VIEW IF EXISTS leaderboard CASCADE;
        DROP TABLE IF EXISTS abuse_flags CASCADE;
        DROP TABLE IF EXISTS user_achievements CASCADE;
        DROP TABLE IF EXISTS weekly_payouts CASCADE;
        DROP TABLE IF EXISTS referrals CASCADE;
        DROP TABLE IF EXISTS swap_events CASCADE;
        DROP TABLE IF EXISTS user_streaks CASCADE;
        DROP TABLE IF EXISTS point_events CASCADE;
        DROP TABLE IF EXISTS point_users CASCADE;
        DROP TYPE IF EXISTS point_event_type CASCADE;
        DROP TYPE IF EXISTS achievement_key CASCADE;
      `);
    }

    await client.query(`DELETE FROM _migrations WHERE filename = $1`, [lastMigration]);
    await client.query('COMMIT');
    console.log(`✅ Rolled back: ${lastMigration}`);
  } catch (err) {
    await client.query('ROLLBACK');
    console.error(`❌ Rollback failed:`, err);
  } finally {
    client.release();
  }

  await shutdownDb();
}

migrateDown().catch((err) => {
  console.error('Rollback failed:', err);
  process.exit(1);
});
