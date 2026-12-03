import assert from 'node:assert/strict';
import test from 'node:test';
import { SEED_CUSTOMERS, SEED_TRANSACTIONS } from '../data/dukaanData';
import type { CatalogItem } from '../types/ledger';
import {
  executeAgentToolCall,
  maskWorkflowStep,
  type AgentToolRuntime,
} from './agentWorkflow';
import { DEFAULT_PRIVACY_SETTINGS } from './privacyMask';

const SAMPLE_CATALOG: CatalogItem[] = [
  {
    id: 'item-rice',
    name: 'Rice',
    unit: 'kg',
    price: '55.00',
    stock_qty: '10.000',
    low_stock_at: '5.000',
    active: true,
    aliases: [
      { alias: 'biyyam', lang: 'te-en' },
      { alias: 'బియ్యం', lang: 'te' },
      { alias: 'chawal', lang: 'hi' },
    ],
  },
];

function createRuntime(overrides: Partial<AgentToolRuntime> = {}): AgentToolRuntime {
  return {
    storageMode: 'local',
    customers: SEED_CUSTOMERS,
    catalogItems: SAMPLE_CATALOG,
    transactions: SEED_TRANSACTIONS,
    bills: [],
    privacy: DEFAULT_PRIVACY_SETTINGS,
    voiceReadback: true,
    activeDraft: null,
    activeDraftItems: [],
    activePaymentMode: 'udhaar',
    activePaidAmount: '0.00',
    pendingParsed: null,
    onConfirmTransaction: async (input) => {
      const cust = SEED_CUSTOMERS.find((c) => c.id === input.customerId) ?? SEED_CUSTOMERS[0];
      return {
        ...cust,
        balance: input.type === 'repayment' ? cust.balance - input.amount : cust.balance + input.amount,
      };
    },
    onCreateCustomer: async (input) => ({
      id: 'cust-new',
      name: input.name,
      tag: input.tag,
      phone: input.phone,
      balance: 0,
      updatedAt: new Date().toISOString(),
    }),
    ...overrides,
  };
}

test('lookup_customer flags duplicate Ramesh names, requires human selection, and preserves spoken amount', async () => {
  const outcome = await executeAgentToolCall(
    'lookup_customer',
    { query: 'Ramesh', rawTranscript: 'Ramesh ki 500 rupees udhaar add cheyyi' },
    createRuntime(),
  );
  assert.equal(outcome.response.status, 'CUSTOMER_AMBIGUOUS');
  assert.equal(outcome.directive.kind, 'ambiguous');
  if (outcome.directive.kind !== 'ambiguous') throw new Error('Expected ambiguous directive');
  assert.equal(outcome.directive.parsed.amount, 500);
  assert.equal(outcome.directive.parsed.intent, 'ADD_UDHAAR');
  assert.equal(outcome.incrementException, true);
  assert.equal(outcome.step.requiresHuman, true);
});

test('lookup_customer resolves Ramesh uniquely when areaTag is spoken', async () => {
  const outcome = await executeAgentToolCall(
    'lookup_customer',
    { query: 'Ramesh', areaTag: 'Lane 2' },
    createRuntime(),
  );
  assert.equal(outcome.response.status, 'CUSTOMER_FOUND');
  assert.equal((outcome.response.customer as { name: string }).name, 'Ramesh Kumar');
});

test('check_inventory resolves Telugu/Tenglish/Hindi aliases', async () => {
  const outcome = await executeAgentToolCall('check_inventory', { query: 'biyyam' }, createRuntime());
  assert.equal(outcome.response.status, 'ITEM_FOUND');
  assert.equal((outcome.response.item as { name: string }).name, 'Rice');
});

test('prepare_transaction_draft blocks insufficient stock in cloud mode', async () => {
  const outcome = await executeAgentToolCall(
    'prepare_transaction_draft',
    {
      intent: 'SALE',
      customerQuery: 'Suresh',
      paymentMode: 'udhaar',
      items: [{ itemName: 'biyyam', qty: '25' }],
    },
    createRuntime({ storageMode: 'firestore' }),
  );
  assert.equal(outcome.response.status, 'INSUFFICIENT_STOCK');
  assert.equal(outcome.incrementException, true);
});

test('prepare_transaction_draft blocks repayment above customer due', async () => {
  const outcome = await executeAgentToolCall(
    'prepare_transaction_draft',
    {
      intent: 'REPAYMENT',
      customerQuery: 'Suresh',
      amount: 5000,
    },
    createRuntime(),
  );
  assert.equal(outcome.response.status, 'REPAYMENT_EXCEEDS_BALANCE');
  assert.equal(outcome.incrementException, true);
});

test('prepare_transaction_draft -> confirm_and_commit_draft requires preview before committing', async () => {
  const blocked = await executeAgentToolCall('confirm_and_commit_draft', {}, createRuntime());
  assert.equal(blocked.response.status, 'NO_PENDING_DRAFT');

  const prepared = await executeAgentToolCall(
    'prepare_transaction_draft',
    {
      intent: 'ADD_UDHAAR',
      customerQuery: 'Suresh',
      amount: 200,
      note: 'Milk',
    },
    createRuntime(),
  );
  assert.equal(prepared.response.status, 'DRAFT_READY_FOR_HUMAN_CONFIRMATION');
  assert.equal(prepared.directive.kind, 'confirm');

  if (prepared.directive.kind !== 'confirm') throw new Error('Expected confirm directive');
  const committed = await executeAgentToolCall(
    'confirm_and_commit_draft',
    { confirmationPhrase: 'confirm' },
    createRuntime({ activeDraft: prepared.directive.draft }),
  );
  assert.equal(committed.response.status, 'COMMITTED_TO_LEDGER');
  assert.equal(committed.incrementCommitted, true);
  assert.equal(committed.directive.kind, 'saved');
});

test('maskWorkflowStep hides sensitive customer names and rupee amounts when privacy is on', async () => {
  const prepared = await executeAgentToolCall(
    'prepare_transaction_draft',
    {
      intent: 'ADD_UDHAAR',
      customerQuery: 'Suresh',
      amount: 200,
    },
    createRuntime(),
  );
  const masked = maskWorkflowStep(prepared.step, { maskAmounts: true, hideCustomerDetails: true });
  assert.equal(masked.title.includes('Suresh'), false);
  assert.equal(masked.title.includes('200'), false);
  assert.ok(masked.title.includes('₹ •••••'));
});
