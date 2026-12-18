import { isIP } from 'node:net';

function ipv4ToInt(ip: string): number {
  return ip.split('.').reduce((acc, o) => (acc << 8) + Number(o), 0) >>> 0;
}

function normalize(ip: string): string {
  return ip.startsWith('::ffff:') && isIP(ip.slice(7)) === 4 ? ip.slice(7) : ip;
}

/** Match an IP against an allowlist of exact addresses or IPv4 CIDR ranges. */
export function ipAllowed(rawIp: string, allowlist: readonly string[]): boolean {
  if (allowlist.length === 0) return true;
  const ip = normalize(rawIp);
  return allowlist.some((entry) => {
    const [range, bitsStr] = entry.split('/');
    if (!range) return false;
    if (bitsStr === undefined) return normalize(range) === ip;
    if (isIP(range) !== 4 || isIP(ip) !== 4) return false;
    const bits = Number(bitsStr);
    if (!Number.isInteger(bits) || bits < 0 || bits > 32) return false;
    const mask = bits === 0 ? 0 : (~0 << (32 - bits)) >>> 0;
    return (ipv4ToInt(ip) & mask) === (ipv4ToInt(range) & mask);
  });
}
