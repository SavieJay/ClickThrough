import postcss, { type Root, type Rule } from 'postcss';

const ALLOWED_AT_RULES = new Set([
  'media',
  'supports',
  'keyframes',
  '-webkit-keyframes',
  'font-face',
]);
const DANGEROUS_VALUE =
  /expression\s*\(|javascript:|vbscript:|behavior\s*:|-moz-binding|@import|<\/?style|\\[0-9a-f]{1,6}/i;
const URL_FN = /url\(\s*(['"]?)(.*?)\1\s*\)/gi;
const ALLOWED_URL = /^(https:\/\/|data:image\/(png|jpeg|gif|webp|svg\+xml);base64,)/i;

/**
 * Sanitize author CSS for the player:
 *  - only @media/@supports/@keyframes/@font-face at-rules (no @import, @charset, @namespace…)
 *  - drop declarations with script-y values, escapes, or non-https/non-image urls
 *  - scope every selector under the player root so it can't restyle the host page
 */
export function sanitizeCss(input: string, scope = '.ct-player'): string {
  let root: Root;
  try {
    root = postcss.parse(input);
  } catch {
    return '';
  }
  root.walkAtRules((at) => {
    if (!ALLOWED_AT_RULES.has(at.name.toLowerCase())) at.remove();
  });
  root.walkComments((c) => {
    c.remove();
  });
  root.walkDecls((decl) => {
    const value = decl.value;
    if (DANGEROUS_VALUE.test(value) || DANGEROUS_VALUE.test(decl.prop)) {
      decl.remove();
      return;
    }
    for (const m of value.matchAll(URL_FN)) {
      if (!ALLOWED_URL.test(m[2] ?? '')) {
        decl.remove();
        return;
      }
    }
  });
  root.walkRules((rule: Rule) => {
    const parent = rule.parent;
    if (parent?.type === 'atrule' && /keyframes$/i.test((parent as { name: string }).name)) return;
    rule.selectors = rule.selectors.map((sel) => {
      const s = sel.trim();
      if (s === ':root' || s === 'html' || s === 'body' || s === '*') return scope;
      return s.startsWith(scope) ? s : `${scope} ${s}`;
    });
  });
  const out = root.toString();
  return out.includes('</') ? out.replace(/<\//g, '') : out;
}
