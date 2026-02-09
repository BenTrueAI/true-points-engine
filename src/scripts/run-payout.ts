/**
 * Manually trigger a weekly payout.
 * Usage: npm run payout
 */

import { pool, checkDbConnection, shutdownDb } from '../config/database';
import { PayoutService } from '../services';

async function runPayout() {
  const ok = await checkDbConnection();
  if (!ok) process.exit(1);

  const payoutService = new PayoutService(pool);

  console.log('\n🚀 Manually triggering weekly payout...\n');

  const result = await payoutService.runWeeklyPayout();

  console.log('\n📊 Final result:', JSON.stringify(result, null, 2));

  await shutdownDb();
}

runPayout().catch((err) => {
  console.error('Payout script failed:', err);
  process.exit(1);
});
