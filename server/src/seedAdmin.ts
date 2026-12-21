import bcrypt from 'bcryptjs';
import type { DbClient } from './db.js';

export interface SeedAdminInput {
  email: string;
  password: string;
  name: string;
}

const BCRYPT_ROUNDS = 10;

export async function seedAdmin(db: DbClient, input: SeedAdminInput): Promise<boolean> {
  const email = input.email.trim().toLowerCase();
  const password = input.password;
  const name = input.name.trim() || 'Admin';

  if (!email || !password) {
    return false;
  }

  if (password.length < 8) {
    throw new Error('ADMIN_PASSWORD must be at least 8 characters when ADMIN_EMAIL is set.');
  }

  const passwordHash = await bcrypt.hash(password, BCRYPT_ROUNDS);

  const result = await db.query(
    `INSERT INTO users (email, name, password_hash, role)
     VALUES ($1, $2, $3, 'admin')
     ON CONFLICT (email) DO NOTHING
     RETURNING id`,
    [email, name, passwordHash],
  );

  return (result.rowCount ?? result.rows.length) > 0;
}
