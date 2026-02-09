/**
 * Seed the database with test data for development.
 * Usage: npm run seed
 */

import { pool, checkDbConnection, shutdownDb } from '../config/database';
import { ReferralService, CheckInService, SwapRewardService, AchievementService } from '../services';
import { generateReferralCode } from '../utils';

async function seed() {
  const ok = await checkDbConnection();
  if (!ok) process.exit(1);

  const referralService = new ReferralService(pool);
  const checkinService = new CheckInService(pool);
  const swapService = new SwapRewardService(pool);
  const achievementService = new AchievementService(pool);

  console.log('🌱 Seeding database...\n');

  // ---- Create test users ----
  const users: Array<{ id: string; wallet: string; code: string }> = [];

  for (let i = 1; i <= 20; i++) {
    const wallet = `0x${i.toString(16).padStart(40, '0')}`;
    const authId = `auth-user-${i}`;

    try {
      const { user } = await referralService.registerUser({
        walletAddress: wallet,
        authUserId: authId,
        referralCode: i > 1 && i <= 5 ? users[0].code : undefined, // first 5 referred by user 1
        timezone: 'UTC',
      });

      users.push({ id: user.id, wallet, code: user.referral_code });
      console.log(`  Created user ${i}: ${wallet.slice(0, 10)}... (code: ${user.referral_code})`);
    } catch (err: any) {
      console.log(`  User ${i} already exists, skipping`);
      // Get existing user
      const { rows } = await pool.query(
        `SELECT id, wallet_address, referral_code FROM point_users WHERE auth_user_id = $1`,
        [authId]
      );
      if (rows.length > 0) {
        users.push({ id: rows[0].id, wallet: rows[0].wallet_address, code: rows[0].referral_code });
      }
    }
  }

  // ---- Simulate check-ins (build streaks) ----
  console.log('\n📅 Simulating check-ins...');
  for (const user of users.slice(0, 10)) {
    try {
      const result = await checkinService.checkIn(user.id);
      console.log(`  ${user.wallet.slice(0, 10)}... checked in: streak day ${result.streak_day}, +${result.points} pts`);
    } catch (err: any) {
      console.log(`  ${user.wallet.slice(0, 10)}... check-in skipped`);
    }
  }

  // ---- Simulate swaps ----
  console.log('\n💱 Simulating swaps...');
  const swapAmounts = [25, 150, 500, 75, 1000, 50, 250, 2500, 100, 350];

  for (let i = 0; i < Math.min(users.length, swapAmounts.length); i++) {
    try {
      const result = await swapService.recordSwap({
        userId: users[i].id,
        txHash: `0x${Date.now().toString(16)}${i.toString(16).padStart(8, '0')}`,
        fromToken: '0xUSDC',
        toToken: '0xETH',
        notionalUsd: swapAmounts[i],
        isCrossChain: i % 3 === 0,
        isAiRecommended: i % 2 === 0,
        executedAt: new Date(),
      });
      console.log(`  ${users[i].wallet.slice(0, 10)}... swapped $${swapAmounts[i]}: +${result.points} pts`);
    } catch (err: any) {
      console.log(`  ${users[i].wallet.slice(0, 10)}... swap skipped: ${err.message}`);
    }
  }

  // ---- Claim some achievements ----
  console.log('\n🏆 Claiming achievements...');
  const achievementKeys = ['wallet_connect', 'discord_joined', 'trade_idea_received'];
  for (const user of users.slice(0, 5)) {
    for (const key of achievementKeys) {
      try {
        const result = await achievementService.claim(user.id, key);
        if (result.success) {
          console.log(`  ${user.wallet.slice(0, 10)}... claimed ${key}: +${result.points} pts`);
        }
      } catch {
        // ignore
      }
    }
  }

  // ---- Add some fake historical payouts for leaderboard data ----
  console.log('\n📊 Adding historical payout data...');
  for (let weekOffset = 1; weekOffset <= 4; weekOffset++) {
    const weekDate = new Date();
    weekDate.setDate(weekDate.getDate() - weekOffset * 7);
    const monday = new Date(weekDate);
    monday.setDate(monday.getDate() - monday.getDay() + 1);
    const weekStr = monday.toISOString().split('T')[0];

    for (let i = 0; i < users.length; i++) {
      const points = Math.floor(Math.random() * 200) + 10;
      const checkinPts = Math.floor(points * 0.4);
      const swapPts = Math.floor(points * 0.5);
      const refPts = points - checkinPts - swapPts;
      const lifetime = points * weekOffset;

      try {
        await pool.query(
          `INSERT INTO weekly_payouts 
           (user_id, payout_week, checkin_points, swap_points, referral_earned,
            referral_bonus, achievement_points, social_points, total_points, lifetime_total)
           VALUES ($1, $2, $3, $4, $5, 0, 0, 0, $6, $7)
           ON CONFLICT (user_id, payout_week) DO NOTHING`,
          [users[i].id, weekStr, checkinPts, swapPts, refPts, points, lifetime]
        );
      } catch {
        // ignore duplicates
      }
    }

    // Update user totals
    for (const user of users) {
      await pool.query(
        `UPDATE point_users SET 
           total_points = COALESCE((SELECT SUM(total_points) FROM weekly_payouts WHERE user_id = $1), 0),
           activity_points = COALESCE((SELECT SUM(checkin_points + swap_points) FROM weekly_payouts WHERE user_id = $1), 0),
           referral_points = COALESCE((SELECT SUM(referral_earned + referral_bonus) FROM weekly_payouts WHERE user_id = $1), 0)
         WHERE id = $1`,
        [user.id]
      );
    }
  }

  console.log('\n✅ Seed complete!');
  console.log(`  ${users.length} users created`);
  console.log(`  Check-ins, swaps, achievements, and historical payouts seeded`);
  console.log(`\nRun the server with: npm run dev\n`);

  await shutdownDb();
}

seed().catch((err) => {
  console.error('Seed failed:', err);
  process.exit(1);
});
