const PASSCODE_HASH_KEY = 'vidyavault_passcode_hash';
const CONFIG_PREFIX = 'vidyavault_cfg_';
const memoryConfigFallback = new Map<string, string>();
let memoryPasscodeHash = '';

function toHex(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function fallbackHashHex(input: string): string {
  const bytes = new TextEncoder().encode(input);
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < bytes.length; i++) {
    h1 ^= bytes[i];
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= bytes[i] + i;
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  return `${(h1 >>> 0).toString(16).padStart(8, '0')}${(h2 >>> 0).toString(16).padStart(8, '0')}`;
}

async function sha256Hex(input: string): Promise<string> {
  if (typeof crypto !== 'undefined' && crypto.subtle) {
    const data = new TextEncoder().encode(input);
    const digest = await crypto.subtle.digest('SHA-256', data);
    return toHex(new Uint8Array(digest));
  }
  return fallbackHashHex(input);
}

function getRandomSaltHex(): string {
  const saltBytes = new Uint8Array(16);
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    crypto.getRandomValues(saltBytes);
  } else {
    for (let i = 0; i < saltBytes.length; i++) {
      saltBytes[i] = Math.floor(Math.random() * 256);
    }
  }
  return toHex(saltBytes);
}

function timingSafeEqualStr(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

function readStoredHash(): string {
  try {
    return localStorage.getItem(PASSCODE_HASH_KEY) || memoryPasscodeHash;
  } catch {
    return memoryPasscodeHash;
  }
}

function writeStoredHash(val: string): void {
  memoryPasscodeHash = val;
  try {
    localStorage.setItem(PASSCODE_HASH_KEY, val);
  } catch {
    // fallback to memory if localStorage is blocked by browser privacy settings
  }
}

export function isPasscodeConfigured(): boolean {
  return Boolean(readStoredHash());
}

export async function setupPasscode(passcode: string): Promise<void> {
  const trimmed = passcode.trim();
  if (trimmed.length < 4 || trimmed.length > 64) {
    throw new Error('पासकोड कम से कम 4 और अधिकतम 64 अक्षरों का होना चाहिए।');
  }
  if (isPasscodeConfigured()) {
    throw new Error('पासकोड पहले से सेट है। कृपया लॉगिन करें।');
  }
  const saltHex = getRandomSaltHex();
  const hashHex = await sha256Hex(`${saltHex}:${trimmed}`);
  writeStoredHash(`${saltHex}:${hashHex}`);
}

export async function verifyPasscode(passcode: string): Promise<boolean> {
  const stored = readStoredHash();
  if (!stored) return false;
  const parts = stored.split(':');
  if (parts.length !== 2) return false;
  const [saltHex, expectedHash] = parts;
  const actualHash = await sha256Hex(`${saltHex}:${passcode.trim()}`);
  return timingSafeEqualStr(actualHash, expectedHash);
}

export function getLocalConfig(key: string): string | null {
  try {
    return localStorage.getItem(`${CONFIG_PREFIX}${key}`) ?? memoryConfigFallback.get(key) ?? null;
  } catch {
    return memoryConfigFallback.get(key) ?? null;
  }
}

export function setLocalConfig(key: string, value: string): void {
  memoryConfigFallback.set(key, value);
  try {
    localStorage.setItem(`${CONFIG_PREFIX}${key}`, value);
  } catch {
    // ignore if restricted
  }
}

export function deleteLocalConfig(key: string): void {
  memoryConfigFallback.delete(key);
  try {
    localStorage.removeItem(`${CONFIG_PREFIX}${key}`);
  } catch {
    // ignore if restricted
  }
}
