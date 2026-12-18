import type { NextConfig } from 'next';
import { buildCsp } from './lib/csp';

const apiOrigin = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:4000';
const dev = process.env.NODE_ENV !== 'production';

// Strict CSP for the dashboard; player pages (/v/*, /embed/*) get theirs from proxy.ts,
// which applies each video's allowed embed domains. See docs/DECISIONS.md.
const config: NextConfig = {
  reactStrictMode: true,
  transpilePackages: ['@clickthrough/shared', '@clickthrough/player'],
  poweredByHeader: false,
  async headers() {
    const common = [
      { key: 'X-Content-Type-Options', value: 'nosniff' },
      { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
    ];
    return [
      {
        source: '/((?!v/|embed/|embed\\.js).*)',
        headers: [
          ...common,
          { key: 'Content-Security-Policy', value: buildCsp("'none'", { apiOrigin, dev }) },
          { key: 'X-Frame-Options', value: 'DENY' },
          { key: 'Permissions-Policy', value: 'camera=(self), microphone=(self), geolocation=()' },
        ],
      },
      {
        source: '/(v|embed)/:path*',
        headers: [
          ...common,
          // Recording answers inside embeds needs the parent's iframe allow= list too.
          { key: 'Permissions-Policy', value: 'camera=*, microphone=*, geolocation=()' },
        ],
      },
      {
        source: '/embed.js',
        headers: [
          ...common,
          { key: 'Cache-Control', value: 'public, max-age=300' },
          { key: 'Access-Control-Allow-Origin', value: '*' },
        ],
      },
    ];
  },
};

export default config;
