/**
 * App-level building blocks composed from shadcn/ui primitives (`@/components/ui/*`): section
 * panels, field labels, single-choice toggle groups, numeric inputs, status badges, step headers,
 * info tooltips, line keys and sparklines. Nothing here draws a raw control: every interactive
 * element is a shadcn/ui primitive styled with the theme's semantic tokens.
 */

import { Info } from 'lucide-react';
import { useEffect, useId, useState, type ReactNode } from 'react';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Slider } from '@/components/ui/slider';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { cn } from '@/lib/utils';

/* -------------------------------------------------------------------------- */

export function FieldLabel({ children, htmlFor }: { children: ReactNode; htmlFor?: string }): JSX.Element {
  return (
    <Label htmlFor={htmlFor} className="mb-1.5 block text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
      {children}
    </Label>
  );
}

/* -------------------------------------------------------------------------- */

interface SegmentedProps<T extends string> {
  options: readonly { value: T; label: string; disabled?: boolean; title?: string }[];
  value: T;
  onChange: (value: T) => void;
  ariaLabel: string;
  disabled?: boolean;
  size?: 'sm' | 'md';
}

/** Single-choice control: a shadcn ToggleGroup that never lets the selection become empty. */
export function Segmented<T extends string>({ options, value, onChange, ariaLabel, disabled = false, size = 'md' }: SegmentedProps<T>): JSX.Element {
  return (
    <ToggleGroup
      type="single"
      variant="outline"
      size={size === 'sm' ? 'sm' : 'default'}
      value={value}
      onValueChange={(next) => {
        if (next) onChange(next as T);
      }}
      aria-label={ariaLabel}
      disabled={disabled}
      className="flex-wrap"
    >
      {options.map((option) => (
        <ToggleGroupItem
          key={option.value}
          value={option.value}
          title={option.title}
          disabled={option.disabled}
          className="data-[state=on]:border-primary/60 data-[state=on]:bg-primary/15 data-[state=on]:text-foreground"
        >
          {option.label}
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  );
}

/* -------------------------------------------------------------------------- */

interface NumberFieldProps {
  label: string;
  value: number;
  onChange: (value: number) => void;
  min: number;
  max: number;
  step?: number;
  prefix?: string;
  suffix?: string;
  disabled?: boolean;
  className?: string;
}

/**
 * Numeric shadcn Input that tolerates intermediate typing states ("", "0.", "-") and only reports
 * valid, in-range numbers to its parent.
 */
export function NumberField({ label, value, onChange, min, max, step, prefix, suffix, disabled = false, className }: NumberFieldProps): JSX.Element {
  const id = useId();
  const [draft, setDraft] = useState(String(value));

  useEffect(() => {
    setDraft((current) => (Number(current) === value ? current : String(value)));
  }, [value]);

  const parsed = Number(draft);
  const invalid = draft.trim() === '' || !Number.isFinite(parsed) || parsed < min || parsed > max;

  return (
    <div className={className}>
      <FieldLabel htmlFor={id}>{label}</FieldLabel>
      <div className="flex items-center gap-1.5">
        {prefix && <span className="text-sm text-muted-foreground">{prefix}</span>}
        <Input
          id={id}
          type="number"
          inputMode="decimal"
          value={draft}
          min={min}
          max={max}
          step={step}
          disabled={disabled}
          aria-invalid={invalid}
          onChange={(event) => {
            const text = event.target.value;
            setDraft(text);
            const next = Number(text);
            if (text.trim() !== '' && Number.isFinite(next) && next >= min && next <= max) onChange(next);
          }}
          onBlur={() => {
            if (invalid) setDraft(String(value));
          }}
          className="num h-9 min-w-0"
        />
        {suffix && <span className="whitespace-nowrap text-sm text-muted-foreground">{suffix}</span>}
      </div>
    </div>
  );
}

/* -------------------------------------------------------------------------- */

export interface ChoiceOption<T extends string> {
  value: T;
  label: string;
  disabled?: boolean;
  title?: string;
}

/** Labelled single choice from a list: a shadcn Select. */
export function SelectField<T extends string>({
  label,
  value,
  options,
  onChange,
  disabled = false,
  className,
  triggerClassName,
}: {
  label: string;
  value: T;
  options: readonly ChoiceOption<T>[];
  onChange: (value: T) => void;
  disabled?: boolean;
  className?: string;
  triggerClassName?: string;
}): JSX.Element {
  const id = useId();
  return (
    <div className={className}>
      <FieldLabel htmlFor={id}>{label}</FieldLabel>
      <Select value={value} onValueChange={(next) => onChange(next as T)} disabled={disabled}>
        <SelectTrigger id={id} aria-label={label} className={cn('min-w-[140px] data-[size=default]:h-9', triggerClassName)}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {options.map((option) => (
            <SelectItem key={option.value} value={option.value} disabled={option.disabled} title={option.title}>
              {option.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}

/** Labelled numeric range control: a shadcn Slider with its current value shown next to the label. */
export function SliderField({
  label,
  value,
  onChange,
  min,
  max,
  step,
  format,
  disabled = false,
  className,
  title,
}: {
  label: string;
  value: number;
  onChange: (value: number) => void;
  min: number;
  max: number;
  step: number;
  format: (value: number) => string;
  disabled?: boolean;
  className?: string;
  title?: string;
}): JSX.Element {
  const id = useId();
  return (
    <div className={cn('min-w-[180px]', className)} title={title}>
      <div className="mb-1.5 flex items-baseline justify-between gap-2">
        <Label htmlFor={id} className="text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
          {label}
        </Label>
        <span className="num text-xs font-semibold text-foreground">{format(value)}</span>
      </div>
      <Slider
        id={id}
        aria-label={label}
        value={[Math.min(max, Math.max(min, value))]}
        min={min}
        max={max}
        step={step}
        disabled={disabled}
        onValueChange={([next]) => {
          if (next !== undefined) onChange(Number(next.toFixed(6)));
        }}
        className="py-2.5"
      />
    </div>
  );
}

/* -------------------------------------------------------------------------- */

/** A label with an (i) icon whose Tooltip explains it – used for column headers and metric names. */
export function InfoTip({ children, tip, className }: { children: ReactNode; tip: ReactNode; className?: string }): JSX.Element {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span tabIndex={0} className={cn('inline-flex cursor-help items-center gap-1 outline-none', className)}>
          {children}
          <Info className="size-3 shrink-0 opacity-60" aria-hidden="true" />
        </span>
      </TooltipTrigger>
      <TooltipContent className="max-w-xs text-xs leading-relaxed">{tip}</TooltipContent>
    </Tooltip>
  );
}

/** Short stroke in a series colour – the legend / tooltip key for a line. */
export function LineKey({ color, dashed = false }: { color: string; dashed?: boolean }): JSX.Element {
  return (
    <span
      aria-hidden="true"
      className="inline-block h-0 w-4 shrink-0 rounded-full border-t-2"
      style={{ borderColor: color, borderTopStyle: dashed ? 'dashed' : 'solid' }}
    />
  );
}

/* -------------------------------------------------------------------------- */
