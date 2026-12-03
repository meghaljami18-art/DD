import { useMemo, useState } from 'react';
import { ChevronRight, Edit3, Plus, Search, UserPlus, Users } from 'lucide-react';
import type { Customer, LedgerTransaction } from '../../types/ledger';
import { classifyCustomerDueStatus } from '../../utils/analytics';
import {
  formatMaskedINR,
  getAccessibleBalanceLabel,
  getAccessibleCustomerSummary,
  maskContactDetails,
  maskCustomerInitial,
  maskCustomerName,
  type PrivacySettings,
} from '../../utils/privacyMask';
import { DueStatusBadge } from '../ui';

interface CustomersViewProps {
  customers: Customer[];
  transactions: LedgerTransaction[];
  privacy: PrivacySettings;
  loading?: boolean;
  onSelectCustomer: (customerId: string) => void;
  onOpenAddCustomer: () => void;
  onOpenEditCustomer: (customer: Customer) => void;
  onQuickAction: (customerId: string, intent: 'ADD_UDHAAR' | 'REPAYMENT') => void;
}

export function CustomersView({
  customers,
  transactions,
  privacy,
  loading = false,
  onSelectCustomer,
  onOpenAddCustomer,
  onOpenEditCustomer,
  onQuickAction,
}: CustomersViewProps) {
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<'all' | 'pending' | 'overdue' | 'settled'>('all');

  const enriched = useMemo(() => {
    const now = new Date();
    return customers.map((customer, index) => ({
      customer,
      index,
      aging: classifyCustomerDueStatus(customer, transactions, now),
    }));
  }, [customers, transactions]);

  const counts = useMemo(() => {
    let pending = 0;
    let overdue = 0;
    let settled = 0;
    for (const row of enriched) {
      if (row.aging.status === 'overdue') overdue += 1;
      else if (row.aging.status === 'pending') pending += 1;
      else settled += 1;
    }
    return { all: enriched.length, pending: pending + overdue, overdue, settled };
  }, [enriched]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return enriched.filter(({ customer, aging }) => {
      if (filter === 'pending' && customer.balance <= 0) return false;
      if (filter === 'overdue' && aging.status !== 'overdue') return false;
      if (filter === 'settled' && customer.balance > 0) return false;
      if (!q) return true;
      return (
        customer.name.toLowerCase().includes(q) ||
        customer.tag.toLowerCase().includes(q) ||
        customer.phone.toLowerCase().includes(q)
      );
    });
  }, [enriched, filter, search]);

  return (
    <div className="space-y-5">
      {/* Toolbar: Search + Add Customer */}
      <div className="dd-card p-4">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="relative flex-1 sm:max-w-md">
            <Search className="pointer-events-none absolute top-1/2 left-3.5 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <label htmlFor="dd-customers-search" className="sr-only">
              Search customers
            </label>
            <input
              id="dd-customers-search"
              type={privacy.hideCustomerDetails ? 'password' : 'search'}
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={
                privacy.hideCustomerDetails
                  ? 'Search masked in privacy mode'
                  : 'Search customer name, street tag, or phone...'
              }
              className="min-h-[44px] w-full rounded-xl border border-(--dd-border) bg-(--dd-bg) pr-4 pl-10 text-sm font-medium text-slate-900 placeholder:text-slate-400"
            />
          </div>

          <button
            type="button"
            onClick={onOpenAddCustomer}
            className="inline-flex min-h-[44px] items-center justify-center gap-2 whitespace-nowrap rounded-xl bg-slate-900 px-4 py-2 text-sm font-semibold text-white transition-colors hover:bg-slate-800"
          >
            <UserPlus className="h-4 w-4" />
            Add Customer
          </button>
        </div>

        {/* Filter Tabs */}
        <div className="mt-3 flex flex-wrap gap-2" role="tablist" aria-label="Filter customer accounts">
          {[
            { id: 'all' as const, label: `All (${counts.all})` },
            { id: 'pending' as const, label: `Pending (${counts.pending})` },
            { id: 'overdue' as const, label: `Overdue (${counts.overdue})` },
            { id: 'settled' as const, label: `Settled (${counts.settled})` },
          ].map((tab) => (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={filter === tab.id}
              onClick={() => setFilter(tab.id)}
              className={`min-h-[38px] whitespace-nowrap rounded-lg border px-3 py-1.5 text-xs font-semibold transition-colors ${
                filter === tab.id
                  ? 'border-slate-900 bg-slate-900 text-white'
                  : 'border-(--dd-border) bg-white text-slate-600 hover:bg-slate-50'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>
      </div>

      {/* Loading Skeleton State */}
      {loading ? (
        <div className="space-y-3" aria-label="Loading customers">
          {[1, 2, 3].map((n) => (
            <div key={n} className="dd-card animate-pulse p-4">
              <div className="flex items-center justify-between gap-4">
                <div className="flex items-center gap-3">
                  <div className="h-11 w-11 rounded-xl bg-slate-200" />
                  <div className="space-y-2">
                    <div className="h-4 w-36 rounded bg-slate-200" />
                    <div className="h-3 w-24 rounded bg-slate-100" />
                  </div>
                </div>
                <div className="h-5 w-20 rounded bg-slate-200" />
              </div>
            </div>
          ))}
        </div>
      ) : filtered.length === 0 ? (
        <div className="dd-card p-10 text-center">
          <div className="mx-auto grid h-12 w-12 place-items-center rounded-2xl bg-slate-100 text-slate-500">
            <Users className="h-6 w-6" />
          </div>
          <h2 className="dd-heading mt-3 text-base font-bold text-slate-900">
            No customers match this view
          </h2>
          <p className="mt-1 text-xs text-slate-500">
            Clear your search filter or add a new customer to start recording Udhaar.
          </p>
          <div className="mt-4 flex flex-wrap justify-center gap-2">
            {(search || filter !== 'all') && (
              <button
                type="button"
                onClick={() => {
                  setSearch('');
                  setFilter('all');
                }}
                className="min-h-[40px] rounded-xl border border-(--dd-border) bg-white px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
              >
                Reset Filters
              </button>
            )}
            <button
              type="button"
              onClick={onOpenAddCustomer}
              className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl bg-slate-900 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800"
            >
              <Plus className="h-4 w-4" />
              Add Customer
            </button>
          </div>
        </div>
      ) : (
        <div className="space-y-3">
          {filtered.map(({ customer, index, aging }) => {
            const maskedName = maskCustomerName(customer.name, index, privacy.hideCustomerDetails);
            const accessibleSummary = getAccessibleCustomerSummary(customer, index, privacy);
            return (
              <article
                key={customer.id}
                aria-label={accessibleSummary}
                className="dd-card overflow-hidden p-4 transition-shadow hover:shadow-md"
              >
                <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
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
                          : aging.status === 'pending'
                            ? 'bg-amber-50 text-amber-800'
                            : 'bg-emerald-50 text-emerald-700'
                      }`}
                    >
                      {maskCustomerInitial(customer.name, privacy.hideCustomerDetails)}
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <h3 className="truncate text-base font-bold text-slate-900">
                          {maskedName}
                        </h3>
                        <DueStatusBadge status={aging.status} days={aging.daysSinceActivity} />
                      </div>
                      <p className="mt-0.5 truncate text-xs text-slate-500">
                        {maskContactDetails(customer.tag, customer.phone, privacy.hideCustomerDetails)}
                      </p>
                    </div>
                  </button>

                  <div className="flex flex-wrap items-center justify-between gap-2 sm:justify-end">
                    <div className="mr-1 text-left sm:text-right tabular-nums">
                      <p className="text-[11px] font-medium text-slate-500">Balance</p>
                      <p
                        className={`text-lg font-bold ${
                          aging.status === 'overdue'
                            ? 'text-red-700'
                            : customer.balance > 0
                              ? 'text-slate-900'
                              : 'text-emerald-700'
                        }`}
                        aria-label={getAccessibleBalanceLabel(customer.balance, 'Balance', privacy.maskAmounts)}
                      >
                        {formatMaskedINR(customer.balance, privacy.maskAmounts)}
                      </p>
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => onQuickAction(customer.id, 'ADD_UDHAAR')}
                        aria-label={`Add udhaar for ${maskedName}`}
                        className="min-h-[40px] rounded-xl border border-amber-300 bg-amber-50 px-3 py-1.5 text-xs font-semibold text-amber-900 hover:bg-amber-100"
                      >
                        + Udhaar
                      </button>
                      <button
                        type="button"
                        onClick={() => onQuickAction(customer.id, 'REPAYMENT')}
                        aria-label={`Record payment for ${maskedName}`}
                        className="min-h-[40px] rounded-xl border border-emerald-300 bg-emerald-50 px-3 py-1.5 text-xs font-semibold text-emerald-800 hover:bg-emerald-100"
                      >
                        - Paid
                      </button>
                      <button
                        type="button"
                        onClick={() => onOpenEditCustomer(customer)}
                        aria-label={`Edit ${maskedName}`}
                        className="grid min-h-[40px] min-w-[40px] place-items-center rounded-xl border border-(--dd-border) bg-white text-slate-600 hover:bg-slate-50"
                      >
                        <Edit3 className="h-4 w-4" />
                      </button>
                      <button
                        type="button"
                        onClick={() => onSelectCustomer(customer.id)}
                        aria-label={`Open profile for ${maskedName}`}
                        className="grid min-h-[40px] min-w-[40px] place-items-center rounded-xl border border-(--dd-border) bg-white text-slate-600 hover:bg-slate-50"
                      >
                        <ChevronRight className="h-4 w-4" />
                      </button>
                    </div>
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
}
