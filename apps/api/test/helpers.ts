import type { FastifyInstance } from 'fastify';
import supertest from 'supertest';
import { buildApp } from '../src/app';
import { prisma } from '../src/lib/db';
import { ConsoleMailer } from '../src/services/mailer';
import { ensurePlans } from '../src/services/workspaces';

export async function resetDb() {
  const tables = await prisma().$queryRaw<{ tablename: string }[]>`
    SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename <> '_prisma_migrations'`;
  await prisma().$executeRawUnsafe(
    `TRUNCATE ${tables.map((t) => `"${t.tablename}"`).join(', ')} RESTART IDENTITY CASCADE`,
  );
  await ensurePlans();
}

export async function makeApp() {
  const mailer = new ConsoleMailer();
  const app = await buildApp({ mailer, logger: false });
  await app.ready();
  return { app, mailer };
}

/** A signed-in agent carrying cookies + CSRF token + workspace header. */
export class Client {
  agent: ReturnType<typeof supertest.agent>;
  csrf = '';
  workspaceId = '';
  userId = '';
  constructor(app: FastifyInstance) {
    this.agent = supertest.agent(app.server);
  }

  static async signup(app: FastifyInstance, email: string, name = 'Test User') {
    const c = new Client(app);
    const res = await c.agent
      .post('/v1/auth/signup')
      .send({ email, password: 'correct-horse-battery', name, workspaceName: `${name} WS` })
      .expect(201);
    c.csrf = res.body.csrfToken;
    c.workspaceId = res.body.workspace.id;
    c.userId = res.body.user.id;
    return c;
  }

  private h(req: supertest.Test) {
    return req.set('x-csrf-token', this.csrf).set('x-workspace-id', this.workspaceId);
  }
  get(url: string) {
    return this.h(this.agent.get(url));
  }
  post(url: string, body?: object) {
    return this.h(this.agent.post(url)).send(body ?? {});
  }
  put(url: string, body?: object) {
    return this.h(this.agent.put(url)).send(body ?? {});
  }
  patch(url: string, body?: object) {
    return this.h(this.agent.patch(url)).send(body ?? {});
  }
  delete(url: string) {
    return this.h(this.agent.delete(url));
  }
}
