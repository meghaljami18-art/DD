export type TransactionType = 'udhaar' | 'repayment';

export type CommandIntent = 'ADD_UDHAAR' | 'REPAYMENT' | 'CHECK_BALANCE' | 'UNKNOWN';

export interface Customer {
  id: string;
  name: string;
  nickname?: string;
  tag: string; // e.g., "Lane 2 · Dairy", "Main Road"
  phone: string;
  balance: number; // Positive = customer owes shopkeeper
  updatedAt: string;
}

export interface LedgerTransaction {
  id: string;
  customerId: string;
  customerName: string;
  type: TransactionType;
  amount: number;
  note: string;
  source: 'voice' | 'manual';
  transcript?: string;
  timestamp: string;
  balanceAfter: number;
  billId?: string | null;
  billNo?: string | null;
  billStatus?: 'active' | 'reversed' | null;
  entryType?: 'credit' | 'repayment' | 'reversal';
  paymentMode?: 'cash' | 'upi' | 'mixed' | 'udhaar' | null;
}

export interface CatalogItem {
  id: string;
  name: string;
  unit: 'kg' | 'g' | 'litre' | 'ml' | 'pcs' | 'packet';
  price: string | null;
  stock_qty: string;
  low_stock_at: string;
  active: boolean;
  aliases: Array<{ alias: string; lang: string }>;
}

export interface ParsedItemMention {
  itemId: string;
  itemName: string;
  unit: CatalogItem['unit'];
  qty: string;
  unitPrice: string | null;
}

export interface BillRecord {
  id: string;
  bill_no: string;
  draft_id: string;
  customer_id: string | null;
  customer_name: string | null;
  total: string;
  paid_amount: string;
  payment_mode: 'cash' | 'upi' | 'mixed' | 'udhaar';
  udhaar_amount: string;
  status: 'active' | 'reversed';
  reversed_at: string | null;
  created_at: string;
  items: Array<{
    item_id: string;
    item_name: string;
    unit: string;
    qty: string;
    unit_price: string;
    line_total: string;
  }>;
}

export interface ParsedVoiceCommand {
  rawText: string;
  intent: CommandIntent;
  customerQuery: string;
  amount: number | null;
  note: string;
  confidence: number;
  languageHint: 'te-en' | 'te' | 'en';
  items?: ParsedItemMention[];
  paymentModeHint?: 'cash' | 'upi' | 'mixed' | 'udhaar';
}

export interface PendingDraft {
  id: string;
  idempotencyKey?: string;
  intent: 'ADD_UDHAAR' | 'REPAYMENT' | 'SALE';
  rawText: string;
  customerQuery: string;
  matchedCustomers: Customer[];
  selectedCustomerId: string | null;
  amount: number;
  note: string;
  source: 'voice' | 'manual';
  items?: ParsedItemMention[];
  paymentMode?: 'cash' | 'upi' | 'mixed' | 'udhaar';
}
