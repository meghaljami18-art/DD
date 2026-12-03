import type { CatalogItem } from '../types/ledger';

const TELUGU_SCRIPT_RE = /[\u0C00-\u0C7F]/;

export function sanitizeFirestoreId(raw: string, prefix = 'id'): string {
  const cleaned = raw.trim().replace(/[^a-zA-Z0-9_-]/g, '_');
  if (!cleaned) {
    return `${prefix}_${Date.now()}`;
  }
  return cleaned.slice(0, 128);
}

export function generateFirestoreId(prefix: string): string {
  const randomPart =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID().replace(/-/g, '')
      : `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
  return sanitizeFirestoreId(`${prefix}_${randomPart}`, prefix);
}

export function parseAliasesText(aliasesText: string): CatalogItem['aliases'] {
  if (!aliasesText.trim()) return [];
  return aliasesText
    .split(',')
    .map((token) => token.trim())
    .filter(Boolean)
    .map((alias) => ({
      alias,
      lang: TELUGU_SCRIPT_RE.test(alias) ? 'te' : 'te-en',
    }));
}

export function truncateString(value: string | null | undefined, maxLen: number): string {
  if (!value) return '';
  const trimmed = value.trim();
  return trimmed.length > maxLen ? trimmed.slice(0, maxLen) : trimmed;
}

export function formatReadableError(err: unknown, fallback: string): string {
  const raw = err instanceof Error ? err.message : typeof err === 'string' ? err : '';
  if (!raw) return fallback;
  if (raw.startsWith('{') && raw.includes('"operationType"')) {
    try {
      const parsed = JSON.parse(raw) as { error?: string; operationType?: string; path?: string | null };
      return parsed.error || fallback;
    } catch {
      return fallback;
    }
  }
  return raw;
}
