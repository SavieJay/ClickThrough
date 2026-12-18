import { describe, expect, it } from 'vitest';
import { decryptSecret, encryptSecret, hashPassword, verifyPassword } from '../src/lib/crypto';
import { ipAllowed } from '../src/lib/ip';
import { loadEnv } from '../src/lib/env';

const KEY = Buffer.alloc(32, 1).toString('base64');

describe('crypto', () => {
  it('round-trips envelope encryption and detects tampering', () => {
    const env1 = encryptSecret('hubspot-token', KEY);
    const env2 = encryptSecret('hubspot-token', KEY);
    expect(env1).not.toBe(env2);
    expect(decryptSecret(env1, KEY)).toBe('hubspot-token');
    const parts = env1.split('.');
    parts[4] = Buffer.from('tampered-data-here!!').toString('base64url');
    expect(() => decryptSecret(parts.join('.'), KEY)).toThrow();
    expect(() => decryptSecret(env1, Buffer.alloc(32, 2).toString('base64'))).toThrow();
  });

  it('hashes and verifies passwords', async () => {
    const h = await hashPassword('s3cret-passphrase');
    expect(await verifyPassword('s3cret-passphrase', h)).toBe(true);
    expect(await verifyPassword('wrong', h)).toBe(false);
  });

  it('matches IP allowlists', () => {
    expect(ipAllowed('10.1.2.3', [])).toBe(true);
    expect(ipAllowed('10.1.2.3', ['10.0.0.0/8'])).toBe(true);
    expect(ipAllowed('::ffff:10.1.2.3', ['10.0.0.0/8'])).toBe(true);
    expect(ipAllowed('11.1.2.3', ['10.0.0.0/8'])).toBe(false);
    expect(ipAllowed('192.168.1.5', ['192.168.1.5'])).toBe(true);
  });

  it('validates the environment', () => {
    expect(() => loadEnv({ DATABASE_URL: 'nope' } as NodeJS.ProcessEnv)).toThrow(/DATABASE_URL/);
    expect(() =>
      loadEnv({ DATABASE_URL: 'postgresql://x@y/z', MASTER_KEY: 'short' } as NodeJS.ProcessEnv),
    ).toThrow(/MASTER_KEY/);
  });
});
