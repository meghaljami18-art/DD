import type { ConfirmTransactionPayload, StorageMode } from '../App';
import type {
  BillRecord,
  CatalogItem,
  Customer,
  LedgerTransaction,
  ParsedItemMention,
  ParsedVoiceCommand,
  PendingDraft,
} from '../types/ledger';
import { computeLineTotalPaise, formatMoneyPaise, parseMoneyPaise, parseQtyMilli } from './decimal';
import { formatINR, validateCustomerInput } from './ledgerEngine';
import { maskCustomerName, type PrivacySettings } from './privacyMask';
import { findMatchingCustomers, parseVoiceCommandWithCatalog } from './voiceParser';

export type WorkflowStepKind =
  | 'voice_input'
  | 'tool_call'
  | 'exception'
  | 'human_gate'
  | 'ai_speech'
  | 'committed'
  | 'interrupted';

export interface WorkflowStep {
  id: string;
  timestamp: string;
  kind: WorkflowStepKind;
  title: string;
  detail: string;
  toolName?: string;
  latencyMs?: number;
  requiresHuman?: boolean;
  sensitiveCustomer?: string;
  sensitiveAmount?: number;
}

export interface SessionMetrics {
  transactionsCompleted: number;
  exceptionsCaught: number;
  interruptionsHandled: number;
  manualTimeSavedSec: number;
}

export const INITIAL_SESSION_METRICS: SessionMetrics = {
  transactionsCompleted: 0,
  exceptionsCaught: 0,
  interruptionsHandled: 0,
  manualTimeSavedSec: 0,
};

export type AgentUiDirective =
  | { kind: 'none' }
  | { kind: 'ambiguous'; parsed: ParsedVoiceCommand; matches: Customer[] }
  | { kind: 'not_found'; parsed: ParsedVoiceCommand }
  | { kind: 'confirm'; draft: PendingDraft; items: ParsedItemMention[]; paymentMode: 'cash' | 'upi' | 'mixed' | 'udhaar'; paidAmount: string }
  | { kind: 'balance'; customer: Customer; rawText: string }
  | { kind: 'saved'; customerName: string; type: 'udhaar' | 'repayment'; amount: number; newBalance: number };

export interface AgentToolRuntime {
  storageMode: StorageMode;
  customers: Customer[];
  catalogItems: CatalogItem[];
  transactions: LedgerTransaction[];
  bills: BillRecord[];
  privacy: PrivacySettings;
  voiceReadback: boolean;
  activeDraft: PendingDraft | null;
  activeDraftItems: ParsedItemMention[];
  activePaymentMode: 'cash' | 'upi' | 'mixed' | 'udhaar';
  activePaidAmount: string;
  pendingParsed: ParsedVoiceCommand | null;
  onConfirmTransaction: (input: ConfirmTransactionPayload) => Promise<Customer>;
  onCreateCustomer: (input: { name: string; tag: string; phone: string }) => Promise<Customer>;
  onReverseBill?: (billId: string) => Promise<void>;
}

export interface AgentToolOutcome {
  response: Record<string, unknown>;
  directive: AgentUiDirective;
  step: WorkflowStep;
  incrementException?: boolean;
  incrementCommitted?: boolean;
}

function nowIso(): string {
  return new Date().toISOString();
}

function makeStepId(): string {
  return `wf_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
}

function matchCatalogItem(query: string, catalogItems: CatalogItem[]): CatalogItem | null {
  const q = query.trim().toLowerCase();
  if (!q) return null;
  for (const item of catalogItems) {
    if (item.name.toLowerCase() === q) return item;
    if (item.aliases.some((a) => a.alias.toLowerCase() === q)) return item;
  }
  for (const item of catalogItems) {
    if (item.name.toLowerCase().includes(q) || q.includes(item.name.toLowerCase())) return item;
    if (
      item.aliases.some(
        (a) => a.alias.toLowerCase().includes(q) || q.includes(a.alias.toLowerCase()),
      )
    ) {
      return item;
    }
  }
  return null;
}

export function resolveCustomerWithOptionalTag(
  query: string,
  areaTag: string | undefined,
  customers: Customer[],
) {
  const base = findMatchingCustomers(query, customers);
  if (base.status !== 'ambiguous' || !areaTag?.trim()) {
    return base;
  }
  const tagLower = areaTag.trim().toLowerCase();
  const narrowed = base.matches.filter(
    (c) =>
      c.tag.toLowerCase().includes(tagLower) ||
      c.name.toLowerCase().includes(tagLower),
  );
  if (narrowed.length === 1) {
    return { status: 'unique' as const, matches: narrowed };
  }
  if (narrowed.length > 1) {
    return { status: 'ambiguous' as const, matches: narrowed };
  }
  return base;
}

export function formatWorkflowTimestamp(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

export function maskWorkflowStep(step: WorkflowStep, privacy: PrivacySettings): WorkflowStep {
  if (!privacy.maskAmounts && !privacy.hideCustomerDetails) return step;
  let title = step.title;
  let detail = step.detail;

  if (privacy.hideCustomerDetails && step.sensitiveCustomer) {
    const maskedName = maskCustomerName(step.sensitiveCustomer, 0, true);
    title = title.split(step.sensitiveCustomer).join(maskedName);
    detail = detail.split(step.sensitiveCustomer).join(maskedName);
  }
  if (privacy.maskAmounts) {
    title = title.replace(/₹\s?[\d,]+(?:\.\d{1,2})?/g, '₹ •••••');
    detail = detail.replace(/₹\s?[\d,]+(?:\.\d{1,2})?/g, '₹ •••••');
  }
  return { ...step, title, detail };
}

export async function executeAgentToolCall(
  toolName: string,
  args: Record<string, unknown>,
  runtime: AgentToolRuntime,
): Promise<AgentToolOutcome> {
  const silentPrivacy = runtime.privacy.maskAmounts || runtime.privacy.hideCustomerDetails || !runtime.voiceReadback;

  if (toolName === 'lookup_customer') {
    const query = String(args.query ?? '').trim();
    const areaTag = args.areaTag ? String(args.areaTag).trim() : undefined;
    const rawTranscript = String(args.rawTranscript ?? '').trim();
    const transcriptParsed = rawTranscript
      ? parseVoiceCommandWithCatalog(rawTranscript, runtime.catalogItems)
      : null;
    const explicitAmount =
      typeof args.amount === 'number' && Number.isFinite(args.amount) && args.amount > 0
        ? Math.round(args.amount)
        : null;
    const rawIntentArg = args.intent ? String(args.intent).toUpperCase() : '';
    const resolvedIntent =
      rawIntentArg === 'REPAYMENT' || rawIntentArg === 'CHECK_BALANCE' || rawIntentArg === 'ADD_UDHAAR'
        ? rawIntentArg
        : transcriptParsed && transcriptParsed.intent !== 'UNKNOWN'
          ? transcriptParsed.intent
          : 'ADD_UDHAAR';
    const match = resolveCustomerWithOptionalTag(query, areaTag, runtime.customers);

    if (match.status === 'ambiguous') {
      const parsed: ParsedVoiceCommand = {
        rawText: rawTranscript || query,
        intent: resolvedIntent,
        customerQuery: query,
        amount: explicitAmount ?? transcriptParsed?.amount ?? null,
        note: args.note ? String(args.note).trim() : transcriptParsed?.note ?? '',
        confidence: transcriptParsed?.confidence ?? 0.72,
        languageHint: transcriptParsed?.languageHint ?? 'te-en',
        items: transcriptParsed?.items,
        paymentModeHint: transcriptParsed?.paymentModeHint,
      };
      return {
        response: {
          status: 'CUSTOMER_AMBIGUOUS',
          humanActionRequired: true,
          matches: match.matches.map((c) => ({
            id: c.id,
            name: c.name,
            areaTag: c.tag,
            balanceRupees: silentPrivacy ? '[HIDDEN_IN_PRIVACY_MODE]' : c.balance,
          })),
          instruction: 'Multiple customers match this name. Ask the user to clarify by lane/shop tag or tap on screen.',
        },
        directive: { kind: 'ambiguous', parsed, matches: match.matches },
        incrementException: true,
        step: {
          id: makeStepId(),
          timestamp: nowIso(),
          kind: 'exception',
          toolName,
          requiresHuman: true,
          title: `Duplicate name "${query}" (${match.matches.length} matches)`,
          detail: `Paused for human selection: ${match.matches.map((m) => `${m.name} (${m.tag})`).join(' vs ')}`,
          sensitiveCustomer: query,
        },
      };
    }

    if (match.status === 'not_found') {
      const parsed: ParsedVoiceCommand = {
        rawText: rawTranscript || query,
        intent: resolvedIntent,
        customerQuery: query,
        amount: explicitAmount ?? transcriptParsed?.amount ?? null,
        note: args.note ? String(args.note).trim() : transcriptParsed?.note ?? '',
        confidence: transcriptParsed?.confidence ?? 0.65,
        languageHint: transcriptParsed?.languageHint ?? 'te-en',
        items: transcriptParsed?.items,
        paymentModeHint: transcriptParsed?.paymentModeHint,
      };
      return {
        response: {
          status: 'CUSTOMER_NOT_FOUND',
          humanActionRequired: true,
          query,
          instruction: 'No matching customer found. Ask if they want to add a new customer account with area tag.',
        },
        directive: { kind: 'not_found', parsed },
        incrementException: true,
        step: {
          id: makeStepId(),
          timestamp: nowIso(),
          kind: 'exception',
          toolName,
          requiresHuman: true,
          title: `Customer "${query}" not found`,
          detail: 'Prompting shopkeeper to create a new khata account or repeat name.',
          sensitiveCustomer: query,
        },
      };
    }

    const cust = match.matches[0];
    return {
      response: {
        status: 'CUSTOMER_FOUND',
        customer: {
          id: cust.id,
          name: cust.name,
          areaTag: cust.tag,
          balanceRupees: silentPrivacy ? '[SILENT_IN_PRIVACY_MODE]' : cust.balance,
        },
      },
      directive: { kind: 'none' },
      step: {
        id: makeStepId(),
        timestamp: nowIso(),
        kind: 'tool_call',
        toolName,
        title: `Matched ${cust.name} (${cust.tag})`,
        detail: `Current due: ${formatINR(cust.balance)}`,
        sensitiveCustomer: cust.name,
        sensitiveAmount: cust.balance,
      },
    };
  }

  if (toolName === 'check_inventory') {
    const query = String(args.query ?? '').trim();
    if (runtime.catalogItems.length === 0) {
      return {
        response: {
          status: 'CATALOG_UNAVAILABLE_IN_DEMO',
          message: 'Itemized stock catalog is active in Cloud Firestore or PostgreSQL mode; local demo tracks rupee totals directly.',
        },
        directive: { kind: 'none' },
        step: {
          id: makeStepId(),
          timestamp: nowIso(),
          kind: 'tool_call',
          toolName,
          title: 'Checked inventory catalog',
          detail: 'Local demo mode uses rupee ledger amounts directly (sign in with Google for Cloud item stock).',
        },
      };
    }
    const found = matchCatalogItem(query, runtime.catalogItems);
    if (!found) {
      return {
        response: {
          status: 'ITEM_NOT_FOUND',
          query,
          availableItems: runtime.catalogItems.map((i) => ({ id: i.id, name: i.name, unit: i.unit, price: i.price, stockQty: i.stock_qty })),
        },
        directive: { kind: 'none' },
        step: {
          id: makeStepId(),
          timestamp: nowIso(),
          kind: 'exception',
          toolName,
          title: `Item "${query}" not in catalog`,
          detail: `Listed ${runtime.catalogItems.length} active catalog items for fallback.`,
        },
      };
    }
    const lowStock = (parseQtyMilli(found.stock_qty) ?? 0n) <= (parseQtyMilli(found.low_stock_at) ?? 0n);
    return {
      response: {
        status: 'ITEM_FOUND',
        item: {
          id: found.id,
          name: found.name,
          unit: found.unit,
          priceRupees: found.price,
          stockQty: found.stock_qty,
          lowStock,
        },
      },
      directive: { kind: 'none' },
      step: {
        id: makeStepId(),
        timestamp: nowIso(),
        kind: 'tool_call',
        toolName,
        title: `Stock check: ${found.name}`,
        detail: `₹${found.price ?? '—'}/${found.unit} · Available: ${found.stock_qty} ${found.unit}${lowStock ? ' (LOW STOCK)' : ''}`,
      },
    };
  }

  if (toolName === 'get_customer_balance') {
    const customerId = args.customerId ? String(args.customerId) : '';
    const query = String(args.customerQuery ?? '').trim();
    const areaTag = args.areaTag ? String(args.areaTag).trim() : undefined;
    let cust = customerId ? runtime.customers.find((c) => c.id === customerId) ?? null : null;

    if (!cust && query) {
      const match = resolveCustomerWithOptionalTag(query, areaTag, runtime.customers);
      if (match.status === 'ambiguous') {
        return executeAgentToolCall('lookup_customer', { query, areaTag }, runtime);
      }
      if (match.status === 'unique') {
        cust = match.matches[0];
      }
    }

    if (!cust) {
      return {
        response: { status: 'CUSTOMER_NOT_FOUND', query },
        directive: { kind: 'none' },
        incrementException: true,
        step: {
          id: makeStepId(),
          timestamp: nowIso(),
          kind: 'exception',
          toolName,
          title: 'Balance lookup failed',
          detail: `Could not locate customer "${query || customerId}".`,
          sensitiveCustomer: query,
        },
      };
    }

    const recent = runtime.transactions.filter((t) => t.customerId === cust.id).slice(0, 3);
    return {
      response: {
        status: 'BALANCE_DISPLAYED_ON_SCREEN',
        customerName: cust.name,
        areaTag: cust.tag,
        balanceRupees: silentPrivacy ? '[DISPLAYED_SILENTLY_DO_NOT_SPEAK]' : cust.balance,
        privacySilentMode: silentPrivacy,
        recentTransactionsCount: recent.length,
        instruction: silentPrivacy
          ? 'Privacy mode is active. Do NOT speak the rupee amount aloud. Tell the shopkeeper it is shown silently on screen.'
          : `You may briefly tell the shopkeeper ${cust.name}'s current due is ${cust.balance} rupees.`,
      },
      directive: { kind: 'balance', customer: cust, rawText: String(args.rawTranscript ?? `${cust.name} balance`) },
      step: {
        id: makeStepId(),
        timestamp: nowIso(),
        kind: 'tool_call',
        toolName,
        title: `Displayed ${cust.name}'s balance`,
        detail: `${silentPrivacy ? 'Quiet Visual Out (amount kept silent)' : `Current due: ${formatINR(cust.balance)}`}`,
        sensitiveCustomer: cust.name,
        sensitiveAmount: cust.balance,
      },
    };
  }

  if (toolName === 'prepare_transaction_draft') {
    const rawIntent = String(args.intent ?? 'ADD_UDHAAR').toUpperCase();
    const intent: PendingDraft['intent'] =
      rawIntent === 'REPAYMENT' ? 'REPAYMENT' : rawIntent === 'SALE' ? 'SALE' : 'ADD_UDHAAR';
    const customerIdArg = args.customerId ? String(args.customerId) : '';
    const query = String(args.customerQuery ?? '').trim();
    const areaTag = args.areaTag ? String(args.areaTag).trim() : undefined;
    const rawPayment = String(args.paymentMode ?? (intent === 'REPAYMENT' ? 'cash' : 'udhaar')).toLowerCase();
    const paymentMode: 'cash' | 'upi' | 'mixed' | 'udhaar' =
      rawPayment === 'cash' || rawPayment === 'upi' || rawPayment === 'mixed' ? rawPayment : 'udhaar';
    const rawItems = Array.isArray(args.items) ? args.items : [];
    const noteArg = String(args.note ?? '').trim();
    const rawTranscript = String(args.rawTranscript ?? `${query} ${args.amount ?? ''}`).trim();

    let customer: Customer | null = customerIdArg
      ? runtime.customers.find((c) => c.id === customerIdArg) ?? null
      : null;

    if (!customer && query) {
      const match = resolveCustomerWithOptionalTag(query, areaTag, runtime.customers);
      if (match.status === 'ambiguous') {
        const parsed: ParsedVoiceCommand = {
          rawText: rawTranscript,
          intent: intent === 'REPAYMENT' ? 'REPAYMENT' : 'ADD_UDHAAR',
          customerQuery: query,
          amount: typeof args.amount === 'number' ? Math.round(args.amount) : null,
          note: noteArg,
          confidence: 0.78,
          languageHint: 'te-en',
        };
        return {
          response: {
            status: 'CUSTOMER_AMBIGUOUS',
            humanActionRequired: true,
            matches: match.matches.map((c) => ({ id: c.id, name: c.name, areaTag: c.tag, balanceRupees: silentPrivacy ? '[HIDDEN]' : c.balance })),
            instruction: 'Duplicate customer name detected. Ask the user which customer they mean before drafting.',
          },
          directive: { kind: 'ambiguous', parsed, matches: match.matches },
          incrementException: true,
          step: {
            id: makeStepId(),
            timestamp: nowIso(),
            kind: 'exception',
            toolName,
            requiresHuman: true,
            title: `Ambiguous name "${query}"`,
            detail: `Stopped before drafting: ${match.matches.map((m) => `${m.name} (${m.tag})`).join(' vs ')}`,
            sensitiveCustomer: query,
          },
        };
      }
      if (match.status === 'not_found') {
        const parsed: ParsedVoiceCommand = {
          rawText: rawTranscript,
          intent: intent === 'REPAYMENT' ? 'REPAYMENT' : 'ADD_UDHAAR',
          customerQuery: query,
          amount: typeof args.amount === 'number' ? Math.round(args.amount) : null,
          note: noteArg,
          confidence: 0.7,
          languageHint: 'te-en',
        };
        return {
          response: {
            status: 'CUSTOMER_NOT_FOUND',
            humanActionRequired: true,
            query,
            instruction: 'Customer not found in khata. Ask shopkeeper if they want to add them.',
          },
          directive: { kind: 'not_found', parsed },
          incrementException: true,
          step: {
            id: makeStepId(),
            timestamp: nowIso(),
            kind: 'exception',
            toolName,
            requiresHuman: true,
            title: `Unknown customer "${query}"`,
            detail: 'Opened quick-add customer card for human review.',
            sensitiveCustomer: query,
          },
        };
      }
      customer = match.matches[0];
    }

    // Handle itemized sale in Cloud Firestore / Postgres when catalog items are present
    const isPersistentCloud = runtime.storageMode === 'firestore' || runtime.storageMode === 'postgres';
    const resolvedItems: ParsedItemMention[] = [];
    if (isPersistentCloud && rawItems.length > 0 && runtime.catalogItems.length > 0) {
      for (const entry of rawItems) {
        const itemObj = entry as Record<string, unknown>;
        const itemRef = String(itemObj.itemName ?? itemObj.itemId ?? '').trim();
        const catalogMatch =
          runtime.catalogItems.find((ci) => ci.id === itemRef) ??
          matchCatalogItem(itemRef, runtime.catalogItems);
        if (!catalogMatch) {
          return {
            response: { status: 'ITEM_NOT_FOUND', itemQuery: itemRef },
            directive: { kind: 'none' },
            incrementException: true,
            step: {
              id: makeStepId(),
              timestamp: nowIso(),
              kind: 'exception',
              toolName,
              title: `Item "${itemRef}" missing from catalog`,
              detail: 'Ask shopkeeper to clarify item name or record as rupee udhaar.',
            },
          };
        }
        const qtyStr = String(itemObj.qty ?? '1');
        const qtyMilli = parseQtyMilli(qtyStr);
        const stockMilli = parseQtyMilli(catalogMatch.stock_qty) ?? 0n;
        if (!qtyMilli || qtyMilli <= 0n) {
          return {
            response: { status: 'INVALID_QUANTITY', itemName: catalogMatch.name },
            directive: { kind: 'none' },
            incrementException: true,
            step: {
              id: makeStepId(),
              timestamp: nowIso(),
              kind: 'exception',
              toolName,
              title: `Invalid quantity for ${catalogMatch.name}`,
              detail: `Quantity "${qtyStr}" must be greater than zero.`,
            },
          };
        }
        if (qtyMilli > stockMilli) {
          return {
            response: {
              status: 'INSUFFICIENT_STOCK',
              humanActionRequired: true,
              itemName: catalogMatch.name,
              requestedQty: qtyStr,
              availableStock: catalogMatch.stock_qty,
              unit: catalogMatch.unit,
              instruction: `Tell the shopkeeper only ${catalogMatch.stock_qty} ${catalogMatch.unit} of ${catalogMatch.name} is in stock.`,
            },
            directive: { kind: 'none' },
            incrementException: true,
            step: {
              id: makeStepId(),
              timestamp: nowIso(),
              kind: 'exception',
              toolName,
              requiresHuman: true,
              title: `Insufficient stock: ${catalogMatch.name}`,
              detail: `Requested ${qtyStr} ${catalogMatch.unit}, only ${catalogMatch.stock_qty} ${catalogMatch.unit} available.`,
            },
          };
        }
        resolvedItems.push({
          itemId: catalogMatch.id,
          itemName: catalogMatch.name,
          unit: catalogMatch.unit,
          qty: qtyStr,
          unitPrice: catalogMatch.price,
        });
      }
    }

    if (resolvedItems.length > 0) {
      let totalPaise = 0n;
      for (const line of resolvedItems) {
        totalPaise += computeLineTotalPaise(
          parseQtyMilli(line.qty) ?? 0n,
          parseMoneyPaise(line.unitPrice) ?? 0n,
        );
      }
      if ((paymentMode === 'udhaar' || paymentMode === 'mixed') && !customer) {
        return {
          response: {
            status: 'CUSTOMER_REQUIRED_FOR_UDHAAR',
            humanActionRequired: true,
            instruction: 'Ask for customer name before drafting an udhaar or mixed-payment bill.',
          },
          directive: { kind: 'none' },
          incrementException: true,
          step: {
            id: makeStepId(),
            timestamp: nowIso(),
            kind: 'exception',
            toolName,
            requiresHuman: true,
            title: 'Customer required for credit bill',
            detail: 'Walk-in bills must be Cash or UPI; ask for customer name for Udhaar.',
          },
        };
      }
      const totalNumber = Number(formatMoneyPaise(totalPaise));
      const note = noteArg || resolvedItems.map((i) => `${i.qty} ${i.unit} ${i.itemName}`).join(', ');
      const draft: PendingDraft = {
        id: `draft_${Date.now()}`,
        idempotencyKey: `live_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
        intent: 'SALE',
        rawText: rawTranscript,
        customerQuery: customer?.name ?? '',
        matchedCustomers: customer ? [customer] : [],
        selectedCustomerId: customer?.id ?? null,
        amount: totalNumber,
        note,
        source: 'voice',
        items: resolvedItems,
        paymentMode,
      };
      return {
        response: {
          status: 'DRAFT_READY_FOR_HUMAN_CONFIRMATION',
          humanApprovalRequired: true,
          customerName: customer?.name ?? 'Walk-in Cash / UPI',
          items: resolvedItems.map((i) => ({ name: i.itemName, qty: i.qty, unit: i.unit })),
          billTotalRupees: silentPrivacy ? '[HIDDEN_ON_SCREEN]' : totalNumber,
          paymentMode,
          instruction: silentPrivacy
            ? 'Draft preview opened on screen. Ask the shopkeeper to tap Confirm & Save without reading rupee totals aloud.'
            : `Read back a short confirmation: bill of ₹${totalNumber} (${note}) for ${customer?.name ?? 'walk-in'} (${paymentMode}), and ask "Confirm?"`,
        },
        directive: {
          kind: 'confirm',
          draft,
          items: resolvedItems,
          paymentMode,
          paidAmount: args.paidAmount ? String(args.paidAmount) : '0.00',
        },
        step: {
          id: makeStepId(),
          timestamp: nowIso(),
          kind: 'human_gate',
          toolName,
          requiresHuman: true,
          title: `Prepared bill draft for ${customer?.name ?? 'Walk-in'}`,
          detail: `${note} · Total ${formatINR(totalNumber)} (${paymentMode.toUpperCase()}) · Awaiting confirmation`,
          sensitiveCustomer: customer?.name,
          sensitiveAmount: totalNumber,
        },
      };
    }

    if (!customer) {
      return {
        response: {
          status: 'CUSTOMER_NOT_SPECIFIED',
          humanActionRequired: true,
          instruction: 'Ask the shopkeeper which customer this entry belongs to.',
        },
        directive: { kind: 'none' },
        incrementException: true,
        step: {
          id: makeStepId(),
          timestamp: nowIso(),
          kind: 'exception',
          toolName,
          requiresHuman: true,
          title: 'Missing customer name',
          detail: 'Requested shopkeeper to specify customer before drafting.',
        },
      };
    }

    const amount = Math.round(Number(args.amount ?? 0));
    if (!Number.isFinite(amount) || amount <= 0) {
      return {
        response: {
          status: 'AMOUNT_INVALID_OR_MISSING',
          humanActionRequired: true,
          instruction: 'Ask the shopkeeper for the rupee amount.',
        },
        directive: { kind: 'none' },
        incrementException: true,
        step: {
          id: makeStepId(),
          timestamp: nowIso(),
          kind: 'exception',
          toolName,
          requiresHuman: true,
          title: 'Missing or invalid rupee amount',
          detail: `Need a positive amount for ${customer.name}.`,
          sensitiveCustomer: customer.name,
        },
      };
    }

    if (intent === 'REPAYMENT' && amount > customer.balance) {
      return {
        response: {
          status: 'REPAYMENT_EXCEEDS_BALANCE',
          humanActionRequired: true,
          customerName: customer.name,
          requestedRepayment: amount,
          currentDue: silentPrivacy ? '[HIDDEN_ON_SCREEN]' : customer.balance,
          instruction: silentPrivacy
            ? 'Repayment exceeds the due shown on screen. Ask the shopkeeper to adjust the amount.'
            : `${customer.name} only owes ₹${customer.balance}, which is less than ₹${amount}. Ask how much to record.`,
        },
        directive: { kind: 'none' },
        incrementException: true,
        step: {
          id: makeStepId(),
          timestamp: nowIso(),
          kind: 'exception',
          toolName,
          requiresHuman: true,
          title: 'Blocked over-repayment',
          detail: `Repayment ${formatINR(amount)} exceeds ${customer.name}'s current due of ${formatINR(customer.balance)}.`,
          sensitiveCustomer: customer.name,
          sensitiveAmount: amount,
        },
      };
    }

    const effectiveIntent = intent === 'REPAYMENT' ? 'REPAYMENT' : 'ADD_UDHAAR';
    const note =
      noteArg ||
      (effectiveIntent === 'REPAYMENT' ? 'Cash / UPI Repayment' : 'Kirana Udhaar');
    const projectedBalance =
      effectiveIntent === 'REPAYMENT' ? customer.balance - amount : customer.balance + amount;

    const draft: PendingDraft = {
      id: `draft_${Date.now()}`,
      idempotencyKey: `live_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
      intent: effectiveIntent,
      rawText: rawTranscript,
      customerQuery: customer.name,
      matchedCustomers: [customer],
      selectedCustomerId: customer.id,
      amount,
      note,
      source: 'voice',
      paymentMode: effectiveIntent === 'REPAYMENT' ? 'cash' : 'udhaar',
    };

    return {
      response: {
        status: 'DRAFT_READY_FOR_HUMAN_CONFIRMATION',
        humanApprovalRequired: true,
        customerName: customer.name,
        areaTag: customer.tag,
        intent: effectiveIntent,
        amountRupees: silentPrivacy ? '[HIDDEN_ON_SCREEN]' : amount,
        previousDueRupees: silentPrivacy ? '[HIDDEN_ON_SCREEN]' : customer.balance,
        projectedDueRupees: silentPrivacy ? '[HIDDEN_ON_SCREEN]' : projectedBalance,
        instruction: silentPrivacy
          ? 'Draft preview opened on screen. Ask the shopkeeper to confirm silently without reading amounts aloud.'
          : `Read back briefly: "${effectiveIntent === 'REPAYMENT' ? 'Repayment' : 'Add'} ${amount} rupees for ${customer.name}, new due ${projectedBalance} rupees. Confirm?" Wait for yes/confirm before calling confirm_and_commit_draft.`,
      },
      directive: {
        kind: 'confirm',
        draft,
        items: [],
        paymentMode: effectiveIntent === 'REPAYMENT' ? 'cash' : 'udhaar',
        paidAmount: '0.00',
      },
      step: {
        id: makeStepId(),
        timestamp: nowIso(),
        kind: 'human_gate',
        toolName,
        requiresHuman: true,
        title: `Preview ready: ${effectiveIntent === 'REPAYMENT' ? '-' : '+'}${formatINR(amount)} · ${customer.name}`,
        detail: `Previous ${formatINR(customer.balance)} → Projected ${formatINR(projectedBalance)} · Waiting for human confirmation`,
        sensitiveCustomer: customer.name,
        sensitiveAmount: amount,
      },
    };
  }

  if (toolName === 'select_ambiguous_customer') {
    const customerId = String(args.customerId ?? '').trim();
    const areaTag = String(args.areaTag ?? '').trim().toLowerCase();
    const cust =
      runtime.customers.find((c) => c.id === customerId) ??
      (areaTag
        ? runtime.customers.find(
            (c) =>
              c.tag.toLowerCase().includes(areaTag) ||
              c.name.toLowerCase().includes(areaTag),
          )
        : undefined) ??
      null;

    if (!cust) {
      return {
        response: { status: 'CUSTOMER_NOT_FOUND' },
        directive: { kind: 'none' },
        incrementException: true,
        step: {
          id: makeStepId(),
          timestamp: nowIso(),
          kind: 'exception',
          toolName,
          title: 'Customer selection mismatch',
          detail: 'Could not match selected lane or customer ID.',
        },
      };
    }

    const pending = runtime.pendingParsed;
    if (pending?.intent === 'CHECK_BALANCE') {
      return executeAgentToolCall('get_customer_balance', { customerId: cust.id, rawTranscript: pending.rawText }, runtime);
    }

    return executeAgentToolCall(
      'prepare_transaction_draft',
      {
        intent: pending?.intent === 'REPAYMENT' ? 'REPAYMENT' : 'ADD_UDHAAR',
        customerId: cust.id,
        amount: Number(args.amount ?? pending?.amount ?? 100),
        note: String(args.note ?? pending?.note ?? ''),
        paymentMode: pending?.paymentModeHint,
        items: pending?.items?.map((i) => ({ itemName: i.itemName, qty: i.qty })),
        rawTranscript: pending?.rawText ?? cust.name,
      },
      runtime,
    );
  }

  if (toolName === 'create_customer_account') {
    const name = String(args.name ?? '').trim();
    const tag = String(args.tag ?? 'Walk-in Customer').trim() || 'Walk-in Customer';
    const phone = String(args.phone ?? '').trim();
    const check = validateCustomerInput(name, phone);
    if (!check.valid) {
      return {
        response: { status: 'VALIDATION_ERROR', error: check.error },
        directive: { kind: 'none' },
        incrementException: true,
        step: {
          id: makeStepId(),
          timestamp: nowIso(),
          kind: 'exception',
          toolName,
          title: 'Invalid new customer details',
          detail: check.error || 'Check name or 10-digit phone number.',
        },
      };
    }

    const created = await runtime.onCreateCustomer({ name, tag, phone });
    return {
      response: {
        status: 'CUSTOMER_CREATED',
        customer: { id: created.id, name: created.name, areaTag: created.tag },
      },
      directive: { kind: 'none' },
      step: {
        id: makeStepId(),
        timestamp: nowIso(),
        kind: 'tool_call',
        toolName,
        title: `Created account: ${created.name}`,
        detail: `Area tag: ${created.tag}`,
        sensitiveCustomer: created.name,
      },
    };
  }

  if (toolName === 'confirm_and_commit_draft') {
    const draft = runtime.activeDraft;
    if (!draft) {
      return {
        response: {
          status: 'NO_PENDING_DRAFT',
          instruction: 'There is no prepared draft on screen yet. Call prepare_transaction_draft first.',
        },
        directive: { kind: 'none' },
        incrementException: true,
        step: {
          id: makeStepId(),
          timestamp: nowIso(),
          kind: 'exception',
          toolName,
          title: 'Commit blocked (no draft ready)',
          detail: 'Agent must prepare and preview a draft before committing.',
        },
      };
    }

    const isSale = draft.intent === 'SALE' && (runtime.storageMode === 'firestore' || runtime.storageMode === 'postgres');
    const updatedCustomer = await runtime.onConfirmTransaction({
      idempotencyKey: draft.idempotencyKey,
      customerId: draft.selectedCustomerId,
      type: draft.intent === 'REPAYMENT' ? 'repayment' : 'udhaar',
      amount: draft.amount,
      amountDecimal: isSale ? undefined : `${Math.round(draft.amount)}.00`,
      note: draft.note,
      source: 'voice',
      transcript: draft.rawText,
      saleItems: isSale
        ? runtime.activeDraftItems.map((i) => ({ item_id: i.itemId, qty: i.qty }))
        : undefined,
      paymentMode: runtime.activePaymentMode,
      paidAmount: runtime.activePaymentMode === 'mixed' ? runtime.activePaidAmount : undefined,
    });

    const txType = draft.intent === 'REPAYMENT' ? 'repayment' : 'udhaar';
    return {
      response: {
        status: 'COMMITTED_TO_LEDGER',
        storageBackend: runtime.storageMode,
        customerName: updatedCustomer.name,
        type: txType,
        amountRupees: silentPrivacy ? '[SAVED_QUIETLY]' : draft.amount,
        newBalanceRupees: silentPrivacy ? '[SAVED_QUIETLY]' : updatedCustomer.balance,
        instruction: silentPrivacy
          ? 'Saved cleanly. Confirm briefly without speaking rupee amounts.'
          : `Confirm aloud concisely: "Done, ${txType === 'repayment' ? 'repayment' : 'udhaar'} of ${draft.amount} rupees saved for ${updatedCustomer.name}. Updated due is ${updatedCustomer.balance} rupees."`,
      },
      directive: {
        kind: 'saved',
        customerName: updatedCustomer.name,
        type: txType,
        amount: draft.amount,
        newBalance: updatedCustomer.balance,
      },
      incrementCommitted: true,
      step: {
        id: makeStepId(),
        timestamp: nowIso(),
        kind: 'committed',
        toolName,
        title: `Committed to ${runtime.storageMode.toUpperCase()}: ${updatedCustomer.name}`,
        detail: `${txType === 'repayment' ? '-' : '+'}${formatINR(draft.amount)} · New due: ${formatINR(updatedCustomer.balance)}`,
        sensitiveCustomer: updatedCustomer.name,
        sensitiveAmount: draft.amount,
      },
    };
  }

  if (toolName === 'reverse_last_bill') {
    if (!runtime.onReverseBill || (runtime.storageMode !== 'firestore' && runtime.storageMode !== 'postgres')) {
      return {
        response: {
          status: 'REVERSAL_REQUIRES_CLOUD_DB',
          instruction: 'Bill reversal is supported when connected to Cloud Firestore or PostgreSQL.',
        },
        directive: { kind: 'none' },
        incrementException: true,
        step: {
          id: makeStepId(),
          timestamp: nowIso(),
          kind: 'exception',
          toolName,
          title: 'Bill reversal requires Cloud DB',
          detail: 'Sign in with Google for Cloud Firestore or connect PostgreSQL to reverse committed bills.',
        },
      };
    }

    const requestedBillNo = String(args.billNo ?? '').trim();
    const targetBill = requestedBillNo
      ? runtime.bills.find((b) => b.bill_no === requestedBillNo && b.status === 'active')
      : runtime.bills.find((b) => b.status === 'active');

    if (!targetBill) {
      return {
        response: { status: 'NO_ACTIVE_BILL_TO_REVERSE' },
        directive: { kind: 'none' },
        incrementException: true,
        step: {
          id: makeStepId(),
          timestamp: nowIso(),
          kind: 'exception',
          toolName,
          title: 'No active bill found to reverse',
          detail: requestedBillNo ? `Bill ${requestedBillNo} is already reversed or missing.` : 'No active bills.',
        },
      };
    }

    await runtime.onReverseBill(targetBill.id);
    return {
      response: {
        status: 'BILL_REVERSED',
        billNo: targetBill.bill_no,
        customerName: targetBill.customer_name ?? 'Walk-in',
        instruction: `Confirm briefly that bill ${targetBill.bill_no} has been reversed and stock/balance restored.`,
      },
      directive: { kind: 'none' },
      incrementCommitted: true,
      step: {
        id: makeStepId(),
        timestamp: nowIso(),
        kind: 'committed',
        toolName,
        title: `Reversed Bill #${targetBill.bill_no}`,
        detail: `Restored inventory stock and ${targetBill.customer_name ?? 'walk-in'} balance.`,
        sensitiveCustomer: targetBill.customer_name ?? undefined,
      },
    };
  }

  return {
    response: { status: 'UNKNOWN_TOOL', toolName },
    directive: { kind: 'none' },
    step: {
      id: makeStepId(),
      timestamp: nowIso(),
      kind: 'exception',
      toolName,
      title: `Unsupported tool "${toolName}"`,
      detail: 'Skipped unrecognized function call.',
    },
  };
}
