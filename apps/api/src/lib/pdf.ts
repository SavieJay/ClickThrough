/**
 * A tiny, dependency-free PDF writer for completion certificates: one A4 landscape page
 * using the built-in Helvetica fonts (WinAnsi). Characters outside Latin-1 become "?".
 */
const W = 842;
const H = 595;

function pdfText(s: string): string {
  let out = '';
  for (const ch of s.normalize('NFC')) {
    const c = ch.codePointAt(0)!;
    const b =
      c <= 0xff && c >= 0x20 ? ch : c === 0x2019 ? "'" : c === 0x2013 || c === 0x2014 ? '-' : '?';
    out += b === '\\' || b === '(' || b === ')' ? `\\${b}` : b;
  }
  return out;
}

/** Approximate Helvetica width (em fraction per char) — good enough for centering. */
const width = (s: string, size: number, bold = false) => s.length * size * (bold ? 0.56 : 0.5);

function wrap(text: string, size: number, maxWidth: number): string[] {
  const lines: string[] = [];
  for (const para of text.split(/\n/)) {
    let line = '';
    for (const word of para.split(/\s+/).filter(Boolean)) {
      const next = line ? `${line} ${word}` : word;
      if (width(next, size) > maxWidth && line) {
        lines.push(line);
        line = word;
      } else line = next;
    }
    lines.push(line);
  }
  return lines.slice(0, 12);
}

export interface CertificateInput {
  title: string;
  body: string;
  name: string;
  issuer: string | null;
  date: string;
  score: string | null;
}

export function renderCertificatePdf(c: CertificateInput): Buffer {
  const ops: string[] = [];
  const centered = (s: string, y: number, size: number, bold = false) => {
    const x = Math.max(40, (W - width(s, size, bold)) / 2);
    ops.push(`BT /${bold ? 'F2' : 'F1'} ${size} Tf ${x.toFixed(1)} ${y} Td (${pdfText(s)}) Tj ET`);
  };
  // Border
  ops.push('0.31 0.27 0.9 RG 4 w 24 24 ' + (W - 48) + ' ' + (H - 48) + ' re S');
  ops.push('0.8 0.8 0.85 RG 1 w 34 34 ' + (W - 68) + ' ' + (H - 68) + ' re S');
  ops.push('0.1 0.1 0.15 rg');
  centered(c.title.slice(0, 80), 470, 34, true);
  if (c.name) centered(c.name.slice(0, 80), 400, 26, true);
  let y = 350;
  for (const line of wrap(c.body.slice(0, 1000), 14, W - 200)) {
    centered(line, y, 14);
    y -= 20;
  }
  const meta = [c.date, c.score, c.issuer ? `Issued by ${c.issuer}` : null]
    .filter(Boolean)
    .join('   ·   ');
  centered(meta.slice(0, 140), 90, 11);

  const content = ops.join('\n');
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${W} ${H}] /Resources << /Font << /F1 4 0 R /F2 5 0 R >> >> /Contents 6 0 R >>`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>',
    `<< /Length ${Buffer.byteLength(content, 'latin1')} >>\nstream\n${content}\nendstream`,
  ];
  let out = '%PDF-1.4\n%\xe2\xe3\xcf\xd3\n';
  const offsets: number[] = [];
  objects.forEach((o, i) => {
    offsets.push(Buffer.byteLength(out, 'latin1'));
    out += `${i + 1} 0 obj\n${o}\nendobj\n`;
  });
  const xref = Buffer.byteLength(out, 'latin1');
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const off of offsets) out += `${String(off).padStart(10, '0')} 00000 n \n`;
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}
