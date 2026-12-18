import type { EventEnvelope } from '../webhooks';

/** Outcome of handling one event for one integration; written to IntegrationLog. */
export interface SyncResult {
  status: 'success' | 'skipped';
  detail: string;
}

/** A failure the job should not retry (bad credentials, invalid mapping). */
export class PermanentIntegrationError extends Error {}

/** A failure worth retrying later (rate limit, 5xx, network). */
export class RetryableIntegrationError extends Error {
  constructor(
    message: string,
    readonly retryAfterMs?: number,
  ) {
    super(message);
  }
}

export interface ProviderAdapter<Creds = unknown, Config = unknown> {
  id: string;
  /** Validate credentials against the provider and prepare it (e.g. custom fields). */
  connect(creds: Creds, config: Config): Promise<{ account: string }>;
  parseCredentials(input: unknown): Creds;
  parseConfig(input: unknown): Config;
  /** Whether an event is worth a job at all (saves queueing events that would be skipped). */
  wants(type: string, config: Config): boolean;
  handle(evt: EventEnvelope, creds: Creds, config: Config): Promise<SyncResult>;
}
