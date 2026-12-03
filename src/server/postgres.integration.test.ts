import assert from 'node:assert/strict';
import http from 'node:http';
import path from 'node:path';
import test, { after, before } from 'node:test';
import express from 'express';
import { Pool } from 'pg';
import { createApiRouter } from './apiRouter';
import type { AuthenticatedUser, TokenVerifier } from './auth';
import { runMigrations, type MigrationState } from './db';
import { AppHttpError } from './errors';

const TEST_DB_URL = (process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL ?? '').trim();
const MIGRATIONS_DIR = path.resolve(process.cwd(), 'migrations');

const SHOPKEEPER_A: AuthenticatedUser = {
  uid: 'pg_shopkeeper_a',
  email: 'shopa@dukaandost.test',
  displayName: 'Shopkeeper A',
  emailVerified: true,
};

const SHOPKEEPER_B: AuthenticatedUser = {
  uid: 'pg_shopkeeper_b',
  email: 'shopb@dukaandost.test',
  displayName: 'Shopkeeper B',
  emailVerified: true,
};

const integrationVerifier: TokenVerifier = async (token: string) => {
  if (token === 'token-a') return SHOPKEEPER_A;
  if (token === 'token-b') return SHOPKEEPER_B;
  throw new AppHttpError(401, 'INVALID_TOKEN', 'Invalid test token.');
};

const AUTH_A = { Authorization: 'Bearer token-a' };
const AUTH_B = { Authorization: 'Bearer token-b' };

async function startTestServer(pool: Pool | null, state: MigrationState) {
  const app = express();
  app.use(express.json({ limit: '1mb' }));
  app.use(
    '/api',
    createApiRouter({
      getPool: () => pool,
      getMigrationState: () => state,
      verifyToken: integrationVerifier,
    }),
  );

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const baseUrl = `http://127.0.0.1:${address.port}`;

  return {
    baseUrl,
    close: () => new Promise<void>((resolve, reject) => server.close((e) => (e ? reject(e) : resolve()))),
  };
}

test('GET /api/health returns clear unconfigured error when DATABASE_URL is missing', async () => {
  const srv = await startTestServer(null, {
    configured: false,
    migrated: false,
    appliedVersions: [],
    error: null,
  });
  try {
    const res = await fetch(`${srv.baseUrl}/api/health`);
    assert.equal(res.status, 503);
    const body = (await res.json()) as { ok: boolean; database: { configured: boolean; error: string } };
    assert.equal(body.ok, false);
    assert.equal(body.database.configured, false);
    assert.match(body.database.error, /DATABASE_URL/i);
  } finally {
    await srv.close();
  }
});

test(
  'PostgreSQL billing, stock, ledger, concurrency, reversal, multi-tenant isolation, and action_log integration suite',
  { skip: !TEST_DB_URL ? 'Set TEST_DATABASE_URL or DATABASE_URL to run real PostgreSQL integration tests.' : false },
  async (t) => {
    const adminPool = new Pool({ connectionString: TEST_DB_URL });
    const schemaName = `dd_test_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;

    await adminPool.query(`CREATE SCHEMA ${schemaName}`);
    const testUrl = new URL(TEST_DB_URL);
    testUrl.searchParams.set('options', `-c search_path=${schemaName},public`);
    const pool = new Pool({ connectionString: testUrl.toString(), max: 12 });

    const migrationState: MigrationState = {
      configured: true,
      migrated: false,
      appliedVersions: [],
      error: null,
    };

    const srv = await startTestServer(pool, migrationState);

    before(async () => {
      const [m1, m2] = await Promise.all([
        runMigrations(pool, MIGRATIONS_DIR),
        runMigrations(pool, MIGRATIONS_DIR),
      ]);
      const allApplied = m1.allApplied.length >= m2.allApplied.length ? m1.allApplied : m2.allApplied;
      migrationState.migrated = true;
      migrationState.appliedVersions = allApplied;
    });

    after(async () => {
      await srv.close();
      await pool.end();
      await adminPool.query(`DROP SCHEMA IF EXISTS ${schemaName} CASCADE`);
      await adminPool.end();
    });

    await t.test('unauthenticated requests return 401 and legacy owner_id=NULL rows are preserved yet isolated', async () => {
      const unauthCust = await fetch(`${srv.baseUrl}/api/customers`);
      assert.equal(unauthCust.status, 401);

      // Legacy seed rows from migration 001 remain untouched in DB with owner_id IS NULL
      const legacyRes = await pool.query<{ cnt: string }>(
        'SELECT count(*)::text AS cnt FROM customers WHERE owner_id IS NULL',
      );
      assert.equal(Number(legacyRes.rows[0].cnt) >= 4, true);

      // Shopkeeper A gets their own seeded starter records and never sees legacy NULL rows
      const custRes = await fetch(`${srv.baseUrl}/api/customers`, { headers: AUTH_A });
      assert.equal(custRes.status, 200);
      const { customers } = (await custRes.json()) as {
        customers: Array<{ id: string; name: string; balance: string }>;
      };
      assert.equal(customers.filter((c) => c.name === 'Ramesh').length, 2);
      assert.equal(customers[0].balance, '0.00');

      const legacyCustRes = await pool.query<{ id: string }>(
        'SELECT id FROM customers WHERE owner_id IS NULL LIMIT 1',
      );
      const legacyProbe = await fetch(`${srv.baseUrl}/api/customers/${legacyCustRes.rows[0].id}`, {
        headers: AUTH_A,
      });
      assert.equal(legacyProbe.status, 403);
    });

    await t.test('health, customers view, items, and idempotent migrations work for Shopkeeper A', async () => {
      const healthRes = await fetch(`${srv.baseUrl}/api/health`);
      assert.equal(healthRes.status, 200);
      const health = (await healthRes.json()) as { ok: boolean; database: { ok: boolean } };
      assert.equal(health.ok, true);
      assert.equal(health.database.ok, true);

      const itemsRes = await fetch(`${srv.baseUrl}/api/items`, { headers: AUTH_A });
      assert.equal(itemsRes.status, 200);
      const { items } = (await itemsRes.json()) as {
        items: Array<{ id: string; name: string; price: string; stock_qty: string }>;
      };
      assert.ok(items.some((i) => i.name === 'Rice' && i.stock_qty === '100.000'));
    });

    await t.test('two customers named Ramesh return CUSTOMER_AMBIGUOUS until one is chosen', async () => {
      const itemsRes = await fetch(`${srv.baseUrl}/api/items`, { headers: AUTH_A });
      const { items } = (await itemsRes.json()) as { items: Array<{ id: string; name: string }> };
      const rice = items.find((i) => i.name === 'Rice')!;

      const res = await fetch(`${srv.baseUrl}/api/drafts`, {
        method: 'POST',
        headers: { ...AUTH_A, 'content-type': 'application/json' },
        body: JSON.stringify({
          idempotency_key: 'ambig-ramesh-1',
          transaction_type: 'sale',
          customer_query: 'Ramesh',
          payment_mode: 'udhaar',
          items: [{ item_id: rice.id, qty: '2.000' }],
        }),
      });
      assert.equal(res.status, 409);
      const body = (await res.json()) as {
        error: { code: string; details: { candidates: Array<{ id: string; name: string }> } };
      };
      assert.equal(body.error.code, 'CUSTOMER_AMBIGUOUS');
      assert.equal(body.error.details.candidates.length, 2);

      const chosenId = body.error.details.candidates[0].id;
      const okRes = await fetch(`${srv.baseUrl}/api/drafts`, {
        method: 'POST',
        headers: { ...AUTH_A, 'content-type': 'application/json' },
        body: JSON.stringify({
          idempotency_key: 'ambig-ramesh-chosen-1',
          transaction_type: 'sale',
          customer_id: chosenId,
          payment_mode: 'udhaar',
          items: [{ item_id: rice.id, qty: '2.000' }],
        }),
      });
      assert.equal(okRes.status, 201);
    });

    await t.test('concurrent duplicate idempotency_key creates only one draft', async () => {
      const itemsRes = await fetch(`${srv.baseUrl}/api/items`, { headers: AUTH_A });
      const { items } = (await itemsRes.json()) as { items: Array<{ id: string; name: string }> };
      const milk = items.find((i) => i.name === 'Milk')!;

      const payload = {
        idempotency_key: 'concurrent-idem-1',
        transaction_type: 'sale',
        payment_mode: 'cash',
        items: [{ item_id: milk.id, qty: '1.000' }],
      };

      const responses = await Promise.all(
        Array.from({ length: 5 }, () =>
          fetch(`${srv.baseUrl}/api/drafts`, {
            method: 'POST',
            headers: { ...AUTH_A, 'content-type': 'application/json' },
            body: JSON.stringify(payload),
          }).then((r) => r.json() as Promise<{ draft: { id: string } }>),
        ),
      );

      const uniqueIds = new Set(responses.map((r) => r.draft.id));
      assert.equal(uniqueIds.size, 1);

      const countRes = await pool.query<{ cnt: string }>(
        "SELECT count(*)::text AS cnt FROM drafts WHERE owner_id = $1 AND idempotency_key = 'concurrent-idem-1'",
        [SHOPKEEPER_A.uid],
      );
      assert.equal(countRes.rows[0].cnt, '1');
    });

    await t.test('committing the same draft twice (and concurrently) creates only one bill', async () => {
      const custRes = await fetch(`${srv.baseUrl}/api/customers`, { headers: AUTH_A });
      const { customers } = (await custRes.json()) as { customers: Array<{ id: string; name: string }> };
      const lakshmi = customers.find((c) => c.name === 'Lakshmi')!;

      const itemsRes = await fetch(`${srv.baseUrl}/api/items`, { headers: AUTH_A });
      const { items } = (await itemsRes.json()) as {
        items: Array<{ id: string; name: string; stock_qty: string }>;
      };
      const dal = items.find((i) => i.name === 'Toor dal')!;
      const stockBefore = dal.stock_qty;

      const draftRes = await fetch(`${srv.baseUrl}/api/drafts`, {
        method: 'POST',
        headers: { ...AUTH_A, 'content-type': 'application/json' },
        body: JSON.stringify({
          idempotency_key: 'double-commit-draft-1',
          transaction_type: 'sale',
          customer_id: lakshmi.id,
          payment_mode: 'mixed',
          paid_amount: '40.00',
          items: [{ item_id: dal.id, qty: '2.000' }],
        }),
      });
      assert.equal(draftRes.status, 201);
      const { draft } = (await draftRes.json()) as { draft: { id: string } };

      const commits = await Promise.all([
        fetch(`${srv.baseUrl}/api/drafts/${draft.id}/commit`, { method: 'POST', headers: AUTH_A }),
        fetch(`${srv.baseUrl}/api/drafts/${draft.id}/commit`, { method: 'POST', headers: AUTH_A }),
        fetch(`${srv.baseUrl}/api/drafts/${draft.id}/commit`, { method: 'POST', headers: AUTH_A }),
      ]);
      for (const c of commits) {
        assert.equal(c.status, 200);
      }

      const bodies = (await Promise.all(commits.map((c) => c.json()))) as Array<{ bill: { id: string } }>;
      const billIds = new Set(bodies.map((b) => b.bill.id));
      assert.equal(billIds.size, 1);

      const billCount = await pool.query<{ cnt: string }>(
        'SELECT count(*)::text AS cnt FROM bills WHERE draft_id = $1',
        [draft.id],
      );
      assert.equal(billCount.rows[0].cnt, '1');

      const dalAfterRes = await pool.query<{ stock_qty: string }>('SELECT stock_qty FROM items WHERE id = $1', [
        dal.id,
      ]);
      assert.equal(dalAfterRes.rows[0].stock_qty, '28.000');
      assert.notEqual(stockBefore, dalAfterRes.rows[0].stock_qty);

      const balRes = await pool.query<{ balance: string }>(
        'SELECT balance FROM customer_balances WHERE customer_id = $1',
        [lakshmi.id],
      );
      assert.equal(balRes.rows[0].balance, '200.00');
    });

    await t.test('selling more stock than available fails and changes nothing (including concurrent race)', async () => {
      const itemsRes = await fetch(`${srv.baseUrl}/api/items`, { headers: AUTH_A });
      const { items } = (await itemsRes.json()) as {
        items: Array<{ id: string; name: string; stock_qty: string }>;
      };
      const oil = items.find((i) => i.name === 'Cooking oil')!;

      const oversellRes = await fetch(`${srv.baseUrl}/api/drafts`, {
        method: 'POST',
        headers: { ...AUTH_A, 'content-type': 'application/json' },
        body: JSON.stringify({
          idempotency_key: 'oversell-1',
          transaction_type: 'sale',
          payment_mode: 'cash',
          items: [{ item_id: oil.id, qty: '45.000' }],
        }),
      });
      assert.equal(oversellRes.status, 409);
      const oversellErr = (await oversellRes.json()) as { error: { code: string } };
      assert.equal(oversellErr.error.code, 'INSUFFICIENT_STOCK');

      const [d1, d2] = await Promise.all([
        fetch(`${srv.baseUrl}/api/drafts`, {
          method: 'POST',
          headers: { ...AUTH_A, 'content-type': 'application/json' },
          body: JSON.stringify({
            idempotency_key: 'race-oil-1',
            transaction_type: 'sale',
            payment_mode: 'cash',
            items: [{ item_id: oil.id, qty: '25.000' }],
          }),
        }).then((r) => r.json() as Promise<{ draft: { id: string } }>),
        fetch(`${srv.baseUrl}/api/drafts`, {
          method: 'POST',
          headers: { ...AUTH_A, 'content-type': 'application/json' },
          body: JSON.stringify({
            idempotency_key: 'race-oil-2',
            transaction_type: 'sale',
            payment_mode: 'cash',
            items: [{ item_id: oil.id, qty: '25.000' }],
          }),
        }).then((r) => r.json() as Promise<{ draft: { id: string } }>),
      ]);

      const [c1, c2] = await Promise.all([
        fetch(`${srv.baseUrl}/api/drafts/${d1.draft.id}/commit`, { method: 'POST', headers: AUTH_A }),
        fetch(`${srv.baseUrl}/api/drafts/${d2.draft.id}/commit`, { method: 'POST', headers: AUTH_A }),
      ]);
      const statuses = [c1.status, c2.status].sort((a, b) => a - b);
      assert.deepEqual(statuses, [200, 409]);

      const oilAfter = await pool.query<{ stock_qty: string }>('SELECT stock_qty FROM items WHERE id = $1', [
        oil.id,
      ]);
      assert.equal(oilAfter.rows[0].stock_qty, '15.000');
    });

    await t.test('repayment above balance fails and concurrent repayments serialize safely', async () => {
      const custRes = await fetch(`${srv.baseUrl}/api/customers`, { headers: AUTH_A });
      const { customers } = (await custRes.json()) as {
        customers: Array<{ id: string; name: string; balance: string }>;
      };
      const lakshmi = customers.find((c) => c.name === 'Lakshmi')!;

      const overpayDraft = await fetch(`${srv.baseUrl}/api/drafts`, {
        method: 'POST',
        headers: { ...AUTH_A, 'content-type': 'application/json' },
        body: JSON.stringify({
          idempotency_key: 'overpay-lakshmi-1',
          transaction_type: 'repayment',
          customer_id: lakshmi.id,
          amount: '250.00',
        }),
      });
      assert.equal(overpayDraft.status, 409);
      const overpayErr = (await overpayDraft.json()) as { error: { code: string } };
      assert.equal(overpayErr.error.code, 'REPAYMENT_EXCEEDS_DUE');

      const [r1, r2] = await Promise.all([
        fetch(`${srv.baseUrl}/api/drafts`, {
          method: 'POST',
          headers: { ...AUTH_A, 'content-type': 'application/json' },
          body: JSON.stringify({
            idempotency_key: 'race-repay-1',
            transaction_type: 'repayment',
            customer_id: lakshmi.id,
            amount: '150.00',
          }),
        }).then((r) => r.json() as Promise<{ draft: { id: string } }>),
        fetch(`${srv.baseUrl}/api/drafts`, {
          method: 'POST',
          headers: { ...AUTH_A, 'content-type': 'application/json' },
          body: JSON.stringify({
            idempotency_key: 'race-repay-2',
            transaction_type: 'repayment',
            customer_id: lakshmi.id,
            amount: '150.00',
          }),
        }).then((r) => r.json() as Promise<{ draft: { id: string } }>),
      ]);

      const [rc1, rc2] = await Promise.all([
        fetch(`${srv.baseUrl}/api/drafts/${r1.draft.id}/commit`, { method: 'POST', headers: AUTH_A }),
        fetch(`${srv.baseUrl}/api/drafts/${r2.draft.id}/commit`, { method: 'POST', headers: AUTH_A }),
      ]);
      assert.deepEqual([rc1.status, rc2.status].sort((a, b) => a - b), [200, 409]);

      const balAfter = await pool.query<{ balance: string }>(
        'SELECT balance FROM customer_balances WHERE customer_id = $1',
        [lakshmi.id],
      );
      assert.equal(balAfter.rows[0].balance, '50.00');
    });

    await t.test('reversing a bill restores stock and balance via new rows and blocks concurrent double reversal', async () => {
      const custRes = await fetch(`${srv.baseUrl}/api/customers`, { headers: AUTH_A });
      const { customers } = (await custRes.json()) as {
        customers: Array<{ id: string; name: string; balance: string }>;
      };
      const suresh = customers.find((c) => c.name === 'Suresh')!;

      const itemsRes = await fetch(`${srv.baseUrl}/api/items`, { headers: AUTH_A });
      const { items } = (await itemsRes.json()) as {
        items: Array<{ id: string; name: string; stock_qty: string }>;
      };
      const rice = items.find((i) => i.name === 'Rice')!;
      const riceStockBefore = rice.stock_qty;

      const draftRes = await fetch(`${srv.baseUrl}/api/drafts`, {
        method: 'POST',
        headers: { ...AUTH_A, 'content-type': 'application/json' },
        body: JSON.stringify({
          idempotency_key: 'reverse-test-draft-1',
          transaction_type: 'sale',
          customer_id: suresh.id,
          payment_mode: 'udhaar',
          items: [{ item_id: rice.id, qty: '3.000' }],
        }),
      });
      const { draft } = (await draftRes.json()) as { draft: { id: string } };
      const commitRes = await fetch(`${srv.baseUrl}/api/drafts/${draft.id}/commit`, {
        method: 'POST',
        headers: AUTH_A,
      });
      const { bill } = (await commitRes.json()) as { bill: { id: string } };

      const [rev1, rev2] = await Promise.all([
        fetch(`${srv.baseUrl}/api/bills/${bill.id}/reverse`, {
          method: 'POST',
          headers: { ...AUTH_A, 'content-type': 'application/json' },
          body: JSON.stringify({ reason: 'Customer cancelled' }),
        }),
        fetch(`${srv.baseUrl}/api/bills/${bill.id}/reverse`, {
          method: 'POST',
          headers: { ...AUTH_A, 'content-type': 'application/json' },
          body: JSON.stringify({ reason: 'Duplicate reversal' }),
        }),
      ]);

      assert.deepEqual([rev1.status, rev2.status].sort((a, b) => a - b), [200, 409]);

      const riceAfter = await pool.query<{ stock_qty: string }>('SELECT stock_qty FROM items WHERE id = $1', [
        rice.id,
      ]);
      assert.equal(riceAfter.rows[0].stock_qty, riceStockBefore);

      const sureshAfter = await pool.query<{ balance: string }>(
        'SELECT balance FROM customer_balances WHERE customer_id = $1',
        [suresh.id],
      );
      assert.equal(sureshAfter.rows[0].balance, '0.00');
    });

    await t.test('item missing price returns ITEM_PRICE_MISSING and action_log captures tenant-scoped outcomes', async () => {
      const nullItemRes = await pool.query<{ id: string }>(
        "INSERT INTO items (owner_id, name, unit, price, low_stock_at) VALUES ($1, 'Loose Sugar', 'kg', NULL, 5) RETURNING id",
        [SHOPKEEPER_A.uid],
      );
      const sugarId = nullItemRes.rows[0].id;
      await pool.query(
        "INSERT INTO stock_movements (owner_id, item_id, delta, reason) VALUES ($1, $2, 10, 'restock')",
        [SHOPKEEPER_A.uid, sugarId],
      );

      const res = await fetch(`${srv.baseUrl}/api/drafts`, {
        method: 'POST',
        headers: { ...AUTH_A, 'content-type': 'application/json' },
        body: JSON.stringify({
          idempotency_key: 'missing-price-1',
          transaction_type: 'sale',
          payment_mode: 'cash',
          items: [{ item_id: sugarId, qty: '1.000' }],
        }),
      });
      assert.equal(res.status, 422);
      const errBody = (await res.json()) as { error: { code: string } };
      assert.equal(errBody.error.code, 'ITEM_PRICE_MISSING');

      const logRes = await fetch(`${srv.baseUrl}/api/action-log?limit=100`, { headers: AUTH_A });
      assert.equal(logRes.status, 200);
      const { entries } = (await logRes.json()) as {
        entries: Array<{ action: string; outcome: string; error_code: string | null; latency_ms: number }>;
      };
      assert.ok(entries.some((e) => e.outcome === 'rejected' && e.error_code === 'ITEM_PRICE_MISSING' && e.latency_ms >= 0));
      assert.ok(entries.some((e) => e.action === 'committed' && e.outcome === 'success'));
      assert.ok(entries.some((e) => e.action === 'reversed' && e.outcome === 'success'));
    });

    await t.test('Shopkeeper B is completely isolated from Shopkeeper A customers, drafts, bills, transactions, and DB references', async () => {
      // Create a private customer and committed bill in Shopkeeper B
      const createB = await fetch(`${srv.baseUrl}/api/customers`, {
        method: 'POST',
        headers: { ...AUTH_B, 'content-type': 'application/json' },
        body: JSON.stringify({
          name: 'Beta Exclusive Trader',
          area_tag: 'North Gate',
          opening_balance: '300.00',
        }),
      });
      assert.equal(createB.status, 201);
      const { customer: custB } = (await createB.json()) as { customer: { id: string } };

      const itemsBRes = await fetch(`${srv.baseUrl}/api/items`, { headers: AUTH_B });
      assert.equal(itemsBRes.status, 200);
      const { items: itemsB } = (await itemsBRes.json()) as { items: Array<{ id: string; name: string }> };
      assert.ok(itemsB.some((i) => i.name === 'Rice'));
      const riceB = itemsB.find((i) => i.name === 'Rice')!;

      const draftBRes = await fetch(`${srv.baseUrl}/api/drafts`, {
        method: 'POST',
        headers: { ...AUTH_B, 'content-type': 'application/json' },
        body: JSON.stringify({
          idempotency_key: 'shared-idem-key',
          transaction_type: 'sale',
          customer_id: custB.id,
          payment_mode: 'udhaar',
          items: [{ item_id: riceB.id, qty: '2.000' }],
        }),
      });
      assert.equal(draftBRes.status, 201);
      const { draft: draftB } = (await draftBRes.json()) as { draft: { id: string } };

      const commitBRes = await fetch(`${srv.baseUrl}/api/drafts/${draftB.id}/commit`, {
        method: 'POST',
        headers: AUTH_B,
      });
      assert.equal(commitBRes.status, 200);
      const { bill: billB } = (await commitBRes.json()) as { bill: { id: string } };

      // Shopkeeper A can reuse the exact same idempotency_key in their own tenant namespace
      const draftARes = await fetch(`${srv.baseUrl}/api/drafts`, {
        method: 'POST',
        headers: { ...AUTH_A, 'content-type': 'application/json' },
        body: JSON.stringify({
          idempotency_key: 'shared-idem-key',
          transaction_type: 'udhaar',
          customer_query: 'Suresh',
          amount: '10.00',
        }),
      });
      assert.equal(draftARes.status, 201);

      // Shopkeeper A cannot list or fetch Shopkeeper B's customer
      const listA = await fetch(`${srv.baseUrl}/api/customers`, { headers: AUTH_A });
      const { customers: customersA } = (await listA.json()) as { customers: Array<{ id: string }> };
      assert.equal(customersA.some((c) => c.id === custB.id), false);

      const getCustBAsA = await fetch(`${srv.baseUrl}/api/customers/${custB.id}`, { headers: AUTH_A });
      assert.equal(getCustBAsA.status, 403);

      // Shopkeeper A cannot see Shopkeeper B's bill or ledger entry
      const txA = await fetch(`${srv.baseUrl}/api/transactions?limit=200`, { headers: AUTH_A });
      const txABody = (await txA.json()) as {
        ledger_entries: Array<{ customer_id: string }>;
        bills: Array<{ id: string }>;
      };
      assert.equal(txABody.ledger_entries.some((e) => e.customer_id === custB.id), false);
      assert.equal(txABody.bills.some((b) => b.id === billB.id), false);

      // Shopkeeper A cannot commit another pending draft of B or reverse B's bill
      const draftB2Res = await fetch(`${srv.baseUrl}/api/drafts`, {
        method: 'POST',
        headers: { ...AUTH_B, 'content-type': 'application/json' },
        body: JSON.stringify({
          idempotency_key: 'b-pending-draft',
          transaction_type: 'udhaar',
          customer_id: custB.id,
          amount: '50.00',
        }),
      });
      const { draft: draftB2 } = (await draftB2Res.json()) as { draft: { id: string } };

      const commitB2AsA = await fetch(`${srv.baseUrl}/api/drafts/${draftB2.id}/commit`, {
        method: 'POST',
        headers: AUTH_A,
      });
      assert.equal(commitB2AsA.status, 403);

      const reverseBAsA = await fetch(`${srv.baseUrl}/api/bills/${billB.id}/reverse`, {
        method: 'POST',
        headers: { ...AUTH_A, 'content-type': 'application/json' },
        body: JSON.stringify({ reason: 'Unauthorized reversal' }),
      });
      assert.equal(reverseBAsA.status, 403);

      // Database trigger itself rejects cross-tenant ledger_entries insert even in raw SQL
      await assert.rejects(
        () =>
          pool.query(
            `INSERT INTO ledger_entries (owner_id, customer_id, entry_type, delta, note)
             VALUES ($1, $2, 'credit', 25.00, 'Trigger test')`,
            [SHOPKEEPER_A.uid, custB.id],
          ),
        (err: unknown) =>
          typeof err === 'object' &&
          err !== null &&
          String((err as { message?: string }).message).includes('CROSS_TENANT_REFERENCE'),
      );
    });
  },
);
