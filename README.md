# Dukaan Dost — Voice-First Kirana Udhaar & Inventory Assistant

Dukaan Dost is a mobile-first fintech ledger and voice workflow assistant built for Indian kirana (grocery) shopkeepers. It turns spoken customer credit (*udhaar*), repayments, balance checks, and itemized sales in Telugu, Tenglish, Hindi/Hinglish, and English into verified, human-confirmed ledger entries with full multi-tenant shopkeeper isolation.

---

## 1. Key Features

- **Voice-In, Quiet Visual Out**: Real-time Gemini Live (`gemini-3.8-live`) audio-to-audio streaming over an authenticated WebSocket (`/live`), plus an offline deterministic multilingual parser (`voiceParser.ts`) that works with zero API keys.
- **Human-in-the-Loop Confirmation Gates**:
  - Duplicate customer name detection (`CUSTOMER_AMBIGUOUS`) forces explicit selection by street/area tag.
  - Itemized billing checks stock availability (`INSUFFICIENT_STOCK`) before drafting.
  - Repayments verify due balances (`REPAYMENT_EXCEEDS_DUE`) and bill reversals prevent negative customer balances (`REVERSAL_EXCEEDS_BALANCE`).
  - Nothing is committed to the ledger until the shopkeeper explicitly confirms.
- **Privacy Mode**: Masks rupee amounts, customer names, phone numbers, tags, and spoken audio read-back when customers are nearby; CSV exports remain gated while Privacy Mode is active.
- **Mobile-First 10-Screen Fintech UI**: Warm off-white workspace, bottom navigation for one-handed operation, Dashboard KPIs & charts from live ledger data, Customer list/detail views, Pending payments, Transaction history, Auth modal, and Settings.
- **Triple Storage Resilience**:
  - **Local Demo Mode** (`localStorage`) — works immediately with no external setup.
  - **Cloud Firestore** — real-time per-shopkeeper isolated sync for signed-in Google/Firebase accounts.
  - **PostgreSQL** — strict append-only double-entry ledger, integer-paise math, stock movements, and SQL triggers enforcing tenant isolation.

---

## 2. Architecture & Tech Stack

- **Frontend**: React 19, Vite 8, TypeScript, Tailwind CSS v4, Lucide icons, Motion animations.
- **Backend (`server.ts`)**: Node.js 22 + Express 4 (`src/server/apiRouter.ts`, `src/server/ledgerService.ts`) + WebSocket bridge (`src/server/geminiLiveBridge.ts`) using `@google/genai`.
- **Database**: PostgreSQL 16 (`pg` pool with SQL migrations in `migrations/001`–`003`) and/or Firebase Auth + Cloud Firestore (`firestore.rules`).
- **Precision Math**: Monetary values are parsed and computed as exact integer paise (`BigInt`) and quantities as integer milli-units (`src/utils/decimal.ts`), avoiding IEEE-754 floating-point drift.

---

## 3. Prerequisites

- **Local Development**:
  - Node.js `>= 22`
  - `npm` or `bun` (`bun.lock` is committed for deterministic builds)
  - Optional: PostgreSQL 16 (for `/api/*` server persistence)
  - Optional: `GEMINI_API_KEY` (for Gemini Live real-time voice streaming)
- **Containerized Deployment**:
  - Docker Engine + Docker Compose v2

---

## 4. Local Development Setup

1. Install dependencies:
   ```bash
   bun install --frozen-lockfile
   # or: npm install
   ```
2. Copy `.env.example` to `.env` (optional — not required for Demo Mode):
   ```bash
   cp .env.example .env
   ```
3. Start the full-stack dev server (Express + Vite middleware + `/live` WebSocket on port `3000`):
   ```bash
   npm run dev
   ```
4. Open `http://localhost:3000`.

---

## 5. Docker & Docker Compose Startup

### Full Stack with Persistent PostgreSQL (`docker-compose.yml`)

```bash
docker compose up --build
```

- Starts `postgres:16-alpine` with a persistent named volume (`dukaan_dost_pgdata`) and `pg_isready` health check.
- Builds and starts `dukaan-dost` as a non-root `node` user after Postgres is healthy, automatically runs SQL migrations (`001`–`003`), and exposes `http://localhost:3000`.
- `dukaan-dost` health check probes `GET /api/health` in Compose mode.

### Standalone Container (Demo / Local Mode, No External Secrets)

```bash
docker build -t dukaan-dost .
docker run --rm -p 3000:3000 dukaan-dost
```

- The container health check probes `GET /api/livez`, which returns HTTP `200` even without `DATABASE_URL` or `GEMINI_API_KEY`.

---

## 6. Environment Variables

All environment variables are documented in `.env.example`. None are committed with secret values.

| Variable | Required? | Scope | Purpose |
|---|---|---|---|
| `PORT` | No (default `3000`) | Server | HTTP & WebSocket listening port. |
| `GEMINI_API_KEY` | No (needed for Live Audio) | Server-only | Enables server-side Gemini Live (`/live`) streaming. Never bundled to client. |
| `DATABASE_URL` | No (needed for Postgres sync) | Server-only | PostgreSQL connection URL. Automatically runs migrations on startup. |
| `FIREBASE_PROJECT_ID` | No | Server-only | Overrides Firebase project ID for Admin ID token verification (defaults to `firebase-applet-config.json`). |
| `ALLOWED_ORIGINS` | No | Server-only | Comma-separated extra browser origins allowed for `/live` WebSocket upgrades behind proxies. |
| `POSTGRES_USER` | No (Compose default `postgres`) | Compose | PostgreSQL user for `docker-compose.yml`. |
| `POSTGRES_PASSWORD` | No (Compose default `postgres`) | Compose | PostgreSQL password for `docker-compose.yml`. |
| `POSTGRES_DB` | No (Compose default `dukaan_dost`) | Compose | PostgreSQL database name for `docker-compose.yml`. |

---

## 7. Demo Mode Behavior

When started with no `.env` file (`DATABASE_URL` unset, `GEMINI_API_KEY` unset):

- **Frontend**: Launches immediately in Local Demo Mode seeded with illustrative kirana accounts and persists changes to browser `localStorage` (sanitized on load).
- **Voice Assistant**: Falls back seamlessly to the deterministic multilingual parser (`parseVoiceCommandWithCatalog`) for Telugu, Tenglish, Hindi/Hinglish, and English commands.
- **Health Endpoints**:
  - `GET /api/livez` returns HTTP `200` (`{ ok: true, demoModeReady: true }`).
  - `GET /api/health` accurately reports HTTP `503` (`DATABASE_URL is not configured on the server`) so readiness probes reflect Postgres availability cleanly.

---

## 8. Running Tests & Quality Checks

```bash
npm run lint        # TypeScript strict check (tsc --noEmit)
npm run lint:rules  # Firebase security rules ESLint audit
npm test            # Unit, validation, voice parser, and security contract suites
npm run test:all    # All test files (skips real PG suite unless TEST_DATABASE_URL / DATABASE_URL is set)
npm run build       # Production Vite bundle + esbuild server bundle
```

To run the real PostgreSQL integration test suite (`src/server/postgres.integration.test.ts`):

```bash
TEST_DATABASE_URL=postgresql://postgres:postgres@localhost:5432/dukaan_dost npm run test:all
```

---

## 9. Security & Multi-Tenant Data Isolation

- **Fail-Closed Auth**: All protected PostgreSQL routes (`/api/customers`, `/api/items`, `/api/transactions`, `/api/action-log`, `/api/drafts`, `/api/bills`) and `/live` WebSocket upgrades require verified Firebase ID tokens (`email_verified === true`). Requests with spoofed `owner_id` or `user_id` fields are ignored; identity comes solely from the verified token.
- **Database & Rule Isolation**:
  - PostgreSQL migration `003_multi_tenant_shopkeeper_isolation.sql` binds tenant records to `owner_id` and enforces cross-tenant integrity with `enforce_tenant_reference_match()` SQL triggers.
  - `firestore.rules` restricts shop documents and subcollections (`customers`, `items`, `drafts`, `bills`, `ledger_entries`, `stock_movements`, `action_log`) to verified owners (`request.auth.uid == ownerId`).
- **Abuse & Transport Controls**:
  - Sliding-window HTTP rate limiting (`429 RATE_LIMITED` + `Retry-After`) on `/api/*`.
  - WebSocket `/live` enforces `Origin` validation, IP upgrade throttling (with map pruning), concurrent per-user/IP/global socket caps, 256 KB max payload, message sliding-window limits, and 10-minute idle timeouts.
  - Express disables `X-Powered-By`, sets `X-Content-Type-Options: nosniff`, `Referrer-Policy`, and `Permissions-Policy: microphone=(self)`, and returns sanitized JSON on malformed payloads without stack traces.

---

## 10. Known Limitations

- **PostgreSQL Integration Suite Requires External DB**: Without a running PostgreSQL instance and `TEST_DATABASE_URL` / `DATABASE_URL`, the live SQL integration test in `src/server/postgres.integration.test.ts` is skipped while schema/validation/security contract tests still execute.
- **In-Memory Rate Limiter**: HTTP and WebSocket rate limiters run in-process per Node instance; multi-replica horizontal deployments should place a shared Redis/proxy rate limiter in front.
- **Transitive Dependency Advisories**: `bun audit` currently reports transitive `@grpc/grpc-js` advisories inside upstream `@firebase/firestore-compat` (`firebase` / `firebase-admin`). Keep Firebase packages updated as upstream publishes fixes.
- **Explainer Video Assets**: Large `.mp4` explainer assets are excluded from Docker images via `.dockerignore`; `/explainer` degrades gracefully when the video file is omitted.
