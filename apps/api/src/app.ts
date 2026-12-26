import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import type { Pool } from 'pg';
import { loadEnv } from './config/env.js';
import { createAddressesRouter } from './modules/addresses/addresses.routes.js';
import { createNominatimGeocoder, type AddressGeocoder } from './modules/addresses/geocoding.js';
import { createAuthRouter } from './modules/auth/auth.routes.js';
import { createCartRouter } from './modules/cart/cart.routes.js';
import { createCatalogRouter } from './modules/catalog/catalog.routes.js';
import { AgentChatClient } from './modules/chat/agentClient.js';
import { createChatRouter } from './modules/chat/chat.routes.js';
import { createCheckoutRouter } from './modules/checkout/checkout.routes.js';
import { createConversationsRouter } from './modules/conversations/conversations.routes.js';
import { createEvalRouter } from './modules/eval/eval.routes.js';
import { createOrdersRouter } from './modules/orders/orders.routes.js';
import { createProfileRouter } from './modules/profile/profile.routes.js';
import { createHealthRouter } from './routes/health.routes.js';

export interface AppOptions {
  now?: () => Date;
  agentClient?: AgentChatClient;
  addressGeocoder?: AddressGeocoder;
}

export function createApp(pool: Pool, options: AppOptions = {}): Express {
  const app = express();
  app.use(express.json({ limit: '2mb' }));

  const env = loadEnv();
  const agentClient = options.agentClient ?? new AgentChatClient(env);
  const addressGeocoder = options.addressGeocoder ?? createNominatimGeocoder(env);

  app.use(createHealthRouter(pool));
  app.use('/api/auth', createAuthRouter(pool));
  app.use('/api/profile', createProfileRouter(pool));
  app.use('/api/addresses', createAddressesRouter(pool, addressGeocoder));
  app.use('/api/conversations', createConversationsRouter(pool));
  app.use('/api/chat', createChatRouter(pool, agentClient));
  app.use('/api/cart', createCartRouter(pool, options.now));
  app.use('/api/checkout', createCheckoutRouter(pool, options.now));
  app.use('/api/orders', createOrdersRouter(pool, options.now));
  app.use('/api/eval', createEvalRouter(pool));
  app.use('/api', createCatalogRouter(pool));

  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    const status =
      typeof (err as { status?: unknown }).status === 'number'
        ? ((err as { status: number }).status as number)
        : 500;
    if (status >= 500) {
      console.error('Unhandled API error:', err);
    }
    const message =
      status === 413 ? 'Payload too large' : status >= 500 ? 'Internal server error' : 'Bad request';
    res.status(status).json({ error: message });
  });

  return app;
}
