'use client';

import { useEffect, useId, useRef, useState } from 'react';

/** Track an element's width so the SVG is drawn 1:1 and its text stays at a readable size. */
function useWidth(fallback = 640) {
  const ref = useRef<HTMLDivElement>(null);
  const [w, setW] = useState(fallback);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setW(Math.max(240, Math.round(e!.contentRect.width))));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, w] as const;
}

/**
 * Small, dependency-free SVG charts. Every chart is one series in one validated hue (no legend
 * needed), has a hover/focus tooltip and ships a table view, so nothing is conveyed by the
 * graphic alone.
 */
const SERIES = '#257de0';
const GRID = '#e5e7eb';
const AXIS_TEXT = '#4b5563';

export function Kpi({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="rounded-lg border border-border bg-background p-4">
      <dt className="text-xs font-medium text-slate-600">{label}</dt>
      <dd className="mt-1 text-2xl font-semibold tabular-nums">{value}</dd>
      {hint && <dd className="mt-0.5 text-xs text-slate-600">{hint}</dd>}
    </div>
  );
}

export const fmtPct = (v: number | null | undefined) =>
  v === null || v === undefined ? '—' : `${v}%`;
export const fmtNum = (v: number | null | undefined) =>
  v === null || v === undefined ? '—' : v.toLocaleString();
export function fmtSeconds(s: number | null | undefined) {
  if (s === null || s === undefined) return '—';
  const m = Math.floor(s / 60);
  return m ? `${m}m ${Math.round(s % 60)}s` : `${Math.round(s)}s`;
}

function niceMax(v: number) {
  if (v <= 4) return 4;
  const p = 10 ** Math.floor(Math.log10(v));
  const n = [1, 2, 2.5, 5, 10].find((k) => k * p >= v)!;
  return n * p;
}

function TableView({
  caption,
  head,
  rows,
}: {
  caption: string;
  head: [string, string];
  rows: [string, string][];
}) {
  return (
    <details className="mt-2 text-sm">
      <summary className="cursor-pointer text-slate-600">Show as table</summary>
      <table className="mt-2 w-full max-w-md text-left">
        <caption className="sr-only">{caption}</caption>
        <thead>
          <tr className="text-slate-600">
            <th className="py-1 font-medium">{head[0]}</th>
            <th className="py-1 text-right font-medium">{head[1]}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(([a, b]) => (
            <tr key={a} className="border-t border-border">
              <td className="py-1">{a}</td>
              <td className="py-1 text-right tabular-nums">{b}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </details>
  );
}

export interface Datum {
  key: string;
  label: string;
  value: number;
  detail?: string;
}

/** Vertical bars over a category/time axis (e.g. views per day). */
export function BarChart({
  title,
  data,
  valueName,
  height = 160,
}: {
  title: string;
  data: Datum[];
  valueName: string;
  height?: number;
}) {
  const [hover, setHover] = useState<number | null>(null);
  const id = useId();
  const [box, W] = useWidth();
  const pad = { l: 32, r: 8, t: 8, b: 22 };
  const max = niceMax(Math.max(0, ...data.map((d) => d.value)));
  const plotW = W - pad.l - pad.r;
  const plotH = height - pad.t - pad.b;
  const step = plotW / Math.max(data.length, 1);
  const barW = Math.max(2, step - 2); // 2px surface gap between bars
  const y = (v: number) => pad.t + plotH - (v / max) * plotH;
  const labelEvery = Math.ceil(data.length / Math.max(2, Math.floor(W / 80)));
  const h = hover === null ? null : data[hover];
  return (
    <figure aria-labelledby={id} className="relative">
      <figcaption id={id} className="mb-2 text-sm font-medium">
        {title}
      </figcaption>
      <div ref={box}>
        <svg
          viewBox={`0 0 ${W} ${height}`}
          height={height}
          className="w-full"
          role="img"
          aria-label={`${title}. Use the table view for exact values.`}
          onMouseLeave={() => setHover(null)}
        >
          {[0, 0.5, 1].map((f) => (
            <g key={f}>
              <line x1={pad.l} x2={W - pad.r} y1={y(max * f)} y2={y(max * f)} stroke={GRID} />
              <text
                x={pad.l - 6}
                y={y(max * f) + 4}
                textAnchor="end"
                fontSize="11"
                fill={AXIS_TEXT}
              >
                {fmtNum(max * f)}
              </text>
            </g>
          ))}
          {data.map((d, i) => {
            const x = pad.l + i * step + 1;
            const top = y(d.value);
            const bh = pad.t + plotH - top;
            const r = Math.min(4, barW / 2, bh);
            return (
              <g key={d.key} onMouseEnter={() => setHover(i)}>
                {/* hit target: the full column, larger than the mark */}
                <rect x={x - 1} y={pad.t} width={step} height={plotH} fill="transparent" />
                {d.value > 0 && (
                  <path
                    d={`M${x},${pad.t + plotH} V${top + r} Q${x},${top} ${x + r},${top} H${x + barW - r} Q${x + barW},${top} ${x + barW},${top + r} V${pad.t + plotH} Z`}
                    fill={SERIES}
                    opacity={hover === null || hover === i ? 1 : 0.55}
                  />
                )}
                {i % labelEvery === 0 && (
                  <text
                    x={x + barW / 2}
                    y={height - 6}
                    textAnchor="middle"
                    fontSize="11"
                    fill={AXIS_TEXT}
                  >
                    {d.label}
                  </text>
                )}
              </g>
            );
          })}
        </svg>
      </div>
      {h && (
        <div
          role="status"
          className="pointer-events-none absolute top-6 rounded-md border border-border bg-background px-2 py-1 text-xs shadow"
          style={{ left: `${Math.min(80, ((hover! + 0.5) / data.length) * 100)}%` }}
        >
          <div className="font-medium">{h.label}</div>
          <div>
            {fmtNum(h.value)} {valueName}
          </div>
          {h.detail && <div className="text-slate-600">{h.detail}</div>}
        </div>
      )}
      <TableView
        caption={title}
        head={['', valueName]}
        rows={data.map((d) => [d.label, `${fmtNum(d.value)}${d.detail ? ` (${d.detail})` : ''}`])}
      />
    </figure>
  );
}

/** Share of viewers still watching at each point of the video. */
export function RetentionChart({
  points,
}: {
  points: { pct: number; share: number | null; viewers: number }[];
}) {
  const [hover, setHover] = useState<number | null>(null);
  const id = useId();
  const [box, W] = useWidth();
  const H = 180;
  const pad = { l: 40, r: 12, t: 10, b: 24 };
  const plotW = W - pad.l - pad.r;
  const plotH = H - pad.t - pad.b;
  const x = (p: number) => pad.l + (p / 100) * plotW;
  const y = (s: number) => pad.t + plotH - (s / 100) * plotH;
  const pts = points.map((p) => [x(p.pct), y(p.share ?? 0)] as const);
  const line = pts.map(([a, b], i) => `${i ? 'L' : 'M'}${a},${b}`).join(' ');
  const h = hover === null ? null : points[hover];
  return (
    <figure aria-labelledby={id} className="relative">
      <figcaption id={id} className="mb-2 text-sm font-medium">
        Audience retention
      </figcaption>
      <div ref={box}>
        <svg
          viewBox={`0 0 ${W} ${H}`}
          height={H}
          className="w-full"
          role="img"
          aria-label="Audience retention: share of views that reached each point of the video. Use the table view for exact values."
          onMouseLeave={() => setHover(null)}
          onMouseMove={(e) => {
            const box = e.currentTarget.getBoundingClientRect();
            const px = ((e.clientX - box.left) / box.width) * W;
            const p = Math.round(((px - pad.l) / plotW) * 20) * 5;
            setHover(Math.max(0, Math.min(points.length - 1, p / 5)));
          }}
        >
          {[0, 50, 100].map((s) => (
            <g key={s}>
              <line x1={pad.l} x2={W - pad.r} y1={y(s)} y2={y(s)} stroke={GRID} />
              <text x={pad.l - 6} y={y(s) + 4} textAnchor="end" fontSize="11" fill={AXIS_TEXT}>
                {s}%
              </text>
            </g>
          ))}
          {[0, 25, 50, 75, 100].map((p) => (
            <text key={p} x={x(p)} y={H - 6} textAnchor="middle" fontSize="11" fill={AXIS_TEXT}>
              {p}%
            </text>
          ))}
          <path d={`${line} L${x(100)},${y(0)} L${x(0)},${y(0)} Z`} fill={SERIES} opacity={0.12} />
          <path d={line} fill="none" stroke={SERIES} strokeWidth={2} strokeLinejoin="round" />
          {h && (
            <>
              <line
                x1={x(h.pct)}
                x2={x(h.pct)}
                y1={pad.t}
                y2={pad.t + plotH}
                stroke={AXIS_TEXT}
                strokeDasharray="3 3"
              />
              <circle
                cx={x(h.pct)}
                cy={y(h.share ?? 0)}
                r={4}
                fill={SERIES}
                stroke="#fff"
                strokeWidth={2}
              />
            </>
          )}
        </svg>
      </div>
      {h && (
        <div
          role="status"
          className="pointer-events-none absolute top-6 rounded-md border border-border bg-background px-2 py-1 text-xs shadow"
          style={{ left: `${Math.min(78, h.pct)}%` }}
        >
          <div className="font-medium">{h.pct}% into the video</div>
          <div>
            {fmtPct(h.share)} of views ({fmtNum(h.viewers)})
          </div>
        </div>
      )}
      <TableView
        caption="Audience retention"
        head={['Point in video', 'Views still watching']}
        rows={points.map((p) => [`${p.pct}%`, `${fmtPct(p.share)} (${p.viewers})`])}
      />
    </figure>
  );
}

/** Horizontal share bars with direct labels (answer distributions). */
export function ShareBars({
  label,
  items,
}: {
  label: string;
  items: { id: string; label: string; count: number; share: number | null; correct?: boolean }[];
}) {
  return (
    <ul aria-label={label} className="space-y-1.5">
      {items.map((o) => (
        <li key={o.id} className="text-sm">
          <div className="flex justify-between gap-4">
            <span className="truncate">
              {o.label}
              {o.correct && (
                <span className="ml-1 text-xs font-medium text-emerald-800">(correct)</span>
              )}
            </span>
            <span className="tabular-nums text-slate-700">
              {fmtPct(o.share)} · {o.count}
            </span>
          </div>
          <div className="mt-0.5 h-2 rounded bg-slate-100" aria-hidden>
            <div
              className="h-2 rounded"
              style={{ width: `${o.share ?? 0}%`, background: SERIES }}
            />
          </div>
        </li>
      ))}
    </ul>
  );
}
