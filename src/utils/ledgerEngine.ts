import type { Customer, LedgerTransaction, TransactionType } from '../types/ledger';

export interface LedgerSummary {
  totalReceivable: number;
  customersWithDue: number;
  settledCustomers: number;
  totalCustomers: number;
  collectedTotal: number;
  creditIssuedTotal: number;
}

export interface ApplyTransactionInput {
  customerId: string;
  type: TransactionType;
  amount: number;
  note: string;
  source: 'voice' | 'manual';
  transcript?: string;
  timestamp?: string;
}

export interface ApplyTransactionResult {
  customers: Customer[];
  transactions: LedgerTransaction[];
  createdTransaction: LedgerTransaction;
  updatedCustomer: Customer;
}

export function formatINR(amount: number): string {
  return `₹${Math.round(amount).toLocaleString('en-IN')}`;
}

export function computeSummary(customers: Customer[], transactions: LedgerTransaction[]): LedgerSummary {
  let totalReceivable = 0;
  let customersWithDue = 0;
  let settledCustomers = 0;

  for (const c of customers) {
    if (c.balance > 0) {
      totalReceivable += c.balance;
      customersWithDue += 1;
    } else {
      settledCustomers += 1;
    }
  }

  let collectedTotal = 0;
  let creditIssuedTotal = 0;
  for (const tx of transactions) {
    if (tx.type === 'repayment') collectedTotal += tx.amount;
    else creditIssuedTotal += tx.amount;
  }

  return {
    totalReceivable,
    customersWithDue,
    settledCustomers,
    totalCustomers: customers.length,
    collectedTotal,
    creditIssuedTotal,
  };
}

export function applyTransaction(
  customers: Customer[],
  transactions: LedgerTransaction[],
  input: ApplyTransactionInput,
): ApplyTransactionResult {
  if (!Number.isFinite(input.amount) || input.amount <= 0) {
    throw new Error('Amount must be greater than zero.');
  }

  const target = customers.find((c) => c.id === input.customerId);
  if (!target) {
    throw new Error('Customer not found in ledger.');
  }

  const roundedAmount = Math.round(input.amount);
  if (roundedAmount <= 0) {
    throw new Error('Amount must be greater than zero.');
  }

  if (input.type === 'repayment' && roundedAmount > target.balance) {
    throw new Error(
      `Repayment of ${formatINR(roundedAmount)} exceeds current due of ${formatINR(target.balance)}.`,
    );
  }

  const nowIso = input.timestamp ?? new Date().toISOString();
  const delta = input.type === 'udhaar' ? roundedAmount : -roundedAmount;
  const nextBalance = target.balance + delta;

  const updatedCustomer: Customer = {
    ...target,
    balance: nextBalance,
    updatedAt: nowIso,
  };

  const createdTransaction: LedgerTransaction = {
    id: `tx_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    customerId: target.id,
    customerName: target.name,
    type: input.type,
    amount: Math.round(input.amount),
    note: input.note.trim() || (input.type === 'udhaar' ? 'Kirana Udhaar' : 'Repayment'),
    source: input.source,
    transcript: input.transcript,
    timestamp: nowIso,
    balanceAfter: nextBalance,
  };

  const nextCustomers = customers.map((c) => (c.id === target.id ? updatedCustomer : c));
  const nextTransactions = [createdTransaction, ...transactions];

  return {
    customers: nextCustomers,
    transactions: nextTransactions,
    createdTransaction,
    updatedCustomer,
  };
}

export function validateCustomerInput(name: string, phone: string): { valid: boolean; error?: string } {
  const trimmedName = name.trim();
  if (trimmedName.length < 2) {
    return { valid: false, error: 'Enter a customer name (at least 2 characters).' };
  }
  const cleanPhone = phone.replace(/[\s-]/g, '');
  if (cleanPhone.length > 0 && !/^\+?\d{10,12}$/.test(cleanPhone)) {
    return { valid: false, error: 'Phone number should be 10 digits (or leave blank).' };
  }
  return { valid: true };
}

export function exportLedgerCsv(customers: Customer[]): string {
  const header = ['Customer Name', 'Area / Tag', 'Phone', 'Pending Udhaar (INR)', 'Last Updated'].join(',');
  const rows = customers.map((c) =>
    [
      `"${c.name.replace(/"/g, '""')}"`,
      `"${c.tag.replace(/"/g, '""')}"`,
      `"${c.phone}"`,
      String(c.balance),
      `"${c.updatedAt}"`,
    ].join(','),
  );
  return [header, ...rows].join('\n');
}

export type ServerPaymentMode = 'cash' | 'upi' | 'mixed' | 'udhaar';

export interface SalePaymentSplitResult {
  paidPaise: bigint;
  udhaarPaise: bigint;
}

export class SharedValidationError extends Error {
  readonly code:
    | 'INVALID_QUANTITY'
    | 'REPAYMENT_EXCEEDS_DUE'
    | 'INVALID_PAYMENT_SPLIT'
    | 'CUSTOMER_REQUIRED';

  constructor(
    code:
      | 'INVALID_QUANTITY'
      | 'REPAYMENT_EXCEEDS_DUE'
      | 'INVALID_PAYMENT_SPLIT'
      | 'CUSTOMER_REQUIRED',
    message: string,
  ) {
    super(message);
    this.name = 'SharedValidationError';
    this.code = code;
  }
}

export function validateRepaymentAgainstDuePaise(
  repaymentPaise: bigint,
  duePaise: bigint,
): void {
  if (repaymentPaise <= 0n) {
    throw new SharedValidationError('INVALID_QUANTITY', 'Repayment amount must be greater than zero.');
  }
  if (repaymentPaise > duePaise) {
    throw new SharedValidationError(
      'REPAYMENT_EXCEEDS_DUE',
      'Repayment amount exceeds customer outstanding balance.',
    );
  }
}

export function validateSalePaymentSplitPaise(params: {
  totalPaise: bigint;
  paymentMode: ServerPaymentMode;
  requestedPaidPaise: bigint | null;
  hasCustomer: boolean;
}): SalePaymentSplitResult {
  const { totalPaise, paymentMode, requestedPaidPaise, hasCustomer } = params;
  if (totalPaise < 0n) {
    throw new SharedValidationError('INVALID_PAYMENT_SPLIT', 'Bill total cannot be negative.');
  }

  let paidPaise: bigint;
  if (paymentMode === 'cash' || paymentMode === 'upi') {
    if (requestedPaidPaise !== null && requestedPaidPaise !== totalPaise) {
      throw new SharedValidationError(
        'INVALID_PAYMENT_SPLIT',
        `For ${paymentMode} payment mode, paid_amount must equal total.`,
      );
    }
    paidPaise = totalPaise;
  } else if (paymentMode === 'udhaar') {
    if (!hasCustomer) {
      throw new SharedValidationError('CUSTOMER_REQUIRED', 'Udhaar sales require a named customer.');
    }
    if (requestedPaidPaise !== null && requestedPaidPaise !== 0n) {
      throw new SharedValidationError(
        'INVALID_PAYMENT_SPLIT',
        'For udhaar payment mode, paid_amount must be 0.00.',
      );
    }
    paidPaise = 0n;
  } else {
    // mixed
    if (!hasCustomer) {
      throw new SharedValidationError('CUSTOMER_REQUIRED', 'Mixed cash/udhaar sales require a named customer.');
    }
    if (requestedPaidPaise === null || requestedPaidPaise <= 0n || requestedPaidPaise >= totalPaise) {
      throw new SharedValidationError(
        'INVALID_PAYMENT_SPLIT',
        'For mixed payment mode, paid_amount must be greater than 0 and less than total.',
      );
    }
    paidPaise = requestedPaidPaise;
  }

  const udhaarPaise = totalPaise - paidPaise;
  return { paidPaise, udhaarPaise };
}

