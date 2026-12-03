import assert from 'node:assert/strict';
import http from 'node:http';
import express from 'express';
import type { Pool } from 'pg';
import test from 'node:test';
import WebSocket from 'ws';
import { createApiRouter } from './apiRouter';
import {
  extractBearerToken,
  extractWsAuthToken,
  verifyFirebaseIdToken,
  WS_BEARER_SUBPROTOCOL_PREFIX,
  WS_LIVE_SUBPROTOCOL,
  type AuthenticatedUser,
  type TokenVerifier,
} from './auth';
import type { MigrationState } from './db';
import { AppHttpError } from './errors';
import {
  attachGeminiLiveWebSocket,
  isWsOriginAllowed,
  type GeminiLiveSessionLike,
} from './geminiLiveBridge';
import { reverseBill } from './ledgerService';

const SHOP_A: AuthenticatedUser = {
  uid: 'shopkeeper_alpha_uid',
  email: 'alpha@dukaandost.test',
  displayName: 'Alpha Kirana',
  emailVerified: true,
};

const SHOP_B: AuthenticatedUser = {
  uid: 'shopkeeper_beta_uid',
  email: 'beta@dukaandost.test',
  displayName: 'Beta Kirana',
  emailVerified: true,
};

const TEST_TOKENS: Record<string, AuthenticatedUser> = {
  'valid-token-a': SHOP_A,
  'valid-token-b': SHOP_B,
  'unverified-token': {
    uid: 'unverified_uid',
    email: 'unverified@dukaandost.test',
    displayName: 'Unverified',
    emailVerified: false,
  },
};

const testVerifier: TokenVerifier = async (token: string) => {
  const user = TEST_TOKENS[token];
  if (!user) {
    throw new AppHttpError(401, 'INVALID_TOKEN', 'Invalid or expired authentication token.');
  }
  return user;
};

const CUSTOMER_A_ID = '11111111-1111-4111-8111-111111111111';
const CUSTOMER_B_ID = '22222222-2222-4222-8222-222222222222';
const DRAFT_B_ID = '33333333-3333-4333-8333-333333333333';
const BILL_B_ID = '44444444-4444-4444-8444-444444444444';
const ITEM_A_ID = '55555555-5555-4555-8555-555555555555';

interface RecordedQuery {
  sql: string;
  params: unknown[];
}

function createTenantContractPool() {
  const queries: RecordedQuery[] = [];

  const handleQuery = async (sqlRaw: string, params: unknown[] = []) => {
    const sql = sqlRaw.replace(/\s+/g, ' ').trim();
    queries.push({ sql, params });

    if (
      sql === 'BEGIN' ||
      sql === 'COMMIT' ||
      sql === 'ROLLBACK' ||
      sql.startsWith('SELECT pg_advisory_xact_lock')
    ) {
      return { rows: [], rowCount: 0 };
    }
    if (sql === 'SELECT 1') {
      return { rows: [{ '?column?': 1 }], rowCount: 1 };
    }
    if (sql.startsWith('INSERT INTO shopkeepers')) {
      return { rows: [{ seeded_at: '2026-12-01T00:00:00Z' }], rowCount: 1 };
    }
    if (sql.startsWith('INSERT INTO action_log')) {
      return { rows: [], rowCount: 1 };
    }
    if (sql.includes('FROM customers c JOIN customer_balances cb') && sql.includes('WHERE c.owner_id = $1')) {
      const ownerId = params[0];
      if (ownerId === SHOP_A.uid) {
        return {
          rows: [
            {
              id: CUSTOMER_A_ID,
              name: 'Alpha Customer',
              name_alt: null,
              area_tag: 'Lane 1',
              phone: null,
              credit_limit: null,
              balance: '100.00',
              created_at: '2026-12-01T00:00:00Z',
            },
          ],
          rowCount: 1,
        };
      }
      if (ownerId === SHOP_B.uid) {
        return {
          rows: [
            {
              id: CUSTOMER_B_ID,
              name: 'Beta Secret Customer',
              name_alt: null,
              area_tag: 'Market',
              phone: '9999988888',
              credit_limit: null,
              balance: '950.00',
              created_at: '2026-12-01T00:00:00Z',
            },
          ],
          rowCount: 1,
        };
      }
      return { rows: [], rowCount: 0 };
    }

    if (sql.includes('FROM customers c JOIN customer_balances cb') && sql.includes('WHERE c.id = $1')) {
      const id = params[0];
      if (id === CUSTOMER_B_ID) {
        return {
          rows: [
            {
              id: CUSTOMER_B_ID,
              owner_id: SHOP_B.uid,
              name: 'Beta Secret Customer',
              name_alt: null,
              area_tag: 'Market',
              phone: '9999988888',
              credit_limit: null,
              balance: '950.00',
              created_at: '2026-12-01T00:00:00Z',
            },
          ],
          rowCount: 1,
        };
      }
      if (id === CUSTOMER_A_ID) {
        return {
          rows: [
            {
              id: CUSTOMER_A_ID,
              owner_id: SHOP_A.uid,
              name: 'Alpha Customer',
              name_alt: null,
              area_tag: 'Lane 1',
              phone: null,
              credit_limit: null,
              balance: '100.00',
              created_at: '2026-12-01T00:00:00Z',
            },
          ],
          rowCount: 1,
        };
      }
      return { rows: [], rowCount: 0 };
    }

    if (
      sql.startsWith('SELECT id, owner_id, name, name_alt, area_tag, credit_limit FROM customers WHERE id = $1') ||
      sql.startsWith('SELECT id, owner_id FROM customers WHERE id = $1 FOR UPDATE')
    ) {
      const id = params[0];
      if (id === CUSTOMER_B_ID) {
        return {
          rows: [
            {
              id: CUSTOMER_B_ID,
              owner_id: SHOP_B.uid,
              name: 'Beta Secret Customer',
              name_alt: null,
              area_tag: 'Market',
              credit_limit: null,
            },
          ],
          rowCount: 1,
        };
      }
      if (id === CUSTOMER_A_ID) {
        return {
          rows: [
            {
              id: CUSTOMER_A_ID,
              owner_id: SHOP_A.uid,
              name: 'Alpha Customer',
              name_alt: null,
              area_tag: 'Lane 1',
              credit_limit: null,
            },
          ],
          rowCount: 1,
        };
      }
      return { rows: [], rowCount: 0 };
    }

    if (sql.includes('FROM customers WHERE owner_id = $2')) {
      return { rows: [], rowCount: 0 };
    }

    if (sql.includes('FROM items i LEFT JOIN item_aliases')) {
      const ownerId = params[0];
      if (ownerId === SHOP_A.uid) {
        return {
          rows: [
            {
              id: ITEM_A_ID,
              name: 'Rice',
              unit: 'kg',
              price: '55.00',
              stock_qty: '100.000',
              low_stock_at: '10.000',
              active: true,
              created_at: '2026-12-01T00:00:00Z',
              aliases: [],
            },
          ],
          rowCount: 1,
        };
      }
      return { rows: [], rowCount: 0 };
    }

    if (sql.includes('FROM ledger_entries l')) {
      const ownerId = params[0];
      return {
        rows:
          ownerId === SHOP_B.uid
            ? [
                {
                  id: '9001',
                  customer_id: CUSTOMER_B_ID,
                  customer_name: 'Beta Secret Customer',
                  entry_type: 'credit',
                  delta: '950.00',
                  balance_after: '950.00',
                  bill_id: BILL_B_ID,
                  draft_id: DRAFT_B_ID,
                  reverses_entry_id: null,
                  note: 'Beta private bill',
                  created_at: '2026-12-01T00:00:00Z',
                  bill_no: '1',
                  bill_status: 'active',
                  payment_mode: 'udhaar',
                  bill_total: '950.00',
                  bill_paid_amount: '0.00',
                  transcript: null,
                },
              ]
            : [
                {
                  id: '1001',
                  customer_id: CUSTOMER_A_ID,
                  customer_name: 'Alpha Customer',
                  entry_type: 'credit',
                  delta: '100.00',
                  balance_after: '100.00',
                  bill_id: null,
                  draft_id: null,
                  reverses_entry_id: null,
                  note: 'Alpha entry',
                  created_at: '2026-12-01T00:00:00Z',
                  bill_no: null,
                  bill_status: null,
                  payment_mode: null,
                  bill_total: null,
                  bill_paid_amount: null,
                  transcript: null,
                },
              ],
        rowCount: 1,
      };
    }

    if (sql.includes('FROM bills b')) {
      const ownerId = params[0];
      return {
        rows:
          ownerId === SHOP_B.uid
            ? [
                {
                  id: BILL_B_ID,
                  bill_no: '1',
                  draft_id: DRAFT_B_ID,
                  customer_id: CUSTOMER_B_ID,
                  customer_name: 'Beta Secret Customer',
                  total: '950.00',
                  paid_amount: '0.00',
                  payment_mode: 'udhaar',
                  udhaar_amount: '950.00',
                  status: 'active',
                  reversed_at: null,
                  created_at: '2026-12-01T00:00:00Z',
                  items: [],
                },
              ]
            : [],
        rowCount: ownerId === SHOP_B.uid ? 1 : 0,
      };
    }

    if (sql.startsWith('SELECT * FROM drafts WHERE owner_id = $1 AND idempotency_key = $2')) {
      return { rows: [], rowCount: 0 };
    }

    if (sql.startsWith('SELECT * FROM drafts WHERE id = $1 FOR UPDATE')) {
      if (params[0] === DRAFT_B_ID) {
        return {
          rows: [
            {
              id: DRAFT_B_ID,
              owner_id: SHOP_B.uid,
              idempotency_key: 'b-draft-1',
              status: 'awaiting_confirmation',
              payload: { transaction_type: 'udhaar', customer_id: CUSTOMER_B_ID, amount: '50.00' },
              transcript: null,
              language: null,
              confidence: null,
              needs_approval: false,
              approval_reason: null,
              created_at: '2026-12-01T00:00:00Z',
              updated_at: '2026-12-01T00:00:00Z',
              committed_at: null,
            },
          ],
          rowCount: 1,
        };
      }
      return { rows: [], rowCount: 0 };
    }

    if (sql.startsWith('SELECT * FROM bills WHERE id = $1 FOR UPDATE')) {
      if (params[0] === BILL_B_ID) {
        return {
          rows: [
            {
              id: BILL_B_ID,
              owner_id: SHOP_B.uid,
              bill_no: '1',
              draft_id: DRAFT_B_ID,
              customer_id: CUSTOMER_B_ID,
              total: '950.00',
              paid_amount: '0.00',
              payment_mode: 'udhaar',
              udhaar_amount: '950.00',
              status: 'active',
              reversed_at: null,
              created_at: '2026-12-01T00:00:00Z',
            },
          ],
          rowCount: 1,
        };
      }
      return { rows: [], rowCount: 0 };
    }

    if (sql.startsWith('INSERT INTO customers')) {
      // params[0] must always come from server-verified uid, never client payload!
      return { rows: [{ id: CUSTOMER_A_ID }], rowCount: 1 };
    }

    return { rows: [], rowCount: 0 };
  };

  const pool = {
    query: handleQuery,
    connect: async () => ({
      query: handleQuery,
      release: () => {},
    }),
  };

  return { pool: pool as unknown as Pool, queries };
}

async function startSecurityTestServer(options?: {
  pool?: Pool;
  maxGlobalConnections?: number;
  maxConnectionsPerUser?: number;
  maxConnectionsPerIp?: number;
  maxControlMessagesPerWindow?: number;
  rateWindowMs?: number;
  httpRateLimit?: { windowMs: number; maxRequests: number };
  onUpstreamPrompt?: (text: string) => void;
}) {
  const app = express();
  app.use(express.json({ limit: '1mb' }));

  const state: MigrationState = {
    configured: true,
    migrated: true,
    appliedVersions: [
      '001_initial_schema.sql',
      '002_reversal_and_action_log_columns.sql',
      '003_multi_tenant_shopkeeper_isolation.sql',
    ],
    error: null,
  };

  const contract = createTenantContractPool();
  const pool = options?.pool ?? contract.pool;

  app.get('/api/gemini/status', (_req, res) => {
    res.json({ configured: true, model: 'gemini-3.8-live' });
  });

  app.use(
    '/api',
    createApiRouter({
      getPool: () => pool,
      getMigrationState: () => state,
      verifyToken: testVerifier,
      httpRateLimit: options?.httpRateLimit,
    }),
  );

  const server = http.createServer(app);
  attachGeminiLiveWebSocket(server, {
    verifyToken: testVerifier,
    maxGlobalConnections: options?.maxGlobalConnections ?? 10,
    maxConnectionsPerUser: options?.maxConnectionsPerUser ?? 2,
    maxConnectionsPerIp: options?.maxConnectionsPerIp ?? 5,
    maxControlMessagesPerWindow: options?.maxControlMessagesPerWindow ?? 5,
    rateWindowMs: options?.rateWindowMs ?? 5000,
    createUpstreamSession: async () => {
      const fakeSession: GeminiLiveSessionLike = {
        sendRealtimeInput: () => {},
        sendClientContent: (input) => {
          const text = input.turns?.[0]?.parts?.[0]?.text ?? '';
          options?.onUpstreamPrompt?.(text);
        },
        sendToolResponse: () => {},
        close: () => {},
      };
      return fakeSession;
    },
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const baseUrl = `http://127.0.0.1:${address.port}`;
  const wsUrl = `ws://127.0.0.1:${address.port}/live`;

  return {
    baseUrl,
    wsUrl,
    origin: baseUrl,
    queries: contract.queries,
    close: () => new Promise<void>((resolve, reject) => server.close((e) => (e ? reject(e) : resolve()))),
  };
}

test('1 & 6. Unauthenticated API access and invalid/unverified Firebase tokens are rejected', async () => {
  const srv = await startSecurityTestServer();
  try {
    // Public health remains accessible
    const health = await fetch(`${srv.baseUrl}/api/health`);
    assert.equal(health.status, 200);

    // Every protected route must reject unauthenticated callers with 401
    const unauthRoutes: Array<[string, string, unknown?]> = [
      ['GET', '/api/customers'],
      ['GET', `/api/customers/${CUSTOMER_A_ID}`],
      ['POST', '/api/customers', { name: 'Attacker' }],
      ['PATCH', `/api/customers/${CUSTOMER_A_ID}`, { name: 'Hijacked' }],
      ['GET', '/api/items'],
      ['GET', '/api/transactions'],
      ['GET', '/api/action-log'],
      ['POST', '/api/drafts', { idempotency_key: 'k1', transaction_type: 'udhaar', customer_id: CUSTOMER_A_ID, amount: '50.00' }],
      ['POST', `/api/drafts/${DRAFT_B_ID}/commit`, {}],
      ['POST', `/api/bills/${BILL_B_ID}/reverse`, {}],
    ];

    for (const [method, path, body] of unauthRoutes) {
      const res = await fetch(`${srv.baseUrl}${path}`, {
        method,
        headers: body ? { 'content-type': 'application/json' } : undefined,
        body: body ? JSON.stringify(body) : undefined,
      });
      assert.equal(res.status, 401, `${method} ${path} should return 401 when unauthenticated`);
      const json = (await res.json()) as { error: { code: string } };
      assert.equal(json.error.code, 'UNAUTHENTICATED');
    }

    // Invalid token -> 401 INVALID_TOKEN
    const invalidRes = await fetch(`${srv.baseUrl}/api/customers`, {
      headers: { Authorization: 'Bearer forged.jwt.token' },
    });
    assert.equal(invalidRes.status, 401);
    assert.equal(((await invalidRes.json()) as { error: { code: string } }).error.code, 'INVALID_TOKEN');

    // Unverified email -> 403 EMAIL_NOT_VERIFIED
    const unverifiedRes = await fetch(`${srv.baseUrl}/api/customers`, {
      headers: { Authorization: 'Bearer unverified-token' },
    });
    assert.equal(unverifiedRes.status, 403);
    assert.equal(
      ((await unverifiedRes.json()) as { error: { code: string } }).error.code,
      'EMAIL_NOT_VERIFIED',
    );

    // Real Firebase verifyIdToken rejects malformed/forged JWTs directly
    await assert.rejects(
      () => verifyFirebaseIdToken('not-a-real-firebase-jwt'),
      (err: unknown) => err instanceof AppHttpError && err.status === 401 && err.code === 'INVALID_TOKEN',
    );
  } finally {
    await srv.close();
  }
});

test('2, 3, 4 & 5. Authenticated access works and enforces strict Shopkeeper A vs B data isolation', async () => {
  const srv = await startSecurityTestServer();
  try {
    // 2. Authenticated access as Shopkeeper A works
    const listA = await fetch(`${srv.baseUrl}/api/customers`, {
      headers: { Authorization: 'Bearer valid-token-a' },
    });
    assert.equal(listA.status, 200);
    const bodyA = (await listA.json()) as { customers: Array<{ id: string; name: string }> };
    assert.equal(bodyA.customers.length, 1);
    assert.equal(bodyA.customers[0].id, CUSTOMER_A_ID);
    assert.ok(!bodyA.customers.some((c) => c.id === CUSTOMER_B_ID));

    // Client attempting to spoof owner_id / user_id in POST /api/customers is ignored; server binds SHOP_A.uid
    const createSpoofed = await fetch(`${srv.baseUrl}/api/customers`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        Authorization: 'Bearer valid-token-a',
      },
      body: JSON.stringify({
        name: 'Honest Buyer',
        owner_id: SHOP_B.uid,
        user_id: SHOP_B.uid,
      }),
    });
    assert.equal(createSpoofed.status, 201);
    const insertCustQuery = srv.queries.find((q) => q.sql.startsWith('INSERT INTO customers'));
    assert.ok(insertCustQuery);
    assert.equal(insertCustQuery.params[0], SHOP_A.uid);

    // 3. Shopkeeper A accessing Shopkeeper B's customer by ID or via draft fails with 403 FORBIDDEN
    const getCustB = await fetch(`${srv.baseUrl}/api/customers/${CUSTOMER_B_ID}`, {
      headers: { Authorization: 'Bearer valid-token-a' },
    });
    assert.equal(getCustB.status, 403);
    assert.equal(((await getCustB.json()) as { error: { code: string } }).error.code, 'FORBIDDEN');

    const patchCustB = await fetch(`${srv.baseUrl}/api/customers/${CUSTOMER_B_ID}`, {
      method: 'PATCH',
      headers: {
        'content-type': 'application/json',
        Authorization: 'Bearer valid-token-a',
      },
      body: JSON.stringify({ name: 'Tampered Name', area_tag: 'Lane 9' }),
    });
    assert.equal(patchCustB.status, 403);
    assert.equal(((await patchCustB.json()) as { error: { code: string } }).error.code, 'FORBIDDEN');

    const patchCustA = await fetch(`${srv.baseUrl}/api/customers/${CUSTOMER_A_ID}`, {
      method: 'PATCH',
      headers: {
        'content-type': 'application/json',
        Authorization: 'Bearer valid-token-a',
      },
      body: JSON.stringify({ name: 'Alpha Kirana Updated', area_tag: 'Lane 1' }),
    });
    assert.equal(patchCustA.status, 200);

    const draftCustB = await fetch(`${srv.baseUrl}/api/drafts`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        Authorization: 'Bearer valid-token-a',
      },
      body: JSON.stringify({
        idempotency_key: 'cross-tenant-cust-probe',
        transaction_type: 'udhaar',
        customer_id: CUSTOMER_B_ID,
        amount: '50.00',
      }),
    });
    assert.equal(draftCustB.status, 403);
    assert.equal(((await draftCustB.json()) as { error: { code: string } }).error.code, 'FORBIDDEN');

    // Customer query by name is scoped to owner_id = SHOP_A.uid so Beta's unique customer is invisible
    const queryCustB = await fetch(`${srv.baseUrl}/api/drafts`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        Authorization: 'Bearer valid-token-a',
      },
      body: JSON.stringify({
        idempotency_key: 'cross-tenant-name-probe',
        transaction_type: 'udhaar',
        customer_query: 'Beta Secret Customer',
        amount: '50.00',
      }),
    });
    assert.equal(queryCustB.status, 404);

    // 4. Shopkeeper A's transactions never include Shopkeeper B's bills or ledger entries
    const txA = await fetch(`${srv.baseUrl}/api/transactions`, {
      headers: { Authorization: 'Bearer valid-token-a' },
    });
    assert.equal(txA.status, 200);
    const txABody = (await txA.json()) as {
      ledger_entries: Array<{ customer_id: string }>;
      bills: Array<{ id: string }>;
    };
    assert.equal(txABody.ledger_entries.length, 1);
    assert.equal(txABody.ledger_entries[0].customer_id, CUSTOMER_A_ID);
    assert.equal(txABody.bills.length, 0);

    // 5. Shopkeeper A committing Shopkeeper B's draft or reversing B's bill -> 403 FORBIDDEN
    const commitB = await fetch(`${srv.baseUrl}/api/drafts/${DRAFT_B_ID}/commit`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        Authorization: 'Bearer valid-token-a',
      },
      body: JSON.stringify({}),
    });
    assert.equal(commitB.status, 403);
    assert.equal(((await commitB.json()) as { error: { code: string } }).error.code, 'FORBIDDEN');

    const reverseB = await fetch(`${srv.baseUrl}/api/bills/${BILL_B_ID}/reverse`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        Authorization: 'Bearer valid-token-a',
      },
      body: JSON.stringify({ reason: 'Unauthorized attempt' }),
    });
    assert.equal(reverseB.status, 403);
    assert.equal(((await reverseB.json()) as { error: { code: string } }).error.code, 'FORBIDDEN');
  } finally {
    await srv.close();
  }
});

function expectWsUpgradeFailure(
  url: string,
  options?: WebSocket.ClientOptions,
  protocols?: string | string[],
): Promise<number> {
  return new Promise((resolve, reject) => {
    const ws = protocols ? new WebSocket(url, protocols, options) : new WebSocket(url, options);
    const timer = setTimeout(() => {
      ws.terminate();
      reject(new Error('Timed out waiting for WebSocket rejection'));
    }, 4000);

    ws.on('open', () => {
      clearTimeout(timer);
      ws.close();
      reject(new Error('WebSocket unexpectedly connected instead of failing upgrade'));
    });

    ws.on('unexpected-response', (_req, res) => {
      clearTimeout(timer);
      res.resume();
      resolve(res.statusCode ?? 0);
    });

    ws.on('error', () => {
      // unexpected-response already resolves statusCode; ignore follow-up socket close error
    });
  });
}

function connectAuthenticatedWs(
  url: string,
  options?: WebSocket.ClientOptions,
  protocols?: string | string[],
): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const ws = protocols ? new WebSocket(url, protocols, options) : new WebSocket(url, options);
    const timer = setTimeout(() => {
      ws.terminate();
      reject(new Error('Timed out waiting for WebSocket open'));
    }, 4000);

    ws.on('open', () => {
      clearTimeout(timer);
      resolve(ws);
    });
    ws.on('unexpected-response', (_req, res) => {
      clearTimeout(timer);
      reject(new Error(`Unexpected HTTP status during WS upgrade: ${res.statusCode}`));
    });
    ws.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });
}

test('7. WebSocket /live enforces auth, origin check, connection limits, rate limits, and hides API keys', async () => {
  const receivedPrompts: string[] = [];
  const srv = await startSecurityTestServer({
    maxConnectionsPerUser: 2,
    maxControlMessagesPerWindow: 4,
    rateWindowMs: 10_000,
    onUpstreamPrompt: (t) => receivedPrompts.push(t),
  });

  try {
    // Token helpers sanity check
    assert.equal(extractBearerToken('Bearer abc.def.ghi'), 'abc.def.ghi');
    assert.equal(extractBearerToken('Basic abc'), null);
    assert.equal(
      extractWsAuthToken({
        headers: { 'sec-websocket-protocol': `${WS_LIVE_SUBPROTOCOL}, ${WS_BEARER_SUBPROTOCOL_PREFIX}jwt-123` },
      } as unknown as http.IncomingMessage),
      'jwt-123',
    );
    assert.equal(isWsOriginAllowed('http://127.0.0.1:3000', '127.0.0.1:3000'), true);
    assert.equal(isWsOriginAllowed('https://evil.example', '127.0.0.1:3000'), false);
    assert.equal(isWsOriginAllowed(undefined, '127.0.0.1:3000'), false);

    // Missing Origin -> 403
    assert.equal(
      await expectWsUpgradeFailure(srv.wsUrl, {
        headers: { Authorization: 'Bearer valid-token-a' },
      }),
      403,
    );

    // Cross-site Origin -> 403
    assert.equal(
      await expectWsUpgradeFailure(srv.wsUrl, {
        headers: { Origin: 'https://evil.example', Authorization: 'Bearer valid-token-a' },
      }),
      403,
    );

    // Unauthenticated -> 401
    assert.equal(
      await expectWsUpgradeFailure(srv.wsUrl, {
        headers: { Origin: srv.origin },
      }),
      401,
    );

    // Invalid token -> 401
    assert.equal(
      await expectWsUpgradeFailure(
        srv.wsUrl,
        { headers: { Origin: srv.origin } },
        [WS_LIVE_SUBPROTOCOL, `${WS_BEARER_SUBPROTOCOL_PREFIX}forged-token`],
      ),
      401,
    );

    // Unverified email -> 403
    assert.equal(
      await expectWsUpgradeFailure(
        srv.wsUrl,
        { headers: { Origin: srv.origin } },
        [WS_LIVE_SUBPROTOCOL, `${WS_BEARER_SUBPROTOCOL_PREFIX}unverified-token`],
      ),
      403,
    );

    // Authenticated connection via browser-compatible Sec-WebSocket-Protocol succeeds
    const ws1 = await connectAuthenticatedWs(
      srv.wsUrl,
      { headers: { Origin: srv.origin } },
      [WS_LIVE_SUBPROTOCOL, `${WS_BEARER_SUBPROTOCOL_PREFIX}valid-token-a`],
    );
    assert.equal(ws1.protocol, WS_LIVE_SUBPROTOCOL);

    const readyMsg = await new Promise<Record<string, unknown>>((resolve, reject) => {
      ws1.once('message', (d) => resolve(JSON.parse(d.toString()) as Record<string, unknown>));
      ws1.once('error', reject);
      ws1.send(JSON.stringify({ type: 'init', context: { language: 'te-en' } }));
    });
    assert.equal(readyMsg.type, 'ready');
    assert.equal(readyMsg.uid, SHOP_A.uid);

    // Second concurrent connection for same user allowed (limit = 2)
    const ws2 = await connectAuthenticatedWs(
      srv.wsUrl,
      { headers: { Origin: srv.origin } },
      [WS_LIVE_SUBPROTOCOL, `${WS_BEARER_SUBPROTOCOL_PREFIX}valid-token-a`],
    );

    // Third concurrent connection for same user rejected with 429
    assert.equal(
      await expectWsUpgradeFailure(
        srv.wsUrl,
        { headers: { Origin: srv.origin } },
        [WS_LIVE_SUBPROTOCOL, `${WS_BEARER_SUBPROTOCOL_PREFIX}valid-token-a`],
      ),
      429,
    );

    // Rate limiting: ws1 already sent 1 control message ('init'), max is 4 per window.
    // Sending 4 more rapidly triggers RATE_LIMITED error + close 4029.
    const rateLimitPromise = new Promise<{ errorCode?: string; closeCode: number }>((resolve) => {
      let errorCode: string | undefined;
      ws1.on('message', (raw) => {
        const parsed = JSON.parse(raw.toString()) as { type?: string; code?: string };
        if (parsed.type === 'error') {
          errorCode = parsed.code;
        }
      });
      ws1.on('close', (code) => resolve({ errorCode, closeCode: code }));
    });

    ws1.send(JSON.stringify({ type: 'text', text: 'turn 1' }));
    ws1.send(JSON.stringify({ type: 'text', text: 'turn 2' }));
    ws1.send(JSON.stringify({ type: 'text', text: 'turn 3' }));
    ws1.send(JSON.stringify({ type: 'text', text: 'turn 4 (exceeds limit)' }));

    const rl = await rateLimitPromise;
    assert.equal(rl.errorCode, 'RATE_LIMITED');
    assert.equal(rl.closeCode, 4029);
    assert.ok(receivedPrompts.includes('turn 1'));

    ws2.close();
    await new Promise((r) => setTimeout(r, 40));

    // /api/gemini/status never leaks GEMINI_API_KEY
    const statusRes = await fetch(`${srv.baseUrl}/api/gemini/status`);
    const statusText = await statusRes.text();
    assert.ok(!statusText.includes('AIza'));
  } finally {
    await srv.close();
  }
});

test('8. Public /api/livez succeeds without DATABASE_URL and HTTP API rate limiter enforces 429 RATE_LIMITED', async () => {
  // Verify demo-mode /api/livez even with unconfigured DB state
  const demoApp = express();
  demoApp.use(
    '/api',
    createApiRouter({
      getPool: () => null,
      getMigrationState: () => ({
        configured: false,
        migrated: false,
        appliedVersions: [],
        error: null,
      }),
      verifyToken: testVerifier,
      httpRateLimit: { windowMs: 10_000, maxRequests: 3 },
    }),
  );

  const demoSrv = http.createServer(demoApp);
  await new Promise<void>((resolve) => demoSrv.listen(0, '127.0.0.1', () => resolve()));
  const addr = demoSrv.address();
  assert.ok(addr && typeof addr === 'object');
  const demoUrl = `http://127.0.0.1:${addr.port}`;

  try {
    const livez = await fetch(`${demoUrl}/api/livez`);
    assert.equal(livez.status, 200);
    const livezBody = (await livez.json()) as {
      ok: boolean;
      demoModeReady: boolean;
      databaseConfigured: boolean;
    };
    assert.equal(livezBody.ok, true);
    assert.equal(livezBody.demoModeReady, true);
    assert.equal(livezBody.databaseConfigured, false);

    // 2nd and 3rd requests allowed within limit = 3; 4th request returns 429 RATE_LIMITED
    assert.equal((await fetch(`${demoUrl}/api/livez`)).status, 200);
    assert.equal((await fetch(`${demoUrl}/api/livez`)).status, 200);
    const throttled = await fetch(`${demoUrl}/api/livez`);
    assert.equal(throttled.status, 429);
    assert.ok(Number(throttled.headers.get('retry-after')) >= 1);
    const throttledJson = (await throttled.json()) as { error: { code: string } };
    assert.equal(throttledJson.error.code, 'RATE_LIMITED');
  } finally {
    await new Promise<void>((resolve, reject) => demoSrv.close((e) => (e ? reject(e) : resolve())));
  }
});

test('9. reverseBill rejects reversing a credit bill when prior repayment would drive balance negative', async () => {
  const BILL_A_ID = '66666666-6666-4666-8666-666666666666';
  const queries: string[] = [];

  const handleQuery = async (sqlRaw: string) => {
    const sql = sqlRaw.replace(/\s+/g, ' ').trim();
    queries.push(sql);

    if (sql === 'BEGIN' || sql === 'ROLLBACK' || sql.startsWith('INSERT INTO action_log')) {
      return { rows: [], rowCount: 0 };
    }
    if (sql.startsWith('SELECT * FROM bills WHERE id = $1 FOR UPDATE')) {
      return {
        rows: [
          {
            id: BILL_A_ID,
            owner_id: SHOP_A.uid,
            bill_no: '1',
            draft_id: DRAFT_B_ID,
            customer_id: CUSTOMER_A_ID,
            total: '500.00',
            paid_amount: '0.00',
            payment_mode: 'udhaar',
            udhaar_amount: '500.00',
            status: 'active',
            reversed_at: null,
            created_at: '2026-12-01T00:00:00Z',
          },
        ],
        rowCount: 1,
      };
    }
    if (sql.startsWith('SELECT id FROM customers WHERE id = $1 AND owner_id = $2 FOR UPDATE')) {
      return { rows: [{ id: CUSTOMER_A_ID }], rowCount: 1 };
    }
    if (sql.includes('FROM stock_movements')) {
      return { rows: [], rowCount: 0 };
    }
    if (sql.includes('FROM ledger_entries WHERE bill_id = $1')) {
      return {
        rows: [{ id: '101', customer_id: CUSTOMER_A_ID, delta: '500.00' }],
        rowCount: 1,
      };
    }
    if (sql.includes('SUM(delta)') && sql.includes('FROM ledger_entries')) {
      // Customer already repaid ₹300 of the ₹500 udhaar, leaving only ₹200 due
      return { rows: [{ balance: '200.00' }], rowCount: 1 };
    }
    return { rows: [], rowCount: 0 };
  };

  const mockPool = {
    query: handleQuery,
    connect: async () => ({ query: handleQuery, release: () => {} }),
  } as unknown as Pool;

  await assert.rejects(
    () => reverseBill(mockPool, SHOP_A.uid, BILL_A_ID, { reason: 'Duplicate check' }),
    (err: unknown) =>
      err instanceof AppHttpError && err.status === 409 && err.code === 'REVERSAL_EXCEEDS_BALANCE',
  );
  assert.ok(!queries.some((q) => q.startsWith('INSERT INTO ledger_entries')));
  assert.ok(!queries.some((q) => q.startsWith('UPDATE bills')));
});

