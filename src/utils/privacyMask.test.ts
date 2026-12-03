import test from 'node:test';
import assert from 'node:assert/strict';
import type { Customer } from '../types/ledger';
import {
  canExportLedger,
  formatMaskedINR,
  formatPrivacySafeBanner,
  getAccessibleBalanceLabel,
  getAccessibleCustomerSummary,
  isFullPrivacyMode,
  maskContactDetails,
  maskCustomerInitial,
  maskCustomerName,
  maskTransactionNote,
  maskTranscript,
} from './privacyMask';

const DEMO_CUSTOMER: Customer = {
  id: 'c1',
  name: 'Ramesh Kumar',
  tag: 'Lane 2 · Dairy',
  phone: '9848011223',
  balance: 850,
  updatedAt: '2026-11-28T07:30:00Z',
};

test('privacy mode hides customer names, initials, tags, phones, notes, and transcripts', () => {
  const full = { maskAmounts: true, hideCustomerDetails: true };
  assert.equal(isFullPrivacyMode(full), true);
  assert.equal(formatMaskedINR(850, full.maskAmounts), '₹ •••••');
  assert.equal(maskCustomerName(DEMO_CUSTOMER.name, 0, full.hideCustomerDetails), 'Hidden account #1');
  assert.equal(maskCustomerInitial(DEMO_CUSTOMER.name, full.hideCustomerDetails), '•');

  const contact = maskContactDetails(DEMO_CUSTOMER.tag, DEMO_CUSTOMER.phone, full.hideCustomerDetails);
  assert.doesNotMatch(contact, /Lane 2|9848011223/);
  assert.equal(contact, 'Area & phone hidden');

  const note = maskTransactionNote('Milk & Curd Packets', full.hideCustomerDetails);
  assert.doesNotMatch(note, /Milk|Curd/);

  const transcript = maskTranscript('Ramesh Kumar ki 350 paalu udhaar rayi', full);
  assert.ok(transcript);
  assert.doesNotMatch(transcript, /Ramesh|350|paalu/);
});

test('accessible labels and banners omit sensitive names and amounts when masked', () => {
  const settings = { maskAmounts: true, hideCustomerDetails: true };
  const balLabel = getAccessibleBalanceLabel(3420, 'Total Udhaar Receivable', settings.maskAmounts);
  assert.doesNotMatch(balLabel, /3,420|3420/);
  assert.match(balLabel, /hidden in privacy mode/i);

  const custSummary = getAccessibleCustomerSummary(DEMO_CUSTOMER, 0, settings);
  assert.doesNotMatch(custSummary, /Ramesh|850|Lane|9848011223/);

  const savedBanner = formatPrivacySafeBanner('tx_saved', settings, {
    customerName: 'Ramesh Kumar',
    amount: 500,
    type: 'udhaar',
    newBalance: 1350,
  });
  assert.doesNotMatch(savedBanner, /Ramesh|500|1,350/);

  const addedBanner = formatPrivacySafeBanner('customer_added', settings, {
    customerName: 'Mahesh Bakery',
  });
  assert.doesNotMatch(addedBanner, /Mahesh/);
});

test('CSV export gate blocks export while privacy masking is active and allows when revealed', () => {
  assert.equal(canExportLedger({ maskAmounts: true, hideCustomerDetails: false }).allowed, false);
  assert.equal(canExportLedger({ maskAmounts: false, hideCustomerDetails: true }).allowed, false);
  assert.equal(canExportLedger({ maskAmounts: true, hideCustomerDetails: true }).allowed, false);
  assert.equal(canExportLedger({ maskAmounts: false, hideCustomerDetails: false }).allowed, true);
});
