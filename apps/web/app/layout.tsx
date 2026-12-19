import type { Metadata } from 'next';
import './globals.css';

// Pages render per request so Next.js can tag its scripts with the CSP nonce (proxy.ts).
export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
  title: { default: 'ClickThrough', template: '%s · ClickThrough' },
  description: 'Interactive video with per-viewer insight.',
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
