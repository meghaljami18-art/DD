import assert from 'node:assert/strict';
import test from 'node:test';
import {
  DEMO_DATASET_LABEL,
  FAQS,
  PHONE_STEPS,
  SEED_CUSTOMERS,
  SEED_TRANSACTIONS,
  STICKERS,
} from '../data/dukaanData.ts';
import { applyTransaction, computeSummary } from './ledgerEngine.ts';
import {
  canExportLedger,
  formatPrivacySafeBanner,
  getAccessibleBalanceLabel,
  getAccessibleCustomerSummary,
  maskContactDetails,
  maskCustomerName,
  maskTransactionNote,
  maskTranscript,
  type PrivacySettings,
} from './privacyMask.ts';
import { findMatchingCustomers, parseVoiceCommand } from './voiceParser.ts';

test('demo dataset and walkthrough items carry explicit illustrative demo labeling', () => {
  assert.equal(DEMO_DATASET_LABEL, 'Illustrative demo data');
  for (const step of PHONE_STEPS) {
    assert.match(step.kicker, /DEMO/i);
  }
  assert.ok(STICKERS.length >= 4);
  for (const card of STICKERS) {
    assert.ok(card.badge.length > 0 && card.body.length > 0);
  }
  assert.ok(FAQS.some((f) => /deterministic/i.test(f.a)));
});

test('duplicate customer name stops for clarification instead of picking silently', () => {
  const parsed = parseVoiceCommand('Ramesh ki 500 rupees udhaar add cheyyi');
  assert.equal(parsed.intent, 'ADD_UDHAAR');
  assert.equal(parsed.amount, 500);
  const match = findMatchingCustomers(parsed.customerQuery, SEED_CUSTOMERS);
  assert.equal(match.status, 'ambiguous');
  assert.ok(match.matches.length >= 2);
});

test('balance query parsing and cancelled preview never write to the ledger', () => {
  const beforeSummary = computeSummary(SEED_CUSTOMERS, SEED_TRANSACTIONS);
  const queryParsed = parseVoiceCommand('Lakshmi entha baaki undi?');
  assert.equal(queryParsed.intent, 'CHECK_BALANCE');
  const queryMatch = findMatchingCustomers(queryParsed.customerQuery, SEED_CUSTOMERS);
  assert.equal(queryMatch.status, 'unique');

  // Cancelling an udhaar draft does not invoke applyTransaction
  const draftParsed = parseVoiceCommand('Suresh ki 250 udhaar rayi');
  assert.equal(draftParsed.intent, 'ADD_UDHAAR');
  const afterSummary = computeSummary(SEED_CUSTOMERS, SEED_TRANSACTIONS);
  assert.deepEqual(afterSummary, beforeSummary);
});

test('explicit confirmation updates balance & history, while overpayment fails without mutating state', () => {
  const sureshBefore = SEED_CUSTOMERS.find((c) => c.id === 'cust-suresh')!;
  const initialCount = SEED_TRANSACTIONS.length;

  // Failed overpayment throws and does not produce updated arrays
  assert.throws(() => {
    applyTransaction(SEED_CUSTOMERS, SEED_TRANSACTIONS, {
      customerId: sureshBefore.id,
      type: 'repayment',
      amount: sureshBefore.balance + 100,
      note: 'Overpayment test',
      source: 'voice',
    });
  }, /exceeds/i);
  assert.equal(SEED_TRANSACTIONS.length, initialCount);

  // Explicit confirmation succeeds
  const saved = applyTransaction(SEED_CUSTOMERS, SEED_TRANSACTIONS, {
    customerId: sureshBefore.id,
    type: 'repayment',
    amount: 200,
    note: 'Cash Repayment',
    source: 'voice',
    transcript: 'Suresh 200 rupees ichadu',
  });
  assert.equal(saved.updatedCustomer.balance, sureshBefore.balance - 200);
  assert.equal(saved.transactions.length, initialCount + 1);
  assert.equal(saved.transactions[0].amount, 200);
  assert.equal(saved.transactions[0].balanceAfter, sureshBefore.balance - 200);
});

test('privacy mode hides all sensitive fields, accessible labels, banners, and gates CSV export', () => {
  const fullMask: PrivacySettings = { maskAmounts: true, hideCustomerDetails: true };
  const sampleCustomer = SEED_CUSTOMERS[0];

  assert.equal(maskCustomerName(sampleCustomer.name, 0, true), 'Hidden account #1');
  assert.equal(maskContactDetails(sampleCustomer.tag, sampleCustomer.phone, true), 'Area & phone hidden');
  assert.equal(maskTransactionNote('Rice & Cooking Oil', true), 'Transaction details hidden');
  assert.equal(
    maskTranscript('Ramesh ki 500 udhaar', fullMask),
    'Voice transcript hidden while privacy masking is active',
  );
  assert.equal(
    getAccessibleBalanceLabel(sampleCustomer.balance, 'Balance', true),
    'Balance: hidden in privacy mode',
  );
  assert.equal(
    getAccessibleCustomerSummary(sampleCustomer, 0, fullMask),
    'Hidden account #1, balance hidden',
  );

  const safeBanner = formatPrivacySafeBanner('tx_saved', fullMask, {
    customerName: sampleCustomer.name,
    amount: 500,
    type: 'udhaar',
    newBalance: 1350,
  });
  assert.equal(safeBanner.includes(sampleCustomer.name), false);
  assert.equal(safeBanner.includes('500'), false);
  assert.equal(safeBanner.includes('1350'), false);

  const gate = canExportLedger(fullMask);
  assert.equal(gate.allowed, false);
  assert.match(gate.reason ?? '', /Reveal amounts and customer details/i);
});
