import type { User } from 'firebase/auth';
import {
  collection,
  doc,
  getDoc,
  getDocs,
  onSnapshot,
  query,
  runTransaction,
  serverTimestamp,
  setDoc,
  Timestamp,
  updateDoc,
  where,
  writeBatch,
  type Unsubscribe,
} from 'firebase/firestore';
import { db, handleFirestoreError, OperationType } from '../lib/firebase';
import type { BillRecord, CatalogItem, Customer, LedgerTransaction } from '../types/ledger';
import {
  computeLineTotalPaise,
  formatMoneyPaise,
  formatQtyMilli,
  negateScaledString,
  parseMoneyPaise,
  parseQtyMilli,
} from './decimal';
import { generateFirestoreId, parseAliasesText, sanitizeFirestoreId, truncateString } from './firestoreHelpers';
import {
  SharedValidationError,
  validateCustomerInput,
  validateRepaymentAgainstDuePaise,
  validateSalePaymentSplitPaise,
  type ServerPaymentMode,
} from './ledgerEngine';

export class FirestoreDomainError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = 'FirestoreDomainError';
    this.code = code;
  }
}

function timestampToIso(value: unknown): string {
  if (value instanceof Timestamp) {
    return value.toDate().toISOString();
  }
  if (value && typeof (value as { toDate?: () => Date }).toDate === 'function') {
    return (value as { toDate: () => Date }).toDate().toISOString();
  }
  if (typeof value === 'string' && value) {
    return value;
  }
  return new Date().toISOString();
}

function formatCleanQty(qtyStr: string): string {
  return qtyStr.replace(/(\.\d*?[1-9])0+$/, '$1').replace(/\.0+$/, '');
}

const STARTER_CUSTOMERS = [
  {
    id: 'cust_ramesh_dairy',
    name: 'Ramesh',
    nameAlt: 'Ramesh',
    areaTag: 'Lane 2',
    phone: '',
    balance: '0.00',
  },
  {
    id: 'cust_ramesh_main',
    name: 'Ramesh',
    nameAlt: 'Ramesh',
    areaTag: 'Main Road',
    phone: '',
    balance: '0.00',
  },
  {
    id: 'cust_suresh',
    name: 'Suresh',
    nameAlt: 'Suresh',
    areaTag: 'Lane 2',
    phone: '',
    balance: '0.00',
  },
  {
    id: 'cust_lakshmi',
    name: 'Lakshmi',
    nameAlt: 'Lakshmi',
    areaTag: 'Temple Street',
    phone: '',
    balance: '0.00',
  },
] as const;

const STARTER_ITEMS = [
  {
    id: 'item_rice',
    name: 'Rice',
    unit: 'kg' as const,
    price: '55.00',
    stockQty: '50.000',
    lowStockAt: '5.000',
    aliasesText: 'biyyam,బియ్యం,chawal,rice',
  },
  {
    id: 'item_toor_dal',
    name: 'Toor dal',
    unit: 'kg' as const,
    price: '120.00',
    stockQty: '25.000',
    lowStockAt: '5.000',
    aliasesText: 'pappu,పప్పు,kandi pappu,dal,toor dal',
  },
  {
    id: 'item_milk',
    name: 'Milk',
    unit: 'litre' as const,
    price: '56.00',
    stockQty: '20.000',
    lowStockAt: '5.000',
    aliasesText: 'paalu,పాలు,doodh,milk',
  },
  {
    id: 'item_cooking_oil',
    name: 'Cooking oil',
    unit: 'litre' as const,
    price: '140.00',
    stockQty: '40.000',
    lowStockAt: '5.000',
    aliasesText: 'nune,నూనె,tel,oil',
  },
] as const;

export async function ensureShopAndSeed(user: User): Promise<{ shopName: string }> {
  if (!user.emailVerified) {
    throw new FirestoreDomainError('EMAIL_NOT_VERIFIED', 'Verified Google email is required for Cloud Khata.');
  }

  const uid = sanitizeFirestoreId(user.uid, 'user');
  const email = truncateString(user.email || `${uid}@users.local`, 200);
  const displayName = truncateString(user.displayName || email.split('@')[0] || 'Shopkeeper', 120);

  const userRef = doc(db, 'users', uid);
  try {
    const userSnap = await getDoc(userRef);
    if (!userSnap.exists()) {
      await setDoc(userRef, {
        uid,
        email,
        displayName,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } else {
      const existing = userSnap.data();
      if (existing.email !== email || existing.displayName !== displayName) {
        await updateDoc(userRef, {
          email,
          displayName,
          updatedAt: serverTimestamp(),
        });
      }
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `users/${uid}`);
  }

  const shopRef = doc(db, 'shops', uid);
  let shopName = 'Dukaan Dost Store';
  let alreadySeeded = false;

  try {
    const shopSnap = await getDoc(shopRef);
    if (!shopSnap.exists()) {
      await setDoc(shopRef, {
        ownerId: uid,
        shopName,
        nextBillNo: 1,
        seeded: false,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } else {
      const data = shopSnap.data();
      shopName = truncateString(String(data.shopName || 'Dukaan Dost Store'), 120) || 'Dukaan Dost Store';
      alreadySeeded = Boolean(data.seeded);
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `shops/${uid}`);
  }

  if (alreadySeeded) return { shopName };

  try {
    const [custSnaps, itemSnaps] = await Promise.all([
      getDocs(query(collection(db, 'shops', uid, 'customers'), where('ownerId', '==', uid))),
      getDocs(query(collection(db, 'shops', uid, 'items'), where('ownerId', '==', uid))),
    ]);

    const existingCustIds = new Set(custSnaps.docs.map((d) => d.id));
    const existingItemIds = new Set(itemSnaps.docs.map((d) => d.id));

    const batch = writeBatch(db);
    if (custSnaps.empty) {
      for (const c of STARTER_CUSTOMERS) {
        if (!existingCustIds.has(c.id)) {
          batch.set(doc(db, 'shops', uid, 'customers', c.id), {
            ownerId: uid,
            name: c.name,
            nameAlt: c.nameAlt,
            areaTag: c.areaTag,
            phone: c.phone,
            balance: c.balance,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        }
      }
    }

    if (itemSnaps.empty) {
      for (const item of STARTER_ITEMS) {
        if (!existingItemIds.has(item.id)) {
          batch.set(doc(db, 'shops', uid, 'items', item.id), {
            ownerId: uid,
            name: item.name,
            unit: item.unit,
            price: item.price,
            stockQty: item.stockQty,
            lowStockAt: item.lowStockAt,
            active: true,
            aliasesText: item.aliasesText,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        }
      }
    }

    batch.update(shopRef, {
      shopName,
      seeded: true,
      updatedAt: serverTimestamp(),
    });

    await batch.commit();
    return { shopName };
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `shops/${uid}`);
  }
}

export interface ShopSnapshotPayload {
  customers: Customer[];
  catalogItems: CatalogItem[];
  bills: BillRecord[];
  transactions: LedgerTransaction[];
}

export function subscribeShopData(
  uid: string,
  onData: (payload: ShopSnapshotPayload) => void,
  onError: (err: Error) => void,
): Unsubscribe {
  const safeUid = sanitizeFirestoreId(uid, 'user');
  let customers: Customer[] = [];
  let catalogItems: CatalogItem[] = [];
  let rawBills: Array<Omit<BillRecord, 'items'>> = [];
  let rawEntries: Array<{
    id: string;
    customerId: string;
    customerName: string;
    entryType: 'credit' | 'repayment' | 'reversal';
    delta: string;
    balanceAfter: string;
    billId: string;
    billNo: string;
    paymentMode: '' | 'cash' | 'upi' | 'mixed' | 'udhaar';
    note: string;
    transcript: string;
    createdAt: string;
  }> = [];

  const billItemsCache = new Map<string, BillRecord['items']>();
  let gotCustomers = false;
  let gotItems = false;
  let disposed = false;

  const emit = () => {
    if (disposed || !gotCustomers || !gotItems) return;

    const billStatusById = new Map(rawBills.map((b) => [b.id, b.status]));
    const bills: BillRecord[] = rawBills.map((b) => ({
      ...b,
      items: billItemsCache.get(b.id) ?? [],
    }));

    const transactions: LedgerTransaction[] = rawEntries.map((entry) => {
      const deltaPaise = parseMoneyPaise(entry.delta) ?? 0n;
      const absPaise = deltaPaise < 0n ? -deltaPaise : deltaPaise;
      const balanceAfterPaise = parseMoneyPaise(entry.balanceAfter) ?? 0n;
      const type = deltaPaise >= 0n ? 'udhaar' : 'repayment';
      return {
        id: entry.id,
        customerId: entry.customerId,
        customerName: entry.customerName,
        type,
        amount: Number(formatMoneyPaise(absPaise)),
        note:
          entry.note ||
          (entry.entryType === 'reversal'
            ? 'Bill Reversal'
            : entry.billNo
              ? `Bill #${entry.billNo}`
              : type === 'udhaar'
                ? 'Kirana Udhaar'
                : 'Repayment'),
        source: entry.transcript ? 'voice' : 'manual',
        transcript: entry.transcript || undefined,
        timestamp: entry.createdAt,
        balanceAfter: Number(formatMoneyPaise(balanceAfterPaise)),
        billId: entry.billId || null,
        billNo: entry.billNo || null,
        billStatus: entry.billId ? billStatusById.get(entry.billId) ?? null : null,
        entryType: entry.entryType,
        paymentMode: entry.paymentMode || null,
      };
    });

    onData({ customers, catalogItems, bills, transactions });
  };

  const unsubCustomers = onSnapshot(
    query(collection(db, 'shops', safeUid, 'customers'), where('ownerId', '==', safeUid)),
    (snap) => {
      customers = snap.docs
        .map((d) => {
          const data = d.data();
          const balPaise = parseMoneyPaise(String(data.balance ?? '0.00')) ?? 0n;
          const name = String(data.name ?? '');
          return {
            id: d.id,
            name,
            nickname: String(data.nameAlt || name.split(/\s+/)[0] || ''),
            tag: String(data.areaTag || 'Registered Customer'),
            phone: String(data.phone || ''),
            balance: Number(formatMoneyPaise(balPaise)),
            updatedAt: timestampToIso(data.updatedAt ?? data.createdAt),
          };
        })
        .sort((a, b) => a.name.localeCompare(b.name) || a.tag.localeCompare(b.tag));
      gotCustomers = true;
      emit();
    },
    (err) => {
      try {
        handleFirestoreError(err, OperationType.LIST, `shops/${safeUid}/customers`);
      } catch (wrapped) {
        onError(wrapped instanceof Error ? wrapped : new Error(String(wrapped)));
      }
    },
  );

  const unsubItems = onSnapshot(
    query(collection(db, 'shops', safeUid, 'items'), where('ownerId', '==', safeUid)),
    (snap) => {
      catalogItems = snap.docs
        .map((d) => {
          const data = d.data();
          const rawPrice = typeof data.price === 'string' && data.price.trim() !== '' ? data.price : null;
          return {
            id: d.id,
            name: String(data.name ?? ''),
            unit: (data.unit ?? 'pcs') as CatalogItem['unit'],
            price: rawPrice,
            stock_qty: String(data.stockQty ?? '0.000'),
            low_stock_at: String(data.lowStockAt ?? '0.000'),
            active: Boolean(data.active ?? true),
            aliases: parseAliasesText(String(data.aliasesText ?? '')),
          };
        })
        .filter((item) => item.active)
        .sort((a, b) => a.name.localeCompare(b.name));
      gotItems = true;
      emit();
    },
    (err) => {
      try {
        handleFirestoreError(err, OperationType.LIST, `shops/${safeUid}/items`);
      } catch (wrapped) {
        onError(wrapped instanceof Error ? wrapped : new Error(String(wrapped)));
      }
    },
  );

  const unsubBills = onSnapshot(
    query(collection(db, 'shops', safeUid, 'bills'), where('ownerId', '==', safeUid)),
    (snap) => {
      rawBills = snap.docs
        .map((d) => {
          const data = d.data();
          const createdAt = timestampToIso(data.createdAt);
          const status = (data.status === 'reversed' ? 'reversed' : 'active') as 'active' | 'reversed';
          return {
            id: d.id,
            bill_no: String(data.billNo ?? ''),
            draft_id: String(data.draftId ?? ''),
            customer_id: data.customerId ? String(data.customerId) : null,
            customer_name: data.customerName ? String(data.customerName) : null,
            total: String(data.total ?? '0.00'),
            paid_amount: String(data.paidAmount ?? '0.00'),
            payment_mode: (data.paymentMode ?? 'udhaar') as BillRecord['payment_mode'],
            udhaar_amount: String(data.udhaarAmount ?? '0.00'),
            status,
            reversed_at: status === 'reversed' ? timestampToIso(data.updatedAt) : null,
            created_at: createdAt,
          };
        })
        .sort((a, b) => b.created_at.localeCompare(a.created_at));

      emit();

      // Hydrate billItems subcollection rows for newly observed bills
      for (const bill of rawBills) {
        if (billItemsCache.has(bill.id)) continue;
        getDocs(
          query(
            collection(db, 'shops', safeUid, 'bills', bill.id, 'billItems'),
            where('ownerId', '==', safeUid),
          ),
        )
          .then((itemsSnap) => {
            if (disposed) return;
            billItemsCache.set(
              bill.id,
              itemsSnap.docs.map((li) => {
                const row = li.data();
                return {
                  item_id: String(row.itemId ?? ''),
                  item_name: String(row.itemName ?? ''),
                  unit: String(row.unit ?? 'pcs'),
                  qty: String(row.qty ?? '0.000'),
                  unit_price: String(row.unitPrice ?? '0.00'),
                  line_total: String(row.lineTotal ?? '0.00'),
                };
              }),
            );
            emit();
          })
          .catch(() => {
            // Leave empty items fallback without breaking subscription
          });
      }
    },
    (err) => {
      try {
        handleFirestoreError(err, OperationType.LIST, `shops/${safeUid}/bills`);
      } catch (wrapped) {
        onError(wrapped instanceof Error ? wrapped : new Error(String(wrapped)));
      }
    },
  );

  const unsubEntries = onSnapshot(
    query(collection(db, 'shops', safeUid, 'ledgerEntries'), where('ownerId', '==', safeUid)),
    (snap) => {
      rawEntries = snap.docs
        .map((d) => {
          const data = d.data();
          return {
            id: d.id,
            customerId: String(data.customerId ?? ''),
            customerName: String(data.customerName ?? ''),
            entryType: (data.entryType ?? 'credit') as 'credit' | 'repayment' | 'reversal',
            delta: String(data.delta ?? '0.00'),
            balanceAfter: String(data.balanceAfter ?? '0.00'),
            billId: String(data.billId ?? ''),
            billNo: String(data.billNo ?? ''),
            paymentMode: (data.paymentMode ?? '') as '' | 'cash' | 'upi' | 'mixed' | 'udhaar',
            note: String(data.note ?? ''),
            transcript: String(data.transcript ?? ''),
            createdAt: timestampToIso(data.createdAt),
          };
        })
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id));
      emit();
    },
    (err) => {
      try {
        handleFirestoreError(err, OperationType.LIST, `shops/${safeUid}/ledgerEntries`);
      } catch (wrapped) {
        onError(wrapped instanceof Error ? wrapped : new Error(String(wrapped)));
      }
    },
  );

  return () => {
    disposed = true;
    unsubCustomers();
    unsubItems();
    unsubBills();
    unsubEntries();
  };
}

export async function fetchShopSnapshotOnce(uid: string): Promise<ShopSnapshotPayload> {
  const safeUid = sanitizeFirestoreId(uid, 'user');
  try {
    const [custSnap, itemSnap, billSnap, entrySnap] = await Promise.all([
      getDocs(query(collection(db, 'shops', safeUid, 'customers'), where('ownerId', '==', safeUid))),
      getDocs(query(collection(db, 'shops', safeUid, 'items'), where('ownerId', '==', safeUid))),
      getDocs(query(collection(db, 'shops', safeUid, 'bills'), where('ownerId', '==', safeUid))),
      getDocs(query(collection(db, 'shops', safeUid, 'ledgerEntries'), where('ownerId', '==', safeUid))),
    ]);

    const customers: Customer[] = custSnap.docs
      .map((d) => {
        const data = d.data();
        const balPaise = parseMoneyPaise(String(data.balance ?? '0.00')) ?? 0n;
        const name = String(data.name ?? '');
        return {
          id: d.id,
          name,
          nickname: String(data.nameAlt || name.split(/\s+/)[0] || ''),
          tag: String(data.areaTag || 'Registered Customer'),
          phone: String(data.phone || ''),
          balance: Number(formatMoneyPaise(balPaise)),
          updatedAt: timestampToIso(data.updatedAt ?? data.createdAt),
        };
      })
      .sort((a, b) => a.name.localeCompare(b.name) || a.tag.localeCompare(b.tag));

    const catalogItems: CatalogItem[] = itemSnap.docs
      .map((d) => {
        const data = d.data();
        const rawPrice = typeof data.price === 'string' && data.price.trim() !== '' ? data.price : null;
        return {
          id: d.id,
          name: String(data.name ?? ''),
          unit: (data.unit ?? 'pcs') as CatalogItem['unit'],
          price: rawPrice,
          stock_qty: String(data.stockQty ?? '0.000'),
          low_stock_at: String(data.lowStockAt ?? '0.000'),
          active: Boolean(data.active ?? true),
          aliases: parseAliasesText(String(data.aliasesText ?? '')),
        };
      })
      .filter((item) => item.active)
      .sort((a, b) => a.name.localeCompare(b.name));

    const billsWithItems = await Promise.all(
      billSnap.docs.map(async (d) => {
        const data = d.data();
        const status = (data.status === 'reversed' ? 'reversed' : 'active') as 'active' | 'reversed';
        const lineSnap = await getDocs(
          query(collection(db, 'shops', safeUid, 'bills', d.id, 'billItems'), where('ownerId', '==', safeUid)),
        );
        return {
          id: d.id,
          bill_no: String(data.billNo ?? ''),
          draft_id: String(data.draftId ?? ''),
          customer_id: data.customerId ? String(data.customerId) : null,
          customer_name: data.customerName ? String(data.customerName) : null,
          total: String(data.total ?? '0.00'),
          paid_amount: String(data.paidAmount ?? '0.00'),
          payment_mode: (data.paymentMode ?? 'udhaar') as BillRecord['payment_mode'],
          udhaar_amount: String(data.udhaarAmount ?? '0.00'),
          status,
          reversed_at: status === 'reversed' ? timestampToIso(data.updatedAt) : null,
          created_at: timestampToIso(data.createdAt),
          items: lineSnap.docs.map((li) => {
            const row = li.data();
            return {
              item_id: String(row.itemId ?? ''),
              item_name: String(row.itemName ?? ''),
              unit: String(row.unit ?? 'pcs'),
              qty: String(row.qty ?? '0.000'),
              unit_price: String(row.unitPrice ?? '0.00'),
              line_total: String(row.lineTotal ?? '0.00'),
            };
          }),
        };
      }),
    );
    billsWithItems.sort((a, b) => b.created_at.localeCompare(a.created_at));
    const billStatusById = new Map(billsWithItems.map((b) => [b.id, b.status]));

    const transactions: LedgerTransaction[] = entrySnap.docs
      .map((d) => {
        const data = d.data();
        const delta = String(data.delta ?? '0.00');
        const deltaPaise = parseMoneyPaise(delta) ?? 0n;
        const absPaise = deltaPaise < 0n ? -deltaPaise : deltaPaise;
        const balanceAfterPaise = parseMoneyPaise(String(data.balanceAfter ?? '0.00')) ?? 0n;
        const type: LedgerTransaction['type'] = deltaPaise >= 0n ? 'udhaar' : 'repayment';
        const billId = String(data.billId ?? '');
        const billNo = String(data.billNo ?? '');
        const entryType = (data.entryType ?? 'credit') as 'credit' | 'repayment' | 'reversal';
        const transcript = String(data.transcript ?? '');
        return {
          id: d.id,
          customerId: String(data.customerId ?? ''),
          customerName: String(data.customerName ?? ''),
          type,
          amount: Number(formatMoneyPaise(absPaise)),
          note:
            String(data.note ?? '') ||
            (entryType === 'reversal'
              ? 'Bill Reversal'
              : billNo
                ? `Bill #${billNo}`
                : type === 'udhaar'
                  ? 'Kirana Udhaar'
                  : 'Repayment'),
          source: transcript ? ('voice' as const) : ('manual' as const),
          transcript: transcript || undefined,
          timestamp: timestampToIso(data.createdAt),
          balanceAfter: Number(formatMoneyPaise(balanceAfterPaise)),
          billId: billId || null,
          billNo: billNo || null,
          billStatus: billId ? billStatusById.get(billId) ?? null : null,
          entryType,
          paymentMode: (String(data.paymentMode ?? '') || null) as LedgerTransaction['paymentMode'],
        };
      })
      .sort((a, b) => b.timestamp.localeCompare(a.timestamp) || b.id.localeCompare(a.id));

    return { customers, catalogItems, bills: billsWithItems, transactions };
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, `shops/${safeUid}`);
  }
}

export async function createFirestoreCustomer(
  uid: string,
  input: { name: string; tag: string; phone: string; openingBalance?: number },
): Promise<Customer> {
  const startedAt = Date.now();
  const safeUid = sanitizeFirestoreId(uid, 'user');
  const check = validateCustomerInput(input.name, input.phone);
  if (!check.valid) {
    throw new FirestoreDomainError('INVALID_REQUEST', check.error || 'Invalid customer details.');
  }

  const cleanName = truncateString(input.name, 120);
  const firstWord = truncateString(cleanName.split(/\s+/)[0] || '', 120);
  const cleanTag = truncateString(input.tag || 'Registered Customer', 120);
  const cleanPhone = truncateString(input.phone.replace(/[\s-]/g, ''), 20);
  const openingPaise =
    input.openingBalance && input.openingBalance > 0
      ? BigInt(Math.round(input.openingBalance)) * 100n
      : 0n;
  const formattedOpening = formatMoneyPaise(openingPaise);
  const customerId = generateFirestoreId('cust');
  const custRef = doc(db, 'shops', safeUid, 'customers', customerId);

  try {
    await runTransaction(db, async (tx) => {
      tx.set(custRef, {
        ownerId: safeUid,
        name: cleanName,
        nameAlt: firstWord,
        areaTag: cleanTag,
        phone: cleanPhone,
        balance: formattedOpening,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });

      if (openingPaise > 0n) {
        const entryId = generateFirestoreId('le');
        tx.set(doc(db, 'shops', safeUid, 'ledgerEntries', entryId), {
          ownerId: safeUid,
          customerId,
          customerName: cleanName,
          entryType: 'credit',
          delta: formattedOpening,
          balanceAfter: formattedOpening,
          billId: '',
          billNo: '',
          draftId: '',
          reversesEntryId: '',
          paymentMode: '',
          note: 'Opening Balance',
          transcript: '',
          createdAt: serverTimestamp(),
        });
      }

      tx.set(doc(db, 'shops', safeUid, 'actionLogs', generateFirestoreId('log')), {
        ownerId: safeUid,
        draftId: '',
        action: 'customer_created',
        entityType: 'customer',
        entityId: customerId,
        outcome: 'success',
        errorCode: '',
        latencyMs: Math.max(0, Date.now() - startedAt),
        createdAt: serverTimestamp(),
      });
    });

    return {
      id: customerId,
      name: cleanName,
      nickname: firstWord,
      tag: cleanTag,
      phone: cleanPhone,
      balance: Number(formattedOpening),
      updatedAt: new Date().toISOString(),
    };
  } catch (err) {
    if (err instanceof FirestoreDomainError) throw err;
    handleFirestoreError(err, OperationType.CREATE, `shops/${safeUid}/customers/${customerId}`);
  }
}

export async function updateFirestoreCustomer(
  uid: string,
  customerId: string,
  input: { name: string; tag: string; phone: string },
): Promise<void> {
  const safeUid = sanitizeFirestoreId(uid, 'user');
  const safeCustId = sanitizeFirestoreId(customerId, 'cust');
  const check = validateCustomerInput(input.name, input.phone);
  if (!check.valid) {
    throw new FirestoreDomainError('INVALID_REQUEST', check.error || 'Invalid customer details.');
  }
  const cleanName = truncateString(input.name, 120);
  const firstWord = truncateString(cleanName.split(/\s+/)[0] || '', 120);
  const cleanTag = truncateString(input.tag || 'Registered Customer', 120);
  const cleanPhone = truncateString(input.phone.replace(/[\s-]/g, ''), 20);
  const custRef = doc(db, 'shops', safeUid, 'customers', safeCustId);

  try {
    await updateDoc(custRef, {
      name: cleanName,
      nameAlt: firstWord,
      areaTag: cleanTag,
      phone: cleanPhone,
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `shops/${safeUid}/customers/${safeCustId}`);
  }
}

export async function updateFirestoreShopName(uid: string, shopName: string): Promise<string> {
  const safeUid = sanitizeFirestoreId(uid, 'user');
  const cleanShop = truncateString(shopName, 120);
  if (!cleanShop || cleanShop.length < 2) {
    throw new FirestoreDomainError('INVALID_REQUEST', 'Enter a store name (at least 2 characters).');
  }
  const shopRef = doc(db, 'shops', safeUid);
  try {
    await updateDoc(shopRef, {
      shopName: cleanShop,
      updatedAt: serverTimestamp(),
    });
    return cleanShop;
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `shops/${safeUid}`);
  }
}

export async function createAndCommitFirestoreDraft(
  uid: string,
  params: {
    idempotencyKey: string;
    transactionType: 'sale' | 'udhaar' | 'repayment';
    customerId: string | null;
    paymentMode?: ServerPaymentMode;
    paidAmount?: string;
    amount?: string;
    items?: Array<{ item_id: string; qty: string }>;
    note?: string;
    transcript?: string;
  },
): Promise<{
  billNo: string | null;
  customer: Customer;
  idempotent: boolean;
}> {
  const startedAt = Date.now();
  const safeUid = sanitizeFirestoreId(uid, 'user');
  const draftId = sanitizeFirestoreId(params.idempotencyKey, 'draft');
  const shopRef = doc(db, 'shops', safeUid);
  const draftRef = doc(db, 'shops', safeUid, 'drafts', draftId);
  const cleanCustomerId = params.customerId ? sanitizeFirestoreId(params.customerId, 'cust') : '';
  const cleanNote = truncateString(params.note, 300);
  const cleanTranscript = truncateString(params.transcript, 500);

  const logRejected = (code: string) => {
    const logRef = doc(db, 'shops', safeUid, 'actionLogs', generateFirestoreId('log'));
    void setDoc(logRef, {
      ownerId: safeUid,
      draftId,
      action: 'committed',
      entityType: 'draft',
      entityId: draftId,
      outcome: 'rejected',
      errorCode: truncateString(code, 64),
      latencyMs: Math.max(0, Date.now() - startedAt),
      createdAt: serverTimestamp(),
    }).catch(() => {});
  };

  try {
    const existingDraftSnap = await getDoc(draftRef);
    if (existingDraftSnap.exists()) {
      const existingData = existingDraftSnap.data();
      if (existingData.status === 'committed') {
        const custSnap = cleanCustomerId
          ? await getDoc(doc(db, 'shops', safeUid, 'customers', cleanCustomerId))
          : null;
        const custData = custSnap?.data();
        const balPaise = parseMoneyPaise(String(custData?.balance ?? '0.00')) ?? 0n;
        return {
          billNo: null,
          idempotent: true,
          customer: custSnap?.exists() && custData
            ? {
                id: custSnap.id,
                name: String(custData.name ?? ''),
                nickname: String(custData.nameAlt ?? ''),
                tag: String(custData.areaTag ?? 'Registered Customer'),
                phone: String(custData.phone ?? ''),
                balance: Number(formatMoneyPaise(balPaise)),
                updatedAt: timestampToIso(custData.updatedAt),
              }
            : {
                id: 'walkin',
                name: 'Walk-in Customer',
                tag: 'Cash/UPI Sale',
                phone: '',
                balance: 0,
                updatedAt: new Date().toISOString(),
              },
        };
      }
      if (existingData.status === 'cancelled') {
        throw new FirestoreDomainError('INVALID_DRAFT_STATUS', 'This draft was cancelled.');
      }
    } else {
      const previewAmountPaise = parseMoneyPaise(params.amount ?? '0.00') ?? 0n;
      const previewPaidPaise = parseMoneyPaise(params.paidAmount ?? '0.00') ?? 0n;
      const paymentMode: ServerPaymentMode =
        params.paymentMode ?? (params.transactionType === 'repayment' ? 'cash' : 'udhaar');

      await setDoc(draftRef, {
        ownerId: safeUid,
        idempotencyKey: truncateString(params.idempotencyKey, 128) || draftId,
        transactionType: params.transactionType,
        customerId: cleanCustomerId,
        paymentMode,
        total: formatMoneyPaise(previewAmountPaise >= 0n ? previewAmountPaise : 0n),
        paidAmount: formatMoneyPaise(previewPaidPaise >= 0n ? previewPaidPaise : 0n),
        udhaarAmount: '0.00',
        itemsSummary: truncateString(
          (params.items ?? []).map((i) => `${i.qty} x ${i.item_id}`).join(', '),
          500,
        ),
        note: cleanNote,
        transcript: cleanTranscript,
        status: 'awaiting_confirmation',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }

    const result = await runTransaction(db, async (tx) => {
      const shopSnap = await tx.get(shopRef);
      if (!shopSnap.exists()) {
        throw new FirestoreDomainError('SHOP_NOT_FOUND', 'Shop record was not initialized.');
      }
      const draftSnap = await tx.get(draftRef);
      if (!draftSnap.exists()) {
        throw new FirestoreDomainError('DRAFT_NOT_FOUND', 'Draft not found.');
      }
      const draftData = draftSnap.data();

      const custRef = cleanCustomerId ? doc(db, 'shops', safeUid, 'customers', cleanCustomerId) : null;
      const custSnap = custRef ? await tx.get(custRef) : null;
      if (custRef && (!custSnap || !custSnap.exists())) {
        throw new FirestoreDomainError('CUSTOMER_NOT_FOUND', 'Customer not found.');
      }

      if (draftData.status === 'committed') {
        const custData = custSnap?.data();
        const balPaise = parseMoneyPaise(String(custData?.balance ?? '0.00')) ?? 0n;
        return {
          billNo: null,
          idempotent: true,
          customer: custSnap?.exists() && custData
            ? {
                id: custSnap.id,
                name: String(custData.name ?? ''),
                nickname: String(custData.nameAlt ?? ''),
                tag: String(custData.areaTag ?? 'Registered Customer'),
                phone: String(custData.phone ?? ''),
                balance: Number(formatMoneyPaise(balPaise)),
                updatedAt: timestampToIso(custData.updatedAt),
              }
            : {
                id: 'walkin',
                name: 'Walk-in Customer',
                tag: 'Cash/UPI Sale',
                phone: '',
                balance: 0,
                updatedAt: new Date().toISOString(),
              },
        };
      }

      if (params.transactionType === 'sale') {
        const rawLines = params.items ?? [];
        if (rawLines.length === 0) {
          throw new FirestoreDomainError('INVALID_QUANTITY', 'Add at least one item to create a bill.');
        }

        const parsedLines = rawLines.map((line) => {
          const itemId = sanitizeFirestoreId(line.item_id, 'item');
          const qtyMilli = parseQtyMilli(line.qty, 'qty');
          if (qtyMilli === null || qtyMilli <= 0n) {
            throw new FirestoreDomainError('INVALID_QUANTITY', 'Item quantity must be greater than zero.');
          }
          return {
            itemId,
            qtyMilli,
            qty: formatQtyMilli(qtyMilli),
          };
        });

        const uniqueSortedIds = Array.from(new Set(parsedLines.map((l) => l.itemId))).sort();
        const itemSnaps = await Promise.all(
          uniqueSortedIds.map((id) => tx.get(doc(db, 'shops', safeUid, 'items', id))),
        );
        const itemMap = new Map(itemSnaps.map((s) => [s.id, s]));

        const requestedByItem = new Map<string, bigint>();
        for (const line of parsedLines) {
          requestedByItem.set(line.itemId, (requestedByItem.get(line.itemId) ?? 0n) + line.qtyMilli);
        }

        for (const [itemId, totalRequestedMilli] of requestedByItem.entries()) {
          const snap = itemMap.get(itemId);
          const data = snap?.data();
          if (!snap?.exists() || !data || !data.active) {
            throw new FirestoreDomainError('ITEM_NOT_FOUND', 'One or more items were not found or are inactive.');
          }
          const rawPrice = typeof data.price === 'string' ? data.price.trim() : '';
          if (!rawPrice) {
            throw new FirestoreDomainError('ITEM_PRICE_MISSING', `Price is not set for item "${data.name}".`);
          }
          const stockMilli = parseQtyMilli(String(data.stockQty ?? '0.000'), 'stockQty');
          if (stockMilli === null || stockMilli < totalRequestedMilli) {
            throw new FirestoreDomainError('INSUFFICIENT_STOCK', `Insufficient stock for "${data.name}".`);
          }
        }

        let totalPaise = 0n;
        const authoritativeLines = parsedLines.map((line) => {
          const data = itemMap.get(line.itemId)!.data()!;
          const unitPricePaise = parseMoneyPaise(String(data.price), 'price');
          if (unitPricePaise === null || unitPricePaise < 0n) {
            throw new FirestoreDomainError('ITEM_PRICE_MISSING', `Invalid price for "${data.name}".`);
          }
          const lineTotalPaise = computeLineTotalPaise(line.qtyMilli, unitPricePaise);
          totalPaise += lineTotalPaise;
          return {
            itemId: line.itemId,
            itemName: truncateString(String(data.name), 120),
            unit: String(data.unit) as CatalogItem['unit'],
            qty: line.qty,
            unitPrice: formatMoneyPaise(unitPricePaise),
            lineTotal: formatMoneyPaise(lineTotalPaise),
          };
        });

        const paymentMode: ServerPaymentMode = params.paymentMode ?? 'udhaar';
        const requestedPaidPaise =
          params.paidAmount !== undefined && params.paidAmount !== ''
            ? parseMoneyPaise(params.paidAmount, 'paid_amount')
            : null;
        if (params.paidAmount !== undefined && params.paidAmount !== '' && requestedPaidPaise === null) {
          throw new FirestoreDomainError('INVALID_PAYMENT_SPLIT', 'Enter a valid paid amount.');
        }

        const { paidPaise, udhaarPaise } = validateSalePaymentSplitPaise({
          totalPaise,
          paymentMode,
          requestedPaidPaise,
          hasCustomer: Boolean(custSnap?.exists()),
        });

        const nextBillNoNum = Number(shopSnap.data()?.nextBillNo ?? 1);
        const billNo = String(nextBillNoNum);
        const billId = generateFirestoreId('bill');
        const billRef = doc(db, 'shops', safeUid, 'bills', billId);
        const custData = custSnap?.data();
        const custName = custData ? truncateString(String(custData.name), 120) : '';
        const itemsSummary = truncateString(
          authoritativeLines.map((l) => `${formatCleanQty(l.qty)} ${l.unit} ${l.itemName}`).join(', '),
          500,
        );

        tx.update(draftRef, {
          status: 'committed',
          updatedAt: serverTimestamp(),
        });

        tx.update(shopRef, {
          nextBillNo: nextBillNoNum + 1,
          updatedAt: serverTimestamp(),
        });

        tx.set(billRef, {
          ownerId: safeUid,
          billNo,
          draftId,
          customerId: cleanCustomerId,
          customerName: custName,
          total: formatMoneyPaise(totalPaise),
          paidAmount: formatMoneyPaise(paidPaise),
          paymentMode,
          udhaarAmount: formatMoneyPaise(udhaarPaise),
          itemsSummary,
          status: 'active',
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });

        for (const line of authoritativeLines) {
          tx.set(doc(db, 'shops', safeUid, 'bills', billId, 'billItems', generateFirestoreId('li')), {
            ownerId: safeUid,
            billId,
            itemId: line.itemId,
            itemName: line.itemName,
            unit: line.unit,
            qty: line.qty,
            unitPrice: line.unitPrice,
            lineTotal: line.lineTotal,
            createdAt: serverTimestamp(),
          });
        }

        for (const [itemId, totalRequestedMilli] of requestedByItem.entries()) {
          const itemData = itemMap.get(itemId)!.data()!;
          const stockMilli = parseQtyMilli(String(itemData.stockQty), 'stockQty')!;
          const nextStock = formatQtyMilli(stockMilli - totalRequestedMilli);
          tx.update(doc(db, 'shops', safeUid, 'items', itemId), {
            stockQty: nextStock,
            updatedAt: serverTimestamp(),
          });
          tx.set(doc(db, 'shops', safeUid, 'stockMovements', generateFirestoreId('sm')), {
            ownerId: safeUid,
            itemId,
            delta: `-${formatQtyMilli(totalRequestedMilli)}`,
            reason: 'sale',
            billId,
            reversesMovementId: '',
            createdAt: serverTimestamp(),
          });
        }

        let updatedBalancePaise = custData ? parseMoneyPaise(String(custData.balance ?? '0.00')) ?? 0n : 0n;
        if (udhaarPaise > 0n) {
          if (!custRef || !custData) {
            throw new FirestoreDomainError('CUSTOMER_REQUIRED', 'Credit sales require a named customer.');
          }
          updatedBalancePaise += udhaarPaise;
          const formattedBalance = formatMoneyPaise(updatedBalancePaise);
          tx.update(custRef, {
            balance: formattedBalance,
            updatedAt: serverTimestamp(),
          });
          tx.set(doc(db, 'shops', safeUid, 'ledgerEntries', generateFirestoreId('le')), {
            ownerId: safeUid,
            customerId: cleanCustomerId,
            customerName: custName,
            entryType: 'credit',
            delta: formatMoneyPaise(udhaarPaise),
            balanceAfter: formattedBalance,
            billId,
            billNo,
            draftId,
            reversesEntryId: '',
            paymentMode,
            note: cleanNote || itemsSummary || `Bill #${billNo}`,
            transcript: cleanTranscript,
            createdAt: serverTimestamp(),
          });
        }

        tx.set(doc(db, 'shops', safeUid, 'actionLogs', generateFirestoreId('log')), {
          ownerId: safeUid,
          draftId,
          action: 'committed',
          entityType: 'bill',
          entityId: billId,
          outcome: 'success',
          errorCode: '',
          latencyMs: Math.max(0, Date.now() - startedAt),
          createdAt: serverTimestamp(),
        });

        return {
          billNo,
          idempotent: false,
          customer:
            custSnap && custData
              ? {
                  id: custSnap.id,
                  name: custName,
                  nickname: String(custData.nameAlt ?? ''),
                  tag: String(custData.areaTag ?? 'Registered Customer'),
                  phone: String(custData.phone ?? ''),
                  balance: Number(formatMoneyPaise(updatedBalancePaise)),
                  updatedAt: new Date().toISOString(),
                }
              : {
                  id: 'walkin',
                  name: 'Walk-in Customer',
                  tag: `Bill #${billNo}`,
                  phone: '',
                  balance: 0,
                  updatedAt: new Date().toISOString(),
                },
        };
      }

      // udhaar or repayment (no items)
      if (!custRef || !custSnap || !custSnap.exists()) {
        throw new FirestoreDomainError('CUSTOMER_REQUIRED', 'Select a customer before saving.');
      }
      const custData = custSnap.data();
      const custName = truncateString(String(custData.name), 120);
      const currentBalPaise = parseMoneyPaise(String(custData.balance ?? '0.00')) ?? 0n;
      const amountPaise = parseMoneyPaise(params.amount ?? '0.00', 'amount');
      if (amountPaise === null || amountPaise <= 0n) {
        throw new FirestoreDomainError('INVALID_QUANTITY', 'Amount must be greater than zero.');
      }

      let nextBalPaise: bigint;
      let entryType: 'credit' | 'repayment';
      let deltaStr: string;
      let mode: '' | 'cash' | 'upi' | 'udhaar';

      if (params.transactionType === 'repayment') {
        validateRepaymentAgainstDuePaise(amountPaise, currentBalPaise);
        nextBalPaise = currentBalPaise - amountPaise;
        entryType = 'repayment';
        deltaStr = `-${formatMoneyPaise(amountPaise)}`;
        mode = params.paymentMode === 'upi' ? 'upi' : 'cash';
      } else {
        nextBalPaise = currentBalPaise + amountPaise;
        entryType = 'credit';
        deltaStr = formatMoneyPaise(amountPaise);
        mode = 'udhaar';
      }

      const formattedNextBal = formatMoneyPaise(nextBalPaise);
      const entryId = generateFirestoreId('le');

      tx.update(draftRef, {
        status: 'committed',
        updatedAt: serverTimestamp(),
      });
      tx.update(custRef, {
        balance: formattedNextBal,
        updatedAt: serverTimestamp(),
      });
      tx.set(doc(db, 'shops', safeUid, 'ledgerEntries', entryId), {
        ownerId: safeUid,
        customerId: cleanCustomerId,
        customerName: custName,
        entryType,
        delta: deltaStr,
        balanceAfter: formattedNextBal,
        billId: '',
        billNo: '',
        draftId,
        reversesEntryId: '',
        paymentMode: mode,
        note: cleanNote || (entryType === 'repayment' ? 'Cash / UPI Repayment' : 'Kirana Udhaar'),
        transcript: cleanTranscript,
        createdAt: serverTimestamp(),
      });
      tx.set(doc(db, 'shops', safeUid, 'actionLogs', generateFirestoreId('log')), {
        ownerId: safeUid,
        draftId,
        action: 'committed',
        entityType: 'ledger_entry',
        entityId: entryId,
        outcome: 'success',
        errorCode: '',
        latencyMs: Math.max(0, Date.now() - startedAt),
        createdAt: serverTimestamp(),
      });

      return {
        billNo: null,
        idempotent: false,
        customer: {
          id: custSnap.id,
          name: custName,
          nickname: String(custData.nameAlt ?? ''),
          tag: String(custData.areaTag ?? 'Registered Customer'),
          phone: String(custData.phone ?? ''),
          balance: Number(formattedNextBal),
          updatedAt: new Date().toISOString(),
        },
      };
    });

    return result;
  } catch (err) {
    if (err instanceof FirestoreDomainError) {
      logRejected(err.code);
      throw err;
    }
    if (err instanceof SharedValidationError) {
      logRejected(err.code);
      throw new FirestoreDomainError(err.code, err.message);
    }
    handleFirestoreError(err, OperationType.WRITE, `shops/${safeUid}/drafts/${draftId}`);
  }
}

export async function reverseFirestoreBill(
  uid: string,
  billId: string,
  reason = 'Reversed from ledger',
): Promise<void> {
  const startedAt = Date.now();
  const safeUid = sanitizeFirestoreId(uid, 'user');
  const safeBillId = sanitizeFirestoreId(billId, 'bill');
  const billRef = doc(db, 'shops', safeUid, 'bills', safeBillId);
  const cleanReason = truncateString(reason, 250) || 'Reversed from ledger';

  try {
    // Query single-field ownerId to avoid needing Firestore composite indexes, then filter in JS
    const [smSnap, leSnap] = await Promise.all([
      getDocs(query(collection(db, 'shops', safeUid, 'stockMovements'), where('ownerId', '==', safeUid))),
      getDocs(query(collection(db, 'shops', safeUid, 'ledgerEntries'), where('ownerId', '==', safeUid))),
    ]);

    const originalMoves = smSnap.docs
      .map((d) => {
        const data = d.data() as Record<string, unknown>;
        return {
          id: d.id,
          billId: String(data.billId ?? ''),
          reason: String(data.reason ?? ''),
          itemId: String(data.itemId ?? ''),
          delta: String(data.delta ?? '0.000'),
        };
      })
      .filter((m) => m.billId === safeBillId && m.reason === 'sale');

    const originalEntries = leSnap.docs
      .map((d) => {
        const data = d.data() as Record<string, unknown>;
        return {
          id: d.id,
          billId: String(data.billId ?? ''),
          entryType: String(data.entryType ?? ''),
          delta: String(data.delta ?? '0.00'),
        };
      })
      .filter((e) => e.billId === safeBillId && e.entryType !== 'reversal');

    await runTransaction(db, async (tx) => {
      const billSnap = await tx.get(billRef);
      if (!billSnap.exists()) {
        throw new FirestoreDomainError('BILL_NOT_FOUND', 'Bill not found.');
      }
      const billData = billSnap.data();
      if (billData.status === 'reversed') {
        throw new FirestoreDomainError('BILL_ALREADY_REVERSED', 'This bill has already been reversed.');
      }

      const billCustomerId = typeof billData.customerId === 'string' ? billData.customerId : '';
      const custRef = billCustomerId ? doc(db, 'shops', safeUid, 'customers', billCustomerId) : null;
      const custSnap = custRef ? await tx.get(custRef) : null;

      const uniqueItemIds = Array.from(new Set(originalMoves.map((m) => String(m.itemId)))).sort();
      const itemSnaps = await Promise.all(
        uniqueItemIds.map((id) => tx.get(doc(db, 'shops', safeUid, 'items', id))),
      );
      const itemMap = new Map(itemSnaps.map((s) => [s.id, s]));

      const restoreByItem = new Map<string, bigint>();
      for (const m of originalMoves) {
        const itemId = String(m.itemId);
        const revDeltaMilli = parseQtyMilli(negateScaledString(String(m.delta), 3), 'delta') ?? 0n;
        restoreByItem.set(itemId, (restoreByItem.get(itemId) ?? 0n) + revDeltaMilli);
      }

      tx.update(billRef, {
        status: 'reversed',
        updatedAt: serverTimestamp(),
      });

      for (const [itemId, restoreMilli] of restoreByItem.entries()) {
        const snap = itemMap.get(itemId);
        if (!snap?.exists()) continue;
        const currMilli = parseQtyMilli(String(snap.data().stockQty ?? '0.000'), 'stockQty') ?? 0n;
        tx.update(doc(db, 'shops', safeUid, 'items', itemId), {
          stockQty: formatQtyMilli(currMilli + restoreMilli),
          updatedAt: serverTimestamp(),
        });
      }

      for (const m of originalMoves) {
        tx.set(doc(db, 'shops', safeUid, 'stockMovements', generateFirestoreId('sm')), {
          ownerId: safeUid,
          itemId: String(m.itemId),
          delta: negateScaledString(String(m.delta), 3),
          reason: 'reversal',
          billId: safeBillId,
          reversesMovementId: m.id,
          createdAt: serverTimestamp(),
        });
      }

      if (originalEntries.length > 0 && custRef && custSnap?.exists()) {
        const custData = custSnap.data();
        const custName = truncateString(String(custData.name ?? ''), 120);
        let runningBalancePaise = parseMoneyPaise(String(custData.balance ?? '0.00')) ?? 0n;

        for (const entry of originalEntries) {
          const revDeltaStr = negateScaledString(String(entry.delta), 2);
          const revDeltaPaise = parseMoneyPaise(revDeltaStr, 'delta') ?? 0n;
          runningBalancePaise += revDeltaPaise;
          if (runningBalancePaise < 0n) {
            throw new FirestoreDomainError(
              'REVERSAL_EXCEEDS_BALANCE',
              'Cannot reverse credit bill because part of this due was already repaid.',
            );
          }

          const formattedBal = formatMoneyPaise(runningBalancePaise);
          tx.set(doc(db, 'shops', safeUid, 'ledgerEntries', generateFirestoreId('le')), {
            ownerId: safeUid,
            customerId: billCustomerId,
            customerName: custName,
            entryType: 'reversal',
            delta: revDeltaStr,
            balanceAfter: formattedBal,
            billId: safeBillId,
            billNo: String(billData.billNo ?? ''),
            draftId: String(billData.draftId ?? ''),
            reversesEntryId: entry.id,
            paymentMode: '',
            note: truncateString(`Reversal: ${cleanReason}`, 300),
            transcript: '',
            createdAt: serverTimestamp(),
          });
        }

        tx.update(custRef, {
          balance: formatMoneyPaise(runningBalancePaise),
          updatedAt: serverTimestamp(),
        });
      }

      tx.set(doc(db, 'shops', safeUid, 'actionLogs', generateFirestoreId('log')), {
        ownerId: safeUid,
        draftId: String(billData.draftId ?? ''),
        action: 'reversed',
        entityType: 'bill',
        entityId: safeBillId,
        outcome: 'success',
        errorCode: '',
        latencyMs: Math.max(0, Date.now() - startedAt),
        createdAt: serverTimestamp(),
      });
    });
  } catch (err) {
    if (err instanceof FirestoreDomainError) throw err;
    handleFirestoreError(err, OperationType.UPDATE, `shops/${safeUid}/bills/${safeBillId}`);
  }
}
