import test from 'node:test';
import assert from 'node:assert/strict';
import { applyTransaction, computeSummary, exportLedgerCsv, validateCustomerInput } from './ledgerEngine';
import type { Customer, LedgerTransaction } from '../types/ledger';

const SEED_CUSTOMERS: Customer[] = [
  { id: 'c1', name: 'Ramesh Kumar', tag: 'Lane 2', phone: '9848011122', balance: 850, updatedAt: '2026-11-28T08:00:00Z' },
  { id: 'c2', name: 'Suresh Reddy', tag: 'Temple St', phone: '9848033344', balance: 650, updatedAt: '2026-11-28T08:00:00Z' },
  { id: 'c3', name: 'Anitha Rao', tag: 'Market', phone: '9848055566', balance: 0, updatedAt: '2026-11-28T08:00:00Z' },
];

const SEED_TX: LedgerTransaction[] = [];

test('applyTransaction adds udhaar and updates balance and summary', () => {
  const res = applyTransaction(SEED_CUSTOMERS, SEED_TX, {
    customerId: 'c1',
    type: 'udhaar',
    amount: 500,
    note: 'Rice 10kg',
    source: 'voice',
    transcript: 'Ramesh ki 500 udhaar add cheyyi',
  });

  assert.equal(res.updatedCustomer.balance, 1350);
  assert.equal(res.transactions.length, 1);
  assert.equal(res.createdTransaction.balanceAfter, 1350);

  const summary = computeSummary(res.customers, res.transactions);
  assert.equal(summary.totalReceivable, 2000);
  assert.equal(summary.customersWithDue, 2);
  assert.equal(summary.settledCustomers, 1);
  assert.equal(summary.creditIssuedTotal, 500);
});

test('applyTransaction records full repayment up to balance without going negative', () => {
  const res = applyTransaction(SEED_CUSTOMERS, SEED_TX, {
    customerId: 'c2',
    type: 'repayment',
    amount: 650,
    note: 'Full settlement',
    source: 'voice',
  });

  assert.equal(res.updatedCustomer.balance, 0);
  const summary = computeSummary(res.customers, res.transactions);
  assert.equal(summary.collectedTotal, 650);
  assert.equal(summary.settledCustomers, 2);
});

test('applyTransaction rejects repayment exceeding customer balance', () => {
  assert.throws(
    () =>
      applyTransaction(SEED_CUSTOMERS, SEED_TX, {
        customerId: 'c2',
        type: 'repayment',
        amount: 700,
        note: 'Overpayment attempt',
        source: 'voice',
      }),
    /exceeds current due/i,
  );

  assert.throws(
    () =>
      applyTransaction(SEED_CUSTOMERS, SEED_TX, {
        customerId: 'c3',
        type: 'repayment',
        amount: 50,
        note: 'Settled account repayment',
        source: 'manual',
      }),
    /exceeds current due/i,
  );
});

test('validateCustomerInput enforces name and phone rules', () => {
  assert.equal(validateCustomerInput('A', '9848011122').valid, false);
  assert.equal(validateCustomerInput('Padma', '123').valid, false);
  assert.equal(validateCustomerInput('Padma', '9848011122').valid, true);
  assert.equal(validateCustomerInput('Padma', '').valid, true);
});

test('exportLedgerCsv outputs valid CSV header and rows', () => {
  const csv = exportLedgerCsv(SEED_CUSTOMERS);
  const lines = csv.split('\n');
  assert.equal(lines.length, 4);
  assert.match(lines[0], /Customer Name,Area \/ Tag/);
  assert.match(lines[1], /"Ramesh Kumar","Lane 2","9848011122",850/);
});

test('applyTransaction rejects zero, negative, and non-finite amounts', () => {
  for (const invalidAmount of [0, -50, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.throws(
      () =>
        applyTransaction(SEED_CUSTOMERS, SEED_TX, {
          customerId: 'c1',
          type: 'udhaar',
          amount: invalidAmount,
          note: 'Invalid amount probe',
          source: 'manual',
        }),
      /greater than zero/i,
    );
  }
});
