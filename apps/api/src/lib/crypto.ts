import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  randomBytes,
  scrypt as scryptCb,
  timingSafeEqual,
} from 'node:crypto';
import { promisify } from 'node:util';

const scrypt = promisify(scryptCb) as (
  password: string,
  salt: Buffer,
  keylen: number,
  options: { N: number; r: number; p: number; maxmem: number },
) => Promise<Buffer>;

// ── Passwords (scrypt, no native deps) ──────────────────────────────────────
const SCRYPT = { N: 2 ** 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const hash = await scrypt(password.normalize('NFKC'), salt, 64, SCRYPT);
  return `scrypt$${SCRYPT.N}$${SCRYPT.r}$${SCRYPT.p}$${salt.toString('base64')}$${hash.toString('base64')}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const parts = stored.split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
  const [, n, r, p, saltB64, hashB64] = parts as [string, string, string, string, string, string];
  const expected = Buffer.from(hashB64, 'base64');
  const actual = await scrypt(
    password.normalize('NFKC'),
    Buffer.from(saltB64, 'base64'),
    expected.length,
    {
      N: Number(n),
      r: Number(r),
      p: Number(p),
      maxmem: SCRYPT.maxmem,
    },
  );
  return timingSafeEqual(expected, actual);
}

// ── Tokens ─────────────────────────────────────────────────────────────────
export function randomToken(bytes = 32): string {
  return randomBytes(bytes).toString('base64url');
}

/** Tokens are stored as SHA-256 hashes so a DB leak doesn't leak live credentials. */
export function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

export function hmacSha256(secret: string, payload: string): string {
  return createHmac('sha256', secret).update(payload).digest('hex');
}

export function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}

// ── Envelope encryption ────────────────────────────────────────────────────
// Each value is encrypted with a fresh 256-bit data key (AES-256-GCM). The data
// key is itself encrypted with the master key. Format (all base64url, '.'-joined):
//   v1.<wrappedKeyIv>.<wrappedKey+tag>.<iv>.<ciphertext+tag>
// Rotating the master key only requires re-wrapping data keys.

function gcmEncrypt(key: Buffer, plaintext: Buffer): { iv: Buffer; data: Buffer } {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const data = Buffer.concat([cipher.update(plaintext), cipher.final(), cipher.getAuthTag()]);
  return { iv, data };
}

function gcmDecrypt(key: Buffer, iv: Buffer, data: Buffer): Buffer {
  const tag = data.subarray(data.length - 16);
  const body = data.subarray(0, data.length - 16);
  const decipher = createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(body), decipher.final()]);
}

export function encryptSecret(plaintext: string, masterKeyB64: string): string {
  const master = Buffer.from(masterKeyB64, 'base64');
  const dataKey = randomBytes(32);
  const wrapped = gcmEncrypt(master, dataKey);
  const enc = gcmEncrypt(dataKey, Buffer.from(plaintext, 'utf8'));
  return ['v1', wrapped.iv, wrapped.data, enc.iv, enc.data]
    .map((p) => (typeof p === 'string' ? p : p.toString('base64url')))
    .join('.');
}

export function decryptSecret(envelope: string, masterKeyB64: string): string {
  const parts = envelope.split('.');
  if (parts.length !== 5 || parts[0] !== 'v1') throw new Error('Unsupported envelope');
  const [, wIv, wData, iv, data] = parts.map((p, i) =>
    i === 0 ? p : Buffer.from(p, 'base64url'),
  ) as [string, Buffer, Buffer, Buffer, Buffer];
  const master = Buffer.from(masterKeyB64, 'base64');
  const dataKey = gcmDecrypt(master, wIv, wData);
  return gcmDecrypt(dataKey, iv, data).toString('utf8');
}

/** Short, URL-safe public id for videos (no ambiguous characters). */
export function publicId(length = 10): string {
  const alphabet = '23456789abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ';
  const bytes = randomBytes(length);
  let out = '';
  for (let i = 0; i < length; i++) out += alphabet[bytes[i]! % alphabet.length];
  return out;
}
