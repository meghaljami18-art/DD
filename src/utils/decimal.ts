const DECIMAL_REGEX = /^([+-])?(\d+)(?:\.(\d+))?$/;

/**
 * Parses a decimal string (or safe integer) into a scaled BigInt without ever
 * converting monetary or quantity values into JS floating-point numbers.
 */
export function parseScaledDecimal(
  raw: unknown,
  scale: number,
  fieldName = 'value',
): bigint | null {
  let normalized: string;

  if (typeof raw === 'string') {
    normalized = raw.trim();
  } else if (typeof raw === 'number') {
    if (!Number.isSafeInteger(raw)) {
      return null;
    }
    normalized = String(raw);
  } else {
    return null;
  }

  if (!normalized) {
    return null;
  }

  const match = DECIMAL_REGEX.exec(normalized);
  if (!match) {
    return null;
  }

  const sign = match[1] === '-' ? -1n : 1n;
  const intPart = match[2];
  const fracPart = match[3] ?? '';

  if (fracPart.length > scale) {
    // Reject extra precision that could silently truncate money/stock
    const trailing = fracPart.slice(scale);
    if (!/^0+$/.test(trailing)) {
      return null;
    }
  }

  const paddedFrac = fracPart.slice(0, scale).padEnd(scale, '0');
  const digits = `${intPart}${paddedFrac}`;
  if (!/^\d+$/.test(digits)) {
    throw new Error(`Invalid decimal digits for ${fieldName}`);
  }

  return sign * BigInt(digits);
}

export function formatScaledDecimal(value: bigint, scale: number): string {
  const factor = 10n ** BigInt(scale);
  const negative = value < 0n;
  const abs = negative ? -value : value;
  const intPart = abs / factor;
  const fracPart = (abs % factor).toString().padStart(scale, '0');
  return `${negative ? '-' : ''}${intPart.toString()}.${fracPart}`;
}

export function parseMoneyPaise(raw: unknown, fieldName = 'amount'): bigint | null {
  return parseScaledDecimal(raw, 2, fieldName);
}

export function formatMoneyPaise(paise: bigint): string {
  return formatScaledDecimal(paise, 2);
}

export function parseQtyMilli(raw: unknown, fieldName = 'qty'): bigint | null {
  return parseScaledDecimal(raw, 3, fieldName);
}

export function formatQtyMilli(milli: bigint): string {
  return formatScaledDecimal(milli, 3);
}

/**
 * Matches PostgreSQL `round(qty::numeric(12,3) * unit_price::numeric(10,2), 2)`
 * using exact BigInt arithmetic (half away from zero).
 */
export function computeLineTotalPaise(qtyMilli: bigint, unitPricePaise: bigint): bigint {
  const product = qtyMilli * unitPricePaise; // scale 5 (10^-5)
  const negative = product < 0n;
  const abs = negative ? -product : product;
  const rounded = (abs + 500n) / 1000n;
  return negative ? -rounded : rounded;
}

export function negateScaledString(raw: string, scale: number): string {
  const parsed = parseScaledDecimal(raw, scale, 'negate');
  if (parsed === null) {
    throw new Error(`Invalid decimal string: ${raw}`);
  }
  return formatScaledDecimal(-parsed, scale);
}
