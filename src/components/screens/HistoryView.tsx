import { useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowDownLeft,
  ArrowUpRight,
  Download,
  History,
  Mic,
  Receipt,
  RotateCcw,
  Search,
} from 'lucide-react';
import type { StorageMode } from '../../App';
import type { BillRecord, Customer, LedgerTransaction } from '../../types/ledger';
import { exportLedgerCsv, formatINR } from '../../utils/ledgerEngine';
import {
  canExportLedger,
  formatMaskedINR,
  maskCustomerName,
  maskTransactionNote,
  maskTranscript,
  type PrivacySettings,
} from '../../utils/privacyMask';

interface HistoryViewProps {
  storageMode: StorageMode;
  customers: Customer[];
  transactions: LedgerTransaction[];
  bills: BillRecord[];
  privacy: PrivacySettings;
  onToggleMaskAmounts: () => void;
  onToggleHideCustomerDetails: () => void;
  onSelectCustomer: (customerId: string) => void;
  onReverseBill?: (billId: string) => Promise<void>;
}

export function HistoryView({
  storageMode,
  customers,
  transactions,
  bills,
  privacy,
  onToggleMaskAmounts,
  onToggleHideCustomerDetails,
  onSelectCustomer,
  onReverseBill,
}: HistoryViewProps) {
  const isPersistentCloud = storageMode === 'postgres' || storageMode === 'firestore';
  const [search, setSearch] = useState('');
  const [typeFilter, setTypeFilter] = useState<'all' | 'udhaar' | 'repayment' | 'reversed'>('all');
  const [sourceFilter, setSourceFilter] = useState<'all' | 'voice' | 'manual'>('all');
  const [activeSubTab, setActiveSubTab] = useState<'ledger' | 'bills'>('ledger');
  const [exportGateOpen, setExportGateOpen] = useState(false);
  const [banner, setBanner] = useState<string | null>(null);
  const [reversingId, setReversingId] = useState<string | null>(null);

  const exportGate = canExportLedger(privacy);

  const filteredTxs = useMemo(() => {
    const q = search.trim().toLowerCase();
    return transactions.filter((tx) => {
      if (typeFilter === 'udhaar' && (tx.type !== 'udhaar' || tx.entryType === 'reversal')) return false;
      if (typeFilter === 'repayment' && (tx.type !== 'repayment' || tx.entryType === 'reversal')) return false;
      if (typeFilter === 'reversed' && tx.entryType !== 'reversal' && tx.billStatus !== 'reversed') return false;
      if (sourceFilter !== 'all' && tx.source !== sourceFilter) return false;
      if (!q) return true;
      return (
        tx.customerName.toLowerCase().includes(q) ||
        tx.note.toLowerCase().includes(q) ||
        (tx.billNo && tx.billNo.toLowerCase().includes(q))
      );
    });
  }, [transactions, typeFilter, sourceFilter, search]);

  const filteredBills = useMemo(() => {
    const q = search.trim().toLowerCase();
    return bills.filter((bill) => {
      if (!q) return true;
      return (
        bill.bill_no.toLowerCase().includes(q) ||
        (bill.customer_name && bill.customer_name.toLowerCase().includes(q)) ||
        bill.items.some((i) => i.item_name.toLowerCase().includes(q))
      );
    });
  }, [bills, search]);

  const showBanner = (msg: string) => {
    setBanner(msg);
    window.setTimeout(() => setBanner(null), 3500);
  };

  const triggerCsvDownload = () => {
    const csv = exportLedgerCsv(customers);
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.setAttribute('download', 'dukaan-dost-khata.csv');
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  const handleExportClick = () => {
    const gate = canExportLedger(privacy);
    if (!gate.allowed) {
      setExportGateOpen(true);
      return;
    }
    setExportGateOpen(false);
    triggerCsvDownload();
    showBanner('Exported customer balances CSV.');
  };

  const handleRevealAndExport = () => {
    if (privacy.maskAmounts) onToggleMaskAmounts();
    if (privacy.hideCustomerDetails) onToggleHideCustomerDetails();
    setExportGateOpen(false);
    triggerCsvDownload();
    showBanner('Details revealed and CSV exported.');
  };

  const handleReverse = async (billId: string, billNo?: string | null) => {
    if (!onReverseBill || reversingId) return;
    setReversingId(billId);
    try {
      await onReverseBill(billId);
      showBanner(
        billNo
          ? `Reversed Bill #${billNo} with compensating stock and ledger entries.`
          : 'Bill reversed cleanly.',
      );
    } catch (err) {
      showBanner(err instanceof Error ? err.message : 'Unable to reverse bill.');
    } finally {
      setReversingId(null);
    }
  };

  return (
    <div className="space-y-5">
      {/* Search, Subtabs & Export Bar */}
      <div className="dd-card p-4">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="relative flex-1 sm:max-w-md">
            <Search className="pointer-events-none absolute top-1/2 left-3.5 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <label htmlFor="dd-history-search" className="sr-only">
              Search transaction history
            </label>
            <input
              id="dd-history-search"
              type={privacy.hideCustomerDetails ? 'password' : 'search'}
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={
                privacy.hideCustomerDetails
                  ? 'Search masked in privacy mode'
                  : 'Search customer, note, or bill number...'
              }
              className="min-h-[42px] w-full rounded-xl border border-(--dd-border) bg-(--dd-bg) pr-4 pl-10 text-sm font-medium text-slate-900"
            />
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {isPersistentCloud && (
              <div className="flex rounded-xl border border-(--dd-border) bg-(--dd-bg) p-1 text-xs font-semibold">
                <button
                  type="button"
                  onClick={() => setActiveSubTab('ledger')}
                  className={`min-h-[34px] rounded-lg px-3 py-1 transition-colors ${
                    activeSubTab === 'ledger' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
                  }`}
                >
                  Ledger ({transactions.length})
                </button>
                <button
                  type="button"
                  onClick={() => setActiveSubTab('bills')}
                  className={`min-h-[34px] rounded-lg px-3 py-1 transition-colors ${
                    activeSubTab === 'bills' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
                  }`}
                >
                  Bills ({bills.length})
                </button>
              </div>
            )}

            <button
              type="button"
              onClick={handleExportClick}
              className="inline-flex min-h-[42px] items-center gap-1.5 rounded-xl border border-(--dd-border) bg-white px-3.5 py-2 text-xs font-semibold text-slate-800 hover:bg-slate-50"
            >
              <Download className="h-4 w-4" />
              Export CSV
            </button>
          </div>
        </div>

        {activeSubTab === 'ledger' && (
          <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap gap-1.5">
              {[
                { id: 'all' as const, label: 'All Types' },
                { id: 'udhaar' as const, label: 'Udhaar' },
                { id: 'repayment' as const, label: 'Repayments' },
                { id: 'reversed' as const, label: 'Reversed' },
              ].map((t) => (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setTypeFilter(t.id)}
                  className={`min-h-[36px] rounded-lg border px-2.5 py-1 text-xs font-semibold transition-colors ${
                    typeFilter === t.id
                      ? 'border-slate-900 bg-slate-900 text-white'
                      : 'border-(--dd-border) bg-white text-slate-600 hover:bg-slate-50'
                  }`}
                >
                  {t.label}
                </button>
              ))}
            </div>

            <div className="flex gap-1.5">
              {[
                { id: 'all' as const, label: 'All Sources' },
                { id: 'voice' as const, label: 'Voice' },
                { id: 'manual' as const, label: 'Manual' },
              ].map((s) => (
                <button
                  key={s.id}
                  type="button"
                  onClick={() => setSourceFilter(s.id)}
                  className={`min-h-[36px] rounded-lg border px-2.5 py-1 text-xs font-semibold transition-colors ${
                    sourceFilter === s.id
                      ? 'border-emerald-700 bg-emerald-50 text-emerald-800'
                      : 'border-(--dd-border) bg-white text-slate-600 hover:bg-slate-50'
                  }`}
                >
                  {s.label}
                </button>
              ))}
            </div>
          </div>
        )}
      </div>

      {/* Explicit CSV Reveal Gate */}
      {exportGateOpen && !exportGate.allowed && (
        <div
          role="alertdialog"
          aria-label="Reveal data before exporting CSV"
          className="dd-card border-amber-300 bg-amber-50 p-4"
        >
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="max-w-xl">
              <p className="flex items-center gap-1.5 text-sm font-bold text-amber-900">
                <AlertTriangle className="h-4 w-4 shrink-0" />
                Explicit reveal required before exporting CSV
              </p>
              <p className="mt-1 text-xs text-amber-800">{exportGate.reason}</p>
            </div>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={handleRevealAndExport}
                className="min-h-[38px] rounded-xl bg-slate-900 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-slate-800"
              >
                Reveal &amp; Export CSV
              </button>
              <button
                type="button"
                onClick={() => setExportGateOpen(false)}
                className="min-h-[38px] rounded-xl border border-(--dd-border) bg-white px-3.5 py-1.5 text-xs font-semibold text-slate-700"
              >
                Cancel
              </button>
            </div>
          </div>
        </div>
      )}

      {banner && (
        <div
          role="status"
          className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-xs font-semibold text-emerald-800"
        >
          {banner}
        </div>
      )}

      {/* Ledger Entries Feed */}
      {activeSubTab === 'ledger' ? (
        filteredTxs.length === 0 ? (
          <div className="dd-card p-10 text-center">
            <div className="mx-auto grid h-12 w-12 place-items-center rounded-2xl bg-slate-100 text-slate-500">
              <History className="h-6 w-6" />
            </div>
            <h2 className="dd-heading mt-3 text-base font-bold text-slate-900">
              No matching transactions
            </h2>
            <p className="mt-1 text-xs text-slate-500">
              Adjust your filters or record a new transaction from Voice Assistant.
            </p>
          </div>
        ) : (
          <div className="dd-card-elevated divide-y divide-(--dd-border) overflow-hidden">
            {filteredTxs.map((tx) => {
              const custIdx = Math.max(0, customers.findIndex((c) => c.id === tx.customerId));
              const isRepay = tx.type === 'repayment';
              const maskedName = maskCustomerName(tx.customerName, custIdx, privacy.hideCustomerDetails);
              const maskedTranscript = maskTranscript(tx.transcript, privacy);
              const dt = new Date(tx.timestamp);
              const dateLabel = Number.isNaN(dt.getTime())
                ? tx.timestamp
                : dt.toLocaleString('en-IN', {
                    day: 'numeric',
                    month: 'short',
                    year: 'numeric',
                    hour: '2-digit',
                    minute: '2-digit',
                  });

              return (
                <div
                  key={tx.id}
                  className="flex flex-col justify-between gap-3 p-4 sm:flex-row sm:items-center"
                >
                  <div className="flex min-w-0 flex-1 items-start gap-3">
                    <span
                      className={`mt-0.5 grid h-9 w-9 shrink-0 place-items-center rounded-xl ${
                        tx.entryType === 'reversal'
                          ? 'bg-red-50 text-red-700'
                          : isRepay
                            ? 'bg-emerald-50 text-emerald-700'
                            : 'bg-amber-50 text-amber-700'
                      }`}
                    >
                      {tx.entryType === 'reversal' ? (
                        <RotateCcw className="h-4 w-4" />
                      ) : isRepay ? (
                        <ArrowDownLeft className="h-4 w-4" />
                      ) : (
                        <ArrowUpRight className="h-4 w-4" />
                      )}
                    </span>
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          onClick={() => onSelectCustomer(tx.customerId)}
                          className="text-sm font-bold text-slate-900 hover:underline"
                        >
                          {maskedName}
                        </button>
                        <span className="inline-flex items-center gap-1 rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-semibold uppercase text-slate-600">
                          {tx.source === 'voice' && <Mic className="h-2.5 w-2.5" />}
                          {tx.source}
                        </span>
                        {tx.billNo && (
                          <span className="rounded border border-(--dd-border) bg-(--dd-bg) px-1.5 py-0.5 text-[10px] font-semibold text-slate-700">
                            Bill #{tx.billNo}
                          </span>
                        )}
                        {(tx.billStatus === 'reversed' || tx.entryType === 'reversal') && (
                          <span className="rounded bg-red-50 px-1.5 py-0.5 text-[10px] font-semibold uppercase text-red-700">
                            Reversed
                          </span>
                        )}
                      </div>
                      <p className="mt-0.5 text-xs font-medium text-slate-700">
                        {maskTransactionNote(tx.note, privacy.hideCustomerDetails)}
                      </p>
                      <p className="mt-0.5 text-[11px] text-slate-400">{dateLabel}</p>
                      {maskedTranscript && (
                        <p className="mt-1 text-[11px] italic text-slate-500">{maskedTranscript}</p>
                      )}
                    </div>
                  </div>

                  <div className="flex items-center justify-between gap-3 sm:justify-end tabular-nums">
                    {isPersistentCloud &&
                      tx.billId &&
                      tx.billStatus === 'active' &&
                      tx.entryType !== 'reversal' &&
                      onReverseBill && (
                        <button
                          type="button"
                          disabled={reversingId === tx.billId}
                          onClick={() => handleReverse(tx.billId!, tx.billNo)}
                          className="inline-flex min-h-[36px] items-center gap-1 rounded-lg border border-red-200 bg-red-50 px-2.5 py-1 text-xs font-semibold text-red-700 hover:bg-red-100 disabled:opacity-50"
                        >
                          <RotateCcw className="h-3 w-3" />
                          {reversingId === tx.billId ? 'Reversing...' : 'Reverse Bill'}
                        </button>
                      )}
                    <div className="text-right">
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
                  </div>
                </div>
              );
            })}
          </div>
        )
      ) : filteredBills.length === 0 ? (
        <div className="dd-card p-10 text-center">
          <div className="mx-auto grid h-12 w-12 place-items-center rounded-2xl bg-slate-100 text-slate-500">
            <Receipt className="h-6 w-6" />
          </div>
          <h2 className="dd-heading mt-3 text-base font-bold text-slate-900">
            No itemized bills recorded yet
          </h2>
          <p className="mt-1 text-xs text-slate-500">
            Create an itemized bill in Voice Assistant to see line items, payment splits, and reversal options.
          </p>
        </div>
      ) : (
        <div className="dd-card-elevated divide-y divide-(--dd-border) overflow-hidden">
          {filteredBills.map((bill) => {
            const displayCustomer = bill.customer_name
              ? privacy.hideCustomerDetails
                ? 'Customer ••••'
                : bill.customer_name
              : 'Walk-in Customer';
            return (
              <div
                key={bill.id}
                className="flex flex-col justify-between gap-3 p-4 sm:flex-row sm:items-center"
              >
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="rounded-md bg-slate-900 px-2 py-0.5 text-[11px] font-bold text-white">
                      Bill #{bill.bill_no}
                    </span>
                    <span className="text-sm font-bold text-slate-900">{displayCustomer}</span>
                    <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-semibold uppercase text-slate-600">
                      {bill.payment_mode}
                    </span>
                    {bill.status === 'reversed' && (
                      <span className="rounded bg-red-50 px-1.5 py-0.5 text-[10px] font-semibold uppercase text-red-700">
                        Reversed
                      </span>
                    )}
                  </div>
                  {bill.items.length > 0 && (
                    <p className="mt-1 text-xs text-slate-600">
                      {bill.items
                        .map(
                          (it) =>
                            `${it.item_name} (${it.qty.replace(/(\.\d*?[1-9])0+$/, '$1').replace(/\.0+$/, '')} ${it.unit})`,
                        )
                        .join(', ')}
                    </p>
                  )}
                </div>

                <div className="flex items-center justify-between gap-3 sm:justify-end tabular-nums">
                  {bill.status === 'active' && onReverseBill && (
                    <button
                      type="button"
                      disabled={reversingId === bill.id}
                      onClick={() => handleReverse(bill.id, bill.bill_no)}
                      className="inline-flex min-h-[36px] items-center gap-1 rounded-lg border border-red-200 bg-red-50 px-2.5 py-1 text-xs font-semibold text-red-700 hover:bg-red-100 disabled:opacity-50"
                    >
                      <RotateCcw className="h-3 w-3" />
                      {reversingId === bill.id ? 'Reversing...' : 'Reverse Bill'}
                    </button>
                  )}
                  <span className="text-base font-bold text-slate-900">
                    {formatMaskedINR(Number(bill.total), privacy.maskAmounts)}
                  </span>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
