'use client';

import { useId } from 'react';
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
        onChange={(e) => props.onChange(e.target.checked)}
      />
      <label htmlFor={id} className="text-sm leading-tight">
        {props.label}
        {props.hint && (
          <span className="block text-[11px] text-muted-foreground">{props.hint}</span>
        )}
      </label>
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
