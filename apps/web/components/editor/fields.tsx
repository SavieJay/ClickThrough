'use client';

import { useEffect, useId, useState } from 'react';
import { ChevronDown, Crosshair } from 'lucide-react';
import { formatTimecode, parseTimecode } from '@/lib/timecode';
import { cn } from '@/lib/utils';

const input =
  'h-8 w-full rounded-md border border-border bg-background px-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring';

export function Row({ children, className }: { children: React.ReactNode; className?: string }) {
  return <div className={cn('grid grid-cols-2 gap-2', className)}>{children}</div>;
}

export function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <fieldset className="flex flex-col gap-2 border-t border-border pt-3">
      <legend className="pr-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
        {title}
      </legend>
      {children}
    </fieldset>
  );
}

export function TextField(props: {
  label: string;
  value: string | null | undefined;
  onChange: (v: string) => void;
  placeholder?: string;
  type?: string;
  hint?: string;
}) {
  const id = useId();
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={id} className="text-xs font-medium">
        {props.label}
      </label>
      <input
        id={id}
        type={props.type ?? 'text'}
        className={input}
        value={props.value ?? ''}
        placeholder={props.placeholder}
        onChange={(e) => props.onChange(e.target.value)}
      />
      {props.hint && <span className="text-[11px] text-muted-foreground">{props.hint}</span>}
    </div>
  );
}

export function TextArea(props: {
  label: string;
  value: string | null | undefined;
  onChange: (v: string) => void;
  rows?: number;
  hint?: string;
  mono?: boolean;
}) {
  const id = useId();
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={id} className="text-xs font-medium">
        {props.label}
      </label>
      <textarea
        id={id}
        rows={props.rows ?? 3}
        className={cn(input, 'h-auto py-1', props.mono && 'font-mono text-xs')}
        value={props.value ?? ''}
        onChange={(e) => props.onChange(e.target.value)}
      />
      {props.hint && <span className="text-[11px] text-muted-foreground">{props.hint}</span>}
    </div>
  );
}

export function NumberField(props: {
  label: string;
  value: number | null | undefined;
  onChange: (v: number) => void;
  min?: number;
  max?: number;
  step?: number;
  suffix?: string;
}) {
  const id = useId();
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={id} className="text-xs font-medium">
        {props.label}
        {props.suffix && (
          <span className="font-normal text-muted-foreground"> ({props.suffix})</span>
        )}
      </label>
      <input
        id={id}
        type="number"
        className={input}
        value={props.value ?? ''}
        min={props.min}
        max={props.max}
        step={props.step ?? 1}
        onChange={(e) => {
          const n = Number(e.target.value);
          if (e.target.value !== '' && !Number.isNaN(n)) props.onChange(n);
        }}
      />
    </div>
  );
}

export function Toggle(props: {
  label: string;
  checked: boolean;
  onChange: (v: boolean) => void;
  hint?: string;
}) {
  const id = useId();
  return (
    <div className="flex items-start gap-2">
      <input
        id={id}
        type="checkbox"
        className="mt-0.5 h-4 w-4"
        checked={props.checked}
        aria-describedby={props.hint ? `${id}-hint` : undefined}
        onChange={(e) => props.onChange(e.target.checked)}
      />
      <div className="text-sm leading-tight">
        <label htmlFor={id}>{props.label}</label>
        {props.hint && (
          <span id={`${id}-hint`} className="block text-[11px] text-muted-foreground">
            {props.hint}
          </span>
        )}
      </div>
    </div>
  );
}

export function SelectField<T extends string>(props: {
  label: string;
  value: T;
  options: { value: T; label: string }[];
  onChange: (v: T) => void;
}) {
  const id = useId();
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={id} className="text-xs font-medium">
        {props.label}
      </label>
      <select
        id={id}
        className={input}
        value={props.value}
        onChange={(e) => props.onChange(e.target.value as T)}
      >
        {props.options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    </div>
  );
}

export function ColorField(props: {
  label: string;
  value: string | undefined;
  onChange: (v: string) => void;
}) {
  const id = useId();
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={id} className="text-xs font-medium">
        {props.label}
      </label>
      <div className="flex gap-1">
        <input
          id={id}
          type="color"
          className="h-8 w-10 rounded border border-border"
          value={/^#[0-9a-f]{6}$/i.test(props.value ?? '') ? props.value : '#000000'}
          onChange={(e) => props.onChange(e.target.value)}
        />
        <input
          aria-label={`${props.label} value`}
          className={input}
          value={props.value ?? ''}
          onChange={(e) => props.onChange(e.target.value)}
          placeholder="auto"
        />
      </div>
    </div>
  );
}

/** A collapsible panel section. Children render only while open. */
export function Disclosure(props: {
  title: string;
  open: boolean;
  onToggle: () => void;
  summary?: string;
  children: React.ReactNode;
}) {
  const id = useId();
  return (
    <section className="border-b border-border">
      <h3>
        <button
          id={`${id}-h`}
          type="button"
          aria-expanded={props.open}
          aria-controls={id}
          onClick={props.onToggle}
          className="flex w-full items-center justify-between gap-2 px-3 py-2.5 text-left text-sm font-semibold hover:bg-muted/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        >
          <span>{props.title}</span>
          <span className="flex min-w-0 items-center gap-2">
            {props.summary && !props.open && (
              <span className="truncate text-[11px] font-normal text-muted-foreground">
                {props.summary}
              </span>
            )}
            <ChevronDown
              aria-hidden
              className={cn('h-4 w-4 shrink-0 transition-transform', props.open && 'rotate-180')}
            />
          </span>
        </button>
      </h3>
      <div
        id={id}
        role="group"
        aria-labelledby={`${id}-h`}
        hidden={!props.open}
        className="flex flex-col gap-3 px-3 pb-4 pt-1"
      >
        {props.open && props.children}
      </div>
    </section>
  );
}

/** A time input in m:ss.t with a button that takes the editor's playhead. */
export function TimeField(props: {
  label: string;
  value: number;
  onChange: (v: number) => void;
  playhead?: number;
  min?: number;
  max?: number;
}) {
  const id = useId();
  const [text, setText] = useState(formatTimecode(props.value));
  const [bad, setBad] = useState(false);
  useEffect(() => {
    setText(formatTimecode(props.value));
    setBad(false);
  }, [props.value]);
  const clamp = (n: number) =>
    Math.min(props.max ?? Number.POSITIVE_INFINITY, Math.max(props.min ?? 0, n));
  const commit = () => {
    const n = parseTimecode(text);
    if (n === null) {
      setBad(true);
      return;
    }
    const v = clamp(n);
    setText(formatTimecode(v));
    setBad(false);
    if (v !== props.value) props.onChange(v);
  };
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={id} className="text-xs font-medium">
        {props.label}
      </label>
      <div className="flex gap-1">
        <input
          id={id}
          inputMode="decimal"
          className={cn(input, 'font-mono tabular-nums', bad && 'border-destructive')}
          value={text}
          aria-invalid={bad || undefined}
          aria-describedby={bad ? `${id}-err` : undefined}
          onChange={(e) => setText(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => e.key === 'Enter' && commit()}
        />
        {props.playhead !== undefined && (
          <button
            type="button"
            className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md border border-border hover:bg-muted"
            aria-label={`Set ${props.label.toLowerCase()} to the playhead`}
            title="Use the playhead position"
            onClick={() => props.onChange(clamp(Math.round(props.playhead! * 10) / 10))}
          >
            <Crosshair className="h-3.5 w-3.5" aria-hidden />
          </button>
        )}
      </div>
      {bad && (
        <span id={`${id}-err`} className="text-[11px] text-destructive">
          Use minutes:seconds, like 1:05.5
        </span>
      )}
    </div>
  );
}
