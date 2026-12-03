import { createHash } from 'node:crypto';
import {
  formatMoneyPaise,
  formatQtyMilli,
  parseMoneyPaise,
  parseQtyMilli,
} from '../utils/decimal';
import type { ServerPaymentMode } from '../utils/ledgerEngine';
import { AppHttpError } from './errors';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SALE_PAYMENT_MODES = new Set<ServerPaymentMode>(['cash', 'upi', 'mixed', 'udhaar']);
const REPAYMENT_MODES = new Set(['cash', 'upi']);
const ACTORS = new Set(['shopkeeper', 'agent', 'backend']);

export function isUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID_REGEX.test(value.trim());
}

export interface ValidatedSaleItemInput {
  item_id: string;
  qty: string;
  qtyMilli: bigint;
}

export interface ValidatedSaleDraftInput {
  transaction_type: 'sale';
  idempotency_key: string;
  customer_id: string | null;
  customer_query: string | null;
  payment_mode: ServerPaymentMode;
  requested_paid_paise: bigint | null;
  items: ValidatedSaleItemInput[];
  note: string | null;
  transcript: string | null;
  language: string | null;
  confidence: string | null;
  actor: 'shopkeeper' | 'agent' | 'backend';
  request_hash: string;
}

export interface ValidatedRepaymentDraftInput {
  transaction_type: 'repayment';
  idempotency_key: string;
  customer_id: string | null;
  customer_query: string | null;
  payment_mode: 'cash' | 'upi';
  amount: string;
  amount_paise: bigint;
  note: string | null;
  transcript: string | null;
  language: string | null;
  confidence: string | null;
  actor: 'shopkeeper' | 'agent' | 'backend';
  request_hash: string;
}

export interface ValidatedUdhaarDraftInput {
  transaction_type: 'udhaar';
  idempotency_key: string;
  customer_id: string | null;
  customer_query: string | null;
  amount: string;
  amount_paise: bigint;
  note: string | null;
  transcript: string | null;
  language: string | null;
  confidence: string | null;
  actor: 'shopkeeper' | 'agent' | 'backend';
  request_hash: string;
}

export type ValidatedDraftInput =
  | ValidatedSaleDraftInput
  | ValidatedRepaymentDraftInput
  | ValidatedUdhaarDraftInput;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function optionalTrimmedString(value: unknown, field: string, maxLen = 500): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') {
    throw new AppHttpError(400, 'INVALID_REQUEST', `${field} must be a string.`);
  }
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (trimmed.length > maxLen) {
    throw new AppHttpError(400, 'INVALID_REQUEST', `${field} exceeds maximum length of ${maxLen}.`);
  }
  return trimmed;
}

function optionalConfidenceString(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  const str = typeof value === 'number' ? String(value) : typeof value === 'string' ? value.trim() : null;
  if (str === null || !/^(?:0(?:\.\d{1,2})?|1(?:\.0{1,2})?)$/.test(str)) {
    throw new AppHttpError(400, 'INVALID_REQUEST', 'confidence must be between 0 and 1.');
  }
  return str;
}

function computeRequestHash(canonical: Record<string, unknown>): string {
  return createHash('sha256').update(JSON.stringify(canonical)).digest('hex');
}

export function validateCreateDraftBody(body: unknown): ValidatedDraftInput {
  if (!isPlainObject(body)) {
    throw new AppHttpError(400, 'INVALID_REQUEST', 'Request body must be a JSON object.');
  }

  const rawKey = body.idempotency_key;
  if (typeof rawKey !== 'string' || rawKey.trim().length === 0 || rawKey.trim().length > 128) {
    throw new AppHttpError(
      400,
      'INVALID_REQUEST',
      'idempotency_key is required and must be a non-empty string (max 128 chars).',
    );
  }
  const idempotency_key = rawKey.trim();

  const txType = body.transaction_type;
  if (txType !== 'sale' && txType !== 'repayment' && txType !== 'udhaar') {
    throw new AppHttpError(
      400,
      'INVALID_REQUEST',
      'transaction_type is required and must be "sale", "repayment", or "udhaar".',
    );
  }

  let customer_id: string | null = null;
  if (body.customer_id !== undefined && body.customer_id !== null && body.customer_id !== '') {
    if (!isUuid(body.customer_id)) {
      throw new AppHttpError(400, 'INVALID_REQUEST', 'customer_id must be a valid UUID.');
    }
    customer_id = body.customer_id.trim();
  }

  const customer_query = optionalTrimmedString(body.customer_query, 'customer_query', 120);
  const note = optionalTrimmedString(body.note, 'note', 300);
  const transcript = optionalTrimmedString(body.transcript, 'transcript', 500);
  const language = optionalTrimmedString(body.language, 'language', 20);
  const confidence = optionalConfidenceString(body.confidence);

  let actor: 'shopkeeper' | 'agent' | 'backend' = 'shopkeeper';
  if (body.actor !== undefined && body.actor !== null) {
    if (typeof body.actor !== 'string' || !ACTORS.has(body.actor)) {
      throw new AppHttpError(400, 'INVALID_REQUEST', 'actor must be shopkeeper, agent, or backend.');
    }
    actor = body.actor as 'shopkeeper' | 'agent' | 'backend';
  }

  if (txType === 'sale') {
    const payment_mode = body.payment_mode;
    if (typeof payment_mode !== 'string' || !SALE_PAYMENT_MODES.has(payment_mode as ServerPaymentMode)) {
      throw new AppHttpError(
        400,
        'INVALID_PAYMENT_SPLIT',
        'payment_mode must be one of cash, upi, mixed, or udhaar.',
      );
    }

    let requested_paid_paise: bigint | null = null;
    if (body.paid_amount !== undefined && body.paid_amount !== null && body.paid_amount !== '') {
      const parsed = parseMoneyPaise(body.paid_amount, 'paid_amount');
      if (parsed === null || parsed < 0n) {
        throw new AppHttpError(
          400,
          'INVALID_PAYMENT_SPLIT',
          'paid_amount must be a valid non-negative decimal string.',
        );
      }
      requested_paid_paise = parsed;
    }

    if (!Array.isArray(body.items) || body.items.length === 0 || body.items.length > 100) {
      throw new AppHttpError(400, 'INVALID_QUANTITY', 'Sale drafts must contain between 1 and 100 items.');
    }

    const items: ValidatedSaleItemInput[] = body.items.map((rawItem, idx) => {
      if (!isPlainObject(rawItem)) {
        throw new AppHttpError(400, 'INVALID_REQUEST', `items[${idx}] must be an object.`);
      }
      if (!isUuid(rawItem.item_id)) {
        throw new AppHttpError(400, 'INVALID_REQUEST', `items[${idx}].item_id must be a valid UUID.`);
      }

      const qtyMilli = parseQtyMilli(rawItem.qty, `items[${idx}].qty`);
      if (qtyMilli === null || qtyMilli <= 0n) {
        throw new AppHttpError(400, 'INVALID_QUANTITY', `items[${idx}].qty must be greater than zero.`);
      }

      if (rawItem.unit_price !== undefined) {
        if (rawItem.unit_price === null || rawItem.unit_price === '') {
          throw new AppHttpError(422, 'ITEM_PRICE_MISSING', `items[${idx}].unit_price cannot be empty or null.`);
        }
        const parsedPrice = parseMoneyPaise(rawItem.unit_price, `items[${idx}].unit_price`);
        if (parsedPrice === null || parsedPrice < 0n) {
          throw new AppHttpError(422, 'ITEM_PRICE_MISSING', `items[${idx}].unit_price must be a valid price.`);
        }
      }

      return {
        item_id: rawItem.item_id.trim(),
        qty: formatQtyMilli(qtyMilli),
        qtyMilli,
      };
    });

    const request_hash = computeRequestHash({
      transaction_type: 'sale',
      customer_id,
      customer_query: customer_query?.toLowerCase() ?? null,
      payment_mode,
      paid_amount: requested_paid_paise !== null ? formatMoneyPaise(requested_paid_paise) : null,
      items: items.map((i) => ({ item_id: i.item_id, qty: i.qty })),
      note,
    });

    return {
      transaction_type: 'sale',
      idempotency_key,
      customer_id,
      customer_query,
      payment_mode: payment_mode as ServerPaymentMode,
      requested_paid_paise,
      items,
      note,
      transcript,
      language,
      confidence,
      actor,
      request_hash,
    };
  }

  if (txType === 'udhaar') {
    if (Array.isArray(body.items) && body.items.length > 0) {
      throw new AppHttpError(
        400,
        'INVALID_REQUEST',
        'Itemized credit bills should use transaction_type "sale" with payment_mode "udhaar".',
      );
    }
    if (!customer_id && !customer_query) {
      throw new AppHttpError(400, 'CUSTOMER_REQUIRED', 'Udhaar entries require customer_id or customer_query.');
    }
    const amount_paise = parseMoneyPaise(body.amount, 'amount');
    if (amount_paise === null || amount_paise <= 0n) {
      throw new AppHttpError(
        400,
        'INVALID_QUANTITY',
        'Udhaar amount must be a valid decimal greater than zero.',
      );
    }
    const amount = formatMoneyPaise(amount_paise);
    const request_hash = computeRequestHash({
      transaction_type: 'udhaar',
      customer_id,
      customer_query: customer_query?.toLowerCase() ?? null,
      amount,
      note,
    });
    return {
      transaction_type: 'udhaar',
      idempotency_key,
      customer_id,
      customer_query,
      amount,
      amount_paise,
      note,
      transcript,
      language,
      confidence,
      actor,
      request_hash,
    };
  }

  // repayment
  if (Array.isArray(body.items) && body.items.length > 0) {
    throw new AppHttpError(400, 'INVALID_REQUEST', 'Repayment drafts must not contain bill items.');
  }

  if (!customer_id && !customer_query) {
    throw new AppHttpError(400, 'CUSTOMER_REQUIRED', 'Repayments require customer_id or customer_query.');
  }

  const amount_paise = parseMoneyPaise(body.amount, 'amount');
  if (amount_paise === null || amount_paise <= 0n) {
    throw new AppHttpError(
      400,
      'INVALID_QUANTITY',
      'Repayment amount must be a valid decimal greater than zero.',
    );
  }

  let repaymentMode: 'cash' | 'upi' = 'cash';
  if (body.payment_mode !== undefined && body.payment_mode !== null) {
    if (typeof body.payment_mode !== 'string' || !REPAYMENT_MODES.has(body.payment_mode)) {
      throw new AppHttpError(400, 'INVALID_PAYMENT_SPLIT', 'Repayment payment_mode must be cash or upi.');
    }
    repaymentMode = body.payment_mode as 'cash' | 'upi';
  }

  const amount = formatMoneyPaise(amount_paise);
  const request_hash = computeRequestHash({
    transaction_type: 'repayment',
    customer_id,
    customer_query: customer_query?.toLowerCase() ?? null,
    payment_mode: repaymentMode,
    amount,
    note,
  });

  return {
    transaction_type: 'repayment',
    idempotency_key,
    customer_id,
    customer_query,
    payment_mode: repaymentMode,
    amount,
    amount_paise,
    note,
    transcript,
    language,
    confidence,
    actor,
    request_hash,
  };
}

export interface ValidatedCreateCustomerInput {
  name: string;
  name_alt: string | null;
  area_tag: string | null;
  phone: string | null;
  opening_balance_paise: bigint;
}

export function validateCreateCustomerBody(body: unknown): ValidatedCreateCustomerInput {
  if (!isPlainObject(body)) {
    throw new AppHttpError(400, 'INVALID_REQUEST', 'Request body must be a JSON object.');
  }
  const name = optionalTrimmedString(body.name, 'name', 120);
  if (!name || name.length < 2) {
    throw new AppHttpError(400, 'INVALID_REQUEST', 'Enter a customer name (at least 2 characters).');
  }
  const area_tag = optionalTrimmedString(body.area_tag ?? body.tag, 'area_tag', 120);
  const name_alt = optionalTrimmedString(body.name_alt, 'name_alt', 120);
  const rawPhone = optionalTrimmedString(body.phone, 'phone', 20);
  const cleanPhone = rawPhone ? rawPhone.replace(/[\s-]/g, '') : null;
  if (cleanPhone && !/^\+?\d{10,12}$/.test(cleanPhone)) {
    throw new AppHttpError(400, 'INVALID_REQUEST', 'Phone number must be 10 to 12 digits (or leave blank).');
  }

  let opening_balance_paise = 0n;
  if (
    body.opening_balance !== undefined &&
    body.opening_balance !== null &&
    body.opening_balance !== '' &&
    body.opening_balance !== 0 &&
    body.opening_balance !== '0'
  ) {
    const parsed = parseMoneyPaise(body.opening_balance, 'opening_balance');
    if (parsed === null || parsed < 0n) {
      throw new AppHttpError(400, 'INVALID_QUANTITY', 'opening_balance must be a non-negative decimal.');
    }
    opening_balance_paise = parsed;
  }

  return {
    name,
    name_alt,
    area_tag,
    phone: cleanPhone,
    opening_balance_paise,
  };
}

export interface ValidatedUpdateCustomerInput {
  name: string;
  name_alt: string | null;
  area_tag: string | null;
  phone: string | null;
}

export function validateUpdateCustomerBody(body: unknown): ValidatedUpdateCustomerInput {
  if (!isPlainObject(body)) {
    throw new AppHttpError(400, 'INVALID_REQUEST', 'Request body must be a JSON object.');
  }
  const name = optionalTrimmedString(body.name, 'name', 120);
  if (!name || name.length < 2) {
    throw new AppHttpError(400, 'INVALID_REQUEST', 'Enter a customer name (at least 2 characters).');
  }
  const area_tag = optionalTrimmedString(body.area_tag ?? body.tag, 'area_tag', 120);
  const name_alt = optionalTrimmedString(body.name_alt, 'name_alt', 120);
  const rawPhone = optionalTrimmedString(body.phone, 'phone', 20);
  const cleanPhone = rawPhone ? rawPhone.replace(/[\s-]/g, '') : null;
  if (cleanPhone && !/^\+?\d{10,12}$/.test(cleanPhone)) {
    throw new AppHttpError(400, 'INVALID_REQUEST', 'Phone number must be 10 to 12 digits (or leave blank).');
  }
  return {
    name,
    name_alt,
    area_tag,
    phone: cleanPhone,
  };
}

export function validateReverseBillBody(body: unknown): { reason: string | null } {
  if (body === undefined || body === null) {
    return { reason: null };
  }
  if (!isPlainObject(body)) {
    throw new AppHttpError(400, 'INVALID_REQUEST', 'Request body must be a JSON object.');
  }
  return {
    reason: optionalTrimmedString(body.reason, 'reason', 300),
  };
}
