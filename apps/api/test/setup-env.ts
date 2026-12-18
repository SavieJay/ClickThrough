process.env.NODE_ENV = 'test';
process.env.DATABASE_URL =
  process.env.TEST_DATABASE_URL ??
  'postgresql://postgres:postgres@localhost:5432/clickthrough_test';
process.env.MASTER_KEY ??= Buffer.alloc(32, 7).toString('base64');
process.env.RATE_LIMIT_DISABLED = 'true';
process.env.LOG_LEVEL = 'silent';
process.env.STORAGE_DRIVER = 'local';
process.env.LOCAL_STORAGE_DIR = '.storage-test';
process.env.API_ORIGIN = 'http://localhost:4000';
process.env.QUEUE_PREFIX = 'ct-test';
process.env.EVENT_INGEST = 'inline';
