# Security Summary

**Reviewed Files**: 28
**Issues Resolved**: 9

### Issues Resolved
| Area | File | Line | What Was Happening | Impact | Status | How It Was Fixed |
|---|---|---|---|---|---|---|
| Unauthenticated REST API | `src/server/apiRouter.ts` | 85 | All PostgreSQL endpoints (`/api/customers`, `/api/items`, `/api/transactions`, `/api/action-log`, `/api/drafts`, `/api/drafts/:id/commit`, `/api/bills/:id/reverse`) accepted anonymous requests without checking user identity. | Critical | Fixed | Added fail-closed Firebase ID token verification middleware (`createRequireAuthMiddleware`) before every protected `/api/*` route while leaving `GET /api/livez` and `GET /api/health` public. |
| Missing Multi-Tenant Isolation | `migrations/003_multi_tenant_shopkeeper_isolation.sql` / `src/server/ledgerService.ts` | 10 / 424 | PostgreSQL tables and queries had no `owner_id` shopkeeper scope, allowing any caller to list, draft against, commit, or reverse any customer, item, or bill across shops. | Critical | Fixed | Added non-destructive `shopkeepers` table, nullable `owner_id` foreign keys preserving legacy rows, per-owner unique indexes, DB-level cross-tenant reference triggers (`enforce_tenant_reference_match`), and strict `owner_id` query/mutation ownership checks returning `403 FORBIDDEN`. |
| Unauthenticated & Unbounded WebSocket | `src/server/geminiLiveBridge.ts` | 399 | `/live` WebSocket accepted upgrades without user authentication, `Origin` verification, connection caps, or message rate limits, enabling unauthorized Gemini Live quota abuse. | High | Fixed | Enforced Firebase token verification on upgrade, strict same-host/`ALLOWED_ORIGINS` `Origin` checks, IP upgrade throttling with stale-entry pruning, global/user/IP concurrent connection limits, 256 KB max payload, sliding-window message rate limits, and 10-minute idle timeouts. |
| Credit Bill Reversal Negative Balance | `src/server/ledgerService.ts` | 1420 | Reversing a credit bill in PostgreSQL after partial customer repayment bypassed the repayment trigger and could drive a customer's due balance negative. | High | Fixed | Added pre-reversal `BigInt` balance verification inside the `FOR UPDATE`-locked transaction in `reverseBill`, rejecting with `409 REVERSAL_EXCEEDS_BALANCE` if `currentBalance + netReversal < 0`. |
| Missing HTTP API Rate Limiting & Headers | `src/server/apiRouter.ts` / `server.ts` | 46 / 24 | `/api/*` endpoints lacked per-IP request throttling, leaked `X-Powered-By`, and returned Express default HTML errors for malformed JSON bodies. | Medium | Fixed | Added sliding-window `createHttpRateLimiter` (`429 RATE_LIMITED` + `Retry-After`), disabled `X-Powered-By`, added `X-Content-Type-Options`, `Referrer-Policy`, and `Permissions-Policy`, and added a sanitized JSON `SyntaxError` error handler. |
| Unauthenticated Client Auto-Sync | `src/App.tsx` | 209 | When `/api/health` was healthy, unauthenticated visitors were automatically switched to PostgreSQL `/api/*` routes without credentials. | Medium | Fixed | Restricted PostgreSQL sync to verified signed-in sessions when configured, keeping unauthenticated visitors in isolated local demo mode and sending Firebase Bearer tokens from `src/utils/apiClient.ts` and `src/utils/useGeminiLiveAgent.ts`. |
| Corrupted Local Ledger Hydration | `src/App.tsx` | 96 | Malformed or non-finite values in `localStorage` could propagate `NaN` balances into dashboard summaries. | Low | Fixed | Added defensive structural and `Number.isFinite` sanitization in `loadInitialLedger()`. |
| Firestore Email-Verification Gap on Reads | `firestore.rules` | 180 | User profile `get` and shop subcollection `list` rules checked `isSignedIn()` rather than `isVerifiedUser()` and explicit `ownerId == request.auth.uid`. | Medium | Fixed | Tightened `users/{userId}`, `shops/{shopId}`, and all `shops/{shopId}/*` `get`/`list` rules to require `isVerifiedUser()` and `ownerId == request.auth.uid`, validated with ESLint. |
| Container Privileges & Prod Dependencies | `Dockerfile` / `docker-compose.yml` | 1 | Production Docker runtime copied devDependencies and executed as `root` without a healthcheck. | Medium | Fixed | Split `prod-deps` with `--production`, copied artifacts with `--chown=node:node`, switched to `USER node`, and added `/api/livez` and Compose `/api/health` health checks. |

### Safeguards Verified
| Area | File | How It's Protected |
|---|---|---|
| Gemini API Credentials | `src/server/geminiLiveBridge.ts` | `GEMINI_API_KEY` is read strictly on the server from `process.env`, never sent to the browser bundle, and redacted (`AIza*`) before emitting WebSocket error messages. |
| SQL Parameterization | `src/server/ledgerService.ts` | All PostgreSQL queries use parameterized bindings (`$1`, `$2`, ...) with strict input schema validation in `src/server/schemas.ts`. |
| Integer Arithmetic & Append-Only Ledger | `migrations/001_initial_schema.sql` / `src/utils/decimal.ts` | Monetary paise and quantity milli-units use `BigInt` integer math server-side; `ledger_entries` and `stock_movements` enforce append-only database triggers plus atomic `SELECT ... FOR UPDATE` locks. |
| Legacy Data Preservation | `migrations/003_multi_tenant_shopkeeper_isolation.sql` | Migration 003 only appends nullable `owner_id` columns and per-owner partial indexes without `DELETE`, `TRUNCATE`, or overwriting pre-existing customer rows (`owner_id IS NULL`). |

## PoC Verification

### 1. Unauthenticated & Forged API Access Blocked
#### Summary
| Field | Value |
|---|---|
| Issue Type | Missing Authentication Boundary |
| Impact | Critical |
| Affected File | `src/server/apiRouter.ts:86`, `src/server/auth.ts:142` |
| Test Scenario | Requests to `GET /api/customers`, `GET /api/transactions`, `POST /api/drafts`, and `POST /api/bills/:id/reverse` with no `Authorization` header, an invalid token, or an unverified email token. |

#### How It Was Fixed
`createRequireAuthMiddleware` runs on `router.use(requireAuth)` immediately after `GET /api/health` and validates every Firebase ID token via `firebase-admin/auth` (`verifyIdToken`), checking UID format and `email_verified === true`.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | Request hits `/api/customers` or `/api/transactions` in `src/server/apiRouter.ts:86` | Enters `requireAuth` middleware |
| 2 | `extractBearerToken(req.headers.authorization)` in `src/server/auth.ts:145` finds no token or `verifyToken(token)` fails | Rejects before any DB query |
| 3 | Missing/invalid token returns `401 Unauthorized`; unverified email returns `403 Forbidden` | **Handled Safely** |

#### Conclusion
**Fix Verified** - Verified in `src/server/security.test.ts` (`unauthenticated requests ... return 401`, `invalid, malformed, and unverified tokens are rejected`): all 7 protected endpoints fail closed before touching PostgreSQL.

---

### 2. Cross-Tenant Customer & Transaction Isolation (Shopkeeper A vs Shopkeeper B)
#### Summary
| Field | Value |
|---|---|
| Issue Type | Broken Object-Level Authorization / Cross-Tenant Leakage |
| Impact | Critical |
| Affected File | `src/server/ledgerService.ts:424`, `src/server/ledgerService.ts:932`, `migrations/003_multi_tenant_shopkeeper_isolation.sql:103` |
| Test Scenario | Shopkeeper A (`shopkeeper_alpha_uid`) attempts `GET /api/customers`, `GET /api/customers/:id` for Shopkeeper B's customer, `POST /api/drafts` referencing Shopkeeper B's `customer_id`/`item_id`, `POST /api/drafts/:id/commit` on Shopkeeper B's draft, and `POST /api/bills/:id/reverse` on Shopkeeper B's bill, plus sending a spoofed `owner_id` in the body. |

#### How It Was Fixed
Every query scopes by verified `req.authUser.uid`, never reading `owner_id` or `user_id` from request bodies; single-record lookups verify `row.owner_id === ownerId` and raise `403 FORBIDDEN`; and `enforce_tenant_reference_match()` database triggers block cross-tenant foreign-key references even inside raw SQL transactions.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | Authenticated request for Shopkeeper A enters `src/server/apiRouter.ts:100` / `154` / `164` / `174` | `ownerId` derived exclusively from verified `req.authUser.uid` |
| 2 | Service loads target row in `src/server/ledgerService.ts` (`getCustomerById:466`, `resolveCustomer`, `commitDraft:932`, `reverseBill:1246`) | Detects `row.owner_id !== ownerId` |
| 3 | Throws `AppHttpError(403, 'FORBIDDEN', ...)` and rolls back transaction; DB trigger `enforce_tenant_reference_match()` blocks mismatched references with `CROSS_TENANT_REFERENCE` | **Handled Safely** |

#### Conclusion
**Fix Verified** - Verified in `src/server/security.test.ts` (all Shopkeeper A vs B tests return `403 FORBIDDEN`, zero cross-tenant records leaked or mutated) and enforced in `migrations/003_multi_tenant_shopkeeper_isolation.sql`.

---

### 3. Gemini Live WebSocket Auth, Origin Check, Concurrency & Rate Limits
#### Summary
| Field | Value |
|---|---|
| Issue Type | Unauthenticated WebSocket & Resource Exhaustion |
| Impact | High |
| Affected File | `src/server/geminiLiveBridge.ts:399` |
| Test Scenario | WebSocket upgrade to `/live` without token (`401`), with unverified token (`403`), with disallowed cross-site `Origin` (`403`), exceeding per-user concurrent connections (`429`), and flooding control messages beyond `maxControlMessagesPerWindow` (`RATE_LIMITED` + close code `4029`). |

#### How It Was Fixed
`attachGeminiLiveWebSocket` inspects `httpServer.on('upgrade')` before completing the handshake: validating `Origin` via `isWsOriginAllowed`, extracting the Firebase token from `Authorization` or `Sec-WebSocket-Protocol` (`firebase-bearer.<token>`), verifying the token, tracking global/user/IP active socket counts, and enforcing sliding-window per-connection rate limits.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | Upgrade request arrives at `/live` (`src/server/geminiLiveBridge.ts:399`) | Checked before `wss.handleUpgrade` |
| 2 | `isWsOriginAllowed` (`410`), `extractWsAuthToken` (`426`), `verifyToken` (`434`), and connection quota checks (`449`) run | Disallowed origin/token/quota destroys socket with `403`/`401`/`429` |
| 3 | Connected socket exceeds message rate window (`803`) | Emits `RATE_LIMITED` error and closes with `4029` |

#### Conclusion
**Fix Verified** - Verified in `src/server/security.test.ts` (`WebSocket /live enforces auth, origin, connection caps, and rate limiting`) using real HTTP/WS upgrade requests and `ws` client connections.

---

### 4. HTTP API Rate Limiting & Demo Liveness Probe
#### Summary
| Field | Value |
|---|---|
| Issue Type | Missing API Request Rate Limiting |
| Impact | Medium |
| Affected File | `src/server/apiRouter.ts:46` |
| Test Scenario | Sending rapid bursts exceeding `httpRateLimit.maxRequests` to `/api/*` and probing `GET /api/livez` without `DATABASE_URL` configured. |

#### How It Was Fixed
Added a bounded sliding-window rate limiter (`createHttpRateLimiter`) mounted at the start of `createApiRouter`, returning HTTP `429` (`RATE_LIMITED`) with `Retry-After`, plus a lightweight `GET /api/livez` liveness route returning HTTP `200` in Demo Mode.

#### Conclusion
**Fix Verified** - Verified in `src/server/security.test.ts` Test 8 (`GET /api/livez` returns `200`, 4th burst request returns `429 RATE_LIMITED` with `Retry-After`).

---

### 5. Credit Bill Reversal Negative-Balance Prevention
#### Summary
| Field | Value |
|---|---|
| Issue Type | Ledger Integrity Bypass on Bill Reversal |
| Impact | High |
| Affected File | `src/server/ledgerService.ts:1431` |
| Test Scenario | Attempting to reverse a ₹500 credit bill after the customer already repaid ₹300 (current due ₹200). |

#### How It Was Fixed
Inside `reverseBill`, under the locked customer row, `ledgerService.ts` computes the customer's exact integer-paise balance and rejects reversals that would push the balance below zero with `409 REVERSAL_EXCEEDS_BALANCE` before writing any ledger reversal row.

#### Conclusion
**Fix Verified** - Verified in `src/server/security.test.ts` Test 9 (`reverseBill` throws `REVERSAL_EXCEEDS_BALANCE` and issues zero `INSERT`/`UPDATE` queries).

