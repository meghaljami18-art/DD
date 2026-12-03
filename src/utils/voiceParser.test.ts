import test from 'node:test';
import assert from 'node:assert/strict';
import {
  findMatchingCustomers,
  parseItemLinesFromVoice,
  parseVoiceCommand,
  parseVoiceCommandWithCatalog,
} from './voiceParser';
import type { CatalogItem, Customer } from '../types/ledger';

const SAMPLE_ITEMS: CatalogItem[] = [
  {
    id: 'i1',
    name: 'Rice',
    unit: 'kg',
    price: '55.00',
    stock_qty: '100.000',
    low_stock_at: '10.000',
    active: true,
    aliases: [
      { alias: 'biyyam', lang: 'te-en' },
      { alias: 'బియ్యం', lang: 'te' },
      { alias: 'chawal', lang: 'hi' },
    ],
  },
  {
    id: 'i2',
    name: 'Cooking oil',
    unit: 'litre',
    price: '140.00',
    stock_qty: '40.000',
    low_stock_at: '5.000',
    active: true,
    aliases: [
      { alias: 'oil', lang: 'en' },
      { alias: 'nune', lang: 'te-en' },
      { alias: 'నూనె', lang: 'te' },
    ],
  },
];

const SAMPLE_CUSTOMERS: Customer[] = [
  { id: 'c1', name: 'Ramesh Kumar', tag: 'Lane 2 · Dairy', phone: '9848011122', balance: 850, updatedAt: '2026-11-28T08:00:00Z' },
  { id: 'c2', name: 'Ramesh Auto', tag: 'Main Road Stand', phone: '9848022233', balance: 300, updatedAt: '2026-11-28T08:00:00Z' },
  { id: 'c3', name: 'Suresh Reddy', tag: 'Temple Street', phone: '9848033344', balance: 650, updatedAt: '2026-11-28T08:00:00Z' },
  { id: 'c4', name: 'Lakshmi Devi', tag: 'Colony Block B', phone: '9848044455', balance: 1200, updatedAt: '2026-11-28T08:00:00Z' },
];

test('parses Tenglish add udhaar command', () => {
  const res = parseVoiceCommand('Ramesh ki 500 rupees udhaar add cheyyi');
  assert.equal(res.intent, 'ADD_UDHAAR');
  assert.equal(res.amount, 500);
  assert.equal(res.customerQuery, 'Ramesh');
  assert.equal(res.languageHint, 'te-en');
});

test('parses Tenglish repayment command', () => {
  const res = parseVoiceCommand('Suresh 200 rupees ichadu');
  assert.equal(res.intent, 'REPAYMENT');
  assert.equal(res.amount, 200);
  assert.equal(res.customerQuery, 'Suresh');
});

test('parses Tenglish balance inquiry command', () => {
  const res = parseVoiceCommand('Lakshmi entha baaki undi?');
  assert.equal(res.intent, 'CHECK_BALANCE');
  assert.equal(res.amount, null);
  assert.equal(res.customerQuery, 'Lakshmi');
});

test('parses Telugu script command and item note', () => {
  const res = parseVoiceCommand('సురేష్ కి 150 బియ్యం ఉధార్ రాయి');
  assert.equal(res.intent, 'ADD_UDHAAR');
  assert.equal(res.amount, 150);
  assert.equal(res.languageHint, 'te');
  assert.equal(res.note, 'బియ్యం');
});

test('parses Telugu word numbers like eydu vandalu', () => {
  const res = parseVoiceCommand('Kiran ki eydu vandalu udhaar rayi');
  assert.equal(res.intent, 'ADD_UDHAAR');
  assert.equal(res.amount, 500);
  assert.equal(res.customerQuery, 'Kiran');
});

test('detects ambiguous duplicate customer names', () => {
  const match = findMatchingCustomers('Ramesh', SAMPLE_CUSTOMERS);
  assert.equal(match.status, 'ambiguous');
  assert.equal(match.matches.length, 2);
});

test('matches unique customer cleanly', () => {
  const match = findMatchingCustomers('Lakshmi', SAMPLE_CUSTOMERS);
  assert.equal(match.status, 'unique');
  assert.equal(match.matches[0]?.id, 'c4');
});

test('parseItemLinesFromVoice extracts items, quantities, and avoids treating ₹150 as 150 kg', () => {
  const multi = parseItemLinesFromVoice('Ramesh ki 2 kg biyyam and 1.5 litre nune udhaar rayi', SAMPLE_ITEMS);
  assert.equal(multi.length, 2);
  assert.equal(multi[0].itemId, 'i1');
  assert.equal(multi[0].qty, '2.000');
  assert.equal(multi[1].itemId, 'i2');
  assert.equal(multi[1].qty, '1.500');

  const rupeeLike = parseItemLinesFromVoice('సురేష్ కి 150 బియ్యం ఉధార్ రాయి', SAMPLE_ITEMS);
  assert.equal(rupeeLike.length, 1);
  assert.equal(rupeeLike[0].qty, '1.000');
});

test('parseVoiceCommandWithCatalog infers payment mode hints and item intent', () => {
  const upiSale = parseVoiceCommandWithCatalog('2 kg rice gpay', SAMPLE_ITEMS);
  assert.equal(upiSale.intent, 'ADD_UDHAAR');
  assert.equal(upiSale.paymentModeHint, 'upi');
  assert.equal(upiSale.items?.length, 1);

  const cashSale = parseVoiceCommandWithCatalog('Lakshmi 1 litre oil cash', SAMPLE_ITEMS);
  assert.equal(cashSale.paymentModeHint, 'cash');
  assert.equal(cashSale.customerQuery, 'Lakshmi');
});

test('handles mid-sentence numeric self-corrections and Hinglish phrasing', () => {
  const corrected = parseVoiceCommand('Suresh 200—sorry 150 rupees ichadu');
  assert.equal(corrected.intent, 'REPAYMENT');
  assert.equal(corrected.amount, 150);
  assert.equal(corrected.customerQuery, 'Suresh');

  const hinglish = parseVoiceCommand('Lakshmi ka balance check karo, entha baaki undi?');
  assert.equal(hinglish.intent, 'CHECK_BALANCE');
  assert.equal(hinglish.customerQuery, 'Lakshmi');
});

test('parses Hindi/Hinglish repayment, udhaar, balance, spoken numbers, and Telugu script numbers', () => {
  const hindiRepay = parseVoiceCommand('Suresh ne 200 diya');
  assert.equal(hindiRepay.intent, 'REPAYMENT');
  assert.equal(hindiRepay.amount, 200);
  assert.equal(hindiRepay.customerQuery, 'Suresh');

  const hindiUdhaar = parseVoiceCommand('Ramesh ke 500 likho');
  assert.equal(hindiUdhaar.intent, 'ADD_UDHAAR');
  assert.equal(hindiUdhaar.amount, 500);
  assert.equal(hindiUdhaar.customerQuery, 'Ramesh');

  const hindiBal = parseVoiceCommand('Ramesh ka hisab batao');
  assert.equal(hindiBal.intent, 'CHECK_BALANCE');
  assert.equal(hindiBal.customerQuery, 'Ramesh');

  const spokenHindi = parseVoiceCommand('Kiran ki paanch sau udhaar likh do');
  assert.equal(spokenHindi.intent, 'ADD_UDHAAR');
  assert.equal(spokenHindi.amount, 500);
  assert.equal(spokenHindi.customerQuery, 'Kiran');

  const teluguWordAmount = parseVoiceCommand('కిరణ్ కి వంద రూపాయలు ఉధార్ రాయి');
  assert.equal(teluguWordAmount.intent, 'ADD_UDHAAR');
  assert.equal(teluguWordAmount.amount, 100);
  assert.equal(teluguWordAmount.languageHint, 'te');
});

test('falls back safely to UNKNOWN with null amount on empty or unintelligible speech', () => {
  const empty = parseVoiceCommand('   ');
  assert.equal(empty.intent, 'UNKNOWN');
  assert.equal(empty.amount, null);
  assert.equal(empty.customerQuery, '');

  const noise = parseVoiceCommand('uhh... maybe later?');
  assert.equal(noise.intent, 'UNKNOWN');
  assert.equal(noise.amount, null);
});

