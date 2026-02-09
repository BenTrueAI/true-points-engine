/**
 * Run database migrations.
 * Usage: npm run migrate
 */

import fs from 'fs';
import path from 'path';
import { pool, checkDbConnection, shutdownDb } from '../config/database';

async function migrate() {
  const ok = await checkDbConnection();
  if (!ok) process.exit(1);

  const migrationsDir = path.resolve(__dirname, '../../migrations');

  // Create migrations tracking table
  await pool.query(`
    CREATE TABLE IF NOT EXISTS _migrations (
      id SERIAL PRIMARY KEY,
      filename VARCHAR(255) NOT NULL UNIQUE,
      applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);

  // Get already-applied migrations
  const { rows: applied } = await pool.query(
    `SELECT filename FROM _migrations ORDER BY id`
  );
  const appliedSet = new Set(applied.map((r) => r.filename));

  // Get migration files
  const files = fs.readdirSync(migrationsDir)
    .filter((f) => f.endsWith('.sql'))
    .sort();

  let count = 0;

  for (const file of files) {
    if (appliedSet.has(file)) {
      console.log(`  ⏭  ${file} (already applied)`);
      continue;
    }

    console.log(`  ▶  Applying ${file}...`);
    const sql = fs.readFileSync(path.join(migrationsDir, file), 'utf-8');

    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(sql);
      await client.query(
        `INSERT INTO _migrations (filename) VALUES ($1)`,
        [file]
      );
      await client.query('COMMIT');
      console.log(`  ✅ ${file} applied`);
      count++;
    } catch (err) {
      await client.query('ROLLBACK');
      console.error(`  ❌ ${file} failed:`, err);
      process.exit(1);
    } finally {
      client.release();
    }
  }

  console.log(`\n${count} migration(s) applied.`);
  await shutdownDb();
}

migrate().catch((err) => {
  console.error('Migration failed:', err);
  process.exit(1);
});
