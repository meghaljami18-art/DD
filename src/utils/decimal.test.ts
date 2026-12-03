import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeLineTotalPaise,
  formatMoneyPaise,
  formatQtyMilli,
  negateScaledString,
  parseMoneyPaise,
  parseQtyMilli,
} from './decimal';

test('parseMoneyPaise parses decimal strings and safe integers without float math', () => {
  assert.equal(parseMoneyPaise('500.00'), 50000n);
  assert.equal(parseMoneyPaise('0.05'), 5n);
  assert.equal(parseMoneyPaise('1234.5'), 123450n);
  assert.equal(parseMoneyPaise(250), 25000n);
  assert.equal(parseMoneyPaise('12.345'), null); // exceeds 2 decimal places
  assert.equal(parseMoneyPaise(12.34), null); // rejects JS float numbers for money
  assert.equal(parseMoneyPaise('abc'), null);
});

test('computeLineTotalPaise matches PostgreSQL round(qty * unit_price, 2)', () => {
  const qty = parseQtyMilli('1.500')!;
  const price = parseMoneyPaise('55.00')!;
  assert.equal(formatMoneyPaise(computeLineTotalPaise(qty, price)), '82.50');

  // 0.333 * 100.00 = 33.30
  assert.equal(
    formatMoneyPaise(computeLineTotalPaise(parseQtyMilli('0.333')!, parseMoneyPaise('100.00')!)),
    '33.30',
  );

  // 0.005 * 1.00 = 0.005 -> rounds half away from zero to 0.01
  assert.equal(
    formatMoneyPaise(computeLineTotalPaise(parseQtyMilli('0.005')!, parseMoneyPaise('1.00')!)),
    '0.01',
  );
});

test('formatQtyMilli and negateScaledString preserve exact scale', () => {
  assert.equal(formatQtyMilli(parseQtyMilli('2.5')!), '2.500');
  assert.equal(negateScaledString('150.00', 2), '-150.00');
  assert.equal(negateScaledString('-2.500', 3), '2.500');
  assert.equal(parseMoneyPaise('-10.00'), -1000n);
  assert.equal(parseMoneyPaise('99.999'), null);
  assert.equal(parseMoneyPaise(Number.NaN), null);
  assert.equal(parseQtyMilli('0.0001'), null);
});
