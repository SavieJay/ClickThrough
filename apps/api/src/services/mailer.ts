import type { FastifyBaseLogger } from 'fastify';

export interface MailMessage {
  to: string;
  subject: string;
  text: string;
  html?: string;
}

export interface Mailer {
  send(msg: MailMessage): Promise<void>;
}

/** Logs emails instead of sending them. Used in dev/test; outbox is inspectable in tests. */
export class ConsoleMailer implements Mailer {
  readonly outbox: MailMessage[] = [];
  constructor(private readonly log?: FastifyBaseLogger) {}
  async send(msg: MailMessage): Promise<void> {
    this.outbox.push(msg);
    if (this.outbox.length > 100) this.outbox.shift();
    this.log?.info({ to: msg.to, subject: msg.subject }, `[mail] ${msg.subject}\n${msg.text}`);
  }
}
