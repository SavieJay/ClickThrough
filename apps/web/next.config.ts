import type { NextConfig } from 'next';

const apiOrigin = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:4000';
const isDev = process.env.NODE_ENV !== 'production';

// Strict CSP for the dashboard. The hosted player route (/v/*) relaxes frame-ancestors
// so it can be embedded; see docs/DECISIONS.md.
const csp = (frameAncestors: string) =>
  [
    "default-src 'self'",
    `script-src 'self' 'unsafe-inline'${isDev ? " 'unsafe-eval'" : ''}`,
    "style-src 'self' 'unsafe-inline'",
    `connect-src 'self' ${apiOrigin} https: ${isDev ? 'ws:' : ''}`,
    "img-src 'self' data: blob: https: http:",
    "media-src 'self' blob: https: http:",
    "font-src 'self' data:",
    'frame-src https:',
    `frame-ancestors ${frameAncestors}`,
    "base-uri 'self'",
    "form-action 'self'",
    "object-src 'none'",
  ].join('; ');

const config: NextConfig = {
  reactStrictMode: true,
  transpilePackages: ['@clickthrough/shared', '@clickthrough/player'],
  poweredByHeader: false,
  async headers() {
    const common = [
      { key: 'X-Content-Type-Options', value: 'nosniff' },
      { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
      { key: 'Permissions-Policy', value: 'camera=(self), microphone=(self), geolocation=()' },
    ];
    return [
      {
        source: '/((?!v/|embed/).*)',
        headers: [
          ...common,
          { key: 'Content-Security-Policy', value: csp("'none'") },
          { key: 'X-Frame-Options', value: 'DENY' },
        ],
      },
      {
        source: '/v/:path*',
        headers: [...common, { key: 'Content-Security-Policy', value: csp('*') }],
      },
      {
        source: '/embed/:path*',
        headers: [...common, { key: 'Content-Security-Policy', value: csp('*') }],
      },
    ];
  },
};

export default config;
