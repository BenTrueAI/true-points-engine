import dotenv from 'dotenv';
import { z } from 'zod';

dotenv.config();

const envSchema = z.object({
  PORT: z.string().default('3001'),
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),

  DATABASE_URL: z.string().url(),
  DB_POOL_MIN: z.string().default('2'),
  DB_POOL_MAX: z.string().default('20'),

  AUTH_SERVICE_URL: z.string().optional(),
  AUTH_JWT_SECRET: z.string().min(1),

  DYNAMIC_ENVIRONMENT_ID: z.string().optional(),

  APP_BASE_URL: z.string().default('https://app.true.trading'),
  CORS_ORIGINS: z.string().default('https://app.true.trading'),

  PAYOUT_CRON: z.string().default('0 0 * * 1'),

  RATE_LIMIT_POINTS_PER_SECOND: z.string().default('10'),
  RATE_LIMIT_BURST: z.string().default('20'),

  SWAP_TIERED_ENABLED: z.string().default('false'),
  SOCIAL_SHARING_ENABLED: z.string().default('false'),
});

const parsed = envSchema.safeParse(process.env);

if (!parsed.success) {
  console.error('❌ Invalid environment variables:', parsed.error.flatten().fieldErrors);
  process.exit(1);
}

const env = parsed.data;

export const config = {
  port: parseInt(env.PORT),
  nodeEnv: env.NODE_ENV,
  isProduction: env.NODE_ENV === 'production',

  db: {
    connectionString: env.DATABASE_URL,
    poolMin: parseInt(env.DB_POOL_MIN),
    poolMax: parseInt(env.DB_POOL_MAX),
  },

  auth: {
    serviceUrl: env.AUTH_SERVICE_URL,
    jwtSecret: env.AUTH_JWT_SECRET,
    dynamicEnvId: env.DYNAMIC_ENVIRONMENT_ID,
  },

  app: {
    baseUrl: env.APP_BASE_URL,
    corsOrigins: env.CORS_ORIGINS.split(',').map((s) => s.trim()),
  },

  payout: {
    cron: env.PAYOUT_CRON,
  },

  rateLimit: {
    pointsPerSecond: parseInt(env.RATE_LIMIT_POINTS_PER_SECOND),
    burst: parseInt(env.RATE_LIMIT_BURST),
  },

  features: {
    swapTieredEnabled: env.SWAP_TIERED_ENABLED === 'true',
    socialSharingEnabled: env.SOCIAL_SHARING_ENABLED === 'true',
  },
};

export type Config = typeof config;
