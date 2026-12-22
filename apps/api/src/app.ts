import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import type { Pool } from 'pg';
import { createAddressesRouter } from './modules/addresses/addresses.routes.js';
import { createAuthRouter } from './modules/auth/auth.routes.js';
import { createCartRouter } from './modules/cart/cart.routes.js';
import { createCatalogRouter } from './modules/catalog/catalog.routes.js';
import { createCheckoutRouter } from './modules/checkout/checkout.routes.js';
import { createEvalRouter } from './modules/eval/eval.routes.js';
import { createOrdersRouter } from './modules/orders/orders.routes.js';
import { createProfileRouter } from './modules/profile/profile.routes.js';
import { createHealthRouter } from './routes/health.routes.js';

export interface AppOptions {
  now?: () => Date;
}

export function createApp(pool: Pool, options: AppOptions = {}): Express {
  const app = express();
  app.use(express.json());

  app.use(createHealthRouter(pool));
  app.use('/api/auth', createAuthRouter(pool));
  app.use('/api/profile', createProfileRouter(pool));
  app.use('/api/addresses', createAddressesRouter(pool));
  app.use('/api/cart', createCartRouter(pool, options.now));
  app.use('/api/checkout', createCheckoutRouter(pool, options.now));
  app.use('/api/orders', createOrdersRouter(pool, options.now));
  app.use('/api/eval', createEvalRouter(pool));
  app.use('/api', createCatalogRouter(pool));

  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    console.error('Unhandled API error:', err);
    res.status(500).json({ error: 'Internal server error' });
  });

  return app;
}
