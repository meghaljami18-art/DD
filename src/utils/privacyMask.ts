import type { Customer } from '../types/ledger';
import { formatINR } from './ledgerEngine';

export interface PrivacySettings {
  maskAmounts: boolean;
  hideCustomerDetails: boolean;
}

export const DEFAULT_PRIVACY_SETTINGS: PrivacySettings = {
  maskAmounts: false,
  hideCustomerDetails: false,
};

export function isFullPrivacyMode(settings: PrivacySettings): boolean {
  return settings.maskAmounts && settings.hideCustomerDetails;
}

export function isAnyPrivacyActive(settings: PrivacySettings): boolean {
  return settings.maskAmounts || settings.hideCustomerDetails;
}

export function formatMaskedINR(amount: number, maskAmounts: boolean): string {
  return maskAmounts ? '₹ •••••' : formatINR(amount);
}

export function maskCustomerName(name: string, index: number, hideCustomerDetails: boolean): string {
  return hideCustomerDetails ? `Hidden account #${index + 1}` : name;
}

export function maskCustomerInitial(name: string, hideCustomerDetails: boolean): string {
  if (hideCustomerDetails) return '•';
  return name.trim().charAt(0).toUpperCase() || '?';
}

export function maskContactDetails(tag: string, phone: string, hideCustomerDetails: boolean): string {
  if (hideCustomerDetails) return 'Area & phone hidden';
  return [tag, phone].filter(Boolean).join(' · ');
}

export function maskTransactionNote(note: string, hideCustomerDetails: boolean): string {
  return hideCustomerDetails ? 'Transaction details hidden' : note;
}

export function maskTranscript(
  transcript: string | undefined,
  settings: PrivacySettings,
): string | undefined {
  if (!transcript) return undefined;
  if (isAnyPrivacyActive(settings)) {
    return 'Voice transcript hidden while privacy masking is active';
  }
  return transcript;
}

export function getAccessibleBalanceLabel(
  amount: number,
  labelPrefix: string,
  maskAmounts: boolean,
): string {
  if (maskAmounts) {
    return `${labelPrefix}: hidden in privacy mode`;
  }
  return `${labelPrefix}: ${formatINR(amount)}`;
}

export function getAccessibleCustomerSummary(
  customer: Customer,
  index: number,
  settings: PrivacySettings,
): string {
  const nameText = maskCustomerName(customer.name, index, settings.hideCustomerDetails);
  const amountText = settings.maskAmounts ? 'balance hidden' : `balance ${formatINR(customer.balance)}`;
  return `${nameText}, ${amountText}`;
}

export function formatPrivacySafeBanner(
  kind: 'customer_added' | 'demo_reset' | 'tx_saved' | 'save_error',
  settings: PrivacySettings,
  details?: {
    customerName?: string;
    amount?: number;
    type?: 'udhaar' | 'repayment';
    newBalance?: number;
    errorMessage?: string;
  },
): string {
  const masked = isAnyPrivacyActive(settings);
  if (kind === 'demo_reset') {
    return 'Illustrative demo dataset restored in local browser storage.';
  }
  if (kind === 'customer_added') {
    return masked || !details?.customerName
      ? 'Customer saved to local khata.'
      : `Added ${details.customerName} to your local khata.`;
  }
  if (kind === 'save_error') {
    return masked
      ? 'Could not save entry. Check the amount and balance rules.'
      : details?.errorMessage || 'Could not save entry.';
  }
  if (masked) {
    return 'Ledger entry saved. Amounts and customer details remain hidden.';
  }
  const verb = details?.type === 'repayment' ? 'Recorded repayment' : 'Added udhaar';
  const amtText = typeof details?.amount === 'number' ? formatINR(details.amount) : '';
  const balText = typeof details?.newBalance === 'number' ? formatINR(details.newBalance) : '';
  return `${verb} of ${amtText} for ${details?.customerName ?? 'customer'}. Updated balance: ${balText}.`;
}

export function canExportLedger(settings: PrivacySettings): { allowed: boolean; reason?: string } {
  if (isAnyPrivacyActive(settings)) {
    return {
      allowed: false,
      reason:
        'Reveal amounts and customer details (turn off Privacy mode) before exporting CSV. Screen masking does not redact exported files.',
    };
  }
  return { allowed: true };
}
