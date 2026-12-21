import './enable-flags';
import { createServer, type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import supertest from 'supertest';
import Stripe from 'stripe';

/** A stand-in for the parts of the Stripe API that billing uses. */
interface Call {
  method: string;
  path: string;
  body: URLSearchParams;
  idempotencyKey?: string;
}
const calls: Call[] = [];
const subs = new Map<string, Record<string, unknown>>();
let customerSeq = 0;
const read = (req: IncomingMessage) =>
  new Promise<string>((r) => {
    let s = '';
    req.on('data', (c) => (s += c));
    req.on('end', () => r(s));
  });
const fake = createServer(async (req, res) => {
  const url = new URL(req.url!, 'http://x');
  const c: Call = {
    method: req.method!,
    path: url.pathname,
    body: new URLSearchParams(await read(req)),
    idempotencyKey: req.headers['idempotency-key'] as string | undefined,
  };
  calls.push(c);
  const send = (status: number, body: object) => {
    res.writeHead(status, { 'content-type': 'application/json', 'request-id': 'req_test' });
    res.end(JSON.stringify(body));
  };
  if (req.headers.authorization !== 'Bearer sk_test_fake')
    return send(401, { error: { type: 'invalid_request_error', message: 'Invalid API Key' } });
  if (c.path === '/v1/customers' && c.method === 'POST')
    return send(200, { id: `cus_${++customerSeq}`, object: 'customer' });
  if (c.path === '/v1/checkout/sessions')
    return send(200, {
      id: 'cs_1',
      object: 'checkout.session',
      url: 'https://checkout.stripe.test/cs_1',
    });
  if (c.path === '/v1/billing_portal/sessions')
    return send(200, {
      id: 'bps_1',
      object: 'billing_portal.session',
      url: 'https://billing.stripe.test/p/1',
    });
  if (c.path === '/v1/billing/meter_events') return send(200, { object: 'billing.meter_event' });
  const m = /^\/v1\/subscriptions\/(\w+)$/.exec(c.path);
  if (m && subs.has(m[1]!)) return send(200, subs.get(m[1]!)!);
  send(404, {
    error: { type: 'invalid_request_error', message: `No route ${c.method} ${c.path}` },
  });
});
await new Promise<void>((r) => fake.listen(0, '127.0.0.1', r));
Object.assign(process.env, {
  STRIPE_SECRET_KEY: 'sk_test_fake',
  STRIPE_WEBHOOK_SECRET: 'whsec_test_secret',
  STRIPE_PRICE_STARTER: 'price_starter',
  STRIPE_PRICE_CORE: 'price_core',
  STRIPE_PRICE_PRO: 'price_pro',
  STRIPE_PRICE_OVERAGE: 'price_overage',
  STRIPE_API_BASE: `http://127.0.0.1:${(fake.address() as AddressInfo).port}`,
});

const { Client, makeApp, resetDb } = await import('./helpers');
const { prisma } = await import('../src/lib/db');
const B = await import('../src/services/billing');
const { ConsoleMailer } = await import('../src/services/mailer');

let app: FastifyInstance;
beforeAll(async () => {
  ({ app } = await makeApp());
});
afterAll(async () => {
  await app.close();
  fake.close();
});
beforeEach(async () => {
  calls.length = 0;
  subs.clear();
  await resetDb();
});

const signer = new Stripe('sk_test_fake');
function webhook(event: object) {
  const payload = JSON.stringify(event);
  const header = signer.webhooks.generateTestHeaderString({ payload, secret: 'whsec_test_secret' });
  return supertest(app.server)
    .post('/v1/billing/stripe/webhook')
    .set('content-type', 'application/json')
    .set('stripe-signature', header)
    .send(payload);
}
const now = () => Math.floor(Date.now() / 1000);
function stripeSub(id: string, status: string, price: string, extra: object = {}) {
  const sub = {
    id,
    object: 'subscription',
    status,
    customer: 'cus_1',
    cancel_at_period_end: false,
    trial_end: null,
    metadata: {},
    items: {
      object: 'list',
      data: [{ id: 'si_1', price: { id: price }, current_period_end: now() + 30 * 86400 }],
    },
    ...extra,
  };
  subs.set(id, sub);
  return sub;
}
let evtSeq = 0;
const event = (type: string, object: object) => ({
  id: `evt_${++evtSeq}_${Date.now()}`,
  object: 'event',
  type,
  data: { object },
});

describe('billing summary and checkout', () => {
  it('starts on a 14-day Pro trial and sends owners to Stripe Checkout', async () => {
    const c = await Client.signup(app, 'bill1@example.com');
    const s = (await c.get('/v1/billing').expect(200)).body;
    expect(s.provider).toBe('stripe');
    expect(s.plan.id).toBe('pro');
    expect(s.subscription).toMatchObject({
      status: 'trialing',
      trialDaysLeft: 14,
      hasBillingAccount: false,
    });
    expect(s.usage).toMatchObject({ videos: 0, seats: 1, viewerSessions: 0 });
    expect(s.plans.map((p: { id: string }) => p.id)).toEqual([
      'starter',
      'core',
      'pro',
      'enterprise',
    ]);

    await c.post('/v1/billing/checkout', { planId: 'enterprise' }).expect(400);
    const r = (await c.post('/v1/billing/checkout', { planId: 'core' }).expect(200)).body;
    expect(r).toEqual({ url: 'https://checkout.stripe.test/cs_1', applied: false });
    const customer = calls.find((x) => x.path === '/v1/customers')!;
    expect(customer.body.get('email')).toBe('bill1@example.com');
    expect(customer.body.get('metadata[workspaceId]')).toBe(c.workspaceId);
    expect(customer.idempotencyKey).toBe(`customer-${c.workspaceId}`);
    const cs = calls.find((x) => x.path === '/v1/checkout/sessions')!.body;
    expect(cs.get('mode')).toBe('subscription');
    expect(cs.get('customer')).toBe('cus_1');
    expect(cs.get('client_reference_id')).toBe(c.workspaceId);
    expect(cs.get('line_items[0][price]')).toBe('price_core');
    expect(cs.get('line_items[1][price]')).toBe('price_overage');
    expect(cs.get('line_items[1][quantity]')).toBeNull(); // metered: no quantity
    expect(Number(cs.get('subscription_data[trial_end]'))).toBeGreaterThan(now() + 13 * 86400);

    // The customer is created once.
    calls.length = 0;
    await c.post('/v1/billing/checkout', { planId: 'pro' }).expect(200);
    expect(calls.filter((x) => x.path === '/v1/customers')).toHaveLength(0);

    // Owners only; never API keys.
    const key = (await c.post('/v1/api-keys', { name: 'k', scopes: ['videos:write'] }).expect(201))
      .body.key;
    await supertest(app.server)
      .post('/v1/billing/checkout')
      .set('authorization', `Bearer ${key}`)
      .send({ planId: 'pro' })
      .expect(403);
  });
});

describe('Stripe webhooks', () => {
  it('verifies signatures, syncs the subscription and ignores duplicates', async () => {
    const c = await Client.signup(app, 'bill2@example.com');
    await c.post('/v1/billing/checkout', { planId: 'core' }).expect(200);

    await supertest(app.server)
      .post('/v1/billing/stripe/webhook')
      .set('content-type', 'application/json')
      .set('stripe-signature', 't=1,v1=bad')
      .send('{}')
      .expect(400);

    stripeSub('sub_1', 'active', 'price_core');
    const done = event('checkout.session.completed', {
      id: 'cs_1',
      object: 'checkout.session',
      mode: 'subscription',
      subscription: 'sub_1',
      customer: 'cus_1',
      client_reference_id: c.workspaceId,
    });
    expect((await webhook(done).expect(200)).body).toEqual({ received: true, duplicate: false });
    expect((await webhook(done).expect(200)).body.duplicate).toBe(true);
    let row = await prisma().subscription.findUniqueOrThrow({
      where: { workspaceId: c.workspaceId },
    });
    expect(row).toMatchObject({
      planId: 'core',
      status: 'active',
      stripeSubscriptionId: 'sub_1',
      trialEndsAt: null,
    });
    expect(row.currentPeriodEnd!.getTime()).toBeGreaterThan(Date.now());
    let s = (await c.get('/v1/billing').expect(200)).body;
    expect(s.plan.id).toBe('core');
    expect(s.subscription.hasBillingAccount).toBe(true);

    // Out-of-order events are harmless: the handler re-reads the subscription from Stripe.
    stripeSub('sub_1', 'past_due', 'price_pro', { cancel_at_period_end: true });
    await webhook(
      event('customer.subscription.updated', {
        id: 'sub_1',
        object: 'subscription',
        status: 'active',
      }),
    ).expect(200);
    row = await prisma().subscription.findUniqueOrThrow({ where: { workspaceId: c.workspaceId } });
    expect(row).toMatchObject({ planId: 'pro', status: 'past_due', cancelAtPeriodEnd: true });
    expect((await c.get('/v1/billing').expect(200)).body.plan.id).toBe('pro'); // grace while past_due

    // Portal for the existing customer.
    expect((await c.post('/v1/billing/portal').expect(200)).body.url).toBe(
      'https://billing.stripe.test/p/1',
    );
    await c.post('/v1/billing/checkout', { planId: 'core' }).expect(400); // already subscribed

    // Canceled → Starter features and limits.
    stripeSub('sub_1', 'canceled', 'price_pro');
    await webhook(
      event('customer.subscription.deleted', { id: 'sub_1', object: 'subscription' }),
    ).expect(200);
    s = (await c.get('/v1/billing').expect(200)).body;
    expect(s.subscription.status).toBe('canceled');
    expect(s.plan.id).toBe('starter');
    const blocked = await c
      .post('/v1/webhooks', { url: 'https://hooks.example.com/x', events: ['session.completed'] })
      .expect(402);
    expect(blocked.body.error).toMatchObject({
      code: 'plan_required',
      message: 'Integrations and webhooks are available on the Core plan and above.',
    });
  });

  it('emails owners when a payment fails', async () => {
    const mailer = new ConsoleMailer();
    const c = await Client.signup(app, 'bill3@example.com');
    await prisma().subscription.update({
      where: { workspaceId: c.workspaceId },
      data: { stripeCustomerId: 'cus_9' },
    });
    stripeSub('sub_9', 'past_due', 'price_core', { customer: 'cus_9' });
    const handled = await B.handleStripeEvent(
      event('invoice.payment_failed', {
        id: 'in_1',
        object: 'invoice',
        parent: { subscription_details: { subscription: 'sub_9' } },
      }) as never,
      mailer,
    );
    expect(handled).toBe(true);
    expect(mailer.outbox.map((m) => [m.to, m.subject])).toEqual([
      ['bill3@example.com', 'Your payment did not go through'],
    ]);
    expect(
      (await prisma().subscription.findUniqueOrThrow({ where: { workspaceId: c.workspaceId } }))
        .status,
    ).toBe('past_due');
  });
});

describe('metering and trial emails', () => {
  it('reports viewer sessions to the Stripe meter as idempotent deltas', async () => {
    const c = await Client.signup(app, 'bill4@example.com');
    await prisma().subscription.update({
      where: { workspaceId: c.workspaceId },
      data: { stripeCustomerId: 'cus_m', status: 'active', planId: 'core' },
    });
    const v = await prisma().video.create({
      data: {
        workspaceId: c.workspaceId,
        publicId: `m${Date.now()}`,
        title: 'v',
        sourceType: 'url',
        status: 'ready',
      },
    });
    const sessions = (n: number) =>
      prisma().viewSession.createMany({
        data: Array.from({ length: n }, () => ({ workspaceId: c.workspaceId, videoId: v.id })),
      });
    // Mid-month, so only the current period is settled.
    const at = new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), 15, 12));
    await sessions(3);
    expect(await B.reportUsage(at)).toEqual({ reported: 3 });
    expect(await B.reportUsage(at)).toEqual({ reported: 0 });
    await sessions(2);
    expect(await B.reportUsage(at)).toEqual({ reported: 2 });
    const meter = calls.filter((x) => x.path === '/v1/billing/meter_events').map((x) => x.body);
    expect(meter.map((b) => b.get('payload[value]'))).toEqual(['3', '2']);
    expect(meter[0]!.get('event_name')).toBe('clickthrough_viewer_sessions');
    expect(meter[0]!.get('payload[stripe_customer_id]')).toBe('cus_m');
    expect(meter[1]!.get('identifier')).toMatch(new RegExp(`^${c.workspaceId}-\\d{4}-\\d{2}-5$`));
  });

  it('emails owners before and after the trial ends, once each', async () => {
    const mailer = new ConsoleMailer();
    const c = await Client.signup(app, 'bill5@example.com');
    await prisma().subscription.update({
      where: { workspaceId: c.workspaceId },
      data: { trialEndsAt: new Date(Date.now() + 2 * 86_400_000) },
    });
    expect(await B.sendTrialEmails(mailer)).toEqual({ reminded: 1, ended: 0 });
    expect(await B.sendTrialEmails(mailer)).toEqual({ reminded: 0, ended: 0 });
    expect(mailer.outbox[0]!.subject).toBe('Your ClickThrough trial ends in 2 days');

    await prisma().subscription.update({
      where: { workspaceId: c.workspaceId },
      data: { trialEndsAt: new Date(Date.now() - 1000) },
    });
    expect(await B.sendTrialEmails(mailer)).toEqual({ reminded: 0, ended: 1 });
    expect(await B.sendTrialEmails(mailer)).toEqual({ reminded: 0, ended: 0 });
    expect(mailer.outbox[1]!.subject).toBe('Your ClickThrough trial has ended');
    const s = (await c.get('/v1/billing').expect(200)).body;
    expect(s.plan.id).toBe('starter');
    expect(s.subscription.trialExpired).toBe(true);
  });
});
