import type { NextFunction, Request, Response } from 'express';
import type { Pool } from 'pg';
import { findActiveTokenByHash } from '../modules/auth/auth.repo.js';
import type { AuthContext } from '../modules/auth/auth.types.js';
import { hashToken } from '../modules/auth/crypto.js';

declare global {
  namespace Express {
    interface Request {
      auth?: AuthContext;
    }
  }
}

export function requireAuth(pool: Pool) {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const header = req.header('authorization');
      if (!header) {
        res.status(401).json({ error: 'Authentication required' });
        return;
      }

      const match = /^Bearer\s+(\S+)$/i.exec(header.trim());
      if (!match?.[1]) {
        res.status(401).json({ error: 'Invalid authorization header format' });
        return;
      }

      const tokenHash = hashToken(match[1]);
      const active = await findActiveTokenByHash(pool, tokenHash);
      if (!active) {
        res.status(401).json({ error: 'Invalid or expired token' });
        return;
      }

      req.auth = {
        userId: active.user_id,
        tokenId: active.token_id,
        tokenKind: active.token_kind
      };
      next();
    } catch (error) {
      next(error);
    }
  };
}

export function optionalAuth(pool: Pool) {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    const header = req.header('authorization');
    if (!header) {
      next();
      return;
    }
    return requireAuth(pool)(req, res, next);
  };
}
