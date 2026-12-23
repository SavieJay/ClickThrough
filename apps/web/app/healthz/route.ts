// Liveness probe for the container healthcheck and load balancers. Answers on every host
// (see proxy.ts) and touches nothing else.
export const dynamic = 'force-dynamic';

export function GET() {
  return Response.json({ status: 'ok' }, { headers: { 'cache-control': 'no-store' } });
}
