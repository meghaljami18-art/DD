import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import {
  AlertCircle,
  Check,
  CheckCircle2,
  Lock,
  Mic,
  MicOff,
  Plus,
  Radio,
  RotateCcw,
  Send,
  UserPlus,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { EASE_OUT, VOICE_SAMPLES } from '../data/dukaanData';
import type { ConfirmTransactionPayload, StorageMode } from '../App';
import type {
  BillRecord,
  CatalogItem,
  Customer,
  LedgerTransaction,
  ParsedItemMention,
  ParsedVoiceCommand,
  PendingDraft,
  TransactionType,
} from '../types/ledger';
import {
  executeAgentToolCall,
  INITIAL_SESSION_METRICS,
  type SessionMetrics,
  type WorkflowStep,
} from '../utils/agentWorkflow';
import {
  computeLineTotalPaise,
  formatMoneyPaise,
  parseMoneyPaise,
  parseQtyMilli,
} from '../utils/decimal';
import { formatReadableError } from '../utils/firestoreHelpers';
import { formatINR, validateCustomerInput } from '../utils/ledgerEngine';
import {
  formatMaskedINR,
  formatPrivacySafeBanner,
  getAccessibleBalanceLabel,
  getAccessibleCustomerSummary,
  isAnyPrivacyActive,
  maskContactDetails,
  maskCustomerName,
  maskTransactionNote,
  maskTranscript,
  type PrivacySettings,
} from '../utils/privacyMask';
import { useGeminiLiveAgent, type LiveToolCallRequest } from '../utils/useGeminiLiveAgent';
import { findMatchingCustomers, parseVoiceCommandWithCatalog } from '../utils/voiceParser';
import { AgentWorkflowTrace } from './AgentWorkflowTrace';
import { RollingNumber } from './ui';

type DeskStageState =
  | { kind: 'idle' }
  | { kind: 'ambiguous'; parsed: ParsedVoiceCommand; matches: Customer[] }
  | { kind: 'not_found'; parsed: ParsedVoiceCommand }
  | { kind: 'confirm'; draft: PendingDraft }
  | { kind: 'balance'; customer: Customer; rawText: string }
  | { kind: 'saved'; customerName: string; type: TransactionType; amount: number; newBalance: number };

export interface QuickDraftRequest {
  id: number;
  customerId: string;
  intent: 'ADD_UDHAAR' | 'REPAYMENT';
}

interface SpeechRecognitionAlternativeLike {
  transcript: string;
}

interface SpeechRecognitionResultLike {
  0: SpeechRecognitionAlternativeLike;
}

interface SpeechRecognitionEventLike {
  results: ArrayLike<SpeechRecognitionResultLike>;
}

interface SpeechRecognitionLike {
  lang: string;
  interimResults: boolean;
  maxAlternatives: number;
  onresult: ((e: SpeechRecognitionEventLike) => void) | null;
  onerror: ((e: { error?: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
}

type SpeechWindow = Window & {
  SpeechRecognition?: new () => SpeechRecognitionLike;
  webkitSpeechRecognition?: new () => SpeechRecognitionLike;
};

interface VoiceUdhaarDeskProps {
  storageMode: StorageMode;
  customers: Customer[];
  catalogItems: CatalogItem[];
  bills?: BillRecord[];
  transactions: LedgerTransaction[];
  totalReceivable: number;
  privacy: PrivacySettings;
  voiceReadback?: boolean;
  onToggleVoiceReadback?: () => void;
  onConfirmTransaction: (input: ConfirmTransactionPayload) => Promise<Customer>;
  onCreateCustomer: (input: { name: string; tag: string; phone: string }) => Promise<Customer>;
  onReverseBill?: (billId: string) => Promise<void>;
  onViewLedger?: () => void;
  quickDraftRequest: QuickDraftRequest | null;
}

const TRACKER_STEPS = [
  { label: 'Parsed', Icon: Mic },
  { label: 'Preview', Icon: CheckCircle2 },
  { label: 'Confirmed', Icon: Check },
];

const WAVEFORM_WEIGHTS = [0.35, 0.55, 0.85, 0.65, 1, 0.72, 0.92, 0.6, 0.88, 0.5, 0.78, 0.42];

export function VoiceUdhaarDesk({
  storageMode,
  customers,
  catalogItems,
  bills = [],
  transactions,
  totalReceivable,
  privacy,
  voiceReadback: controlledReadback,
  onToggleVoiceReadback,
  onConfirmTransaction,
  onCreateCustomer,
  onReverseBill,
  onViewLedger,
  quickDraftRequest,
}: VoiceUdhaarDeskProps) {
  const isPersistentCloud = storageMode === 'postgres' || storageMode === 'firestore';
  const reduced = useReducedMotion();
  const [lang, setLang] = useState<'te-en' | 'te' | 'en'>('te-en');
  const [engineMode, setEngineMode] = useState<'gemini_live' | 'offline'>('gemini_live');
  const [localReadback, setLocalReadback] = useState(true);
  const voiceReadback = controlledReadback ?? localReadback;
  const toggleVoiceReadback = onToggleVoiceReadback ?? (() => setLocalReadback((v) => !v));

  const [commandText, setCommandText] = useState('');
  const [listening, setListening] = useState(false);
  const [micNotice, setMicNotice] = useState<string | null>(null);

  const [stage, setStage] = useState<DeskStageState>({ kind: 'idle' });
  const [revealStageDetails, setRevealStageDetails] = useState(false);
  const [savedTick, setSavedTick] = useState(0);

  const [workflowSteps, setWorkflowSteps] = useState<WorkflowStep[]>([]);
  const [sessionMetrics, setSessionMetrics] = useState<SessionMetrics>(INITIAL_SESSION_METRICS);

  // Quick-create customer fields when spoken name is not found
  const [newCustName, setNewCustName] = useState('');
  const [newCustTag, setNewCustTag] = useState('');
  const [newCustPhone, setNewCustPhone] = useState('');
  const [newCustError, setNewCustError] = useState<string | null>(null);

  // Editable confirmation draft fields
  const [draftAmount, setDraftAmount] = useState('500');
  const [draftNote, setDraftNote] = useState('');
  const [draftError, setDraftError] = useState<string | null>(null);
  const [draftItems, setDraftItems] = useState<ParsedItemMention[]>([]);
  const [draftPaymentMode, setDraftPaymentMode] = useState<'cash' | 'upi' | 'mixed' | 'udhaar'>('udhaar');
  const [draftPaidAmount, setDraftPaidAmount] = useState('0.00');
  const [savingDraft, setSavingDraft] = useState(false);

  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);

  const anyPrivacy = isAnyPrivacyActive(privacy);
  const effectiveMaskAmounts = privacy.maskAmounts && !revealStageDetails;
  const effectiveHideDetails = privacy.hideCustomerDetails && !revealStageDetails;
  const effectivePrivacy: PrivacySettings = {
    maskAmounts: effectiveMaskAmounts,
    hideCustomerDetails: effectiveHideDetails,
  };

  const pushWorkflowStep = useCallback((step: WorkflowStep) => {
    setWorkflowSteps((prev) => [step, ...prev].slice(0, 12));
  }, []);

  const stageRef = useRef(stage);
  stageRef.current = stage;
  const draftStateRef = useRef({
    draftAmount,
    draftNote,
    draftItems,
    draftPaymentMode,
    draftPaidAmount,
  });
  draftStateRef.current = {
    draftAmount,
    draftNote,
    draftItems,
    draftPaymentMode,
    draftPaidAmount,
  };

  const handleAgentToolCall = useCallback(
    async (call: LiveToolCallRequest): Promise<Record<string, unknown>> => {
      const curStage = stageRef.current;
      const ds = draftStateRef.current;
      const activeDraft: PendingDraft | null =
        curStage.kind === 'confirm'
          ? {
              ...curStage.draft,
              amount: Math.round(Number(ds.draftAmount) || curStage.draft.amount),
              note: ds.draftNote.trim() || curStage.draft.note,
            }
          : null;
      const pendingParsed =
        curStage.kind === 'ambiguous' || curStage.kind === 'not_found' ? curStage.parsed : null;

      const outcome = await executeAgentToolCall(call.name, call.args, {
        storageMode,
        customers,
        catalogItems,
        transactions,
        bills,
        privacy,
        voiceReadback,
        activeDraft,
        activeDraftItems: ds.draftItems,
        activePaymentMode: ds.draftPaymentMode,
        activePaidAmount: ds.draftPaidAmount,
        pendingParsed,
        onConfirmTransaction,
        onCreateCustomer,
        onReverseBill,
      });

      pushWorkflowStep(outcome.step);
      if (outcome.incrementException) {
        setSessionMetrics((m) => ({ ...m, exceptionsCaught: m.exceptionsCaught + 1 }));
      }
      if (outcome.incrementCommitted) {
        setSavedTick((t) => t + 1);
        setSessionMetrics((m) => ({
          ...m,
          transactionsCompleted: m.transactionsCompleted + 1,
          manualTimeSavedSec: m.manualTimeSavedSec + 45,
        }));
      }

      if (outcome.directive.kind === 'ambiguous') {
        setRevealStageDetails(false);
        setStage({
          kind: 'ambiguous',
          parsed: outcome.directive.parsed,
          matches: outcome.directive.matches,
        });
      } else if (outcome.directive.kind === 'not_found') {
        setRevealStageDetails(false);
        setNewCustName(outcome.directive.parsed.customerQuery || '');
        setNewCustTag('');
        setNewCustPhone('');
        setStage({ kind: 'not_found', parsed: outcome.directive.parsed });
      } else if (outcome.directive.kind === 'confirm') {
        const d = outcome.directive.draft;
        setRevealStageDetails(false);
        setDraftAmount(String(d.amount));
        setDraftNote(d.note);
        setDraftItems(outcome.directive.items);
        setDraftPaymentMode(outcome.directive.paymentMode);
        setDraftPaidAmount(outcome.directive.paidAmount);
        setDraftError(null);
        setStage({ kind: 'confirm', draft: d });
      } else if (outcome.directive.kind === 'balance') {
        setRevealStageDetails(false);
        setStage({
          kind: 'balance',
          customer: outcome.directive.customer,
          rawText: outcome.directive.rawText,
        });
      } else if (outcome.directive.kind === 'saved') {
        setStage({
          kind: 'saved',
          customerName: outcome.directive.customerName,
          type: outcome.directive.type,
          amount: outcome.directive.amount,
          newBalance: outcome.directive.newBalance,
        });
      }

      return outcome.response;
    },
    [
      storageMode,
      customers,
      catalogItems,
      transactions,
      bills,
      privacy,
      voiceReadback,
      onConfirmTransaction,
      onCreateCustomer,
      onReverseBill,
      pushWorkflowStep,
    ],
  );

  const liveAgent = useGeminiLiveAgent({
    storageMode,
    language: lang,
    privacyMode: anyPrivacy,
    voiceReadback,
    customers,
    catalogItems,
    onExecuteToolCall: handleAgentToolCall,
    onInterrupted: () => {
      setSessionMetrics((m) => ({ ...m, interruptionsHandled: m.interruptionsHandled + 1 }));
      pushWorkflowStep({
        id: `wf_int_${Date.now()}`,
        timestamp: new Date().toISOString(),
        kind: 'interrupted',
        title: 'Mid-sentence barge-in handled',
        detail: 'Cleared audio queue immediately and switched to updated spoken correction.',
      });
    },
  });

  useEffect(() => {
    setRevealStageDetails(false);
  }, [privacy.maskAmounts, privacy.hideCustomerDetails]);

  const stepIndex = useMemo(() => {
    if (stage.kind === 'saved') return 2;
    if (stage.kind === 'confirm' || stage.kind === 'balance') return 1;
    return 0;
  }, [stage.kind]);

  useEffect(() => {
    if (!quickDraftRequest) return;
    const customer = customers.find((c) => c.id === quickDraftRequest.customerId);
    if (!customer) return;
    const defaultAmt =
      quickDraftRequest.intent === 'REPAYMENT' && customer.balance > 0
        ? Math.min(customer.balance, 200)
        : 200;
    const draft: PendingDraft = {
      id: `draft_${Date.now()}`,
      idempotencyKey: `ui_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
      intent: quickDraftRequest.intent,
      rawText:
        quickDraftRequest.intent === 'ADD_UDHAAR'
          ? `${customer.name} ki ${defaultAmt} udhaar add cheyyi`
          : `${customer.name} ${defaultAmt} rupees ichadu`,
      customerQuery: customer.name,
      matchedCustomers: [customer],
      selectedCustomerId: customer.id,
      amount: defaultAmt,
      note: quickDraftRequest.intent === 'ADD_UDHAAR' ? 'Kirana Udhaar' : 'Cash / UPI Repayment',
      source: 'manual',
    };
    setDraftAmount(String(defaultAmt));
    setDraftNote(draft.note);
    setDraftItems([]);
    setDraftPaymentMode(quickDraftRequest.intent === 'REPAYMENT' ? 'cash' : 'udhaar');
    setDraftPaidAmount('0.00');
    setDraftError(null);
    setRevealStageDetails(false);
    setStage({ kind: 'confirm', draft });
  }, [quickDraftRequest, customers]);

  const openStageForCustomer = (customer: Customer | null, parsed: ParsedVoiceCommand) => {
    setRevealStageDetails(false);
    if (parsed.intent === 'CHECK_BALANCE' && customer) {
      pushWorkflowStep({
        id: `wf_bal_${Date.now()}`,
        timestamp: new Date().toISOString(),
        kind: 'tool_call',
        toolName: 'get_customer_balance',
        title: `Displayed ${customer.name}'s balance`,
        detail: `Current due: ${formatINR(customer.balance)}`,
        sensitiveCustomer: customer.name,
        sensitiveAmount: customer.balance,
      });
      setStage({ kind: 'balance', customer, rawText: parsed.rawText });
      return;
    }

    const hasItems = isPersistentCloud && (parsed.items?.length ?? 0) > 0;
    const intent: PendingDraft['intent'] = hasItems
      ? 'SALE'
      : parsed.intent === 'REPAYMENT'
        ? 'REPAYMENT'
        : 'ADD_UDHAAR';
    const amount =
      parsed.amount ??
      (intent === 'REPAYMENT' && customer && customer.balance > 0 ? customer.balance : 100);
    const note =
      parsed.note ||
      (intent === 'REPAYMENT'
        ? 'Cash / UPI Repayment'
        : hasItems
          ? parsed.items!.map((i) => `${i.qty} ${i.unit} ${i.itemName}`).join(', ')
          : 'Kirana Udhaar');

    const draft: PendingDraft = {
      id: `draft_${Date.now()}`,
      idempotencyKey: `ui_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
      intent,
      rawText: parsed.rawText,
      customerQuery: parsed.customerQuery || customer?.name || '',
      matchedCustomers: customer ? [customer] : [],
      selectedCustomerId: customer?.id ?? null,
      amount,
      note,
      source: 'voice',
      items: parsed.items,
      paymentMode: parsed.paymentModeHint ?? (customer ? 'udhaar' : 'cash'),
    };
    setDraftAmount(String(amount));
    setDraftNote(note);
    setDraftItems(parsed.items ?? []);
    setDraftPaymentMode(parsed.paymentModeHint ?? (customer ? 'udhaar' : 'cash'));
    setDraftPaidAmount('0.00');
    setDraftError(null);
    pushWorkflowStep({
      id: `wf_prev_${Date.now()}`,
      timestamp: new Date().toISOString(),
      kind: 'human_gate',
      toolName: 'prepare_transaction_draft',
      requiresHuman: true,
      title: `Preview ready: ${intent === 'REPAYMENT' ? '-' : '+'}${formatINR(amount)} · ${customer?.name ?? 'Walk-in'}`,
      detail: 'Awaiting human confirmation before saving to ledger.',
      sensitiveCustomer: customer?.name,
      sensitiveAmount: amount,
    });
    setStage({ kind: 'confirm', draft });
  };

  const applyParsedToStage = (parsed: ParsedVoiceCommand) => {
    setRevealStageDetails(false);
    setDraftError(null);
    setNewCustError(null);

    const hasItems = isPersistentCloud && (parsed.items?.length ?? 0) > 0;
    if (parsed.intent === 'UNKNOWN' && !parsed.customerQuery && !hasItems) {
      setMicNotice(
        anyPrivacy
          ? 'Enter or speak a customer name and amount to build a draft.'
          : 'Try saying or typing a customer name and amount, e.g. "Ramesh ki 500 udhaar add cheyyi".',
      );
      return;
    }

    if (hasItems && !parsed.customerQuery && (parsed.paymentModeHint === 'cash' || parsed.paymentModeHint === 'upi')) {
      openStageForCustomer(null, parsed);
      return;
    }

    const match = findMatchingCustomers(parsed.customerQuery, customers);

    if (match.status === 'ambiguous') {
      setSessionMetrics((m) => ({ ...m, exceptionsCaught: m.exceptionsCaught + 1 }));
      pushWorkflowStep({
        id: `wf_amb_${Date.now()}`,
        timestamp: new Date().toISOString(),
        kind: 'exception',
        toolName: 'lookup_customer',
        requiresHuman: true,
        title: `Duplicate name "${parsed.customerQuery}" (${match.matches.length} matches)`,
        detail: `Paused for human selection: ${match.matches.map((m) => `${m.name} (${m.tag})`).join(' vs ')}`,
        sensitiveCustomer: parsed.customerQuery,
      });
      setStage({ kind: 'ambiguous', parsed, matches: match.matches });
      return;
    }

    if (match.status === 'not_found') {
      setSessionMetrics((m) => ({ ...m, exceptionsCaught: m.exceptionsCaught + 1 }));
      pushWorkflowStep({
        id: `wf_nf_${Date.now()}`,
        timestamp: new Date().toISOString(),
        kind: 'exception',
        toolName: 'lookup_customer',
        requiresHuman: true,
        title: `Customer "${parsed.customerQuery || 'unknown'}" not found`,
        detail: 'Prompting shopkeeper to create a new account first.',
        sensitiveCustomer: parsed.customerQuery,
      });
      setNewCustName(parsed.customerQuery || '');
      setNewCustTag('');
      setNewCustPhone('');
      setStage({ kind: 'not_found', parsed });
      return;
    }

    openStageForCustomer(match.matches[0], parsed);
  };

  const runOfflineParse = (rawInput: string) => {
    const trimmed = rawInput.trim();
    if (!trimmed) {
      setMicNotice('Speak or type a Telugu, Hindi, Hinglish, or English command first.');
      return;
    }

    setMicNotice(null);
    const hasInlineCorrection = /(?:—|--|\bsorry\b|\bwait\b|\bnahi\b|\bkaadu\b)/i.test(trimmed);
    const normalizedForLocal = hasInlineCorrection
      ? trimmed.replace(/.*?(?:—|--|\bsorry\b|\bwait\b|\bnahi\b|\bkaadu\b)[,\s]*/i, '')
      : trimmed;

    if (hasInlineCorrection) {
      setSessionMetrics((m) => ({ ...m, interruptionsHandled: m.interruptionsHandled + 1 }));
      pushWorkflowStep({
        id: `wf_corr_${Date.now()}`,
        timestamp: new Date().toISOString(),
        kind: 'interrupted',
        title: 'Spoken self-correction applied',
        detail: `Resolved revised instruction: "${trimmed}"`,
      });
    } else {
      pushWorkflowStep({
        id: `wf_in_${Date.now()}`,
        timestamp: new Date().toISOString(),
        kind: 'voice_input',
        title: 'Captured voice/text intent',
        detail: trimmed,
        latencyMs: 3,
      });
    }

    const parsed = parseVoiceCommandWithCatalog(
      normalizedForLocal.trim() || trimmed,
      catalogItems,
    );
    if (!parsed.customerQuery) {
      const fullParsed = parseVoiceCommandWithCatalog(trimmed, catalogItems);
      if (fullParsed.customerQuery) {
        parsed.customerQuery = fullParsed.customerQuery;
      }
    }
    applyParsedToStage(parsed);
  };

  const runParse = async (rawInput: string) => {
    const trimmed = rawInput.trim();
    if (!trimmed) {
      setMicNotice('Speak or type a Telugu, Hindi, Hinglish, or English command first.');
      return;
    }

    setMicNotice(null);
    if (engineMode === 'gemini_live' && liveAgent.serverConfigured) {
      const sent = await liveAgent.sendTextTurn(trimmed);
      if (sent) {
        pushWorkflowStep({
          id: `wf_live_in_${Date.now()}`,
          timestamp: new Date().toISOString(),
          kind: 'voice_input',
          title: 'Sent turn to Gemini Live agent',
          detail: trimmed,
        });
        return;
      }
      runOfflineParse(trimmed);
      return;
    }

    runOfflineParse(trimmed);
  };

  const toggleListening = async () => {
    if (engineMode === 'gemini_live' && liveAgent.serverConfigured) {
      if (liveAgent.liveState === 'live' || liveAgent.liveState === 'speaking' || liveAgent.micActive) {
        liveAgent.disconnect();
        return;
      }
      setMicNotice(null);
      const started = await liveAgent.startVoiceSession();
      if (started) {
        pushWorkflowStep({
          id: `wf_mic_${Date.now()}`,
          timestamp: new Date().toISOString(),
          kind: 'voice_input',
          title: 'Started Gemini Live 16kHz audio stream',
          detail: 'Listening for Telugu, Hindi, Tenglish, or English speech with barge-in.',
        });
      }
      return;
    }

    if (listening && recognitionRef.current) {
      recognitionRef.current.stop();
      setListening(false);
      return;
    }

    const sw = window as SpeechWindow;
    const SR = sw.SpeechRecognition || sw.webkitSpeechRecognition;
    if (!SR) {
      setMicNotice(
        'Browser speech recognition (Web Speech API) is unavailable here. Type a command or tap an example phrase below.',
      );
      return;
    }

    setMicNotice(null);
    const recognition = new SR();
    recognition.lang = lang === 'te' ? 'te-IN' : 'en-IN';
    recognition.interimResults = false;
    recognition.maxAlternatives = 1;

    recognition.onresult = (event) => {
      const transcript = event.results?.[0]?.[0]?.transcript ?? '';
      if (transcript) {
        setCommandText(transcript);
        void runParse(transcript);
      }
    };

    recognition.onerror = (event) => {
      setListening(false);
      if (event.error === 'not-allowed') {
        setMicNotice('Microphone access blocked. Allow mic permission in browser settings or type below.');
      } else {
        setMicNotice('Could not capture voice via browser speech recognition. Type or tap an example phrase.');
      }
    };

    recognition.onend = () => {
      setListening(false);
    };

    recognitionRef.current = recognition;
    try {
      recognition.start();
      setListening(true);
    } catch {
      setListening(false);
      setMicNotice('Could not start microphone in this browser context. Type a command or tap an example.');
    }
  };

  const handleSampleClick = (sampleText: string, sampleLang: 'te-en' | 'te' | 'en') => {
    setLang(sampleLang);
    setCommandText(sampleText);
    void runParse(sampleText);
  };

  const saleBillTotalPaise = useMemo(() => {
    let total = 0n;
    for (const item of draftItems) {
      const qtyMilli = parseQtyMilli(item.qty) ?? 0n;
      const unitPricePaise = parseMoneyPaise(item.unitPrice) ?? 0n;
      if (qtyMilli > 0n && unitPricePaise >= 0n) {
        total += computeLineTotalPaise(qtyMilli, unitPricePaise);
      }
    }
    return total;
  }, [draftItems]);

  const handleConfirmSave = async () => {
    if (stage.kind !== 'confirm' || savingDraft) return;
    const customer = stage.draft.selectedCustomerId
      ? customers.find((c) => c.id === stage.draft.selectedCustomerId) ?? null
      : null;

    if (stage.draft.intent === 'SALE' && isPersistentCloud) {
      if (draftItems.length === 0) {
        setDraftError(
          formatPrivacySafeBanner('save_error', privacy, {
            errorMessage: 'Add at least one item to create a bill.',
          }),
        );
        return;
      }
      if ((draftPaymentMode === 'udhaar' || draftPaymentMode === 'mixed') && !customer) {
        setDraftError(
          formatPrivacySafeBanner('save_error', privacy, {
            errorMessage: 'Credit or mixed payment bills require a selected customer.',
          }),
        );
        return;
      }

      setSavingDraft(true);
      setDraftError(null);
      try {
        const saleItems = draftItems.map((i) => ({ item_id: i.itemId, qty: i.qty }));
        const totalStr = formatMoneyPaise(saleBillTotalPaise);
        const paidAmountStr =
          draftPaymentMode === 'mixed'
            ? draftPaidAmount
            : draftPaymentMode === 'udhaar'
              ? '0.00'
              : totalStr;
        const paidPaise = parseMoneyPaise(paidAmountStr) ?? 0n;
        const udhaarPaise =
          draftPaymentMode === 'udhaar'
            ? saleBillTotalPaise
            : draftPaymentMode === 'mixed'
              ? saleBillTotalPaise - paidPaise
              : 0n;

        const updated = await onConfirmTransaction({
          idempotencyKey: stage.draft.idempotencyKey,
          customerId: customer?.id ?? null,
          type: 'udhaar',
          amount: Number(formatMoneyPaise(udhaarPaise > 0n ? udhaarPaise : saleBillTotalPaise)),
          note: draftNote.trim() || draftItems.map((i) => `${i.qty} ${i.unit} ${i.itemName}`).join(', '),
          source: stage.draft.source,
          transcript: stage.draft.rawText,
          language: lang,
          saleItems,
          paymentMode: draftPaymentMode,
          paidAmount: draftPaymentMode === 'mixed' ? paidAmountStr : undefined,
        });

        setSavedTick((t) => t + 1);
        setSessionMetrics((m) => ({
          ...m,
          transactionsCompleted: m.transactionsCompleted + 1,
          manualTimeSavedSec: m.manualTimeSavedSec + 45,
        }));
        pushWorkflowStep({
          id: `wf_saved_${Date.now()}`,
          timestamp: new Date().toISOString(),
          kind: 'committed',
          toolName: 'confirm_and_commit_draft',
          title: `Committed bill to ${storageMode.toUpperCase()}: ${updated.name}`,
          detail: `Updated due: ${formatINR(updated.balance)}`,
          sensitiveCustomer: updated.name,
          sensitiveAmount: updated.balance,
        });
        setStage({
          kind: 'saved',
          customerName: updated.name,
          type: 'udhaar',
          amount: Number(formatMoneyPaise(udhaarPaise > 0n ? udhaarPaise : saleBillTotalPaise)),
          newBalance: updated.balance,
        });
      } catch (err) {
        const msg = formatReadableError(err, 'Could not save bill.');
        setSessionMetrics((m) => ({ ...m, exceptionsCaught: m.exceptionsCaught + 1 }));
        setDraftError(formatPrivacySafeBanner('save_error', privacy, { errorMessage: msg }));
      } finally {
        setSavingDraft(false);
      }
      return;
    }

    if (!customer) {
      setDraftError(
        formatPrivacySafeBanner('save_error', privacy, {
          errorMessage: 'Selected customer could not be found. Cancel and retry.',
        }),
      );
      return;
    }

    const numericAmount = Math.round(Number(draftAmount));
    if (!Number.isFinite(numericAmount) || numericAmount <= 0) {
      setDraftError(
        formatPrivacySafeBanner('save_error', privacy, {
          errorMessage: 'Enter a valid amount greater than ₹0.',
        }),
      );
      return;
    }

    const txType: TransactionType = stage.draft.intent === 'REPAYMENT' ? 'repayment' : 'udhaar';
    if (txType === 'repayment' && numericAmount > customer.balance) {
      setDraftError(
        formatPrivacySafeBanner('save_error', privacy, {
          errorMessage: `Repayment of ${formatINR(numericAmount)} exceeds ${customer.name}'s current due of ${formatINR(customer.balance)}.`,
        }),
      );
      return;
    }

    setSavingDraft(true);
    setDraftError(null);
    try {
      const updated = await onConfirmTransaction({
        idempotencyKey: stage.draft.idempotencyKey,
        customerId: customer.id,
        type: txType,
        amount: numericAmount,
        amountDecimal: `${numericAmount}.00`,
        note: draftNote.trim() || (txType === 'repayment' ? 'Cash / UPI Repayment' : 'Kirana Udhaar'),
        source: stage.draft.source,
        transcript: stage.draft.rawText,
        language: lang,
      });

      setSavedTick((t) => t + 1);
      setSessionMetrics((m) => ({
        ...m,
        transactionsCompleted: m.transactionsCompleted + 1,
        manualTimeSavedSec: m.manualTimeSavedSec + 45,
      }));
      pushWorkflowStep({
        id: `wf_saved_${Date.now()}`,
        timestamp: new Date().toISOString(),
        kind: 'committed',
        toolName: 'confirm_and_commit_draft',
        title: `Committed ${txType} to ${storageMode.toUpperCase()}: ${updated.name}`,
        detail: `${txType === 'repayment' ? '-' : '+'}${formatINR(numericAmount)} · New due: ${formatINR(updated.balance)}`,
        sensitiveCustomer: updated.name,
        sensitiveAmount: numericAmount,
      });
      setStage({
        kind: 'saved',
        customerName: updated.name,
        type: txType,
        amount: numericAmount,
        newBalance: updated.balance,
      });
    } catch (err) {
      const msg = formatReadableError(err, 'Could not save ledger entry.');
      setSessionMetrics((m) => ({ ...m, exceptionsCaught: m.exceptionsCaught + 1 }));
      setDraftError(formatPrivacySafeBanner('save_error', privacy, { errorMessage: msg }));
    } finally {
      setSavingDraft(false);
    }
  };

  const handleCreateAndContinue = async () => {
    if (stage.kind !== 'not_found' || savingDraft) return;
    const check = validateCustomerInput(newCustName, newCustPhone);
    if (!check.valid) {
      setNewCustError(
        anyPrivacy
          ? 'Check the customer name and optional 10-digit phone number.'
          : check.error || 'Invalid customer details.',
      );
      return;
    }
    setSavingDraft(true);
    setNewCustError(null);
    try {
      const created = await onCreateCustomer({
        name: newCustName.trim(),
        tag: newCustTag.trim() || 'Walk-in Customer',
        phone: newCustPhone.trim(),
      });
      openStageForCustomer(created, stage.parsed);
    } catch (err) {
      const msg = formatReadableError(err, 'Could not create customer.');
      setNewCustError(anyPrivacy ? 'Could not create customer right now.' : msg);
    } finally {
      setSavingDraft(false);
    }
  };

  const activeDraftCustomer =
    stage.kind === 'confirm' && stage.draft.selectedCustomerId
      ? customers.find((c) => c.id === stage.draft.selectedCustomerId) ?? null
      : null;
  const activeDraftCustomerIndex = activeDraftCustomer
    ? Math.max(0, customers.findIndex((c) => c.id === activeDraftCustomer.id))
    : 0;

  const isSaleDraft = stage.kind === 'confirm' && stage.draft.intent === 'SALE' && isPersistentCloud;
  const salePaidPaise =
    draftPaymentMode === 'mixed'
      ? parseMoneyPaise(draftPaidAmount) ?? 0n
      : draftPaymentMode === 'udhaar'
        ? 0n
        : saleBillTotalPaise;
  const saleUdhaarPaise =
    saleBillTotalPaise > salePaidPaise ? saleBillTotalPaise - salePaidPaise : 0n;

  const previewAmount = isSaleDraft
    ? Number(formatMoneyPaise(saleUdhaarPaise))
    : Math.max(0, Math.round(Number(draftAmount) || 0));
  const projectedBalance =
    activeDraftCustomer && stage.kind === 'confirm'
      ? stage.draft.intent === 'REPAYMENT'
        ? Math.max(0, activeDraftCustomer.balance - previewAmount)
        : activeDraftCustomer.balance + previewAmount
      : 0;

  const balanceCustomer =
    stage.kind === 'balance' ? customers.find((c) => c.id === stage.customer.id) ?? stage.customer : null;
  const balanceCustomerIndex = balanceCustomer
    ? Math.max(0, customers.findIndex((c) => c.id === balanceCustomer.id))
    : 0;
  const balanceHistory = balanceCustomer
    ? transactions.filter((t) => t.customerId === balanceCustomer.id).slice(0, 3)
    : [];

  const isCapturing = listening || liveAgent.micActive;
  const isSpeaking = liveAgent.liveState === 'speaking';
  const activeEnergy = liveAgent.micActive
    ? Math.max(0.25, liveAgent.micLevel)
    : isCapturing || isSpeaking
      ? 0.65
      : 0.14;

  return (
    <div id="dd-voice" className="grid items-start gap-6 lg:grid-cols-[0.95fr_1.05fr]">
      {/* Left Column: Voice Capture Studio */}
      <div className="space-y-5">
        {/* 3-Step Workflow Stepper */}
        <ol
          className="dd-card grid grid-cols-3 gap-2 p-2.5"
          aria-label="Voice entry workflow"
        >
          {TRACKER_STEPS.map(({ label, Icon }, i) => {
            const reached = stepIndex >= i;
            const current = stepIndex === i;
            return (
              <li
                key={label}
                className={`flex items-center justify-center gap-1.5 rounded-xl px-2.5 py-2 text-xs font-semibold transition-colors ${
                  current
                    ? 'bg-slate-900 text-white'
                    : reached
                      ? 'bg-emerald-50 text-emerald-800'
                      : 'bg-slate-50 text-slate-500'
                }`}
              >
                <Icon className="h-4 w-4 shrink-0" />
                <span>{label}</span>
              </li>
            );
          })}
        </ol>

        {/* Controls Card */}
        <div className="dd-card-elevated p-5">
          {/* Engine Mode + Spoken Output Row */}
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-(--dd-border) pb-3.5">
            <div className="flex flex-wrap gap-1.5" role="group" aria-label="Voice engine mode">
              <button
                type="button"
                onClick={() => setEngineMode('gemini_live')}
                className={`inline-flex min-h-[36px] items-center gap-1.5 rounded-xl border px-3 py-1 text-xs font-semibold transition-colors ${
                  engineMode === 'gemini_live'
                    ? 'border-emerald-300 bg-emerald-50 text-emerald-800'
                    : 'border-(--dd-border) bg-white text-slate-600'
                }`}
              >
                <Radio className="h-3.5 w-3.5" />
                Gemini Live Audio
              </button>
              <button
                type="button"
                onClick={() => {
                  liveAgent.disconnect();
                  setEngineMode('offline');
                }}
                className={`min-h-[36px] rounded-xl border px-3 py-1 text-xs font-semibold transition-colors ${
                  engineMode === 'offline'
                    ? 'border-slate-900 bg-slate-900 text-white'
                    : 'border-(--dd-border) bg-white text-slate-600'
                }`}
              >
                Offline Parser
              </button>
            </div>

            <button
              type="button"
              onClick={toggleVoiceReadback}
              aria-pressed={voiceReadback && !anyPrivacy}
              className={`inline-flex min-h-[36px] items-center gap-1.5 rounded-xl border px-3 py-1 text-xs font-semibold transition-colors ${
                anyPrivacy || !voiceReadback
                  ? 'border-amber-200 bg-amber-50 text-amber-800'
                  : 'border-(--dd-border) bg-white text-slate-700'
              }`}
            >
              {anyPrivacy || !voiceReadback ? (
                <VolumeX className="h-3.5 w-3.5" />
              ) : (
                <Volume2 className="h-3.5 w-3.5" />
              )}
              {anyPrivacy ? 'Muted (Privacy)' : voiceReadback ? 'Readback: ON' : 'Readback: OFF'}
            </button>
          </div>

          {/* Language Switcher */}
          <div className="mt-3.5 flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap gap-1.5" role="group" aria-label="Voice language">
              {[
                { id: 'te-en' as const, label: 'Tenglish · Hinglish' },
                { id: 'te' as const, label: 'తెలుగు' },
                { id: 'en' as const, label: 'English / Hindi' },
              ].map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setLang(opt.id)}
                  className={`min-h-[36px] whitespace-nowrap rounded-lg border px-2.5 py-1 text-xs font-semibold transition-colors ${
                    lang === opt.id
                      ? 'border-slate-900 bg-slate-900 text-white'
                      : 'border-(--dd-border) bg-(--dd-bg) text-slate-700'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>

            <span
              className={`rounded-md border px-2 py-1 text-[11px] font-semibold ${
                engineMode === 'gemini_live' && liveAgent.serverConfigured
                  ? isCapturing || isSpeaking
                    ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                    : 'border-(--dd-border) bg-(--dd-bg) text-slate-700'
                  : 'border-amber-200 bg-amber-50 text-amber-800'
              }`}
            >
              {engineMode === 'gemini_live'
                ? liveAgent.serverConfigured === false
                  ? 'Offline fallback ready'
                  : isSpeaking
                    ? 'Agent speaking'
                    : liveAgent.liveState === 'live'
                      ? 'Live 16kHz'
                      : liveAgent.liveState === 'connecting'
                        ? 'Connecting...'
                        : 'Gemini 3.8 Live'
                : 'Local Parser'}
            </span>
          </div>

          {/* Animated Waveform Visualizer */}
          <div className="mt-4 rounded-2xl border border-(--dd-border) bg-(--dd-bg) p-4">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] font-semibold tracking-wider uppercase text-slate-500">
                {isCapturing
                  ? 'Listening · Speak naturally'
                  : isSpeaking
                    ? 'Agent replying · Tap mic to interrupt'
                    : liveAgent.liveState === 'connecting'
                      ? 'Opening secure audio session...'
                      : 'Ready for voice or text command'}
              </span>
              {liveAgent.micActive && (
                <span className="text-[11px] font-semibold text-emerald-700 tabular-nums">16 kHz PCM</span>
              )}
            </div>

            <div
              className="mt-3 flex h-12 items-center justify-center gap-1.5"
              aria-hidden="true"
            >
              {WAVEFORM_WEIGHTS.map((weight, idx) => {
                const targetHeight = Math.max(
                  6,
                  Math.round(weight * activeEnergy * 42),
                );
                return (
                  <motion.span
                    key={idx}
                    className={`w-1.5 rounded-full ${
                      isCapturing
                        ? 'bg-emerald-600'
                        : isSpeaking
                          ? 'bg-slate-900'
                          : 'bg-slate-300'
                    }`}
                    animate={
                      reduced
                        ? { height: targetHeight }
                        : isCapturing || isSpeaking
                          ? { height: [Math.max(8, targetHeight * 0.45), targetHeight, Math.max(8, targetHeight * 0.55)] }
                          : { height: 8 }
                    }
                    transition={
                      isCapturing || isSpeaking
                        ? {
                            repeat: Infinity,
                            duration: 0.75 + (idx % 4) * 0.14,
                            ease: 'easeInOut',
                          }
                        : { duration: 0.2 }
                    }
                  />
                );
              })}
            </div>

            {/* Primary Voice Trigger + Spacious Command Input */}
            <div className="mt-4 space-y-2.5">
              <button
                type="button"
                onClick={toggleListening}
                aria-pressed={isCapturing}
                aria-label={isCapturing ? 'Stop live voice capture' : 'Start live voice capture'}
                className={`flex min-h-[48px] w-full items-center justify-center gap-2 rounded-xl px-4 py-2.5 text-sm font-semibold transition-colors ${
                  isCapturing
                    ? 'bg-red-600 text-white hover:bg-red-700'
                    : 'bg-emerald-600 text-white hover:bg-emerald-700'
                }`}
              >
                {isCapturing ? (
                  <MicOff className="h-4 w-4 animate-pulse" />
                ) : (
                  <Mic className="h-4 w-4" />
                )}
                {liveAgent.micActive
                  ? 'Stop Live Mic'
                  : listening
                    ? 'Listening...'
                    : engineMode === 'gemini_live' && liveAgent.serverConfigured
                      ? 'Start Live Voice'
                      : 'Speak Voice Command'}
              </button>

              <form
                className="flex gap-2"
                onSubmit={(e) => {
                  e.preventDefault();
                  void runParse(commandText);
                }}
              >
                <label htmlFor="dd-voice-input" className="sr-only">
                  Voice or text command
                </label>
                <input
                  id="dd-voice-input"
                  type={anyPrivacy ? 'password' : 'text'}
                  value={commandText}
                  onChange={(e) => setCommandText(e.target.value)}
                  placeholder={
                    anyPrivacy
                      ? 'Command masked in privacy mode'
                      : 'Or type: "Ramesh ki 500—sorry 750 udhaar add cheyyi"'
                  }
                  className="min-h-[46px] min-w-0 flex-1 rounded-xl border border-(--dd-border) bg-white px-3.5 py-2 text-sm font-medium text-slate-900 placeholder:text-slate-400"
                />
                <button
                  type="submit"
                  className="inline-flex min-h-[46px] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-xl bg-slate-900 px-4 py-2 text-sm font-semibold text-white transition-colors hover:bg-slate-800"
                >
                  <Send className="h-3.5 w-3.5" />
                  {engineMode === 'gemini_live' && liveAgent.serverConfigured ? 'Send' : 'Parse'}
                </button>
              </form>
            </div>
          </div>

          {/* Error & Retry Notice */}
          {(micNotice || liveAgent.liveError) && (
            <div
              role="alert"
              className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs text-red-800"
            >
              <span className="flex items-start gap-2 font-medium">
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-red-600" />
                <span>{liveAgent.liveError || micNotice}</span>
              </span>
              <div className="flex gap-2">
                {engineMode === 'gemini_live' && (
                  <button
                    type="button"
                    onClick={() => {
                      liveAgent.disconnect();
                      setEngineMode('offline');
                      setMicNotice(null);
                      if (commandText.trim()) runOfflineParse(commandText);
                    }}
                    className="rounded-lg border border-red-200 bg-white px-2.5 py-1 text-[11px] font-semibold text-red-700 hover:bg-red-50"
                  >
                    Use Offline Parser
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => {
                    setMicNotice(null);
                    void toggleListening();
                  }}
                  className="inline-flex items-center gap-1 rounded-lg bg-red-600 px-2.5 py-1 text-[11px] font-semibold text-white"
                >
                  <RotateCcw className="h-3 w-3" />
                  Retry
                </button>
              </div>
            </div>
          )}

          {/* Quick Example Phrases */}
          <div className="mt-4">
            <p className="text-[11px] font-semibold tracking-wider uppercase text-slate-500">
              Sample phrases · Telugu, Hindi, Tenglish &amp; English
            </p>
            <div className="mt-2 grid gap-2 sm:grid-cols-2">
              {VOICE_SAMPLES.map((sample, idx) => (
                <button
                  key={sample.id}
                  type="button"
                  aria-label={
                    anyPrivacy
                      ? `Example command #${idx + 1} (${sample.label}, text hidden while privacy masking is active)`
                      : `Test example: ${sample.text}`
                  }
                  onClick={() => handleSampleClick(sample.text, sample.lang)}
                  className="rounded-xl border border-(--dd-border) bg-white px-3 py-2.5 text-left text-xs transition-colors hover:border-slate-300 hover:bg-(--dd-bg)"
                >
                  <span className="block text-[10px] font-semibold uppercase text-slate-500">
                    {sample.label}
                  </span>
                  <span className="mt-0.5 block font-semibold text-slate-800">
                    {anyPrivacy ? 'Sample phrase hidden in privacy mode' : `“${sample.text}”`}
                  </span>
                </button>
              ))}
            </div>
          </div>
        </div>
      </div>

      {/* Right Column: Verification & Transaction Confirmation Stage */}
      <div>
        <div className="dd-card-elevated relative overflow-hidden p-5 sm:p-6">
          {/* Header Strip */}
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-(--dd-border) pb-4">
            <div>
              <p className="text-[11px] font-semibold tracking-wider uppercase text-slate-500">
                Verification &amp; Confirmation
              </p>
              <p className="text-xs text-slate-600">
                Nothing saves until you review and confirm
              </p>
            </div>

            <div className="relative rounded-xl border border-(--dd-border) bg-(--dd-bg) px-3.5 py-2 text-right">
              <p className="text-[10px] font-semibold uppercase text-slate-500">
                Total Receivable
              </p>
              <p
                className="text-lg font-bold text-slate-900 tabular-nums"
                aria-label={getAccessibleBalanceLabel(totalReceivable, 'Total Udhaar Receivable', privacy.maskAmounts)}
              >
                {privacy.maskAmounts ? (
                  '₹ •••••'
                ) : (
                  <RollingNumber
                    value={formatINR(totalReceivable)}
                    ariaLabel={getAccessibleBalanceLabel(totalReceivable, 'Total Udhaar Receivable', false)}
                  />
                )}
              </p>
              <AnimatePresence>
                {savedTick > 0 && !reduced && (
                  <motion.span
                    key={savedTick}
                    className="pointer-events-none absolute -top-2.5 right-2 rounded-md bg-emerald-600 px-2 py-0.5 text-[10px] font-bold text-white"
                    initial={{ opacity: 0, y: 12 }}
                    animate={{ opacity: [0, 1, 1, 0], y: [12, -4, -10, -16] }}
                    transition={{ duration: 1.3, ease: EASE_OUT }}
                  >
                    Saved
                  </motion.span>
                )}
              </AnimatePresence>
            </div>
          </div>

          {/* Interactive Stage */}
          <div className="mt-5 min-h-[290px]">
            <AnimatePresence mode="wait">
              {stage.kind === 'idle' && (
                <motion.div
                  key="idle"
                  initial={{ opacity: 0, y: 8 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -8 }}
                  transition={{ duration: 0.2 }}
                  className="rounded-2xl border border-(--dd-border) bg-(--dd-bg)/60 p-5"
                >
                  <span className="inline-flex items-center gap-1.5 rounded-md bg-emerald-50 px-2.5 py-1 text-[11px] font-semibold text-emerald-800">
                    <VolumeX className="h-3.5 w-3.5" />
                    Voice In · Quiet Visual Out
                  </span>
                  <h2 className="dd-heading mt-3 text-xl font-bold text-slate-900">
                    Speak or tap an example to preview
                  </h2>
                  <p className="mt-1.5 text-sm text-slate-600">
                    {anyPrivacy
                      ? 'Example phrases and balances are masked. Parsing opens a private confirmation preview before writing.'
                      : 'Try duplicate-name disambiguation (“Ramesh ki 500 udhaar add cheyyi”) or spoken corrections (“Suresh 200—sorry 150 ichadu”).'}
                  </p>

                  <div className="mt-4 grid gap-2.5 sm:grid-cols-2">
                    <button
                      type="button"
                      onClick={() => handleSampleClick('Kiran ki 150 rice udhaar rayi', 'te-en')}
                      aria-label={
                        anyPrivacy
                          ? 'Test example udhaar entry (text hidden in privacy mode)'
                          : 'Test example: Kiran ki 150 rice udhaar rayi'
                      }
                      className="rounded-xl border border-amber-200 bg-amber-50/70 p-3.5 text-left transition-colors hover:bg-amber-50"
                    >
                      <span className="block text-[10px] font-semibold uppercase text-amber-800">
                        Quick Demo · Add Udhaar
                      </span>
                      <span className="mt-1 block text-xs font-bold text-slate-900">
                        {anyPrivacy ? 'Sample hidden in privacy mode' : '“Kiran ki 150 rice udhaar rayi”'}
                      </span>
                    </button>
                    <button
                      type="button"
                      onClick={() => handleSampleClick('Suresh 200 rupees ichadu', 'te-en')}
                      aria-label={
                        anyPrivacy
                          ? 'Test example repayment entry (text hidden in privacy mode)'
                          : 'Test example: Suresh 200 rupees ichadu'
                      }
                      className="rounded-xl border border-emerald-200 bg-emerald-50/70 p-3.5 text-left transition-colors hover:bg-emerald-50"
                    >
                      <span className="block text-[10px] font-semibold uppercase text-emerald-800">
                        Quick Demo · Repayment
                      </span>
                      <span className="mt-1 block text-xs font-bold text-slate-900">
                        {anyPrivacy ? 'Sample hidden in privacy mode' : '“Suresh 200 rupees ichadu”'}
                      </span>
                    </button>
                  </div>
                </motion.div>
              )}

              {stage.kind === 'ambiguous' && (
                <motion.div
                  key="ambiguous"
                  initial={{ opacity: 0, y: 10 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -10 }}
                  transition={{ duration: 0.2 }}
                  className="rounded-2xl border border-amber-300 bg-amber-50/50 p-5"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5 rounded-md bg-amber-100 px-2.5 py-1 text-[11px] font-bold text-amber-900">
                      <AlertCircle className="h-3.5 w-3.5" />
                      DUPLICATE NAME DETECTED
                    </span>
                    <div className="flex items-center gap-3">
                      {anyPrivacy && (
                        <button
                          type="button"
                          onClick={() => setRevealStageDetails((r) => !r)}
                          className="rounded-lg border border-(--dd-border) bg-white px-2.5 py-1 text-xs font-semibold text-slate-700"
                        >
                          {revealStageDetails ? 'Hide details' : 'Reveal to choose'}
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => setStage({ kind: 'idle' })}
                        className="text-xs font-semibold text-slate-600 hover:text-slate-900"
                      >
                        Cancel
                      </button>
                    </div>
                  </div>

                  <h3 className="dd-heading mt-3 text-xl font-bold text-slate-900">
                    {effectiveHideDetails
                      ? 'Multiple matching accounts'
                      : `Which “${stage.parsed.customerQuery}”?`}
                  </h3>
                  <p className="mt-1 text-xs text-slate-600">
                    {maskTranscript(stage.parsed.rawText, effectivePrivacy)} — select the exact customer:
                  </p>

                  <div className="mt-4 space-y-2.5">
                    {stage.matches.map((cust, idx) => (
                      <button
                        key={cust.id}
                        type="button"
                        aria-label={getAccessibleCustomerSummary(cust, idx, effectivePrivacy)}
                        onClick={() => {
                          pushWorkflowStep({
                            id: `wf_pick_${Date.now()}`,
                            timestamp: new Date().toISOString(),
                            kind: 'human_gate',
                            toolName: 'select_ambiguous_customer',
                            requiresHuman: true,
                            title: `Human resolved: ${cust.name} (${cust.tag})`,
                            detail: 'Proceeded to confirmation preview.',
                            sensitiveCustomer: cust.name,
                          });
                          openStageForCustomer(cust, stage.parsed);
                        }}
                        className="flex min-h-[56px] w-full items-center justify-between gap-4 rounded-xl border border-(--dd-border) bg-white px-4 py-3 text-left transition-colors hover:border-slate-400"
                      >
                        <div>
                          <p className="text-sm font-bold text-slate-900">
                            {maskCustomerName(cust.name, idx, effectiveHideDetails)}
                          </p>
                          <p className="text-xs text-slate-500">
                            {maskContactDetails(cust.tag, cust.phone, effectiveHideDetails)}
                          </p>
                        </div>
                        <div className="text-right tabular-nums">
                          <p className="text-[10px] font-semibold uppercase text-slate-400">Current Due</p>
                          <p className="text-sm font-bold text-slate-900">
                            {formatMaskedINR(cust.balance, effectiveMaskAmounts)}
                          </p>
                        </div>
                      </button>
                    ))}
                  </div>

                  <button
                    type="button"
                    onClick={() => {
                      setNewCustName(stage.parsed.customerQuery);
                      setNewCustTag('');
                      setNewCustPhone('');
                      setStage({ kind: 'not_found', parsed: stage.parsed });
                    }}
                    className="mt-4 inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border border-(--dd-border) bg-white px-3.5 py-2 text-xs font-semibold text-slate-800 hover:bg-slate-50"
                  >
                    <UserPlus className="h-3.5 w-3.5" />
                    {effectiveHideDetails
                      ? 'Create new customer account'
                      : `Create new customer “${stage.parsed.customerQuery}”`}
                  </button>
                </motion.div>
              )}

              {stage.kind === 'not_found' && (
                <motion.div
                  key="not_found"
                  initial={{ opacity: 0, y: 10 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -10 }}
                  transition={{ duration: 0.2 }}
                  className="rounded-2xl border border-(--dd-border) bg-(--dd-bg)/60 p-5"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="rounded-md bg-amber-100 px-2.5 py-1 text-[11px] font-bold text-amber-900">
                      NEW CUSTOMER
                    </span>
                    <div className="flex items-center gap-3">
                      {privacy.hideCustomerDetails && (
                        <button
                          type="button"
                          onClick={() => setRevealStageDetails((r) => !r)}
                          className="rounded-lg border border-(--dd-border) bg-white px-2.5 py-1 text-xs font-semibold"
                        >
                          {revealStageDetails ? 'Hide fields' : 'Reveal fields'}
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => setStage({ kind: 'idle' })}
                        className="text-xs font-semibold text-slate-600 hover:text-slate-900"
                      >
                        Cancel
                      </button>
                    </div>
                  </div>
                  <h3 className="dd-heading mt-3 text-lg font-bold text-slate-900">Add to Khata first</h3>
                  <p className="mt-1 text-xs text-slate-600">
                    {effectiveHideDetails
                      ? 'No matching account found. Add customer details to continue.'
                      : `No match found for “${stage.parsed.customerQuery || 'this customer'}”. Save their profile to preview this transaction.`}
                  </p>

                  <div className="mt-4 space-y-3">
                    <div>
                      <label htmlFor="dd-quick-name" className="block text-xs font-semibold text-slate-700">
                        Customer Name *
                      </label>
                      <input
                        id="dd-quick-name"
                        type={effectiveHideDetails ? 'password' : 'text'}
                        value={newCustName}
                        onChange={(e) => setNewCustName(e.target.value)}
                        className="mt-1 min-h-[42px] w-full rounded-xl border border-(--dd-border) bg-white px-3.5 text-sm font-medium text-slate-900"
                      />
                    </div>
                    <div className="grid gap-3 sm:grid-cols-2">
                      <div>
                        <label htmlFor="dd-quick-tag" className="block text-xs font-semibold text-slate-700">
                          Area / Shop Tag
                        </label>
                        <input
                          id="dd-quick-tag"
                          type={effectiveHideDetails ? 'password' : 'text'}
                          value={newCustTag}
                          onChange={(e) => setNewCustTag(e.target.value)}
                          placeholder={effectiveHideDetails ? 'Hidden' : 'e.g. Lane 3 · Tailor'}
                          className="mt-1 min-h-[42px] w-full rounded-xl border border-(--dd-border) bg-white px-3.5 text-sm font-medium text-slate-900"
                        />
                      </div>
                      <div>
                        <label htmlFor="dd-quick-phone" className="block text-xs font-semibold text-slate-700">
                          Phone (optional)
                        </label>
                        <input
                          id="dd-quick-phone"
                          type={effectiveHideDetails ? 'password' : 'tel'}
                          value={newCustPhone}
                          onChange={(e) => setNewCustPhone(e.target.value)}
                          placeholder={effectiveHideDetails ? 'Hidden' : '10-digit mobile'}
                          className="mt-1 min-h-[42px] w-full rounded-xl border border-(--dd-border) bg-white px-3.5 text-sm font-medium text-slate-900"
                        />
                      </div>
                    </div>

                    {newCustError && (
                      <p role="alert" className="text-xs font-semibold text-red-700">
                        {newCustError}
                      </p>
                    )}

                    <button
                      type="button"
                      onClick={handleCreateAndContinue}
                      className="inline-flex min-h-[44px] items-center gap-2 rounded-xl bg-slate-900 px-4 py-2 text-sm font-semibold text-white hover:bg-slate-800"
                    >
                      <Plus className="h-4 w-4" />
                      Create &amp; Review Transaction
                    </button>
                  </div>
                </motion.div>
              )}

              {stage.kind === 'confirm' && (activeDraftCustomer || isSaleDraft) && (
                <motion.div
                  key="confirm"
                  initial={{ opacity: 0, y: 10 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -10 }}
                  transition={{ duration: 0.2 }}
                  className="rounded-2xl border border-(--dd-border) bg-white p-5 shadow-xs"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span
                      className={`rounded-md px-2.5 py-1 text-[11px] font-bold uppercase ${
                        stage.draft.intent === 'REPAYMENT'
                          ? 'bg-emerald-50 text-emerald-800'
                          : 'bg-amber-50 text-amber-800'
                      }`}
                    >
                      {isSaleDraft
                        ? 'Itemized Bill · Preview'
                        : stage.draft.intent === 'ADD_UDHAAR'
                          ? '+ Udhaar Preview'
                          : '- Repayment Preview'}
                    </span>

                    <div className="flex flex-wrap items-center gap-2">
                      {anyPrivacy && (
                        <button
                          type="button"
                          onClick={() => setRevealStageDetails((r) => !r)}
                          className="rounded-lg border border-(--dd-border) bg-(--dd-bg) px-2.5 py-1 text-xs font-semibold text-slate-700"
                        >
                          {revealStageDetails ? 'Hide details' : 'Reveal draft'}
                        </button>
                      )}
                      {!isSaleDraft && (
                        <div className="flex items-center gap-1 rounded-xl border border-(--dd-border) bg-(--dd-bg) p-1 text-xs font-semibold">
                          <button
                            type="button"
                            onClick={() => {
                              setDraftError(null);
                              setStage({
                                kind: 'confirm',
                                draft: { ...stage.draft, intent: 'ADD_UDHAAR' },
                              });
                            }}
                            className={`rounded-lg px-2.5 py-1 transition-colors ${
                              stage.draft.intent === 'ADD_UDHAAR'
                                ? 'bg-white text-slate-900 shadow-xs'
                                : 'text-slate-500'
                            }`}
                          >
                            Udhaar
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setDraftError(null);
                              setStage({
                                kind: 'confirm',
                                draft: { ...stage.draft, intent: 'REPAYMENT' },
                              });
                            }}
                            className={`rounded-lg px-2.5 py-1 transition-colors ${
                              stage.draft.intent === 'REPAYMENT'
                                ? 'bg-white text-slate-900 shadow-xs'
                                : 'text-slate-500'
                            }`}
                          >
                            Repayment
                          </button>
                          {isPersistentCloud && catalogItems.length > 0 && (
                            <button
                              type="button"
                              onClick={() => {
                                setDraftError(null);
                                const firstItem = catalogItems[0];
                                setDraftItems([
                                  {
                                    itemId: firstItem.id,
                                    itemName: firstItem.name,
                                    unit: firstItem.unit,
                                    qty: '1.000',
                                    unitPrice: firstItem.price,
                                  },
                                ]);
                                setDraftPaymentMode('udhaar');
                                setStage({
                                  kind: 'confirm',
                                  draft: { ...stage.draft, intent: 'SALE' },
                                });
                              }}
                              className="rounded-lg px-2 py-1 text-slate-600 hover:text-slate-900"
                            >
                              + Bill Items
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                  </div>

                  {/* Customer & Transcript */}
                  <div className="mt-4 flex flex-wrap items-start justify-between gap-2 border-b border-(--dd-border) pb-3">
                    <div>
                      <p className="text-[11px] font-semibold uppercase text-slate-400">Customer</p>
                      <h3 className="dd-heading text-xl font-bold text-slate-900">
                        {activeDraftCustomer
                          ? maskCustomerName(activeDraftCustomer.name, activeDraftCustomerIndex, effectiveHideDetails)
                          : 'Walk-in Cash / UPI'}
                      </h3>
                      <p className="text-xs text-slate-500">
                        {activeDraftCustomer
                          ? maskContactDetails(activeDraftCustomer.tag, activeDraftCustomer.phone, effectiveHideDetails)
                          : 'Walk-in sales require immediate Cash or UPI payment'}
                      </p>
                    </div>
                    <p className="rounded-lg border border-(--dd-border) bg-(--dd-bg) px-2.5 py-1 text-xs italic text-slate-600">
                      {maskTranscript(stage.draft.rawText, effectivePrivacy)}
                    </p>
                  </div>

                  {/* Editable Fields */}
                  {isSaleDraft ? (
                    <div className="mt-4 space-y-3">
                      <div className="space-y-2 rounded-xl border border-(--dd-border) bg-(--dd-bg)/55 p-3">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-xs font-semibold uppercase text-slate-500">Items (DB Prices)</span>
                          {catalogItems.length > 0 && (
                            <select
                              aria-label="Add catalog item to bill"
                              value=""
                              onChange={(e) => {
                                const found = catalogItems.find((ci) => ci.id === e.target.value);
                                if (!found) return;
                                setDraftItems((prev) => [
                                  ...prev,
                                  {
                                    itemId: found.id,
                                    itemName: found.name,
                                    unit: found.unit,
                                    qty: '1.000',
                                    unitPrice: found.price,
                                  },
                                ]);
                                setDraftError(null);
                              }}
                              className="rounded-lg border border-(--dd-border) bg-white px-2.5 py-1 text-xs font-semibold text-slate-700"
                            >
                              <option value="">+ Add item...</option>
                              {catalogItems.map((ci) => (
                                <option key={ci.id} value={ci.id}>
                                  {ci.name} (₹{ci.price ?? '—'}/{ci.unit}, stock {ci.stock_qty})
                                </option>
                              ))}
                            </select>
                          )}
                        </div>

                        {draftItems.map((line, idx) => {
                          const cat = catalogItems.find((ci) => ci.id === line.itemId);
                          const qtyMilli = parseQtyMilli(line.qty) ?? 0n;
                          const pricePaise = parseMoneyPaise(line.unitPrice) ?? 0n;
                          const lineTotal = formatMoneyPaise(computeLineTotalPaise(qtyMilli, pricePaise));
                          return (
                            <div
                              key={`${line.itemId}-${idx}`}
                              className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-(--dd-border) bg-white px-3 py-2 text-xs"
                            >
                              <div>
                                <p className="font-bold text-slate-900">
                                  {effectiveHideDetails ? 'Hidden item' : line.itemName}
                                </p>
                                <p className="text-slate-500">
                                  {effectiveMaskAmounts
                                    ? 'Price hidden'
                                    : `₹${line.unitPrice ?? '—'} / ${line.unit} · Stock: ${cat?.stock_qty ?? '—'}`}
                                </p>
                              </div>
                              <div className="flex items-center gap-2">
                                <input
                                  type={effectiveMaskAmounts ? 'password' : 'number'}
                                  step="0.5"
                                  min="0.001"
                                  aria-label={`Quantity for ${line.itemName}`}
                                  value={line.qty}
                                  onChange={(e) => {
                                    const nextVal = e.target.value;
                                    setDraftItems((prev) =>
                                      prev.map((row, rIdx) => (rIdx === idx ? { ...row, qty: nextVal } : row)),
                                    );
                                    setDraftError(null);
                                  }}
                                  className="w-20 rounded-lg border border-(--dd-border) bg-(--dd-bg) px-2 py-1 text-right font-bold tabular-nums"
                                />
                                <span className="w-16 text-right font-bold text-slate-900 tabular-nums">
                                  {effectiveMaskAmounts ? '₹ •••' : `₹${lineTotal}`}
                                </span>
                                {draftItems.length > 1 && (
                                  <button
                                    type="button"
                                    onClick={() =>
                                      setDraftItems((prev) => prev.filter((_, rIdx) => rIdx !== idx))
                                    }
                                    className="rounded-lg border border-(--dd-border) px-2 py-0.5 text-xs font-bold text-slate-600"
                                  >
                                    ×
                                  </button>
                                )}
                              </div>
                            </div>
                          );
                        })}
                      </div>

                      <div className="grid gap-3 sm:grid-cols-2">
                        <div>
                          <span className="block text-xs font-semibold text-slate-600">Payment Mode</span>
                          <div className="mt-1 flex flex-wrap gap-1.5">
                            {(['udhaar', 'cash', 'upi', 'mixed'] as const).map((mode) => (
                              <button
                                key={mode}
                                type="button"
                                onClick={() => {
                                  setDraftPaymentMode(mode);
                                  setDraftError(null);
                                }}
                                className={`rounded-lg border px-2.5 py-1 text-xs font-semibold uppercase ${
                                  draftPaymentMode === mode
                                    ? 'border-slate-900 bg-slate-900 text-white'
                                    : 'border-(--dd-border) bg-white text-slate-700'
                                }`}
                              >
                                {mode}
                              </button>
                            ))}
                          </div>
                        </div>

                        {draftPaymentMode === 'mixed' ? (
                          <div>
                            <label htmlFor="dd-paid-now" className="block text-xs font-semibold text-slate-600">
                              Paid Now (₹)
                            </label>
                            <input
                              id="dd-paid-now"
                              type={effectiveMaskAmounts ? 'password' : 'number'}
                              step="0.01"
                              min="0.01"
                              value={draftPaidAmount}
                              onChange={(e) => {
                                setDraftPaidAmount(e.target.value);
                                setDraftError(null);
                              }}
                              className="mt-1 min-h-[40px] w-full rounded-xl border border-(--dd-border) bg-(--dd-bg) px-3 text-base font-bold tabular-nums"
                            />
                          </div>
                        ) : (
                          <div>
                            <span className="block text-xs font-semibold text-slate-600">Bill Total</span>
                            <p className="mt-1 text-xl font-bold text-slate-900 tabular-nums">
                              {effectiveMaskAmounts ? '₹ •••••' : `₹${formatMoneyPaise(saleBillTotalPaise)}`}
                            </p>
                          </div>
                        )}
                      </div>
                    </div>
                  ) : (
                    <div className="mt-4 grid gap-3 sm:grid-cols-2">
                      <div>
                        <label htmlFor="dd-draft-amount" className="block text-xs font-semibold text-slate-700">
                          Amount (₹) {effectiveMaskAmounts ? '(masked)' : ''}
                        </label>
                        <input
                          id="dd-draft-amount"
                          type={effectiveMaskAmounts ? 'password' : 'number'}
                          inputMode="numeric"
                          min={1}
                          value={draftAmount}
                          onChange={(e) => {
                            setDraftAmount(e.target.value);
                            setDraftError(null);
                          }}
                          className="mt-1 min-h-[44px] w-full rounded-xl border border-(--dd-border) bg-(--dd-bg) px-3.5 text-lg font-bold text-slate-900 tabular-nums"
                        />
                      </div>
                      <div>
                        <label htmlFor="dd-draft-note" className="block text-xs font-semibold text-slate-700">
                          Items / Note {effectiveHideDetails ? '(hidden)' : ''}
                        </label>
                        <input
                          id="dd-draft-note"
                          type={effectiveHideDetails ? 'password' : 'text'}
                          value={draftNote}
                          onChange={(e) => setDraftNote(e.target.value)}
                          className="mt-1 min-h-[44px] w-full rounded-xl border border-(--dd-border) bg-(--dd-bg) px-3.5 text-sm font-medium text-slate-900"
                        />
                      </div>
                    </div>
                  )}

                  {/* Previous -> Change -> New Due Impact Strip */}
                  {activeDraftCustomer && (
                    <div className="mt-4 grid grid-cols-3 gap-2 rounded-xl border border-(--dd-border) bg-(--dd-bg) p-3 text-center tabular-nums">
                      <div>
                        <p className="text-[11px] font-medium text-slate-500">Previous</p>
                        <p
                          className="text-sm font-bold text-slate-800 sm:text-base"
                          aria-label={getAccessibleBalanceLabel(
                            activeDraftCustomer.balance,
                            'Previous balance',
                            effectiveMaskAmounts,
                          )}
                        >
                          {formatMaskedINR(activeDraftCustomer.balance, effectiveMaskAmounts)}
                        </p>
                      </div>
                      <div>
                        <p className="text-[11px] font-medium text-slate-500">Change</p>
                        <p
                          className={`text-sm font-bold sm:text-base ${
                            stage.draft.intent === 'REPAYMENT' ? 'text-emerald-700' : 'text-amber-800'
                          }`}
                          aria-label={getAccessibleBalanceLabel(previewAmount, 'Transaction change', effectiveMaskAmounts)}
                        >
                          {effectiveMaskAmounts
                            ? stage.draft.intent === 'REPAYMENT'
                              ? '-₹ •••••'
                              : '+₹ •••••'
                            : `${stage.draft.intent === 'REPAYMENT' ? '-' : '+'}${formatINR(previewAmount)}`}
                        </p>
                      </div>
                      <div>
                        <p className="text-[11px] font-medium text-slate-500">New Due</p>
                        <p
                          className="text-sm font-bold text-slate-900 sm:text-base"
                          aria-label={getAccessibleBalanceLabel(projectedBalance, 'Projected balance', effectiveMaskAmounts)}
                        >
                          {formatMaskedINR(projectedBalance, effectiveMaskAmounts)}
                        </p>
                      </div>
                    </div>
                  )}

                  {draftError && (
                    <p
                      role="alert"
                      className="mt-3 rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs font-semibold text-red-700"
                    >
                      {draftError}
                    </p>
                  )}

                  <div className="mt-5 flex flex-wrap items-center gap-2.5">
                    <button
                      type="button"
                      disabled={savingDraft}
                      onClick={handleConfirmSave}
                      className="inline-flex min-h-[46px] items-center gap-2 rounded-xl bg-emerald-600 px-5 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-emerald-700 disabled:opacity-60"
                    >
                      <Check className="h-4 w-4" strokeWidth={2.5} />
                      {savingDraft ? 'Saving...' : 'Confirm & Save'}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setDraftError(null);
                        setStage({ kind: 'idle' });
                      }}
                      className="min-h-[46px] rounded-xl border border-(--dd-border) bg-white px-4 py-2.5 text-sm font-semibold text-slate-700 hover:bg-slate-50"
                    >
                      Cancel
                    </button>
                  </div>
                </motion.div>
              )}

              {stage.kind === 'balance' && balanceCustomer && (
                <motion.div
                  key="balance"
                  initial={{ opacity: 0, y: 10 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -10 }}
                  transition={{ duration: 0.2 }}
                  className="rounded-2xl bg-slate-900 p-5 text-white sm:p-6"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5 rounded-md bg-emerald-500/20 px-2.5 py-1 text-[11px] font-semibold text-emerald-300">
                      <VolumeX className="h-3.5 w-3.5" />
                      QUIET VISUAL OUT · READ-ONLY
                    </span>
                    <button
                      type="button"
                      onClick={() => setStage({ kind: 'idle' })}
                      className="text-xs font-semibold text-slate-300 hover:text-white"
                    >
                      Close
                    </button>
                  </div>

                  <p className="mt-4 text-xs text-slate-300">
                    {maskCustomerName(balanceCustomer.name, balanceCustomerIndex, effectiveHideDetails)} ·{' '}
                    {maskContactDetails(balanceCustomer.tag, balanceCustomer.phone, effectiveHideDetails)}
                  </p>
                  <div className="mt-1 flex flex-wrap items-center justify-between gap-3">
                    <p
                      className="dd-heading text-4xl font-bold text-emerald-400 tabular-nums"
                      aria-label={getAccessibleBalanceLabel(
                        balanceCustomer.balance,
                        'Customer balance',
                        effectiveMaskAmounts,
                      )}
                    >
                      {formatMaskedINR(balanceCustomer.balance, effectiveMaskAmounts)}
                    </p>
                    {anyPrivacy && (
                      <button
                        type="button"
                        onClick={() => setRevealStageDetails((r) => !r)}
                        className="inline-flex items-center gap-1.5 rounded-xl border border-white/20 px-3 py-1.5 text-xs font-semibold text-white"
                      >
                        <Lock className="h-3.5 w-3.5" />
                        {revealStageDetails ? 'Hide details' : 'Reveal statement'}
                      </button>
                    )}
                  </div>
                  <p className="mt-2 text-xs text-slate-400">
                    Balance checks are read-only and never spoken aloud over counter speakers.
                  </p>

                  {balanceHistory.length > 0 && (
                    <div className="mt-4 space-y-2 border-t border-white/10 pt-3">
                      <p className="text-[11px] font-semibold uppercase text-slate-400">Recent entries</p>
                      {balanceHistory.map((tx) => (
                        <div key={tx.id} className="flex items-center justify-between text-xs">
                          <span className="text-slate-200">
                            {tx.type === 'udhaar' ? '+ Udhaar' : '- Paid'} ·{' '}
                            {maskTransactionNote(tx.note, effectiveHideDetails)}
                          </span>
                          <span className="font-semibold text-white tabular-nums">
                            {formatMaskedINR(tx.amount, effectiveMaskAmounts)}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}

                  <div className="mt-5 flex flex-wrap gap-2.5">
                    <button
                      type="button"
                      onClick={() =>
                        openStageForCustomer(balanceCustomer, {
                          rawText: `${balanceCustomer.name} ki 200 udhaar add cheyyi`,
                          intent: 'ADD_UDHAAR',
                          customerQuery: balanceCustomer.name,
                          amount: 200,
                          note: 'Kirana Udhaar',
                          confidence: 1,
                          languageHint: lang,
                        })
                      }
                      className="min-h-[40px] rounded-xl bg-amber-500 px-4 py-2 text-xs font-semibold text-white hover:bg-amber-600"
                    >
                      + Add Udhaar
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        openStageForCustomer(balanceCustomer, {
                          rawText: `${balanceCustomer.name} 200 ichadu`,
                          intent: 'REPAYMENT',
                          customerQuery: balanceCustomer.name,
                          amount: balanceCustomer.balance > 0 ? Math.min(balanceCustomer.balance, 200) : 200,
                          note: 'Cash / UPI Repayment',
                          confidence: 1,
                          languageHint: lang,
                        })
                      }
                      className="min-h-[40px] rounded-xl bg-emerald-600 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-700"
                    >
                      - Record Repayment
                    </button>
                  </div>
                </motion.div>
              )}

              {stage.kind === 'saved' && (
                <motion.div
                  key="saved"
                  initial={{ opacity: 0, scale: 0.98 }}
                  animate={{ opacity: 1, scale: 1 }}
                  exit={{ opacity: 0, y: -8 }}
                  transition={{ duration: 0.2 }}
                  className="rounded-2xl border border-emerald-200 bg-emerald-50 p-6"
                >
                  <span className="inline-flex items-center gap-1.5 rounded-md bg-emerald-600 px-2.5 py-1 text-[11px] font-bold text-white">
                    <CheckCircle2 className="h-3.5 w-3.5" />
                    SAVED TO KHATA
                  </span>
                  <h3 className="dd-heading mt-3 text-2xl font-bold text-slate-900">
                    {anyPrivacy ? 'Entry saved!' : `${stage.customerName} updated`}
                  </h3>
                  <p className="mt-1.5 text-sm font-semibold text-emerald-950 tabular-nums">
                    {formatPrivacySafeBanner('tx_saved', privacy, {
                      customerName: stage.customerName,
                      type: stage.type,
                      amount: stage.amount,
                      newBalance: stage.newBalance,
                    })}
                  </p>
                  <div className="mt-5 flex flex-wrap gap-2.5">
                    <button
                      type="button"
                      onClick={() => {
                        setCommandText('');
                        setStage({ kind: 'idle' });
                      }}
                      className="min-h-[44px] rounded-xl bg-slate-900 px-4 py-2 text-sm font-semibold text-white hover:bg-slate-800"
                    >
                      New Voice Entry
                    </button>
                    {onViewLedger && (
                      <button
                        type="button"
                        onClick={onViewLedger}
                        className="min-h-[44px] rounded-xl border border-emerald-300 bg-white px-4 py-2 text-sm font-semibold text-emerald-900 hover:bg-emerald-100/50"
                      >
                        View History
                      </button>
                    )}
                  </div>
                </motion.div>
              )}
            </AnimatePresence>
          </div>
        </div>

        <AgentWorkflowTrace
          engineMode={engineMode}
          liveState={liveAgent.liveState}
          latencyMs={liveAgent.latencyMs}
          voiceReadback={voiceReadback}
          privacy={privacy}
          steps={workflowSteps}
          metrics={sessionMetrics}
          dialogue={liveAgent.dialogue}
        />
      </div>
    </div>
  );
}
