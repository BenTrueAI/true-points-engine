import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import morgan from 'morgan';

import { config } from './config';
import { pool, checkDbConnection, shutdownDb } from './config/database';
import { createPointsRouter } from './routes/points.routes';
import { createSwapRouter } from './routes/swap.routes';
import { rateLimit } from './middleware';
import { initCronJobs } from './jobs/cron';

async function main() {
  // ---- Verify database connection ----
  const dbOk = await checkDbConnection();
  if (!dbOk) {
    console.error('Cannot start without database. Exiting.');
    process.exit(1);
  }

  // ---- Create Express app ----
  const app = express();

  // ---- Global middleware ----
  app.use(helmet());
  app.use(cors({
    origin: config.app.corsOrigins,
    credentials: true,
  }));
  app.use(express.json({ limit: '1mb' }));
  app.use(morgan(config.isProduction ? 'combined' : 'dev'));

  // ---- Health check ----
  app.get('/health', async (_req, res) => {
    try {
      await pool.query('SELECT 1');
      res.json({ status: 'ok', service: 'truepoints', uptime: process.uptime() });
    } catch {
      res.status(503).json({ status: 'error', service: 'truepoints' });
    }
  });

  // ---- Points API routes ----
  app.use('/api/points', rateLimit, createPointsRouter(pool));

  // ---- Swap integration routes (Jupiter + Raydium) ----
  app.use('/api/swap', rateLimit, createSwapRouter(pool));

  // ---- 404 handler ----
  app.use((_req, res) => {
    res.status(404).json({
      success: false,
      error: { message: 'Not found', code: 'NOT_FOUND' },
    });
  });

  // ---- Error handler ----
  app.use((err: Error, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    console.error('Unhandled error:', err);
    res.status(500).json({
      success: false,
      error: {
        message: config.isProduction ? 'Internal server error' : err.message,
        code: 'INTERNAL_ERROR',
      },
    });
  });

  // ---- Start cron jobs ----
  initCronJobs(pool);

  // ---- Start server ----
  const server = app.listen(config.port, () => {
    console.log(`
╔══════════════════════════════════════════╗
║     TRUE POINTS ENGINE v1.0.0            ║
║     Port: ${String(config.port).padEnd(30)}║
║     Env:  ${config.nodeEnv.padEnd(30)}║
╚══════════════════════════════════════════╝

API Endpoints:
  GET  /health                         Health check
  
  Points:
  POST /api/points/register            Register user
  GET  /api/points/dashboard           Dashboard data
  POST /api/points/checkin             Daily check-in
  POST /api/points/swap                Record swap (legacy)
  GET  /api/points/leaderboard         Leaderboard
  POST /api/points/referral-code       Add referral code
  POST /api/points/achievement         Claim achievement
  GET  /api/points/achievements        List achievements
  GET  /api/points/referrals           Referral data
  POST /api/points/admin/payout        Trigger payout (admin)
  
  Swaps (Jupiter + Raydium):
  POST /api/swap/quote/jupiter         Jupiter V6 quote
  POST /api/swap/quote/raydium         Raydium quote
  POST /api/swap/quote/best            Best quote comparison
  POST /api/swap/price                 Token USD price
  POST /api/swap/confirmed             Record confirmed swap → points
  POST /api/swap/internal/confirmed    Internal swap hook (admin)
    `);
  });

  // ---- Graceful shutdown ----
  const shutdown = async (signal: string) => {
    console.log(`\n${signal} received. Shutting down gracefully...`);
    server.close(async () => {
      await shutdownDb();
      console.log('👋 Server closed');
      process.exit(0);
    });

    // Force exit after 10s
    setTimeout(() => {
      console.error('Forced shutdown after timeout');
      process.exit(1);
    }, 10000);
  };

  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

main().catch((err) => {
  console.error('Failed to start:', err);
  process.exit(1);
});
