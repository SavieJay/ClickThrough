import { describe, expect, it } from 'vitest';
import { loadEnv } from '../src/lib/env';

const base = {
  DATABASE_URL: 'postgresql://u:p@localhost:5432/db',
  REDIS_URL: 'redis://localhost:6379',
  WEB_ORIGIN: 'https://app.example.com',
  API_ORIGIN: 'https://api.example.com',
};

describe('production configuration', () => {
  it('refuses the published development master key', () => {
    expect(() =>
      loadEnv({
        ...base,
        NODE_ENV: 'production',
        MASTER_KEY: 'ZGV2LW9ubHktbWFzdGVyLWtleS0zMi1ieXRlcy0hISE=',
      }),
    ).toThrow(/development key cannot be used in production/);
    expect(
      loadEnv({
        ...base,
        NODE_ENV: 'development',
        MASTER_KEY: 'ZGV2LW9ubHktbWFzdGVyLWtleS0zMi1ieXRlcy0hISE=',
      }).NODE_ENV,
    ).toBe('development');
    expect(
      loadEnv({
        ...base,
        NODE_ENV: 'production',
        MASTER_KEY: Buffer.alloc(32, 7).toString('base64'),
      }).TRUST_PROXY_HOPS,
    ).toBe(1);
  });

  it('treats empty settings as unset', () => {
    const e = loadEnv({
      ...base,
      NODE_ENV: 'production',
      MASTER_KEY: Buffer.alloc(32, 7).toString('base64'),
      S3_ENDPOINT: '',
      SMTP_URL: '',
      BILLING_ENABLED: '',
      STORAGE_DRIVER: '',
    });
    expect(e.S3_ENDPOINT).toBeUndefined();
    expect(e.SMTP_URL).toBeUndefined();
    expect(e.BILLING_ENABLED).toBe(false);
    expect(e.STORAGE_DRIVER).toBe('local');
  });
});
