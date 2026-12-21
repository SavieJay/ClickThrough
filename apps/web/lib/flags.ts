'use client';

import { useEffect, useState } from 'react';
import { API_URL } from './api';

/** Optional product areas the deployment has switched on (BILLING_ENABLED, SSO_ENABLED). */
export interface Flags {
  billing: boolean;
  sso: boolean;
}

const OFF: Flags = { billing: false, sso: false };
let pending: Promise<Flags> | null = null;

function loadFlags(): Promise<Flags> {
  pending ??= fetch(`${API_URL}/v1/meta/features`)
    .then((r) => (r.ok ? (r.json() as Promise<Flags>) : OFF))
    .catch(() => {
      pending = null;
      return OFF;
    });
  return pending;
}

/** Null until known; both areas count as off while loading so nothing flashes in. */
export function useFlags(): Flags | null {
  const [flags, setFlags] = useState<Flags | null>(null);
  useEffect(() => {
    let live = true;
    void loadFlags().then((f) => live && setFlags(f));
    return () => {
      live = false;
    };
  }, []);
  return flags;
}
