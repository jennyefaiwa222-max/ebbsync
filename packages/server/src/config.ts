import { readFileSync } from 'node:fs';
import { DEV_TOKENS, type TokenConfig } from './auth.js';

export interface ServerConfig {
  port: number;
  host: string;
  /** Directory for the change log. Empty = in-memory (data lost on restart). */
  dataDir: string;
  tokens: TokenConfig;
  corsOrigin: string;
  /** Ops more than this far in the future are rejected so one bad clock can't win every conflict. */
  maxClockSkewMs: number;
  maxBodyBytes: number;
  usingDevTokens: boolean;
}

function int(env: NodeJS.ProcessEnv, key: string, fallback: number): number {
  const raw = env[key];
  if (raw === undefined || raw === '') return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 0) throw new Error(`${key} must be a non-negative integer`);
  return value;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): ServerConfig {
  let tokens: TokenConfig | undefined;
  if (env.EBB_TOKENS) tokens = JSON.parse(env.EBB_TOKENS) as TokenConfig;
  else if (env.EBB_TOKENS_FILE) tokens = JSON.parse(readFileSync(env.EBB_TOKENS_FILE, 'utf8')) as TokenConfig;

  const usingDevTokens = !tokens && env.EBB_DEV_TOKENS === '1';
  if (usingDevTokens) tokens = DEV_TOKENS;
  if (!tokens) {
    throw new Error(
      'No tokens configured. Set EBB_TOKENS or EBB_TOKENS_FILE, or EBB_DEV_TOKENS=1 for local development.',
    );
  }

  return {
    port: int(env, 'PORT', 8787),
    host: env.HOST ?? '0.0.0.0',
    dataDir: env.EBB_DATA_DIR ?? '',
    tokens,
    corsOrigin: env.EBB_CORS_ORIGIN ?? '*',
    maxClockSkewMs: int(env, 'EBB_MAX_CLOCK_SKEW_MS', 10 * 60 * 1000),
    maxBodyBytes: int(env, 'EBB_MAX_BODY_BYTES', 5 * 1024 * 1024),
    usingDevTokens,
  };
}
