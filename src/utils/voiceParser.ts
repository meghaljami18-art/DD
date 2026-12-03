import type {
  CatalogItem,
  CommandIntent,
  Customer,
  ParsedItemMention,
  ParsedVoiceCommand,
} from '../types/ledger';
import { formatQtyMilli, parseQtyMilli } from './decimal';

const TELUGU_SCRIPT_RE = /[\u0C00-\u0C7F]/;

const NUMBER_WORDS: Record<string, number> = {
  oka: 1,
  okati: 1,
  ek: 1,
  rendu: 2,
  moodu: 3,
  teen: 3,
  nalugu: 4,
  char: 4,
  aidu: 5,
  eydu: 5,
  paanch: 5,
  panch: 5,
  aaru: 6,
  chhe: 6,
  edu: 7,
  saat: 7,
  enimidi: 8,
  aath: 8,
  tommidi: 9,
  nau: 9,
  padi: 10,
  das: 10,
  padakondu: 11,
  iravai: 20,
  bees: 20,
  muppai: 30,
  tees: 30,
  nalabhai: 40,
  chalis: 40,
  yabhai: 50,
  pachaas: 50,
  pachas: 50,
  aravai: 60,
  saath: 60,
  debbai: 70,
  sattar: 70,
  enabhai: 80,
  assi: 80,
  tombhai: 90,
  nabbe: 90,
  hundred: 100,
  vanda: 100,
  vandalu: 100,
  sau: 100,
  'వంద': 100,
  'వందలు': 100,
  thousand: 1000,
  veyyi: 1000,
  vela: 1000,
  hazaar: 1000,
  hajar: 1000,
  'వెయ్యి': 1000,
  'వేల': 1000,
};

const REPAYMENT_KEYWORDS = [
  'ichadu',
  'ichindi',
  'iccharu',
  'icharu',
  'icchadu',
  'icchindi',
  'kattadu',
  'kattindi',
  'kattaru',
  'diya',
  'diye',
  'wapas',
  'bheja',
  'bheje',
  'paid',
  'pay',
  'repay',
  'repayment',
  'received',
  'jama',
  'returned',
  'settled',
  'settle',
  'clear',
  'vachindi',
  'ఇచ్చాడు',
  'ఇచ్చింది',
  'ఇచ్చారు',
  'కట్టాడు',
  'కట్టింది',
  'జమ',
  'తీర్చాడు',
];

const BALANCE_KEYWORDS = [
  'entha',
  'baaki undi',
  'baki undi',
  'kitna',
  'batao',
  'hisab',
  'balance',
  'owes',
  'owe',
  'check',
  'chupinchu',
  'cheppu',
  'khata',
  'status',
  'how much',
  'ఎంత',
  'బాకీ ఉంది',
  'బాకీ',
  'బ్యాలెన్స్',
  'చూపించు',
  'చెప్పు',
];

const ADD_KEYWORDS = [
  'udhaar',
  'udhar',
  'appu',
  'add cheyyi',
  'add cheyi',
  'cheyyi',
  'cheyi',
  'rayi',
  'rasuko',
  'veyyi',
  'veiyi',
  'likho',
  'likh',
  'likh do',
  'chadhana',
  'add',
  'credit',
  'baaki',
  'baki',
  'bakaya',
  'kottu',
  'ఉధార్',
  'అప్పు',
  'రాయి',
  'రాసుకో',
  'వేయి',
  'చేయి',
  'యాడ్',
];

const ITEM_HINTS = [
  'rice',
  'biyyam',
  'milk',
  'paalu',
  'oil',
  'nune',
  'sugar',
  'panchadara',
  'dal',
  'pappu',
  'tea',
  'chai',
  'atta',
  'pindi',
  'biscuit',
  'soap',
  'groceries',
  'kirana',
  'ration',
  'samanlu',
  'బియ్యం',
  'పాలు',
  'నూనె',
  'పప్పు',
  'సరుకులు',
];

const STOP_WORDS = new Set([
  'ki',
  'ku',
  'ke',
  'ko',
  'lo',
  'nundi',
  'nunchi',
  'garu',
  'gaaru',
  'gariki',
  'gaariki',
  'rupees',
  'rupayalu',
  'rupayilu',
  'rs',
  'inr',
  'rupee',
  'add',
  'cheyyi',
  'cheyi',
  'chey',
  'rayi',
  'rasuko',
  'veyyi',
  'veiyi',
  'udhaar',
  'udhar',
  'appu',
  'baaki',
  'baki',
  'undi',
  'entha',
  'balance',
  'check',
  'chupinchu',
  'cheppu',
  'ichadu',
  'icchadu',
  'ichindi',
  'icchindi',
  'icharu',
  'iccharu',
  'kattadu',
  'kattindi',
  'paid',
  'pay',
  'repay',
  'jama',
  'for',
  'to',
  'from',
  'of',
  'in',
  'on',
  'account',
  'khata',
  'credit',
  'amount',
  'money',
  'please',
  'dost',
  'how',
  'much',
  'does',
  'owe',
  'owes',
  'give',
  'gave',
  'returned',
  'కి',
  'కు',
  'గారు',
  'గారికి',
  'రూపాయలు',
  'ఉధార్',
  'అప్పు',
  'బాకీ',
  'ఉంది',
  'ఎంత',
  'బ్యాలెన్స్',
  'చూపించు',
  'చెప్పు',
  'ఇచ్చాడు',
  'ఇచ్చింది',
  'ఇచ్చారు',
  'కట్టాడు',
  'జమ',
  'రాయి',
  'వేయి',
  'చేయి',
  'యాడ్',
  'kg',
  'kilo',
  'kilos',
  'g',
  'gm',
  'gram',
  'grams',
  'litre',
  'liter',
  'litres',
  'liters',
  'ml',
  'pcs',
  'pc',
  'piece',
  'pieces',
  'packet',
  'packets',
  'pkt',
  'cash',
  'upi',
  'gpay',
  'phonepe',
  'paytm',
  'sorry',
  'actually',
  'kaadu',
  'kadu',
  'nahi',
  'wait',
  'ka',
  'karo',
  'ne',
  'se',
  'par',
  'hai',
  'hain',
  'kiya',
  'diya',
  'diye',
  'wapas',
  'bheja',
  'bheje',
  'received',
  'kitna',
  'batao',
  'hisab',
  'bakaya',
  'likho',
  'likh',
  'do',
  'chadhana',
  'rupaye',
  'rupaiye',
  ...ITEM_HINTS,
]);

const CORRECTION_SPLIT_RE = /(?:—|--|\b(?:sorry|kaadu|kadu|nahi|actually|change\s+to|make\s+it|wait)\b)/gi;

function extractAmountSinglePass(normalized: string): number | null {
  const numericMatch = normalized.match(/(?:₹|rs\.?|inr)?\s*(\d+(?:\.\d{1,2})?)\s*(?:rupees|rupayalu|rupaye|rupaiye|rs\.?|\/-)?/i);
  if (numericMatch) {
    const val = Number(numericMatch[1]);
    if (Number.isFinite(val) && val > 0) {
      return Math.round(val);
    }
  }

  // Try simple Telugu/Hindi/English word numbers like "eydu vandalu" (500), "paanch sau" (500), or "veyyi" (1000)
  const tokens = normalized.toLowerCase().split(/\s+/);
  let total = 0;
  let current = 0;
  let found = false;

  for (const rawTok of tokens) {
    const tok = rawTok.replace(/[.,?!]+$/g, '');
    const num = NUMBER_WORDS[tok];
    if (num === undefined) continue;
    found = true;
    if (num === 100 || num === 1000) {
      current = (current === 0 ? 1 : current) * num;
      total += current;
      current = 0;
    } else {
      current += num;
    }
  }
  total += current;
  return found && total > 0 ? total : null;
}

export function extractAmount(text: string): number | null {
  const normalized = text.replace(/,/g, '');
  const parts = normalized.split(CORRECTION_SPLIT_RE);
  if (parts.length > 1) {
    for (let i = parts.length - 1; i >= 0; i -= 1) {
      const candidate = extractAmountSinglePass(parts[i]);
      if (candidate !== null) {
        return candidate;
      }
    }
  }
  return extractAmountSinglePass(normalized);
}

function matchesKeyword(lowerText: string, keyword: string): boolean {
  if (/^[\x00-\x7F]+$/.test(keyword)) {
    const escaped = keyword.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+');
    return new RegExp(`(?:^|[^a-z0-9])${escaped}(?:$|[^a-z0-9])`, 'i').test(lowerText);
  }
  return lowerText.includes(keyword);
}

export function detectIntent(lowerText: string): CommandIntent {
  // Check repayment before add because phrases like "baaki ichadu" mean repayment
  if (REPAYMENT_KEYWORDS.some((kw) => matchesKeyword(lowerText, kw))) {
    return 'REPAYMENT';
  }
  if (BALANCE_KEYWORDS.some((kw) => matchesKeyword(lowerText, kw))) {
    return 'CHECK_BALANCE';
  }
  if (ADD_KEYWORDS.some((kw) => matchesKeyword(lowerText, kw))) {
    return 'ADD_UDHAAR';
  }
  // If there is an amount and a name without explicit keyword, treat as ADD_UDHAAR fallback
  if (extractAmount(lowerText) !== null) {
    return 'ADD_UDHAAR';
  }
  return 'UNKNOWN';
}

export function extractNote(lowerText: string, intent: CommandIntent): string {
  for (const item of ITEM_HINTS) {
    if (lowerText.includes(item)) {
      return item.charAt(0).toUpperCase() + item.slice(1);
    }
  }
  if (intent === 'REPAYMENT') return 'Cash / UPI Repayment';
  if (intent === 'ADD_UDHAAR') return 'Kirana Udhaar';
  return '';
}

export function extractCustomerQuery(rawText: string): string {
  // Remove amounts and punctuation (including em-dash / correction separators)
  const cleaned = rawText
    .replace(/[₹,.?!'"—–]/g, ' ')
    .replace(/--+/g, ' ')
    .replace(/\b\d+(?:\.\d+)?\b/g, ' ')
    .trim();

  const tokens = cleaned.split(/\s+/).filter(Boolean);
  const candidateTokens: string[] = [];

  for (const rawTok of tokens) {
    // Handle attached Telugu suffix like "rameshki" or "రమేష్‌కి"
    let tok = rawTok;
    const lower = tok.toLowerCase();

    if (STOP_WORDS.has(lower) || NUMBER_WORDS[lower] !== undefined) {
      continue;
    }
    // Strip trailing "ki" / "ku" if attached to a longer name token
    if (lower.length > 4 && (lower.endsWith('ki') || lower.endsWith('ku'))) {
      tok = tok.slice(0, -2);
    }
    if (tok.endsWith('కి') || tok.endsWith('కు')) {
      tok = tok.slice(0, -2);
    }

    if (tok && !STOP_WORDS.has(tok.toLowerCase())) {
      candidateTokens.push(tok);
    }
  }

  return candidateTokens.slice(0, 3).join(' ').trim();
}

export function parseVoiceCommand(rawText: string): ParsedVoiceCommand {
  const trimmed = rawText.trim();
  const lower = trimmed.toLowerCase();
  const hasTeluguScript = TELUGU_SCRIPT_RE.test(trimmed);
  const intent = detectIntent(lower);
  const amount = extractAmount(trimmed);
  const customerQuery = extractCustomerQuery(trimmed);
  const note = extractNote(lower, intent);

  const hasCodeSwitch = /\b(ki|ku|cheyyi|cheyi|ichadu|ichindi|entha|baaki|baki|undi|rayi|veyyi|appu|ne|likho|diya|diye|wapas|kitna|batao|hisab|bakaya)\b/i.test(trimmed);
  const languageHint: ParsedVoiceCommand['languageHint'] = hasTeluguScript
    ? 'te'
    : hasCodeSwitch
      ? 'te-en'
      : 'en';

  let confidence = 0.4;
  if (intent !== 'UNKNOWN') confidence += 0.3;
  if (customerQuery.length > 0) confidence += 0.2;
  if (intent === 'CHECK_BALANCE' || amount !== null) confidence += 0.1;

  return {
    rawText: trimmed,
    intent,
    customerQuery,
    amount,
    note,
    confidence: Math.min(0.99, Number(confidence.toFixed(2))),
    languageHint,
  };
}

export interface CustomerMatchResult {
  status: 'unique' | 'ambiguous' | 'not_found';
  matches: Customer[];
}

export function findMatchingCustomers(query: string, customers: Customer[]): CustomerMatchResult {
  const q = query.trim().toLowerCase();
  if (!q) {
    return { status: 'not_found', matches: [] };
  }

  // Exact full-name or nickname match
  const exact = customers.filter(
    (c) => c.name.toLowerCase() === q || (c.nickname && c.nickname.toLowerCase() === q),
  );
  if (exact.length === 1) {
    return { status: 'unique', matches: exact };
  }
  if (exact.length > 1) {
    return { status: 'ambiguous', matches: exact };
  }

  // Word-level / prefix match (e.g., "Ramesh" matches "Ramesh Kumar" & "Ramesh Auto")
  const partial = customers.filter((c) => {
    const nameWords = c.name.toLowerCase().split(/\s+/);
    const nickWords = c.nickname ? c.nickname.toLowerCase().split(/\s+/) : [];
    return (
      c.name.toLowerCase().includes(q) ||
      nameWords.some((w) => w.startsWith(q)) ||
      nickWords.some((w) => w.startsWith(q))
    );
  });

  if (partial.length === 1) {
    return { status: 'unique', matches: partial };
  }
  if (partial.length > 1) {
    return { status: 'ambiguous', matches: partial };
  }
  return { status: 'not_found', matches: [] };
}

const UNIT_PATTERN = '(?:kg|kilo|kilos|g|gm|gram|grams|litre|liter|litres|liters|l|ml|pcs|pc|piece|pieces|packet|packets|pkt)';

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function resolveTokenQuantity(token: string, hasExplicitUnit: boolean): string | null {
  const lower = token.toLowerCase();
  if (NUMBER_WORDS[lower] !== undefined) {
    const val = NUMBER_WORDS[lower];
    return val > 0 && val <= 25 ? `${val}.000` : null;
  }
  const milli = parseQtyMilli(token);
  if (milli === null || milli <= 0n) return null;
  // Without an explicit unit word, large numbers (e.g. "150 rice") represent ₹ amounts, not 150 kg.
  if (!hasExplicitUnit && milli >= 25000n) {
    return null;
  }
  return formatQtyMilli(milli);
}

export function parseItemLinesFromVoice(
  rawText: string,
  catalogItems: CatalogItem[],
): ParsedItemMention[] {
  if (!rawText.trim() || catalogItems.length === 0) return [];

  const lowerText = rawText.toLowerCase();
  const matched: ParsedItemMention[] = [];

  for (const item of catalogItems) {
    const terms = Array.from(
      new Set([item.name.toLowerCase(), ...item.aliases.map((a) => a.alias.toLowerCase())]),
    ).sort((a, b) => b.length - a.length);

    let foundTerm: string | null = null;
    for (const term of terms) {
      if (!term) continue;
      // Match whole token boundaries for ASCII terms, substring for Telugu/non-ASCII scripts
      const isAscii = /^[\x00-\x7F]+$/.test(term);
      const re = isAscii
        ? new RegExp(`(?:^|[^a-z0-9])${escapeRegex(term)}(?:$|[^a-z0-9])`, 'i')
        : new RegExp(escapeRegex(term), 'i');
      if (re.test(lowerText)) {
        foundTerm = term;
        break;
      }
    }

    if (!foundTerm) continue;

    let qty = '1.000';
    const escapedTerm = escapeRegex(foundTerm);
    const qtyWithUnitRe = new RegExp(
      `(\\d+(?:\\.\\d{1,3})?|[a-z]+)\\s*${UNIT_PATTERN}\\s+(?:of\\s+)?${escapedTerm}`,
      'i',
    );
    const qtyDirectRe = new RegExp(
      `(\\d+(?:\\.\\d{1,3})?|[a-z]+)\\s+${escapedTerm}`,
      'i',
    );

    const mUnit = qtyWithUnitRe.exec(lowerText);
    if (mUnit) {
      const parsedQty = resolveTokenQuantity(mUnit[1], true);
      if (parsedQty) qty = parsedQty;
    } else {
      const mDirect = qtyDirectRe.exec(lowerText);
      if (mDirect) {
        const parsedQty = resolveTokenQuantity(mDirect[1], false);
        if (parsedQty) qty = parsedQty;
      }
    }

    matched.push({
      itemId: item.id,
      itemName: item.name,
      unit: item.unit,
      qty,
      unitPrice: item.price,
    });
  }

  return matched;
}

export function detectPaymentModeHint(
  lowerText: string,
  intent: CommandIntent,
): 'cash' | 'upi' | 'mixed' | 'udhaar' {
  if (/\b(upi|gpay|phonepe|paytm)\b/i.test(lowerText)) {
    return 'upi';
  }
  if (/\b(cash|nagadu)\b/i.test(lowerText) && !/\b(udhaar|udhar|baaki|appu)\b/i.test(lowerText)) {
    return 'cash';
  }
  if (intent === 'REPAYMENT') {
    return 'cash';
  }
  return 'udhaar';
}

export function parseVoiceCommandWithCatalog(
  rawText: string,
  catalogItems: CatalogItem[],
): ParsedVoiceCommand {
  const base = parseVoiceCommand(rawText);
  const lower = rawText.trim().toLowerCase();
  const items = parseItemLinesFromVoice(rawText, catalogItems);
  const paymentModeHint = detectPaymentModeHint(lower, base.intent);

  let intent = base.intent;
  if (items.length > 0 && intent !== 'CHECK_BALANCE') {
    intent = 'ADD_UDHAAR';
  }

  return {
    ...base,
    intent,
    items: items.length > 0 ? items : undefined,
    paymentModeHint,
  };
}

