export type AppErrorCode =
  | 'UNAUTHENTICATED'
  | 'INVALID_TOKEN'
  | 'FORBIDDEN'
  | 'EMAIL_NOT_VERIFIED'
  | 'RATE_LIMITED'
  | 'INSUFFICIENT_STOCK'
  | 'REPAYMENT_EXCEEDS_DUE'
  | 'REVERSAL_EXCEEDS_BALANCE'
  | 'DUPLICATE_DRAFT'
  | 'ITEM_PRICE_MISSING'
  | 'CUSTOMER_AMBIGUOUS'
  | 'CUSTOMER_NOT_FOUND'
  | 'INVALID_QUANTITY'
  | 'INVALID_PRICE'
  | 'INVALID_PAYMENT_SPLIT'
  | 'CUSTOMER_REQUIRED'
  | 'ITEM_NOT_FOUND'
  | 'DRAFT_NOT_FOUND'
  | 'INVALID_DRAFT_STATUS'
  | 'BILL_NOT_FOUND'
  | 'BILL_ALREADY_REVERSED'
  | 'INVALID_REQUEST'
  | 'DATABASE_UNAVAILABLE';

export class AppHttpError extends Error {
  readonly status: number;
  readonly code: AppErrorCode;
  readonly details?: Record<string, unknown>;

  constructor(
    status: number,
    code: AppErrorCode,
    message: string,
    details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'AppHttpError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

interface PgLikeError {
  code?: string;
  constraint?: string;
  message?: string;
  detail?: string;
}

export function mapDatabaseError(err: unknown): AppHttpError {
  if (err instanceof AppHttpError) {
    return err;
  }

  const pgErr = (err ?? {}) as PgLikeError;
  const pgCode = pgErr.code ?? '';
  const constraint = pgErr.constraint ?? '';
  const message = pgErr.message ?? '';

  if (pgCode === '23505') {
    if (
      constraint === 'drafts_idempotency_key_key' ||
      constraint === 'drafts_owner_idempotency_uidx' ||
      constraint === 'drafts_legacy_idempotency_uidx' ||
      constraint === 'bills_draft_id_key' ||
      constraint === 'ledger_one_entry_per_draft'
    ) {
      return new AppHttpError(409, 'DUPLICATE_DRAFT', 'Draft or bill already exists for this request.');
    }
    if (
      constraint === 'ledger_entries_reverses_entry_id_key' ||
      constraint === 'stock_movements_reverses_movement_id_key'
    ) {
      return new AppHttpError(409, 'BILL_ALREADY_REVERSED', 'This bill has already been reversed.');
    }
    return new AppHttpError(409, 'DUPLICATE_DRAFT', 'Duplicate record rejected by database constraint.');
  }

  if (pgCode === '23514') {
    if (message.includes('CROSS_TENANT_REFERENCE')) {
      return new AppHttpError(403, 'FORBIDDEN', 'Cross-shopkeeper data access is not permitted.');
    }
    if (constraint === 'items_stock_qty_check') {
      return new AppHttpError(409, 'INSUFFICIENT_STOCK', 'Insufficient item stock to complete this sale.');
    }
    if (message.includes('REPAYMENT_EXCEEDS_DUE')) {
      return new AppHttpError(409, 'REPAYMENT_EXCEEDS_DUE', 'Repayment amount exceeds customer outstanding due.');
    }
    if (constraint === 'bill_items_qty_check' || constraint === 'stock_movements_delta_check') {
      return new AppHttpError(400, 'INVALID_QUANTITY', 'Quantity must be greater than zero.');
    }
    if (constraint === 'items_price_check' || constraint === 'bill_items_unit_price_check') {
      return new AppHttpError(422, 'ITEM_PRICE_MISSING', 'Item price is missing or invalid.');
    }
    if (
      constraint === 'bills_check' ||
      constraint === 'bills_check1' ||
      constraint === 'bills_paid_amount_check' ||
      constraint === 'bills_total_check'
    ) {
      return new AppHttpError(
        400,
        'INVALID_PAYMENT_SPLIT',
        'Invalid payment split or missing customer for credit balance.',
      );
    }
    return new AppHttpError(400, 'INVALID_REQUEST', 'Database validation constraint rejected the operation.');
  }

  if (pgCode === '23503') {
    if (constraint.includes('customer') || message.includes('customer_id')) {
      return new AppHttpError(404, 'CUSTOMER_NOT_FOUND', 'Customer not found.');
    }
    if (constraint.includes('item') || message.includes('item_id')) {
      return new AppHttpError(404, 'ITEM_NOT_FOUND', 'Item not found.');
    }
    return new AppHttpError(404, 'INVALID_REQUEST', 'Referenced record not found.');
  }

  if (pgCode === '22P02') {
    return new AppHttpError(400, 'INVALID_REQUEST', 'Invalid identifier or numeric format.');
  }

  return new AppHttpError(500, 'DATABASE_UNAVAILABLE', 'Database operation failed.');
}
