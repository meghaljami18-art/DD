// server.ts
import express2 from "express";
import fs3 from "fs";
import http from "http";
import path3 from "path";
import { fileURLToPath } from "url";
import dotenv from "dotenv";

// src/server/apiRouter.ts
import express from "express";

// src/server/auth.ts
import fs from "node:fs";
import path from "node:path";
import { getApp, getApps, initializeApp } from "firebase-admin/app";
import { getAuth } from "firebase-admin/auth";

// src/server/errors.ts
var AppHttpError = class extends Error {
  constructor(status, code, message, details) {
    super(message);
    this.name = "AppHttpError";
    this.status = status;
    this.code = code;
    this.details = details;
  }
};
function mapDatabaseError(err) {
  if (err instanceof AppHttpError) {
    return err;
  }
  const pgErr = err ?? {};
  const pgCode = pgErr.code ?? "";
  const constraint = pgErr.constraint ?? "";
  const message = pgErr.message ?? "";
  if (pgCode === "23505") {
    if (constraint === "drafts_idempotency_key_key" || constraint === "drafts_owner_idempotency_uidx" || constraint === "drafts_legacy_idempotency_uidx" || constraint === "bills_draft_id_key" || constraint === "ledger_one_entry_per_draft") {
      return new AppHttpError(409, "DUPLICATE_DRAFT", "Draft or bill already exists for this request.");
    }
    if (constraint === "ledger_entries_reverses_entry_id_key" || constraint === "stock_movements_reverses_movement_id_key") {
      return new AppHttpError(409, "BILL_ALREADY_REVERSED", "This bill has already been reversed.");
    }
    return new AppHttpError(409, "DUPLICATE_DRAFT", "Duplicate record rejected by database constraint.");
  }
  if (pgCode === "23514") {
    if (message.includes("CROSS_TENANT_REFERENCE")) {
      return new AppHttpError(403, "FORBIDDEN", "Cross-shopkeeper data access is not permitted.");
    }
    if (constraint === "items_stock_qty_check") {
      return new AppHttpError(409, "INSUFFICIENT_STOCK", "Insufficient item stock to complete this sale.");
    }
    if (message.includes("REPAYMENT_EXCEEDS_DUE")) {
      return new AppHttpError(409, "REPAYMENT_EXCEEDS_DUE", "Repayment amount exceeds customer outstanding due.");
    }
    if (constraint === "bill_items_qty_check" || constraint === "stock_movements_delta_check") {
      return new AppHttpError(400, "INVALID_QUANTITY", "Quantity must be greater than zero.");
    }
    if (constraint === "items_price_check" || constraint === "bill_items_unit_price_check") {
      return new AppHttpError(422, "ITEM_PRICE_MISSING", "Item price is missing or invalid.");
    }
    if (constraint === "bills_check" || constraint === "bills_check1" || constraint === "bills_paid_amount_check" || constraint === "bills_total_check") {
      return new AppHttpError(
        400,
        "INVALID_PAYMENT_SPLIT",
        "Invalid payment split or missing customer for credit balance."
      );
    }
    return new AppHttpError(400, "INVALID_REQUEST", "Database validation constraint rejected the operation.");
  }
  if (pgCode === "23503") {
    if (constraint.includes("customer") || message.includes("customer_id")) {
      return new AppHttpError(404, "CUSTOMER_NOT_FOUND", "Customer not found.");
    }
    if (constraint.includes("item") || message.includes("item_id")) {
      return new AppHttpError(404, "ITEM_NOT_FOUND", "Item not found.");
    }
    return new AppHttpError(404, "INVALID_REQUEST", "Referenced record not found.");
  }
  if (pgCode === "22P02") {
    return new AppHttpError(400, "INVALID_REQUEST", "Invalid identifier or numeric format.");
  }
  return new AppHttpError(500, "DATABASE_UNAVAILABLE", "Database operation failed.");
}

// src/server/auth.ts
var VALID_UID_REGEX = /^[a-zA-Z0-9_-]{1,128}$/;
var WS_LIVE_SUBPROTOCOL = "dukaan-live-v1";
var WS_BEARER_SUBPROTOCOL_PREFIX = "firebase-bearer.";
var cachedProjectId;
function getFirebaseProjectId() {
  if (cachedProjectId !== void 0 && cachedProjectId !== null) {
    return cachedProjectId;
  }
  const envProjectId = process.env.FIREBASE_PROJECT_ID?.trim();
  if (envProjectId) {
    cachedProjectId = envProjectId;
    return cachedProjectId;
  }
  const configPath = path.resolve(process.cwd(), "firebase-applet-config.json");
  if (!fs.existsSync(configPath)) {
    throw new AppHttpError(
      503,
      "UNAUTHENTICATED",
      "Firebase authentication configuration is missing on the server."
    );
  }
  const raw = JSON.parse(fs.readFileSync(configPath, "utf8"));
  const projectId = typeof raw.projectId === "string" ? raw.projectId.trim() : "";
  if (!projectId || projectId.startsWith("remixed-")) {
    throw new AppHttpError(
      503,
      "UNAUTHENTICATED",
      "Firebase projectId is not configured on the server."
    );
  }
  cachedProjectId = projectId;
  return cachedProjectId;
}
function getFirebaseAdminApp() {
  if (getApps().length > 0) {
    return getApp();
  }
  return initializeApp({
    projectId: getFirebaseProjectId()
  });
}
async function verifyFirebaseIdToken(token) {
  const cleanToken = token.trim();
  if (!cleanToken || cleanToken.length > 8192) {
    throw new AppHttpError(401, "INVALID_TOKEN", "Authentication token is missing or malformed.");
  }
  let decoded;
  try {
    const auth = getAuth(getFirebaseAdminApp());
    decoded = await auth.verifyIdToken(cleanToken);
  } catch {
    throw new AppHttpError(401, "INVALID_TOKEN", "Invalid or expired authentication token.");
  }
  if (!decoded?.uid || !VALID_UID_REGEX.test(decoded.uid)) {
    throw new AppHttpError(401, "INVALID_TOKEN", "Authentication token contains an invalid user ID.");
  }
  if (decoded.email_verified !== true) {
    throw new AppHttpError(403, "EMAIL_NOT_VERIFIED", "Verified email address is required.");
  }
  return {
    uid: decoded.uid,
    email: typeof decoded.email === "string" ? decoded.email.slice(0, 200) : null,
    displayName: typeof decoded.name === "string" ? decoded.name.slice(0, 120) : null,
    emailVerified: true
  };
}
function extractBearerToken(authorizationHeader) {
  if (!authorizationHeader || typeof authorizationHeader !== "string") {
    return null;
  }
  const match = authorizationHeader.match(/^\s*Bearer\s+(\S+)\s*$/i);
  return match?.[1]?.trim() || null;
}
function extractWsAuthToken(request) {
  const headerToken = extractBearerToken(request.headers.authorization);
  if (headerToken) {
    return headerToken;
  }
  const rawProtocolHeader = request.headers["sec-websocket-protocol"];
  const headerStr = Array.isArray(rawProtocolHeader) ? rawProtocolHeader.join(",") : rawProtocolHeader ?? "";
  for (const part of headerStr.split(",")) {
    const trimmed = part.trim();
    if (trimmed.startsWith(WS_BEARER_SUBPROTOCOL_PREFIX)) {
      const token = trimmed.slice(WS_BEARER_SUBPROTOCOL_PREFIX.length).trim();
      if (token) return token;
    }
  }
  return null;
}
function assertAuthenticatedUser(user) {
  if (!user || !user.uid || !VALID_UID_REGEX.test(user.uid)) {
    throw new AppHttpError(401, "UNAUTHENTICATED", "Authentication is required.");
  }
  if (!user.emailVerified) {
    throw new AppHttpError(403, "EMAIL_NOT_VERIFIED", "Verified email address is required.");
  }
  return user;
}
function createRequireAuthMiddleware(verifyToken = verifyFirebaseIdToken) {
  return async (req, res, next) => {
    try {
      const token = extractBearerToken(req.headers.authorization);
      if (!token) {
        throw new AppHttpError(
          401,
          "UNAUTHENTICATED",
          "Missing Authorization Bearer token."
        );
      }
      const verified = await verifyToken(token);
      req.authUser = assertAuthenticatedUser(verified);
      next();
    } catch (err) {
      const mapped = err instanceof AppHttpError ? err : new AppHttpError(401, "INVALID_TOKEN", "Invalid or expired authentication token.");
      res.status(mapped.status).json({
        error: {
          code: mapped.code,
          message: mapped.message
        }
      });
    }
  };
}

// src/utils/decimal.ts
var DECIMAL_REGEX = /^([+-])?(\d+)(?:\.(\d+))?$/;
function parseScaledDecimal(raw, scale, fieldName = "value") {
  let normalized;
  if (typeof raw === "string") {
    normalized = raw.trim();
  } else if (typeof raw === "number") {
    if (!Number.isSafeInteger(raw)) {
      return null;
    }
    normalized = String(raw);
  } else {
    return null;
  }
  if (!normalized) {
    return null;
  }
  const match = DECIMAL_REGEX.exec(normalized);
  if (!match) {
    return null;
  }
  const sign = match[1] === "-" ? -1n : 1n;
  const intPart = match[2];
  const fracPart = match[3] ?? "";
  if (fracPart.length > scale) {
    const trailing = fracPart.slice(scale);
    if (!/^0+$/.test(trailing)) {
      return null;
    }
  }
  const paddedFrac = fracPart.slice(0, scale).padEnd(scale, "0");
  const digits = `${intPart}${paddedFrac}`;
  if (!/^\d+$/.test(digits)) {
    throw new Error(`Invalid decimal digits for ${fieldName}`);
  }
  return sign * BigInt(digits);
}
function formatScaledDecimal(value, scale) {
  const factor = 10n ** BigInt(scale);
  const negative = value < 0n;
  const abs = negative ? -value : value;
  const intPart = abs / factor;
  const fracPart = (abs % factor).toString().padStart(scale, "0");
  return `${negative ? "-" : ""}${intPart.toString()}.${fracPart}`;
}
function parseMoneyPaise(raw, fieldName = "amount") {
  return parseScaledDecimal(raw, 2, fieldName);
}
function formatMoneyPaise(paise) {
  return formatScaledDecimal(paise, 2);
}
function parseQtyMilli(raw, fieldName = "qty") {
  return parseScaledDecimal(raw, 3, fieldName);
}
function formatQtyMilli(milli) {
  return formatScaledDecimal(milli, 3);
}
function computeLineTotalPaise(qtyMilli, unitPricePaise) {
  const product = qtyMilli * unitPricePaise;
  const negative = product < 0n;
  const abs = negative ? -product : product;
  const rounded = (abs + 500n) / 1000n;
  return negative ? -rounded : rounded;
}
function negateScaledString(raw, scale) {
  const parsed = parseScaledDecimal(raw, scale, "negate");
  if (parsed === null) {
    throw new Error(`Invalid decimal string: ${raw}`);
  }
  return formatScaledDecimal(-parsed, scale);
}

// src/utils/ledgerEngine.ts
var SharedValidationError = class extends Error {
  constructor(code, message) {
    super(message);
    this.name = "SharedValidationError";
    this.code = code;
  }
};
function validateRepaymentAgainstDuePaise(repaymentPaise, duePaise) {
  if (repaymentPaise <= 0n) {
    throw new SharedValidationError("INVALID_QUANTITY", "Repayment amount must be greater than zero.");
  }
  if (repaymentPaise > duePaise) {
    throw new SharedValidationError(
      "REPAYMENT_EXCEEDS_DUE",
      "Repayment amount exceeds customer outstanding balance."
    );
  }
}
function validateSalePaymentSplitPaise(params) {
  const { totalPaise, paymentMode, requestedPaidPaise, hasCustomer } = params;
  if (totalPaise < 0n) {
    throw new SharedValidationError("INVALID_PAYMENT_SPLIT", "Bill total cannot be negative.");
  }
  let paidPaise;
  if (paymentMode === "cash" || paymentMode === "upi") {
    if (requestedPaidPaise !== null && requestedPaidPaise !== totalPaise) {
      throw new SharedValidationError(
        "INVALID_PAYMENT_SPLIT",
        `For ${paymentMode} payment mode, paid_amount must equal total.`
      );
    }
    paidPaise = totalPaise;
  } else if (paymentMode === "udhaar") {
    if (!hasCustomer) {
      throw new SharedValidationError("CUSTOMER_REQUIRED", "Udhaar sales require a named customer.");
    }
    if (requestedPaidPaise !== null && requestedPaidPaise !== 0n) {
      throw new SharedValidationError(
        "INVALID_PAYMENT_SPLIT",
        "For udhaar payment mode, paid_amount must be 0.00."
      );
    }
    paidPaise = 0n;
  } else {
    if (!hasCustomer) {
      throw new SharedValidationError("CUSTOMER_REQUIRED", "Mixed cash/udhaar sales require a named customer.");
    }
    if (requestedPaidPaise === null || requestedPaidPaise <= 0n || requestedPaidPaise >= totalPaise) {
      throw new SharedValidationError(
        "INVALID_PAYMENT_SPLIT",
        "For mixed payment mode, paid_amount must be greater than 0 and less than total."
      );
    }
    paidPaise = requestedPaidPaise;
  }
  const udhaarPaise = totalPaise - paidPaise;
  return { paidPaise, udhaarPaise };
}

// src/server/schemas.ts
import { createHash } from "node:crypto";
var UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
var SALE_PAYMENT_MODES = /* @__PURE__ */ new Set(["cash", "upi", "mixed", "udhaar"]);
var REPAYMENT_MODES = /* @__PURE__ */ new Set(["cash", "upi"]);
var ACTORS = /* @__PURE__ */ new Set(["shopkeeper", "agent", "backend"]);
function isUuid(value) {
  return typeof value === "string" && UUID_REGEX.test(value.trim());
}
function isPlainObject(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function optionalTrimmedString(value, field, maxLen = 500) {
  if (value === void 0 || value === null) return null;
  if (typeof value !== "string") {
    throw new AppHttpError(400, "INVALID_REQUEST", `${field} must be a string.`);
  }
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (trimmed.length > maxLen) {
    throw new AppHttpError(400, "INVALID_REQUEST", `${field} exceeds maximum length of ${maxLen}.`);
  }
  return trimmed;
}
function optionalConfidenceString(value) {
  if (value === void 0 || value === null) return null;
  const str = typeof value === "number" ? String(value) : typeof value === "string" ? value.trim() : null;
  if (str === null || !/^(?:0(?:\.\d{1,2})?|1(?:\.0{1,2})?)$/.test(str)) {
    throw new AppHttpError(400, "INVALID_REQUEST", "confidence must be between 0 and 1.");
  }
  return str;
}
function computeRequestHash(canonical) {
  return createHash("sha256").update(JSON.stringify(canonical)).digest("hex");
}
function validateCreateDraftBody(body) {
  if (!isPlainObject(body)) {
    throw new AppHttpError(400, "INVALID_REQUEST", "Request body must be a JSON object.");
  }
  const rawKey = body.idempotency_key;
  if (typeof rawKey !== "string" || rawKey.trim().length === 0 || rawKey.trim().length > 128) {
    throw new AppHttpError(
      400,
      "INVALID_REQUEST",
      "idempotency_key is required and must be a non-empty string (max 128 chars)."
    );
  }
  const idempotency_key = rawKey.trim();
  const txType = body.transaction_type;
  if (txType !== "sale" && txType !== "repayment" && txType !== "udhaar") {
    throw new AppHttpError(
      400,
      "INVALID_REQUEST",
      'transaction_type is required and must be "sale", "repayment", or "udhaar".'
    );
  }
  let customer_id = null;
  if (body.customer_id !== void 0 && body.customer_id !== null && body.customer_id !== "") {
    if (!isUuid(body.customer_id)) {
      throw new AppHttpError(400, "INVALID_REQUEST", "customer_id must be a valid UUID.");
    }
    customer_id = body.customer_id.trim();
  }
  const customer_query = optionalTrimmedString(body.customer_query, "customer_query", 120);
  const note = optionalTrimmedString(body.note, "note", 300);
  const transcript = optionalTrimmedString(body.transcript, "transcript", 500);
  const language = optionalTrimmedString(body.language, "language", 20);
  const confidence = optionalConfidenceString(body.confidence);
  let actor = "shopkeeper";
  if (body.actor !== void 0 && body.actor !== null) {
    if (typeof body.actor !== "string" || !ACTORS.has(body.actor)) {
      throw new AppHttpError(400, "INVALID_REQUEST", "actor must be shopkeeper, agent, or backend.");
    }
    actor = body.actor;
  }
  if (txType === "sale") {
    const payment_mode = body.payment_mode;
    if (typeof payment_mode !== "string" || !SALE_PAYMENT_MODES.has(payment_mode)) {
      throw new AppHttpError(
        400,
        "INVALID_PAYMENT_SPLIT",
        "payment_mode must be one of cash, upi, mixed, or udhaar."
      );
    }
    let requested_paid_paise = null;
    if (body.paid_amount !== void 0 && body.paid_amount !== null && body.paid_amount !== "") {
      const parsed = parseMoneyPaise(body.paid_amount, "paid_amount");
      if (parsed === null || parsed < 0n) {
        throw new AppHttpError(
          400,
          "INVALID_PAYMENT_SPLIT",
          "paid_amount must be a valid non-negative decimal string."
        );
      }
      requested_paid_paise = parsed;
    }
    if (!Array.isArray(body.items) || body.items.length === 0 || body.items.length > 100) {
      throw new AppHttpError(400, "INVALID_QUANTITY", "Sale drafts must contain between 1 and 100 items.");
    }
    const items = body.items.map((rawItem, idx) => {
      if (!isPlainObject(rawItem)) {
        throw new AppHttpError(400, "INVALID_REQUEST", `items[${idx}] must be an object.`);
      }
      if (!isUuid(rawItem.item_id)) {
        throw new AppHttpError(400, "INVALID_REQUEST", `items[${idx}].item_id must be a valid UUID.`);
      }
      const qtyMilli = parseQtyMilli(rawItem.qty, `items[${idx}].qty`);
      if (qtyMilli === null || qtyMilli <= 0n) {
        throw new AppHttpError(400, "INVALID_QUANTITY", `items[${idx}].qty must be greater than zero.`);
      }
      if (rawItem.unit_price !== void 0) {
        if (rawItem.unit_price === null || rawItem.unit_price === "") {
          throw new AppHttpError(422, "ITEM_PRICE_MISSING", `items[${idx}].unit_price cannot be empty or null.`);
        }
        const parsedPrice = parseMoneyPaise(rawItem.unit_price, `items[${idx}].unit_price`);
        if (parsedPrice === null || parsedPrice < 0n) {
          throw new AppHttpError(422, "ITEM_PRICE_MISSING", `items[${idx}].unit_price must be a valid price.`);
        }
      }
      return {
        item_id: rawItem.item_id.trim(),
        qty: formatQtyMilli(qtyMilli),
        qtyMilli
      };
    });
    const request_hash2 = computeRequestHash({
      transaction_type: "sale",
      customer_id,
      customer_query: customer_query?.toLowerCase() ?? null,
      payment_mode,
      paid_amount: requested_paid_paise !== null ? formatMoneyPaise(requested_paid_paise) : null,
      items: items.map((i) => ({ item_id: i.item_id, qty: i.qty })),
      note
    });
    return {
      transaction_type: "sale",
      idempotency_key,
      customer_id,
      customer_query,
      payment_mode,
      requested_paid_paise,
      items,
      note,
      transcript,
      language,
      confidence,
      actor,
      request_hash: request_hash2
    };
  }
  if (txType === "udhaar") {
    if (Array.isArray(body.items) && body.items.length > 0) {
      throw new AppHttpError(
        400,
        "INVALID_REQUEST",
        'Itemized credit bills should use transaction_type "sale" with payment_mode "udhaar".'
      );
    }
    if (!customer_id && !customer_query) {
      throw new AppHttpError(400, "CUSTOMER_REQUIRED", "Udhaar entries require customer_id or customer_query.");
    }
    const amount_paise2 = parseMoneyPaise(body.amount, "amount");
    if (amount_paise2 === null || amount_paise2 <= 0n) {
      throw new AppHttpError(
        400,
        "INVALID_QUANTITY",
        "Udhaar amount must be a valid decimal greater than zero."
      );
    }
    const amount2 = formatMoneyPaise(amount_paise2);
    const request_hash2 = computeRequestHash({
      transaction_type: "udhaar",
      customer_id,
      customer_query: customer_query?.toLowerCase() ?? null,
      amount: amount2,
      note
    });
    return {
      transaction_type: "udhaar",
      idempotency_key,
      customer_id,
      customer_query,
      amount: amount2,
      amount_paise: amount_paise2,
      note,
      transcript,
      language,
      confidence,
      actor,
      request_hash: request_hash2
    };
  }
  if (Array.isArray(body.items) && body.items.length > 0) {
    throw new AppHttpError(400, "INVALID_REQUEST", "Repayment drafts must not contain bill items.");
  }
  if (!customer_id && !customer_query) {
    throw new AppHttpError(400, "CUSTOMER_REQUIRED", "Repayments require customer_id or customer_query.");
  }
  const amount_paise = parseMoneyPaise(body.amount, "amount");
  if (amount_paise === null || amount_paise <= 0n) {
    throw new AppHttpError(
      400,
      "INVALID_QUANTITY",
      "Repayment amount must be a valid decimal greater than zero."
    );
  }
  let repaymentMode = "cash";
  if (body.payment_mode !== void 0 && body.payment_mode !== null) {
    if (typeof body.payment_mode !== "string" || !REPAYMENT_MODES.has(body.payment_mode)) {
      throw new AppHttpError(400, "INVALID_PAYMENT_SPLIT", "Repayment payment_mode must be cash or upi.");
    }
    repaymentMode = body.payment_mode;
  }
  const amount = formatMoneyPaise(amount_paise);
  const request_hash = computeRequestHash({
    transaction_type: "repayment",
    customer_id,
    customer_query: customer_query?.toLowerCase() ?? null,
    payment_mode: repaymentMode,
    amount,
    note
  });
  return {
    transaction_type: "repayment",
    idempotency_key,
    customer_id,
    customer_query,
    payment_mode: repaymentMode,
    amount,
    amount_paise,
    note,
    transcript,
    language,
    confidence,
    actor,
    request_hash
  };
}
function validateCreateCustomerBody(body) {
  if (!isPlainObject(body)) {
    throw new AppHttpError(400, "INVALID_REQUEST", "Request body must be a JSON object.");
  }
  const name = optionalTrimmedString(body.name, "name", 120);
  if (!name || name.length < 2) {
    throw new AppHttpError(400, "INVALID_REQUEST", "Enter a customer name (at least 2 characters).");
  }
  const area_tag = optionalTrimmedString(body.area_tag ?? body.tag, "area_tag", 120);
  const name_alt = optionalTrimmedString(body.name_alt, "name_alt", 120);
  const rawPhone = optionalTrimmedString(body.phone, "phone", 20);
  const cleanPhone = rawPhone ? rawPhone.replace(/[\s-]/g, "") : null;
  if (cleanPhone && !/^\+?\d{10,12}$/.test(cleanPhone)) {
    throw new AppHttpError(400, "INVALID_REQUEST", "Phone number must be 10 to 12 digits (or leave blank).");
  }
  let opening_balance_paise = 0n;
  if (body.opening_balance !== void 0 && body.opening_balance !== null && body.opening_balance !== "" && body.opening_balance !== 0 && body.opening_balance !== "0") {
    const parsed = parseMoneyPaise(body.opening_balance, "opening_balance");
    if (parsed === null || parsed < 0n) {
      throw new AppHttpError(400, "INVALID_QUANTITY", "opening_balance must be a non-negative decimal.");
    }
    opening_balance_paise = parsed;
  }
  return {
    name,
    name_alt,
    area_tag,
    phone: cleanPhone,
    opening_balance_paise
  };
}
function validateUpdateCustomerBody(body) {
  if (!isPlainObject(body)) {
    throw new AppHttpError(400, "INVALID_REQUEST", "Request body must be a JSON object.");
  }
  const name = optionalTrimmedString(body.name, "name", 120);
  if (!name || name.length < 2) {
    throw new AppHttpError(400, "INVALID_REQUEST", "Enter a customer name (at least 2 characters).");
  }
  const area_tag = optionalTrimmedString(body.area_tag ?? body.tag, "area_tag", 120);
  const name_alt = optionalTrimmedString(body.name_alt, "name_alt", 120);
  const rawPhone = optionalTrimmedString(body.phone, "phone", 20);
  const cleanPhone = rawPhone ? rawPhone.replace(/[\s-]/g, "") : null;
  if (cleanPhone && !/^\+?\d{10,12}$/.test(cleanPhone)) {
    throw new AppHttpError(400, "INVALID_REQUEST", "Phone number must be 10 to 12 digits (or leave blank).");
  }
  return {
    name,
    name_alt,
    area_tag,
    phone: cleanPhone
  };
}
function validateReverseBillBody(body) {
  if (body === void 0 || body === null) {
    return { reason: null };
  }
  if (!isPlainObject(body)) {
    throw new AppHttpError(400, "INVALID_REQUEST", "Request body must be a JSON object.");
  }
  return {
    reason: optionalTrimmedString(body.reason, "reason", 300)
  };
}

// src/server/ledgerService.ts
var STARTER_CUSTOMERS = [
  { name: "Ramesh", area_tag: "Main Road" },
  { name: "Ramesh", area_tag: "Lane 2" },
  { name: "Lakshmi", area_tag: "Temple Street" },
  { name: "Suresh", area_tag: "Lane 2" }
];
var STARTER_ITEMS = [
  {
    name: "Rice",
    unit: "kg",
    price: "55.00",
    low_stock_at: "10.000",
    opening_qty: "100.000",
    aliases: [
      { alias: "rice", lang: "en" },
      { alias: "biyyam", lang: "te-en" },
      { alias: "\u0C2C\u0C3F\u0C2F\u0C4D\u0C2F\u0C02", lang: "te" },
      { alias: "chawal", lang: "hi" }
    ]
  },
  {
    name: "Cooking oil",
    unit: "litre",
    price: "140.00",
    low_stock_at: "5.000",
    opening_qty: "40.000",
    aliases: [
      { alias: "oil", lang: "en" },
      { alias: "nune", lang: "te-en" },
      { alias: "\u0C28\u0C42\u0C28\u0C46", lang: "te" },
      { alias: "tel", lang: "hi" }
    ]
  },
  {
    name: "Toor dal",
    unit: "kg",
    price: "120.00",
    low_stock_at: "5.000",
    opening_qty: "30.000",
    aliases: [
      { alias: "dal", lang: "en" },
      { alias: "pappu", lang: "te-en" },
      { alias: "\u0C2A\u0C2A\u0C4D\u0C2A\u0C41", lang: "te" },
      { alias: "toor dal", lang: "hi" }
    ]
  },
  {
    name: "Milk",
    unit: "litre",
    price: "56.00",
    low_stock_at: "5.000",
    opening_qty: "20.000",
    aliases: [
      { alias: "milk", lang: "en" },
      { alias: "paalu", lang: "te-en" },
      { alias: "\u0C2A\u0C3E\u0C32\u0C41", lang: "te" },
      { alias: "doodh", lang: "hi" }
    ]
  }
];
async function ensureShopkeeperProvisioned(pool, rawUser) {
  const user = assertAuthenticatedUser(rawUser);
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`shopkeeper_seed:${user.uid}`]);
    const skRes = await client.query(
      `INSERT INTO shopkeepers (id, email, display_name)
       VALUES ($1, $2, $3)
       ON CONFLICT (id) DO UPDATE
       SET email = COALESCE(EXCLUDED.email, shopkeepers.email),
           display_name = COALESCE(EXCLUDED.display_name, shopkeepers.display_name)
       RETURNING seeded_at`,
      [user.uid, user.email, user.displayName]
    );
    if (!skRes.rows[0]?.seeded_at) {
      const existingCust = await client.query(
        "SELECT 1 FROM customers WHERE owner_id = $1 LIMIT 1",
        [user.uid]
      );
      const existingItems = await client.query(
        "SELECT 1 FROM items WHERE owner_id = $1 LIMIT 1",
        [user.uid]
      );
      if (existingCust.rowCount === 0) {
        for (const c of STARTER_CUSTOMERS) {
          await client.query(
            `INSERT INTO customers (owner_id, name, area_tag)
             VALUES ($1, $2, $3)`,
            [user.uid, c.name, c.area_tag]
          );
        }
      }
      if (existingItems.rowCount === 0) {
        for (const item of STARTER_ITEMS) {
          const itemRes = await client.query(
            `INSERT INTO items (owner_id, name, unit, price, low_stock_at)
             VALUES ($1, $2, $3, $4, $5)
             RETURNING id`,
            [user.uid, item.name, item.unit, item.price, item.low_stock_at]
          );
          const itemId = itemRes.rows[0].id;
          for (const a of item.aliases) {
            await client.query(
              `INSERT INTO item_aliases (item_id, alias, lang)
               VALUES ($1, $2, $3)
               ON CONFLICT DO NOTHING`,
              [itemId, a.alias, a.lang]
            );
          }
          await client.query(
            `INSERT INTO stock_movements (owner_id, item_id, delta, reason)
             VALUES ($1, $2, $3, 'restock')`,
            [user.uid, itemId, item.opening_qty]
          );
        }
      }
      await client.query(
        "UPDATE shopkeepers SET seeded_at = now() WHERE id = $1",
        [user.uid]
      );
    }
    await client.query("COMMIT");
    return user;
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {
    });
    throw mapErrorWithContext(err);
  } finally {
    client.release();
  }
}
async function recordActionLog(pool, params) {
  try {
    await pool.query(
      `INSERT INTO action_log (owner_id, draft_id, actor, action, entity_type, entity_id, outcome, error_code, detail, latency_ms)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10)`,
      [
        params.ownerId,
        params.draftId ?? null,
        params.actor,
        params.action,
        params.entityType,
        params.entityId ?? null,
        params.outcome,
        params.errorCode ?? null,
        JSON.stringify(params.detail ?? {}),
        Math.max(0, Math.round(params.latencyMs))
      ]
    );
  } catch (logErr) {
    console.error("Failed to write action_log row:", logErr instanceof Error ? logErr.message : logErr);
  }
}
function mapErrorWithContext(err) {
  if (err instanceof AppHttpError) return err;
  if (err instanceof SharedValidationError) {
    const status = err.code === "REPAYMENT_EXCEEDS_DUE" ? 409 : 400;
    return new AppHttpError(status, err.code, err.message);
  }
  return mapDatabaseError(err);
}
async function resolveCustomer(client, ownerId, customerId, customerQuery, lockForUpdate) {
  if (customerId) {
    const sql = lockForUpdate ? "SELECT id, owner_id, name, name_alt, area_tag, credit_limit FROM customers WHERE id = $1 FOR UPDATE" : "SELECT id, owner_id, name, name_alt, area_tag, credit_limit FROM customers WHERE id = $1";
    const res = await client.query(sql, [customerId]);
    if (res.rowCount === 0) {
      throw new AppHttpError(404, "CUSTOMER_NOT_FOUND", "Customer not found.");
    }
    if (res.rows[0].owner_id !== ownerId) {
      throw new AppHttpError(403, "FORBIDDEN", "You do not have permission to access this customer.");
    }
    return res.rows[0];
  }
  if (customerQuery) {
    const q = customerQuery.trim();
    const res = await client.query(
      `SELECT id, owner_id, name, name_alt, area_tag, credit_limit
       FROM customers
       WHERE owner_id = $2
         AND (
           lower(name) = lower($1)
           OR lower(name_alt) = lower($1)
           OR lower(name) LIKE lower($1) || '%'
           OR lower(name_alt) LIKE lower($1) || '%'
           OR lower(name) % lower($1)
           OR lower(name_alt) % lower($1)
         )
       ORDER BY (lower(name) = lower($1) OR lower(name_alt) = lower($1)) DESC,
                GREATEST(COALESCE(similarity(lower(name), lower($1)), 0), COALESCE(similarity(lower(name_alt), lower($1)), 0)) DESC
       LIMIT 10`,
      [q, ownerId]
    );
    if (res.rowCount === 0) {
      throw new AppHttpError(404, "CUSTOMER_NOT_FOUND", "No customer matched that name.");
    }
    if (res.rows.length > 1) {
      throw new AppHttpError(409, "CUSTOMER_AMBIGUOUS", "Multiple customers matched. Select a specific customer_id.", {
        candidates: res.rows.map((c) => ({
          id: c.id,
          name: c.name,
          area_tag: c.area_tag
        }))
      });
    }
    const matched = res.rows[0];
    if (lockForUpdate) {
      const locked = await client.query(
        "SELECT id, owner_id, name, name_alt, area_tag, credit_limit FROM customers WHERE id = $1 AND owner_id = $2 FOR UPDATE",
        [matched.id, ownerId]
      );
      if (locked.rowCount === 0) {
        throw new AppHttpError(404, "CUSTOMER_NOT_FOUND", "Customer not found.");
      }
      return locked.rows[0];
    }
    return matched;
  }
  return null;
}
function aggregateQuantitiesByItem(items) {
  const totals = /* @__PURE__ */ new Map();
  for (const line of items) {
    totals.set(line.item_id, (totals.get(line.item_id) ?? 0n) + line.qtyMilli);
  }
  return totals;
}
async function getHealthStatus(pool, migrationState2) {
  if (!pool || !migrationState2.configured) {
    return {
      status: 503,
      body: {
        ok: false,
        server: "ok",
        database: {
          ok: false,
          configured: false,
          migrated: false,
          error: "DATABASE_URL is not configured on the server."
        }
      }
    };
  }
  if (migrationState2.error) {
    return {
      status: 503,
      body: {
        ok: false,
        server: "ok",
        database: {
          ok: false,
          configured: true,
          migrated: false,
          error: migrationState2.error
        }
      }
    };
  }
  try {
    await pool.query("SELECT 1");
    return {
      status: 200,
      body: {
        ok: true,
        server: "ok",
        database: {
          ok: true,
          configured: true,
          migrated: migrationState2.migrated,
          migrationsApplied: migrationState2.appliedVersions
        }
      }
    };
  } catch {
    return {
      status: 503,
      body: {
        ok: false,
        server: "ok",
        database: {
          ok: false,
          configured: true,
          migrated: migrationState2.migrated,
          error: "PostgreSQL connection check failed."
        }
      }
    };
  }
}
async function listCustomers(pool, ownerId) {
  const res = await pool.query(
    `SELECT c.id,
            c.name,
            c.name_alt,
            c.area_tag,
            c.phone,
            c.credit_limit,
            cb.balance,
            c.created_at
     FROM customers c
     JOIN customer_balances cb ON cb.customer_id = c.id
     WHERE c.owner_id = $1
     ORDER BY c.name ASC, c.area_tag ASC NULLS LAST`,
    [ownerId]
  );
  return res.rows;
}
async function getCustomerById(pool, ownerId, customerId) {
  if (!isUuid(customerId)) {
    throw new AppHttpError(400, "INVALID_REQUEST", "Customer id must be a valid UUID.");
  }
  const res = await pool.query(
    `SELECT c.id,
            c.owner_id,
            c.name,
            c.name_alt,
            c.area_tag,
            c.phone,
            c.credit_limit,
            cb.balance,
            c.created_at
     FROM customers c
     JOIN customer_balances cb ON cb.customer_id = c.id
     WHERE c.id = $1`,
    [customerId]
  );
  if (res.rowCount === 0) {
    throw new AppHttpError(404, "CUSTOMER_NOT_FOUND", "Customer not found.");
  }
  const row = res.rows[0];
  if (row.owner_id !== ownerId) {
    throw new AppHttpError(403, "FORBIDDEN", "You do not have permission to access this customer.");
  }
  const { owner_id: _omitted, ...safeCustomer } = row;
  return safeCustomer;
}
async function listItems(pool, ownerId) {
  const res = await pool.query(
    `SELECT i.id,
            i.name,
            i.unit,
            i.price,
            i.stock_qty,
            i.low_stock_at,
            i.active,
            i.created_at,
            COALESCE(
              json_agg(json_build_object('alias', a.alias, 'lang', a.lang) ORDER BY a.id)
              FILTER (WHERE a.id IS NOT NULL),
              '[]'::json
            ) AS aliases
     FROM items i
     LEFT JOIN item_aliases a ON a.item_id = i.id
     WHERE i.owner_id = $1 AND i.active = true
     GROUP BY i.id
     ORDER BY i.name ASC`,
    [ownerId]
  );
  return res.rows;
}
async function listActionLog(pool, ownerId, limit = 50) {
  const safeLimit = Math.min(200, Math.max(1, limit));
  const res = await pool.query(
    `SELECT id, draft_id, actor, action, entity_type, entity_id, outcome, error_code, detail, latency_ms, created_at
     FROM action_log
     WHERE owner_id = $1
     ORDER BY created_at DESC, id DESC
     LIMIT $2`,
    [ownerId, safeLimit]
  );
  return res.rows;
}
async function createCustomer(pool, ownerId, rawBody) {
  const startedAt = Date.now();
  try {
    const input = validateCreateCustomerBody(rawBody);
    const client = await pool.connect();
    let createdCustomerId;
    try {
      await client.query("BEGIN");
      const custRes = await client.query(
        `INSERT INTO customers (owner_id, name, name_alt, area_tag, phone)
         VALUES ($1, $2, $3, $4, $5)
         RETURNING id`,
        [ownerId, input.name, input.name_alt, input.area_tag, input.phone]
      );
      createdCustomerId = custRes.rows[0].id;
      if (input.opening_balance_paise > 0n) {
        await client.query(
          `INSERT INTO ledger_entries (owner_id, customer_id, entry_type, delta, bill_id, draft_id, note)
           VALUES ($1, $2, 'credit', $3, NULL, NULL, 'Opening Balance')`,
          [ownerId, createdCustomerId, formatMoneyPaise(input.opening_balance_paise)]
        );
      }
      await client.query("COMMIT");
    } catch (err) {
      await client.query("ROLLBACK").catch(() => {
      });
      throw err;
    } finally {
      client.release();
    }
    const rowRes = await pool.query(
      `SELECT c.id, c.name, c.name_alt, c.area_tag, c.phone, c.credit_limit, cb.balance, c.created_at
       FROM customers c
       JOIN customer_balances cb ON cb.customer_id = c.id
       WHERE c.id = $1 AND c.owner_id = $2`,
      [createdCustomerId, ownerId]
    );
    await recordActionLog(pool, {
      ownerId,
      draftId: null,
      actor: "shopkeeper",
      action: "customer_created",
      entityType: "customer",
      entityId: createdCustomerId,
      outcome: "success",
      latencyMs: Date.now() - startedAt,
      detail: {}
    });
    return rowRes.rows[0];
  } catch (err) {
    const mapped = mapErrorWithContext(err);
    await recordActionLog(pool, {
      ownerId,
      draftId: null,
      actor: "shopkeeper",
      action: "customer_created",
      entityType: "customer",
      entityId: null,
      outcome: mapped.status >= 500 ? "error" : "rejected",
      errorCode: mapped.code,
      latencyMs: Date.now() - startedAt,
      detail: { error_code: mapped.code }
    });
    throw mapped;
  }
}
async function updateCustomer(pool, ownerId, customerId, rawBody) {
  const startedAt = Date.now();
  let ownedByCaller = false;
  try {
    if (!isUuid(customerId)) {
      throw new AppHttpError(400, "INVALID_REQUEST", "Customer id must be a valid UUID.");
    }
    const input = validateUpdateCustomerBody(rawBody);
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const existing = await client.query(
        "SELECT id, owner_id FROM customers WHERE id = $1 FOR UPDATE",
        [customerId]
      );
      if (existing.rowCount === 0) {
        throw new AppHttpError(404, "CUSTOMER_NOT_FOUND", "Customer not found.");
      }
      if (existing.rows[0].owner_id !== ownerId) {
        throw new AppHttpError(403, "FORBIDDEN", "You do not have permission to update this customer.");
      }
      ownedByCaller = true;
      const nextNameAlt = input.name_alt ?? (input.name.split(/\s+/)[0] || null);
      await client.query(
        `UPDATE customers
         SET name = $1, name_alt = $2, area_tag = $3, phone = $4
         WHERE id = $5 AND owner_id = $6`,
        [input.name, nextNameAlt, input.area_tag, input.phone, customerId, ownerId]
      );
      await client.query("COMMIT");
    } catch (err) {
      await client.query("ROLLBACK").catch(() => {
      });
      throw err;
    } finally {
      client.release();
    }
    const rowRes = await pool.query(
      `SELECT c.id, c.name, c.name_alt, c.area_tag, c.phone, c.credit_limit, cb.balance, c.created_at
       FROM customers c
       JOIN customer_balances cb ON cb.customer_id = c.id
       WHERE c.id = $1 AND c.owner_id = $2`,
      [customerId, ownerId]
    );
    await recordActionLog(pool, {
      ownerId,
      draftId: null,
      actor: "shopkeeper",
      action: "customer_updated",
      entityType: "customer",
      entityId: customerId,
      outcome: "success",
      latencyMs: Date.now() - startedAt,
      detail: {}
    });
    return rowRes.rows[0];
  } catch (err) {
    const mapped = mapErrorWithContext(err);
    await recordActionLog(pool, {
      ownerId,
      draftId: null,
      actor: "shopkeeper",
      action: "customer_updated",
      entityType: "customer",
      entityId: ownedByCaller && isUuid(customerId) ? customerId : null,
      outcome: mapped.status >= 500 ? "error" : "rejected",
      errorCode: mapped.code,
      latencyMs: Date.now() - startedAt,
      detail: { error_code: mapped.code }
    });
    throw mapped;
  }
}
async function listTransactions(pool, ownerId, limit = 100) {
  const safeLimit = Math.min(200, Math.max(1, limit));
  const ledgerRes = await pool.query(
    `WITH ledger_with_balance AS (
       SELECT l.id,
              l.customer_id,
              c.name AS customer_name,
              l.entry_type,
              l.delta,
              SUM(l.delta) OVER (
                PARTITION BY l.customer_id
                ORDER BY l.created_at ASC, l.id ASC
              )::numeric(12,2)::text AS balance_after,
              l.bill_id,
              l.draft_id,
              l.reverses_entry_id,
              l.note,
              l.created_at,
              b.bill_no,
              b.status AS bill_status,
              b.payment_mode,
              b.total AS bill_total,
              b.paid_amount AS bill_paid_amount,
              d.transcript
       FROM ledger_entries l
       JOIN customers c ON c.id = l.customer_id AND c.owner_id = $1
       LEFT JOIN bills b ON b.id = l.bill_id AND b.owner_id = $1
       LEFT JOIN drafts d ON d.id = l.draft_id AND d.owner_id = $1
       WHERE l.owner_id = $1
     )
     SELECT *
     FROM ledger_with_balance
     ORDER BY created_at DESC, id DESC
     LIMIT $2`,
    [ownerId, safeLimit]
  );
  const billsRes = await pool.query(
    `SELECT b.id,
            b.bill_no,
            b.draft_id,
            b.customer_id,
            c.name AS customer_name,
            b.total,
            b.paid_amount,
            b.payment_mode,
            b.udhaar_amount,
            b.status,
            b.reversed_at,
            b.created_at,
            COALESCE(
              json_agg(
                json_build_object(
                  'item_id', bi.item_id,
                  'item_name', i.name,
                  'unit', i.unit,
                  'qty', bi.qty,
                  'unit_price', bi.unit_price,
                  'line_total', bi.line_total
                )
                ORDER BY bi.id
              ) FILTER (WHERE bi.id IS NOT NULL),
              '[]'::json
            ) AS items
     FROM bills b
     LEFT JOIN customers c ON c.id = b.customer_id AND c.owner_id = $1
     LEFT JOIN bill_items bi ON bi.bill_id = b.id
     LEFT JOIN items i ON i.id = bi.item_id AND i.owner_id = $1
     WHERE b.owner_id = $1
     GROUP BY b.id, c.name
     ORDER BY b.created_at DESC
     LIMIT $2`,
    [ownerId, safeLimit]
  );
  return {
    ledger_entries: ledgerRes.rows,
    bills: billsRes.rows
  };
}
async function createDraft(pool, ownerId, rawBody) {
  const startedAt = Date.now();
  let actor = "shopkeeper";
  try {
    const input = validateCreateDraftBody(rawBody);
    actor = input.actor;
    const client = await pool.connect();
    let result;
    try {
      await client.query("BEGIN");
      await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [
        `${ownerId}:${input.idempotency_key}`
      ]);
      const existingRes = await client.query(
        "SELECT * FROM drafts WHERE owner_id = $1 AND idempotency_key = $2",
        [ownerId, input.idempotency_key]
      );
      if (existingRes.rows.length > 0) {
        const existing = existingRes.rows[0];
        const existingHash = existing.payload?.request_hash;
        if (existingHash && existingHash !== input.request_hash) {
          throw new AppHttpError(
            409,
            "DUPLICATE_DRAFT",
            "idempotency_key is already bound to a different draft payload."
          );
        }
        await client.query("COMMIT");
        result = { draft: existing, idempotent: true };
      } else {
        const customer = await resolveCustomer(
          client,
          ownerId,
          input.customer_id,
          input.customer_query,
          false
        );
        let payload;
        let needsApproval = false;
        let approvalReason = null;
        if (input.transaction_type === "sale") {
          const itemIds = Array.from(new Set(input.items.map((i) => i.item_id))).sort();
          const itemsRes = await client.query(
            "SELECT id, owner_id, name, unit, price, stock_qty, low_stock_at, active FROM items WHERE id = ANY($1::uuid[])",
            [itemIds]
          );
          const itemMap = new Map(itemsRes.rows.map((r) => [r.id, r]));
          const requestedQtyByItem = aggregateQuantitiesByItem(input.items);
          for (const [itemId, totalRequestedMilli] of requestedQtyByItem.entries()) {
            const dbItem = itemMap.get(itemId);
            if (dbItem && dbItem.owner_id !== ownerId) {
              throw new AppHttpError(403, "FORBIDDEN", "You do not have permission to access one or more items.");
            }
            if (!dbItem || !dbItem.active) {
              throw new AppHttpError(404, "ITEM_NOT_FOUND", "One or more items were not found or are inactive.");
            }
            if (dbItem.price === null) {
              throw new AppHttpError(422, "ITEM_PRICE_MISSING", `Price is not set for item "${dbItem.name}".`);
            }
            const availableMilli = parseQtyMilli(dbItem.stock_qty, "stock_qty");
            if (availableMilli === null || availableMilli < totalRequestedMilli) {
              throw new AppHttpError(
                409,
                "INSUFFICIENT_STOCK",
                `Insufficient stock for "${dbItem.name}".`
              );
            }
          }
          let totalPaise = 0n;
          const computedItems = input.items.map((line) => {
            const dbItem = itemMap.get(line.item_id);
            const unitPricePaise = parseMoneyPaise(dbItem.price, "price");
            if (unitPricePaise === null || unitPricePaise < 0n) {
              throw new AppHttpError(422, "ITEM_PRICE_MISSING", `Invalid price on item "${dbItem.name}".`);
            }
            const lineTotalPaise = computeLineTotalPaise(line.qtyMilli, unitPricePaise);
            totalPaise += lineTotalPaise;
            return {
              item_id: dbItem.id,
              item_name: dbItem.name,
              unit: dbItem.unit,
              qty: line.qty,
              unit_price: formatMoneyPaise(unitPricePaise),
              line_total: formatMoneyPaise(lineTotalPaise)
            };
          });
          const { paidPaise, udhaarPaise } = validateSalePaymentSplitPaise({
            totalPaise,
            paymentMode: input.payment_mode,
            requestedPaidPaise: input.requested_paid_paise,
            hasCustomer: Boolean(customer)
          });
          if (customer && customer.credit_limit !== null && udhaarPaise > 0n) {
            const balRes = await client.query(
              "SELECT balance FROM customer_balances WHERE customer_id = $1 AND owner_id = $2",
              [customer.id, ownerId]
            );
            const currentBalPaise = parseMoneyPaise(balRes.rows[0]?.balance ?? "0.00") ?? 0n;
            const limitPaise = parseMoneyPaise(customer.credit_limit) ?? 0n;
            if (currentBalPaise + udhaarPaise > limitPaise) {
              needsApproval = true;
              approvalReason = "credit limit exceeded";
            }
          }
          payload = {
            transaction_type: "sale",
            request_hash: input.request_hash,
            customer_id: customer?.id ?? null,
            payment_mode: input.payment_mode,
            total: formatMoneyPaise(totalPaise),
            paid_amount: formatMoneyPaise(paidPaise),
            udhaar_amount: formatMoneyPaise(udhaarPaise),
            items: computedItems,
            note: input.note
          };
        } else if (input.transaction_type === "udhaar") {
          if (!customer) {
            throw new AppHttpError(400, "CUSTOMER_REQUIRED", "Udhaar entries require a valid customer.");
          }
          if (customer.credit_limit !== null) {
            const balRes = await client.query(
              "SELECT balance FROM customer_balances WHERE customer_id = $1 AND owner_id = $2",
              [customer.id, ownerId]
            );
            const currentBalPaise = parseMoneyPaise(balRes.rows[0]?.balance ?? "0.00") ?? 0n;
            const limitPaise = parseMoneyPaise(customer.credit_limit) ?? 0n;
            if (currentBalPaise + input.amount_paise > limitPaise) {
              needsApproval = true;
              approvalReason = "credit limit exceeded";
            }
          }
          payload = {
            transaction_type: "udhaar",
            request_hash: input.request_hash,
            customer_id: customer.id,
            amount: input.amount,
            note: input.note
          };
        } else {
          if (!customer) {
            throw new AppHttpError(400, "CUSTOMER_REQUIRED", "Repayments require a valid customer.");
          }
          const balRes = await client.query(
            "SELECT balance FROM customer_balances WHERE customer_id = $1 AND owner_id = $2",
            [customer.id, ownerId]
          );
          const currentBalancePaise = parseMoneyPaise(balRes.rows[0]?.balance ?? "0.00") ?? 0n;
          validateRepaymentAgainstDuePaise(input.amount_paise, currentBalancePaise);
          payload = {
            transaction_type: "repayment",
            request_hash: input.request_hash,
            customer_id: customer.id,
            payment_mode: input.payment_mode,
            amount: input.amount,
            note: input.note
          };
        }
        const insertRes = await client.query(
          `INSERT INTO drafts (
             owner_id, idempotency_key, status, payload, transcript, language, confidence, needs_approval, approval_reason
           )
           VALUES ($1, $2, 'awaiting_confirmation', $3::jsonb, $4, $5, $6, $7, $8)
           RETURNING *`,
          [
            ownerId,
            input.idempotency_key,
            JSON.stringify(payload),
            input.transcript,
            input.language,
            input.confidence,
            needsApproval,
            approvalReason
          ]
        );
        await client.query("COMMIT");
        result = { draft: insertRes.rows[0], idempotent: false };
      }
    } catch (err) {
      await client.query("ROLLBACK").catch(() => {
      });
      throw err;
    } finally {
      client.release();
    }
    await recordActionLog(pool, {
      ownerId,
      draftId: result.draft.id,
      actor,
      action: "proposed_draft",
      entityType: "draft",
      entityId: result.draft.id,
      outcome: "success",
      latencyMs: Date.now() - startedAt,
      detail: {
        transaction_type: result.draft.payload?.transaction_type ?? null,
        idempotent_replay: result.idempotent
      }
    });
    return result;
  } catch (err) {
    const mapped = mapErrorWithContext(err);
    await recordActionLog(pool, {
      ownerId,
      draftId: null,
      actor,
      action: "proposed_draft",
      entityType: "draft",
      entityId: null,
      outcome: mapped.status >= 500 ? "error" : "rejected",
      errorCode: mapped.code,
      latencyMs: Date.now() - startedAt,
      detail: {
        error_code: mapped.code
      }
    });
    throw mapped;
  }
}
async function commitDraft(pool, ownerId, draftId) {
  const startedAt = Date.now();
  let draftOwnedByCaller = false;
  try {
    if (!isUuid(draftId)) {
      throw new AppHttpError(400, "INVALID_REQUEST", "Draft id must be a valid UUID.");
    }
    const client = await pool.connect();
    let responseData;
    try {
      await client.query("BEGIN");
      const draftRes = await client.query(
        "SELECT * FROM drafts WHERE id = $1 FOR UPDATE",
        [draftId]
      );
      if (draftRes.rowCount === 0) {
        throw new AppHttpError(404, "DRAFT_NOT_FOUND", "Draft not found.");
      }
      const draft = draftRes.rows[0];
      if (draft.owner_id !== ownerId) {
        throw new AppHttpError(403, "FORBIDDEN", "You do not have permission to access this draft.");
      }
      draftOwnedByCaller = true;
      if (draft.status === "committed") {
        const existingBillRes = await client.query(
          "SELECT * FROM bills WHERE draft_id = $1 AND owner_id = $2",
          [draft.id, ownerId]
        );
        const existingBill = existingBillRes.rows[0] ?? null;
        const existingBillItems = existingBill ? (await client.query(
          "SELECT * FROM bill_items WHERE bill_id = $1 ORDER BY id ASC",
          [existingBill.id]
        )).rows : [];
        const existingLedgerRes = await client.query(
          `SELECT * FROM ledger_entries
           WHERE draft_id = $1 AND owner_id = $2 AND entry_type <> 'reversal'
           ORDER BY id ASC LIMIT 1`,
          [draft.id, ownerId]
        );
        await client.query("COMMIT");
        responseData = {
          draft,
          bill: existingBill,
          bill_items: existingBillItems,
          ledger_entry: existingLedgerRes.rows[0] ?? null,
          idempotent: true
        };
      } else if (draft.status === "cancelled" || draft.status === "rejected") {
        throw new AppHttpError(
          409,
          "INVALID_DRAFT_STATUS",
          `Cannot commit draft with status "${draft.status}".`
        );
      } else {
        const payload = draft.payload ?? {};
        const txType = payload.transaction_type;
        const customerId = typeof payload.customer_id === "string" ? payload.customer_id : null;
        if (customerId) {
          const custLock = await client.query(
            "SELECT id, owner_id, name, name_alt, area_tag, credit_limit FROM customers WHERE id = $1 FOR UPDATE",
            [customerId]
          );
          if (custLock.rowCount === 0) {
            throw new AppHttpError(404, "CUSTOMER_NOT_FOUND", "Customer not found.");
          }
          if (custLock.rows[0].owner_id !== ownerId) {
            throw new AppHttpError(403, "FORBIDDEN", "You do not have permission to access this customer.");
          }
        }
        if (txType === "sale") {
          const rawItems = Array.isArray(payload.items) ? payload.items : [];
          if (rawItems.length === 0) {
            throw new AppHttpError(400, "INVALID_QUANTITY", "Sale draft has no items.");
          }
          const parsedLines = rawItems.map((rawLine) => {
            if (!isUuid(rawLine.item_id)) {
              throw new AppHttpError(400, "INVALID_REQUEST", "Invalid item_id in draft.");
            }
            const qtyMilli = parseQtyMilli(rawLine.qty, "qty");
            if (qtyMilli === null || qtyMilli <= 0n) {
              throw new AppHttpError(400, "INVALID_QUANTITY", "Item quantity must be greater than zero.");
            }
            return {
              item_id: rawLine.item_id,
              qtyMilli,
              qty: formatQtyMilli(qtyMilli)
            };
          });
          const uniqueSortedIds = Array.from(new Set(parsedLines.map((l) => l.item_id))).sort();
          const lockedItemsRes = await client.query(
            `SELECT id, owner_id, name, unit, price, stock_qty, low_stock_at, active
             FROM items
             WHERE id = ANY($1::uuid[])
             ORDER BY id ASC
             FOR UPDATE`,
            [uniqueSortedIds]
          );
          const itemMap = new Map(lockedItemsRes.rows.map((r) => [r.id, r]));
          const requestedByItem = aggregateQuantitiesByItem(parsedLines);
          for (const [itemId, totalRequestedMilli] of requestedByItem.entries()) {
            const dbItem = itemMap.get(itemId);
            if (dbItem && dbItem.owner_id !== ownerId) {
              throw new AppHttpError(403, "FORBIDDEN", "You do not have permission to access this item.");
            }
            if (!dbItem || !dbItem.active) {
              throw new AppHttpError(404, "ITEM_NOT_FOUND", "Item not found or inactive.");
            }
            if (dbItem.price === null) {
              throw new AppHttpError(422, "ITEM_PRICE_MISSING", `Price is not set for item "${dbItem.name}".`);
            }
            const stockMilli = parseQtyMilli(dbItem.stock_qty, "stock_qty");
            if (stockMilli === null || stockMilli < totalRequestedMilli) {
              throw new AppHttpError(409, "INSUFFICIENT_STOCK", `Insufficient stock for "${dbItem.name}".`);
            }
          }
          let totalPaise = 0n;
          const authoritativeLines = parsedLines.map((line) => {
            const dbItem = itemMap.get(line.item_id);
            const unitPricePaise = parseMoneyPaise(dbItem.price, "price");
            if (unitPricePaise === null || unitPricePaise < 0n) {
              throw new AppHttpError(422, "ITEM_PRICE_MISSING", `Invalid price for "${dbItem.name}".`);
            }
            totalPaise += computeLineTotalPaise(line.qtyMilli, unitPricePaise);
            return {
              item_id: line.item_id,
              qty: line.qty,
              unit_price: formatMoneyPaise(unitPricePaise)
            };
          });
          const paymentMode = payload.payment_mode;
          const requestedPaidPaise = payload.paid_amount !== void 0 && payload.paid_amount !== null ? parseMoneyPaise(payload.paid_amount, "paid_amount") : null;
          const { paidPaise, udhaarPaise } = validateSalePaymentSplitPaise({
            totalPaise,
            paymentMode,
            requestedPaidPaise,
            hasCustomer: Boolean(customerId)
          });
          const billRes = await client.query(
            `INSERT INTO bills (owner_id, draft_id, customer_id, total, paid_amount, payment_mode, status)
             VALUES ($1, $2, $3, $4, $5, $6, 'active')
             RETURNING *`,
            [
              ownerId,
              draft.id,
              customerId,
              formatMoneyPaise(totalPaise),
              formatMoneyPaise(paidPaise),
              paymentMode
            ]
          );
          const bill = billRes.rows[0];
          const insertedBillItems = [];
          for (const line of authoritativeLines) {
            const biRes = await client.query(
              `INSERT INTO bill_items (bill_id, item_id, qty, unit_price)
               VALUES ($1, $2, $3, $4)
               RETURNING *`,
              [bill.id, line.item_id, line.qty, line.unit_price]
            );
            insertedBillItems.push(biRes.rows[0]);
            await client.query(
              `INSERT INTO stock_movements (owner_id, item_id, delta, reason, bill_id)
               VALUES ($1, $2, $3, 'sale', $4)`,
              [ownerId, line.item_id, `-${line.qty}`, bill.id]
            );
          }
          let ledgerEntry = null;
          if (udhaarPaise > 0n) {
            if (!customerId) {
              throw new AppHttpError(400, "CUSTOMER_REQUIRED", "Credit sales require a named customer.");
            }
            const note = typeof payload.note === "string" && payload.note.trim() ? payload.note.trim() : "Bill udhaar";
            const leRes = await client.query(
              `INSERT INTO ledger_entries (owner_id, customer_id, entry_type, delta, bill_id, draft_id, note)
               VALUES ($1, $2, 'credit', $3, $4, $5, $6)
               RETURNING *`,
              [ownerId, customerId, formatMoneyPaise(udhaarPaise), bill.id, draft.id, note]
            );
            ledgerEntry = leRes.rows[0];
          }
          const updatedDraftRes = await client.query(
            `UPDATE drafts
             SET status = 'committed', committed_at = now()
             WHERE id = $1 AND owner_id = $2
             RETURNING *`,
            [draft.id, ownerId]
          );
          await client.query("COMMIT");
          responseData = {
            draft: updatedDraftRes.rows[0],
            bill,
            bill_items: insertedBillItems,
            ledger_entry: ledgerEntry,
            idempotent: false
          };
        } else if (txType === "udhaar") {
          if (!customerId) {
            throw new AppHttpError(400, "CUSTOMER_REQUIRED", "Udhaar entries require a customer.");
          }
          const amountPaise = parseMoneyPaise(payload.amount, "amount");
          if (amountPaise === null || amountPaise <= 0n) {
            throw new AppHttpError(400, "INVALID_QUANTITY", "Udhaar amount must be greater than zero.");
          }
          const note = typeof payload.note === "string" && payload.note.trim() ? payload.note.trim() : "Kirana Udhaar";
          const leRes = await client.query(
            `INSERT INTO ledger_entries (owner_id, customer_id, entry_type, delta, bill_id, draft_id, note)
             VALUES ($1, $2, 'credit', $3, NULL, $4, $5)
             RETURNING *`,
            [ownerId, customerId, formatMoneyPaise(amountPaise), draft.id, note]
          );
          const updatedDraftRes = await client.query(
            `UPDATE drafts
             SET status = 'committed', committed_at = now()
             WHERE id = $1 AND owner_id = $2
             RETURNING *`,
            [draft.id, ownerId]
          );
          await client.query("COMMIT");
          responseData = {
            draft: updatedDraftRes.rows[0],
            bill: null,
            bill_items: [],
            ledger_entry: leRes.rows[0],
            idempotent: false
          };
        } else if (txType === "repayment") {
          if (!customerId) {
            throw new AppHttpError(400, "CUSTOMER_REQUIRED", "Repayments require a customer.");
          }
          const amountPaise = parseMoneyPaise(payload.amount, "amount");
          if (amountPaise === null || amountPaise <= 0n) {
            throw new AppHttpError(400, "INVALID_QUANTITY", "Repayment amount must be greater than zero.");
          }
          const balRes = await client.query(
            "SELECT COALESCE(SUM(delta), 0)::numeric(12,2) AS balance FROM ledger_entries WHERE customer_id = $1 AND owner_id = $2",
            [customerId, ownerId]
          );
          const currentDuePaise = parseMoneyPaise(balRes.rows[0]?.balance ?? "0.00") ?? 0n;
          validateRepaymentAgainstDuePaise(amountPaise, currentDuePaise);
          const note = typeof payload.note === "string" && payload.note.trim() ? payload.note.trim() : "Repayment";
          const leRes = await client.query(
            `INSERT INTO ledger_entries (owner_id, customer_id, entry_type, delta, bill_id, draft_id, note)
             VALUES ($1, $2, 'repayment', $3, NULL, $4, $5)
             RETURNING *`,
            [ownerId, customerId, `-${formatMoneyPaise(amountPaise)}`, draft.id, note]
          );
          const updatedDraftRes = await client.query(
            `UPDATE drafts
             SET status = 'committed', committed_at = now()
             WHERE id = $1 AND owner_id = $2
             RETURNING *`,
            [draft.id, ownerId]
          );
          await client.query("COMMIT");
          responseData = {
            draft: updatedDraftRes.rows[0],
            bill: null,
            bill_items: [],
            ledger_entry: leRes.rows[0],
            idempotent: false
          };
        } else {
          throw new AppHttpError(400, "INVALID_REQUEST", "Unsupported draft transaction_type.");
        }
      }
    } catch (err) {
      await client.query("ROLLBACK").catch(() => {
      });
      throw err;
    } finally {
      client.release();
    }
    const entityType = responseData.bill ? "bill" : "ledger_entry";
    const entityId = responseData.bill ? responseData.bill.id : responseData.ledger_entry && typeof responseData.ledger_entry.id !== "undefined" ? String(responseData.ledger_entry.id) : responseData.draft.id;
    await recordActionLog(pool, {
      ownerId,
      draftId: responseData.draft.id,
      actor: "backend",
      action: "committed",
      entityType,
      entityId,
      outcome: "success",
      latencyMs: Date.now() - startedAt,
      detail: {
        idempotent_replay: responseData.idempotent
      }
    });
    return responseData;
  } catch (err) {
    const mapped = mapErrorWithContext(err);
    await recordActionLog(pool, {
      ownerId,
      draftId: draftOwnedByCaller && isUuid(draftId) ? draftId : null,
      actor: "backend",
      action: "committed",
      entityType: "draft",
      entityId: draftOwnedByCaller && isUuid(draftId) ? draftId : null,
      outcome: mapped.status >= 500 ? "error" : "rejected",
      errorCode: mapped.code,
      latencyMs: Date.now() - startedAt,
      detail: {
        error_code: mapped.code
      }
    });
    throw mapped;
  }
}
async function reverseBill(pool, ownerId, billId, rawBody) {
  const startedAt = Date.now();
  let linkedDraftId = null;
  let billOwnedByCaller = false;
  try {
    if (!isUuid(billId)) {
      throw new AppHttpError(400, "INVALID_REQUEST", "Bill id must be a valid UUID.");
    }
    const { reason } = validateReverseBillBody(rawBody);
    const client = await pool.connect();
    let reversedBill;
    let reversalStockMovements = [];
    let reversalLedgerEntries = [];
    try {
      await client.query("BEGIN");
      const billRes = await client.query(
        "SELECT * FROM bills WHERE id = $1 FOR UPDATE",
        [billId]
      );
      if (billRes.rowCount === 0) {
        throw new AppHttpError(404, "BILL_NOT_FOUND", "Bill not found.");
      }
      const bill = billRes.rows[0];
      if (bill.owner_id !== ownerId) {
        throw new AppHttpError(403, "FORBIDDEN", "You do not have permission to reverse this bill.");
      }
      billOwnedByCaller = true;
      linkedDraftId = bill.draft_id;
      if (bill.status === "reversed") {
        throw new AppHttpError(409, "BILL_ALREADY_REVERSED", "This bill has already been reversed.");
      }
      if (bill.customer_id) {
        const custCheck = await client.query(
          "SELECT id FROM customers WHERE id = $1 AND owner_id = $2 FOR UPDATE",
          [bill.customer_id, ownerId]
        );
        if (custCheck.rowCount === 0) {
          throw new AppHttpError(403, "FORBIDDEN", "Customer ownership mismatch.");
        }
      }
      const stockRes = await client.query(
        `SELECT id, item_id, delta
         FROM stock_movements
         WHERE bill_id = $1 AND owner_id = $2 AND reason = 'sale'
         ORDER BY item_id ASC, id ASC`,
        [bill.id, ownerId]
      );
      const distinctItemIds = Array.from(new Set(stockRes.rows.map((m) => m.item_id))).sort();
      if (distinctItemIds.length > 0) {
        await client.query(
          "SELECT id FROM items WHERE id = ANY($1::uuid[]) AND owner_id = $2 ORDER BY id ASC FOR UPDATE",
          [distinctItemIds, ownerId]
        );
      }
      for (const movement of stockRes.rows) {
        const reversalDelta = negateScaledString(movement.delta, 3);
        const revMove = await client.query(
          `INSERT INTO stock_movements (owner_id, item_id, delta, reason, bill_id, reverses_movement_id)
           VALUES ($1, $2, $3, 'reversal', $4, $5)
           RETURNING *`,
          [ownerId, movement.item_id, reversalDelta, bill.id, movement.id]
        );
        reversalStockMovements.push(revMove.rows[0]);
      }
      const ledgerRes = await client.query(
        `SELECT id, customer_id, delta
         FROM ledger_entries
         WHERE bill_id = $1 AND owner_id = $2 AND entry_type <> 'reversal'
         ORDER BY id ASC`,
        [bill.id, ownerId]
      );
      let netReversalPaise = 0n;
      for (const entry of ledgerRes.rows) {
        const entryDeltaPaise = parseMoneyPaise(entry.delta) ?? 0n;
        netReversalPaise -= entryDeltaPaise;
      }
      if (bill.customer_id && netReversalPaise < 0n) {
        const balRes = await client.query(
          `SELECT COALESCE(SUM(delta), 0)::numeric(12,2) AS balance
           FROM ledger_entries
           WHERE customer_id = $1 AND owner_id = $2`,
          [bill.customer_id, ownerId]
        );
        const currentBalancePaise = parseMoneyPaise(balRes.rows[0]?.balance ?? "0.00") ?? 0n;
        if (currentBalancePaise + netReversalPaise < 0n) {
          throw new AppHttpError(
            409,
            "REVERSAL_EXCEEDS_BALANCE",
            "Cannot reverse this credit bill because part of the due has already been repaid."
          );
        }
      }
      for (const entry of ledgerRes.rows) {
        const reversalDelta = negateScaledString(entry.delta, 2);
        const reversalNote = reason ? `Reversal: ${reason}` : "Bill reversal";
        const revLedger = await client.query(
          `INSERT INTO ledger_entries (owner_id, customer_id, entry_type, delta, bill_id, draft_id, reverses_entry_id, note)
           VALUES ($1, $2, 'reversal', $3, $4, $5, $6, $7)
           RETURNING *`,
          [ownerId, entry.customer_id, reversalDelta, bill.id, bill.draft_id, entry.id, reversalNote]
        );
        reversalLedgerEntries.push(revLedger.rows[0]);
      }
      const updatedBillRes = await client.query(
        `UPDATE bills
         SET status = 'reversed', reversed_at = now()
         WHERE id = $1 AND owner_id = $2
         RETURNING *`,
        [bill.id, ownerId]
      );
      reversedBill = updatedBillRes.rows[0];
      await client.query("COMMIT");
    } catch (err) {
      await client.query("ROLLBACK").catch(() => {
      });
      throw err;
    } finally {
      client.release();
    }
    await recordActionLog(pool, {
      ownerId,
      draftId: linkedDraftId,
      actor: "shopkeeper",
      action: "reversed",
      entityType: "bill",
      entityId: reversedBill.id,
      outcome: "success",
      latencyMs: Date.now() - startedAt,
      detail: {
        stock_reversals: reversalStockMovements.length,
        ledger_reversals: reversalLedgerEntries.length
      }
    });
    return {
      bill: reversedBill,
      reversal_stock_movements: reversalStockMovements,
      reversal_ledger_entries: reversalLedgerEntries
    };
  } catch (err) {
    const mapped = mapErrorWithContext(err);
    await recordActionLog(pool, {
      ownerId,
      draftId: billOwnedByCaller ? linkedDraftId : null,
      actor: "shopkeeper",
      action: "reversed",
      entityType: "bill",
      entityId: billOwnedByCaller && isUuid(billId) ? billId : null,
      outcome: mapped.status >= 500 ? "error" : "rejected",
      errorCode: mapped.code,
      latencyMs: Date.now() - startedAt,
      detail: {
        error_code: mapped.code
      }
    });
    throw mapped;
  }
}

// src/server/apiRouter.ts
function sendError(res, err) {
  const mapped = err instanceof AppHttpError ? err : mapDatabaseError(err);
  const body = {
    error: {
      code: mapped.code,
      message: mapped.message
    }
  };
  if (mapped.details) {
    body.error.details = mapped.details;
  }
  res.status(mapped.status).json(body);
}
function createHttpRateLimiter(windowMs, maxRequests) {
  const buckets = /* @__PURE__ */ new Map();
  return (req, res, next) => {
    const now = Date.now();
    if (buckets.size > 2e3) {
      for (const [key, timestamps] of buckets.entries()) {
        if (timestamps.length === 0 || now - timestamps[timestamps.length - 1] >= windowMs) {
          buckets.delete(key);
        }
      }
    }
    const ip = (req.ip || req.socket.remoteAddress || "unknown").trim();
    const prev = buckets.get(ip) ?? [];
    const recent = prev.filter((ts) => now - ts < windowMs);
    if (recent.length >= maxRequests) {
      buckets.set(ip, recent);
      const retryAfterSec = Math.max(1, Math.ceil((windowMs - (now - recent[0])) / 1e3));
      res.setHeader("Retry-After", String(retryAfterSec));
      res.status(429).json({
        error: {
          code: "RATE_LIMITED",
          message: "Too many API requests. Please wait a moment and retry."
        }
      });
      return;
    }
    recent.push(now);
    buckets.set(ip, recent);
    next();
  };
}
function createApiRouter(deps) {
  const router = express.Router();
  const requireAuth = createRequireAuthMiddleware(deps.verifyToken);
  const rateLimitCfg = deps.httpRateLimit ?? { windowMs: 6e4, maxRequests: 120 };
  if (rateLimitCfg.maxRequests > 0) {
    router.use(createHttpRateLimiter(rateLimitCfg.windowMs, rateLimitCfg.maxRequests));
  }
  async function requireReadyPool() {
    if (deps.ensureReady) {
      await deps.ensureReady();
    }
    const pool = deps.getPool();
    const state = deps.getMigrationState();
    if (!pool || !state.configured) {
      throw new AppHttpError(
        503,
        "DATABASE_UNAVAILABLE",
        "DATABASE_URL is not configured on the server."
      );
    }
    if (state.error) {
      throw new AppHttpError(503, "DATABASE_UNAVAILABLE", state.error);
    }
    return pool;
  }
  async function requireShopkeeperContext(req) {
    const user = assertAuthenticatedUser(req.authUser);
    const pool = await requireReadyPool();
    await ensureShopkeeperProvisioned(pool, user);
    return { pool, ownerId: user.uid, user };
  }
  router.get("/livez", (_req, res) => {
    const state = deps.getMigrationState();
    res.status(200).json({
      ok: true,
      server: "dukaan-dost",
      demoModeReady: true,
      databaseConfigured: state.configured,
      databaseMigrated: state.migrated,
      geminiConfigured: Boolean(process.env.GEMINI_API_KEY?.trim())
    });
  });
  router.get("/health", async (_req, res) => {
    if (deps.ensureReady) {
      await deps.ensureReady().catch(() => {
      });
    }
    const result = await getHealthStatus(deps.getPool(), deps.getMigrationState());
    res.status(result.status).json(result.body);
  });
  router.use(requireAuth);
  router.get("/customers", async (req, res) => {
    try {
      const { pool, ownerId } = await requireShopkeeperContext(req);
      const customers = await listCustomers(pool, ownerId);
      res.json({ customers });
    } catch (err) {
      sendError(res, err);
    }
  });
  router.get("/customers/:id", async (req, res) => {
    try {
      const { pool, ownerId } = await requireShopkeeperContext(req);
      const customer = await getCustomerById(pool, ownerId, req.params.id);
      res.json({ customer });
    } catch (err) {
      sendError(res, err);
    }
  });
  router.post("/customers", async (req, res) => {
    try {
      const { pool, ownerId } = await requireShopkeeperContext(req);
      const customer = await createCustomer(pool, ownerId, req.body);
      res.status(201).json({ customer });
    } catch (err) {
      sendError(res, err);
    }
  });
  router.patch("/customers/:id", async (req, res) => {
    try {
      const { pool, ownerId } = await requireShopkeeperContext(req);
      const customer = await updateCustomer(pool, ownerId, req.params.id, req.body);
      res.json({ customer });
    } catch (err) {
      sendError(res, err);
    }
  });
  router.get("/items", async (req, res) => {
    try {
      const { pool, ownerId } = await requireShopkeeperContext(req);
      const items = await listItems(pool, ownerId);
      res.json({ items });
    } catch (err) {
      sendError(res, err);
    }
  });
  router.get("/transactions", async (req, res) => {
    try {
      const { pool, ownerId } = await requireShopkeeperContext(req);
      const rawLimit = typeof req.query.limit === "string" ? Number.parseInt(req.query.limit, 10) : 100;
      const limit = Number.isFinite(rawLimit) ? rawLimit : 100;
      const data = await listTransactions(pool, ownerId, limit);
      res.json(data);
    } catch (err) {
      sendError(res, err);
    }
  });
  router.get("/action-log", async (req, res) => {
    try {
      const { pool, ownerId } = await requireShopkeeperContext(req);
      const rawLimit = typeof req.query.limit === "string" ? Number.parseInt(req.query.limit, 10) : 50;
      const limit = Number.isFinite(rawLimit) ? rawLimit : 50;
      const entries = await listActionLog(pool, ownerId, limit);
      res.json({ entries });
    } catch (err) {
      sendError(res, err);
    }
  });
  router.post("/drafts", async (req, res) => {
    try {
      const { pool, ownerId } = await requireShopkeeperContext(req);
      const result = await createDraft(pool, ownerId, req.body);
      res.status(result.idempotent ? 200 : 201).json(result);
    } catch (err) {
      sendError(res, err);
    }
  });
  router.post("/drafts/:id/commit", async (req, res) => {
    try {
      const { pool, ownerId } = await requireShopkeeperContext(req);
      const result = await commitDraft(pool, ownerId, req.params.id);
      res.status(200).json(result);
    } catch (err) {
      sendError(res, err);
    }
  });
  router.post("/bills/:id/reverse", async (req, res) => {
    try {
      const { pool, ownerId } = await requireShopkeeperContext(req);
      const result = await reverseBill(pool, ownerId, req.params.id, req.body);
      res.status(200).json(result);
    } catch (err) {
      sendError(res, err);
    }
  });
  return router;
}

// src/server/db.ts
import fs2 from "node:fs";
import path2 from "node:path";
import { Pool } from "pg";
var MIGRATION_LOCK_KEY = 88421001;
function getDatabaseUrl() {
  return (process.env.DATABASE_URL ?? "").trim();
}
function createDatabasePool(connectionString = getDatabaseUrl()) {
  if (!connectionString) {
    return null;
  }
  const pool = new Pool({
    connectionString,
    max: 10,
    idleTimeoutMillis: 3e4,
    connectionTimeoutMillis: 1e4
  });
  pool.on("error", (err) => {
    console.error("Unexpected PostgreSQL pool error:", err.message);
  });
  return pool;
}
async function runMigrations(pool, migrationsDir) {
  if (!fs2.existsSync(migrationsDir)) {
    throw new Error(`Migrations directory not found: ${migrationsDir}`);
  }
  const files = fs2.readdirSync(migrationsDir).filter((f) => f.endsWith(".sql")).sort();
  const client = await pool.connect();
  let lockAcquired = false;
  try {
    await client.query("SELECT pg_advisory_lock($1)", [MIGRATION_LOCK_KEY]);
    lockAcquired = true;
    await client.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        version text PRIMARY KEY,
        applied_at timestamptz NOT NULL DEFAULT now()
      );
    `);
    const existingRes = await client.query(
      "SELECT version FROM schema_migrations ORDER BY version ASC"
    );
    const appliedSet = new Set(existingRes.rows.map((r) => r.version));
    const appliedNow = [];
    for (const file of files) {
      if (appliedSet.has(file)) {
        continue;
      }
      const sql = fs2.readFileSync(path2.join(migrationsDir, file), "utf8");
      await client.query("BEGIN");
      try {
        await client.query(sql);
        await client.query("INSERT INTO schema_migrations (version) VALUES ($1)", [file]);
        await client.query("COMMIT");
        appliedSet.add(file);
        appliedNow.push(file);
      } catch (err) {
        await client.query("ROLLBACK").catch(() => {
        });
        throw err;
      }
    }
    return {
      appliedNow,
      allApplied: Array.from(appliedSet).sort()
    };
  } finally {
    if (lockAcquired) {
      await client.query("SELECT pg_advisory_unlock($1)", [MIGRATION_LOCK_KEY]).catch(() => {
      });
    }
    client.release();
  }
}

// src/server/geminiLiveBridge.ts
import {
  GoogleGenAI,
  Modality,
  Type
} from "@google/genai";
import { WebSocketServer } from "ws";
var LIVE_MODEL = "gemini-3.8-live";
var DEFAULT_MAX_PAYLOAD_BYTES = 256 * 1024;
var DEFAULT_MAX_GLOBAL_CONNECTIONS = 50;
var DEFAULT_MAX_CONNECTIONS_PER_USER = 3;
var DEFAULT_MAX_CONNECTIONS_PER_IP = 5;
var DEFAULT_UPGRADE_ATTEMPTS_PER_WINDOW = 25;
var DEFAULT_RATE_WINDOW_MS = 1e4;
var DEFAULT_MAX_CONTROL_MESSAGES_PER_WINDOW = 30;
var DEFAULT_MAX_AUDIO_MESSAGES_PER_WINDOW = 120;
var DEFAULT_SESSION_IDLE_TIMEOUT_MS = 10 * 60 * 1e3;
var TOOL_DECLARATIONS = [
  {
    name: "lookup_customer",
    description: "Search kirana customers by spoken name, nickname, or optional lane/shop area tag. Always call this before creating a transaction if customer identity is not yet confirmed.",
    parameters: {
      type: Type.OBJECT,
      properties: {
        query: {
          type: Type.STRING,
          description: 'Customer name or nickname spoken by the shopkeeper, e.g., "Ramesh", "Lakshmi", "Suresh".'
        },
        areaTag: {
          type: Type.STRING,
          description: 'Optional lane, street, or shop tag if spoken, e.g., "Lane 2", "Main Road", "Auto".'
        },
        rawTranscript: {
          type: Type.STRING,
          description: "The spoken phrase."
        }
      },
      required: ["query"]
    }
  },
  {
    name: "check_inventory",
    description: "Check stock quantity, unit price, and availability for a kirana grocery item (supports Telugu, Tenglish, Hindi, and English names like rice, biyyam, paalu, milk, oil, nune, sugar, dal).",
    parameters: {
      type: Type.OBJECT,
      properties: {
        query: {
          type: Type.STRING,
          description: 'Item name or alias, e.g. "biyyam", "rice", "paalu", "oil".'
        }
      },
      required: ["query"]
    }
  },
  {
    name: "get_customer_balance",
    description: "Display a customer balance and recent activity quietly on screen (read-only). Never writes to the ledger.",
    parameters: {
      type: Type.OBJECT,
      properties: {
        customerId: { type: Type.STRING, description: "Resolved customer ID if known." },
        customerQuery: { type: Type.STRING, description: "Customer name if ID is not yet resolved." },
        areaTag: { type: Type.STRING, description: "Optional lane/area tag to resolve duplicates." },
        rawTranscript: { type: Type.STRING, description: "Spoken balance request." }
      }
    }
  },
  {
    name: "prepare_transaction_draft",
    description: "Prepare an editable human-in-the-loop confirmation preview for ADD_UDHAAR, REPAYMENT, or itemized SALE bill. Validates duplicate names, stock limits, and repayment bounds without writing to the database.",
    parameters: {
      type: Type.OBJECT,
      properties: {
        intent: {
          type: Type.STRING,
          description: "One of ADD_UDHAAR, REPAYMENT, or SALE."
        },
        customerId: { type: Type.STRING, description: "Resolved customer ID if already known." },
        customerQuery: { type: Type.STRING, description: "Customer name if ID is not yet provided." },
        areaTag: { type: Type.STRING, description: "Optional lane/area tag." },
        amount: {
          type: Type.NUMBER,
          description: "Total rupee amount for ADD_UDHAAR or REPAYMENT (reflecting any mid-sentence corrections)."
        },
        paymentMode: {
          type: Type.STRING,
          description: "udhaar, cash, upi, or mixed."
        },
        paidAmount: {
          type: Type.STRING,
          description: "Amount paid immediately when paymentMode is mixed."
        },
        note: { type: Type.STRING, description: "Short item or payment note." },
        rawTranscript: { type: Type.STRING, description: "Full user instruction." },
        items: {
          type: Type.ARRAY,
          description: "Optional itemized grocery lines for SALE bills.",
          items: {
            type: Type.OBJECT,
            properties: {
              itemName: { type: Type.STRING },
              qty: { type: Type.STRING }
            },
            required: ["itemName", "qty"]
          }
        }
      },
      required: ["intent"]
    }
  },
  {
    name: "select_ambiguous_customer",
    description: "Resolve a duplicate-name prompt after the shopkeeper clarifies which customer (by lane, tag, or full name) they meant.",
    parameters: {
      type: Type.OBJECT,
      properties: {
        customerId: { type: Type.STRING, description: "Matching customer ID if known." },
        areaTag: { type: Type.STRING, description: 'Lane, tag, or distinguishing keyword like "Dairy", "Auto", "Lane 2".' },
        amount: { type: Type.NUMBER, description: "Rupee amount if known." },
        note: { type: Type.STRING, description: "Optional note." }
      }
    }
  },
  {
    name: "create_customer_account",
    description: "Create a new customer account in the khata after lookup_customer returned CUSTOMER_NOT_FOUND and the shopkeeper provides details.",
    parameters: {
      type: Type.OBJECT,
      properties: {
        name: { type: Type.STRING, description: "Customer full name." },
        tag: { type: Type.STRING, description: "Street, lane, or shop tag." },
        phone: { type: Type.STRING, description: "Optional 10-digit phone number." }
      },
      required: ["name"]
    }
  },
  {
    name: "confirm_and_commit_draft",
    description: "Commit the currently previewed draft to the persistent ledger/database ONLY after the shopkeeper explicitly says confirm/yes/save/cheyyi/ok.",
    parameters: {
      type: Type.OBJECT,
      properties: {
        confirmationPhrase: {
          type: Type.STRING,
          description: "The spoken confirmation from the user."
        }
      }
    }
  },
  {
    name: "reverse_last_bill",
    description: "Undo or reverse an active committed bill (restores stock and reverses customer credit) when requested by the shopkeeper.",
    parameters: {
      type: Type.OBJECT,
      properties: {
        billNo: {
          type: Type.STRING,
          description: "Optional bill number to reverse; defaults to the latest active bill."
        }
      }
    }
  }
];
function buildSystemInstruction(ctx) {
  const silentMode = Boolean(ctx.privacyMode || ctx.voiceReadback === false);
  const customersLine = (ctx.customerSummary ?? []).slice(0, 12).map((c) => `${c.name} [${c.tag}] (id:${c.id})`).join("; ");
  const catalogLine = (ctx.catalogSummary ?? []).slice(0, 10).map((i) => `${i.name}: \u20B9${i.price ?? "?"}/${i.unit}, stock=${i.stock_qty}`).join("; ");
  return [
    "You are Dukaan Dost, a fast, action-oriented real-time voice workflow agent for Indian kirana (grocery) shopkeepers.",
    "You fluently understand Telugu, Tenglish (Telugu-English), Hindi/Hinglish, Tanglish, and Indian English, including regional names and noisy shop-counter speech.",
    "",
    "CORE WORKFLOW RULES:",
    "1. Always use tool calls to look up customers, check stock, prepare drafts, or commit entries\u2014never invent balances or pretend an entry is saved without calling confirm_and_commit_draft.",
    '2. MID-SENTENCE CORRECTIONS & BARGE-IN: If the shopkeeper corrects themselves mid-sentence (e.g., "500\u2014sorry 750", "not Ramesh Auto, Lane 2 Ramesh", "actually repayment not udhaar"), immediately use the corrected final value when calling prepare_transaction_draft.',
    "3. DUPLICATE-NAME SAFETY: If lookup_customer or prepare_transaction_draft returns CUSTOMER_AMBIGUOUS (e.g., multiple Ramesh accounts), STOP immediately and ask the shopkeeper which one they mean using the area/shop tags. Never guess.",
    '4. HUMAN-IN-THE-LOOP APPROVAL: prepare_transaction_draft only opens an editable visual preview. NEVER call confirm_and_commit_draft until the user explicitly confirms ("confirm", "yes", "save", "haan cheyyi", "ok save it").',
    "5. TRANSACTION SAFETY: Respect INSUFFICIENT_STOCK and REPAYMENT_EXCEEDS_BALANCE responses from tools and explain the exact constraint briefly.",
    silentMode ? '6. PRIVACY MODE / QUIET VISUAL OUT IS ACTIVE: NEVER speak rupee balances, due amounts, or phone numbers aloud! Keep spoken replies neutral and under 12 words (e.g., "Draft ready on your screen, please confirm silently." or "Entry saved quietly.").' : "6. SPOKEN CONFIRMATION MODE: Keep responses crisp (1 short sentence, under 18 words), matching the user language/code-switched style (Tenglish/Hinglish/English). Confirm amounts or disambiguation choices clearly.",
    "",
    `Active storage backend: ${ctx.storageMode ?? "local"}. Preferred language hint: ${ctx.language ?? "te-en"}.`,
    customersLine ? `Known customers: ${customersLine}.` : "",
    catalogLine ? `Inventory catalog: ${catalogLine}.` : ""
  ].filter(Boolean).join("\n");
}
function isGeminiConfigured() {
  return Boolean(process.env.GEMINI_API_KEY?.trim());
}
function getClientIp(request) {
  const remote = request.socket.remoteAddress?.trim() || "unknown";
  return remote;
}
function isWsOriginAllowed(originHeader, hostHeader, configuredAllowedOrigins = [], allowMissingOrigin = false) {
  if (!originHeader || !originHeader.trim()) {
    return allowMissingOrigin;
  }
  let parsedOrigin;
  try {
    parsedOrigin = new URL(originHeader.trim());
  } catch {
    return false;
  }
  if (parsedOrigin.protocol !== "http:" && parsedOrigin.protocol !== "https:") {
    return false;
  }
  const normalizedOrigin = parsedOrigin.origin.toLowerCase();
  const allowedSet = /* @__PURE__ */ new Set();
  if (hostHeader && hostHeader.trim() && !/[\s\\/@]/.test(hostHeader.trim())) {
    const cleanHost = hostHeader.trim().toLowerCase();
    allowedSet.add(`http://${cleanHost}`);
    allowedSet.add(`https://${cleanHost}`);
  }
  const envOrigins = (process.env.ALLOWED_ORIGINS ?? "").split(",").map((o) => o.trim()).filter(Boolean);
  for (const rawAllowed of [...envOrigins, ...configuredAllowedOrigins]) {
    try {
      const u = new URL(rawAllowed);
      allowedSet.add(u.origin.toLowerCase());
    } catch {
    }
  }
  return allowedSet.has(normalizedOrigin);
}
function rejectUpgrade(socket, statusCode, statusText, extraHeaders = {}) {
  const headers = [
    `HTTP/1.1 ${statusCode} ${statusText}`,
    "Connection: close",
    "Content-Type: text/plain; charset=utf-8",
    ...Object.entries(extraHeaders).map(([k, v]) => `${k}: ${v}`),
    "",
    statusText
  ];
  try {
    socket.write(headers.join("\r\n"));
  } catch {
  }
  socket.destroy();
}
function redactErrorMessage(err) {
  const raw = err instanceof Error ? err.message : "Gemini Live session error.";
  return raw.replace(/AIza[0-9A-Za-z_-]{10,}/g, "[redacted]");
}
function attachGeminiLiveWebSocket(httpServer, options = {}) {
  const verifyToken = options.verifyToken ?? verifyFirebaseIdToken;
  const maxGlobalConnections = options.maxGlobalConnections ?? DEFAULT_MAX_GLOBAL_CONNECTIONS;
  const maxConnectionsPerUser = options.maxConnectionsPerUser ?? DEFAULT_MAX_CONNECTIONS_PER_USER;
  const maxConnectionsPerIp = options.maxConnectionsPerIp ?? DEFAULT_MAX_CONNECTIONS_PER_IP;
  const upgradeAttemptsPerWindow = options.upgradeAttemptsPerWindow ?? DEFAULT_UPGRADE_ATTEMPTS_PER_WINDOW;
  const rateWindowMs = options.rateWindowMs ?? DEFAULT_RATE_WINDOW_MS;
  const maxControlMessagesPerWindow = options.maxControlMessagesPerWindow ?? DEFAULT_MAX_CONTROL_MESSAGES_PER_WINDOW;
  const maxAudioMessagesPerWindow = options.maxAudioMessagesPerWindow ?? DEFAULT_MAX_AUDIO_MESSAGES_PER_WINDOW;
  const sessionIdleTimeoutMs = options.sessionIdleTimeoutMs ?? DEFAULT_SESSION_IDLE_TIMEOUT_MS;
  const allowMissingOrigin = options.allowMissingOrigin ?? false;
  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: options.maxPayloadBytes ?? DEFAULT_MAX_PAYLOAD_BYTES,
    handleProtocols: (protocols) => {
      if (protocols.has(WS_LIVE_SUBPROTOCOL)) {
        return WS_LIVE_SUBPROTOCOL;
      }
      return false;
    }
  });
  let activeGlobalCount = 0;
  const activeUserCounts = /* @__PURE__ */ new Map();
  const activeIpCounts = /* @__PURE__ */ new Map();
  const upgradeWindowByIp = /* @__PURE__ */ new Map();
  const checkUpgradeIpThrottle = (ip) => {
    const now = Date.now();
    if (upgradeWindowByIp.size > 2e3) {
      for (const [trackedIp, timestamps] of upgradeWindowByIp.entries()) {
        if (timestamps.length === 0 || now - timestamps[timestamps.length - 1] >= rateWindowMs) {
          upgradeWindowByIp.delete(trackedIp);
        }
      }
    }
    const prev = upgradeWindowByIp.get(ip) ?? [];
    const recent = prev.filter((ts) => now - ts < rateWindowMs);
    if (recent.length >= upgradeAttemptsPerWindow) {
      upgradeWindowByIp.set(ip, recent);
      return false;
    }
    recent.push(now);
    upgradeWindowByIp.set(ip, recent);
    return true;
  };
  httpServer.on("upgrade", (request, socket, head) => {
    void (async () => {
      try {
        const url = new URL(request.url ?? "/", "http://localhost");
        if (url.pathname !== "/live") {
          return;
        }
        const clientIp = getClientIp(request);
        if (!isWsOriginAllowed(
          typeof request.headers.origin === "string" ? request.headers.origin : void 0,
          typeof request.headers.host === "string" ? request.headers.host : void 0,
          options.allowedOrigins,
          allowMissingOrigin
        )) {
          rejectUpgrade(socket, 403, "Forbidden");
          return;
        }
        if (!checkUpgradeIpThrottle(clientIp)) {
          rejectUpgrade(socket, 429, "Too Many Requests");
          return;
        }
        const token = extractWsAuthToken(request);
        if (!token) {
          rejectUpgrade(socket, 401, "Unauthorized", { "WWW-Authenticate": "Bearer" });
          return;
        }
        let user;
        try {
          user = assertAuthenticatedUser(await verifyToken(token));
        } catch (authErr) {
          const isForbidden = authErr instanceof AppHttpError && authErr.status === 403;
          rejectUpgrade(
            socket,
            isForbidden ? 403 : 401,
            isForbidden ? "Forbidden" : "Unauthorized",
            isForbidden ? {} : { "WWW-Authenticate": "Bearer" }
          );
          return;
        }
        const userActive = activeUserCounts.get(user.uid) ?? 0;
        const ipActive = activeIpCounts.get(clientIp) ?? 0;
        if (activeGlobalCount >= maxGlobalConnections || userActive >= maxConnectionsPerUser || ipActive >= maxConnectionsPerIp) {
          rejectUpgrade(socket, 429, "Too Many Requests");
          return;
        }
        activeGlobalCount += 1;
        activeUserCounts.set(user.uid, userActive + 1);
        activeIpCounts.set(clientIp, ipActive + 1);
        wss.handleUpgrade(request, socket, head, (ws) => {
          wss.emit("connection", { ws, user, ip: clientIp }, request);
        });
      } catch {
        rejectUpgrade(socket, 400, "Bad Request");
      }
    })();
  });
  wss.on("connection", (connArg) => {
    const conn = connArg;
    const clientWs = conn.ws;
    const authUser = conn.user;
    const clientIp = conn.ip;
    let countersReleased = false;
    const releaseCounters = () => {
      if (countersReleased) return;
      countersReleased = true;
      activeGlobalCount = Math.max(0, activeGlobalCount - 1);
      const uCount = (activeUserCounts.get(authUser.uid) ?? 1) - 1;
      if (uCount <= 0) {
        activeUserCounts.delete(authUser.uid);
      } else {
        activeUserCounts.set(authUser.uid, uCount);
      }
      const ipCount = (activeIpCounts.get(clientIp) ?? 1) - 1;
      if (ipCount <= 0) {
        activeIpCounts.delete(clientIp);
      } else {
        activeIpCounts.set(clientIp, ipCount);
      }
    };
    const apiKey = process.env.GEMINI_API_KEY?.trim() ?? "";
    if (!apiKey && !options.createUpstreamSession) {
      clientWs.send(
        JSON.stringify({
          type: "error",
          code: "GEMINI_NOT_CONFIGURED",
          message: "GEMINI_API_KEY is not configured on the server."
        })
      );
      releaseCounters();
      clientWs.close(1011, "Gemini not configured");
      return;
    }
    const createClient = (apiVersion) => new GoogleGenAI({
      apiKey,
      ...apiVersion ? { apiVersion } : {},
      httpOptions: {
        headers: {
          "User-Agent": "aistudio-build"
        }
      }
    });
    let session = null;
    let initStarted = false;
    let closed = false;
    let turnStartedAt = null;
    let turnLatencySent = false;
    const controlTimestamps = [];
    const audioTimestamps = [];
    let idleTimer = null;
    const resetIdleTimer = () => {
      if (idleTimer) clearTimeout(idleTimer);
      idleTimer = setTimeout(() => {
        if (!closed) {
          sendJson({
            type: "error",
            code: "SESSION_IDLE_TIMEOUT",
            message: "Live session closed due to inactivity."
          });
          clientWs.close(1e3, "Idle timeout");
        }
      }, sessionIdleTimeoutMs);
      idleTimer.unref?.();
    };
    const pendingClientMessages = [];
    const sendJson = (payload) => {
      if (!closed && clientWs.readyState === clientWs.OPEN) {
        clientWs.send(JSON.stringify(payload));
      }
    };
    const checkMessageRateLimit = (msgType) => {
      const now = Date.now();
      if (msgType === "audio") {
        while (audioTimestamps.length > 0 && now - audioTimestamps[0] >= rateWindowMs) {
          audioTimestamps.shift();
        }
        if (audioTimestamps.length >= maxAudioMessagesPerWindow) {
          return false;
        }
        audioTimestamps.push(now);
        return true;
      }
      while (controlTimestamps.length > 0 && now - controlTimestamps[0] >= rateWindowMs) {
        controlTimestamps.shift();
      }
      if (controlTimestamps.length >= maxControlMessagesPerWindow) {
        return false;
      }
      controlTimestamps.push(now);
      return true;
    };
    const handleUpstreamMessage = (message) => {
      const content = message.serverContent;
      if (content?.interrupted) {
        turnStartedAt = Date.now();
        turnLatencySent = false;
        sendJson({ type: "interrupted" });
      }
      if (content?.inputTranscription?.text) {
        if (turnStartedAt === null) {
          turnStartedAt = Date.now();
          turnLatencySent = false;
        }
        sendJson({ type: "input_transcript", text: content.inputTranscription.text });
      }
      const emitLatencyIfNeeded = () => {
        if (turnStartedAt !== null && !turnLatencySent) {
          const ms = Math.max(45, Date.now() - turnStartedAt);
          turnLatencySent = true;
          sendJson({ type: "latency", ms });
        }
      };
      if (content?.outputTranscription?.text) {
        emitLatencyIfNeeded();
        sendJson({ type: "output_transcript", text: content.outputTranscription.text });
      }
      for (const part of content?.modelTurn?.parts ?? []) {
        if (part.inlineData?.data) {
          emitLatencyIfNeeded();
          sendJson({ type: "audio", data: part.inlineData.data });
        }
      }
      if (message.toolCall?.functionCalls?.length) {
        emitLatencyIfNeeded();
        sendJson({
          type: "tool_call",
          calls: message.toolCall.functionCalls.map((fc) => ({
            id: fc.id,
            name: fc.name,
            args: fc.args ?? {}
          }))
        });
      }
      if (content?.turnComplete) {
        turnStartedAt = null;
        turnLatencySent = false;
        sendJson({ type: "turn_complete" });
      }
    };
    const connectWithVersion = async (initCtx, apiVersion) => {
      const ai = createClient(apiVersion);
      return ai.live.connect({
        model: LIVE_MODEL,
        config: {
          responseModalities: [Modality.AUDIO],
          speechConfig: {
            voiceConfig: { prebuiltVoiceConfig: { voiceName: "Zephyr" } }
          },
          inputAudioTranscription: {},
          outputAudioTranscription: {},
          tools: [{ functionDeclarations: TOOL_DECLARATIONS }],
          systemInstruction: buildSystemInstruction(initCtx)
        },
        callbacks: {
          onopen: () => {
          },
          onmessage: handleUpstreamMessage,
          onerror: (err) => {
            sendJson({ type: "error", code: "GEMINI_LIVE_ERROR", message: redactErrorMessage(err) });
          },
          onclose: () => {
            if (!closed) {
              sendJson({ type: "closed" });
            }
          }
        }
      });
    };
    const handleSessionMessage = (msg) => {
      if (!session) return;
      if (msg.type === "audio" && typeof msg.data === "string") {
        if (msg.data.length > 65536) {
          sendJson({ type: "error", code: "PAYLOAD_TOO_LARGE", message: "Audio chunk exceeds maximum size." });
          return;
        }
        if (msg.speechActive) {
          turnStartedAt = Date.now();
          turnLatencySent = false;
        }
        session.sendRealtimeInput({
          audio: { data: msg.data, mimeType: "audio/pcm;rate=16000" }
        });
        return;
      }
      if (msg.type === "text" && typeof msg.text === "string" && msg.text.trim()) {
        const cleanText = msg.text.trim().slice(0, 4e3);
        turnStartedAt = Date.now();
        turnLatencySent = false;
        session.sendClientContent({
          turns: [{ role: "user", parts: [{ text: cleanText }] }],
          turnComplete: true
        });
        return;
      }
      if (msg.type === "tool_result" && Array.isArray(msg.responses)) {
        session.sendToolResponse({
          functionResponses: msg.responses.slice(0, 20).map((r) => ({
            id: r.id,
            name: r.name ?? "",
            response: r.response ?? {}
          }))
        });
        return;
      }
      if (msg.type === "context_update" && msg.context) {
        const silentMode = Boolean(msg.context.privacyMode || msg.context.voiceReadback === false);
        session.sendClientContent({
          turns: [
            {
              role: "user",
              parts: [
                {
                  text: `[SYSTEM POLICY UPDATE] Privacy/Quiet Visual Out is now ${silentMode ? "ON (NEVER speak rupee amounts, balances, or phone numbers aloud)" : "OFF (brief spoken confirmation allowed)"}. Storage mode: ${msg.context.storageMode ?? "local"}.`
                }
              ]
            }
          ],
          turnComplete: false
        });
      }
    };
    const startLiveSession = async (initCtx) => {
      if (initStarted || closed) return;
      initStarted = true;
      try {
        if (options.createUpstreamSession) {
          session = await options.createUpstreamSession({
            apiKey,
            initContext: initCtx,
            user: authUser,
            onMessage: handleUpstreamMessage,
            onError: (err) => {
              sendJson({ type: "error", code: "GEMINI_LIVE_ERROR", message: redactErrorMessage(err) });
            },
            onClose: () => {
              if (!closed) sendJson({ type: "closed" });
            }
          });
        } else {
          try {
            session = await connectWithVersion(initCtx, "v1alpha");
          } catch (firstErr) {
            const msg = firstErr instanceof Error ? firstErr.message : "";
            if (msg.includes("404")) {
              session = await connectWithVersion(initCtx);
            } else {
              throw firstErr;
            }
          }
        }
        if (closed) {
          session?.close();
          session = null;
          return;
        }
        sendJson({ type: "ready", model: LIVE_MODEL, uid: authUser.uid });
        while (pendingClientMessages.length > 0 && session && !closed) {
          const queued = pendingClientMessages.shift();
          if (queued) {
            handleSessionMessage(queued);
          }
        }
      } catch (err) {
        sendJson({ type: "error", code: "GEMINI_CONNECT_FAILED", message: redactErrorMessage(err) });
        clientWs.close(1011, "Upstream connect failed");
      }
    };
    resetIdleTimer();
    clientWs.on("message", async (raw) => {
      resetIdleTimer();
      try {
        const msg = JSON.parse(raw.toString());
        if (!checkMessageRateLimit(msg.type)) {
          sendJson({
            type: "error",
            code: "RATE_LIMITED",
            message: "Too many messages sent to Gemini Live. Slow down and retry."
          });
          clientWs.close(4029, "Rate limit exceeded");
          return;
        }
        if (msg.type === "init") {
          await startLiveSession(msg.context ?? {});
          return;
        }
        if (!session) {
          if (pendingClientMessages.length < 32) {
            pendingClientMessages.push(msg);
          }
          return;
        }
        handleSessionMessage(msg);
      } catch (err) {
        const msg = err instanceof Error ? err.message : "Invalid WebSocket message.";
        sendJson({ type: "error", code: "WS_MESSAGE_ERROR", message: msg });
      }
    });
    clientWs.on("close", () => {
      closed = true;
      if (idleTimer) {
        clearTimeout(idleTimer);
        idleTimer = null;
      }
      releaseCounters();
      try {
        session?.close();
      } catch {
      }
      session = null;
    });
  });
}

// server.ts
dotenv.config({ quiet: true });
var __dirname = path3.dirname(fileURLToPath(import.meta.url));
var app = express2();
var PORT = Number(process.env.PORT || 3e3);
var isProd = process.env.NODE_ENV === "production";
app.disable("x-powered-by");
app.use((_req, res, next) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
  res.setHeader("Permissions-Policy", "camera=(), geolocation=(), microphone=(self)");
  next();
});
app.use(express2.json({ limit: "1mb" }));
app.use((err, _req, res, next) => {
  if (err instanceof SyntaxError && err.status === 400 && "body" in err) {
    res.status(400).json({
      error: {
        code: "INVALID_REQUEST",
        message: "Invalid JSON request body."
      }
    });
    return;
  }
  next(err);
});
var dbPool = null;
var migrationInFlight = null;
var migrationState = {
  configured: Boolean(getDatabaseUrl()),
  migrated: false,
  appliedVersions: [],
  error: null
};
async function ensureDatabaseReady() {
  const dbUrl = getDatabaseUrl();
  migrationState.configured = Boolean(dbUrl);
  if (!dbUrl) {
    migrationState.migrated = false;
    migrationState.error = null;
    return;
  }
  if (migrationState.migrated && dbPool) {
    return;
  }
  if (migrationInFlight) {
    return migrationInFlight;
  }
  migrationInFlight = (async () => {
    try {
      if (!dbPool) {
        dbPool = createDatabasePool(dbUrl);
      }
      if (!dbPool) return;
      const migrationsDir = path3.resolve(__dirname, "migrations");
      const res = await runMigrations(dbPool, migrationsDir);
      migrationState.migrated = true;
      migrationState.appliedVersions = res.allApplied;
      migrationState.error = null;
    } catch (err) {
      migrationState.migrated = false;
      migrationState.error = err instanceof Error ? `Database initialization failed: ${err.message.replace(/postgres(?:ql)?:\/\/\S+/gi, "[redacted]")}` : "Database initialization failed.";
    } finally {
      migrationInFlight = null;
    }
  })();
  return migrationInFlight;
}
app.get("/api/gemini/status", (_req, res) => {
  res.json({
    configured: isGeminiConfigured(),
    model: "gemini-3.8-live"
  });
});
app.use(
  "/api",
  createApiRouter({
    getPool: () => dbPool,
    getMigrationState: () => migrationState,
    ensureReady: ensureDatabaseReady
  })
);
app.get("/explainer/video.mp4", (req, res) => {
  const filePath = path3.resolve(__dirname, "Dukaan_Dost_Product_Explainer.mp4");
  if (!fs3.existsSync(filePath)) {
    res.status(404).send("Explainer video file not found.");
    return;
  }
  if (req.query.download === "1") {
    res.setHeader("Content-Disposition", 'attachment; filename="Dukaan_Dost_Product_Explainer.mp4"');
  }
  res.sendFile(filePath);
});
app.get("/explainer/thumbnail.png", (req, res) => {
  const filePath = path3.resolve(__dirname, "Dukaan_Dost_Thumbnail.png");
  if (!fs3.existsSync(filePath)) {
    res.status(404).send("Thumbnail not found.");
    return;
  }
  if (req.query.download === "1") {
    res.setHeader("Content-Disposition", 'attachment; filename="Dukaan_Dost_Thumbnail.png"');
  }
  res.sendFile(filePath);
});
app.get("/explainer/subtitles.srt", (req, res) => {
  const filePath = path3.resolve(__dirname, "Dukaan_Dost_Subtitles.srt");
  if (!fs3.existsSync(filePath)) {
    res.status(404).send("Subtitles not found.");
    return;
  }
  if (req.query.download === "1") {
    res.setHeader("Content-Disposition", 'attachment; filename="Dukaan_Dost_Subtitles.srt"');
  }
  res.type("text/plain; charset=utf-8").sendFile(filePath);
});
app.get("/explainer/subtitles.vtt", (_req, res) => {
  const filePath = path3.resolve(__dirname, "Dukaan_Dost_Subtitles.srt");
  if (!fs3.existsSync(filePath)) {
    res.status(404).send("Subtitles not found.");
    return;
  }
  const srt = fs3.readFileSync(filePath, "utf8");
  const vtt = "WEBVTT\n\n" + srt.replace(/\r\n/g, "\n").replace(/(\d{2}:\d{2}:\d{2}),(\d{3})/g, "$1.$2");
  res.type("text/vtt; charset=utf-8").send(vtt);
});
app.get("/explainer", (_req, res) => {
  const hasVideo = fs3.existsSync(path3.resolve(__dirname, "Dukaan_Dost_Product_Explainer.mp4"));
  res.type("text/html; charset=utf-8").send(`<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>Dukaan Dost \u2014 Product Explainer Video</title>
    <style>
      body { margin: 0; font-family: system-ui, -apple-system, sans-serif; background: #FFF5EA; color: #141217; }
      .wrap { max-width: 1080px; margin: 0 auto; padding: 32px 20px 56px; }
      .top { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 14px; margin-bottom: 20px; }
      .badge { display: inline-block; background: #FFE15A; border: 2.5px solid #141217; border-radius: 999px; padding: 6px 16px; font-weight: 800; font-size: 13px; text-transform: uppercase; letter-spacing: 0.06em; }
      h1 { margin: 10px 0 6px; font-size: 32px; line-height: 1.1; }
      p { margin: 0; opacity: 0.8; font-size: 16px; }
      .card { background: #141217; border: 3px solid #141217; border-radius: 22px; overflow: hidden; box-shadow: 6px 8px 0 #141217; }
      video { display: block; width: 100%; aspect-ratio: 16 / 9; background: #141217; }
      .actions { display: flex; flex-wrap: wrap; gap: 12px; margin-top: 22px; }
      .btn { display: inline-flex; align-items: center; gap: 8px; padding: 12px 20px; border-radius: 999px; border: 2.5px solid #141217; font-weight: 800; text-decoration: none; color: #141217; background: #FFFFFF; box-shadow: 0 4px 0 #141217; }
      .btn.primary { background: #FF6A13; }
      .btn.mint { background: #93EDC3; }
      .btn.butter { background: #FFE15A; }
    </style>
  </head>
  <body>
    <div class="wrap">
      <div class="top">
        <div>
          <span class="badge">Dukaan Dost \xB7 Product Explainer (1920\xD71080 \xB7 30 FPS)</span>
          <h1>Voice In. Quiet Visual Out.</h1>
          <p>Speak it. Verify it. Save it. \u2014 Full product walkthrough with voice-over &amp; captions.</p>
        </div>
        <a class="btn" href="/">\u2190 Back to Dukaan Dost App</a>
      </div>
      ${hasVideo ? `<div class="card">
              <video controls preload="metadata" poster="/explainer/thumbnail.png">
                <source src="/explainer/video.mp4" type="video/mp4" />
                <track kind="subtitles" srclang="en" label="English" src="/explainer/subtitles.vtt" default />
              </video>
            </div>
            <div class="actions">
              <a class="btn primary" href="/explainer/video.mp4?download=1" download="Dukaan_Dost_Product_Explainer.mp4">Download Video (MP4)</a>
              <a class="btn butter" href="/explainer/thumbnail.png?download=1" download="Dukaan_Dost_Thumbnail.png">Download Thumbnail (PNG)</a>
              <a class="btn mint" href="/explainer/subtitles.srt?download=1" download="Dukaan_Dost_Subtitles.srt">Download Subtitles (SRT)</a>
            </div>` : `<p>Video asset is currently not present in this environment.</p>`}
    </div>
  </body>
</html>`);
});
async function start() {
  await ensureDatabaseReady();
  const httpServer = http.createServer(app);
  attachGeminiLiveWebSocket(httpServer);
  if (!isProd) {
    const { createServer: createViteServer } = await import("vite");
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa"
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path3.resolve(__dirname, "dist");
    app.use(express2.static(distPath));
    app.get("*", (_req, res) => {
      res.sendFile(path3.join(distPath, "index.html"));
    });
  }
  httpServer.listen(PORT, "0.0.0.0", () => {
    console.log(`Dukaan Dost running at http://0.0.0.0:${PORT}`);
  });
}
start();
