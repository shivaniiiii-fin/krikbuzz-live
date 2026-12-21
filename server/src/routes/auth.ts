import bcrypt from 'bcryptjs';
import { Router } from 'express';
import { z } from 'zod';
import type { DbClient } from '../db.js';
import { createRequireAuth, signToken, type AuthUser, type UserRole } from '../middleware/auth.js';
import { createRateLimiter } from '../middleware/rateLimit.js';

const BCRYPT_ROUNDS = 10;

const signupSchema = z.object({
  email: z.string().trim().email('Please provide a valid email address.').max(254),
  password: z
    .string()
    .min(8, 'Password must be at least 8 characters.')
    .max(128, 'Password is too long.'),
  name: z
    .string()
    .trim()
    .min(1, 'Name is required.')
    .max(80, 'Name must be 80 characters or fewer.'),
});

const loginSchema = z.object({
  email: z.string().trim().email('Please provide a valid email address.').max(254),
  password: z.string().min(1, 'Password is required.').max(128),
});

interface UserRow {
  id: string;
  email: string;
  name: string;
  password_hash: string;
  role: UserRole;
}

export interface AuthRouterOptions {
  db: DbClient;
  jwtSecret: string;
  jwtExpiresIn: string;
  loginRateLimitMax: number;
  loginRateLimitWindowMs: number;
}

function isUniqueViolation(err: unknown): boolean {
  return (
    typeof err === 'object' &&
    err !== null &&
    'code' in err &&
    (err as { code?: string }).code === '23505'
  );
}

export function createAuthRouter(options: AuthRouterOptions): Router {
  const router = Router();
  const requireAuth = createRequireAuth(options.jwtSecret);
  const loginLimiter = createRateLimiter({
    max: options.loginRateLimitMax,
    windowMs: options.loginRateLimitWindowMs,
    keyFn: (req) => {
      const email =
        typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
      const ip = req.ip || req.socket.remoteAddress || 'unknown';
      return `${ip}:${email}`;
    },
    message: 'Too many login attempts. Please wait before trying again.',
  });

  router.post('/signup', async (req, res) => {
    const parsed = signupSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: parsed.error.issues[0]?.message ?? 'Invalid signup input.',
        details: parsed.error.issues.map((issue) => ({
          field: issue.path.join('.'),
          message: issue.message,
        })),
      });
      return;
    }

    const email = parsed.data.email.toLowerCase();
    const { name, password } = parsed.data;
    const passwordHash = await bcrypt.hash(password, BCRYPT_ROUNDS);

    try {
      // Role is hard-coded to 'fan'; signup can never create an admin.
      const result = await options.db.query<Omit<UserRow, 'password_hash'>>(
        `INSERT INTO users (email, name, password_hash, role)
         VALUES ($1, $2, $3, 'fan')
         RETURNING id, email, name, role`,
        [email, name, passwordHash],
      );

      const userRow = result.rows[0];
      const user: AuthUser = {
        id: userRow.id,
        email: userRow.email,
        name: userRow.name,
        role: userRow.role,
      };
      const token = signToken(user, options.jwtSecret, options.jwtExpiresIn);

      res.status(201).json({ token, user });
    } catch (err) {
      if (isUniqueViolation(err)) {
        res.status(409).json({ error: 'An account with this email already exists.' });
        return;
      }
      throw err;
    }
  });

  router.post('/login', loginLimiter, async (req, res) => {
    const parsed = loginSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: parsed.error.issues[0]?.message ?? 'Invalid login input.',
      });
      return;
    }

    const email = parsed.data.email.toLowerCase();
    const { password } = parsed.data;

    const result = await options.db.query<UserRow>(
      `SELECT id, email, name, password_hash, role
       FROM users
       WHERE email = $1`,
      [email],
    );

    const userRow = result.rows[0];
    if (!userRow) {
      res.status(401).json({ error: 'Invalid email or password.' });
      return;
    }

    const valid = await bcrypt.compare(password, userRow.password_hash);
    if (!valid) {
      res.status(401).json({ error: 'Invalid email or password.' });
      return;
    }

    const user: AuthUser = {
      id: userRow.id,
      email: userRow.email,
      name: userRow.name,
      role: userRow.role,
    };
    const token = signToken(user, options.jwtSecret, options.jwtExpiresIn);

    res.json({ token, user });
  });

  router.get('/me', requireAuth, (req, res) => {
    res.json({ user: req.user });
  });

  return router;
}
