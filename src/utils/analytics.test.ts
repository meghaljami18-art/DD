import assert from 'node:assert/strict';
import test from 'node:test';
import type { Customer, LedgerTransaction } from '../types/ledger';
import {
  buildDailyTrendSeries,
  classifyCustomerDueStatus,
  computeDashboardAnalytics,
} from './analytics';

const SAMPLE_CUSTOMERS: Customer[] = [
  {
    id: 'c1',
    name: 'Ramesh Kumar',
    tag: 'Lane 2',
    phone: '9848011223',
    balance: 850,
    updatedAt: '2026-12-03T07:30:00Z',
  },
  {
    id: 'c2',
    name: 'Lakshmi Devi',
    tag: 'Block B',
    phone: '9848044556',
    balance: 1200,
    updatedAt: '2026-11-20T10:00:00Z',
  },
  {
    id: 'c3',
    name: 'Padma Tailors',
    tag: 'Market',
    phone: '9848066778',
    balance: 0,
    updatedAt: '2026-11-18T10:00:00Z',
  },
];

const SAMPLE_TRANSACTIONS: LedgerTransaction[] = [
  {
    id: 't1',
    customerId: 'c1',
    customerName: 'Ramesh Kumar',
    type: 'udhaar',
    amount: 350,
    note: 'Milk',
    source: 'voice',
    timestamp: '2026-12-03T07:30:00Z',
    balanceAfter: 850,
  },
  {
    id: 't2',
    customerId: 'c1',
    customerName: 'Ramesh Kumar',
    type: 'repayment',
    amount: 200,
    note: 'UPI',
    source: 'voice',
    timestamp: '2026-12-03T08:00:00Z',
    balanceAfter: 650,
  },
  {
    id: 't3',
    customerId: 'c2',
    customerName: 'Lakshmi Devi',
    type: 'udhaar',
    amount: 1200,
    note: 'Groceries',
    source: 'manual',
    timestamp: '2026-11-20T10:00:00Z',
    balanceAfter: 1200,
  },
  {
    id: 't_rev',
    customerId: 'c2',
    customerName: 'Lakshmi Devi',
    type: 'repayment',
    amount: 500,
    note: 'Reversal',
    source: 'manual',
    entryType: 'reversal',
    timestamp: '2026-12-02T10:00:00Z',
    balanceAfter: 1200,
  },
];

test('classifyCustomerDueStatus distinguishes settled, pending, and overdue accounts strictly from real activity', () => {
  const now = new Date('2026-12-03T12:00:00Z');
  assert.equal(classifyCustomerDueStatus(SAMPLE_CUSTOMERS[0], SAMPLE_TRANSACTIONS, now).status, 'pending');
  assert.equal(classifyCustomerDueStatus(SAMPLE_CUSTOMERS[1], SAMPLE_TRANSACTIONS, now).status, 'overdue');
  assert.equal(classifyCustomerDueStatus(SAMPLE_CUSTOMERS[2], SAMPLE_TRANSACTIONS, now).status, 'settled');
});

test('computeDashboardAnalytics aggregates real balances, today counts, and excludes reversals from collection/credit sums', () => {
  const now = new Date('2026-12-03T12:00:00Z');
  const metrics = computeDashboardAnalytics(SAMPLE_CUSTOMERS, SAMPLE_TRANSACTIONS, now);

  assert.equal(metrics.totalOutstanding, 2050);
  assert.equal(metrics.totalCollected, 200);
  assert.equal(metrics.totalCreditIssued, 1550);
  assert.equal(metrics.totalCustomers, 3);
  assert.equal(metrics.customersWithDue, 2);
  assert.equal(metrics.settledCustomers, 1);
  assert.equal(metrics.overdueCustomers, 1);
  assert.equal(metrics.overdueAmount, 1200);
  assert.equal(metrics.pendingWithinTermCount, 1);
  assert.equal(metrics.pendingWithinTermAmount, 850);
  assert.equal(metrics.todayTxCount, 2);
  assert.equal(metrics.todayUdhaar, 350);
  assert.equal(metrics.todayCollected, 200);
  assert.equal(metrics.voiceTxCount, 2);
  assert.equal(metrics.manualTxCount, 1);
});

test('buildDailyTrendSeries groups real transactions chronologically and handles empty inputs', () => {
  assert.deepEqual(buildDailyTrendSeries([], new Date('2026-12-03T12:00:00Z')).series, []);

  const recent = buildDailyTrendSeries(SAMPLE_TRANSACTIONS, new Date('2026-12-03T12:00:00Z'), 7);
  assert.equal(recent.series.length, 7);
  assert.equal(recent.windowLabel, 'Last 7 days');
  const todayBucket = recent.series[recent.series.length - 1];
  assert.equal(todayBucket.label, 'Today');
  assert.equal(todayBucket.udhaar, 350);
  assert.equal(todayBucket.collected, 200);
  assert.equal(todayBucket.count, 2);
});
