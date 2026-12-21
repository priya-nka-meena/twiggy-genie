import { loadEnv } from './config/env.js';
import { closePool, getPool } from './db/pool.js';
import { createApp } from './app.js';

const env = loadEnv();
const pool = getPool();
const app = createApp(pool);

const server = app.listen(env.PORT, () => {
  console.log(`Twiggy Genie API listening on port ${env.PORT} (${env.NODE_ENV})`);
});

async function shutdown(): Promise<void> {
  server.close(async () => {
    await closePool();
    process.exit(0);
  });
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
