import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

function findMonorepoRoot(startDir: string): string {
  let current = resolve(startDir);
  while (true) {
    if (
      existsSync(join(current, 'data', 'restaurants.json')) &&
      existsSync(join(current, 'package.json'))
    ) {
      return current;
    }
    const parent = dirname(current);
    if (parent === current) {
      throw new Error(`Could not locate monorepo root containing data/restaurants.json from ${startDir}`);
    }
    current = parent;
  }
}

function findApiRoot(startDir: string): string {
  let current = resolve(startDir);
  while (true) {
    if (existsSync(join(current, 'db', 'migrations'))) {
      return current;
    }
    const parent = dirname(current);
    if (parent === current) {
      throw new Error(`Could not locate apps/api root containing db/migrations from ${startDir}`);
    }
    current = parent;
  }
}

const currentDir = dirname(fileURLToPath(import.meta.url));

export const MONOREPO_ROOT = findMonorepoRoot(currentDir);
export const API_ROOT = findApiRoot(currentDir);
export const DATA_DIR = join(MONOREPO_ROOT, 'data');
export const MIGRATIONS_DIR = join(API_ROOT, 'db', 'migrations');
