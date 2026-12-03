import type { Pool, PoolClient } from 'pg';
import {
  computeLineTotalPaise,
  formatMoneyPaise,
  formatQtyMilli,
  negateScaledString,
  parseMoneyPaise,
  parseQtyMilli,
} from '../utils/decimal';
import {
  SharedValidationError,
  validateRepaymentAgainstDuePaise,
  validateSalePaymentSplitPaise,
  type ServerPaymentMode,
} from '../utils/ledgerEngine';
import { assertAuthenticatedUser, type AuthenticatedUser } from './auth';
import type { MigrationState } from './db';
import { AppHttpError, mapDatabaseError } from './errors';
import {
  isUuid,
  validateCreateCustomerBody,
  validateCreateDraftBody,
  validateReverseBillBody,
  validateUpdateCustomerBody,
} from './schemas';

interface CustomerRow {
  id: string;
  owner_id: string | null;
  name: string;
  name_alt: string | null;
  area_tag: string | null;
  credit_limit: string | null;
}

interface ItemRow {
  id: string;
  owner_id: string | null;
  name: string;
  unit: string;
  price: string | null;
  stock_qty: string;
  low_stock_at: string;
  active: boolean;
}

interface DraftRow {
  id: string;
  owner_id: string | null;
  idempotency_key: string;
  status: string;
  payload: Record<string, unknown>;
  transcript: string | null;
  language: string | null;
  confidence: string | null;
  needs_approval: boolean;
  approval_reason: string | null;
  created_at: string;
  updated_at: string;
  committed_at: string | null;
}

interface BillRow {
  id: string;
  owner_id: string | null;
  bill_no: string;
  draft_id: string;
  customer_id: string | null;
  total: string;
  paid_amount: string;
  payment_mode: ServerPaymentMode;
  udhaar_amount: string;
  status: 'active' | 'reversed';
  reversed_at: string | null;
  created_at: string;
}

const STARTER_CUSTOMERS: Array<{ name: string; area_tag: string }> = [
  { name: 'Ramesh', area_tag: 'Main Road' },
  { name: 'Ramesh', area_tag: 'Lane 2' },
  { name: 'Lakshmi', area_tag: 'Temple Street' },
  { name: 'Suresh', area_tag: 'Lane 2' },
];

const STARTER_ITEMS: Array<{
  name: string;
  unit: 'kg' | 'litre';
  price: string;
  low_stock_at: string;
  opening_qty: string;
  aliases: Array<{ alias: string; lang: 'en' | 'te-en' | 'te' | 'hi' }>;
}> = [
  {
    name: 'Rice',
    unit: 'kg',
    price: '55.00',
    low_stock_at: '10.000',
    opening_qty: '100.000',
    aliases: [
      { alias: 'rice', lang: 'en' },
      { alias: 'biyyam', lang: 'te-en' },
      { alias: 'బియ్యం', lang: 'te' },
      { alias: 'chawal', lang: 'hi' },
    ],
  },
  {
    name: 'Cooking oil',
    unit: 'litre',
    price: '140.00',
    low_stock_at: '5.000',
    opening_qty: '40.000',
    aliases: [
      { alias: 'oil', lang: 'en' },
      { alias: 'nune', lang: 'te-en' },
      { alias: 'నూనె', lang: 'te' },
      { alias: 'tel', lang: 'hi' },
    ],
  },
  {
    name: 'Toor dal',
    unit: 'kg',
    price: '120.00',
    low_stock_at: '5.000',
    opening_qty: '30.000',
    aliases: [
      { alias: 'dal', lang: 'en' },
      { alias: 'pappu', lang: 'te-en' },
      { alias: 'పప్పు', lang: 'te' },
      { alias: 'toor dal', lang: 'hi' },
    ],
  },
  {
    name: 'Milk',
    unit: 'litre',
    price: '56.00',
    low_stock_at: '5.000',
    opening_qty: '20.000',
    aliases: [
      { alias: 'milk', lang: 'en' },
      { alias: 'paalu', lang: 'te-en' },
      { alias: 'పాలు', lang: 'te' },
      { alias: 'doodh', lang: 'hi' },
    ],
  },
];

export async function ensureShopkeeperProvisioned(
  pool: Pool,
  rawUser: AuthenticatedUser,
): Promise<AuthenticatedUser> {
  const user = assertAuthenticatedUser(rawUser);
  const client = await pool.connect();

  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`shopkeeper_seed:${user.uid}`]);

    const skRes = await client.query<{ seeded_at: string | null }>(
      `INSERT INTO shopkeepers (id, email, display_name)
       VALUES ($1, $2, $3)
       ON CONFLICT (id) DO UPDATE
       SET email = COALESCE(EXCLUDED.email, shopkeepers.email),
           display_name = COALESCE(EXCLUDED.display_name, shopkeepers.display_name)
       RETURNING seeded_at`,
      [user.uid, user.email, user.displayName],
    );

    if (!skRes.rows[0]?.seeded_at) {
      const existingCust = await client.query(
        'SELECT 1 FROM customers WHERE owner_id = $1 LIMIT 1',
        [user.uid],
      );
      const existingItems = await client.query(
        'SELECT 1 FROM items WHERE owner_id = $1 LIMIT 1',
        [user.uid],
      );

      if (existingCust.rowCount === 0) {
        for (const c of STARTER_CUSTOMERS) {
          await client.query(
            `INSERT INTO customers (owner_id, name, area_tag)
             VALUES ($1, $2, $3)`,
            [user.uid, c.name, c.area_tag],
          );
        }
      }

      if (existingItems.rowCount === 0) {
        for (const item of STARTER_ITEMS) {
          const itemRes = await client.query<{ id: string }>(
            `INSERT INTO items (owner_id, name, unit, price, low_stock_at)
             VALUES ($1, $2, $3, $4, $5)
             RETURNING id`,
            [user.uid, item.name, item.unit, item.price, item.low_stock_at],
          );
          const itemId = itemRes.rows[0].id;
          for (const a of item.aliases) {
            await client.query(
              `INSERT INTO item_aliases (item_id, alias, lang)
               VALUES ($1, $2, $3)
               ON CONFLICT DO NOTHING`,
              [itemId, a.alias, a.lang],
            );
          }
          await client.query(
            `INSERT INTO stock_movements (owner_id, item_id, delta, reason)
             VALUES ($1, $2, $3, 'restock')`,
            [user.uid, itemId, item.opening_qty],
          );
        }
      }

      await client.query(
        'UPDATE shopkeepers SET seeded_at = now() WHERE id = $1',
        [user.uid],
      );
    }

    await client.query('COMMIT');
    return user;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw mapErrorWithContext(err);
  } finally {
    client.release();
  }
}

async function recordActionLog(
  pool: Pool,
  params: {
    ownerId: string;
    draftId?: string | null;
    actor: 'shopkeeper' | 'agent' | 'backend';
    action: string;
    entityType: string;
    entityId?: string | null;
    outcome: 'success' | 'rejected' | 'error';
    errorCode?: string | null;
    latencyMs: number;
    detail?: Record<string, unknown>;
  },
): Promise<void> {
  try {
    await pool.query(
      `INSERT INTO action_log (owner_id, draft_id, actor, action, entity_type, entity_id, outcome, error_code, detail, latency_ms)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10)`,
      [
        params.ownerId,
        params.draftId ?? null,
        params.actor,
        params.action,
        params.entityType,
        params.entityId ?? null,
        params.outcome,
        params.errorCode ?? null,
        JSON.stringify(params.detail ?? {}),
        Math.max(0, Math.round(params.latencyMs)),
      ],
    );
  } catch (logErr) {
    console.error('Failed to write action_log row:', logErr instanceof Error ? logErr.message : logErr);
  }
}

function mapErrorWithContext(err: unknown): AppHttpError {
  if (err instanceof AppHttpError) return err;
  if (err instanceof SharedValidationError) {
    const status = err.code === 'REPAYMENT_EXCEEDS_DUE' ? 409 : 400;
    return new AppHttpError(status, err.code, err.message);
  }
  return mapDatabaseError(err);
}

async function resolveCustomer(
  client: PoolClient,
  ownerId: string,
  customerId: string | null,
  customerQuery: string | null,
  lockForUpdate: boolean,
): Promise<CustomerRow | null> {
  if (customerId) {
    const sql = lockForUpdate
      ? 'SELECT id, owner_id, name, name_alt, area_tag, credit_limit FROM customers WHERE id = $1 FOR UPDATE'
      : 'SELECT id, owner_id, name, name_alt, area_tag, credit_limit FROM customers WHERE id = $1';
    const res = await client.query<CustomerRow>(sql, [customerId]);
    if (res.rowCount === 0) {
      throw new AppHttpError(404, 'CUSTOMER_NOT_FOUND', 'Customer not found.');
    }
    if (res.rows[0].owner_id !== ownerId) {
      throw new AppHttpError(403, 'FORBIDDEN', 'You do not have permission to access this customer.');
    }
    return res.rows[0];
  }

  if (customerQuery) {
    const q = customerQuery.trim();
    const res = await client.query<CustomerRow>(
      `SELECT id, owner_id, name, name_alt, area_tag, credit_limit
       FROM customers
       WHERE owner_id = $2
         AND (
           lower(name) = lower($1)
           OR lower(name_alt) = lower($1)
           OR lower(name) LIKE lower($1) || '%'
           OR lower(name_alt) LIKE lower($1) || '%'
           OR lower(name) % lower($1)
           OR lower(name_alt) % lower($1)
         )
       ORDER BY (lower(name) = lower($1) OR lower(name_alt) = lower($1)) DESC,
                GREATEST(COALESCE(similarity(lower(name), lower($1)), 0), COALESCE(similarity(lower(name_alt), lower($1)), 0)) DESC
       LIMIT 10`,
      [q, ownerId],
    );

    if (res.rowCount === 0) {
      throw new AppHttpError(404, 'CUSTOMER_NOT_FOUND', 'No customer matched that name.');
    }
    if (res.rows.length > 1) {
      throw new AppHttpError(409, 'CUSTOMER_AMBIGUOUS', 'Multiple customers matched. Select a specific customer_id.', {
        candidates: res.rows.map((c) => ({
          id: c.id,
          name: c.name,
          area_tag: c.area_tag,
        })),
      });
    }

    const matched = res.rows[0];
    if (lockForUpdate) {
      const locked = await client.query<CustomerRow>(
        'SELECT id, owner_id, name, name_alt, area_tag, credit_limit FROM customers WHERE id = $1 AND owner_id = $2 FOR UPDATE',
        [matched.id, ownerId],
      );
      if (locked.rowCount === 0) {
        throw new AppHttpError(404, 'CUSTOMER_NOT_FOUND', 'Customer not found.');
      }
      return locked.rows[0];
    }
    return matched;
  }

  return null;
}

function aggregateQuantitiesByItem(items: Array<{ item_id: string; qtyMilli: bigint }>): Map<string, bigint> {
  const totals = new Map<string, bigint>();
  for (const line of items) {
    totals.set(line.item_id, (totals.get(line.item_id) ?? 0n) + line.qtyMilli);
  }
  return totals;
}

export async function getHealthStatus(
  pool: Pool | null,
  migrationState: MigrationState,
): Promise<{
  status: number;
  body: Record<string, unknown>;
}> {
  if (!pool || !migrationState.configured) {
    return {
      status: 503,
      body: {
        ok: false,
        server: 'ok',
        database: {
          ok: false,
          configured: false,
          migrated: false,
          error: 'DATABASE_URL is not configured on the server.',
        },
      },
    };
  }

  if (migrationState.error) {
    return {
      status: 503,
      body: {
        ok: false,
        server: 'ok',
        database: {
          ok: false,
          configured: true,
          migrated: false,
          error: migrationState.error,
        },
      },
    };
  }

  try {
    await pool.query('SELECT 1');
    return {
      status: 200,
      body: {
        ok: true,
        server: 'ok',
        database: {
          ok: true,
          configured: true,
          migrated: migrationState.migrated,
          migrationsApplied: migrationState.appliedVersions,
        },
      },
    };
  } catch {
    return {
      status: 503,
      body: {
        ok: false,
        server: 'ok',
        database: {
          ok: false,
          configured: true,
          migrated: migrationState.migrated,
          error: 'PostgreSQL connection check failed.',
        },
      },
    };
  }
}

export async function listCustomers(pool: Pool, ownerId: string) {
  const res = await pool.query(
    `SELECT c.id,
            c.name,
            c.name_alt,
            c.area_tag,
            c.phone,
            c.credit_limit,
            cb.balance,
            c.created_at
     FROM customers c
     JOIN customer_balances cb ON cb.customer_id = c.id
     WHERE c.owner_id = $1
     ORDER BY c.name ASC, c.area_tag ASC NULLS LAST`,
    [ownerId],
  );
  return res.rows;
}

export async function getCustomerById(pool: Pool, ownerId: string, customerId: string) {
  if (!isUuid(customerId)) {
    throw new AppHttpError(400, 'INVALID_REQUEST', 'Customer id must be a valid UUID.');
  }
  const res = await pool.query(
    `SELECT c.id,
            c.owner_id,
            c.name,
            c.name_alt,
            c.area_tag,
            c.phone,
            c.credit_limit,
            cb.balance,
            c.created_at
     FROM customers c
     JOIN customer_balances cb ON cb.customer_id = c.id
     WHERE c.id = $1`,
    [customerId],
  );
  if (res.rowCount === 0) {
    throw new AppHttpError(404, 'CUSTOMER_NOT_FOUND', 'Customer not found.');
  }
  const row = res.rows[0] as { owner_id: string | null } & Record<string, unknown>;
  if (row.owner_id !== ownerId) {
    throw new AppHttpError(403, 'FORBIDDEN', 'You do not have permission to access this customer.');
  }
  const { owner_id: _omitted, ...safeCustomer } = row;
  return safeCustomer;
}

export async function listItems(pool: Pool, ownerId: string) {
  const res = await pool.query(
    `SELECT i.id,
            i.name,
            i.unit,
            i.price,
            i.stock_qty,
            i.low_stock_at,
            i.active,
            i.created_at,
            COALESCE(
              json_agg(json_build_object('alias', a.alias, 'lang', a.lang) ORDER BY a.id)
              FILTER (WHERE a.id IS NOT NULL),
              '[]'::json
            ) AS aliases
     FROM items i
     LEFT JOIN item_aliases a ON a.item_id = i.id
     WHERE i.owner_id = $1 AND i.active = true
     GROUP BY i.id
     ORDER BY i.name ASC`,
    [ownerId],
  );
  return res.rows;
}

export async function listActionLog(pool: Pool, ownerId: string, limit = 50) {
  const safeLimit = Math.min(200, Math.max(1, limit));
  const res = await pool.query(
    `SELECT id, draft_id, actor, action, entity_type, entity_id, outcome, error_code, detail, latency_ms, created_at
     FROM action_log
     WHERE owner_id = $1
     ORDER BY created_at DESC, id DESC
     LIMIT $2`,
    [ownerId, safeLimit],
  );
  return res.rows;
}

export async function createCustomer(pool: Pool, ownerId: string, rawBody: unknown) {
  const startedAt = Date.now();
  try {
    const input = validateCreateCustomerBody(rawBody);
    const client = await pool.connect();
    let createdCustomerId: string;

    try {
      await client.query('BEGIN');
      const custRes = await client.query<{ id: string }>(
        `INSERT INTO customers (owner_id, name, name_alt, area_tag, phone)
         VALUES ($1, $2, $3, $4, $5)
         RETURNING id`,
        [ownerId, input.name, input.name_alt, input.area_tag, input.phone],
      );
      createdCustomerId = custRes.rows[0].id;

      if (input.opening_balance_paise > 0n) {
        await client.query(
          `INSERT INTO ledger_entries (owner_id, customer_id, entry_type, delta, bill_id, draft_id, note)
           VALUES ($1, $2, 'credit', $3, NULL, NULL, 'Opening Balance')`,
          [ownerId, createdCustomerId, formatMoneyPaise(input.opening_balance_paise)],
        );
      }

      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }

    const rowRes = await pool.query(
      `SELECT c.id, c.name, c.name_alt, c.area_tag, c.phone, c.credit_limit, cb.balance, c.created_at
       FROM customers c
       JOIN customer_balances cb ON cb.customer_id = c.id
       WHERE c.id = $1 AND c.owner_id = $2`,
      [createdCustomerId, ownerId],
    );

    await recordActionLog(pool, {
      ownerId,
      draftId: null,
      actor: 'shopkeeper',
      action: 'customer_created',
      entityType: 'customer',
      entityId: createdCustomerId,
      outcome: 'success',
      latencyMs: Date.now() - startedAt,
      detail: {},
    });

    return rowRes.rows[0];
  } catch (err) {
    const mapped = mapErrorWithContext(err);
    await recordActionLog(pool, {
      ownerId,
      draftId: null,
      actor: 'shopkeeper',
      action: 'customer_created',
      entityType: 'customer',
      entityId: null,
      outcome: mapped.status >= 500 ? 'error' : 'rejected',
      errorCode: mapped.code,
      latencyMs: Date.now() - startedAt,
      detail: { error_code: mapped.code },
    });
    throw mapped;
  }
}

export async function updateCustomer(
  pool: Pool,
  ownerId: string,
  customerId: string,
  rawBody: unknown,
) {
  const startedAt = Date.now();
  let ownedByCaller = false;

  try {
    if (!isUuid(customerId)) {
      throw new AppHttpError(400, 'INVALID_REQUEST', 'Customer id must be a valid UUID.');
    }
    const input = validateUpdateCustomerBody(rawBody);
    const client = await pool.connect();

    try {
      await client.query('BEGIN');
      const existing = await client.query<{ id: string; owner_id: string | null }>(
        'SELECT id, owner_id FROM customers WHERE id = $1 FOR UPDATE',
        [customerId],
      );
      if (existing.rowCount === 0) {
        throw new AppHttpError(404, 'CUSTOMER_NOT_FOUND', 'Customer not found.');
      }
      if (existing.rows[0].owner_id !== ownerId) {
        throw new AppHttpError(403, 'FORBIDDEN', 'You do not have permission to update this customer.');
      }
      ownedByCaller = true;

      const nextNameAlt = input.name_alt ?? (input.name.split(/\s+/)[0] || null);
      await client.query(
        `UPDATE customers
         SET name = $1, name_alt = $2, area_tag = $3, phone = $4
         WHERE id = $5 AND owner_id = $6`,
        [input.name, nextNameAlt, input.area_tag, input.phone, customerId, ownerId],
      );
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }

    const rowRes = await pool.query(
      `SELECT c.id, c.name, c.name_alt, c.area_tag, c.phone, c.credit_limit, cb.balance, c.created_at
       FROM customers c
       JOIN customer_balances cb ON cb.customer_id = c.id
       WHERE c.id = $1 AND c.owner_id = $2`,
      [customerId, ownerId],
    );

    await recordActionLog(pool, {
      ownerId,
      draftId: null,
      actor: 'shopkeeper',
      action: 'customer_updated',
      entityType: 'customer',
      entityId: customerId,
      outcome: 'success',
      latencyMs: Date.now() - startedAt,
      detail: {},
    });

    return rowRes.rows[0];
  } catch (err) {
    const mapped = mapErrorWithContext(err);
    await recordActionLog(pool, {
      ownerId,
      draftId: null,
      actor: 'shopkeeper',
      action: 'customer_updated',
      entityType: 'customer',
      entityId: ownedByCaller && isUuid(customerId) ? customerId : null,
      outcome: mapped.status >= 500 ? 'error' : 'rejected',
      errorCode: mapped.code,
      latencyMs: Date.now() - startedAt,
      detail: { error_code: mapped.code },
    });
    throw mapped;
  }
}

export async function listTransactions(pool: Pool, ownerId: string, limit = 100) {
  const safeLimit = Math.min(200, Math.max(1, limit));

  const ledgerRes = await pool.query(
    `WITH ledger_with_balance AS (
       SELECT l.id,
              l.customer_id,
              c.name AS customer_name,
              l.entry_type,
              l.delta,
              SUM(l.delta) OVER (
                PARTITION BY l.customer_id
                ORDER BY l.created_at ASC, l.id ASC
              )::numeric(12,2)::text AS balance_after,
              l.bill_id,
              l.draft_id,
              l.reverses_entry_id,
              l.note,
              l.created_at,
              b.bill_no,
              b.status AS bill_status,
              b.payment_mode,
              b.total AS bill_total,
              b.paid_amount AS bill_paid_amount,
              d.transcript
       FROM ledger_entries l
       JOIN customers c ON c.id = l.customer_id AND c.owner_id = $1
       LEFT JOIN bills b ON b.id = l.bill_id AND b.owner_id = $1
       LEFT JOIN drafts d ON d.id = l.draft_id AND d.owner_id = $1
       WHERE l.owner_id = $1
     )
     SELECT *
     FROM ledger_with_balance
     ORDER BY created_at DESC, id DESC
     LIMIT $2`,
    [ownerId, safeLimit],
  );

  const billsRes = await pool.query(
    `SELECT b.id,
            b.bill_no,
            b.draft_id,
            b.customer_id,
            c.name AS customer_name,
            b.total,
            b.paid_amount,
            b.payment_mode,
            b.udhaar_amount,
            b.status,
            b.reversed_at,
            b.created_at,
            COALESCE(
              json_agg(
                json_build_object(
                  'item_id', bi.item_id,
                  'item_name', i.name,
                  'unit', i.unit,
                  'qty', bi.qty,
                  'unit_price', bi.unit_price,
                  'line_total', bi.line_total
                )
                ORDER BY bi.id
              ) FILTER (WHERE bi.id IS NOT NULL),
              '[]'::json
            ) AS items
     FROM bills b
     LEFT JOIN customers c ON c.id = b.customer_id AND c.owner_id = $1
     LEFT JOIN bill_items bi ON bi.bill_id = b.id
     LEFT JOIN items i ON i.id = bi.item_id AND i.owner_id = $1
     WHERE b.owner_id = $1
     GROUP BY b.id, c.name
     ORDER BY b.created_at DESC
     LIMIT $2`,
    [ownerId, safeLimit],
  );

  return {
    ledger_entries: ledgerRes.rows,
    bills: billsRes.rows,
  };
}

export async function createDraft(pool: Pool, ownerId: string, rawBody: unknown) {
  const startedAt = Date.now();
  let actor: 'shopkeeper' | 'agent' | 'backend' = 'shopkeeper';

  try {
    const input = validateCreateDraftBody(rawBody);
    actor = input.actor;

    const client = await pool.connect();
    let result: { draft: DraftRow; idempotent: boolean };

    try {
      await client.query('BEGIN');

      // Serialize concurrent requests per shopkeeper + idempotency_key.
      await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [
        `${ownerId}:${input.idempotency_key}`,
      ]);

      const existingRes = await client.query<DraftRow>(
        'SELECT * FROM drafts WHERE owner_id = $1 AND idempotency_key = $2',
        [ownerId, input.idempotency_key],
      );

      if (existingRes.rows.length > 0) {
        const existing = existingRes.rows[0];
        const existingHash = existing.payload?.request_hash;
        if (existingHash && existingHash !== input.request_hash) {
          throw new AppHttpError(
            409,
            'DUPLICATE_DRAFT',
            'idempotency_key is already bound to a different draft payload.',
          );
        }
        await client.query('COMMIT');
        result = { draft: existing, idempotent: true };
      } else {
        const customer = await resolveCustomer(
          client,
          ownerId,
          input.customer_id,
          input.customer_query,
          false,
        );

        let payload: Record<string, unknown>;
        let needsApproval = false;
        let approvalReason: string | null = null;

        if (input.transaction_type === 'sale') {
          const itemIds = Array.from(new Set(input.items.map((i) => i.item_id))).sort();
          const itemsRes = await client.query<ItemRow>(
            'SELECT id, owner_id, name, unit, price, stock_qty, low_stock_at, active FROM items WHERE id = ANY($1::uuid[])',
            [itemIds],
          );
          const itemMap = new Map(itemsRes.rows.map((r) => [r.id, r]));

          const requestedQtyByItem = aggregateQuantitiesByItem(input.items);
          for (const [itemId, totalRequestedMilli] of requestedQtyByItem.entries()) {
            const dbItem = itemMap.get(itemId);
            if (dbItem && dbItem.owner_id !== ownerId) {
              throw new AppHttpError(403, 'FORBIDDEN', 'You do not have permission to access one or more items.');
            }
            if (!dbItem || !dbItem.active) {
              throw new AppHttpError(404, 'ITEM_NOT_FOUND', 'One or more items were not found or are inactive.');
            }
            if (dbItem.price === null) {
              throw new AppHttpError(422, 'ITEM_PRICE_MISSING', `Price is not set for item "${dbItem.name}".`);
            }
            const availableMilli = parseQtyMilli(dbItem.stock_qty, 'stock_qty');
            if (availableMilli === null || availableMilli < totalRequestedMilli) {
              throw new AppHttpError(
                409,
                'INSUFFICIENT_STOCK',
                `Insufficient stock for "${dbItem.name}".`,
              );
            }
          }

          let totalPaise = 0n;
          const computedItems = input.items.map((line) => {
            const dbItem = itemMap.get(line.item_id)!;
            const unitPricePaise = parseMoneyPaise(dbItem.price, 'price');
            if (unitPricePaise === null || unitPricePaise < 0n) {
              throw new AppHttpError(422, 'ITEM_PRICE_MISSING', `Invalid price on item "${dbItem.name}".`);
            }
            const lineTotalPaise = computeLineTotalPaise(line.qtyMilli, unitPricePaise);
            totalPaise += lineTotalPaise;
            return {
              item_id: dbItem.id,
              item_name: dbItem.name,
              unit: dbItem.unit,
              qty: line.qty,
              unit_price: formatMoneyPaise(unitPricePaise),
              line_total: formatMoneyPaise(lineTotalPaise),
            };
          });

          const { paidPaise, udhaarPaise } = validateSalePaymentSplitPaise({
            totalPaise,
            paymentMode: input.payment_mode,
            requestedPaidPaise: input.requested_paid_paise,
            hasCustomer: Boolean(customer),
          });

          if (customer && customer.credit_limit !== null && udhaarPaise > 0n) {
            const balRes = await client.query<{ balance: string }>(
              'SELECT balance FROM customer_balances WHERE customer_id = $1 AND owner_id = $2',
              [customer.id, ownerId],
            );
            const currentBalPaise = parseMoneyPaise(balRes.rows[0]?.balance ?? '0.00') ?? 0n;
            const limitPaise = parseMoneyPaise(customer.credit_limit) ?? 0n;
            if (currentBalPaise + udhaarPaise > limitPaise) {
              needsApproval = true;
              approvalReason = 'credit limit exceeded';
            }
          }

          payload = {
            transaction_type: 'sale',
            request_hash: input.request_hash,
            customer_id: customer?.id ?? null,
            payment_mode: input.payment_mode,
            total: formatMoneyPaise(totalPaise),
            paid_amount: formatMoneyPaise(paidPaise),
            udhaar_amount: formatMoneyPaise(udhaarPaise),
            items: computedItems,
            note: input.note,
          };
        } else if (input.transaction_type === 'udhaar') {
          if (!customer) {
            throw new AppHttpError(400, 'CUSTOMER_REQUIRED', 'Udhaar entries require a valid customer.');
          }
          if (customer.credit_limit !== null) {
            const balRes = await client.query<{ balance: string }>(
              'SELECT balance FROM customer_balances WHERE customer_id = $1 AND owner_id = $2',
              [customer.id, ownerId],
            );
            const currentBalPaise = parseMoneyPaise(balRes.rows[0]?.balance ?? '0.00') ?? 0n;
            const limitPaise = parseMoneyPaise(customer.credit_limit) ?? 0n;
            if (currentBalPaise + input.amount_paise > limitPaise) {
              needsApproval = true;
              approvalReason = 'credit limit exceeded';
            }
          }

          payload = {
            transaction_type: 'udhaar',
            request_hash: input.request_hash,
            customer_id: customer.id,
            amount: input.amount,
            note: input.note,
          };
        } else {
          if (!customer) {
            throw new AppHttpError(400, 'CUSTOMER_REQUIRED', 'Repayments require a valid customer.');
          }
          const balRes = await client.query<{ balance: string }>(
            'SELECT balance FROM customer_balances WHERE customer_id = $1 AND owner_id = $2',
            [customer.id, ownerId],
          );
          const currentBalancePaise = parseMoneyPaise(balRes.rows[0]?.balance ?? '0.00') ?? 0n;
          validateRepaymentAgainstDuePaise(input.amount_paise, currentBalancePaise);

          payload = {
            transaction_type: 'repayment',
            request_hash: input.request_hash,
            customer_id: customer.id,
            payment_mode: input.payment_mode,
            amount: input.amount,
            note: input.note,
          };
        }

        const insertRes = await client.query<DraftRow>(
          `INSERT INTO drafts (
             owner_id, idempotency_key, status, payload, transcript, language, confidence, needs_approval, approval_reason
           )
           VALUES ($1, $2, 'awaiting_confirmation', $3::jsonb, $4, $5, $6, $7, $8)
           RETURNING *`,
          [
            ownerId,
            input.idempotency_key,
            JSON.stringify(payload),
            input.transcript,
            input.language,
            input.confidence,
            needsApproval,
            approvalReason,
          ],
        );

        await client.query('COMMIT');
        result = { draft: insertRes.rows[0], idempotent: false };
      }
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }

    await recordActionLog(pool, {
      ownerId,
      draftId: result.draft.id,
      actor,
      action: 'proposed_draft',
      entityType: 'draft',
      entityId: result.draft.id,
      outcome: 'success',
      latencyMs: Date.now() - startedAt,
      detail: {
        transaction_type: result.draft.payload?.transaction_type ?? null,
        idempotent_replay: result.idempotent,
      },
    });

    return result;
  } catch (err) {
    const mapped = mapErrorWithContext(err);
    await recordActionLog(pool, {
      ownerId,
      draftId: null,
      actor,
      action: 'proposed_draft',
      entityType: 'draft',
      entityId: null,
      outcome: mapped.status >= 500 ? 'error' : 'rejected',
      errorCode: mapped.code,
      latencyMs: Date.now() - startedAt,
      detail: {
        error_code: mapped.code,
      },
    });
    throw mapped;
  }
}

export async function commitDraft(pool: Pool, ownerId: string, draftId: string) {
  const startedAt = Date.now();
  let draftOwnedByCaller = false;

  try {
    if (!isUuid(draftId)) {
      throw new AppHttpError(400, 'INVALID_REQUEST', 'Draft id must be a valid UUID.');
    }

    const client = await pool.connect();
    let responseData: {
      draft: DraftRow;
      bill: BillRow | null;
      bill_items: unknown[];
      ledger_entry: unknown | null;
      idempotent: boolean;
    };

    try {
      await client.query('BEGIN');

      const draftRes = await client.query<DraftRow>(
        'SELECT * FROM drafts WHERE id = $1 FOR UPDATE',
        [draftId],
      );
      if (draftRes.rowCount === 0) {
        throw new AppHttpError(404, 'DRAFT_NOT_FOUND', 'Draft not found.');
      }
      const draft = draftRes.rows[0];
      if (draft.owner_id !== ownerId) {
        throw new AppHttpError(403, 'FORBIDDEN', 'You do not have permission to access this draft.');
      }
      draftOwnedByCaller = true;

      if (draft.status === 'committed') {
        const existingBillRes = await client.query<BillRow>(
          'SELECT * FROM bills WHERE draft_id = $1 AND owner_id = $2',
          [draft.id, ownerId],
        );
        const existingBill = existingBillRes.rows[0] ?? null;
        const existingBillItems = existingBill
          ? (
              await client.query(
                'SELECT * FROM bill_items WHERE bill_id = $1 ORDER BY id ASC',
                [existingBill.id],
              )
            ).rows
          : [];
        const existingLedgerRes = await client.query(
          `SELECT * FROM ledger_entries
           WHERE draft_id = $1 AND owner_id = $2 AND entry_type <> 'reversal'
           ORDER BY id ASC LIMIT 1`,
          [draft.id, ownerId],
        );

        await client.query('COMMIT');
        responseData = {
          draft,
          bill: existingBill,
          bill_items: existingBillItems,
          ledger_entry: existingLedgerRes.rows[0] ?? null,
          idempotent: true,
        };
      } else if (draft.status === 'cancelled' || draft.status === 'rejected') {
        throw new AppHttpError(
          409,
          'INVALID_DRAFT_STATUS',
          `Cannot commit draft with status "${draft.status}".`,
        );
      } else {
        const payload = draft.payload ?? {};
        const txType = payload.transaction_type;
        const customerId = typeof payload.customer_id === 'string' ? payload.customer_id : null;

        if (customerId) {
          const custLock = await client.query<CustomerRow>(
            'SELECT id, owner_id, name, name_alt, area_tag, credit_limit FROM customers WHERE id = $1 FOR UPDATE',
            [customerId],
          );
          if (custLock.rowCount === 0) {
            throw new AppHttpError(404, 'CUSTOMER_NOT_FOUND', 'Customer not found.');
          }
          if (custLock.rows[0].owner_id !== ownerId) {
            throw new AppHttpError(403, 'FORBIDDEN', 'You do not have permission to access this customer.');
          }
        }

        if (txType === 'sale') {
          const rawItems = Array.isArray(payload.items) ? payload.items : [];
          if (rawItems.length === 0) {
            throw new AppHttpError(400, 'INVALID_QUANTITY', 'Sale draft has no items.');
          }

          const parsedLines = rawItems.map((rawLine: Record<string, unknown>) => {
            if (!isUuid(rawLine.item_id)) {
              throw new AppHttpError(400, 'INVALID_REQUEST', 'Invalid item_id in draft.');
            }
            const qtyMilli = parseQtyMilli(rawLine.qty, 'qty');
            if (qtyMilli === null || qtyMilli <= 0n) {
              throw new AppHttpError(400, 'INVALID_QUANTITY', 'Item quantity must be greater than zero.');
            }
            return {
              item_id: rawLine.item_id,
              qtyMilli,
              qty: formatQtyMilli(qtyMilli),
            };
          });

          const uniqueSortedIds = Array.from(new Set(parsedLines.map((l) => l.item_id))).sort();
          const lockedItemsRes = await client.query<ItemRow>(
            `SELECT id, owner_id, name, unit, price, stock_qty, low_stock_at, active
             FROM items
             WHERE id = ANY($1::uuid[])
             ORDER BY id ASC
             FOR UPDATE`,
            [uniqueSortedIds],
          );
          const itemMap = new Map(lockedItemsRes.rows.map((r) => [r.id, r]));

          const requestedByItem = aggregateQuantitiesByItem(parsedLines);
          for (const [itemId, totalRequestedMilli] of requestedByItem.entries()) {
            const dbItem = itemMap.get(itemId);
            if (dbItem && dbItem.owner_id !== ownerId) {
              throw new AppHttpError(403, 'FORBIDDEN', 'You do not have permission to access this item.');
            }
            if (!dbItem || !dbItem.active) {
              throw new AppHttpError(404, 'ITEM_NOT_FOUND', 'Item not found or inactive.');
            }
            if (dbItem.price === null) {
              throw new AppHttpError(422, 'ITEM_PRICE_MISSING', `Price is not set for item "${dbItem.name}".`);
            }
            const stockMilli = parseQtyMilli(dbItem.stock_qty, 'stock_qty');
            if (stockMilli === null || stockMilli < totalRequestedMilli) {
              throw new AppHttpError(409, 'INSUFFICIENT_STOCK', `Insufficient stock for "${dbItem.name}".`);
            }
          }

          let totalPaise = 0n;
          const authoritativeLines = parsedLines.map((line) => {
            const dbItem = itemMap.get(line.item_id)!;
            const unitPricePaise = parseMoneyPaise(dbItem.price, 'price');
            if (unitPricePaise === null || unitPricePaise < 0n) {
              throw new AppHttpError(422, 'ITEM_PRICE_MISSING', `Invalid price for "${dbItem.name}".`);
            }
            totalPaise += computeLineTotalPaise(line.qtyMilli, unitPricePaise);
            return {
              item_id: line.item_id,
              qty: line.qty,
              unit_price: formatMoneyPaise(unitPricePaise),
            };
          });

          const paymentMode = payload.payment_mode as ServerPaymentMode;
          const requestedPaidPaise =
            payload.paid_amount !== undefined && payload.paid_amount !== null
              ? parseMoneyPaise(payload.paid_amount, 'paid_amount')
              : null;

          const { paidPaise, udhaarPaise } = validateSalePaymentSplitPaise({
            totalPaise,
            paymentMode,
            requestedPaidPaise,
            hasCustomer: Boolean(customerId),
          });

          const billRes = await client.query<BillRow>(
            `INSERT INTO bills (owner_id, draft_id, customer_id, total, paid_amount, payment_mode, status)
             VALUES ($1, $2, $3, $4, $5, $6, 'active')
             RETURNING *`,
            [
              ownerId,
              draft.id,
              customerId,
              formatMoneyPaise(totalPaise),
              formatMoneyPaise(paidPaise),
              paymentMode,
            ],
          );
          const bill = billRes.rows[0];

          const insertedBillItems: unknown[] = [];
          for (const line of authoritativeLines) {
            const biRes = await client.query(
              `INSERT INTO bill_items (bill_id, item_id, qty, unit_price)
               VALUES ($1, $2, $3, $4)
               RETURNING *`,
              [bill.id, line.item_id, line.qty, line.unit_price],
            );
            insertedBillItems.push(biRes.rows[0]);

            await client.query(
              `INSERT INTO stock_movements (owner_id, item_id, delta, reason, bill_id)
               VALUES ($1, $2, $3, 'sale', $4)`,
              [ownerId, line.item_id, `-${line.qty}`, bill.id],
            );
          }

          let ledgerEntry: unknown | null = null;
          if (udhaarPaise > 0n) {
            if (!customerId) {
              throw new AppHttpError(400, 'CUSTOMER_REQUIRED', 'Credit sales require a named customer.');
            }
            const note = typeof payload.note === 'string' && payload.note.trim() ? payload.note.trim() : 'Bill udhaar';
            const leRes = await client.query(
              `INSERT INTO ledger_entries (owner_id, customer_id, entry_type, delta, bill_id, draft_id, note)
               VALUES ($1, $2, 'credit', $3, $4, $5, $6)
               RETURNING *`,
              [ownerId, customerId, formatMoneyPaise(udhaarPaise), bill.id, draft.id, note],
            );
            ledgerEntry = leRes.rows[0];
          }

          const updatedDraftRes = await client.query<DraftRow>(
            `UPDATE drafts
             SET status = 'committed', committed_at = now()
             WHERE id = $1 AND owner_id = $2
             RETURNING *`,
            [draft.id, ownerId],
          );

          await client.query('COMMIT');
          responseData = {
            draft: updatedDraftRes.rows[0],
            bill,
            bill_items: insertedBillItems,
            ledger_entry: ledgerEntry,
            idempotent: false,
          };
        } else if (txType === 'udhaar') {
          if (!customerId) {
            throw new AppHttpError(400, 'CUSTOMER_REQUIRED', 'Udhaar entries require a customer.');
          }
          const amountPaise = parseMoneyPaise(payload.amount, 'amount');
          if (amountPaise === null || amountPaise <= 0n) {
            throw new AppHttpError(400, 'INVALID_QUANTITY', 'Udhaar amount must be greater than zero.');
          }

          const note =
            typeof payload.note === 'string' && payload.note.trim() ? payload.note.trim() : 'Kirana Udhaar';
          const leRes = await client.query(
            `INSERT INTO ledger_entries (owner_id, customer_id, entry_type, delta, bill_id, draft_id, note)
             VALUES ($1, $2, 'credit', $3, NULL, $4, $5)
             RETURNING *`,
            [ownerId, customerId, formatMoneyPaise(amountPaise), draft.id, note],
          );

          const updatedDraftRes = await client.query<DraftRow>(
            `UPDATE drafts
             SET status = 'committed', committed_at = now()
             WHERE id = $1 AND owner_id = $2
             RETURNING *`,
            [draft.id, ownerId],
          );

          await client.query('COMMIT');
          responseData = {
            draft: updatedDraftRes.rows[0],
            bill: null,
            bill_items: [],
            ledger_entry: leRes.rows[0],
            idempotent: false,
          };
        } else if (txType === 'repayment') {
          if (!customerId) {
            throw new AppHttpError(400, 'CUSTOMER_REQUIRED', 'Repayments require a customer.');
          }
          const amountPaise = parseMoneyPaise(payload.amount, 'amount');
          if (amountPaise === null || amountPaise <= 0n) {
            throw new AppHttpError(400, 'INVALID_QUANTITY', 'Repayment amount must be greater than zero.');
          }

          const balRes = await client.query<{ balance: string }>(
            'SELECT COALESCE(SUM(delta), 0)::numeric(12,2) AS balance FROM ledger_entries WHERE customer_id = $1 AND owner_id = $2',
            [customerId, ownerId],
          );
          const currentDuePaise = parseMoneyPaise(balRes.rows[0]?.balance ?? '0.00') ?? 0n;
          validateRepaymentAgainstDuePaise(amountPaise, currentDuePaise);

          const note =
            typeof payload.note === 'string' && payload.note.trim() ? payload.note.trim() : 'Repayment';
          const leRes = await client.query(
            `INSERT INTO ledger_entries (owner_id, customer_id, entry_type, delta, bill_id, draft_id, note)
             VALUES ($1, $2, 'repayment', $3, NULL, $4, $5)
             RETURNING *`,
            [ownerId, customerId, `-${formatMoneyPaise(amountPaise)}`, draft.id, note],
          );

          const updatedDraftRes = await client.query<DraftRow>(
            `UPDATE drafts
             SET status = 'committed', committed_at = now()
             WHERE id = $1 AND owner_id = $2
             RETURNING *`,
            [draft.id, ownerId],
          );

          await client.query('COMMIT');
          responseData = {
            draft: updatedDraftRes.rows[0],
            bill: null,
            bill_items: [],
            ledger_entry: leRes.rows[0],
            idempotent: false,
          };
        } else {
          throw new AppHttpError(400, 'INVALID_REQUEST', 'Unsupported draft transaction_type.');
        }
      }
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }

    const entityType = responseData.bill ? 'bill' : 'ledger_entry';
    const entityId = responseData.bill
      ? responseData.bill.id
      : responseData.ledger_entry && typeof (responseData.ledger_entry as { id?: unknown }).id !== 'undefined'
        ? String((responseData.ledger_entry as { id: string | number }).id)
        : responseData.draft.id;

    await recordActionLog(pool, {
      ownerId,
      draftId: responseData.draft.id,
      actor: 'backend',
      action: 'committed',
      entityType,
      entityId,
      outcome: 'success',
      latencyMs: Date.now() - startedAt,
      detail: {
        idempotent_replay: responseData.idempotent,
      },
    });

    return responseData;
  } catch (err) {
    const mapped = mapErrorWithContext(err);
    await recordActionLog(pool, {
      ownerId,
      draftId: draftOwnedByCaller && isUuid(draftId) ? draftId : null,
      actor: 'backend',
      action: 'committed',
      entityType: 'draft',
      entityId: draftOwnedByCaller && isUuid(draftId) ? draftId : null,
      outcome: mapped.status >= 500 ? 'error' : 'rejected',
      errorCode: mapped.code,
      latencyMs: Date.now() - startedAt,
      detail: {
        error_code: mapped.code,
      },
    });
    throw mapped;
  }
}

export async function reverseBill(pool: Pool, ownerId: string, billId: string, rawBody: unknown) {
  const startedAt = Date.now();
  let linkedDraftId: string | null = null;
  let billOwnedByCaller = false;

  try {
    if (!isUuid(billId)) {
      throw new AppHttpError(400, 'INVALID_REQUEST', 'Bill id must be a valid UUID.');
    }

    const { reason } = validateReverseBillBody(rawBody);
    const client = await pool.connect();

    let reversedBill: BillRow;
    let reversalStockMovements: unknown[] = [];
    let reversalLedgerEntries: unknown[] = [];

    try {
      await client.query('BEGIN');

      const billRes = await client.query<BillRow>(
        'SELECT * FROM bills WHERE id = $1 FOR UPDATE',
        [billId],
      );
      if (billRes.rowCount === 0) {
        throw new AppHttpError(404, 'BILL_NOT_FOUND', 'Bill not found.');
      }
      const bill = billRes.rows[0];
      if (bill.owner_id !== ownerId) {
        throw new AppHttpError(403, 'FORBIDDEN', 'You do not have permission to reverse this bill.');
      }
      billOwnedByCaller = true;
      linkedDraftId = bill.draft_id;

      if (bill.status === 'reversed') {
        throw new AppHttpError(409, 'BILL_ALREADY_REVERSED', 'This bill has already been reversed.');
      }

      if (bill.customer_id) {
        const custCheck = await client.query(
          'SELECT id FROM customers WHERE id = $1 AND owner_id = $2 FOR UPDATE',
          [bill.customer_id, ownerId],
        );
        if (custCheck.rowCount === 0) {
          throw new AppHttpError(403, 'FORBIDDEN', 'Customer ownership mismatch.');
        }
      }

      const stockRes = await client.query<{ id: string; item_id: string; delta: string }>(
        `SELECT id, item_id, delta
         FROM stock_movements
         WHERE bill_id = $1 AND owner_id = $2 AND reason = 'sale'
         ORDER BY item_id ASC, id ASC`,
        [bill.id, ownerId],
      );

      const distinctItemIds = Array.from(new Set(stockRes.rows.map((m) => m.item_id))).sort();
      if (distinctItemIds.length > 0) {
        await client.query(
          'SELECT id FROM items WHERE id = ANY($1::uuid[]) AND owner_id = $2 ORDER BY id ASC FOR UPDATE',
          [distinctItemIds, ownerId],
        );
      }

      for (const movement of stockRes.rows) {
        const reversalDelta = negateScaledString(movement.delta, 3);
        const revMove = await client.query(
          `INSERT INTO stock_movements (owner_id, item_id, delta, reason, bill_id, reverses_movement_id)
           VALUES ($1, $2, $3, 'reversal', $4, $5)
           RETURNING *`,
          [ownerId, movement.item_id, reversalDelta, bill.id, movement.id],
        );
        reversalStockMovements.push(revMove.rows[0]);
      }

      const ledgerRes = await client.query<{
        id: string;
        customer_id: string;
        delta: string;
      }>(
        `SELECT id, customer_id, delta
         FROM ledger_entries
         WHERE bill_id = $1 AND owner_id = $2 AND entry_type <> 'reversal'
         ORDER BY id ASC`,
        [bill.id, ownerId],
      );

      let netReversalPaise = 0n;
      for (const entry of ledgerRes.rows) {
        const entryDeltaPaise = parseMoneyPaise(entry.delta) ?? 0n;
        netReversalPaise -= entryDeltaPaise;
      }

      if (bill.customer_id && netReversalPaise < 0n) {
        const balRes = await client.query<{ balance: string }>(
          `SELECT COALESCE(SUM(delta), 0)::numeric(12,2) AS balance
           FROM ledger_entries
           WHERE customer_id = $1 AND owner_id = $2`,
          [bill.customer_id, ownerId],
        );
        const currentBalancePaise = parseMoneyPaise(balRes.rows[0]?.balance ?? '0.00') ?? 0n;
        if (currentBalancePaise + netReversalPaise < 0n) {
          throw new AppHttpError(
            409,
            'REVERSAL_EXCEEDS_BALANCE',
            'Cannot reverse this credit bill because part of the due has already been repaid.',
          );
        }
      }

      for (const entry of ledgerRes.rows) {
        const reversalDelta = negateScaledString(entry.delta, 2);
        const reversalNote = reason ? `Reversal: ${reason}` : 'Bill reversal';
        const revLedger = await client.query(
          `INSERT INTO ledger_entries (owner_id, customer_id, entry_type, delta, bill_id, draft_id, reverses_entry_id, note)
           VALUES ($1, $2, 'reversal', $3, $4, $5, $6, $7)
           RETURNING *`,
          [ownerId, entry.customer_id, reversalDelta, bill.id, bill.draft_id, entry.id, reversalNote],
        );
        reversalLedgerEntries.push(revLedger.rows[0]);
      }

      const updatedBillRes = await client.query<BillRow>(
        `UPDATE bills
         SET status = 'reversed', reversed_at = now()
         WHERE id = $1 AND owner_id = $2
         RETURNING *`,
        [bill.id, ownerId],
      );
      reversedBill = updatedBillRes.rows[0];

      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }

    await recordActionLog(pool, {
      ownerId,
      draftId: linkedDraftId,
      actor: 'shopkeeper',
      action: 'reversed',
      entityType: 'bill',
      entityId: reversedBill.id,
      outcome: 'success',
      latencyMs: Date.now() - startedAt,
      detail: {
        stock_reversals: reversalStockMovements.length,
        ledger_reversals: reversalLedgerEntries.length,
      },
    });

    return {
      bill: reversedBill,
      reversal_stock_movements: reversalStockMovements,
      reversal_ledger_entries: reversalLedgerEntries,
    };
  } catch (err) {
    const mapped = mapErrorWithContext(err);
    await recordActionLog(pool, {
      ownerId,
      draftId: billOwnedByCaller ? linkedDraftId : null,
      actor: 'shopkeeper',
      action: 'reversed',
      entityType: 'bill',
      entityId: billOwnedByCaller && isUuid(billId) ? billId : null,
      outcome: mapped.status >= 500 ? 'error' : 'rejected',
      errorCode: mapped.code,
      latencyMs: Date.now() - startedAt,
      detail: {
        error_code: mapped.code,
      },
    });
    throw mapped;
  }
}
