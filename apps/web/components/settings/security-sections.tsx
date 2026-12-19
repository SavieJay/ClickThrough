'use client';

import { useCallback, useEffect, useState } from 'react';
import { api, ApiError } from '@/lib/api';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Badge } from '@/components/ui/badge';
import { FormError } from '@/components/auth/field';

type Run = (fn: () => Promise<unknown>) => Promise<boolean>;

/** Error/busy handling shared by the sections. */
function useRunner(reload: () => Promise<void>): [Run, string | null, boolean] {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const run: Run = async (fn) => {
    setError(null);
    setBusy(true);
    try {
      await fn();
      await reload();
      return true;
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Something went wrong');
      return false;
    } finally {
      setBusy(false);
    }
  };
  return [run, error, busy];
}

export function Section({
  id,
  title,
  description,
  children,
}: {
  id: string;
  title: string;
  description: string;
  children: React.ReactNode;
}) {
  return (
    <section aria-labelledby={id} className="rounded-lg border border-border p-5">
      <h2 id={id} className="text-lg font-semibold">
        {title}
      </h2>
      <p className="mt-1 text-sm text-slate-600">{description}</p>
      <div className="mt-4 space-y-4">{children}</div>
    </section>
  );
}

function DnsRecord({ type, name, value }: { type: string; name: string; value: string }) {
  return (
    <dl className="grid grid-cols-[5rem_1fr] gap-x-3 gap-y-1 rounded-md bg-muted p-3 font-mono text-xs">
      <dt className="text-slate-600">Type</dt>
      <dd>{type}</dd>
      <dt className="text-slate-600">Name</dt>
      <dd className="break-all">{name}</dd>
      <dt className="text-slate-600">Value</dt>
      <dd className="break-all">{value}</dd>
    </dl>
  );
}

// ── Verified domains ─────────────────────────────────────────────────────────────────────

export interface DomainRow {
  id: string;
  domain: string;
  verified: boolean;
  record: { type: string; name: string; value: string };
}

export function DomainsSection({ onChange }: { onChange: (d: DomainRow[]) => void }) {
  const [domains, setDomains] = useState<DomainRow[]>([]);
  const [domain, setDomain] = useState('');
  const load = useCallback(async () => {
    const r = await api<{ domains: DomainRow[] }>('/v1/domains');
    setDomains(r.domains);
    onChange(r.domains);
  }, [onChange]);
  const [run, error, busy] = useRunner(load);
  useEffect(() => {
    void load();
  }, [load]);

  return (
    <Section
      id="sec-domains"
      title="Verified domains"
      description="Prove you own your company's email domain. Single sign-on and SCIM only work for addresses in verified domains."
    >
      <FormError message={error} />
      <ul className="space-y-3">
        {domains.map((d) => (
          <li key={d.id} className="rounded-md border border-border p-3">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-medium">{d.domain}</span>
              {d.verified ? (
                <Badge tone="success">Verified</Badge>
              ) : (
                <Badge tone="warning">Pending</Badge>
              )}
              <div className="ml-auto flex gap-2">
                {!d.verified && (
                  <Button
                    size="sm"
                    disabled={busy}
                    onClick={() => run(() => api(`/v1/domains/${d.id}/verify`, { method: 'POST' }))}
                  >
                    Verify {d.domain}
                  </Button>
                )}
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busy}
                  aria-label={`Remove ${d.domain}`}
                  onClick={() => run(() => api(`/v1/domains/${d.id}`, { method: 'DELETE' }))}
                >
                  Remove
                </Button>
              </div>
            </div>
            {!d.verified && (
              <div className="mt-3 text-sm">
                <p className="mb-2">Add this DNS record, then choose Verify:</p>
                <DnsRecord {...d.record} />
              </div>
            )}
          </li>
        ))}
      </ul>
      <form
        className="flex items-end gap-2"
        onSubmit={async (e) => {
          e.preventDefault();
          if (await run(() => api('/v1/domains', { method: 'POST', body: { domain } })))
            setDomain('');
        }}
      >
        <div className="grow">
          <Label htmlFor="new-domain">Domain</Label>
          <Input
            id="new-domain"
            placeholder="example.com"
            value={domain}
            onChange={(e) => setDomain(e.target.value)}
            required
          />
        </div>
        <Button type="submit" disabled={busy}>
          Add domain
        </Button>
      </form>
    </Section>
  );
}

// ── Single sign-on ───────────────────────────────────────────────────────────────────────

interface SsoState {
  connection: {
    id: string;
    type: 'oidc' | 'saml';
    enabled: boolean;
    enforce: boolean;
    defaultRole: 'admin' | 'editor' | 'viewer';
    oidc: { issuer: string; clientId: string; hasClientSecret: boolean } | null;
    saml: { entryPoint: string; idpIssuer: string | null; hasCert: boolean } | null;
  } | null;
  serviceProvider: {
    oidcRedirectUri: string;
    samlEntityId?: string;
    samlAcsUrl?: string;
    samlMetadataUrl?: string;
    startUrl?: string;
  };
}

export function SsoSection({ hasVerifiedDomain }: { hasVerifiedDomain: boolean }) {
  const [state, setState] = useState<SsoState | null>(null);
  const [type, setType] = useState<'oidc' | 'saml'>('oidc');
  const [enabled, setEnabled] = useState(false);
  const [enforce, setEnforce] = useState(false);
  const [role, setRole] = useState<'admin' | 'editor' | 'viewer'>('viewer');
  const [issuer, setIssuer] = useState('');
  const [clientId, setClientId] = useState('');
  const [secret, setSecret] = useState('');
  const [entryPoint, setEntryPoint] = useState('');
  const [idpIssuer, setIdpIssuer] = useState('');
  const [cert, setCert] = useState('');
  const [saved, setSaved] = useState(false);

  const load = useCallback(async () => {
    const s = await api<SsoState>('/v1/sso');
    setState(s);
    const c = s.connection;
    if (c) {
      setType(c.type);
      setEnabled(c.enabled);
      setEnforce(c.enforce);
      setRole(c.defaultRole);
      setIssuer(c.oidc?.issuer ?? '');
      setClientId(c.oidc?.clientId ?? '');
      setEntryPoint(c.saml?.entryPoint ?? '');
      setIdpIssuer(c.saml?.idpIssuer ?? '');
    }
  }, []);
  const [run, error, busy] = useRunner(load);
  useEffect(() => {
    void load();
  }, [load]);

  const c = state?.connection;
  const sp = state?.serviceProvider;

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setSaved(false);
    const ok = await run(() =>
      api('/v1/sso', {
        method: 'PUT',
        body: {
          type,
          enabled,
          enforce,
          defaultRole: role,
          ...(type === 'oidc'
            ? { oidc: { issuer, clientId, ...(secret ? { clientSecret: secret } : {}) } }
            : {
                saml: {
                  entryPoint,
                  ...(idpIssuer ? { idpIssuer } : {}),
                  cert: cert || undefined,
                },
              }),
        },
      }),
    );
    if (ok) {
      setSecret('');
      setCert('');
      setSaved(true);
    }
  }

  return (
    <Section
      id="sec-sso"
      title="Single sign-on"
      description="Let people sign in with your identity provider (Okta, Microsoft Entra ID, Google Workspace and others) over OpenID Connect or SAML 2.0."
    >
      <FormError message={error} />
      {sp && (
        <div className="text-sm">
          <p className="mb-2 font-medium">Give your identity provider these values:</p>
          <dl className="grid grid-cols-[10rem_1fr] gap-x-3 gap-y-1 rounded-md bg-muted p-3 font-mono text-xs">
            <dt className="text-slate-600">OIDC redirect URI</dt>
            <dd className="break-all">{sp.oidcRedirectUri}</dd>
            {sp.samlAcsUrl && (
              <>
                <dt className="text-slate-600">SAML ACS URL</dt>
                <dd className="break-all">{sp.samlAcsUrl}</dd>
                <dt className="text-slate-600">SAML entity ID</dt>
                <dd className="break-all">{sp.samlEntityId}</dd>
                <dt className="text-slate-600">SAML metadata</dt>
                <dd className="break-all">{sp.samlMetadataUrl}</dd>
              </>
            )}
          </dl>
          {!sp.samlAcsUrl && (
            <p className="mt-1 text-xs text-slate-600">
              SAML URLs appear once the connection is saved.
            </p>
          )}
        </div>
      )}
      <form onSubmit={save} className="space-y-4">
        <fieldset>
          <legend className="text-sm font-medium">Protocol</legend>
          <div className="mt-2 flex gap-4 text-sm">
            <label className="flex items-center gap-2">
              <input
                type="radio"
                name="sso-type"
                checked={type === 'oidc'}
                onChange={() => setType('oidc')}
              />
              OpenID Connect
            </label>
            <label className="flex items-center gap-2">
              <input
                type="radio"
                name="sso-type"
                checked={type === 'saml'}
                onChange={() => setType('saml')}
              />
              SAML 2.0
            </label>
          </div>
        </fieldset>
        {type === 'oidc' ? (
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="sm:col-span-2">
              <Label htmlFor="oidc-issuer">Issuer URL</Label>
              <Input
                id="oidc-issuer"
                type="url"
                placeholder="https://login.example.com"
                value={issuer}
                onChange={(e) => setIssuer(e.target.value)}
                required
              />
            </div>
            <div>
              <Label htmlFor="oidc-client">Client ID</Label>
              <Input
                id="oidc-client"
                value={clientId}
                onChange={(e) => setClientId(e.target.value)}
                required
              />
            </div>
            <div>
              <Label htmlFor="oidc-secret">Client secret</Label>
              <Input
                id="oidc-secret"
                type="password"
                autoComplete="off"
                placeholder={c?.oidc?.hasClientSecret ? 'Saved (leave blank to keep)' : ''}
                value={secret}
                onChange={(e) => setSecret(e.target.value)}
                required={!c?.oidc?.hasClientSecret}
              />
            </div>
          </div>
        ) : (
          <div className="grid gap-3">
            <div>
              <Label htmlFor="saml-sso">Identity provider SSO URL</Label>
              <Input
                id="saml-sso"
                type="url"
                value={entryPoint}
                onChange={(e) => setEntryPoint(e.target.value)}
                required
              />
            </div>
            <div>
              <Label htmlFor="saml-issuer">Identity provider entity ID (optional)</Label>
              <Input
                id="saml-issuer"
                value={idpIssuer}
                onChange={(e) => setIdpIssuer(e.target.value)}
              />
            </div>
            <div>
              <Label htmlFor="saml-cert">Signing certificate</Label>
              <textarea
                id="saml-cert"
                className="block w-full rounded-lg border border-border bg-background p-2 font-mono text-xs"
                rows={4}
                placeholder={
                  c?.saml?.hasCert
                    ? 'Saved (paste a new one to replace it)'
                    : '-----BEGIN CERTIFICATE-----'
                }
                value={cert}
                onChange={(e) => setCert(e.target.value)}
                required={!c?.saml?.hasCert}
              />
            </div>
          </div>
        )}
        <div>
          <Label htmlFor="sso-role">Role for new people</Label>
          <select
            id="sso-role"
            className="block h-9 rounded-lg border border-border bg-background px-2 text-sm"
            value={role}
            onChange={(e) => setRole(e.target.value as typeof role)}
          >
            <option value="viewer">Viewer</option>
            <option value="editor">Editor</option>
            <option value="admin">Admin</option>
          </select>
        </div>
        <div className="space-y-2 text-sm">
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={enabled}
              disabled={!hasVerifiedDomain}
              onChange={(e) => setEnabled(e.target.checked)}
            />
            Turn on single sign-on
          </label>
          {!hasVerifiedDomain && <p className="text-xs text-slate-600">Verify a domain first.</p>}
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={enforce}
              disabled={!enabled}
              onChange={(e) => setEnforce(e.target.checked)}
            />
            Require single sign-on for everyone in our verified domains
          </label>
          <p className="text-xs text-slate-600">
            Password and Google/Microsoft sign-in stop working for those addresses. Workspace owners
            keep password access in case your identity provider is unavailable. You need to have
            signed in with SSO yourself before you can require it.
          </p>
        </div>
        <div className="flex items-center gap-3">
          <Button type="submit" disabled={busy}>
            Save single sign-on
          </Button>
          {c?.enabled && sp?.startUrl && (
            <a className="text-sm underline" href={sp.startUrl}>
              Test sign-in
            </a>
          )}
          {saved && (
            <span role="status" className="text-sm text-emerald-800">
              Saved
            </span>
          )}
        </div>
      </form>
      {c && (
        <Button
          variant="outline"
          size="sm"
          disabled={busy}
          onClick={() => run(() => api('/v1/sso', { method: 'DELETE' }))}
        >
          Delete connection
        </Button>
      )}
    </Section>
  );
}

// ── SCIM ─────────────────────────────────────────────────────────────────────────────────

interface ScimTokenRow {
  id: string;
  name: string;
  prefix: string;
  lastUsedAt: string | null;
  createdAt: string;
}

export function ScimSection() {
  const [tokens, setTokens] = useState<ScimTokenRow[]>([]);
  const [baseUrl, setBaseUrl] = useState('');
  const [name, setName] = useState('');
  const [created, setCreated] = useState<string | null>(null);
  const load = useCallback(async () => {
    const r = await api<{ baseUrl: string; tokens: ScimTokenRow[] }>('/v1/scim/tokens');
    setTokens(r.tokens);
    setBaseUrl(r.baseUrl);
  }, []);
  const [run, error, busy] = useRunner(load);
  useEffect(() => {
    void load();
  }, [load]);

  return (
    <Section
      id="sec-scim"
      title="SCIM provisioning"
      description="Your identity provider can add people, update their names and remove their access automatically. Removing someone deactivates their membership; their history stays."
    >
      <FormError message={error} />
      <p className="text-sm">
        SCIM base URL: <code className="rounded bg-muted px-1 font-mono text-xs">{baseUrl}</code>
      </p>
      {created && (
        <div role="status" className="rounded-md border border-green-300 bg-green-50 p-3 text-sm">
          <p className="font-medium text-green-900">
            Copy this token now. You won&apos;t see it again.
          </p>
          <code className="mt-1 block break-all font-mono text-xs">{created}</code>
        </div>
      )}
      {tokens.length > 0 && (
        <table className="w-full text-sm">
          <thead className="text-left text-slate-600">
            <tr>
              <th className="py-1 font-medium">Name</th>
              <th className="py-1 font-medium">Token</th>
              <th className="py-1 font-medium">Last used</th>
              <th className="py-1">
                <span className="sr-only">Actions</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {tokens.map((t) => (
              <tr key={t.id} className="border-t border-border">
                <td className="py-2">{t.name}</td>
                <td className="py-2 font-mono text-xs">{t.prefix}…</td>
                <td className="py-2">
                  {t.lastUsedAt ? new Date(t.lastUsedAt).toLocaleString() : 'Never'}
                </td>
                <td className="py-2 text-right">
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={busy}
                    aria-label={`Revoke ${t.name}`}
                    onClick={() => run(() => api(`/v1/scim/tokens/${t.id}`, { method: 'DELETE' }))}
                  >
                    Revoke
                  </Button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <form
        className="flex items-end gap-2"
        onSubmit={async (e) => {
          e.preventDefault();
          let token = '';
          const ok = await run(async () => {
            token = (
              await api<{ token: string }>('/v1/scim/tokens', { method: 'POST', body: { name } })
            ).token;
          });
          if (ok) {
            setCreated(token);
            setName('');
          }
        }}
      >
        <div className="grow">
          <Label htmlFor="scim-name">Token name</Label>
          <Input
            id="scim-name"
            placeholder="Okta"
            value={name}
            onChange={(e) => setName(e.target.value)}
            required
          />
        </div>
        <Button type="submit" disabled={busy}>
          Create token
        </Button>
      </form>
    </Section>
  );
}

// ── IP allowlist ─────────────────────────────────────────────────────────────────────────

export function IpAllowlistSection() {
  const [text, setText] = useState('');
  const [yourIp, setYourIp] = useState('');
  const [count, setCount] = useState(0);
  const [saved, setSaved] = useState(false);
  const load = useCallback(async () => {
    const r = await api<{ entries: string[]; yourIp: string }>('/v1/security/ip-allowlist');
    setText(r.entries.join('\n'));
    setCount(r.entries.length);
    setYourIp(r.yourIp);
  }, []);
  const [run, error, busy] = useRunner(load);
  useEffect(() => {
    void load();
  }, [load]);

  return (
    <Section
      id="sec-ip"
      title="IP allowlist"
      description="Only allow access to this workspace (dashboard and API keys) from these addresses. Viewers watching published videos are not affected."
    >
      <FormError message={error} />
      <form
        className="space-y-3"
        onSubmit={async (e) => {
          e.preventDefault();
          setSaved(false);
          const entries = text
            .split(/[\s,]+/)
            .map((s) => s.trim())
            .filter(Boolean);
          if (
            await run(() => api('/v1/security/ip-allowlist', { method: 'PUT', body: { entries } }))
          )
            setSaved(true);
        }}
      >
        <div>
          <Label htmlFor="ip-list">Addresses and ranges, one per line</Label>
          <textarea
            id="ip-list"
            className="block w-full rounded-lg border border-border bg-background p-2 font-mono text-sm"
            rows={4}
            placeholder={'203.0.113.0/24\n2001:db8::/32'}
            value={text}
            onChange={(e) => setText(e.target.value)}
            aria-describedby="ip-help"
          />
          <p id="ip-help" className="mt-1 text-xs text-slate-600">
            Your current address is <code className="font-mono">{yourIp}</code>; it must be
            included. Leave empty to allow any address.{' '}
            {count > 0 ? `${count} entr${count === 1 ? 'y' : 'ies'} active.` : 'Not active.'}
          </p>
        </div>
        <div className="flex items-center gap-3">
          <Button type="submit" disabled={busy}>
            Save allowlist
          </Button>
          {saved && (
            <span role="status" className="text-sm text-emerald-800">
              Saved
            </span>
          )}
        </div>
      </form>
    </Section>
  );
}

// ── Custom domain ────────────────────────────────────────────────────────────────────────

interface CustomDomain {
  domain: string;
  verified: boolean;
  records: { type: string; name: string; value: string }[];
}

export function CustomDomainSection() {
  const [cd, setCd] = useState<CustomDomain | null>(null);
  const [domain, setDomain] = useState('');
  const load = useCallback(async () => {
    setCd(
      (await api<{ customDomain: CustomDomain | null }>('/v1/security/custom-domain')).customDomain,
    );
  }, []);
  const [run, error, busy] = useRunner(load);
  useEffect(() => {
    void load();
  }, [load]);

  return (
    <Section
      id="sec-cd"
      title="Custom player domain"
      description="Share videos from your own subdomain, like videos.example.com. Only video pages and embeds are served there."
    >
      <FormError message={error} />
      {cd ? (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-medium">{cd.domain}</span>
            {cd.verified ? (
              <Badge tone="success">Live</Badge>
            ) : (
              <Badge tone="warning">Pending</Badge>
            )}
            <div className="ml-auto flex gap-2">
              {!cd.verified && (
                <Button
                  size="sm"
                  disabled={busy}
                  onClick={() =>
                    run(() => api('/v1/security/custom-domain/verify', { method: 'POST' }))
                  }
                >
                  Verify domain
                </Button>
              )}
              <Button
                size="sm"
                variant="outline"
                disabled={busy}
                onClick={() => run(() => api('/v1/security/custom-domain', { method: 'DELETE' }))}
              >
                Remove domain
              </Button>
            </div>
          </div>
          <p className="text-sm">
            {cd.verified
              ? 'Share links now use this domain. Keep these DNS records in place:'
              : 'Add both DNS records, then choose Verify domain:'}
          </p>
          {cd.records.map((r) => (
            <DnsRecord key={r.type} {...r} />
          ))}
        </div>
      ) : (
        <form
          className="flex items-end gap-2"
          onSubmit={async (e) => {
            e.preventDefault();
            if (
              await run(() =>
                api('/v1/security/custom-domain', { method: 'PUT', body: { domain } }),
              )
            )
              setDomain('');
          }}
        >
          <div className="grow">
            <Label htmlFor="cd-domain">Subdomain</Label>
            <Input
              id="cd-domain"
              placeholder="videos.example.com"
              value={domain}
              onChange={(e) => setDomain(e.target.value)}
              required
            />
          </div>
          <Button type="submit" disabled={busy}>
            Set domain
          </Button>
        </form>
      )}
    </Section>
  );
}
