'use client';

import { useCallback, useEffect, useState } from 'react';
import { can, type Feature } from '@clickthrough/shared';
import { api } from '@/lib/api';
import { useFlags } from '@/lib/flags';
import { useSession } from '@/lib/session';
import { PlanNote, SettingsHeader } from '@/components/settings/settings-header';
import {
  CustomDomainSection,
  DomainsSection,
  IpAllowlistSection,
  ScimSection,
  Section,
  SsoSection,
  type DomainRow,
} from '@/components/settings/security-sections';

export default function SecurityPage() {
  const { workspace } = useSession();
  const flags = useFlags();
  const [features, setFeatures] = useState<Feature[] | null>(null);
  const [verified, setVerified] = useState(false);
  const onDomains = useCallback((d: DomainRow[]) => setVerified(d.some((x) => x.verified)), []);

  useEffect(() => {
    void api<{ features: Feature[] }>('/v1/workspace').then((w) => setFeatures(w.features));
  }, [workspace.id]);

  if (!can(workspace.role, 'workspace:update'))
    return (
      <div className="max-w-3xl">
        <SettingsHeader />
        <p className="text-sm text-slate-600">
          Only workspace admins can change security settings.
        </p>
      </div>
    );
  if (!features || !flags)
    return (
      <div className="max-w-3xl">
        <SettingsHeader />
        <p className="text-sm text-slate-600">Loading…</p>
      </div>
    );

  const has = (f: Feature) => features.includes(f);
  return (
    <div className="max-w-3xl space-y-6">
      <SettingsHeader />
      {!flags.sso ? null : has('sso') ? (
        <>
          <DomainsSection onChange={onDomains} />
          <SsoSection hasVerifiedDomain={verified} />
          <ScimSection />
        </>
      ) : (
        <Section
          id="sec-sso"
          title="Single sign-on and SCIM"
          description="Sign in with your identity provider and provision people automatically."
        >
          <PlanNote plan="Enterprise">Single sign-on</PlanNote>
        </Section>
      )}
      {has('ip_allowlist') ? (
        <IpAllowlistSection />
      ) : (
        <Section
          id="sec-ip"
          title="IP allowlist"
          description="Restrict workspace access to your office or VPN addresses."
        >
          <PlanNote plan="Enterprise">IP allowlisting</PlanNote>
        </Section>
      )}
      {has('custom_domain') ? (
        <CustomDomainSection />
      ) : (
        <Section
          id="sec-cd"
          title="Custom player domain"
          description="Share videos from your own subdomain."
        >
          <PlanNote plan="Enterprise">A custom player domain</PlanNote>
        </Section>
      )}
    </div>
  );
}
