import { BlockList, isIP } from 'node:net';
import { lookup } from 'node:dns/promises';
import { Agent, request, type Dispatcher } from 'undici';
import { HttpError } from './errors';

/**
 * SSRF protection for fetching user-supplied URLs (video imports, webhooks).
 *
 *  - only http(s) on ports 80/443 (or any port when `allowAnyPort`)
 *  - every resolved address must be public (no loopback, private, link-local,
 *    metadata, CGNAT, multicast, documentation ranges)
 *  - the connection is pinned to the address we validated, defeating DNS rebinding
 *  - redirects are followed manually and each hop is re-validated
 *  - response size is capped
 */
const blocked = new BlockList();
for (const [net, bits] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.88.99.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
] as const) {
  blocked.addSubnet(net, bits, 'ipv4');
}
for (const [net, bits] of [
  ['::', 128],
  ['::1', 128],
  ['64:ff9b::', 96],
  ['100::', 64],
  ['2001:db8::', 32],
  ['fc00::', 7],
  ['fe80::', 10],
  ['ff00::', 8],
] as const) {
  blocked.addSubnet(net, bits, 'ipv6');
}

export function isPublicAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) return !blocked.check(address, 'ipv4');
  if (family === 6) {
    // IPv4-mapped addresses are judged by their IPv4 part (dotted or hex form).
    const dotted = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(address);
    if (dotted) return isPublicAddress(dotted[1]!);
    const hex = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i.exec(address);
    if (hex) {
      const hi = parseInt(hex[1]!, 16);
      const lo = parseInt(hex[2]!, 16);
      return isPublicAddress(`${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`);
    }
    return !blocked.check(address, 'ipv6');
  }
  return false;
}

/**
 * SSRF_ALLOWED_HOSTS: comma-separated `host` or `host:port` entries the operator trusts even
 * on private addresses or other ports. Empty by default; never set from user input.
 */
function operatorAllowed(hostname: string, port: number): boolean {
  const list = (process.env.SSRF_ALLOWED_HOSTS ?? '')
    .split(',')
    .map((x) => x.trim().toLowerCase())
    .filter(Boolean);
  const host = hostname.toLowerCase();
  return list.includes(host) || list.includes(`${host}:${port}`);
}

export class SsrfError extends HttpError {
  constructor(message: string) {
    super(400, 'url_not_allowed', message);
  }
}

export interface SafeTarget {
  url: URL;
  address: string;
  family: 4 | 6;
}

export async function validateUrl(
  raw: string | URL,
  opts: { allowAnyPort?: boolean } = {},
): Promise<SafeTarget> {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new SsrfError('Invalid URL');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:')
    throw new SsrfError('Only http and https URLs are allowed');
  if (url.username || url.password) throw new SsrfError('URLs with credentials are not allowed');
  const port = url.port ? Number(url.port) : url.protocol === 'https:' ? 443 : 80;
  if (operatorAllowed(url.hostname, port)) {
    // The operator trusts this host (e.g. an identity provider on the internal network).
    const host = url.hostname.replace(/^\[|\]$/g, '');
    const a = isIP(host)
      ? { address: host, family: isIP(host) as 4 | 6 }
      : await lookup(host).catch(() => {
          throw new SsrfError('Host did not resolve');
        });
    return { url, address: a.address, family: a.family as 4 | 6 };
  }
  if (!opts.allowAnyPort && port !== 80 && port !== 443)
    throw new SsrfError('Only ports 80 and 443 are allowed');
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.internal')) {
    throw new SsrfError('That host is not allowed');
  }
  const addresses = isIP(host)
    ? [{ address: host, family: isIP(host) as 4 | 6 }]
    : await lookup(host, { all: true }).catch(() => {
        throw new SsrfError('Host did not resolve');
      });
  if (addresses.length === 0) throw new SsrfError('Host did not resolve');
  for (const a of addresses) {
    if (!isPublicAddress(a.address)) throw new SsrfError('That address is not allowed');
  }
  const first = addresses[0]!;
  return { url, address: first.address, family: first.family as 4 | 6 };
}

function pinnedAgent(target: SafeTarget): Dispatcher {
  return new Agent({
    connect: {
      lookup: (_hostname, _opts, cb) => {
        // Node may call lookup with { all: true }; answer in the shape requested.
        if ((_opts as { all?: boolean }).all) {
          (cb as unknown as (e: null, a: { address: string; family: number }[]) => void)(null, [
            { address: target.address, family: target.family },
          ]);
        } else cb(null, target.address, target.family);
      },
    },
  });
}

export interface SafeFetchOptions {
  method?: 'GET' | 'HEAD' | 'POST';
  headers?: Record<string, string>;
  body?: string;
  maxRedirects?: number;
  timeoutMs?: number;
  allowAnyPort?: boolean;
}

/** Fetch a user-supplied URL with SSRF protections. Caller must consume or dump the body. */
export async function safeRequest(raw: string, opts: SafeFetchOptions = {}) {
  let current = raw;
  for (let hop = 0; hop <= (opts.maxRedirects ?? 3); hop++) {
    const target = await validateUrl(current, opts);
    const dispatcher = pinnedAgent(target);
    const res = await request(target.url, {
      method: opts.method ?? 'GET',
      headers: { 'user-agent': 'ClickThroughBot/1.0', ...opts.headers },
      body: opts.body,
      dispatcher,
      headersTimeout: opts.timeoutMs ?? 15_000,
      bodyTimeout: opts.timeoutMs ?? 60_000,
    });
    if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
      await res.body.dump();
      current = new URL(String(res.headers.location), target.url).toString();
      continue;
    }
    return { ...res, url: target.url };
  }
  throw new SsrfError('Too many redirects');
}

/** Download a user-supplied URL to a file, enforcing a byte limit. */
export async function safeDownload(
  raw: string,
  filePath: string,
  maxBytes: number,
): Promise<{ contentType?: string; bytes: number }> {
  const { createWriteStream } = await import('node:fs');
  const res = await safeRequest(raw, { timeoutMs: 120_000 });
  if (res.statusCode !== 200) {
    await res.body.dump();
    throw new HttpError(400, 'import_failed', `Remote server responded ${res.statusCode}`);
  }
  const declared = Number(res.headers['content-length'] ?? 0);
  if (declared > maxBytes) {
    await res.body.dump();
    throw new HttpError(413, 'too_large', 'Remote file is too large');
  }
  let bytes = 0;
  const out = createWriteStream(filePath);
  try {
    for await (const chunk of res.body) {
      bytes += (chunk as Buffer).length;
      if (bytes > maxBytes) throw new HttpError(413, 'too_large', 'Remote file is too large');
      if (!out.write(chunk)) await new Promise((r) => out.once('drain', r));
    }
  } finally {
    await new Promise((r) => out.end(r));
  }
  const ct = res.headers['content-type'];
  return { contentType: Array.isArray(ct) ? ct[0] : ct, bytes };
}
