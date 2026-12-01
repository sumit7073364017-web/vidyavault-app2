import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import { getConfig, setConfig } from './db.ts';

const OWNER_HASH_KEY = 'owner_passcode_hash';
const SESSION_TTL_MS = 12 * 60 * 60 * 1000;
const MEDIA_TICKET_TTL_MS = 2 * 60 * 60 * 1000;

const RUNTIME_SECRET =
  process.env.SESSION_SECRET && process.env.SESSION_SECRET.length >= 16
    ? process.env.SESSION_SECRET
    : crypto.randomBytes(32).toString('hex');

function hashPasscodeWithSalt(passcode: string, saltHex: string): string {
  const derived = crypto.scryptSync(passcode, saltHex, 64);
  return `${saltHex}:${derived.toString('hex')}`;
}

export function isPasscodeConfigured(): { configured: boolean; envLocked: boolean } {
  const envPasscode = (process.env.OWNER_PASSCODE || '').trim();
  if (envPasscode.length > 0) {
    return { configured: true, envLocked: true };
  }
  const storedHash = getConfig(OWNER_HASH_KEY);
  return { configured: Boolean(storedHash), envLocked: false };
}

export function setupInitialPasscode(passcode: string): boolean {
  const envPasscode = (process.env.OWNER_PASSCODE || '').trim();
  if (envPasscode.length > 0) {
    return false;
  }
  const existing = getConfig(OWNER_HASH_KEY);
  if (existing) {
    return false;
  }
  const salt = crypto.randomBytes(16).toString('hex');
  const hashed = hashPasscodeWithSalt(passcode, salt);
  setConfig(OWNER_HASH_KEY, hashed);
  return true;
}

export function verifyPasscode(passcode: string): boolean {
  const envPasscode = (process.env.OWNER_PASSCODE || '').trim();
  if (envPasscode.length > 0) {
    const a = crypto.createHash('sha256').update(passcode).digest();
    const b = crypto.createHash('sha256').update(envPasscode).digest();
    return crypto.timingSafeEqual(a, b);
  }
  const stored = getConfig(OWNER_HASH_KEY);
  if (!stored) return false;
  const parts = stored.split(':');
  if (parts.length !== 2) return false;
  const [saltHex, expectedHex] = parts;
  const computed = crypto.scryptSync(passcode, saltHex, 64);
  const expected = Buffer.from(expectedHex, 'hex');
  if (computed.length !== expected.length) return false;
  return crypto.timingSafeEqual(computed, expected);
}

function signPayload(payloadStr: string): string {
  return crypto.createHmac('sha256', RUNTIME_SECRET).update(payloadStr).digest('base64url');
}

export function issueSessionToken(): string {
  const exp = Date.now() + SESSION_TTL_MS;
  const nonce = crypto.randomBytes(8).toString('hex');
  const payload = Buffer.from(JSON.stringify({ role: 'owner', exp, nonce })).toString('base64url');
  const sig = signPayload(payload);
  return `${payload}.${sig}`;
}

export function verifySessionToken(token: string): boolean {
  const dotIdx = token.indexOf('.');
  if (dotIdx <= 0) return false;
  const payload = token.slice(0, dotIdx);
  const sig = token.slice(dotIdx + 1);
  const expectedSig = signPayload(payload);
  const sigBuf = Buffer.from(sig);
  const expBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return false;
  }
  try {
    const decoded = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as {
      role?: string;
      exp?: number;
    };
    return decoded.role === 'owner' && typeof decoded.exp === 'number' && decoded.exp > Date.now();
  } catch {
    return false;
  }
}

export function issueMediaTicket(fileId: number): string {
  const exp = Date.now() + MEDIA_TICKET_TTL_MS;
  const payload = Buffer.from(JSON.stringify({ fileId, exp })).toString('base64url');
  const sig = signPayload(`media:${payload}`);
  return `${payload}.${sig}`;
}

export function verifyMediaTicket(ticket: string, fileId: number): boolean {
  const dotIdx = ticket.indexOf('.');
  if (dotIdx <= 0) return false;
  const payload = ticket.slice(0, dotIdx);
  const sig = ticket.slice(dotIdx + 1);
  const expectedSig = signPayload(`media:${payload}`);
  const sigBuf = Buffer.from(sig);
  const expBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return false;
  }
  try {
    const decoded = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as {
      fileId?: number;
      exp?: number;
    };
    return (
      decoded.fileId === fileId &&
      typeof decoded.exp === 'number' &&
      decoded.exp > Date.now()
    );
  } catch {
    return false;
  }
}

export function requireAuth(req: Request, res: Response, next: NextFunction): void {
  const authHeader = req.headers.authorization || '';
  if (!authHeader.startsWith('Bearer ')) {
    res.status(401).json({ error: 'प्रवेश अस्वीकृत — कृपया अपना पासकोड दर्ज करें।' });
    return;
  }
  const token = authHeader.slice(7).trim();
  if (!verifySessionToken(token)) {
    res.status(401).json({ error: 'सेशन समाप्त हो गया है — कृपया फिर से अनलॉक करें।' });
    return;
  }
  next();
}
