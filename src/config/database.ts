import { Pool } from 'pg';
import { config } from '../config';

export const pool = new Pool({
  connectionString: config.db.connectionString,
  min: config.db.poolMin,
  max: config.db.poolMax,
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 5000,
});

// Connection health check
pool.on('error', (err) => {
  console.error('❌ Unexpected PG pool error:', err);
});

export async function checkDbConnection(): Promise<boolean> {
  try {
    const client = await pool.connect();
    await client.query('SELECT 1');
    client.release();
    console.log('✅ Database connected');
    return true;
  } catch (err) {
    console.error('❌ Database connection failed:', err);
    return false;
  }
}

export async function shutdownDb(): Promise<void> {
  await pool.end();
  console.log('🔌 Database pool closed');
}
