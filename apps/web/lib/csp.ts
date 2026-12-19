/** Content-Security-Policy shared by next.config (dashboard) and proxy.ts (player pages). */
export function buildCsp(
  frameAncestors: string,
  opts: { apiOrigin: string; dev: boolean; nonce?: string },
) {
  // With a nonce: only scripts carrying it, and scripts they load ('strict-dynamic'), run.
  // Without one (static files only), fall back to same-origin and the video hosts' APIs.
  const scripts = opts.nonce
    ? `'nonce-${opts.nonce}' 'strict-dynamic'`
    : "'self' https://www.youtube.com https://player.vimeo.com https://fast.wistia.com https://fast.wistia.net";
  return [
    "default-src 'self'",
    `script-src ${scripts}${opts.dev ? " 'unsafe-eval'" : ''}`,
    "style-src 'self' 'unsafe-inline'",
    `connect-src 'self' ${opts.apiOrigin} https: ${opts.dev ? 'ws:' : ''}`.trim(),
    "img-src 'self' data: blob: https: http:",
    "media-src 'self' blob: https: http:",
    "font-src 'self' data:",
    'frame-src https:',
    "worker-src 'self' blob:",
    `frame-ancestors ${frameAncestors}`,
    "base-uri 'self'",
    "form-action 'self'",
    "object-src 'none'",
  ].join('; ');
}

/** Turn a video's allowed embed domains into a frame-ancestors source list. */
export function frameAncestorsFor(domains: string[] | null): string {
  if (!domains || !domains.length) return '*';
  const out = new Set(["'self'"]);
  for (const raw of domains) {
    const d = raw
      .trim()
      .toLowerCase()
      .replace(/^https?:\/\//, '')
      .replace(/\/.*$/, '');
    if (!/^(\*\.)?[a-z0-9.-]+(:\d+)?$/.test(d)) continue;
    out.add(`https://${d}`);
    if (!d.startsWith('*.')) out.add(`https://*.${d}`);
    if (d.startsWith('localhost')) out.add(`http://${d}`);
  }
  return [...out].join(' ');
}
