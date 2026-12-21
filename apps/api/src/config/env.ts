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
  TEST_DATABASE_URL: z.string().trim().min(1).optional()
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
