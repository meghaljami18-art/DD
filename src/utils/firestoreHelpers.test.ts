import assert from 'node:assert/strict';
import test from 'node:test';
import { generateFirestoreId, parseAliasesText, sanitizeFirestoreId, truncateString } from './firestoreHelpers.ts';

test('sanitizeFirestoreId strips invalid characters and caps length at 128', () => {
  assert.equal(sanitizeFirestoreId('ui_123-abc/foo:bar'), 'ui_123-abc_foo_bar');
  const longId = 'a'.repeat(200);
  assert.equal(sanitizeFirestoreId(longId).length, 128);
  assert.match(sanitizeFirestoreId('   '), /^id_\d+$/);
});

test('generateFirestoreId produces rules-compliant alphanumeric IDs', () => {
  const id = generateFirestoreId('bill');
  assert.match(id, /^[a-zA-Z0-9_-]{1,128}$/);
  assert.ok(id.startsWith('bill_'));
});

test('parseAliasesText converts comma-separated aliases and detects Telugu script', () => {
  const parsed = parseAliasesText('biyyam, బియ్యం, chawal, rice');
  assert.deepEqual(parsed, [
    { alias: 'biyyam', lang: 'te-en' },
    { alias: 'బియ్యం', lang: 'te' },
    { alias: 'chawal', lang: 'te-en' },
    { alias: 'rice', lang: 'te-en' },
  ]);
  assert.deepEqual(parseAliasesText('   '), []);
});

test('truncateString trims and enforces maxLen', () => {
  assert.equal(truncateString('  hello world  ', 5), 'hello');
  assert.equal(truncateString(null, 10), '');
});
