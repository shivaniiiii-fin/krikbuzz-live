import { loadConfig } from './config.js';
import { createPool } from './db.js';
import { runMigrations } from './migrate.js';
import { seedAdmin } from './seedAdmin.js';

async function main(): Promise<void> {
  const config = loadConfig();
  const pool = createPool(config.databaseUrl);

  try {
    const applied = await runMigrations(pool);
    if (applied.length === 0) {
      console.log('Migrations up to date (0 new migrations applied).');
    } else {
      console.log(`Applied migrations: ${applied.join(', ')}`);
    }

    const seeded = await seedAdmin(pool, {
      email: config.adminEmail,
      password: config.adminPassword,
      name: config.adminName,
    });
    if (seeded) {
      console.log(`Seeded admin account for ${config.adminEmail}.`);
    }
  } finally {
    await pool.end();
  }
}

main().catch((err: unknown) => {
  console.error('Migration failed:', err);
  process.exit(1);
});
