/** Extract personalization/tracking params from a page's search params (ct_*, utm_*, bare keys). */
export function playerParams(sp: Record<string, string | string[] | undefined>) {
  const params: Record<string, string> = {};
  for (const [k, v] of Object.entries(sp)) {
    if (['vt', 'lang', 'autoplay'].includes(k) || !/^[A-Za-z0-9_]{1,64}$/.test(k)) continue;
    const val = Array.isArray(v) ? v[0] : v;
    if (typeof val === 'string' && Object.keys(params).length < 50) params[k] = val.slice(0, 500);
  }
  const one = (k: string) => (Array.isArray(sp[k]) ? sp[k]![0] : sp[k]) ?? null;
  return { params, viewerToken: one('vt'), locale: one('lang'), autoplay: one('autoplay') === '1' };
}
