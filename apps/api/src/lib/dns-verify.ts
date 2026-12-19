import { resolveTxt } from 'node:dns/promises';
import { isIP } from 'node:net';

/**
 * Domain ownership by DNS TXT record: `_clickthrough.<domain>  TXT  "clickthrough-verify=<token>"`.
 * The resolver is swappable so tests do not need real DNS.
 */
type TxtResolver = (name: string) => Promise<string[][]>;
let resolver: TxtResolver = resolveTxt;
export function setTxtResolver(r: TxtResolver | null) {
  resolver = r ?? resolveTxt;
}

export const txtRecordName = (domain: string) => `_clickthrough.${domain}`;
export const txtRecordValue = (token: string) => `clickthrough-verify=${token}`;

export async function hasTxtToken(domain: string, token: string): Promise<boolean> {
  try {
    const records = await resolver(txtRecordName(domain));
    return records.some((chunks) => chunks.join('') === txtRecordValue(token));
  } catch {
    return false;
  }
}

/** Lowercase hostname with at least one dot; no IPs, ports, paths or localhost. */
export function normalizeDomain(input: string): string | null {
  const d = input.trim().toLowerCase().replace(/\.$/, '');
  if (d.length > 253 || isIP(d) || d === 'localhost' || d.endsWith('.localhost')) return null;
  const label = /^(?!-)[a-z0-9-]{1,63}(?<!-)$/;
  const parts = d.split('.');
  if (parts.length < 2 || !parts.every((p) => label.test(p)) || /^\d+$/.test(parts.at(-1)!))
    return null;
  return d;
}
