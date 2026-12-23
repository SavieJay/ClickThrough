import path from 'node:path';
import type { NextConfig } from 'next';

// Content-Security-Policy is set per request in proxy.ts (nonce-based; player pages also get
// each video's allowed embed domains). See docs/DECISIONS.md D26 and D56.
const config: NextConfig = {
  reactStrictMode: true,
  transpilePackages: ['@clickthrough/shared', '@clickthrough/player'],
  poweredByHeader: false,
  // The Docker image sets NEXT_OUTPUT=standalone: the build then traces only the files the server
  // needs (from the monorepo root), instead of shipping every workspace dependency.
  output: process.env.NEXT_OUTPUT === 'standalone' ? 'standalone' : undefined,
  outputFileTracingRoot: path.join(__dirname, '../..'),
  // The dev badge also renders inside player embeds and covers their controls.
  devIndicators: false,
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
