import type { CSSProperties } from 'react';
import type { Customer, LedgerTransaction } from '../types/ledger';

export const EASE_OUT: [number, number, number, number] = [0.22, 1, 0.36, 1];

export const SEED_CUSTOMERS: Customer[] = [
  {
    id: 'cust-ramesh-kumar',
    name: 'Ramesh Kumar',
    nickname: 'Ramesh',
    tag: 'Lane 2 · Dairy',
    phone: '9848011223',
    balance: 850,
    updatedAt: '2026-11-28T07:30:00Z',
  },
  {
    id: 'cust-ramesh-auto',
    name: 'Ramesh Auto',
    nickname: 'Ramesh',
    tag: 'Main Road Stand',
    phone: '9848022334',
    balance: 300,
    updatedAt: '2026-11-28T06:45:00Z',
  },
  {
    id: 'cust-suresh',
    name: 'Suresh Reddy',
    nickname: 'Suresh',
    tag: 'Temple Street',
    phone: '9848033445',
    balance: 650,
    updatedAt: '2026-11-28T07:10:00Z',
  },
  {
    id: 'cust-lakshmi',
    name: 'Lakshmi Devi',
    nickname: 'Lakshmi',
    tag: 'Colony Block B',
    phone: '9848044556',
    balance: 1200,
    updatedAt: '2026-11-27T18:20:00Z',
  },
  {
    id: 'cust-kiran',
    name: 'Kiran Goud',
    nickname: 'Kiran',
    tag: 'School Road',
    phone: '9848055667',
    balance: 420,
    updatedAt: '2026-11-27T16:00:00Z',
  },
  {
    id: 'cust-padma',
    name: 'Padma Tailors',
    nickname: 'Padma',
    tag: 'Market Corner',
    phone: '9848066778',
    balance: 0,
    updatedAt: '2026-11-26T19:15:00Z',
  },
];

export const SEED_TRANSACTIONS: LedgerTransaction[] = [
  {
    id: 'tx-seed-1',
    customerId: 'cust-lakshmi',
    customerName: 'Lakshmi Devi',
    type: 'udhaar',
    amount: 700,
    note: 'Rice & Cooking Oil',
    source: 'voice',
    transcript: 'Lakshmi ki 700 rupees rice oil udhaar add cheyyi',
    timestamp: '2026-11-27T18:20:00Z',
    balanceAfter: 1200,
  },
  {
    id: 'tx-seed-2',
    customerId: 'cust-ramesh-kumar',
    customerName: 'Ramesh Kumar',
    type: 'udhaar',
    amount: 350,
    note: 'Milk & Curd Packets',
    source: 'voice',
    transcript: 'Ramesh Kumar ki 350 paalu udhaar rayi',
    timestamp: '2026-11-28T07:30:00Z',
    balanceAfter: 850,
  },
  {
    id: 'tx-seed-3',
    customerId: 'cust-suresh',
    customerName: 'Suresh Reddy',
    type: 'repayment',
    amount: 250,
    note: 'UPI Repayment',
    source: 'voice',
    transcript: 'Suresh 250 rupees ichadu',
    timestamp: '2026-11-28T07:10:00Z',
    balanceAfter: 650,
  },
  {
    id: 'tx-seed-4',
    customerId: 'cust-padma',
    customerName: 'Padma Tailors',
    type: 'repayment',
    amount: 480,
    note: 'Full Cash Settlement',
    source: 'manual',
    timestamp: '2026-11-26T19:15:00Z',
    balanceAfter: 0,
  },
];

export const VOICE_SAMPLES = [
  {
    id: 'sample-ramesh-add',
    label: 'Duplicate Name + Udhaar',
    lang: 'te-en' as const,
    text: 'Ramesh ki 500 rupees udhaar add cheyyi',
  },
  {
    id: 'sample-suresh-repay',
    label: 'Mid-Sentence Correction',
    lang: 'te-en' as const,
    text: 'Suresh 200—sorry 150 rupees ichadu',
  },
  {
    id: 'sample-lakshmi-bal',
    label: 'Hinglish / Tenglish Balance',
    lang: 'te-en' as const,
    text: 'Lakshmi ka balance check karo, entha baaki undi?',
  },
  {
    id: 'sample-kiran-telugu',
    label: 'Telugu Script Entry',
    lang: 'te' as const,
    text: 'కిరణ్ కి 150 బియ్యం ఉధార్ రాయి',
  },
];

export const DEMO_DATASET_LABEL = 'Illustrative demo data';

export type PhoneScreenId = 'voice' | 'resolve' | 'confirm' | 'private';

export const PHONE_STEPS: { id: PhoneScreenId; kicker: string; title: string; body: string }[] = [
  {
    id: 'voice',
    kicker: '01 / DEMO · LIVE AUDIO IN',
    title: 'Speak Telugu, Tenglish, or Hinglish.',
    body: 'Stream live speech to Gemini Live audio-to-audio—even with mid-sentence corrections or busy shop-counter background noise.',
  },
  {
    id: 'resolve',
    kicker: '02 / DEMO · EXCEPTION GATE',
    title: 'Duplicate names? Ask first.',
    body: 'When multiple accounts share a first name like “Ramesh”, the agent stops tool execution and prompts you to pick the exact street tag.',
  },
  {
    id: 'confirm',
    kicker: '03 / DEMO · HUMAN APPROVAL',
    title: 'Verify preview before committing.',
    body: 'Every parsed entry opens an editable preview showing previous and projected balances. Nothing saves until you confirm by voice or tap.',
  },
  {
    id: 'private',
    kicker: '04 / DEMO · PRIVACY & VOICE',
    title: 'Spoken read-back or Privacy mode.',
    body: 'Hear crisp spoken confirmations when alone, or toggle Privacy mode to mute rupee amounts and mask all on-screen details.',
  },
];

export interface StickerItem {
  badge: string;
  body: string;
  step: string;
  detail: string;
  color: string;
  rotate: number;
  shape: 'card' | 'circle';
  pos: CSSProperties;
}

export const STICKERS: StickerItem[] = [
  {
    badge: 'GEMINI LIVE VOICE',
    body: 'Real-time audio-to-audio streaming understands Telugu, Tenglish, Hinglish, and English with mid-sentence barge-in & corrections.',
    step: 'Step 01 · Live Audio',
    detail: 'Plus offline parser fallback',
    color: 'var(--paper)',
    rotate: -4,
    shape: 'card',
    pos: { left: '3%', top: '2%' },
  },
  {
    badge: 'DUPLICATE CHECK',
    body: 'If two accounts share a name like “Ramesh”, the agent pauses and prompts you to pick the exact customer before drafting.',
    step: 'Step 02 · Disambiguate',
    detail: 'Never guesses silently',
    color: 'var(--lilac)',
    rotate: 3,
    shape: 'card',
    pos: { left: '37%', top: '12%' },
  },
  {
    badge: 'PRIVACY + VOICE OUT',
    body: 'Confirms actions by voice—or stays silent with Privacy mode when customers stand nearby.',
    step: 'Step 03 · Output Policy',
    detail: 'Privacy mode masks details',
    color: 'var(--mint)',
    rotate: 6,
    shape: 'circle',
    pos: { right: '3%', top: '4%' },
  },
  {
    badge: 'EXPLICIT CONFIRM',
    body: 'Preview previous due, inventory stock, and projected balance first. Over-repayments and out-of-stock lines are blocked.',
    step: 'Step 04 · Verify & Save',
    detail: 'Cancel leaves ledger unchanged',
    color: 'var(--pink)',
    rotate: -3,
    shape: 'card',
    pos: { left: '14%', top: '53%' },
  },
  {
    badge: 'CLOUD OR LOCAL DB',
    body: 'Sign in with Google for live Cloud Firestore sync, connect PostgreSQL, or test instantly in local browser storage.',
    step: 'Step 05 · Persistent Ledger',
    detail: 'Atomic transactions + undo',
    color: 'var(--tang)',
    rotate: 4,
    shape: 'card',
    pos: { right: '8%', top: '50%' },
  },
];

export const FAQS = [
  {
    q: 'How does the Gemini Live audio-to-audio workflow work?',
    a: 'Your browser streams 16kHz microphone audio over a secure WebSocket to the server, which runs Gemini Live (gemini-3.8-live) with real-time tool calling, barge-in interruption handling, 24kHz voice responses, and visible turn latency. An offline deterministic parser is also built in when no network or key is active.',
  },
  {
    q: 'Which languages and mid-sentence corrections are supported?',
    a: 'Dukaan Dost handles Telugu script, Tenglish (Telugu-English), Hinglish, Hindi, and Indian English. If you say “Ramesh ki 500—sorry 750 add cheyyi” or interrupt mid-reply, the agent cancels audio playback immediately and updates the draft.',
  },
  {
    q: 'What happens when Privacy mode is turned on?',
    a: 'Privacy mode switches the agent to “Quiet Visual Out”—suppressing spoken rupee amounts and phone numbers while masking amounts, names, phones, lane tags, transcripts, and workflow traces on screen. CSV export also requires explicitly revealing data first.',
  },
  {
    q: 'Can a voice command or repayment save accidentally?',
    a: 'No. Tool calls first resolve ambiguity, verify inventory stock and repayment limits, and open an editable confirmation preview. Nothing writes to Cloud Firestore, PostgreSQL, or local storage until you explicitly confirm.',
  },
  {
    q: 'Where is ledger and inventory data stored?',
    a: 'When signed in with Google, data syncs atomically to your isolated Cloud Firestore shop ledger with inventory stock and bill reversal support. Local browser storage and optional PostgreSQL are also supported for instant offline testing.',
  },
];
