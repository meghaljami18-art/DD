import { useMemo, useState } from 'react';
import { AlertCircle, CheckCircle2, Clock, Search } from 'lucide-react';
import type { Customer, LedgerTransaction } from '../../types/ledger';
import { classifyCustomerDueStatus, computeDashboardAnalytics } from '../../utils/analytics';
import {
  formatMaskedINR,
  getAccessibleBalanceLabel,
  maskContactDetails,
  maskCustomerInitial,
  maskCustomerName,
  type PrivacySettings,
} from '../../utils/privacyMask';
import { DueStatusBadge } from '../ui';

interface PendingPaymentsViewProps {
  customers: Customer[];
  transactions: LedgerTransaction[];
  privacy: PrivacySettings;
  onSelectCustomer: (customerId: string) => void;
  onQuickAction: (customerId: string, intent: 'ADD_UDHAAR' | 'REPAYMENT') => void;
}

export function PendingPaymentsView({
  customers,
  transactions,
  privacy,
  onSelectCustomer,
  onQuickAction,
}: PendingPaymentsViewProps) {
  const [search, setSearch] = useState('');
  const [sortBy, setSortBy] = useState<'amount' | 'oldest'>('oldest');
  const [statusFilter, setStatusFilter] = useState<'all' | 'overdue' | 'recent'>('all');

  const now = useMemo(() => new Date(), []);
  const analytics = useMemo(
    () => computeDashboardAnalytics(customers, transactions, now),
    [customers, transactions, now],
  );

  const pendingCustomers = useMemo(() => {
    const q = search.trim().toLowerCase();
    return customers
      .map((customer, index) => ({
        customer,
        index,
        aging: classifyCustomerDueStatus(customer, transactions, now),
      }))
      .filter(({ customer, aging }) => {
        if (customer.balance <= 0) return false;
        if (statusFilter === 'overdue' && aging.status !== 'overdue') return false;
        if (statusFilter === 'recent' && aging.status !== 'pending') return false;
        if (!q) return true;
        return (
          customer.name.toLowerCase().includes(q) ||
          customer.tag.toLowerCase().includes(q) ||
          customer.phone.toLowerCase().includes(q)
        );
      })
      .sort((a, b) => {
        if (sortBy === 'oldest') {
          if (b.aging.daysSinceActivity !== a.aging.daysSinceActivity) {
            return b.aging.daysSinceActivity - a.aging.daysSinceActivity;
          }
        }
        return b.customer.balance - a.customer.balance;
      });
  }, [customers, transactions, search, sortBy, statusFilter, now]);

  return (
    <div className="space-y-5">
      {/* Top Breakdown Cards */}
      <div className="grid gap-4 sm:grid-cols-3">
        <div className="dd-card-elevated p-4 sm:p-5">
          <p className="text-xs font-semibold text-slate-500">Total Pending Collection</p>
          <p className="dd-heading mt-1.5 text-2xl font-bold text-slate-900 tabular-nums">
            {formatMaskedINR(analytics.totalOutstanding, privacy.maskAmounts)}
          </p>
          <p className="mt-1 text-xs text-slate-500">
            {analytics.customersWithDue} customer{analytics.customersWithDue === 1 ? '' : 's'} with balance
          </p>
        </div>

        <div className="dd-card-elevated border-red-200 bg-red-50/40 p-4 sm:p-5">
          <p className="flex items-center gap-1.5 text-xs font-semibold text-red-700">
            <AlertCircle className="h-3.5 w-3.5" />
            Overdue (7+ days)
          </p>
          <p className="dd-heading mt-1.5 text-2xl font-bold text-red-800 tabular-nums">
            {formatMaskedINR(analytics.overdueAmount, privacy.maskAmounts)}
          </p>
          <p className="mt-1 text-xs text-red-600">{analytics.overdueCustomers} accounts need follow-up</p>
        </div>

        <div className="dd-card-elevated border-amber-200 bg-amber-50/40 p-4 sm:p-5">
          <p className="flex items-center gap-1.5 text-xs font-semibold text-amber-800">
            <Clock className="h-3.5 w-3.5" />
            Recent Pending (&lt; 7 days)
          </p>
          <p className="dd-heading mt-1.5 text-2xl font-bold text-amber-900 tabular-nums">
            {formatMaskedINR(analytics.pendingWithinTermAmount, privacy.maskAmounts)}
          </p>
          <p className="mt-1 text-xs text-amber-700">{analytics.pendingWithinTermCount} accounts</p>
        </div>
      </div>

      {/* Filter & Sort Controls */}
      <div className="dd-card flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between">
        <div className="relative flex-1 sm:max-w-sm">
          <Search className="pointer-events-none absolute top-1/2 left-3.5 h-4 w-4 -translate-y-1/2 text-slate-400" />
          <label htmlFor="dd-pending-search" className="sr-only">
            Search pending payments
          </label>
          <input
            id="dd-pending-search"
            type={privacy.hideCustomerDetails ? 'password' : 'search'}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={
              privacy.hideCustomerDetails ? 'Search masked in privacy mode' : 'Filter by customer or lane...'
            }
            className="min-h-[42px] w-full rounded-xl border border-(--dd-border) bg-(--dd-bg) pr-4 pl-10 text-sm font-medium text-slate-900"
          />
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {[
            { id: 'all' as const, label: 'All Pending' },
            { id: 'overdue' as const, label: `Overdue (${analytics.overdueCustomers})` },
            { id: 'recent' as const, label: `Recent (${analytics.pendingWithinTermCount})` },
          ].map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setStatusFilter(tab.id)}
              className={`min-h-[38px] rounded-lg border px-3 py-1.5 text-xs font-semibold transition-colors ${
                statusFilter === tab.id
                  ? 'border-slate-900 bg-slate-900 text-white'
                  : 'border-(--dd-border) bg-white text-slate-600 hover:bg-slate-50'
              }`}
            >
              {tab.label}
            </button>
          ))}

          <select
            aria-label="Sort pending dues"
            value={sortBy}
            onChange={(e) => setSortBy(e.target.value as 'amount' | 'oldest')}
            className="min-h-[38px] rounded-lg border border-(--dd-border) bg-white px-3 py-1.5 text-xs font-semibold text-slate-700"
          >
            <option value="oldest">Oldest First</option>
            <option value="amount">Highest Due First</option>
          </select>
        </div>
      </div>

      {/* List */}
      {pendingCustomers.length === 0 ? (
        <div className="dd-card p-10 text-center">
          <div className="mx-auto grid h-12 w-12 place-items-center rounded-2xl bg-emerald-50 text-emerald-700">
            <CheckCircle2 className="h-6 w-6" />
          </div>
          <h2 className="dd-heading mt-3 text-base font-bold text-slate-900">
            No pending payments in this view
          </h2>
          <p className="mt-1 text-xs text-slate-500">
            {analytics.customersWithDue === 0
              ? 'All customer accounts are settled.'
              : 'Clear filters to view remaining due balances.'}
          </p>
        </div>
      ) : (
        <div className="space-y-3">
          {pendingCustomers.map(({ customer, index, aging }) => {
            const maskedName = maskCustomerName(customer.name, index, privacy.hideCustomerDetails);
            return (
              <div
                key={customer.id}
                className="dd-card flex flex-col justify-between gap-3 p-4 sm:flex-row sm:items-center"
              >
                <button
                  type="button"
                  onClick={() => onSelectCustomer(customer.id)}
                  className="flex min-w-0 flex-1 items-center gap-3.5 text-left"
                >
                  <span
                    aria-hidden="true"
                    className={`grid h-11 w-11 shrink-0 place-items-center rounded-xl text-sm font-bold ${
                      aging.status === 'overdue'
                        ? 'bg-red-50 text-red-700'
                        : 'bg-amber-50 text-amber-800'
                    }`}
                  >
                    {maskCustomerInitial(customer.name, privacy.hideCustomerDetails)}
                  </span>
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <h3 className="truncate text-base font-bold text-slate-900">{maskedName}</h3>
                      <DueStatusBadge status={aging.status} days={aging.daysSinceActivity} />
                    </div>
                    <p className="mt-0.5 truncate text-xs text-slate-500">
                      {maskContactDetails(customer.tag, customer.phone, privacy.hideCustomerDetails)} ·{' '}
                      {aging.daysSinceActivity === 0
                        ? 'Updated today'
                        : `${aging.daysSinceActivity} day${aging.daysSinceActivity === 1 ? '' : 's'} since last activity`}
                    </p>
                  </div>
                </button>

                <div className="flex flex-wrap items-center justify-between gap-2.5 sm:justify-end">
                  <div className="text-left sm:text-right tabular-nums">
                    <p className="text-[11px] font-medium text-slate-500">Due Amount</p>
                    <p
                      className={`text-lg font-bold ${
                        aging.status === 'overdue' ? 'text-red-700' : 'text-slate-900'
                      }`}
                      aria-label={getAccessibleBalanceLabel(customer.balance, 'Due Amount', privacy.maskAmounts)}
                    >
                      {formatMaskedINR(customer.balance, privacy.maskAmounts)}
                    </p>
                  </div>

                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => onQuickAction(customer.id, 'REPAYMENT')}
                      className="min-h-[42px] rounded-xl bg-emerald-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-emerald-700"
                    >
                      Record Payment
                    </button>
                    <button
                      type="button"
                      onClick={() => onQuickAction(customer.id, 'ADD_UDHAAR')}
                      className="min-h-[42px] rounded-xl border border-(--dd-border) bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                    >
                      + Udhaar
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
