import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import type { Pool } from 'pg';
import { createCatalogRouter } from './modules/catalog/catalog.routes.js';
import { createHealthRouter } from './routes/health.routes.js';

export function createApp(pool: Pool): Express {
  const app = express();
  app.use(express.json());

  app.use(createHealthRouter(pool));
  app.use('/api', createCatalogRouter(pool));

  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    console.error('Unhandled API error:', err);
    res.status(500).json({ error: 'Internal server error' });
  });

  return app;
}
