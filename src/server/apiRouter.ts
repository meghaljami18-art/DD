import express, { type Response } from 'express';
import type { Pool } from 'pg';
import {
  assertAuthenticatedUser,
  createRequireAuthMiddleware,
  type AuthenticatedRequest,
  type TokenVerifier,
} from './auth';
import type { MigrationState } from './db';
import { AppHttpError, mapDatabaseError } from './errors';
import {
  commitDraft,
  createCustomer,
  createDraft,
  ensureShopkeeperProvisioned,
  getCustomerById,
  getHealthStatus,
  listActionLog,
  listCustomers,
  listItems,
  listTransactions,
  reverseBill,
  updateCustomer,
} from './ledgerService';

export interface ApiRouterDeps {
  getPool: () => Pool | null;
  getMigrationState: () => MigrationState;
  ensureReady?: () => Promise<void>;
  verifyToken?: TokenVerifier;
  httpRateLimit?: {
    windowMs: number;
    maxRequests: number;
  };
}

function sendError(res: Response, err: unknown): void {
  const mapped = err instanceof AppHttpError ? err : mapDatabaseError(err);
  const body: Record<string, unknown> = {
    error: {
      code: mapped.code,
      message: mapped.message,
    },
  };
  if (mapped.details) {
    (body.error as Record<string, unknown>).details = mapped.details;
  }
  res.status(mapped.status).json(body);
}

function createHttpRateLimiter(windowMs: number, maxRequests: number): express.RequestHandler {
  const buckets = new Map<string, number[]>();

  return (req, res, next) => {
    const now = Date.now();
    if (buckets.size > 2000) {
      for (const [key, timestamps] of buckets.entries()) {
        if (timestamps.length === 0 || now - timestamps[timestamps.length - 1] >= windowMs) {
          buckets.delete(key);
        }
      }
    }

    const ip = (req.ip || req.socket.remoteAddress || 'unknown').trim();
    const prev = buckets.get(ip) ?? [];
    const recent = prev.filter((ts) => now - ts < windowMs);
    if (recent.length >= maxRequests) {
      buckets.set(ip, recent);
      const retryAfterSec = Math.max(1, Math.ceil((windowMs - (now - recent[0])) / 1000));
      res.setHeader('Retry-After', String(retryAfterSec));
      res.status(429).json({
        error: {
          code: 'RATE_LIMITED',
          message: 'Too many API requests. Please wait a moment and retry.',
        },
      });
      return;
    }

    recent.push(now);
    buckets.set(ip, recent);
    next();
  };
}

export function createApiRouter(deps: ApiRouterDeps) {
  const router = express.Router();
  const requireAuth = createRequireAuthMiddleware(deps.verifyToken);
  const rateLimitCfg = deps.httpRateLimit ?? { windowMs: 60_000, maxRequests: 120 };

  if (rateLimitCfg.maxRequests > 0) {
    router.use(createHttpRateLimiter(rateLimitCfg.windowMs, rateLimitCfg.maxRequests));
  }

  async function requireReadyPool(): Promise<Pool> {
    if (deps.ensureReady) {
      await deps.ensureReady();
    }
    const pool = deps.getPool();
    const state = deps.getMigrationState();
    if (!pool || !state.configured) {
      throw new AppHttpError(
        503,
        'DATABASE_UNAVAILABLE',
        'DATABASE_URL is not configured on the server.',
      );
    }
    if (state.error) {
      throw new AppHttpError(503, 'DATABASE_UNAVAILABLE', state.error);
    }
    return pool;
  }

  async function requireShopkeeperContext(req: AuthenticatedRequest) {
    const user = assertAuthenticatedUser(req.authUser);
    const pool = await requireReadyPool();
    await ensureShopkeeperProvisioned(pool, user);
    return { pool, ownerId: user.uid, user };
  }

  // Public server liveness probe (always 200 even in Local / Demo mode without PostgreSQL or Gemini keys)
  router.get('/livez', (_req, res: Response) => {
    const state = deps.getMigrationState();
    res.status(200).json({
      ok: true,
      server: 'dukaan-dost',
      demoModeReady: true,
      databaseConfigured: state.configured,
      databaseMigrated: state.migrated,
      geminiConfigured: Boolean(process.env.GEMINI_API_KEY?.trim()),
    });
  });

  // Public database readiness check (no customer/tenant data returned)
  router.get('/health', async (_req, res: Response) => {
    if (deps.ensureReady) {
      await deps.ensureReady().catch(() => {});
    }
    const result = await getHealthStatus(deps.getPool(), deps.getMigrationState());
    res.status(result.status).json(result.body);
  });

  // Fail-closed authentication boundary for every data & transaction route below
  router.use(requireAuth);

  router.get('/customers', async (req: AuthenticatedRequest, res: Response) => {
    try {
      const { pool, ownerId } = await requireShopkeeperContext(req);
      const customers = await listCustomers(pool, ownerId);
      res.json({ customers });
    } catch (err) {
      sendError(res, err);
    }
  });

  router.get('/customers/:id', async (req: AuthenticatedRequest, res: Response) => {
    try {
      const { pool, ownerId } = await requireShopkeeperContext(req);
      const customer = await getCustomerById(pool, ownerId, req.params.id);
      res.json({ customer });
    } catch (err) {
      sendError(res, err);
    }
  });

  router.post('/customers', async (req: AuthenticatedRequest, res: Response) => {
    try {
      const { pool, ownerId } = await requireShopkeeperContext(req);
      const customer = await createCustomer(pool, ownerId, req.body);
      res.status(201).json({ customer });
    } catch (err) {
      sendError(res, err);
    }
  });

  router.patch('/customers/:id', async (req: AuthenticatedRequest, res: Response) => {
    try {
      const { pool, ownerId } = await requireShopkeeperContext(req);
      const customer = await updateCustomer(pool, ownerId, req.params.id, req.body);
      res.json({ customer });
    } catch (err) {
      sendError(res, err);
    }
  });

  router.get('/items', async (req: AuthenticatedRequest, res: Response) => {
    try {
      const { pool, ownerId } = await requireShopkeeperContext(req);
      const items = await listItems(pool, ownerId);
      res.json({ items });
    } catch (err) {
      sendError(res, err);
    }
  });

  router.get('/transactions', async (req: AuthenticatedRequest, res: Response) => {
    try {
      const { pool, ownerId } = await requireShopkeeperContext(req);
      const rawLimit = typeof req.query.limit === 'string' ? Number.parseInt(req.query.limit, 10) : 100;
      const limit = Number.isFinite(rawLimit) ? rawLimit : 100;
      const data = await listTransactions(pool, ownerId, limit);
      res.json(data);
    } catch (err) {
      sendError(res, err);
    }
  });

  router.get('/action-log', async (req: AuthenticatedRequest, res: Response) => {
    try {
      const { pool, ownerId } = await requireShopkeeperContext(req);
      const rawLimit = typeof req.query.limit === 'string' ? Number.parseInt(req.query.limit, 10) : 50;
      const limit = Number.isFinite(rawLimit) ? rawLimit : 50;
      const entries = await listActionLog(pool, ownerId, limit);
      res.json({ entries });
    } catch (err) {
      sendError(res, err);
    }
  });

  router.post('/drafts', async (req: AuthenticatedRequest, res: Response) => {
    try {
      const { pool, ownerId } = await requireShopkeeperContext(req);
      const result = await createDraft(pool, ownerId, req.body);
      res.status(result.idempotent ? 200 : 201).json(result);
    } catch (err) {
      sendError(res, err);
    }
  });

  router.post('/drafts/:id/commit', async (req: AuthenticatedRequest, res: Response) => {
    try {
      const { pool, ownerId } = await requireShopkeeperContext(req);
      const result = await commitDraft(pool, ownerId, req.params.id);
      res.status(200).json(result);
    } catch (err) {
      sendError(res, err);
    }
  });

  router.post('/bills/:id/reverse', async (req: AuthenticatedRequest, res: Response) => {
    try {
      const { pool, ownerId } = await requireShopkeeperContext(req);
      const result = await reverseBill(pool, ownerId, req.params.id, req.body);
      res.status(200).json(result);
    } catch (err) {
      sendError(res, err);
    }
  });

  return router;
}
