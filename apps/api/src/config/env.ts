import { existsSync } from 'node:fs';
import { join } from 'node:path';
import dotenv from 'dotenv';
import { z } from 'zod';
import { MONOREPO_ROOT } from './paths.js';

const rootEnvPath = join(MONOREPO_ROOT, '.env');
if (existsSync(rootEnvPath)) {
  dotenv.config({ path: rootEnvPath });
}

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(5000),
  DATABASE_URL: z.string().trim().min(1).optional(),
  TEST_DATABASE_URL: z.string().trim().min(1).optional(),
  AUTH_TOKEN_TTL_HOURS: z.coerce.number().int().min(1).max(720).default(24),
  EVAL_TOKEN_TTL_SECONDS: z.coerce.number().int().min(60).max(86400).default(3600),
  EVAL_API_SECRET: z.string().trim().min(1).optional(),
  AGENT_SERVICE_URL: z.string().trim().min(1).optional(),
  AGENT_INTERNAL_SECRET: z.string().trim().min(1).optional(),
  AGENT_READ_TIMEOUT_SECONDS: z.coerce.number().positive().default(120),
  GEOCODING_BASE_URL: z.string().url().default('https://nominatim.openstreetmap.org'),
  GEOCODING_USER_AGENT: z.string().trim().min(1).default('TwiggyGenie/1.0 (local development)'),
  GEOCODING_TIMEOUT_MS: z.coerce.number().int().min(1000).max(30000).default(8000)
});

export type AppEnv = z.infer<typeof envSchema>;

export function loadEnv(): AppEnv {
  return envSchema.parse(process.env);
}

export function requireDatabaseUrl(env: AppEnv = loadEnv()): string {
  if (!env.DATABASE_URL) {
    throw new Error('DATABASE_URL is required in environment or .env');
  }
  return env.DATABASE_URL;
}
