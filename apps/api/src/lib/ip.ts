import { BlockList, isIP } from 'node:net';

function normalize(ip: string): string {
  return ip.startsWith('::ffff:') && isIP(ip.slice(7)) === 4 ? ip.slice(7) : ip;
}

/**
 * Parse an allowlist entry: an IPv4/IPv6 address or CIDR range. Returns the canonical
 * form, or null if invalid. Ranges wider than /8 (IPv4) or /16 (IPv6) are refused as
 * they are almost always a mistake.
 */
export function parseIpEntry(raw: string): string | null {
  const entry = raw.trim();
  const [addr, bitsStr, extra] = entry.split('/');
  if (!addr || extra !== undefined) return null;
  const ip = normalize(addr);
  const family = isIP(ip);
  if (!family) return null;
  if (bitsStr === undefined) return ip;
  if (!/^\d{1,3}$/.test(bitsStr)) return null;
  const bits = Number(bitsStr);
  const [min, max] = family === 4 ? [8, 32] : [16, 128];
  if (bits < min || bits > max) return null;
  return `${ip}/${bits}`;
}

const cache = new Map<string, BlockList>();
function blockList(allowlist: readonly string[]): BlockList {
  const key = allowlist.join(',');
  let list = cache.get(key);
  if (!list) {
    list = new BlockList();
    for (const entry of allowlist) {
      const parsed = parseIpEntry(entry);
      if (!parsed) continue;
      const [addr, bits] = parsed.split('/') as [string, string | undefined];
      const type = isIP(addr) === 4 ? 'ipv4' : 'ipv6';
      if (bits === undefined) list.addAddress(addr, type);
      else list.addSubnet(addr, Number(bits), type);
    }
    if (cache.size > 1000) cache.clear();
    cache.set(key, list);
  }
  return list;
}

/** Match an IP against an allowlist of IPv4/IPv6 addresses and CIDR ranges. Empty = allow all. */
export function ipAllowed(rawIp: string, allowlist: readonly string[]): boolean {
  if (allowlist.length === 0) return true;
  const ip = normalize(rawIp);
  const family = isIP(ip);
  if (!family) return false;
  return blockList(allowlist).check(ip, family === 4 ? 'ipv4' : 'ipv6');
}
