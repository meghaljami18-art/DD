import { useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Cloud,
  Download,
  Eye,
  EyeOff,
  LogIn,
  LogOut,
  RefreshCw,
  RotateCcw,
  Save,
  ShieldCheck,
  Store,
  Volume2,
  VolumeX,
} from 'lucide-react';
import type { StorageMode } from '../../App';
import type { Customer } from '../../types/ledger';
import { exportLedgerCsv } from '../../utils/ledgerEngine';
import {
  canExportLedger,
  isFullPrivacyMode,
  type PrivacySettings,
} from '../../utils/privacyMask';

interface SettingsViewProps {
  shopName: string;
  onSaveShopName: (nextName: string) => Promise<void>;
  storageMode: StorageMode;
  firebaseUserEmail: string | null;
  firebaseUserName: string | null;
  firebaseEmailVerified: boolean;
  authBusy: boolean;
  onOpenAuth: () => void;
  onSignOut: () => void;
  onSyncCloud: () => Promise<unknown>;
  customers: Customer[];
  privacy: PrivacySettings;
  onTogglePrivacyMode: () => void;
  onToggleMaskAmounts: () => void;
  onToggleHideCustomerDetails: () => void;
  voiceReadback: boolean;
  onToggleVoiceReadback: () => void;
  onResetDemo: () => void;
}

export function SettingsView({
  shopName,
  onSaveShopName,
  storageMode,
  firebaseUserEmail,
  firebaseUserName,
  firebaseEmailVerified,
  authBusy,
  onOpenAuth,
  onSignOut,
  onSyncCloud,
  customers,
  privacy,
  onTogglePrivacyMode,
  onToggleMaskAmounts,
  onToggleHideCustomerDetails,
  voiceReadback,
  onToggleVoiceReadback,
  onResetDemo,
}: SettingsViewProps) {
  const [draftShopName, setDraftShopName] = useState(shopName);
  const [savingShop, setSavingShop] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [resetConfirmOpen, setResetConfirmOpen] = useState(false);
  const [exportGateOpen, setExportGateOpen] = useState(false);
  const [feedback, setFeedback] = useState<{ kind: 'success' | 'error'; text: string } | null>(null);

  useEffect(() => {
    setDraftShopName(shopName);
  }, [shopName]);

  const fullPrivacy = isFullPrivacyMode(privacy);
  const isPersistentCloud = storageMode === 'postgres' || storageMode === 'firestore';
  const exportGate = canExportLedger(privacy);

  const handleSaveShop = async (e: React.FormEvent) => {
    e.preventDefault();
    if (savingShop) return;
    if (draftShopName.trim().length < 2) {
      setFeedback({ kind: 'error', text: 'Enter a store name (at least 2 characters).' });
      return;
    }
    setSavingShop(true);
    setFeedback(null);
    try {
      await onSaveShopName(draftShopName.trim());
      setFeedback({ kind: 'success', text: 'Store name updated.' });
    } catch (err) {
      setFeedback({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Unable to save store name.',
      });
    } finally {
      setSavingShop(false);
    }
  };

  const handleSync = async () => {
    if (syncing) return;
    setSyncing(true);
    setFeedback(null);
    try {
      await onSyncCloud();
      setFeedback({ kind: 'success', text: 'Cloud ledger and inventory synced.' });
    } catch (err) {
      setFeedback({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Sync failed.',
      });
    } finally {
      setSyncing(false);
    }
  };

  const triggerCsv = () => {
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
    if (!exportGate.allowed) {
      setExportGateOpen(true);
      return;
    }
    triggerCsv();
    setFeedback({ kind: 'success', text: 'Exported customer balances CSV.' });
  };

  return (
    <div className="mx-auto max-w-3xl space-y-5">
      {feedback && (
        <div
          role="status"
          className={`flex items-center gap-2 rounded-xl border px-4 py-3 text-xs font-semibold ${
            feedback.kind === 'error'
              ? 'border-red-200 bg-red-50 text-red-700'
              : 'border-emerald-200 bg-emerald-50 text-emerald-800'
          }`}
        >
          <CheckCircle2 className="h-4 w-4 shrink-0" />
          <span>{feedback.text}</span>
        </div>
      )}

      {/* Store Profile Card */}
      <section className="dd-card-elevated p-5 sm:p-6">
        <div className="flex items-center gap-2.5">
          <div className="grid h-9 w-9 place-items-center rounded-xl bg-slate-900 text-white">
            <Store className="h-4.5 w-4.5" />
          </div>
          <div>
            <h2 className="dd-heading text-base font-bold text-slate-900">Store Profile</h2>
            <p className="text-xs text-slate-500">Shown in navigation headers and synced across sessions</p>
          </div>
        </div>

        <form onSubmit={handleSaveShop} className="mt-4 flex flex-col gap-3 sm:flex-row sm:items-end">
          <div className="flex-1">
            <label htmlFor="dd-settings-shop-name" className="block text-xs font-semibold text-slate-700">
              Shop Name
            </label>
            <input
              id="dd-settings-shop-name"
              type={privacy.hideCustomerDetails ? 'password' : 'text'}
              value={draftShopName}
              onChange={(e) => setDraftShopName(e.target.value)}
              className="mt-1 min-h-[44px] w-full rounded-xl border border-(--dd-border) bg-(--dd-bg) px-3.5 text-sm font-medium text-slate-900"
            />
          </div>
          <button
            type="submit"
            disabled={savingShop}
            className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-xl bg-slate-900 px-4 py-2 text-sm font-semibold text-white hover:bg-slate-800 disabled:opacity-60"
          >
            <Save className="h-4 w-4" />
            {savingShop ? 'Saving...' : 'Save Store Name'}
          </button>
        </form>
      </section>

      {/* Account & Cloud Sync Card */}
      <section className="dd-card-elevated p-5 sm:p-6">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="flex items-start gap-3">
            <div className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-emerald-50 text-emerald-700">
              <Cloud className="h-4.5 w-4.5" />
            </div>
            <div>
              <h2 className="dd-heading text-base font-bold text-slate-900">
                Account &amp; Storage Engine
              </h2>
              <p className="text-xs text-slate-500">
                Active backend:{' '}
                <strong className="text-slate-800">
                  {storageMode === 'firestore'
                    ? 'Cloud Firestore (Isolated Shopkeeper Ledger)'
                    : storageMode === 'postgres'
                      ? 'PostgreSQL (Authenticated Multi-Tenant)'
                      : 'Local Browser Storage (Offline Demo)'}
                </strong>
              </p>
              {firebaseUserEmail && (
                <p className="mt-1.5 flex flex-wrap items-center gap-2 text-xs text-slate-700">
                  <span>
                    {privacy.hideCustomerDetails
                      ? 'Signed-in account hidden'
                      : `${firebaseUserName ? `${firebaseUserName} · ` : ''}${firebaseUserEmail}`}
                  </span>
                  <span
                    className={`rounded px-1.5 py-0.5 text-[10px] font-semibold ${
                      firebaseEmailVerified
                        ? 'bg-emerald-50 text-emerald-700'
                        : 'bg-amber-50 text-amber-800'
                    }`}
                  >
                    {firebaseEmailVerified ? 'Verified' : 'Verification pending'}
                  </span>
                </p>
              )}
            </div>
          </div>

          <div className="flex flex-wrap gap-2">
            {isPersistentCloud && (
              <button
                type="button"
                disabled={syncing}
                onClick={handleSync}
                className="inline-flex min-h-[42px] items-center gap-1.5 rounded-xl border border-(--dd-border) bg-white px-3.5 py-2 text-xs font-semibold text-slate-800 hover:bg-slate-50 disabled:opacity-60"
              >
                <RefreshCw className={`h-4 w-4 ${syncing ? 'animate-spin' : ''}`} />
                {syncing ? 'Syncing...' : 'Sync Now'}
              </button>
            )}

            {firebaseUserEmail ? (
              <button
                type="button"
                disabled={authBusy}
                onClick={onSignOut}
                className="inline-flex min-h-[42px] items-center gap-1.5 rounded-xl border border-red-200 bg-red-50 px-3.5 py-2 text-xs font-semibold text-red-700 hover:bg-red-100 disabled:opacity-60"
              >
                <LogOut className="h-4 w-4" />
                Sign Out
              </button>
            ) : (
              <button
                type="button"
                onClick={onOpenAuth}
                className="inline-flex min-h-[42px] items-center gap-1.5 rounded-xl bg-emerald-600 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-700"
              >
                <LogIn className="h-4 w-4" />
                Sign In / Register
              </button>
            )}
          </div>
        </div>
      </section>

      {/* Privacy & Voice Preferences */}
      <section className="dd-card-elevated p-5 sm:p-6">
        <div className="flex items-center gap-2.5">
          <div className="grid h-9 w-9 place-items-center rounded-xl bg-slate-100 text-slate-700">
            <ShieldCheck className="h-4.5 w-4.5" />
          </div>
          <div>
            <h2 className="dd-heading text-base font-bold text-slate-900">
              Privacy &amp; Spoken Output
            </h2>
            <p className="text-xs text-slate-500">
              Mask financial figures on screen when customers stand at the counter
            </p>
          </div>
        </div>

        <div className="mt-4 divide-y divide-(--dd-border)">
          <div className="flex items-center justify-between gap-4 py-3 first:pt-0">
            <div>
              <p className="text-sm font-semibold text-slate-900">Full Privacy Mode</p>
              <p className="text-xs text-slate-500">
                Masks all rupee amounts, names, phones, transcripts, and mutes spoken rupee totals
              </p>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={fullPrivacy}
              onClick={onTogglePrivacyMode}
              className={`inline-flex min-h-[40px] min-w-[96px] items-center justify-center gap-1.5 rounded-xl border px-3 text-xs font-semibold transition-colors ${
                fullPrivacy
                  ? 'border-slate-900 bg-slate-900 text-white'
                  : 'border-(--dd-border) bg-white text-slate-700'
              }`}
            >
              {fullPrivacy ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
              {fullPrivacy ? 'Active' : 'Off'}
            </button>
          </div>

          <div className="flex items-center justify-between gap-4 py-3">
            <div>
              <p className="text-sm font-semibold text-slate-900">Mask Rupee Amounts</p>
              <p className="text-xs text-slate-500">Replace currency values with ₹ ••••• across screens</p>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={privacy.maskAmounts}
              onClick={onToggleMaskAmounts}
              className={`min-h-[38px] min-w-[82px] rounded-xl border px-3 text-xs font-semibold ${
                privacy.maskAmounts
                  ? 'border-amber-300 bg-amber-50 text-amber-900'
                  : 'border-(--dd-border) bg-white text-slate-700'
              }`}
            >
              {privacy.maskAmounts ? 'Masked' : 'Visible'}
            </button>
          </div>

          <div className="flex items-center justify-between gap-4 py-3">
            <div>
              <p className="text-sm font-semibold text-slate-900">Hide Customer Details</p>
              <p className="text-xs text-slate-500">Hide customer names, street tags, phone numbers, and notes</p>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={privacy.hideCustomerDetails}
              onClick={onToggleHideCustomerDetails}
              className={`min-h-[38px] min-w-[82px] rounded-xl border px-3 text-xs font-semibold ${
                privacy.hideCustomerDetails
                  ? 'border-amber-300 bg-amber-50 text-amber-900'
                  : 'border-(--dd-border) bg-white text-slate-700'
              }`}
            >
              {privacy.hideCustomerDetails ? 'Hidden' : 'Visible'}
            </button>
          </div>

          <div className="flex items-center justify-between gap-4 py-3 last:pb-0">
            <div>
              <p className="text-sm font-semibold text-slate-900">Spoken Voice Readback</p>
              <p className="text-xs text-slate-500">
                Allow Gemini Live 24kHz audio replies when Privacy Mode is off
              </p>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={voiceReadback && !fullPrivacy && !privacy.maskAmounts && !privacy.hideCustomerDetails}
              onClick={onToggleVoiceReadback}
              className={`inline-flex min-h-[38px] min-w-[96px] items-center justify-center gap-1.5 rounded-xl border px-3 text-xs font-semibold ${
                voiceReadback
                  ? 'border-emerald-300 bg-emerald-50 text-emerald-800'
                  : 'border-(--dd-border) bg-white text-slate-700'
              }`}
            >
              {voiceReadback ? <Volume2 className="h-4 w-4" /> : <VolumeX className="h-4 w-4" />}
              {voiceReadback ? 'Enabled' : 'Muted'}
            </button>
          </div>
        </div>
      </section>

      {/* Export & Demo Data Controls */}
      <section className="dd-card-elevated p-5 sm:p-6">
        <h2 className="dd-heading text-base font-bold text-slate-900">Data Management</h2>
        <p className="mt-0.5 text-xs text-slate-500">
          Download customer ledger balances or reset illustrative demo data in local mode
        </p>

        {exportGateOpen && !exportGate.allowed && (
          <div className="mt-4 rounded-xl border border-amber-300 bg-amber-50 p-4">
            <p className="flex items-center gap-1.5 text-xs font-bold text-amber-900">
              <AlertTriangle className="h-4 w-4 shrink-0" />
              Reveal masked details before downloading CSV
            </p>
            <p className="mt-1 text-xs text-amber-800">{exportGate.reason}</p>
            <div className="mt-3 flex gap-2">
              <button
                type="button"
                onClick={() => {
                  if (privacy.maskAmounts) onToggleMaskAmounts();
                  if (privacy.hideCustomerDetails) onToggleHideCustomerDetails();
                  setExportGateOpen(false);
                  triggerCsv();
                  setFeedback({ kind: 'success', text: 'Details revealed and CSV downloaded.' });
                }}
                className="min-h-[38px] rounded-xl bg-slate-900 px-3.5 py-1.5 text-xs font-semibold text-white"
              >
                Reveal &amp; Export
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
        )}

        {resetConfirmOpen && storageMode === 'local' && (
          <div className="mt-4 rounded-xl border border-red-200 bg-red-50 p-4">
            <p className="text-xs font-bold text-red-800">
              Reset local browser demo dataset?
            </p>
            <p className="mt-1 text-xs text-red-700">
              Clears custom customers and transactions stored in localStorage and restores the starter sample ledger.
            </p>
            <div className="mt-3 flex gap-2">
              <button
                type="button"
                onClick={() => {
                  onResetDemo();
                  setResetConfirmOpen(false);
                  setFeedback({ kind: 'success', text: 'Local demo dataset restored.' });
                }}
                className="min-h-[38px] rounded-xl bg-red-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-red-700"
              >
                Confirm Reset
              </button>
              <button
                type="button"
                onClick={() => setResetConfirmOpen(false)}
                className="min-h-[38px] rounded-xl border border-(--dd-border) bg-white px-3.5 py-1.5 text-xs font-semibold text-slate-700"
              >
                Cancel
              </button>
            </div>
          </div>
        )}

        <div className="mt-4 flex flex-wrap gap-3">
          <button
            type="button"
            onClick={handleExportClick}
            className="inline-flex min-h-[44px] items-center gap-2 rounded-xl border border-(--dd-border) bg-white px-4 py-2 text-xs font-semibold text-slate-800 hover:bg-slate-50"
          >
            <Download className="h-4 w-4" />
            Export Khata CSV
          </button>

          {storageMode === 'local' && (
            <button
              type="button"
              onClick={() => setResetConfirmOpen((v) => !v)}
              className="inline-flex min-h-[44px] items-center gap-2 rounded-xl border border-red-200 bg-red-50 px-4 py-2 text-xs font-semibold text-red-700 hover:bg-red-100"
            >
              <RotateCcw className="h-4 w-4" />
              Reset Local Demo
            </button>
          )}
        </div>
      </section>
    </div>
  );
}
