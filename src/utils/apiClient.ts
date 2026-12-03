import { auth } from '../lib/firebase';
import type { BillRecord, CatalogItem, Customer, LedgerTransaction } from '../types/ledger';
import { formatMoneyPaise, parseMoneyPaise } from './decimal';

export interface ApiHealthResponse {
  ok: boolean;
  server: string;
  database: {
    ok: boolean;
    configured: boolean;
    migrated: boolean;
    migrationsApplied?: string[];
    error?: string;
  };
}

export interface ApiErrorPayload {
  error?: {
    code?: string;
    message?: string;
    details?: Record<string, unknown>;
  };
}

export class ApiClientError extends Error {
  readonly code: string;
  readonly status: number;
  readonly details?: Record<string, unknown>;

  constructor(status: number, code: string, message: string, details?: Record<string, unknown>) {
    super(message);
    this.name = 'ApiClientError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

async function getAuthHeaders(): Promise<Record<string, string>> {
  const user = auth.currentUser;
  if (!user) {
    throw new ApiClientError(401, 'UNAUTHENTICATED', 'Sign in with Google to access your store ledger.');
  }
  const token = await user.getIdToken();
  return {
    Authorization: `Bearer ${token}`,
  };
}

async function fetchJson<T>(url: string, init?: RequestInit): Promise<T> {
  const authHeaders = await getAuthHeaders();
  const res = await fetch(url, {
    ...init,
    headers: {
      'content-type': 'application/json',
      ...authHeaders,
      ...(init?.headers ?? {}),
    },
  });
  const data = (await res.json()) as T & ApiErrorPayload;
  if (!res.ok) {
    const code = data.error?.code ?? 'REQUEST_FAILED';
    const message = data.error?.message ?? `Request failed with status ${res.status}`;
    throw new ApiClientError(res.status, code, message, data.error?.details);
  }
  return data;
}

export async function fetchApiHealth(): Promise<ApiHealthResponse | null> {
  try {
    const res = await fetch('/api/health');
    return (await res.json()) as ApiHealthResponse;
  } catch {
    return null;
  }
}

interface RawDbCustomer {
  id: string;
  name: string;
  name_alt: string | null;
  area_tag: string | null;
  phone: string | null;
  balance: string;
  created_at: string;
}

export async function fetchCustomersFromApi(): Promise<Customer[]> {
  const data = await fetchJson<{ customers: RawDbCustomer[] }>('/api/customers');
  return data.customers.map((c) => {
    const paise = parseMoneyPaise(c.balance) ?? 0n;
    return {
      id: c.id,
      name: c.name,
      nickname: c.name_alt ?? (c.name.split(/\s+/)[0] || ''),
      tag: c.area_tag || 'Registered Customer',
      phone: c.phone || '',
      balance: Number(formatMoneyPaise(paise)),
      updatedAt: c.created_at,
    };
  });
}

export async function createCustomerViaApi(input: {
  name: string;
  tag: string;
  phone: string;
  openingBalance?: number;
}): Promise<Customer> {
  const data = await fetchJson<{ customer: RawDbCustomer }>('/api/customers', {
    method: 'POST',
    body: JSON.stringify({
      name: input.name,
      area_tag: input.tag,
      phone: input.phone || null,
      opening_balance:
        input.openingBalance && input.openingBalance > 0
          ? `${Math.round(input.openingBalance)}.00`
          : undefined,
    }),
  });
  const c = data.customer;
  const paise = parseMoneyPaise(c.balance) ?? 0n;
  return {
    id: c.id,
    name: c.name,
    nickname: c.name_alt ?? (c.name.split(/\s+/)[0] || ''),
    tag: c.area_tag || 'Registered Customer',
    phone: c.phone || '',
    balance: Number(formatMoneyPaise(paise)),
    updatedAt: c.created_at,
  };
}

export async function updateCustomerViaApi(
  customerId: string,
  input: { name: string; tag: string; phone: string },
): Promise<Customer> {
  const data = await fetchJson<{ customer: RawDbCustomer }>(`/api/customers/${customerId}`, {
    method: 'PATCH',
    body: JSON.stringify({
      name: input.name,
      area_tag: input.tag,
      phone: input.phone || null,
    }),
  });
  const c = data.customer;
  const paise = parseMoneyPaise(c.balance) ?? 0n;
  return {
    id: c.id,
    name: c.name,
    nickname: c.name_alt ?? (c.name.split(/\s+/)[0] || ''),
    tag: c.area_tag || 'Registered Customer',
    phone: c.phone || '',
    balance: Number(formatMoneyPaise(paise)),
    updatedAt: c.created_at,
  };
}

export async function fetchItemsFromApi(): Promise<CatalogItem[]> {
  const data = await fetchJson<{ items: CatalogItem[] }>('/api/items');
  return data.items;
}

interface RawLedgerEntryRow {
  id: string;
  customer_id: string;
  customer_name: string;
  entry_type: 'credit' | 'repayment' | 'reversal';
  delta: string;
  balance_after?: string | null;
  bill_id: string | null;
  note: string | null;
  created_at: string;
  bill_no: string | null;
  bill_status: 'active' | 'reversed' | null;
  payment_mode: 'cash' | 'upi' | 'mixed' | 'udhaar' | null;
  transcript: string | null;
}

export async function fetchTransactionsFromApi(): Promise<{
  transactions: LedgerTransaction[];
  bills: BillRecord[];
}> {
  const data = await fetchJson<{
    ledger_entries: RawLedgerEntryRow[];
    bills: BillRecord[];
  }>('/api/transactions?limit=150');

  const transactions: LedgerTransaction[] = data.ledger_entries.map((entry) => {
    const deltaPaise = parseMoneyPaise(entry.delta) ?? 0n;
    const absPaise = deltaPaise < 0n ? -deltaPaise : deltaPaise;
    const amount = Number(formatMoneyPaise(absPaise));
    const balanceAfterPaise = parseMoneyPaise(entry.balance_after ?? '0.00') ?? 0n;
    const type = deltaPaise >= 0n ? 'udhaar' : 'repayment';
    return {
      id: `db_le_${entry.id}`,
      customerId: entry.customer_id,
      customerName: entry.customer_name,
      type,
      amount,
      note:
        entry.note ||
        (entry.entry_type === 'reversal'
          ? 'Bill Reversal'
          : entry.bill_no
            ? `Bill #${entry.bill_no}`
            : type === 'udhaar'
              ? 'Kirana Udhaar'
              : 'Repayment'),
      source: entry.transcript ? 'voice' : 'manual',
      transcript: entry.transcript ?? undefined,
      timestamp: entry.created_at,
      balanceAfter: Number(formatMoneyPaise(balanceAfterPaise)),
      billId: entry.bill_id,
      billNo: entry.bill_no,
      billStatus: entry.bill_status,
      entryType: entry.entry_type,
      paymentMode: entry.payment_mode,
    };
  });

  return { transactions, bills: data.bills };
}

export async function createAndCommitDraftViaApi(params: {
  idempotencyKey: string;
  transactionType: 'sale' | 'udhaar' | 'repayment';
  customerId: string | null;
  paymentMode?: 'cash' | 'upi' | 'mixed' | 'udhaar';
  paidAmount?: string;
  amount?: string;
  items?: Array<{ item_id: string; qty: string }>;
  note?: string;
  transcript?: string;
  language?: string;
}) {
  const draftRes = await fetchJson<{ draft: { id: string } }>('/api/drafts', {
    method: 'POST',
    body: JSON.stringify({
      idempotency_key: params.idempotencyKey,
      transaction_type: params.transactionType,
      customer_id: params.customerId,
      payment_mode: params.paymentMode,
      paid_amount: params.paidAmount,
      amount: params.amount,
      items: params.items,
      note: params.note,
      transcript: params.transcript,
      language: params.language,
    }),
  });

  return fetchJson<{
    draft: { id: string; status: string };
    bill: BillRecord | null;
    ledger_entry: { id: string; delta: string } | null;
    idempotent: boolean;
  }>(`/api/drafts/${draftRes.draft.id}/commit`, {
    method: 'POST',
    body: JSON.stringify({}),
  });
}

export async function reverseBillViaApi(billId: string, reason?: string) {
  return fetchJson<{
    bill: BillRecord;
  }>(`/api/bills/${billId}/reverse`, {
    method: 'POST',
    body: JSON.stringify({ reason: reason ?? 'Reversed from ledger' }),
  });
}
