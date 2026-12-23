import crypto from 'node:crypto';
import type { DbClient } from '../db.js';

export interface ModerationResult {
  flagged: boolean;
  reason: string | null;
  provider: 'wordlist' | 'cache' | 'llm' | 'fallback';
}

export interface LlmModerationProvider {
  check(text: string): Promise<{ flagged: boolean; reason: string | null }>;
}

export interface ModerationOptions {
  db: DbClient;
  llmProvider?: LlmModerationProvider;
  llmTimeoutMs?: number;
}

// Local English + Hinglish profanity/abuse word list (matched on word boundaries).
const BLOCKED_TERMS: ReadonlyArray<string> = [
  // English
  'fuck',
  'fucker',
  'fucking',
  'shit',
  'bullshit',
  'bitch',
  'asshole',
  'bastard',
  'dick',
  'dickhead',
  'cunt',
  'motherfucker',
  'slut',
  'whore',
  'retard',
  'idiot',
  'moron',
  'scam',
  'kill yourself',
  'kys',
  // Hinglish
  'madarchod',
  'mc',
  'bhenchod',
  'behenchod',
  'bc',
  'chutiya',
  'chutiye',
  'harami',
  'kamina',
  'kamine',
  'kutta',
  'kutte',
  'saala',
  'saale',
  'bhosdike',
  'bsdk',
  'gandu',
  'gaandu',
  'randi',
  'lauda',
  'lawda',
  'lodu',
  'bakwas',
  'ullu ka pattha',
];

const BLOCKED_REGEXES: ReadonlyArray<RegExp> = BLOCKED_TERMS.map((term) => {
  const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+');
  return new RegExp(`(?:^|[^a-z0-9])${escaped}(?:$|[^a-z0-9])`, 'i');
});

export function normalizeForModeration(text: string): string {
  return text
    .toLowerCase()
    .replaceAll('@', 'a')
    .replaceAll('0', 'o')
    .replaceAll('1', 'i')
    .replaceAll('3', 'e')
    .replaceAll('$', 's')
    .replace(/\s+/g, ' ')
    .trim();
}

export function checkWordList(text: string): ModerationResult {
  const normalized = normalizeForModeration(text);
  // Collapse spaced single-letter evasion like "f u c k" only when testing phrase-free text.
  const collapsedSeparators = normalized.replace(/[^a-z0-9\s]/g, '');

  for (const regex of BLOCKED_REGEXES) {
    if (regex.test(normalized) || regex.test(collapsedSeparators)) {
      return {
        flagged: true,
        reason: 'Message contains prohibited language.',
        provider: 'wordlist',
      };
    }
  }

  return { flagged: false, reason: null, provider: 'wordlist' };
}

function hashText(normalized: string): string {
  return crypto.createHash('sha256').update(normalized).digest('hex');
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Moderation LLM timed out.')), timeoutMs);
    timer.unref?.();
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      },
    );
  });
}

/**
 * Moderation order:
 * 1. Local English + Hinglish word list (fast, free, offline-safe).
 * 2. Cached moderation result in Postgres (`moderation_cache`).
 * 3. Optional LLM provider with short timeout; results cached in Postgres.
 * If LLM is absent, times out, or fails, relies safely on the local word list.
 */
export async function moderateMessage(
  text: string,
  options: ModerationOptions,
): Promise<ModerationResult> {
  const localResult = checkWordList(text);
  if (localResult.flagged) {
    return localResult;
  }

  const normalized = normalizeForModeration(text);
  const textHash = hashText(normalized);

  const cached = await options.db.query<{
    is_flagged: boolean;
    reason: string | null;
  }>(
    `SELECT is_flagged, reason FROM moderation_cache WHERE text_hash = $1`,
    [textHash],
  );
  if (cached.rows[0]) {
    return {
      flagged: Boolean(cached.rows[0].is_flagged),
      reason: cached.rows[0].reason,
      provider: 'cache',
    };
  }

  if (!options.llmProvider) {
    return { flagged: false, reason: null, provider: 'fallback' };
  }

  const timeoutMs = options.llmTimeoutMs ?? 2000;
  try {
    const llmRes = await withTimeout(options.llmProvider.check(text), timeoutMs);
    await options.db.query(
      `INSERT INTO moderation_cache (text_hash, is_flagged, reason, provider)
       VALUES ($1, $2, $3, 'llm')
       ON CONFLICT (text_hash) DO NOTHING`,
      [textHash, llmRes.flagged, llmRes.reason],
    );
    return {
      flagged: llmRes.flagged,
      reason: llmRes.reason,
      provider: 'llm',
    };
  } catch {
    // LLM unavailable/timed out -> rely on local word list result (clean).
    return { flagged: false, reason: null, provider: 'fallback' };
  }
}
