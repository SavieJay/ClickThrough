import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SMTPServer } from 'smtp-server';
import { SmtpMailer } from '../src/services/mailer';

const received: { from: string; to: string[]; data: string }[] = [];
const server = new SMTPServer({
  authOptional: true,
  disabledCommands: ['STARTTLS'],
  logger: false,
  onData(stream, session, done) {
    let data = '';
    stream.on('data', (c: Buffer) => (data += c.toString()));
    stream.on('end', () => {
      received.push({
        from: session.envelope.mailFrom ? session.envelope.mailFrom.address : '',
        to: session.envelope.rcptTo.map((r) => r.address),
        data,
      });
      done();
    });
  },
});

beforeAll(() => new Promise<void>((r) => server.listen(0, '127.0.0.1', r)));
afterAll(() => new Promise<void>((r) => server.close(() => r())));

describe('SMTP mailer', () => {
  it('delivers through an SMTP server', async () => {
    const port = (server.server.address() as AddressInfo).port;
    const mailer = new SmtpMailer(
      `smtp://127.0.0.1:${port}?ignoreTLS=true`,
      'ClickThrough <no-reply@example.test>',
    );
    await mailer.send({ to: 'pat@example.test', subject: 'Your trial ends soon', text: 'Hello' });
    expect(received).toHaveLength(1);
    expect(received[0]).toMatchObject({ from: 'no-reply@example.test', to: ['pat@example.test'] });
    expect(received[0]!.data).toContain('Subject: Your trial ends soon');
  });
});
