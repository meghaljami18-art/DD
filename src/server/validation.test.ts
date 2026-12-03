import test from 'node:test';
import assert from 'node:assert/strict';
import {
  SharedValidationError,
  validateRepaymentAgainstDuePaise,
  validateSalePaymentSplitPaise,
} from '../utils/ledgerEngine';
import { AppHttpError, mapDatabaseError } from './errors';
import {
  validateCreateCustomerBody,
  validateCreateDraftBody,
  validateReverseBillBody,
} from './schemas';

const VALID_ITEM_ID = '11111111-1111-4111-8111-111111111111';
const VALID_CUSTOMER_ID = '22222222-2222-4222-8222-222222222222';

test('validateCreateDraftBody rejects zero/negative quantities and invalid prices', () => {
  assert.throws(
    () =>
      validateCreateDraftBody({
        idempotency_key: 'k1',
        transaction_type: 'sale',
        payment_mode: 'cash',
        items: [{ item_id: VALID_ITEM_ID, qty: '0' }],
      }),
    (err: unknown) => err instanceof AppHttpError && err.code === 'INVALID_QUANTITY',
  );

  assert.throws(
    () =>
      validateCreateDraftBody({
        idempotency_key: 'k2',
        transaction_type: 'sale',
        payment_mode: 'cash',
        items: [{ item_id: VALID_ITEM_ID, qty: '-2' }],
      }),
    (err: unknown) => err instanceof AppHttpError && err.code === 'INVALID_QUANTITY',
  );

  assert.throws(
    () =>
      validateCreateDraftBody({
        idempotency_key: 'k3',
        transaction_type: 'sale',
        payment_mode: 'cash',
        items: [{ item_id: VALID_ITEM_ID, qty: '1', unit_price: null }],
      }),
    (err: unknown) => err instanceof AppHttpError && err.code === 'ITEM_PRICE_MISSING',
  );
});

test('validateCreateDraftBody validates explicit sale and repayment types and payment splits', () => {
  const sale = validateCreateDraftBody({
    idempotency_key: 'sale-1',
    transaction_type: 'sale',
    customer_query: 'Ramesh',
    payment_mode: 'mixed',
    paid_amount: '100.00',
    items: [{ item_id: VALID_ITEM_ID, qty: '2.500' }],
  });
  assert.equal(sale.transaction_type, 'sale');
  if (sale.transaction_type === 'sale') {
    assert.equal(sale.items[0].qty, '2.500');
    assert.equal(sale.requested_paid_paise, 10000n);
  }

  const repay = validateCreateDraftBody({
    idempotency_key: 'repay-1',
    transaction_type: 'repayment',
    customer_id: VALID_CUSTOMER_ID,
    amount: '250.50',
  });
  assert.equal(repay.transaction_type, 'repayment');
  if (repay.transaction_type === 'repayment') {
    assert.equal(repay.amount, '250.50');
    assert.equal(repay.amount_paise, 25050n);
  }

  assert.throws(
    () =>
      validateCreateDraftBody({
        idempotency_key: 'bad-type',
        transaction_type: 'other',
      }),
    (err: unknown) => err instanceof AppHttpError && err.code === 'INVALID_REQUEST',
  );
});

test('shared ledgerEngine repayment and payment split rules enforce invariants', () => {
  assert.throws(
    () => validateRepaymentAgainstDuePaise(60000n, 50000n),
    (err: unknown) => err instanceof SharedValidationError && err.code === 'REPAYMENT_EXCEEDS_DUE',
  );

  assert.throws(
    () =>
      validateSalePaymentSplitPaise({
        totalPaise: 50000n,
        paymentMode: 'udhaar',
        requestedPaidPaise: null,
        hasCustomer: false,
      }),
    (err: unknown) => err instanceof SharedValidationError && err.code === 'CUSTOMER_REQUIRED',
  );

  const mixed = validateSalePaymentSplitPaise({
    totalPaise: 50000n,
    paymentMode: 'mixed',
    requestedPaidPaise: 20000n,
    hasCustomer: true,
  });
  assert.equal(mixed.paidPaise, 20000n);
  assert.equal(mixed.udhaarPaise, 30000n);
});

test('mapDatabaseError maps PostgreSQL constraints to expected domain error codes', () => {
  assert.equal(
    mapDatabaseError({ code: '23514', constraint: 'items_stock_qty_check', message: '' }).code,
    'INSUFFICIENT_STOCK',
  );
  assert.equal(
    mapDatabaseError({
      code: '23514',
      constraint: '',
      message: 'REPAYMENT_EXCEEDS_DUE: due is 100.00, repayment is 150.00',
    }).code,
    'REPAYMENT_EXCEEDS_DUE',
  );
  assert.equal(
    mapDatabaseError({ code: '23505', constraint: 'bills_draft_id_key', message: '' }).code,
    'DUPLICATE_DRAFT',
  );
  assert.equal(
    mapDatabaseError({ code: '23505', constraint: 'drafts_idempotency_key_key', message: '' }).code,
    'DUPLICATE_DRAFT',
  );
  assert.equal(
    mapDatabaseError({ code: '23505', constraint: 'ledger_entries_reverses_entry_id_key', message: '' }).code,
    'BILL_ALREADY_REVERSED',
  );
  assert.equal(validateReverseBillBody({ reason: 'Wrong item' }).reason, 'Wrong item');
});

test('validateCreateDraftBody supports amount-only udhaar drafts and validateCreateCustomerBody checks inputs', () => {
  const udhaar = validateCreateDraftBody({
    idempotency_key: 'udhaar-1',
    transaction_type: 'udhaar',
    customer_id: VALID_CUSTOMER_ID,
    amount: '350.00',
    note: 'Kirana Udhaar',
  });
  assert.equal(udhaar.transaction_type, 'udhaar');
  if (udhaar.transaction_type === 'udhaar') {
    assert.equal(udhaar.amount, '350.00');
    assert.equal(udhaar.amount_paise, 35000n);
  }

  assert.throws(
    () =>
      validateCreateDraftBody({
        idempotency_key: 'udhaar-bad-items',
        transaction_type: 'udhaar',
        customer_id: VALID_CUSTOMER_ID,
        amount: '100.00',
        items: [{ item_id: VALID_ITEM_ID, qty: '1.000' }],
      }),
    (err: unknown) => err instanceof AppHttpError && err.code === 'INVALID_REQUEST',
  );

  const cust = validateCreateCustomerBody({
    name: 'Mahesh Bakery',
    tag: 'Bus Stand',
    phone: '98480 12345',
    opening_balance: '150.00',
  });
  assert.equal(cust.name, 'Mahesh Bakery');
  assert.equal(cust.area_tag, 'Bus Stand');
  assert.equal(cust.phone, '9848012345');
  assert.equal(cust.opening_balance_paise, 15000n);

  assert.throws(
    () => validateCreateCustomerBody({ name: 'A', phone: '123' }),
    (err: unknown) => err instanceof AppHttpError && err.code === 'INVALID_REQUEST',
  );
});
