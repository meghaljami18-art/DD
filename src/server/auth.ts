import fs from 'node:fs';
import path from 'node:path';
import type http from 'node:http';
import type { NextFunction, Request, Response } from 'express';
import { getApp, getApps, initializeApp, type App } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { AppHttpError } from './errors';

const VALID_UID_REGEX = /^[a-zA-Z0-9_-]{1,128}$/;
export const WS_LIVE_SUBPROTOCOL = 'dukaan-live-v1';
export const WS_BEARER_SUBPROTOCOL_PREFIX = 'firebase-bearer.';

export interface AuthenticatedUser {
  uid: string;
  email: string | null;
  displayName: string | null;
  emailVerified: boolean;
}

export type TokenVerifier = (token: string) => Promise<AuthenticatedUser>;

export interface AuthenticatedRequest extends Request {
  authUser?: AuthenticatedUser;
}

let cachedProjectId: string | null | undefined;

export function getFirebaseProjectId(): string {
  if (cachedProjectId !== undefined && cachedProjectId !== null) {
    return cachedProjectId;
  }

  const envProjectId = process.env.FIREBASE_PROJECT_ID?.trim();
  if (envProjectId) {
    cachedProjectId = envProjectId;
    return cachedProjectId;
  }

  const configPath = path.resolve(process.cwd(), 'firebase-applet-config.json');
  if (!fs.existsSync(configPath)) {
    throw new AppHttpError(
      503,
      'UNAUTHENTICATED',
      'Firebase authentication configuration is missing on the server.',
    );
  }

  const raw = JSON.parse(fs.readFileSync(configPath, 'utf8')) as { projectId?: unknown };
  const projectId = typeof raw.projectId === 'string' ? raw.projectId.trim() : '';
  if (!projectId || projectId.startsWith('remixed-')) {
    throw new AppHttpError(
      503,
      'UNAUTHENTICATED',
      'Firebase projectId is not configured on the server.',
    );
  }

  cachedProjectId = projectId;
  return cachedProjectId;
}

function getFirebaseAdminApp(): App {
  if (getApps().length > 0) {
    return getApp();
  }
  return initializeApp({
    projectId: getFirebaseProjectId(),
  });
}

export async function verifyFirebaseIdToken(token: string): Promise<AuthenticatedUser> {
  const cleanToken = token.trim();
  if (!cleanToken || cleanToken.length > 8192) {
    throw new AppHttpError(401, 'INVALID_TOKEN', 'Authentication token is missing or malformed.');
  }

  let decoded;
  try {
    const auth = getAuth(getFirebaseAdminApp());
    // Note: verifyIdToken(token) verifies signature/iss/aud/exp locally using Google public keys (needs no IAM).
    decoded = await auth.verifyIdToken(cleanToken);
  } catch {
    throw new AppHttpError(401, 'INVALID_TOKEN', 'Invalid or expired authentication token.');
  }

  if (!decoded?.uid || !VALID_UID_REGEX.test(decoded.uid)) {
    throw new AppHttpError(401, 'INVALID_TOKEN', 'Authentication token contains an invalid user ID.');
  }

  if (decoded.email_verified !== true) {
    throw new AppHttpError(403, 'EMAIL_NOT_VERIFIED', 'Verified email address is required.');
  }

  return {
    uid: decoded.uid,
    email: typeof decoded.email === 'string' ? decoded.email.slice(0, 200) : null,
    displayName: typeof decoded.name === 'string' ? decoded.name.slice(0, 120) : null,
    emailVerified: true,
  };
}

export function extractBearerToken(authorizationHeader: string | undefined): string | null {
  if (!authorizationHeader || typeof authorizationHeader !== 'string') {
    return null;
  }
  const match = authorizationHeader.match(/^\s*Bearer\s+(\S+)\s*$/i);
  return match?.[1]?.trim() || null;
}

export function extractWsAuthToken(request: http.IncomingMessage): string | null {
  const headerToken = extractBearerToken(request.headers.authorization);
  if (headerToken) {
    return headerToken;
  }

  const rawProtocolHeader = request.headers['sec-websocket-protocol'];
  const headerStr = Array.isArray(rawProtocolHeader)
    ? rawProtocolHeader.join(',')
    : rawProtocolHeader ?? '';

  for (const part of headerStr.split(',')) {
    const trimmed = part.trim();
    if (trimmed.startsWith(WS_BEARER_SUBPROTOCOL_PREFIX)) {
      const token = trimmed.slice(WS_BEARER_SUBPROTOCOL_PREFIX.length).trim();
      if (token) return token;
    }
  }

  return null;
}

export function assertAuthenticatedUser(user: AuthenticatedUser | null | undefined): AuthenticatedUser {
  if (!user || !user.uid || !VALID_UID_REGEX.test(user.uid)) {
    throw new AppHttpError(401, 'UNAUTHENTICATED', 'Authentication is required.');
  }
  if (!user.emailVerified) {
    throw new AppHttpError(403, 'EMAIL_NOT_VERIFIED', 'Verified email address is required.');
  }
  return user;
}

export function createRequireAuthMiddleware(verifyToken: TokenVerifier = verifyFirebaseIdToken) {
  return async (req: AuthenticatedRequest, res: Response, next: NextFunction): Promise<void> => {
    try {
      const token = extractBearerToken(req.headers.authorization);
      if (!token) {
        throw new AppHttpError(
          401,
          'UNAUTHENTICATED',
          'Missing Authorization Bearer token.',
        );
      }

      const verified = await verifyToken(token);
      req.authUser = assertAuthenticatedUser(verified);
      next();
    } catch (err) {
      const mapped =
        err instanceof AppHttpError
          ? err
          : new AppHttpError(401, 'INVALID_TOKEN', 'Invalid or expired authentication token.');
      res.status(mapped.status).json({
        error: {
          code: mapped.code,
          message: mapped.message,
        },
      });
    }
  };
}
