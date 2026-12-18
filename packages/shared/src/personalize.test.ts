import { describe, expect, it } from 'vitest';
import {
  buildMergeContext,
  csvCell,
  escapeHtml,
  hasMergeTags,
  parseCsv,
  renderMergeTags,
  toCsv,
} from './personalize';

describe('personalization', () => {
  const ctx = buildMergeContext({
    viewer: { email: 'ada@example.com', name: 'Ada Lovelace', attributes: { plan: 'Pro' } },
    params: { utm_source: 'mail', ct_company: 'Analytical Engines' },
  });

  it('renders merge tags with fallbacks', () => {
    expect(renderMergeTags('Hi {{viewer.first_name}}!', ctx)).toBe('Hi Ada!');
    expect(renderMergeTags('{{ viewer.last_name }}', ctx)).toBe('Lovelace');
    expect(renderMergeTags('From {{account.company}}', ctx)).toBe('From Analytical Engines');
    expect(renderMergeTags('{{param.utm_source}}', ctx)).toBe('mail');
    expect(renderMergeTags('Hey {{viewer.nickname | there}}', ctx)).toBe('Hey there');
    expect(renderMergeTags('Hey {{viewer.nickname}}', ctx)).toBe('Hey ');
    expect(renderMergeTags('{{viewer.plan}} plan', ctx)).toBe('Pro plan');
    expect(renderMergeTags('{{secret.key}} {{viewer.__proto__}}', ctx)).toBe('{{secret.key}} ');
  });

  it('lets URL params override identity fields', () => {
    const c = buildMergeContext({ viewer: { name: 'Old Name' }, params: { first_name: 'Grace' } });
    expect(renderMergeTags('{{viewer.first_name}}', c)).toBe('Grace');
  });

  it('does not produce HTML', () => {
    const c = buildMergeContext({ params: { name: '<img src=x onerror=alert(1)>' } });
    const out = renderMergeTags('{{viewer.name}}', c);
    expect(escapeHtml(out)).toBe('&lt;img src=x onerror=alert(1)&gt;');
  });

  it('detects merge tags', () => {
    expect(hasMergeTags('Hello {{viewer.name}}')).toBe(true);
    expect(hasMergeTags('Hello')).toBe(false);
  });

  it('parses and writes CSV safely', () => {
    expect(parseCsv('email,name\r\nada@x.com,"Lovelace, Ada"\n"q""uote",b\n\n')).toEqual([
      ['email', 'name'],
      ['ada@x.com', 'Lovelace, Ada'],
      ['q"uote', 'b'],
    ]);
    expect(csvCell('=HYPERLINK("x")')).toBe(`"'=HYPERLINK(""x"")"`);
    expect(csvCell('-2+3')).toBe("'-2+3");
    expect(
      toCsv([
        ['a', 1],
        ['b,c', null],
      ]),
    ).toBe('a,1\r\n"b,c",\r\n');
  });
});
