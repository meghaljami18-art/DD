import type { Customer, LedgerTransaction } from '../types/ledger';

export type CustomerDueStatus = 'settled' | 'pending' | 'overdue';

export interface CustomerAgingInfo {
  status: CustomerDueStatus;
  daysSinceActivity: number;
}

export interface DashboardAnalytics {
  totalOutstanding: number;
  totalCollected: number;
  totalCreditIssued: number;
  totalCustomers: number;
  customersWithDue: number;
  settledCustomers: number;
  overdueCustomers: number;
  overdueAmount: number;
  pendingWithinTermCount: number;
  pendingWithinTermAmount: number;
  todayTxCount: number;
  todayUdhaar: number;
  todayCollected: number;
  voiceTxCount: number;
  manualTxCount: number;
  trendSeries: DailyCashflowPoint[];
  trendWindowLabel: string;
}

export interface DailyCashflowPoint {
  dateKey: string;
  label: string;
  udhaar: number;
  collected: number;
  count: number;
}

const MS_PER_DAY = 86_400_000;

export function getLocalDateKey(isoOrDate: string | Date): string | null {
  const d = isoOrDate instanceof Date ? isoOrDate : new Date(isoOrDate);
  if (Number.isNaN(d.getTime())) return null;
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function formatShortDateLabel(dateKey: string): string {
  const [y, m, d] = dateKey.split('-').map((n) => Number(n));
  if (!y || !m || !d) return dateKey;
  const dt = new Date(y, m - 1, d);
  return dt.toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });
}

export function classifyCustomerDueStatus(
  customer: Customer,
  transactions: LedgerTransaction[],
  now: Date = new Date(),
  overdueThresholdDays = 7,
): CustomerAgingInfo {
  if (customer.balance <= 0) {
    return { status: 'settled', daysSinceActivity: 0 };
  }

  let latestMs = Date.parse(customer.updatedAt);
  for (const tx of transactions) {
    if (tx.customerId !== customer.id || tx.entryType === 'reversal') continue;
    const txMs = Date.parse(tx.timestamp);
    if (Number.isFinite(txMs) && (!Number.isFinite(latestMs) || txMs > latestMs)) {
      latestMs = txMs;
    }
  }

  if (!Number.isFinite(latestMs)) {
    return { status: 'pending', daysSinceActivity: 0 };
  }

  const diffDays = Math.max(0, Math.floor((now.getTime() - latestMs) / MS_PER_DAY));
  return {
    status: diffDays >= overdueThresholdDays ? 'overdue' : 'pending',
    daysSinceActivity: diffDays,
  };
}

export function buildDailyTrendSeries(
  transactions: LedgerTransaction[],
  now: Date = new Date(),
  maxDays = 7,
): { series: DailyCashflowPoint[]; windowLabel: string } {
  const activeTxs = transactions.filter((tx) => tx.entryType !== 'reversal');
  if (activeTxs.length === 0) {
    return { series: [], windowLabel: 'No recorded transactions yet' };
  }

  const byDate = new Map<string, { udhaar: number; collected: number; count: number }>();
  for (const tx of activeTxs) {
    const key = getLocalDateKey(tx.timestamp);
    if (!key) continue;
    const prev = byDate.get(key) ?? { udhaar: 0, collected: 0, count: 0 };
    if (tx.type === 'udhaar') {
      prev.udhaar += tx.amount;
    } else {
      prev.collected += tx.amount;
    }
    prev.count += 1;
    byDate.set(key, prev);
  }

  const sortedKeys = Array.from(byDate.keys()).sort();
  if (sortedKeys.length === 0) {
    return { series: [], windowLabel: 'No dated activity' };
  }

  const todayKey = getLocalDateKey(now);
  const newestKey = sortedKeys[sortedKeys.length - 1];
  // If transactions exist within the last 7 days from `now`, render continuous 7-day timeline ending today;
  // otherwise render the active recorded dates cleanly so older datasets still display accurate real trends.
  const newestMs = Date.parse(`${newestKey}T00:00:00`);
  const todayMs = todayKey ? Date.parse(`${todayKey}T00:00:00`) : now.getTime();
  const isRecent = Number.isFinite(newestMs) && Number.isFinite(todayMs) && todayMs - newestMs <= (maxDays - 1) * MS_PER_DAY;

  if (isRecent && todayKey) {
    const points: DailyCashflowPoint[] = [];
    const base = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    for (let offset = maxDays - 1; offset >= 0; offset -= 1) {
      const dt = new Date(base.getTime() - offset * MS_PER_DAY);
      const key = getLocalDateKey(dt)!;
      const bucket = byDate.get(key) ?? { udhaar: 0, collected: 0, count: 0 };
      points.push({
        dateKey: key,
        label: offset === 0 ? 'Today' : formatShortDateLabel(key),
        udhaar: bucket.udhaar,
        collected: bucket.collected,
        count: bucket.count,
      });
    }
    return { series: points, windowLabel: `Last ${maxDays} days` };
  }

  const recentKeys = sortedKeys.slice(-maxDays);
  const points = recentKeys.map((key) => {
    const bucket = byDate.get(key)!;
    return {
      dateKey: key,
      label: formatShortDateLabel(key),
      udhaar: bucket.udhaar,
      collected: bucket.collected,
      count: bucket.count,
    };
  });
  return {
    series: points,
    windowLabel: `Last ${points.length} active day${points.length === 1 ? '' : 's'}`,
  };
}

export function computeDashboardAnalytics(
  customers: Customer[],
  transactions: LedgerTransaction[],
  now: Date = new Date(),
  overdueThresholdDays = 7,
): DashboardAnalytics {
  let totalOutstanding = 0;
  let customersWithDue = 0;
  let settledCustomers = 0;
  let overdueCustomers = 0;
  let overdueAmount = 0;
  let pendingWithinTermCount = 0;
  let pendingWithinTermAmount = 0;

  for (const c of customers) {
    if (c.balance <= 0) {
      settledCustomers += 1;
      continue;
    }
    totalOutstanding += c.balance;
    customersWithDue += 1;
    const aging = classifyCustomerDueStatus(c, transactions, now, overdueThresholdDays);
    if (aging.status === 'overdue') {
      overdueCustomers += 1;
      overdueAmount += c.balance;
    } else {
      pendingWithinTermCount += 1;
      pendingWithinTermAmount += c.balance;
    }
  }

  const todayKey = getLocalDateKey(now);
  let totalCollected = 0;
  let totalCreditIssued = 0;
  let todayTxCount = 0;
  let todayUdhaar = 0;
  let todayCollected = 0;
  let voiceTxCount = 0;
  let manualTxCount = 0;

  for (const tx of transactions) {
    if (tx.entryType === 'reversal') continue;

    if (tx.type === 'repayment') {
      totalCollected += tx.amount;
    } else {
      totalCreditIssued += tx.amount;
    }

    if (tx.source === 'voice') voiceTxCount += 1;
    else manualTxCount += 1;

    if (todayKey && getLocalDateKey(tx.timestamp) === todayKey) {
      todayTxCount += 1;
      if (tx.type === 'repayment') todayCollected += tx.amount;
      else todayUdhaar += tx.amount;
    }
  }

  const { series, windowLabel } = buildDailyTrendSeries(transactions, now, 7);

  return {
    totalOutstanding,
    totalCollected,
    totalCreditIssued,
    totalCustomers: customers.length,
    customersWithDue,
    settledCustomers,
    overdueCustomers,
    overdueAmount,
    pendingWithinTermCount,
    pendingWithinTermAmount,
    todayTxCount,
    todayUdhaar,
    todayCollected,
    voiceTxCount,
    manualTxCount,
    trendSeries: series,
    trendWindowLabel: windowLabel,
  };
}
