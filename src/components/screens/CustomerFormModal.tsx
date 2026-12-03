import { useEffect, useState } from 'react';
import { Save, UserPlus, X } from 'lucide-react';
import type { Customer } from '../../types/ledger';
import { validateCustomerInput } from '../../utils/ledgerEngine';
import { isAnyPrivacyActive, type PrivacySettings } from '../../utils/privacyMask';

interface CustomerFormModalProps {
  open: boolean;
  editingCustomer: Customer | null;
  privacy: PrivacySettings;
  onClose: () => void;
  onCreate: (input: {
    name: string;
    tag: string;
    phone: string;
    openingBalance?: number;
  }) => Promise<Customer>;
  onUpdate: (
    customerId: string,
    input: { name: string; tag: string; phone: string },
  ) => Promise<void>;
}

export function CustomerFormModal({
  open,
  editingCustomer,
  privacy,
  onClose,
  onCreate,
  onUpdate,
}: CustomerFormModalProps) {
  const [name, setName] = useState('');
  const [tag, setTag] = useState('');
  const [phone, setPhone] = useState('');
  const [openingBalance, setOpeningBalance] = useState('0');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const anyPrivacy = isAnyPrivacyActive(privacy);
  const isEdit = Boolean(editingCustomer);

  useEffect(() => {
    if (!open) return;
    if (editingCustomer) {
      setName(editingCustomer.name);
      setTag(editingCustomer.tag);
      setPhone(editingCustomer.phone);
      setOpeningBalance(String(editingCustomer.balance));
    } else {
      setName('');
      setTag('');
      setPhone('');
      setOpeningBalance('0');
    }
    setError(null);
    setSaving(false);
  }, [open, editingCustomer]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (saving) return;

    const check = validateCustomerInput(name, phone);
    if (!check.valid) {
      setError(
        anyPrivacy
          ? 'Check the customer name and optional 10-digit phone number.'
          : check.error || 'Please check customer details.',
      );
      return;
    }

    setSaving(true);
    setError(null);
    try {
      if (editingCustomer) {
        await onUpdate(editingCustomer.id, {
          name: name.trim(),
          tag: tag.trim() || 'Registered Customer',
          phone: phone.trim(),
        });
      } else {
        const opening = Math.max(0, Math.round(Number(openingBalance) || 0));
        await onCreate({
          name: name.trim(),
          tag: tag.trim() || 'Registered Customer',
          phone: phone.trim(),
          openingBalance: opening,
        });
      }
      onClose();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to save customer.';
      setError(anyPrivacy ? 'Unable to save customer right now.' : msg);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-slate-950/45 p-0 sm:items-center sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="dd-customer-modal-title"
    >
      <div className="dd-card-elevated w-full max-w-lg rounded-b-none p-5 sm:rounded-2xl sm:p-6">
        <div className="flex items-center justify-between gap-3 border-b border-(--dd-border) pb-3.5">
          <div>
            <h2 id="dd-customer-modal-title" className="dd-heading text-lg font-bold text-slate-900">
              {isEdit ? 'Edit Customer Profile' : 'Add New Customer'}
            </h2>
            <p className="text-xs text-slate-500">
              {isEdit
                ? 'Update customer name, street tag, or phone number.'
                : 'Add a customer account to your khata ledger.'}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close modal"
            className="grid h-10 w-10 place-items-center rounded-xl text-slate-500 hover:bg-slate-100 hover:text-slate-900"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="mt-4 space-y-4">
          <div>
            <label htmlFor="dd-modal-cust-name" className="block text-xs font-semibold text-slate-700">
              Customer Name *
            </label>
            <input
              id="dd-modal-cust-name"
              type={privacy.hideCustomerDetails ? 'password' : 'text'}
              value={name}
              onChange={(e) => {
                setName(e.target.value);
                setError(null);
              }}
              placeholder={privacy.hideCustomerDetails ? 'Hidden' : 'e.g. Mahesh Bakery'}
              className="mt-1 min-h-[44px] w-full rounded-xl border border-(--dd-border) bg-(--dd-bg) px-3.5 py-2 text-sm font-medium text-slate-900"
              autoFocus
            />
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label htmlFor="dd-modal-cust-tag" className="block text-xs font-semibold text-slate-700">
                Lane / Area Tag
              </label>
              <input
                id="dd-modal-cust-tag"
                type={privacy.hideCustomerDetails ? 'password' : 'text'}
                value={tag}
                onChange={(e) => setTag(e.target.value)}
                placeholder={privacy.hideCustomerDetails ? 'Hidden' : 'e.g. Bus Stand'}
                className="mt-1 min-h-[44px] w-full rounded-xl border border-(--dd-border) bg-(--dd-bg) px-3.5 py-2 text-sm font-medium text-slate-900"
              />
            </div>

            <div>
              <label htmlFor="dd-modal-cust-phone" className="block text-xs font-semibold text-slate-700">
                Phone Number (10 digits)
              </label>
              <input
                id="dd-modal-cust-phone"
                type={privacy.hideCustomerDetails ? 'password' : 'tel'}
                value={phone}
                onChange={(e) => {
                  setPhone(e.target.value);
                  setError(null);
                }}
                placeholder={privacy.hideCustomerDetails ? 'Hidden' : '98480...'}
                className="mt-1 min-h-[44px] w-full rounded-xl border border-(--dd-border) bg-(--dd-bg) px-3.5 py-2 text-sm font-medium text-slate-900"
              />
            </div>
          </div>

          {!isEdit && (
            <div>
              <label htmlFor="dd-modal-cust-opening" className="block text-xs font-semibold text-slate-700">
                Opening Udhaar Due (₹)
              </label>
              <input
                id="dd-modal-cust-opening"
                type={privacy.maskAmounts ? 'password' : 'number'}
                inputMode="numeric"
                min={0}
                value={openingBalance}
                onChange={(e) => setOpeningBalance(e.target.value)}
                className="mt-1 min-h-[44px] w-full rounded-xl border border-(--dd-border) bg-(--dd-bg) px-3.5 py-2 text-sm font-semibold text-slate-900 tabular-nums"
              />
            </div>
          )}

          {error && (
            <p role="alert" className="rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs font-semibold text-red-700">
              {error}
            </p>
          )}

          <div className="flex flex-wrap justify-end gap-2.5 pt-2">
            <button
              type="button"
              onClick={onClose}
              className="min-h-[44px] rounded-xl border border-(--dd-border) bg-white px-4 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving}
              className="inline-flex min-h-[44px] items-center gap-2 rounded-xl bg-slate-900 px-5 py-2 text-sm font-semibold text-white transition-colors hover:bg-slate-800 disabled:opacity-60"
            >
              {isEdit ? <Save className="h-4 w-4" /> : <UserPlus className="h-4 w-4" />}
              {saving ? 'Saving...' : isEdit ? 'Save Changes' : 'Create Customer'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
