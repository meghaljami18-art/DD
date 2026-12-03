# Dukaan Dost — Firestore Security Specification

## 1. Data Invariants
1. **Owner Isolation & Master Gate**: Every shop subcollection (`customers`, `items`, `drafts`, `bills`, `billItems`, `ledgerEntries`, `stockMovements`, `actionLogs`) belongs to `shops/{shopId}` and is only readable/writable by the verified owner (`request.auth.uid == ownerId && request.auth.token.email_verified == true` and `get(/databases/$(database)/documents/shops/$(shopId)).data.ownerId == request.auth.uid`).
2. **Append-Only Audit & Ledger**: `ledgerEntries`, `stockMovements`, `billItems`, and `actionLogs` are immutable once created (`allow update, delete: if false`). Corrections occur only via compensating reversal rows.
3. **Terminal State Locks**:
   - `drafts`: Once `status` becomes `'committed'` or `'cancelled'`, no subsequent update is permitted.
   - `bills`: Only `'active' -> 'reversed'` status transition is allowed; once `'reversed'`, no subsequent update is permitted.
4. **Fixed-Point Monetary & Quantity Strings**: Monetary strings (`balance`, `total`, `paidAmount`, `udhaarAmount`, `delta`, `balanceAfter`, `unitPrice`, `lineTotal`) must match decimal string regexes (`^\d+\.\d{2}$` or `^-?\d+\.\d{2}$`). Customer `balance` is never allowed to go negative.
5. **PII Isolation**: Customer names, `areaTag`, and `phone` live inside `shops/{shopId}/customers/{customerId}` and `users/{userId}` with zero public or cross-user `get` or `list` access.
6. **Path & Payload Hygiene**: Every path variable (`shopId`, `customerId`, `itemId`, `draftId`, `billId`, `lineId`, `entryId`, `movementId`, `logId`) must pass `isValidId(id)`. Every write enforces strict `keys().hasAll(...) && keys().hasOnly(...)` on create and `affectedKeys().hasOnly(...)` on update, plus server timestamp checks (`request.time`).

## 2. The "Dirty Dozen" Payloads (Must All Return PERMISSION_DENIED)
1. **Unauthenticated Customer Read**: Anonymous request reading `/shops/uid1/customers/c1`.
2. **Cross-Tenant Shop Access**: Signed-in `uid2` creating a customer under `/shops/uid1/customers/c99`.
3. **Identity Spoofing on Create**: Signed-in `uid2` creating `/shops/uid2/customers/c1` with `ownerId: "uid1"`.
4. **Unverified Email Write**: Signed-in user with `email_verified: false` attempting to create a customer or bill.
5. **Shadow / Ghost Field Injection**: Creating a customer with extra key `isAdmin: true` or `creditBypass: true`.
6. **Ledger Entry Mutation**: Owner attempting `update` or `delete` on `/shops/uid1/ledgerEntries/le1`.
7. **Stock Movement Mutation**: Owner attempting `update` or `delete` on `/shops/uid1/stockMovements/sm1`.
8. **Double Reversal / Re-activating Reversed Bill**: Updating `/shops/uid1/bills/b1` when `existing().status == 'reversed'` back to `'active'`.
9. **Double Commit on Draft**: Updating `/shops/uid1/drafts/d1` when `existing().status == 'committed'`.
10. **Negative Customer Balance**: Updating `/shops/uid1/customers/c1` with `balance: "-50.00"` (violates `^\d+\.\d{2}$`).
11. **ID Poisoning / Oversized String**: Creating a customer with document ID `../evil` or 2KB `name`.
12. **Client-Spoofed Timestamp / Blanket List Query**: Creating a document with backdated `createdAt` (`!= request.time`), or querying `collectionGroup`/`list` without filtering by `ownerId == request.auth.uid`.
