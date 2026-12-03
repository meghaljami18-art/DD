import {
  GoogleGenAI,
  Modality,
  Type,
  type FunctionDeclaration,
  type LiveServerMessage,
} from '@google/genai';
import type http from 'node:http';
import type net from 'node:net';
import { WebSocketServer, type WebSocket } from 'ws';
import {
  assertAuthenticatedUser,
  extractWsAuthToken,
  verifyFirebaseIdToken,
  WS_LIVE_SUBPROTOCOL,
  type AuthenticatedUser,
  type TokenVerifier,
} from './auth';
import { AppHttpError } from './errors';

const LIVE_MODEL = 'gemini-3.8-live';
const DEFAULT_MAX_PAYLOAD_BYTES = 256 * 1024;
const DEFAULT_MAX_GLOBAL_CONNECTIONS = 50;
const DEFAULT_MAX_CONNECTIONS_PER_USER = 3;
const DEFAULT_MAX_CONNECTIONS_PER_IP = 5;
const DEFAULT_UPGRADE_ATTEMPTS_PER_WINDOW = 25;
const DEFAULT_RATE_WINDOW_MS = 10_000;
const DEFAULT_MAX_CONTROL_MESSAGES_PER_WINDOW = 30;
const DEFAULT_MAX_AUDIO_MESSAGES_PER_WINDOW = 120;
const DEFAULT_SESSION_IDLE_TIMEOUT_MS = 10 * 60 * 1000;

interface LiveInitContext {
  storageMode?: string;
  language?: 'te-en' | 'te' | 'en';
  privacyMode?: boolean;
  voiceReadback?: boolean;
  customerSummary?: Array<{ id: string; name: string; tag: string; balance: number }>;
  catalogSummary?: Array<{ name: string; unit: string; price: string | null; stock_qty: string }>;
}

export interface GeminiLiveSessionLike {
  sendRealtimeInput: (input: { audio: { data: string; mimeType: string } }) => void;
  sendClientContent: (input: {
    turns: Array<{ role: string; parts: Array<{ text: string }> }>;
    turnComplete: boolean;
  }) => void;
  sendToolResponse: (input: {
    functionResponses: Array<{ id?: string; name: string; response: Record<string, unknown> }>;
  }) => void;
  close: () => void;
}

export interface GeminiLiveWsOptions {
  verifyToken?: TokenVerifier;
  allowedOrigins?: string[];
  allowMissingOrigin?: boolean;
  maxPayloadBytes?: number;
  maxGlobalConnections?: number;
  maxConnectionsPerUser?: number;
  maxConnectionsPerIp?: number;
  upgradeAttemptsPerWindow?: number;
  rateWindowMs?: number;
  maxControlMessagesPerWindow?: number;
  maxAudioMessagesPerWindow?: number;
  sessionIdleTimeoutMs?: number;
  createUpstreamSession?: (params: {
    apiKey: string;
    initContext: LiveInitContext;
    user: AuthenticatedUser;
    onMessage: (message: LiveServerMessage) => void;
    onError: (err: unknown) => void;
    onClose: () => void;
  }) => Promise<GeminiLiveSessionLike>;
}

const TOOL_DECLARATIONS: FunctionDeclaration[] = [
  {
    name: 'lookup_customer',
    description:
      'Search kirana customers by spoken name, nickname, or optional lane/shop area tag. Always call this before creating a transaction if customer identity is not yet confirmed.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        query: {
          type: Type.STRING,
          description: 'Customer name or nickname spoken by the shopkeeper, e.g., "Ramesh", "Lakshmi", "Suresh".',
        },
        areaTag: {
          type: Type.STRING,
          description: 'Optional lane, street, or shop tag if spoken, e.g., "Lane 2", "Main Road", "Auto".',
        },
        rawTranscript: {
          type: Type.STRING,
          description: 'The spoken phrase.',
        },
      },
      required: ['query'],
    },
  },
  {
    name: 'check_inventory',
    description:
      'Check stock quantity, unit price, and availability for a kirana grocery item (supports Telugu, Tenglish, Hindi, and English names like rice, biyyam, paalu, milk, oil, nune, sugar, dal).',
    parameters: {
      type: Type.OBJECT,
      properties: {
        query: {
          type: Type.STRING,
          description: 'Item name or alias, e.g. "biyyam", "rice", "paalu", "oil".',
        },
      },
      required: ['query'],
    },
  },
  {
    name: 'get_customer_balance',
    description:
      'Display a customer balance and recent activity quietly on screen (read-only). Never writes to the ledger.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        customerId: { type: Type.STRING, description: 'Resolved customer ID if known.' },
        customerQuery: { type: Type.STRING, description: 'Customer name if ID is not yet resolved.' },
        areaTag: { type: Type.STRING, description: 'Optional lane/area tag to resolve duplicates.' },
        rawTranscript: { type: Type.STRING, description: 'Spoken balance request.' },
      },
    },
  },
  {
    name: 'prepare_transaction_draft',
    description:
      'Prepare an editable human-in-the-loop confirmation preview for ADD_UDHAAR, REPAYMENT, or itemized SALE bill. Validates duplicate names, stock limits, and repayment bounds without writing to the database.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        intent: {
          type: Type.STRING,
          description: 'One of ADD_UDHAAR, REPAYMENT, or SALE.',
        },
        customerId: { type: Type.STRING, description: 'Resolved customer ID if already known.' },
        customerQuery: { type: Type.STRING, description: 'Customer name if ID is not yet provided.' },
        areaTag: { type: Type.STRING, description: 'Optional lane/area tag.' },
        amount: {
          type: Type.NUMBER,
          description: 'Total rupee amount for ADD_UDHAAR or REPAYMENT (reflecting any mid-sentence corrections).',
        },
        paymentMode: {
          type: Type.STRING,
          description: 'udhaar, cash, upi, or mixed.',
        },
        paidAmount: {
          type: Type.STRING,
          description: 'Amount paid immediately when paymentMode is mixed.',
        },
        note: { type: Type.STRING, description: 'Short item or payment note.' },
        rawTranscript: { type: Type.STRING, description: 'Full user instruction.' },
        items: {
          type: Type.ARRAY,
          description: 'Optional itemized grocery lines for SALE bills.',
          items: {
            type: Type.OBJECT,
            properties: {
              itemName: { type: Type.STRING },
              qty: { type: Type.STRING },
            },
            required: ['itemName', 'qty'],
          },
        },
      },
      required: ['intent'],
    },
  },
  {
    name: 'select_ambiguous_customer',
    description:
      'Resolve a duplicate-name prompt after the shopkeeper clarifies which customer (by lane, tag, or full name) they meant.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        customerId: { type: Type.STRING, description: 'Matching customer ID if known.' },
        areaTag: { type: Type.STRING, description: 'Lane, tag, or distinguishing keyword like "Dairy", "Auto", "Lane 2".' },
        amount: { type: Type.NUMBER, description: 'Rupee amount if known.' },
        note: { type: Type.STRING, description: 'Optional note.' },
      },
    },
  },
  {
    name: 'create_customer_account',
    description:
      'Create a new customer account in the khata after lookup_customer returned CUSTOMER_NOT_FOUND and the shopkeeper provides details.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        name: { type: Type.STRING, description: 'Customer full name.' },
        tag: { type: Type.STRING, description: 'Street, lane, or shop tag.' },
        phone: { type: Type.STRING, description: 'Optional 10-digit phone number.' },
      },
      required: ['name'],
    },
  },
  {
    name: 'confirm_and_commit_draft',
    description:
      'Commit the currently previewed draft to the persistent ledger/database ONLY after the shopkeeper explicitly says confirm/yes/save/cheyyi/ok.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        confirmationPhrase: {
          type: Type.STRING,
          description: 'The spoken confirmation from the user.',
        },
      },
    },
  },
  {
    name: 'reverse_last_bill',
    description:
      'Undo or reverse an active committed bill (restores stock and reverses customer credit) when requested by the shopkeeper.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        billNo: {
          type: Type.STRING,
          description: 'Optional bill number to reverse; defaults to the latest active bill.',
        },
      },
    },
  },
];

function buildSystemInstruction(ctx: LiveInitContext): string {
  const silentMode = Boolean(ctx.privacyMode || ctx.voiceReadback === false);
  const customersLine = (ctx.customerSummary ?? [])
    .slice(0, 12)
    .map((c) => `${c.name} [${c.tag}] (id:${c.id})`)
    .join('; ');
  const catalogLine = (ctx.catalogSummary ?? [])
    .slice(0, 10)
    .map((i) => `${i.name}: ₹${i.price ?? '?'}/${i.unit}, stock=${i.stock_qty}`)
    .join('; ');

  return [
    'You are Dukaan Dost, a fast, action-oriented real-time voice workflow agent for Indian kirana (grocery) shopkeepers.',
    'You fluently understand Telugu, Tenglish (Telugu-English), Hindi/Hinglish, Tanglish, and Indian English, including regional names and noisy shop-counter speech.',
    '',
    'CORE WORKFLOW RULES:',
    '1. Always use tool calls to look up customers, check stock, prepare drafts, or commit entries—never invent balances or pretend an entry is saved without calling confirm_and_commit_draft.',
    '2. MID-SENTENCE CORRECTIONS & BARGE-IN: If the shopkeeper corrects themselves mid-sentence (e.g., "500—sorry 750", "not Ramesh Auto, Lane 2 Ramesh", "actually repayment not udhaar"), immediately use the corrected final value when calling prepare_transaction_draft.',
    '3. DUPLICATE-NAME SAFETY: If lookup_customer or prepare_transaction_draft returns CUSTOMER_AMBIGUOUS (e.g., multiple Ramesh accounts), STOP immediately and ask the shopkeeper which one they mean using the area/shop tags. Never guess.',
    '4. HUMAN-IN-THE-LOOP APPROVAL: prepare_transaction_draft only opens an editable visual preview. NEVER call confirm_and_commit_draft until the user explicitly confirms ("confirm", "yes", "save", "haan cheyyi", "ok save it").',
    '5. TRANSACTION SAFETY: Respect INSUFFICIENT_STOCK and REPAYMENT_EXCEEDS_BALANCE responses from tools and explain the exact constraint briefly.',
    silentMode
      ? '6. PRIVACY MODE / QUIET VISUAL OUT IS ACTIVE: NEVER speak rupee balances, due amounts, or phone numbers aloud! Keep spoken replies neutral and under 12 words (e.g., "Draft ready on your screen, please confirm silently." or "Entry saved quietly.").'
      : '6. SPOKEN CONFIRMATION MODE: Keep responses crisp (1 short sentence, under 18 words), matching the user language/code-switched style (Tenglish/Hinglish/English). Confirm amounts or disambiguation choices clearly.',
    '',
    `Active storage backend: ${ctx.storageMode ?? 'local'}. Preferred language hint: ${ctx.language ?? 'te-en'}.`,
    customersLine ? `Known customers: ${customersLine}.` : '',
    catalogLine ? `Inventory catalog: ${catalogLine}.` : '',
  ]
    .filter(Boolean)
    .join('\n');
}

export function isGeminiConfigured(): boolean {
  return Boolean(process.env.GEMINI_API_KEY?.trim());
}

function getClientIp(request: http.IncomingMessage): string {
  const remote = request.socket.remoteAddress?.trim() || 'unknown';
  return remote;
}

export function isWsOriginAllowed(
  originHeader: string | undefined,
  hostHeader: string | undefined,
  configuredAllowedOrigins: string[] = [],
  allowMissingOrigin = false,
): boolean {
  if (!originHeader || !originHeader.trim()) {
    return allowMissingOrigin;
  }

  let parsedOrigin: URL;
  try {
    parsedOrigin = new URL(originHeader.trim());
  } catch {
    return false;
  }

  if (parsedOrigin.protocol !== 'http:' && parsedOrigin.protocol !== 'https:') {
    return false;
  }

  const normalizedOrigin = parsedOrigin.origin.toLowerCase();
  const allowedSet = new Set<string>();

  if (hostHeader && hostHeader.trim() && !/[\s\\/@]/.test(hostHeader.trim())) {
    const cleanHost = hostHeader.trim().toLowerCase();
    allowedSet.add(`http://${cleanHost}`);
    allowedSet.add(`https://${cleanHost}`);
  }

  const envOrigins = (process.env.ALLOWED_ORIGINS ?? '')
    .split(',')
    .map((o) => o.trim())
    .filter(Boolean);

  for (const rawAllowed of [...envOrigins, ...configuredAllowedOrigins]) {
    try {
      const u = new URL(rawAllowed);
      allowedSet.add(u.origin.toLowerCase());
    } catch {
      // Ignore malformed configured origin entries
    }
  }

  return allowedSet.has(normalizedOrigin);
}

function rejectUpgrade(
  socket: net.Socket | { write: (d: string) => void; destroy: () => void },
  statusCode: number,
  statusText: string,
  extraHeaders: Record<string, string> = {},
): void {
  const headers = [
    `HTTP/1.1 ${statusCode} ${statusText}`,
    'Connection: close',
    'Content-Type: text/plain; charset=utf-8',
    ...Object.entries(extraHeaders).map(([k, v]) => `${k}: ${v}`),
    '',
    statusText,
  ];
  try {
    socket.write(headers.join('\r\n'));
  } catch {
    // ignore write failures on closing socket
  }
  socket.destroy();
}

function redactErrorMessage(err: unknown): string {
  const raw = err instanceof Error ? err.message : 'Gemini Live session error.';
  return raw.replace(/AIza[0-9A-Za-z_-]{10,}/g, '[redacted]');
}

interface AuthedLiveSocket {
  ws: WebSocket;
  user: AuthenticatedUser;
  ip: string;
}

export function attachGeminiLiveWebSocket(
  httpServer: http.Server,
  options: GeminiLiveWsOptions = {},
): void {
  const verifyToken = options.verifyToken ?? verifyFirebaseIdToken;
  const maxGlobalConnections = options.maxGlobalConnections ?? DEFAULT_MAX_GLOBAL_CONNECTIONS;
  const maxConnectionsPerUser = options.maxConnectionsPerUser ?? DEFAULT_MAX_CONNECTIONS_PER_USER;
  const maxConnectionsPerIp = options.maxConnectionsPerIp ?? DEFAULT_MAX_CONNECTIONS_PER_IP;
  const upgradeAttemptsPerWindow = options.upgradeAttemptsPerWindow ?? DEFAULT_UPGRADE_ATTEMPTS_PER_WINDOW;
  const rateWindowMs = options.rateWindowMs ?? DEFAULT_RATE_WINDOW_MS;
  const maxControlMessagesPerWindow =
    options.maxControlMessagesPerWindow ?? DEFAULT_MAX_CONTROL_MESSAGES_PER_WINDOW;
  const maxAudioMessagesPerWindow =
    options.maxAudioMessagesPerWindow ?? DEFAULT_MAX_AUDIO_MESSAGES_PER_WINDOW;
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
    },
  });

  let activeGlobalCount = 0;
  const activeUserCounts = new Map<string, number>();
  const activeIpCounts = new Map<string, number>();
  const upgradeWindowByIp = new Map<string, number[]>();

  const checkUpgradeIpThrottle = (ip: string): boolean => {
    const now = Date.now();
    if (upgradeWindowByIp.size > 2000) {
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

  httpServer.on('upgrade', (request, socket, head) => {
    void (async () => {
      try {
        const url = new URL(request.url ?? '/', 'http://localhost');
        if (url.pathname !== '/live') {
          return;
        }

        const clientIp = getClientIp(request);

        if (
          !isWsOriginAllowed(
            typeof request.headers.origin === 'string' ? request.headers.origin : undefined,
            typeof request.headers.host === 'string' ? request.headers.host : undefined,
            options.allowedOrigins,
            allowMissingOrigin,
          )
        ) {
          rejectUpgrade(socket, 403, 'Forbidden');
          return;
        }

        if (!checkUpgradeIpThrottle(clientIp)) {
          rejectUpgrade(socket, 429, 'Too Many Requests');
          return;
        }

        const token = extractWsAuthToken(request);
        if (!token) {
          rejectUpgrade(socket, 401, 'Unauthorized', { 'WWW-Authenticate': 'Bearer' });
          return;
        }

        let user: AuthenticatedUser;
        try {
          user = assertAuthenticatedUser(await verifyToken(token));
        } catch (authErr) {
          const isForbidden =
            authErr instanceof AppHttpError && authErr.status === 403;
          rejectUpgrade(
            socket,
            isForbidden ? 403 : 401,
            isForbidden ? 'Forbidden' : 'Unauthorized',
            isForbidden ? {} : { 'WWW-Authenticate': 'Bearer' },
          );
          return;
        }

        const userActive = activeUserCounts.get(user.uid) ?? 0;
        const ipActive = activeIpCounts.get(clientIp) ?? 0;
        if (
          activeGlobalCount >= maxGlobalConnections ||
          userActive >= maxConnectionsPerUser ||
          ipActive >= maxConnectionsPerIp
        ) {
          rejectUpgrade(socket, 429, 'Too Many Requests');
          return;
        }

        // Increment before async/sync upgrade completion to close concurrency races
        activeGlobalCount += 1;
        activeUserCounts.set(user.uid, userActive + 1);
        activeIpCounts.set(clientIp, ipActive + 1);

        wss.handleUpgrade(request, socket, head, (ws) => {
          wss.emit('connection', { ws, user, ip: clientIp } satisfies AuthedLiveSocket, request);
        });
      } catch {
        rejectUpgrade(socket, 400, 'Bad Request');
      }
    })();
  });

  wss.on('connection', (connArg: unknown) => {
    const conn = connArg as AuthedLiveSocket;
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

    const apiKey = process.env.GEMINI_API_KEY?.trim() ?? '';
    if (!apiKey && !options.createUpstreamSession) {
      clientWs.send(
        JSON.stringify({
          type: 'error',
          code: 'GEMINI_NOT_CONFIGURED',
          message: 'GEMINI_API_KEY is not configured on the server.',
        }),
      );
      releaseCounters();
      clientWs.close(1011, 'Gemini not configured');
      return;
    }

    const createClient = (apiVersion?: string) =>
      new GoogleGenAI({
        apiKey,
        ...(apiVersion ? { apiVersion } : {}),
        httpOptions: {
          headers: {
            'User-Agent': 'aistudio-build',
          },
        },
      });

    let session: GeminiLiveSessionLike | null = null;
    let initStarted = false;
    let closed = false;
    let turnStartedAt: number | null = null;
    let turnLatencySent = false;
    const controlTimestamps: number[] = [];
    const audioTimestamps: number[] = [];
    let idleTimer: NodeJS.Timeout | null = null;

    const resetIdleTimer = () => {
      if (idleTimer) clearTimeout(idleTimer);
      idleTimer = setTimeout(() => {
        if (!closed) {
          sendJson({
            type: 'error',
            code: 'SESSION_IDLE_TIMEOUT',
            message: 'Live session closed due to inactivity.',
          });
          clientWs.close(1000, 'Idle timeout');
        }
      }, sessionIdleTimeoutMs);
      idleTimer.unref?.();
    };

    const pendingClientMessages: Array<{
      type?: string;
      context?: LiveInitContext;
      data?: string;
      text?: string;
      speechActive?: boolean;
      responses?: Array<{ id?: string; name?: string; response?: Record<string, unknown> }>;
    }> = [];

    const sendJson = (payload: Record<string, unknown>) => {
      if (!closed && clientWs.readyState === clientWs.OPEN) {
        clientWs.send(JSON.stringify(payload));
      }
    };

    const checkMessageRateLimit = (msgType: string | undefined): boolean => {
      const now = Date.now();
      if (msgType === 'audio') {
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

    const handleUpstreamMessage = (message: LiveServerMessage) => {
      const content = message.serverContent;

      if (content?.interrupted) {
        turnStartedAt = Date.now();
        turnLatencySent = false;
        sendJson({ type: 'interrupted' });
      }

      if (content?.inputTranscription?.text) {
        if (turnStartedAt === null) {
          turnStartedAt = Date.now();
          turnLatencySent = false;
        }
        sendJson({ type: 'input_transcript', text: content.inputTranscription.text });
      }

      const emitLatencyIfNeeded = () => {
        if (turnStartedAt !== null && !turnLatencySent) {
          const ms = Math.max(45, Date.now() - turnStartedAt);
          turnLatencySent = true;
          sendJson({ type: 'latency', ms });
        }
      };

      if (content?.outputTranscription?.text) {
        emitLatencyIfNeeded();
        sendJson({ type: 'output_transcript', text: content.outputTranscription.text });
      }

      for (const part of content?.modelTurn?.parts ?? []) {
        if (part.inlineData?.data) {
          emitLatencyIfNeeded();
          sendJson({ type: 'audio', data: part.inlineData.data });
        }
      }

      if (message.toolCall?.functionCalls?.length) {
        emitLatencyIfNeeded();
        sendJson({
          type: 'tool_call',
          calls: message.toolCall.functionCalls.map((fc) => ({
            id: fc.id,
            name: fc.name,
            args: fc.args ?? {},
          })),
        });
      }

      if (content?.turnComplete) {
        turnStartedAt = null;
        turnLatencySent = false;
        sendJson({ type: 'turn_complete' });
      }
    };

    const connectWithVersion = async (initCtx: LiveInitContext, apiVersion?: string) => {
      const ai = createClient(apiVersion);
      return ai.live.connect({
        model: LIVE_MODEL,
        config: {
          responseModalities: [Modality.AUDIO],
          speechConfig: {
            voiceConfig: { prebuiltVoiceConfig: { voiceName: 'Zephyr' } },
          },
          inputAudioTranscription: {},
          outputAudioTranscription: {},
          tools: [{ functionDeclarations: TOOL_DECLARATIONS }],
          systemInstruction: buildSystemInstruction(initCtx),
        },
        callbacks: {
          onopen: () => {
            // Transport opened; wait until setupComplete resolves `connect()` before emitting `ready`.
          },
          onmessage: handleUpstreamMessage,
          onerror: (err: unknown) => {
            sendJson({ type: 'error', code: 'GEMINI_LIVE_ERROR', message: redactErrorMessage(err) });
          },
          onclose: () => {
            if (!closed) {
              sendJson({ type: 'closed' });
            }
          },
        },
      });
    };

    const handleSessionMessage = (msg: {
      type?: string;
      context?: LiveInitContext;
      data?: string;
      text?: string;
      speechActive?: boolean;
      responses?: Array<{ id?: string; name?: string; response?: Record<string, unknown> }>;
    }) => {
      if (!session) return;

      if (msg.type === 'audio' && typeof msg.data === 'string') {
        if (msg.data.length > 65_536) {
          sendJson({ type: 'error', code: 'PAYLOAD_TOO_LARGE', message: 'Audio chunk exceeds maximum size.' });
          return;
        }
        if (msg.speechActive) {
          turnStartedAt = Date.now();
          turnLatencySent = false;
        }
        session.sendRealtimeInput({
          audio: { data: msg.data, mimeType: 'audio/pcm;rate=16000' },
        });
        return;
      }

      if (msg.type === 'text' && typeof msg.text === 'string' && msg.text.trim()) {
        const cleanText = msg.text.trim().slice(0, 4000);
        turnStartedAt = Date.now();
        turnLatencySent = false;
        session.sendClientContent({
          turns: [{ role: 'user', parts: [{ text: cleanText }] }],
          turnComplete: true,
        });
        return;
      }

      if (msg.type === 'tool_result' && Array.isArray(msg.responses)) {
        session.sendToolResponse({
          functionResponses: msg.responses.slice(0, 20).map((r) => ({
            id: r.id,
            name: r.name ?? '',
            response: r.response ?? {},
          })),
        });
        return;
      }

      if (msg.type === 'context_update' && msg.context) {
        const silentMode = Boolean(msg.context.privacyMode || msg.context.voiceReadback === false);
        session.sendClientContent({
          turns: [
            {
              role: 'user',
              parts: [
                {
                  text: `[SYSTEM POLICY UPDATE] Privacy/Quiet Visual Out is now ${
                    silentMode
                      ? 'ON (NEVER speak rupee amounts, balances, or phone numbers aloud)'
                      : 'OFF (brief spoken confirmation allowed)'
                  }. Storage mode: ${msg.context.storageMode ?? 'local'}.`,
                },
              ],
            },
          ],
          turnComplete: false,
        });
      }
    };

    const startLiveSession = async (initCtx: LiveInitContext) => {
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
              sendJson({ type: 'error', code: 'GEMINI_LIVE_ERROR', message: redactErrorMessage(err) });
            },
            onClose: () => {
              if (!closed) sendJson({ type: 'closed' });
            },
          });
        } else {
          try {
            session = await connectWithVersion(initCtx, 'v1alpha');
          } catch (firstErr) {
            const msg = firstErr instanceof Error ? firstErr.message : '';
            if (msg.includes('404')) {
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
        sendJson({ type: 'ready', model: LIVE_MODEL, uid: authUser.uid });
        while (pendingClientMessages.length > 0 && session && !closed) {
          const queued = pendingClientMessages.shift();
          if (queued) {
            handleSessionMessage(queued);
          }
        }
      } catch (err) {
        sendJson({ type: 'error', code: 'GEMINI_CONNECT_FAILED', message: redactErrorMessage(err) });
        clientWs.close(1011, 'Upstream connect failed');
      }
    };

    resetIdleTimer();

    clientWs.on('message', async (raw) => {
      resetIdleTimer();
      try {
        const msg = JSON.parse(raw.toString()) as {
          type?: string;
          context?: LiveInitContext;
          data?: string;
          text?: string;
          speechActive?: boolean;
          responses?: Array<{ id?: string; name?: string; response?: Record<string, unknown> }>;
        };

        if (!checkMessageRateLimit(msg.type)) {
          sendJson({
            type: 'error',
            code: 'RATE_LIMITED',
            message: 'Too many messages sent to Gemini Live. Slow down and retry.',
          });
          clientWs.close(4029, 'Rate limit exceeded');
          return;
        }

        if (msg.type === 'init') {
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
        const msg = err instanceof Error ? err.message : 'Invalid WebSocket message.';
        sendJson({ type: 'error', code: 'WS_MESSAGE_ERROR', message: msg });
      }
    });

    clientWs.on('close', () => {
      closed = true;
      if (idleTimer) {
        clearTimeout(idleTimer);
        idleTimer = null;
      }
      releaseCounters();
      try {
        session?.close();
      } catch {
        // ignore close errors
      }
      session = null;
    });
  });
}
