import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  createUserWithEmailAndPassword,
  onAuthStateChanged,
  sendEmailVerification,
  signInWithEmailAndPassword,
  signInWithPopup,
  signOut,
  updateProfile,
  type User,
} from 'firebase/auth';
import { MotionConfig } from 'motion/react';
import { AppShell } from './components/AppShell';
import { AuthModal } from './components/screens/AuthModal';
import { CustomerDetailsView } from './components/screens/CustomerDetailsView';
import { CustomerFormModal } from './components/screens/CustomerFormModal';
import { CustomersView } from './components/screens/CustomersView';
import { DashboardView } from './components/screens/DashboardView';
import { HistoryView } from './components/screens/HistoryView';
import { PendingPaymentsView } from './components/screens/PendingPaymentsView';
import { SettingsView } from './components/screens/SettingsView';
import { VoiceUdhaarDesk, type QuickDraftRequest } from './components/VoiceUdhaarDesk';
import { SEED_CUSTOMERS, SEED_TRANSACTIONS } from './data/dukaanData';
import { auth, googleProvider, testConnection } from './lib/firebase';
import type {
  BillRecord,
  CatalogItem,
  Customer,
  LedgerTransaction,
  TransactionType,
} from './types/ledger';
import type { AppTab } from './types/navigation';
import {
  createAndCommitDraftViaApi,
  createCustomerViaApi,
  fetchApiHealth,
  fetchCustomersFromApi,
  fetchItemsFromApi,
  fetchTransactionsFromApi,
  reverseBillViaApi,
  updateCustomerViaApi,
} from './utils/apiClient';
import {
  createAndCommitFirestoreDraft,
  createFirestoreCustomer,
  ensureShopAndSeed,
  fetchShopSnapshotOnce,
  reverseFirestoreBill,
  subscribeShopData,
  updateFirestoreCustomer,
  updateFirestoreShopName,
} from './utils/firestoreLedgerClient';
import { applyTransaction, computeSummary } from './utils/ledgerEngine';
import {
  DEFAULT_PRIVACY_SETTINGS,
  isFullPrivacyMode,
  type PrivacySettings,
} from './utils/privacyMask';

const STORAGE_KEY = 'dukaan_dost_ledger_v1';

export type StorageMode = 'postgres' | 'firestore' | 'local';

interface StoredLedger {
  shopName?: string;
  customers: Customer[];
  transactions: LedgerTransaction[];
  privacy?: PrivacySettings;
  privacyMask?: boolean;
}

function loadInitialLedger(): {
  shopName: string;
  customers: Customer[];
  transactions: LedgerTransaction[];
  privacy: PrivacySettings;
} {
  if (typeof window === 'undefined') {
    return {
      shopName: 'Dukaan Dost Kirana',
      customers: SEED_CUSTOMERS,
      transactions: SEED_TRANSACTIONS,
      privacy: DEFAULT_PRIVACY_SETTINGS,
    };
  }
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) {
      return {
        shopName: 'Dukaan Dost Kirana',
        customers: SEED_CUSTOMERS,
        transactions: SEED_TRANSACTIONS,
        privacy: DEFAULT_PRIVACY_SETTINGS,
      };
    }
    const parsed = JSON.parse(raw) as Partial<StoredLedger>;
    if (Array.isArray(parsed.customers) && Array.isArray(parsed.transactions)) {
      const legacyMask = Boolean(parsed.privacyMask);
      const privacy: PrivacySettings = parsed.privacy
        ? {
            maskAmounts: Boolean(parsed.privacy.maskAmounts),
            hideCustomerDetails: Boolean(parsed.privacy.hideCustomerDetails),
          }
        : { maskAmounts: legacyMask, hideCustomerDetails: legacyMask };
      const cleanCustomers = parsed.customers
        .filter(
          (c): c is Customer =>
            Boolean(c) &&
            typeof c.id === 'string' &&
            c.id.trim().length > 0 &&
            typeof c.name === 'string' &&
            c.name.trim().length > 0 &&
            typeof c.balance === 'number' &&
            Number.isFinite(c.balance) &&
            c.balance >= 0,
        )
        .map((c) => ({
          ...c,
          balance: Math.round(c.balance),
          tag: typeof c.tag === 'string' ? c.tag : '',
          phone: typeof c.phone === 'string' ? c.phone : '',
          updatedAt: typeof c.updatedAt === 'string' ? c.updatedAt : new Date().toISOString(),
        }));
      const cleanTransactions = parsed.transactions
        .filter(
          (tx): tx is LedgerTransaction =>
            Boolean(tx) &&
            typeof tx.id === 'string' &&
            typeof tx.customerId === 'string' &&
            typeof tx.customerName === 'string' &&
            (tx.type === 'udhaar' || tx.type === 'repayment') &&
            typeof tx.amount === 'number' &&
            Number.isFinite(tx.amount) &&
            tx.amount > 0,
        )
        .map((tx) => ({
          ...tx,
          amount: Math.round(tx.amount),
          balanceAfter:
            typeof tx.balanceAfter === 'number' && Number.isFinite(tx.balanceAfter)
              ? Math.max(0, Math.round(tx.balanceAfter))
              : 0,
          note: typeof tx.note === 'string' ? tx.note : '',
          timestamp: typeof tx.timestamp === 'string' ? tx.timestamp : new Date().toISOString(),
        }));
      return {
        shopName:
          typeof parsed.shopName === 'string' && parsed.shopName.trim()
            ? parsed.shopName.trim()
            : 'Dukaan Dost Kirana',
        customers: cleanCustomers,
        transactions: cleanTransactions,
        privacy,
      };
    }
  } catch {
    // Ignore malformed localStorage and fall back to seed data
  }
  return {
    shopName: 'Dukaan Dost Kirana',
    customers: SEED_CUSTOMERS,
    transactions: SEED_TRANSACTIONS,
    privacy: DEFAULT_PRIVACY_SETTINGS,
  };
}

export interface ConfirmTransactionPayload {
  idempotencyKey?: string;
  customerId: string | null;
  type: TransactionType;
  amount: number;
  amountDecimal?: string;
  note: string;
  source: 'voice' | 'manual';
  transcript?: string;
  language?: string;
  saleItems?: Array<{ item_id: string; qty: string }>;
  paymentMode?: 'cash' | 'upi' | 'mixed' | 'udhaar';
  paidAmount?: string;
}

function mapFirebaseAuthError(err: unknown, fallback: string): string {
  const code = (err as { code?: string })?.code ?? '';
  switch (code) {
    case 'auth/popup-closed-by-user':
    case 'auth/cancelled-popup-request':
      return 'Google sign-in was cancelled before completing.';
    case 'auth/popup-blocked':
      return 'Browser blocked the Google sign-in popup. Allow popups for this site and retry.';
    case 'auth/operation-not-allowed':
      return 'Email/Password sign-in is not enabled in Firebase Console (Authentication → Sign-in method). Use Continue with Google or enable Email/Password there.';
    case 'auth/invalid-credential':
    case 'auth/wrong-password':
    case 'auth/user-not-found':
      return 'Invalid email or password.';
    case 'auth/email-already-in-use':
      return 'An account already exists with this email address.';
    case 'auth/weak-password':
      return 'Choose a stronger password (at least 6 characters).';
    default:
      return err instanceof Error ? err.message : fallback;
  }
}

export default function App() {
  const initial = useMemo(() => loadInitialLedger(), []);
  const [storageMode, setStorageMode] = useState<StorageMode>('local');
  const [shopName, setShopName] = useState(initial.shopName);
  const [customers, setCustomers] = useState<Customer[]>(initial.customers);
  const [transactions, setTransactions] = useState<LedgerTransaction[]>(initial.transactions);
  const [catalogItems, setCatalogItems] = useState<CatalogItem[]>([]);
  const [bills, setBills] = useState<BillRecord[]>([]);
  const [privacy, setPrivacy] = useState<PrivacySettings>(initial.privacy);
  const [voiceReadback, setVoiceReadback] = useState(true);

  const [activeTab, setActiveTab] = useState<AppTab>('dashboard');
  const [selectedCustomerId, setSelectedCustomerId] = useState<string | null>(null);
  const [customerModalState, setCustomerModalState] = useState<{
    open: boolean;
    editingCustomer: Customer | null;
  }>({ open: false, editingCustomer: null });
  const [authModalOpen, setAuthModalOpen] = useState(false);
  const [quickDraftRequest, setQuickDraftRequest] = useState<QuickDraftRequest | null>(null);

  const [firebaseUser, setFirebaseUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [authBusy, setAuthBusy] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);

  const postgresHealthyRef = useRef(false);
  const shopUnsubRef = useRef<(() => void) | null>(null);

  const refreshFromPostgres = useCallback(async () => {
    const [dbCustomers, dbItems, txData] = await Promise.all([
      fetchCustomersFromApi(),
      fetchItemsFromApi(),
      fetchTransactionsFromApi(),
    ]);
    setCustomers(dbCustomers);
    setCatalogItems(dbItems);
    setTransactions(txData.transactions);
    setBills(txData.bills);
    return { dbCustomers, dbItems, txData };
  }, []);

  const refreshCloudOrPostgres = useCallback(async () => {
    if (storageMode === 'firestore' && firebaseUser) {
      const snapshot = await fetchShopSnapshotOnce(firebaseUser.uid);
      setCustomers(snapshot.customers);
      setCatalogItems(snapshot.catalogItems);
      setBills(snapshot.bills);
      setTransactions(snapshot.transactions);
      return snapshot;
    }
    if (storageMode === 'postgres') {
      return refreshFromPostgres();
    }
    return null;
  }, [storageMode, firebaseUser, refreshFromPostgres]);

  useEffect(() => {
    void testConnection();
  }, []);

  useEffect(() => {
    let active = true;

    const detachShopListener = () => {
      if (shopUnsubRef.current) {
        shopUnsubRef.current();
        shopUnsubRef.current = null;
      }
    };

    const wantsPostgresBackend = () => {
      if (typeof window !== 'undefined') {
        const backendParam = new URLSearchParams(window.location.search).get('backend');
        if (backendParam === 'postgres') return true;
        if (backendParam === 'firestore') return false;
      }
      return import.meta.env.VITE_STORAGE_BACKEND === 'postgres';
    };

    const healthPromise = fetchApiHealth()
      .then((health) => {
        if (!active) return;
        postgresHealthyRef.current = Boolean(health?.ok && health.database?.ok);
      })
      .catch(() => {
        postgresHealthyRef.current = false;
      });

    const unsubAuth = onAuthStateChanged(auth, async (user) => {
      if (!active) return;
      detachShopListener();
      setFirebaseUser(user);
      setAuthError(null);

      if (user) {
        if (!user.emailVerified) {
          setStorageMode('local');
          setAuthReady(true);
          setAuthBusy(false);
          return;
        }

        setAuthBusy(true);
        await healthPromise;
        if (!active) return;

        if (wantsPostgresBackend() && postgresHealthyRef.current) {
          try {
            await refreshFromPostgres();
            if (!active) return;
            setStorageMode('postgres');
            setAuthModalOpen(false);
            setAuthReady(true);
            setAuthBusy(false);
            return;
          } catch (err) {
            if (!active) return;
            setAuthError(
              err instanceof Error ? err.message : 'Unable to sync authenticated PostgreSQL khata.',
            );
          }
        }

        try {
          const shopMeta = await ensureShopAndSeed(user);
          if (!active) return;
          if (shopMeta?.shopName) {
            setShopName(shopMeta.shopName);
          }
          shopUnsubRef.current = subscribeShopData(
            user.uid,
            (snapshot) => {
              if (!active) return;
              setCustomers(snapshot.customers);
              setCatalogItems(snapshot.catalogItems);
              setBills(snapshot.bills);
              setTransactions(snapshot.transactions);
              setStorageMode('firestore');
              setAuthModalOpen(false);
              setAuthReady(true);
              setAuthBusy(false);
            },
            (err) => {
              if (!active) return;
              setAuthError(err.message || 'Could not sync Cloud Firestore.');
              setAuthReady(true);
              setAuthBusy(false);
            },
          );
        } catch (err) {
          if (!active) return;
          setAuthError(err instanceof Error ? err.message : 'Unable to initialize Cloud Khata.');
          setAuthReady(true);
          setAuthBusy(false);
        }
        return;
      }

      // Signed out: never call protected PostgreSQL endpoints; keep safe local browser demo mode.
      const fallback = loadInitialLedger();
      setShopName(fallback.shopName);
      setCustomers(fallback.customers);
      setTransactions(fallback.transactions);
      setCatalogItems([]);
      setBills([]);
      setStorageMode('local');
      setAuthReady(true);
      setAuthBusy(false);
    });

    return () => {
      active = false;
      detachShopListener();
      unsubAuth();
    };
  }, [refreshFromPostgres]);

  useEffect(() => {
    if (storageMode !== 'local') return;
    try {
      window.localStorage.setItem(
        STORAGE_KEY,
        JSON.stringify({ shopName, customers, transactions, privacy }),
      );
    } catch {
      // Ignore storage quota errors
    }
  }, [shopName, customers, transactions, privacy, storageMode]);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.get('autostart') === '1') {
      setActiveTab('voice');
    }
  }, []);

  const summary = useMemo(() => computeSummary(customers, transactions), [customers, transactions]);

  const handleSignInGoogle = useCallback(async () => {
    setAuthError(null);
    setAuthBusy(true);
    try {
      await signInWithPopup(auth, googleProvider);
      setAuthModalOpen(false);
    } catch (err) {
      setAuthError(mapFirebaseAuthError(err, 'Google sign-in failed.'));
      setAuthBusy(false);
    }
  }, []);

  const handleSignInEmail = useCallback(async (email: string, password: string): Promise<boolean> => {
    setAuthError(null);
    setAuthBusy(true);
    try {
      const cred = await signInWithEmailAndPassword(auth, email, password);
      if (!cred.user.emailVerified) {
        setAuthBusy(false);
        setAuthError('Verify your email via the link sent to your inbox before syncing Cloud Khata.');
        return false;
      }
      return true;
    } catch (err) {
      setAuthError(mapFirebaseAuthError(err, 'Email sign-in failed.'));
      setAuthBusy(false);
      return false;
    }
  }, []);

  const handleRegisterEmail = useCallback(
    async (name: string, email: string, password: string): Promise<boolean> => {
      setAuthError(null);
      setAuthBusy(true);
      try {
        const cred = await createUserWithEmailAndPassword(auth, email, password);
        await updateProfile(cred.user, { displayName: name });
        await sendEmailVerification(cred.user);
        setAuthBusy(false);
        return true;
      } catch (err) {
        setAuthError(mapFirebaseAuthError(err, 'Account registration failed.'));
        setAuthBusy(false);
        return false;
      }
    },
    [],
  );

  const handleResendVerification = useCallback(async () => {
    if (!auth.currentUser) return;
    setAuthError(null);
    setAuthBusy(true);
    try {
      await sendEmailVerification(auth.currentUser);
      setAuthBusy(false);
    } catch (err) {
      setAuthError(mapFirebaseAuthError(err, 'Could not resend verification email.'));
      setAuthBusy(false);
    }
  }, []);

  const handleSignOut = useCallback(async () => {
    setAuthError(null);
    setAuthBusy(true);
    try {
      await signOut(auth);
      setSelectedCustomerId(null);
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Sign-out failed.');
      setAuthBusy(false);
    }
  }, []);

  const handleTogglePrivacyMode = useCallback(() => {
    setPrivacy((prev) => {
      const next = !isFullPrivacyMode(prev);
      return { maskAmounts: next, hideCustomerDetails: next };
    });
  }, []);

  const handleToggleMaskAmounts = useCallback(() => {
    setPrivacy((prev) => ({ ...prev, maskAmounts: !prev.maskAmounts }));
  }, []);

  const handleToggleHideCustomerDetails = useCallback(() => {
    setPrivacy((prev) => ({ ...prev, hideCustomerDetails: !prev.hideCustomerDetails }));
  }, []);

  const handleConfirmTransaction = useCallback(
    async (input: ConfirmTransactionPayload): Promise<Customer> => {
      if (storageMode === 'firestore') {
        if (!firebaseUser) {
          throw new Error('Sign in to save transactions to Cloud Firestore.');
        }
        const key =
          input.idempotencyKey ||
          `ui_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;

        if (input.saleItems && input.saleItems.length > 0) {
          const committed = await createAndCommitFirestoreDraft(firebaseUser.uid, {
            idempotencyKey: key,
            transactionType: 'sale',
            customerId: input.customerId,
            paymentMode: input.paymentMode ?? 'udhaar',
            paidAmount: input.paidAmount,
            items: input.saleItems,
            note: input.note,
            transcript: input.transcript,
          });
          return committed.customer;
        }

        const amountStr = input.amountDecimal ?? `${Math.round(input.amount)}.00`;
        const committed = await createAndCommitFirestoreDraft(firebaseUser.uid, {
          idempotencyKey: key,
          transactionType: input.type === 'repayment' ? 'repayment' : 'udhaar',
          customerId: input.customerId,
          paymentMode: input.type === 'repayment' ? 'cash' : 'udhaar',
          amount: amountStr,
          note: input.note,
          transcript: input.transcript,
        });
        return committed.customer;
      }

      if (storageMode === 'postgres') {
        const key =
          input.idempotencyKey ||
          `ui_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;

        if (input.saleItems && input.saleItems.length > 0) {
          const committed = await createAndCommitDraftViaApi({
            idempotencyKey: key,
            transactionType: 'sale',
            customerId: input.customerId,
            paymentMode: input.paymentMode ?? 'udhaar',
            paidAmount: input.paidAmount,
            items: input.saleItems,
            note: input.note,
            transcript: input.transcript,
            language: input.language,
          });
          const refreshed = await refreshFromPostgres();
          const matched = refreshed.dbCustomers.find((c) => c.id === input.customerId);
          return (
            matched ?? {
              id: input.customerId ?? 'walkin',
              name: 'Walk-in Customer',
              tag: committed.bill ? `Bill #${committed.bill.bill_no}` : 'Cash/UPI Sale',
              phone: '',
              balance: 0,
              updatedAt: new Date().toISOString(),
            }
          );
        }

        const amountStr = input.amountDecimal ?? `${Math.round(input.amount)}.00`;
        await createAndCommitDraftViaApi({
          idempotencyKey: key,
          transactionType: input.type === 'repayment' ? 'repayment' : 'udhaar',
          customerId: input.customerId,
          amount: amountStr,
          note: input.note,
          transcript: input.transcript,
          language: input.language,
        });
        const refreshed = await refreshFromPostgres();
        const updated = refreshed.dbCustomers.find((c) => c.id === input.customerId);
        if (!updated) {
          throw new Error('Customer not found after commit.');
        }
        return updated;
      }

      if (!input.customerId) {
        throw new Error('Select a customer before saving.');
      }
      const result = applyTransaction(customers, transactions, {
        customerId: input.customerId,
        type: input.type,
        amount: input.amount,
        note: input.note,
        source: input.source,
        transcript: input.transcript,
      });
      setCustomers(result.customers);
      setTransactions(result.transactions);
      return result.updatedCustomer;
    },
    [customers, transactions, storageMode, firebaseUser, refreshFromPostgres],
  );

  const handleCreateCustomer = useCallback(
    async (input: { name: string; tag: string; phone: string; openingBalance?: number }): Promise<Customer> => {
      if (storageMode === 'firestore') {
        if (!firebaseUser) {
          throw new Error('Sign in to save customers to Cloud Firestore.');
        }
        return createFirestoreCustomer(firebaseUser.uid, input);
      }

      if (storageMode === 'postgres') {
        const created = await createCustomerViaApi(input);
        await refreshFromPostgres();
        return created;
      }

      const now = new Date().toISOString();
      const firstWord = input.name.trim().split(/\s+/)[0] || '';
      const opening = Math.max(0, Math.round(input.openingBalance ?? 0));
      const newCustomer: Customer = {
        id: `cust_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        name: input.name.trim(),
        nickname: firstWord,
        tag: input.tag.trim() || 'Local Customer',
        phone: input.phone.trim(),
        balance: opening,
        updatedAt: now,
      };
      setCustomers((prev) => [newCustomer, ...prev]);

      if (opening > 0) {
        const openingTx: LedgerTransaction = {
          id: `tx_${Date.now()}_open`,
          customerId: newCustomer.id,
          customerName: newCustomer.name,
          type: 'udhaar',
          amount: opening,
          note: 'Opening Balance',
          source: 'manual',
          timestamp: now,
          balanceAfter: opening,
        };
        setTransactions((prev) => [openingTx, ...prev]);
      }

      return newCustomer;
    },
    [storageMode, firebaseUser, refreshFromPostgres],
  );

  const handleUpdateCustomer = useCallback(
    async (customerId: string, input: { name: string; tag: string; phone: string }) => {
      if (storageMode === 'firestore') {
        if (!firebaseUser) {
          throw new Error('Sign in to edit customers in Cloud Firestore.');
        }
        await updateFirestoreCustomer(firebaseUser.uid, customerId, input);
        return;
      }
      if (storageMode === 'postgres') {
        await updateCustomerViaApi(customerId, input);
        await refreshFromPostgres();
        return;
      }

      const now = new Date().toISOString();
      const cleanName = input.name.trim();
      const firstWord = cleanName.split(/\s+/)[0] || '';
      setCustomers((prev) =>
        prev.map((c) =>
          c.id === customerId
            ? {
                ...c,
                name: cleanName,
                nickname: firstWord,
                tag: input.tag.trim() || 'Local Customer',
                phone: input.phone.trim(),
                updatedAt: now,
              }
            : c,
        ),
      );
      setTransactions((prev) =>
        prev.map((tx) => (tx.customerId === customerId ? { ...tx, customerName: cleanName } : tx)),
      );
    },
    [storageMode, firebaseUser, refreshFromPostgres],
  );

  const handleSaveShopName = useCallback(
    async (nextName: string) => {
      const clean = nextName.trim();
      if (storageMode === 'firestore' && firebaseUser) {
        const saved = await updateFirestoreShopName(firebaseUser.uid, clean);
        setShopName(saved);
        return;
      }
      setShopName(clean);
    },
    [storageMode, firebaseUser],
  );

  const handleReverseBill = useCallback(
    async (billId: string) => {
      if (storageMode === 'firestore') {
        if (!firebaseUser) return;
        await reverseFirestoreBill(firebaseUser.uid, billId);
        return;
      }
      if (storageMode === 'postgres') {
        await reverseBillViaApi(billId);
        await refreshFromPostgres();
      }
    },
    [storageMode, firebaseUser, refreshFromPostgres],
  );

  const handleResetDemo = useCallback(() => {
    if (storageMode !== 'local') return;
    setShopName('Dukaan Dost Kirana');
    setCustomers(SEED_CUSTOMERS);
    setTransactions(SEED_TRANSACTIONS);
    setPrivacy(DEFAULT_PRIVACY_SETTINGS);
    setSelectedCustomerId(null);
  }, [storageMode]);

  const handleQuickAction = useCallback((customerId: string, intent: 'ADD_UDHAAR' | 'REPAYMENT') => {
    setQuickDraftRequest({ id: Date.now(), customerId, intent });
    setSelectedCustomerId(null);
    setActiveTab('voice');
  }, []);

  const handleSelectTab = useCallback((tab: AppTab) => {
    setSelectedCustomerId(null);
    setActiveTab(tab);
  }, []);

  const handleOpenCustomerDetails = useCallback((customerId: string) => {
    setSelectedCustomerId(customerId);
    setActiveTab('customers');
  }, []);

  const selectedCustomer = selectedCustomerId
    ? customers.find((c) => c.id === selectedCustomerId) ?? null
    : null;
  const selectedCustomerIndex = selectedCustomer
    ? Math.max(0, customers.findIndex((c) => c.id === selectedCustomer.id))
    : 0;

  return (
    <MotionConfig reducedMotion="user">
      <AppShell
        activeTab={activeTab}
        onSelectTab={handleSelectTab}
        shopName={shopName}
        storageMode={storageMode}
        firebaseUserEmail={firebaseUser?.email ?? null}
        firebaseUserName={firebaseUser?.displayName ?? null}
        pendingCount={summary.customersWithDue}
        privacy={privacy}
        onTogglePrivacyMode={handleTogglePrivacyMode}
        onOpenAuth={() => {
          setAuthError(null);
          setAuthModalOpen(true);
        }}
        onOpenAddCustomer={() => setCustomerModalState({ open: true, editingCustomer: null })}
      >
        {activeTab === 'dashboard' && (
          <DashboardView
            storageMode={storageMode}
            customers={customers}
            catalogItems={catalogItems}
            transactions={transactions}
            privacy={privacy}
            onNavigateTab={handleSelectTab}
            onSelectCustomer={handleOpenCustomerDetails}
            onOpenAddCustomer={() => setCustomerModalState({ open: true, editingCustomer: null })}
            onQuickRepay={(customerId) => handleQuickAction(customerId, 'REPAYMENT')}
            onOpenAuth={() => {
              setAuthError(null);
              setAuthModalOpen(true);
            }}
          />
        )}

        {activeTab === 'customers' &&
          (selectedCustomer ? (
            <CustomerDetailsView
              storageMode={storageMode}
              customer={selectedCustomer}
              customerIndex={selectedCustomerIndex}
              transactions={transactions}
              privacy={privacy}
              onBack={() => setSelectedCustomerId(null)}
              onEditCustomer={(cust) =>
                setCustomerModalState({ open: true, editingCustomer: cust })
              }
              onQuickAction={handleQuickAction}
              onReverseBill={handleReverseBill}
            />
          ) : (
            <CustomersView
              customers={customers}
              transactions={transactions}
              privacy={privacy}
              loading={!authReady || authBusy}
              onSelectCustomer={(id) => setSelectedCustomerId(id)}
              onOpenAddCustomer={() => setCustomerModalState({ open: true, editingCustomer: null })}
              onOpenEditCustomer={(cust) =>
                setCustomerModalState({ open: true, editingCustomer: cust })
              }
              onQuickAction={handleQuickAction}
            />
          ))}

        {activeTab === 'voice' && (
          <VoiceUdhaarDesk
            storageMode={storageMode}
            customers={customers}
            catalogItems={catalogItems}
            bills={bills}
            transactions={transactions}
            totalReceivable={summary.totalReceivable}
            privacy={privacy}
            voiceReadback={voiceReadback}
            onToggleVoiceReadback={() => setVoiceReadback((v) => !v)}
            onConfirmTransaction={handleConfirmTransaction}
            onCreateCustomer={handleCreateCustomer}
            onReverseBill={handleReverseBill}
            onViewLedger={() => handleSelectTab('history')}
            quickDraftRequest={quickDraftRequest}
          />
        )}

        {activeTab === 'pending' && (
          <PendingPaymentsView
            customers={customers}
            transactions={transactions}
            privacy={privacy}
            onSelectCustomer={handleOpenCustomerDetails}
            onQuickAction={handleQuickAction}
          />
        )}

        {activeTab === 'history' && (
          <HistoryView
            storageMode={storageMode}
            customers={customers}
            transactions={transactions}
            bills={bills}
            privacy={privacy}
            onToggleMaskAmounts={handleToggleMaskAmounts}
            onToggleHideCustomerDetails={handleToggleHideCustomerDetails}
            onSelectCustomer={handleOpenCustomerDetails}
            onReverseBill={handleReverseBill}
          />
        )}

        {activeTab === 'settings' && (
          <SettingsView
            shopName={shopName}
            onSaveShopName={handleSaveShopName}
            storageMode={storageMode}
            firebaseUserEmail={firebaseUser?.email ?? null}
            firebaseUserName={firebaseUser?.displayName ?? null}
            firebaseEmailVerified={Boolean(firebaseUser?.emailVerified)}
            authBusy={authBusy}
            onOpenAuth={() => {
              setAuthError(null);
              setAuthModalOpen(true);
            }}
            onSignOut={handleSignOut}
            onSyncCloud={refreshCloudOrPostgres}
            customers={customers}
            privacy={privacy}
            onTogglePrivacyMode={handleTogglePrivacyMode}
            onToggleMaskAmounts={handleToggleMaskAmounts}
            onToggleHideCustomerDetails={handleToggleHideCustomerDetails}
            voiceReadback={voiceReadback}
            onToggleVoiceReadback={() => setVoiceReadback((v) => !v)}
            onResetDemo={handleResetDemo}
          />
        )}

        <CustomerFormModal
          open={customerModalState.open}
          editingCustomer={customerModalState.editingCustomer}
          privacy={privacy}
          onClose={() => setCustomerModalState({ open: false, editingCustomer: null })}
          onCreate={handleCreateCustomer}
          onUpdate={handleUpdateCustomer}
        />

        <AuthModal
          open={authModalOpen}
          authBusy={authBusy}
          authError={authError}
          pendingVerificationEmail={
            firebaseUser && !firebaseUser.emailVerified ? firebaseUser.email : null
          }
          onClose={() => setAuthModalOpen(false)}
          onSignInGoogle={handleSignInGoogle}
          onSignInEmail={handleSignInEmail}
          onRegisterEmail={handleRegisterEmail}
          onResendVerification={handleResendVerification}
        />
      </AppShell>
    </MotionConfig>
  );
}
