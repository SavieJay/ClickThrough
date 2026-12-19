import type { FastifyBaseLogger } from 'fastify';
import { createTransport, type Transporter } from 'nodemailer';
import { env } from '../lib/env';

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

/** Sends through any SMTP server (SES, Postmark, Mailgun, a relay…) given `SMTP_URL`. */
export class SmtpMailer implements Mailer {
  private readonly transport: Transporter;
  constructor(
    smtpUrl: string,
    private readonly from: string,
  ) {
    this.transport = createTransport(smtpUrl);
  }
  async send(msg: MailMessage): Promise<void> {
    await this.transport.sendMail({ from: this.from, ...msg });
  }
}

export function createMailer(log?: FastifyBaseLogger): Mailer {
  const e = env();
  if (e.MAIL_DRIVER === 'smtp') {
    if (!e.SMTP_URL)
      throw new Error('MAIL_DRIVER=smtp needs SMTP_URL (smtp[s]://user:pass@host:port)');
    return new SmtpMailer(e.SMTP_URL, e.MAIL_FROM);
  }
  return new ConsoleMailer(log);
}
