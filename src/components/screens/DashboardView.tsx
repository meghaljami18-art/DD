import {
  AlertCircle,
  ArrowDownLeft,
  ArrowRight,
  ArrowUpRight,
  CheckCircle2,
  Clock,
  Cloud,
  Mic,
  Package,
  TrendingUp,
  UserPlus,
  Users,
} from 'lucide-react';
import type { StorageMode } from '../../App';
import type { CatalogItem, Customer, LedgerTransaction } from '../../types/ledger';
import type { AppTab } from '../../types/navigation';
import {
  classifyCustomerDueStatus,
  computeDashboardAnalytics,
} from '../../utils/analytics';
import { parseQtyMilli } from '../../utils/decimal';
import { formatINR } from '../../utils/ledgerEngine';
import {
  formatMaskedINR,
  getAccessibleBalanceLabel,
  maskContactDetails,
  maskCustomerInitial,
  maskCustomerName,
  maskTransactionNote,
  type PrivacySettings,
} from '../../utils/privacyMask';
import { DueStatusBadge, RollingNumber } from '../ui';

interface DashboardViewProps {
  storageMode: StorageMode;
  customers: Customer[];
  catalogItems: CatalogItem[];
  transactions: LedgerTransaction[];
  privacy: PrivacySettings;
  onNavigateTab: (tab: AppTab) => void;
  onSelectCustomer: (customerId: string) => void;
  onOpenAddCustomer: () => void;
  onQuickRepay: (customerId: string) => void;
  onOpenAuth: () => void;
}

export function DashboardView({
  storageMode,
  customers,
  catalogItems,
  transactions,
  privacy,
  onNavigateTab,
  onSelectCustomer,
  onOpenAddCustomer,
  onQuickRepay,
  onOpenAuth,
}: DashboardViewProps) {
  const analytics = computeDashboardAnalytics(customers, transactions);
  const isPersistentCloud = storageMode === 'postgres' || storageMode === 'firestore';

  const pendingPreview = customers
    .filter((c) => c.balance > 0)
    .sort((a, b) => b.balance - a.balance)
    .slice(0, 4);

  const recentTxs = transactions.slice(0, 5);
  const maxTrendVal = Math.max(
    100,
    ...analytics.trendSeries.map((pt) => Math.max(pt.udhaar, pt.collected)),
  );

  return (
    <div className="space-y-6">
      {/* Cloud Sync Invite Banner when in Local Demo */}
      {storageMode === 'local' && (
        <div className="dd-card flex flex-wrap items-center justify-between gap-3 bg-white p-4">
          <div className="flex items-start gap-3">
            <div className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-amber-50 text-amber-700">
              <Cloud className="h-4.5 w-4.5" />
            </div>
            <div>
              <p className="text-sm font-semibold text-slate-900">
                Using local browser ledger
              </p>
              <p className="text-xs text-slate-600">
                Sign in with Google or email to sync customers, inventory stock, and atomic bill reversals to the cloud.
              </p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={onOpenAuth}
              className="inline-flex min-h-[40px] items-center gap-1.5 whitespace-nowrap rounded-xl bg-slate-900 px-3.5 py-2 text-xs font-semibold text-white transition-colors hover:bg-slate-800"
            >
              Sign In &amp; Sync
            </button>
            <button
              type="button"
              onClick={() => onNavigateTab('voice')}
              className="inline-flex min-h-[40px] items-center gap-1.5 whitespace-nowrap rounded-xl border border-(--dd-border) bg-white px-3.5 py-2 text-xs font-semibold text-slate-800 hover:bg-slate-50"
            >
              <Mic className="h-3.5 w-3.5 text-emerald-600" />
              Try Voice Entry
            </button>
          </div>
        </div>
      )}

      {/* 4 Primary KPI Cards */}
      <section aria-label="Key store metrics" className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <div className="dd-card-elevated p-5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-semibold text-slate-500">Total Outstanding Udhaar</span>
            <span className="rounded-md bg-amber-50 px-2 py-0.5 text-[11px] font-semibold text-amber-800">
              {analytics.customersWithDue} due
            </span>
          </div>
          <p
            className="dd-heading mt-2 text-2xl font-bold text-slate-900 tabular-nums sm:text-3xl"
            aria-label={getAccessibleBalanceLabel(
              analytics.totalOutstanding,
              'Total Outstanding Udhaar',
              privacy.maskAmounts,
            )}
          >
            {privacy.maskAmounts ? (
              '₹ •••••'
            ) : (
              <RollingNumber value={formatINR(analytics.totalOutstanding)} />
            )}
          </p>
          <p className="mt-1.5 text-xs text-slate-500">
            {analytics.overdueCustomers > 0
              ? `${analytics.overdueCustomers} account${analytics.overdueCustomers === 1 ? '' : 's'} overdue (7+ days)`
              : 'All pending balances within 7 days'}
          </p>
        </div>

        <div className="dd-card-elevated p-5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-semibold text-slate-500">Total Collected</span>
            <span className="inline-flex items-center gap-1 rounded-md bg-emerald-50 px-2 py-0.5 text-[11px] font-semibold text-emerald-700">
              <CheckCircle2 className="h-3 w-3" />
              Received
            </span>
          </div>
          <p
            className="dd-heading mt-2 text-2xl font-bold text-emerald-700 tabular-nums sm:text-3xl"
            aria-label={getAccessibleBalanceLabel(
              analytics.totalCollected,
              'Total Collected',
              privacy.maskAmounts,
            )}
          >
            {privacy.maskAmounts ? (
              '₹ •••••'
            ) : (
              <RollingNumber value={formatINR(analytics.totalCollected)} />
            )}
          </p>
          <p className="mt-1.5 text-xs text-slate-500">
            Across recorded cash &amp; UPI repayments
          </p>
        </div>

        <div className="dd-card-elevated p-5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-semibold text-slate-500">Total Customers</span>
            <Users className="h-4 w-4 text-slate-400" />
          </div>
          <p className="dd-heading mt-2 text-2xl font-bold text-slate-900 tabular-nums sm:text-3xl">
            {analytics.totalCustomers}
          </p>
          <p className="mt-1.5 text-xs text-slate-500">
            {analytics.settledCustomers} settled · {analytics.customersWithDue} with balance
          </p>
        </div>

        <div className="dd-card-elevated p-5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-semibold text-slate-500">Today&apos;s Transactions</span>
            <Clock className="h-4 w-4 text-slate-400" />
          </div>
          <p className="dd-heading mt-2 text-2xl font-bold text-slate-900 tabular-nums sm:text-3xl">
            {analytics.todayTxCount}
          </p>
          <p className="mt-1.5 text-xs text-slate-500 tabular-nums">
            {analytics.todayTxCount === 0
              ? 'No entries recorded today yet'
              : `Udhaar ${formatMaskedINR(analytics.todayUdhaar, privacy.maskAmounts)} · Paid ${formatMaskedINR(analytics.todayCollected, privacy.maskAmounts)}`}
          </p>
        </div>
      </section>

      {/* Quick Action Strip */}
      <section className="grid gap-3 sm:grid-cols-3">
        <button
          type="button"
          onClick={() => onNavigateTab('voice')}
          className="dd-card flex min-h-[56px] items-center justify-between gap-3 bg-slate-900 px-4 py-3 text-left text-white transition-colors hover:bg-slate-800"
        >
          <div className="flex items-center gap-3">
            <div className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-emerald-500 text-slate-950">
              <Mic className="h-4.5 w-4.5" />
            </div>
            <div>
              <p className="text-sm font-semibold">Record by Voice</p>
              <p className="text-[11px] text-slate-300">Telugu, Hindi, English, Tenglish</p>
            </div>
          </div>
          <ArrowRight className="h-4 w-4 shrink-0 text-slate-300" />
        </button>

        <button
          type="button"
          onClick={onOpenAddCustomer}
          className="dd-card flex min-h-[56px] items-center justify-between gap-3 px-4 py-3 text-left transition-colors hover:bg-slate-50"
        >
          <div className="flex items-center gap-3">
            <div className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-slate-100 text-slate-800">
              <UserPlus className="h-4.5 w-4.5" />
            </div>
            <div>
              <p className="text-sm font-semibold text-slate-900">Add Customer</p>
              <p className="text-[11px] text-slate-500">Create new khata account</p>
            </div>
          </div>
          <ArrowRight className="h-4 w-4 shrink-0 text-slate-400" />
        </button>

        <button
          type="button"
          onClick={() => onNavigateTab('pending')}
          className="dd-card flex min-h-[56px] items-center justify-between gap-3 px-4 py-3 text-left transition-colors hover:bg-slate-50"
        >
          <div className="flex items-center gap-3">
            <div className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-amber-50 text-amber-700">
              <Clock className="h-4.5 w-4.5" />
            </div>
            <div>
              <p className="text-sm font-semibold text-slate-900">Collect Pending</p>
              <p className="text-[11px] text-slate-500">
                {analytics.customersWithDue} customer{analytics.customersWithDue === 1 ? '' : 's'} with due
              </p>
            </div>
          </div>
          <ArrowRight className="h-4 w-4 shrink-0 text-slate-400" />
        </button>
      </section>

      {/* Financial Trend Chart & Pending Payment Summary */}
      <section className="grid gap-5 lg:grid-cols-[1.3fr_0.9fr]">
        {/* Real-Data Udhaar vs Collected Trend Chart */}
        <div className="dd-card-elevated min-w-0 overflow-hidden p-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="dd-heading flex items-center gap-2 text-base font-bold text-slate-900">
                <TrendingUp className="h-4 w-4 text-emerald-600" />
                Udhaar vs. Collections Trend
              </h2>
              <p className="text-xs text-slate-500">
                Computed from ledger timestamps · {analytics.trendWindowLabel}
              </p>
            </div>
            <div className="flex items-center gap-3 text-xs font-medium text-slate-600">
              <span className="inline-flex items-center gap-1.5">
                <span className="h-2.5 w-2.5 rounded-sm bg-amber-500" />
                Udhaar
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="h-2.5 w-2.5 rounded-sm bg-emerald-600" />
                Collected
              </span>
            </div>
          </div>

          {analytics.trendSeries.length === 0 ? (
            <div className="mt-6 rounded-xl border border-dashed border-(--dd-border) bg-(--dd-bg) p-8 text-center">
              <p className="text-sm font-semibold text-slate-700">No ledger activity to chart yet</p>
              <p className="mt-1 text-xs text-slate-500">
                Confirm a voice or manual transaction to view real daily cashflow bars.
              </p>
            </div>
          ) : (
            <div className="mt-5">
              <div
                className="grid items-end gap-1.5 sm:gap-3"
                style={{
                  gridTemplateColumns: `repeat(${analytics.trendSeries.length}, minmax(0, 1fr))`,
                }}
              >
                {analytics.trendSeries.map((pt) => {
                  const udhaarHeight = pt.udhaar > 0 ? Math.max(10, Math.round((pt.udhaar / maxTrendVal) * 120)) : 3;
                  const collectedHeight =
                    pt.collected > 0 ? Math.max(10, Math.round((pt.collected / maxTrendVal) * 120)) : 3;
                  return (
                    <div key={pt.dateKey} className="flex min-w-0 flex-col items-center">
                      <div className="flex h-[130px] w-full items-end justify-center gap-1">
                        <div
                          title={`Udhaar: ${formatMaskedINR(pt.udhaar, privacy.maskAmounts)}`}
                          className={`w-2.5 rounded-t-md transition-all sm:w-4 ${
                            pt.udhaar > 0 ? 'bg-amber-500' : 'bg-slate-200'
                          }`}
                          style={{ height: `${udhaarHeight}px` }}
                        />
                        <div
                          title={`Collected: ${formatMaskedINR(pt.collected, privacy.maskAmounts)}`}
                          className={`w-2.5 rounded-t-md transition-all sm:w-4 ${
                            pt.collected > 0 ? 'bg-emerald-600' : 'bg-slate-200'
                          }`}
                          style={{ height: `${collectedHeight}px` }}
                        />
                      </div>
                      <span className="mt-2 max-w-full truncate text-[10px] font-medium text-slate-600 sm:text-[11px]">
                        {pt.label}
                      </span>
                      <span className="text-[10px] text-slate-400 tabular-nums">
                        {pt.count} tx
                      </span>
                    </div>
                  );
                })}
              </div>

              <div className="mt-4 grid grid-cols-2 gap-3 border-t border-(--dd-border) pt-3 text-xs">
                <div>
                  <span className="text-slate-500">Total Credit Recorded</span>
                  <p className="mt-0.5 font-bold text-slate-900 tabular-nums">
                    {formatMaskedINR(analytics.totalCreditIssued, privacy.maskAmounts)}
                  </p>
                </div>
                <div className="text-right">
                  <span className="text-slate-500">Voice vs. Manual Entries</span>
                  <p className="mt-0.5 font-bold text-slate-900 tabular-nums">
                    {analytics.voiceTxCount} voice · {analytics.manualTxCount} manual
                  </p>
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Pending Payment Summary */}
        <div className="dd-card-elevated flex min-w-0 flex-col justify-between overflow-hidden p-5">
          <div>
            <div className="flex items-center justify-between gap-2">
              <h2 className="dd-heading text-base font-bold text-slate-900">
                Pending Payment Summary
              </h2>
              <button
                type="button"
                onClick={() => onNavigateTab('pending')}
                className="shrink-0 text-xs font-semibold text-emerald-700 hover:text-emerald-800"
              >
                View all
              </button>
            </div>

            <div className="mt-3 grid grid-cols-2 gap-2.5">
              <div className="min-w-0 rounded-xl border border-red-200 bg-red-50/70 p-3">
                <p className="flex items-center gap-1 text-[11px] font-semibold text-red-700">
                  <AlertCircle className="h-3.5 w-3.5 shrink-0" />
                  <span className="truncate">Overdue (7d+)</span>
                </p>
                <p className="mt-1 truncate text-base font-bold text-red-800 tabular-nums">
                  {formatMaskedINR(analytics.overdueAmount, privacy.maskAmounts)}
                </p>
                <p className="text-[11px] text-red-600">{analytics.overdueCustomers} accounts</p>
              </div>
              <div className="min-w-0 rounded-xl border border-amber-200 bg-amber-50/70 p-3">
                <p className="flex items-center gap-1 text-[11px] font-semibold text-amber-800">
                  <Clock className="h-3.5 w-3.5 shrink-0" />
                  <span className="truncate">Within 7 Days</span>
                </p>
                <p className="mt-1 truncate text-base font-bold text-amber-900 tabular-nums">
                  {formatMaskedINR(analytics.pendingWithinTermAmount, privacy.maskAmounts)}
                </p>
                <p className="text-[11px] text-amber-700">{analytics.pendingWithinTermCount} accounts</p>
              </div>
            </div>

            <div className="mt-4 space-y-2">
              {pendingPreview.length === 0 ? (
                <div className="rounded-xl border border-emerald-200 bg-emerald-50/60 p-4 text-center text-xs font-medium text-emerald-800">
                  All customer accounts are currently settled.
                </div>
              ) : (
                pendingPreview.map((customer) => {
                  const realIndex = Math.max(0, customers.findIndex((c) => c.id === customer.id));
                  const aging = classifyCustomerDueStatus(customer, transactions);
                  return (
                    <div
                      key={customer.id}
                      className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-(--dd-border) bg-(--dd-bg)/50 px-3 py-2.5 sm:flex-nowrap"
                    >
                      <button
                        type="button"
                        onClick={() => onSelectCustomer(customer.id)}
                        className="min-w-0 flex-1 text-left"
                      >
                        <div className="flex items-center gap-1.5">
                          <span className="truncate text-sm font-semibold text-slate-900">
                            {maskCustomerName(customer.name, realIndex, privacy.hideCustomerDetails)}
                          </span>
                          <DueStatusBadge status={aging.status} days={aging.daysSinceActivity} />
                        </div>
                        <p className="truncate text-[11px] text-slate-500">
                          {maskContactDetails(customer.tag, customer.phone, privacy.hideCustomerDetails)}
                        </p>
                      </button>
                      <div className="flex shrink-0 items-center gap-2">
                        <span className="text-sm font-bold text-slate-900 tabular-nums">
                          {formatMaskedINR(customer.balance, privacy.maskAmounts)}
                        </span>
                        <button
                          type="button"
                          onClick={() => onQuickRepay(customer.id)}
                          className="min-h-[34px] rounded-lg bg-emerald-600 px-2.5 py-1 text-xs font-semibold text-white hover:bg-emerald-700"
                        >
                          Collect
                        </button>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </div>
        </div>
      </section>

      {/* Recent Activity & Cloud Inventory */}
      <section className="grid gap-5 lg:grid-cols-[1.2fr_0.8fr]">
        <div className="dd-card-elevated min-w-0 overflow-hidden p-5">
          <div className="flex items-center justify-between gap-2">
            <div>
              <h2 className="dd-heading text-base font-bold text-slate-900">Recent Activity</h2>
              <p className="text-xs text-slate-500">Latest confirmed ledger updates</p>
            </div>
            <button
              type="button"
              onClick={() => onNavigateTab('history')}
              className="text-xs font-semibold text-emerald-700 hover:text-emerald-800"
            >
              Full history
            </button>
          </div>

          {recentTxs.length === 0 ? (
            <div className="mt-4 rounded-xl border border-dashed border-(--dd-border) bg-(--dd-bg) p-6 text-center text-xs text-slate-500">
              No transactions recorded yet.
            </div>
          ) : (
            <ul className="mt-4 divide-y divide-(--dd-border)">
              {recentTxs.map((tx) => {
                const custIdx = Math.max(0, customers.findIndex((c) => c.id === tx.customerId));
                const isRepay = tx.type === 'repayment';
                return (
                  <li key={tx.id} className="flex items-center justify-between gap-3 py-3 first:pt-0 last:pb-0">
                    <button
                      type="button"
                      onClick={() => onSelectCustomer(tx.customerId)}
                      className="flex min-w-0 flex-1 items-center gap-3 text-left"
                    >
                      <span
                        className={`grid h-9 w-9 shrink-0 place-items-center rounded-xl ${
                          isRepay ? 'bg-emerald-50 text-emerald-700' : 'bg-amber-50 text-amber-700'
                        }`}
                      >
                        {isRepay ? (
                          <ArrowDownLeft className="h-4 w-4" />
                        ) : (
                          <ArrowUpRight className="h-4 w-4" />
                        )}
                      </span>
                      <div className="min-w-0">
                        <p className="truncate text-sm font-semibold text-slate-900">
                          {maskCustomerName(tx.customerName, custIdx, privacy.hideCustomerDetails)}
                        </p>
                        <p className="truncate text-xs text-slate-500">
                          {maskTransactionNote(tx.note, privacy.hideCustomerDetails)} ·{' '}
                          {tx.source === 'voice' ? 'Voice' : 'Manual'}
                        </p>
                      </div>
                    </button>
                    <div className="shrink-0 text-right tabular-nums">
                      <p
                        className={`text-sm font-bold ${
                          isRepay ? 'text-emerald-700' : 'text-slate-900'
                        }`}
                      >
                        {privacy.maskAmounts
                          ? isRepay
                            ? '-₹ •••••'
                            : '+₹ •••••'
                          : `${isRepay ? '-' : '+'}${formatINR(tx.amount)}`}
                      </p>
                      <p className="text-[11px] text-slate-500">
                        Bal: {formatMaskedINR(tx.balanceAfter, privacy.maskAmounts)}
                      </p>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        {/* Live Stock Preview Card */}
        <div className="dd-card-elevated min-w-0 overflow-hidden p-5">
          <div className="flex items-center justify-between gap-2">
            <h2 className="dd-heading flex items-center gap-2 text-base font-bold text-slate-900">
              <Package className="h-4 w-4 text-slate-600" />
              Inventory Watch
            </h2>
            <span className="text-xs font-medium text-slate-500">
              {isPersistentCloud ? `${catalogItems.length} active SKUs` : 'Cloud stock'}
            </span>
          </div>

          {isPersistentCloud && catalogItems.length > 0 ? (
            <div className="mt-4 space-y-2.5">
              {catalogItems.slice(0, 5).map((item) => {
                const stockMilli = parseQtyMilli(item.stock_qty) ?? 0n;
                const lowMilli = parseQtyMilli(item.low_stock_at) ?? 0n;
                const isLow = stockMilli <= lowMilli;
                const cleanQty = item.stock_qty.replace(/(\.\d*?[1-9])0+$/, '$1').replace(/\.0+$/, '');
                const numericPrice = item.price !== null ? Number(item.price) : null;
                return (
                  <div
                    key={item.id}
                    className="flex items-center justify-between gap-2 rounded-xl border border-(--dd-border) bg-(--dd-bg)/50 px-3 py-2.5 text-xs"
                  >
                    <div>
                      <p className="font-semibold text-slate-900">{item.name}</p>
                      <p className="text-slate-500 tabular-nums">
                        {numericPrice !== null
                          ? `${formatMaskedINR(numericPrice, privacy.maskAmounts)} / ${item.unit}`
                          : 'Price unset'}
                      </p>
                    </div>
                    <div className="text-right">
                      <span
                        className={`inline-block rounded-md px-2 py-0.5 text-[11px] font-semibold tabular-nums ${
                          isLow ? 'bg-red-50 text-red-700' : 'bg-emerald-50 text-emerald-700'
                        }`}
                      >
                        {cleanQty} {item.unit}
                      </span>
                    </div>
                  </div>
                );
              })}
            </div>
          ) : (
            <div className="mt-4 rounded-xl border border-dashed border-(--dd-border) bg-(--dd-bg) p-6 text-center">
              <p className="text-xs font-medium text-slate-600">
                Sign in for Cloud Sync to track live rice, dal, oil, and milk stock levels with atomic bill deductions.
              </p>
              <button
                type="button"
                onClick={onOpenAuth}
                className="mt-3 inline-flex min-h-[38px] items-center rounded-xl border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-800 hover:bg-slate-50"
              >
                Enable Cloud Inventory
              </button>
            </div>
          )}
        </div>
      </section>
    </div>
  );
}
