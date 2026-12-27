/** Editor for a strategy: buy and short rules with and / or, separate exit rules, stops, targets and limits. */

import { ArrowLeftRight, Plus, Trash2, TriangleAlert } from 'lucide-react';
import { useId, type ReactNode } from 'react';
import { NumberField, SelectField, type ChoiceOption } from '@/components/common';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import type { StopSpec } from '@/engine/strategyAst';
import { checkStrategy, EXIT_FIELDS, fieldValue, mirrorSide, RULE_KINDS, ruleKind, withField, withOp, type NumberField as Field } from '@/engine/ruleCatalog';
import type { Rules, SideRules, Strategy } from '@/types/strategy';
import type { CmpOp, Condition } from '@/types/trading';

const GROUPS = [...new Set(RULE_KINDS.map((kind) => kind.group))];

function ConditionRow({ condition, onChange, onRemove, disabled }: { condition: Condition; onChange: (next: Condition) => void; onRemove: () => void; disabled: boolean }): JSX.Element {
  const kind = ruleKind(condition);
  return (
    <div className="flex flex-wrap items-end gap-2">
      <Select value={kind.id} onValueChange={(id) => onChange((RULE_KINDS.find((entry) => entry.id === id) ?? kind).create())} disabled={disabled}>
        <SelectTrigger aria-label="Condition" className="w-full data-[size=default]:h-9 sm:w-[270px]">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {GROUPS.map((group) => (
            <SelectGroup key={group}>
              <SelectLabel>{group}</SelectLabel>
              {RULE_KINDS.filter((entry) => entry.group === group).map((entry) => (
                <SelectItem key={entry.id} value={entry.id}>
                  {entry.label}
                </SelectItem>
              ))}
            </SelectGroup>
          ))}
        </SelectContent>
      </Select>
      <Select value={condition.op} onValueChange={(op) => onChange(withOp(condition, op as CmpOp))} disabled={disabled}>
        <SelectTrigger aria-label="Comparison" className="w-[140px] data-[size=default]:h-9">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {kind.ops.map((op) => (
            <SelectItem key={op.value} value={op.value}>
              {op.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {kind.choices.map((choice) => (
        <SelectField
          key={choice.key}
          label={choice.label}
          value={String((condition as unknown as Record<string, unknown>)[choice.key])}
          options={choice.options}
          onChange={(value) => onChange(withField(condition, choice.key, value))}
          disabled={disabled}
          triggerClassName="min-w-[84px]"
        />
      ))}
      {kind.fields.map((field) => (
        <RuleNumber key={`${kind.id}.${field.key}`} field={field} value={fieldValue(condition, field.key)} onChange={(value) => onChange(withField(condition, field.key, value))} disabled={disabled} />
      ))}
      <Button variant="outline" className="h-9" onClick={onRemove} disabled={disabled} aria-label="Remove this condition">
        <Trash2 /> Remove
      </Button>
    </div>
  );
}

/** A number of the strategy. Lengths and candle counts are whole numbers. */
function RuleNumber({ field, value, onChange, disabled, suffix }: { field: Field; value: number; onChange: (value: number) => void; disabled: boolean; suffix?: string }): JSX.Element {
  return (
    <NumberField
      label={field.label}
      value={value}
      min={field.min}
      max={field.max}
      step={field.step}
      suffix={suffix}
      onChange={(next) => onChange(field.step === 1 && field.key !== 'level' ? Math.round(next) : next)}
      disabled={disabled}
      className="w-[96px]"
    />
  );
}

/** "Any of these blocks", where each block is "all of these conditions". */
function RulesEditor({ rules, onChange, fresh, empty, disabled }: { rules: Rules; onChange: (next: Rules) => void; fresh: () => Condition; empty: string; disabled: boolean }): JSX.Element {
  const setBlock = (index: number, block: Condition[]): void => onChange(block.length > 0 ? rules.map((entry, i) => (i === index ? block : entry)) : rules.filter((_, i) => i !== index));
  return (
    <div className="space-y-2">
      {rules.length === 0 && <p className="text-sm text-muted-foreground">{empty}</p>}
      {rules.map((block, b) => (
        // Blocks and conditions have no identity of their own; the index is what the edits refer to.
        <div key={b} className="space-y-2">
          {b > 0 && <div className="text-xs font-semibold text-primary">or</div>}
          <div className="space-y-3 rounded-lg border border-border p-3">
            {block.map((condition, i) => (
              <div key={i} className="space-y-3">
                {i > 0 && <div className="text-xs font-semibold text-muted-foreground">and</div>}
                <ConditionRow
                  condition={condition}
                  onChange={(next) => setBlock(b, block.map((entry, k) => (k === i ? next : entry)))}
                  onRemove={() => setBlock(b, block.filter((_, k) => k !== i))}
                  disabled={disabled}
                />
              </div>
            ))}
            <Button variant="ghost" size="sm" onClick={() => setBlock(b, [...block, fresh()])} disabled={disabled}>
              <Plus /> And
            </Button>
          </div>
        </div>
      ))}
      <Button variant="outline" size="sm" onClick={() => onChange([...rules, [fresh()]])} disabled={disabled}>
        <Plus /> {rules.length === 0 ? 'Add a condition' : 'Or'}
      </Button>
    </div>
  );
}

function Toggle({ label, checked, onChange, disabled, children }: { label: string; checked: boolean; onChange: (checked: boolean) => void; disabled: boolean; children?: ReactNode }): JSX.Element {
  const id = useId();
  return (
    <div className="flex flex-wrap items-end gap-x-4 gap-y-2">
      <div className="flex h-9 min-w-[190px] items-center gap-2">
        <Switch id={id} checked={checked} onCheckedChange={onChange} disabled={disabled} />
        <Label htmlFor={id} className="text-sm">
          {label}
        </Label>
      </div>
      {checked && children}
    </div>
  );
}

const DISTANCES: ChoiceOption<'none' | StopSpec['kind']>[] = [
  { value: 'none', label: 'None' },
  { value: 'percent', label: 'Percent' },
  { value: 'atr', label: 'Multiple of ATR' },
];

function DistanceField({ label, value, onChange, multiple, disabled }: { label: string; value: StopSpec | null; onChange: (next: StopSpec | null) => void; multiple: number; disabled: boolean }): JSX.Element {
  return (
    <div className="flex flex-wrap items-end gap-2">
      <SelectField
        label={label}
        value={value?.kind ?? 'none'}
        options={DISTANCES}
        onChange={(kind) => onChange(kind === 'none' ? null : kind === 'percent' ? { kind, pct: multiple * 2.5 } : { kind, period: 14, mult: multiple })}
        disabled={disabled}
        triggerClassName="min-w-[150px]"
      />
      {value?.kind === 'percent' && <RuleNumber field={{ ...EXIT_FIELDS.percent, label: 'Distance' }} suffix="%" value={value.pct} onChange={(pct) => onChange({ ...value, pct })} disabled={disabled} />}
      {value?.kind === 'atr' && (
        <>
          <RuleNumber field={EXIT_FIELDS.atrMult} value={value.mult} onChange={(mult) => onChange({ ...value, mult })} disabled={disabled} />
          <RuleNumber field={EXIT_FIELDS.atrPeriod} value={value.period} onChange={(period) => onChange({ ...value, period })} disabled={disabled} />
        </>
      )}
    </div>
  );
}

const NEW_CONDITION = (): Condition => ({ ind: 'PRICE_MA', maType: 'EMA', period: 200, op: 'gt' });

export default function RuleBuilder({ strategy, onChange, disabled }: { strategy: Strategy; onChange: (next: Strategy) => void; disabled: boolean }): JSX.Element {
  const patch = (next: Partial<Strategy>): void => onChange({ ...strategy, ...next });
  const { errors, warnings } = checkStrategy(strategy);
  const start = (side: 'long' | 'short'): SideRules => {
    const other = strategy[side === 'long' ? 'short' : 'long'];
    return other ? mirrorSide(other) : { entry: [[NEW_CONDITION()]], exit: [] };
  };
  const side = (key: 'long' | 'short'): JSX.Element => {
    const rules = strategy[key];
    const other = strategy[key === 'long' ? 'short' : 'long'];
    const isLong = key === 'long';
    return (
      <section className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Toggle label={isLong ? 'Buy when prices should rise' : 'Short when prices should fall'} checked={rules !== null} onChange={(on) => patch({ [key]: on ? start(key) : null })} disabled={disabled} />
          {rules && other && (
            <Button variant="ghost" size="sm" onClick={() => patch({ [key]: mirrorSide(other) })} disabled={disabled} title="Replace these rules with the opposite of the other side's">
              <ArrowLeftRight /> Mirror the {isLong ? 'short' : 'buy'} rules
            </Button>
          )}
        </div>
        {rules && (
          <div className="grid gap-4 xl:grid-cols-2">
            <div className="space-y-2">
              <h3 className="text-sm font-medium">{isLong ? 'Buy when' : 'Short when'}</h3>
              <RulesEditor rules={rules.entry} onChange={(entry) => patch({ [key]: { ...rules, entry } })} fresh={NEW_CONDITION} empty="No condition yet." disabled={disabled} />
            </div>
            <div className="space-y-2">
              <h3 className="text-sm font-medium">{isLong ? 'Sell when (optional)' : 'Buy back when (optional)'}</h3>
              <RulesEditor
                rules={rules.exit}
                onChange={(exit) => patch({ [key]: { ...rules, exit } })}
                fresh={() => ({ ind: 'PRICE_MA', maType: 'EMA', period: 50, op: isLong ? 'cross_below' : 'cross_above' })}
                empty="No exit rule: only the limits below close a trade."
                disabled={disabled}
              />
            </div>
          </div>
        )}
      </section>
    );
  };

  return (
    <div className="space-y-5">
      {side('long')}
      {side('short')}
      <section className="space-y-3">
        <h3 className="text-sm font-medium">Limits on every trade</h3>
        <div className="flex flex-wrap items-end gap-x-6 gap-y-3">
          <DistanceField label="Stop loss" value={strategy.stop} multiple={2} onChange={(stop) => patch({ stop, ...(stop || strategy.trailing ? {} : { breakevenR: null }) })} disabled={disabled} />
          <DistanceField label="Profit target" value={strategy.target} multiple={4} onChange={(target) => patch({ target })} disabled={disabled} />
        </div>
        <Toggle label="Trailing stop" checked={strategy.trailing !== null} onChange={(on) => patch({ trailing: on ? { period: 14, mult: 3 } : null, ...(on || strategy.stop ? {} : { breakevenR: null }) })} disabled={disabled}>
          {strategy.trailing && (
            <>
              <RuleNumber field={EXIT_FIELDS.atrMult} value={strategy.trailing.mult} onChange={(mult) => patch({ trailing: { ...strategy.trailing!, mult } })} disabled={disabled} />
              <RuleNumber field={EXIT_FIELDS.atrPeriod} value={strategy.trailing.period} onChange={(period) => patch({ trailing: { ...strategy.trailing!, period } })} disabled={disabled} />
            </>
          )}
        </Toggle>
        {(strategy.stop || strategy.trailing) && (
          <Toggle label="Move stop to entry" checked={strategy.breakevenR !== null} onChange={(on) => patch({ breakevenR: on ? 1 : null })} disabled={disabled}>
            <RuleNumber field={{ ...EXIT_FIELDS.breakevenR, label: 'After a gain of' }} suffix="× risk" value={strategy.breakevenR ?? 1} onChange={(breakevenR) => patch({ breakevenR })} disabled={disabled} />
          </Toggle>
        )}
        <Toggle label="Time limit" checked={strategy.timeStop !== null} onChange={(on) => patch({ timeStop: on ? 30 : null })} disabled={disabled}>
          <RuleNumber field={EXIT_FIELDS.timeStop} value={strategy.timeStop ?? 30} onChange={(timeStop) => patch({ timeStop })} disabled={disabled} />
        </Toggle>
      </section>
      {(errors.length > 0 || warnings.length > 0) && (
        <ul className="space-y-1 text-sm">
          {[...errors, ...warnings].map((text, i) => (
            <li key={text} className={i < errors.length ? 'flex gap-2 text-down' : 'flex gap-2 text-warn'}>
              <TriangleAlert className="mt-0.5 size-4 shrink-0" /> {text}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
