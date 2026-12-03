import { useState } from 'react';
import {
  ArrowDownLeft,
  ArrowLeft,
  ArrowUpRight,
  Edit3,
  MapPin,
  Phone,
  RotateCcw,
} from 'lucide-react';
import type { StorageMode } from '../../App';
import type { Customer, LedgerTransaction } from '../../types/ledger';
import { classifyCustomerDueStatus } from '../../utils/analytics';
import { formatINR } from '../../utils/ledgerEngine';
import {
  formatMaskedINR,
  getAccessibleBalanceLabel,
  maskContactDetails,
  maskCustomerInitial,
  maskCustomerName,
  maskTransactionNote,
  maskTranscript,
  type PrivacySettings,
} from '../../utils/privacyMask';
import { DueStatusBadge } from '../ui';

interface CustomerDetailsViewProps {
  storageMode: StorageMode;
  customer: Customer;
  customerIndex: number;
  transactions: LedgerTransaction[];
  privacy: PrivacySettings;
  onBack: () => void;
  onEditCustomer: (customer: Customer) => void;
  onQuickAction: (customerId: string, intent: 'ADD_UDHAAR' | 'REPAYMENT') => void;
  onReverseBill?: (billId: string) => Promise<void>;
}

export function CustomerDetailsView({
  storageMode,
  customer,
  customerIndex,
  transactions,
  privacy,
  onBack,
  onEditCustomer,
  onQuickAction,
  onReverseBill,
}: CustomerDetailsViewProps) {
  const [reversingId, setReversingId] = useState<string | null>(null);
  const [actionMsg, setActionMsg] = useState<string | null>(null);

  const isPersistentCloud = storageMode === 'postgres' || storageMode === 'firestore';
  const aging = classifyCustomerDueStatus(customer, transactions);
  const maskedName = maskCustomerName(customer.name, customerIndex, privacy.hideCustomerDetails);
  const custTxs = transactions.filter((t) => t.customerId === customer.id);

  let totalUdhaar = 0;
  let totalRepaid = 0;
  for (const tx of custTxs) {
    if (tx.entryType === 'reversal') continue;
    if (tx.type === 'udhaar') totalUdhaar += tx.amount;
    else totalRepaid += tx.amount;
  }

  const handleReverse = async (billId: string, billNo?: string | null) => {
    if (!onReverseBill || reversingId) return;
    setReversingId(billId);
    setActionMsg(null);
    try {
      await onReverseBill(billId);
      setActionMsg(
        billNo ? `Reversed Bill #${billNo} and updated balance.` : 'Bill reversed cleanly.',
      );
    } catch (err) {
      setActionMsg(err instanceof Error ? err.message : 'Unable to reverse bill.');
    } finally {
      setReversingId(null);
    }
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <button
          type="button"
          onClick={onBack}
          className="inline-flex min-h-[42px] items-center gap-2 rounded-xl border border-(--dd-border) bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
        >
          <ArrowLeft className="h-4 w-4" />
          Back to Customers
        </button>

        <button
          type="button"
          onClick={() => onEditCustomer(customer)}
          className="inline-flex min-h-[42px] items-center gap-2 rounded-xl border border-(--dd-border) bg-white px-3.5 py-2 text-xs font-semibold text-slate-800 hover:bg-slate-50"
        >
          <Edit3 className="h-4 w-4" />
          Edit Profile
        </button>
      </div>

      {/* Customer Profile & Balance Card */}
      <div className="dd-card-elevated p-5 sm:p-6">
        <div className="flex flex-col justify-between gap-5 sm:flex-row sm:items-center">
          <div className="flex items-start gap-4">
            <span
              aria-hidden="true"
              className={`grid h-14 w-14 shrink-0 place-items-center rounded-2xl text-xl font-bold ${
                aging.status === 'overdue'
                  ? 'bg-red-50 text-red-700'
                  : aging.status === 'pending'
                    ? 'bg-amber-50 text-amber-800'
                    : 'bg-emerald-50 text-emerald-700'
              }`}
            >
              {maskCustomerInitial(customer.name, privacy.hideCustomerDetails)}
            </span>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="dd-heading text-xl font-bold text-slate-900 sm:text-2xl">
                  {maskedName}
                </h2>
                <DueStatusBadge status={aging.status} days={aging.daysSinceActivity} />
              </div>

              <div className="mt-1.5 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-600">
                <span className="inline-flex items-center gap-1">
                  <MapPin className="h-3.5 w-3.5 text-slate-400" />
                  {privacy.hideCustomerDetails ? 'Location hidden' : customer.tag}
                </span>
                {customer.phone && (
                  <span className="inline-flex items-center gap-1">
                    <Phone className="h-3.5 w-3.5 text-slate-400" />
                    {privacy.hideCustomerDetails
                      ? maskContactDetails(customer.tag, customer.phone, true)
                      : customer.phone}
                  </span>
                )}
              </div>
            </div>
          </div>

          <div className="rounded-2xl border border-(--dd-border) bg-(--dd-bg) px-5 py-3.5 text-left sm:text-right tabular-nums">
            <p className="text-xs font-medium text-slate-500">Current Pending Due</p>
            <p
              className={`dd-heading mt-0.5 text-3xl font-bold ${
                aging.status === 'overdue'
                  ? 'text-red-700'
                  : customer.balance > 0
                    ? 'text-slate-900'
                    : 'text-emerald-700'
              }`}
              aria-label={getAccessibleBalanceLabel(customer.balance, 'Current Pending Due', privacy.maskAmounts)}
            >
              {formatMaskedINR(customer.balance, privacy.maskAmounts)}
            </p>
          </div>
        </div>

        {/* Summary Strip & Action Buttons */}
        <div className="mt-5 grid gap-3 border-t border-(--dd-border) pt-5 sm:grid-cols-2 lg:grid-cols-4">
          <div className="rounded-xl bg-(--dd-bg) px-3.5 py-2.5 tabular-nums">
            <p className="text-[11px] font-medium text-slate-500">Total Credit Given</p>
            <p className="text-sm font-bold text-slate-900">
              {formatMaskedINR(totalUdhaar, privacy.maskAmounts)}
            </p>
          </div>
          <div className="rounded-xl bg-(--dd-bg) px-3.5 py-2.5 tabular-nums">
            <p className="text-[11px] font-medium text-slate-500">Total Repaid</p>
            <p className="text-sm font-bold text-emerald-700">
              {formatMaskedINR(totalRepaid, privacy.maskAmounts)}
            </p>
          </div>
          <button
            type="button"
            onClick={() => onQuickAction(customer.id, 'ADD_UDHAAR')}
            className="min-h-[44px] rounded-xl bg-amber-500 px-4 py-2 text-sm font-semibold text-white transition-colors hover:bg-amber-600"
          >
            + Add Udhaar
          </button>
          <button
            type="button"
            onClick={() => onQuickAction(customer.id, 'REPAYMENT')}
            className="min-h-[44px] rounded-xl bg-emerald-600 px-4 py-2 text-sm font-semibold text-white transition-colors hover:bg-emerald-700"
          >
            - Record Repayment
          </button>
        </div>
      </div>

      {actionMsg && (
        <div
          role="status"
          className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-xs font-semibold text-emerald-800"
        >
          {actionMsg}
        </div>
      )}

      {/* Customer Ledger History */}
      <div className="dd-card-elevated p-5">
        <div className="flex items-center justify-between gap-2">
          <h3 className="dd-heading text-base font-bold text-slate-900">
            Account Ledger ({custTxs.length})
          </h3>
          <span className="text-xs text-slate-500">Newest entries first</span>
        </div>

        {custTxs.length === 0 ? (
          <div className="mt-4 rounded-xl border border-dashed border-(--dd-border) bg-(--dd-bg) p-8 text-center text-xs text-slate-500">
            No transactions recorded yet for this account.
          </div>
        ) : (
          <ul className="mt-4 space-y-2.5">
            {custTxs.map((tx) => {
              const isRepay = tx.type === 'repayment';
              const maskedTranscript = maskTranscript(tx.transcript, privacy);
              const dt = new Date(tx.timestamp);
              const dateLabel = Number.isNaN(dt.getTime())
                ? tx.timestamp
                : dt.toLocaleString('en-IN', {
                    day: 'numeric',
                    month: 'short',
                    hour: '2-digit',
                    minute: '2-digit',
                  });

              return (
                <li
                  key={tx.id}
                  className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-(--dd-border) bg-(--dd-bg)/45 px-4 py-3"
                >
                  <div className="flex min-w-0 flex-1 items-start gap-3">
                    <span
                      className={`mt-0.5 grid h-8 w-8 shrink-0 place-items-center rounded-lg ${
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
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="text-sm font-semibold text-slate-900">
                          {maskTransactionNote(tx.note, privacy.hideCustomerDetails)}
                        </span>
                        <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-semibold uppercase text-slate-600">
                          {tx.source}
                        </span>
                        {tx.billNo && (
                          <span className="rounded border border-(--dd-border) bg-white px-1.5 py-0.5 text-[10px] font-semibold text-slate-700">
                            Bill #{tx.billNo}
                          </span>
                        )}
                        {(tx.billStatus === 'reversed' || tx.entryType === 'reversal') && (
                          <span className="rounded bg-red-50 px-1.5 py-0.5 text-[10px] font-semibold uppercase text-red-700">
                            Reversed
                          </span>
                        )}
                      </div>
                      <p className="mt-0.5 text-[11px] text-slate-500">{dateLabel}</p>
                      {maskedTranscript && (
                        <p className="mt-1 text-[11px] italic text-slate-500">{maskedTranscript}</p>
                      )}
                    </div>
                  </div>

                  <div className="flex items-center gap-3 text-right tabular-nums">
                    {isPersistentCloud &&
                      tx.billId &&
                      tx.billStatus === 'active' &&
                      tx.entryType !== 'reversal' &&
                      onReverseBill && (
                        <button
                          type="button"
                          disabled={reversingId === tx.billId}
                          onClick={() => handleReverse(tx.billId!, tx.billNo)}
                          className="inline-flex min-h-[34px] items-center gap-1 rounded-lg border border-red-200 bg-red-50 px-2.5 py-1 text-[11px] font-semibold text-red-700 hover:bg-red-100 disabled:opacity-50"
                        >
                          <RotateCcw className="h-3 w-3" />
                          {reversingId === tx.billId ? 'Reversing...' : 'Reverse'}
                        </button>
                      )}
                    <div>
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
                        After: {formatMaskedINR(tx.balanceAfter, privacy.maskAmounts)}
                      </p>
                    </div>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </div>
  );
}
