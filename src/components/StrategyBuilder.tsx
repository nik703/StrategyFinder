/**
 * "Test my own strategy": build one strategy from the engine's building blocks – a market idea, an
 * entry trigger, an optional filter, the exits and a time stop – and backtest it with exactly the
 * same checks as a strategy the search found (costs, minimum-trade gates, walk-forward folds,
 * parameter neighbourhood, Monte Carlo stress test, deflated Sharpe and the one-shot holdout).
 *
 * Every value comes from the engine's grids, so what is shown here is what gets tested. Edits that
 * would break the idea's rules or the parameter cap are refused with an explanation instead of
 * being silently changed.
 */

import { Info, RotateCcw, TriangleAlert, Wrench } from 'lucide-react';
import { useId, useState } from 'react';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Label } from '@/components/ui/label';
import { Separator } from '@/components/ui/separator';
import { Switch } from '@/components/ui/switch';
import { describeExit, describeLongEntry } from '@/engine/describe';
import {
  builderFilters,
  builderParameters,
  builderPartId,
  builderTriggers,
  countParameters,
  editManualGenome,
  FIXED_ATR_PERIOD,
  GRIDS,
  HYPOTHESES,
  parameterCap,
  staticGrids,
  TIME_STOP_GRID,
  withParameterValues,
  type BuilderParameter,
  type ManualEdit,
  type ParameterGroup,
} from '@/engine/genome';
import { builderLimits, settingsFrom, type RunConfig } from '@/lib/config';
import { manualGenomeFor } from '@/lib/manualStrategy';
import { cn } from '@/lib/utils';
import { HYPOTHESIS_IDS, TRADE_MODE_LABEL, type Condition, type Hypothesis, type MaType, type StrategyGenome } from '@/types/trading';
import { NumberField, Pill, Segmented, SelectField, type ChoiceOption } from './common';

interface StrategyBuilderProps {
  config: RunConfig;
  onChange: (patch: Partial<RunConfig>) => void;
  disabled: boolean;
  /** Where the builder is shown: a plain backtest, or the finder page with its robustness checks. */
  variant?: 'backtest' | 'checks';
}

type Notice = { tone: 'warn' | 'info'; text: string } | null;

const NONE = 'none';

/** The moving-average type of a condition, when it has one the user may choose. */
function maTypeOf(c: Condition | undefined): MaType | null {
  if (!c) return null;
  if (c.ind === 'PRICE_MA' || c.ind === 'MA_SLOPE' || c.ind === 'PULLBACK') return c.maType;
  if (c.ind === 'MA_CROSS') return c.fastType;
  return null;
}

function withMaType(c: Condition, type: MaType): Condition {
  if (c.ind === 'PRICE_MA' || c.ind === 'MA_SLOPE' || c.ind === 'PULLBACK') return { ...c, maType: type };
  // A crossover keeps both averages the same type, so the rule stays one idea.
  if (c.ind === 'MA_CROSS') return { ...c, fastType: type, slowType: type };
  return c;
}

const fmtOption = (value: number): string => String(Number(value.toFixed(4)));

function SectionTitle({ children }: { children: string }): JSX.Element {
  return <h3 className="text-xs font-semibold uppercase tracking-wider text-secondary-foreground">{children}</h3>;
}

function SwitchRow({
  label,
  hint,
  checked,
  onChange,
  disabled,
}: {
  label: string;
  hint: string;
  checked: boolean;
  onChange: (on: boolean) => void;
  disabled: boolean;
}): JSX.Element {
  const id = useId();
  return (
    <div className="flex items-start justify-between gap-3">
      <div className="min-w-0">
        <Label htmlFor={id} className="text-sm text-foreground">
          {label}
        </Label>
        <p className="text-xs text-muted-foreground">{hint}</p>
      </div>
      <Switch id={id} checked={checked} onCheckedChange={onChange} disabled={disabled} />
    </div>
  );
}

export default function StrategyBuilder({ config, onChange, disabled, variant = 'checks' }: StrategyBuilderProps): JSX.Element {
  const [notice, setNotice] = useState<Notice>(null);
  const limits = builderLimits(config);
  const mode = config.tradeMode;
  const h = config.hypothesis;
  const idea = HYPOTHESES[h];
  const genome = manualGenomeFor(config);

  const ideaOptions: ChoiceOption<Hypothesis>[] = HYPOTHESIS_IDS.map((id) => ({ value: id, label: HYPOTHESES[id].label }));
  const pickIdea = (next: Hypothesis): void => {
    setNotice(null);
    onChange({ hypothesis: next, manualGenome: null });
  };

  const header = (
    <CardHeader className="border-b">
      <CardTitle className="flex items-center gap-2 text-sm">
        <Wrench className="size-4 text-primary" /> Strategy builder
      </CardTitle>
      <CardDescription className="text-xs">
        Pick one entry trigger, an optional filter and your exits.
        {variant === 'checks' && ' It is backtested exactly like a found strategy: the same costs, gates, stress test and one-shot holdout.'}
      </CardDescription>
      <CardAction>
        <Button
          variant="ghost"
          size="sm"
          disabled={disabled}
          onClick={() => {
            setNotice(null);
            onChange({ manualGenome: null });
          }}
        >
          <RotateCcw /> Start over
        </Button>
      </CardAction>
    </CardHeader>
  );

  if (genome === null) {
    return (
      <Card className="gap-4">
        {header}
        <CardContent className="space-y-3">
          <SelectField label="Market idea" value={h} options={ideaOptions} onChange={pickIdea} disabled={disabled} triggerClassName="w-full" />
          <Alert className="border-warn/40 bg-warn/10 text-warn">
            <TriangleAlert />
            <AlertDescription className="text-current">
              {idea.label} needs a slow trend filter, and this timeframe and history are too short for one. Pick a longer history or another idea.
            </AlertDescription>
          </Alert>
        </CardContent>
      </Card>
    );
  }

  const commit = (result: ManualEdit, adjustedNote = 'Adjusted to the nearest setting the engine supports.'): void => {
    if (!result.ok) {
      setNotice({ tone: 'warn', text: result.reason });
      return;
    }
    onChange({ manualGenome: result.genome });
    setNotice(result.adjusted ? { tone: 'info', text: adjustedNote } : null);
  };
  const edit = (change: (draft: StrategyGenome) => void, adjustedNote?: string): void => commit(editManualGenome(genome, mode, limits, change), adjustedNote);

  const [trigger, filter] = genome.longEntry.conditions;
  const triggers = builderTriggers(h, limits);
  const filters = builderFilters(h, trigger, mode, limits);
  const triggerId = builderPartId(trigger, h, 'trigger', limits) ?? triggers[0]?.id ?? '';
  const filterId = filter ? (builderPartId(filter, h, 'filter', limits) ?? NONE) : NONE;
  const parameters = builderParameters(genome, limits);
  const count = countParameters(genome, limits);
  const cap = parameterCap(genome);
  const exit = genome.exit;
  const entryText = describeLongEntry(genome);
  const exitText = describeExit(genome, settingsFrom(config));

  const pickTrigger = (id: string): void => {
    const part = triggers.find((entry) => entry.id === id);
    if (!part) return;
    const allowed = builderFilters(h, part.condition, mode, limits);
    const keep = filter && allowed.some((entry) => entry.id === filterId) ? filter : idea.filterRequired ? allowed[0]?.condition : undefined;
    edit((draft) => {
      draft.longEntry.conditions = keep ? [part.condition, keep] : [part.condition];
    });
  };

  const pickFilter = (id: string): void => {
    if (id === NONE) {
      edit((draft) => {
        draft.longEntry.conditions = [draft.longEntry.conditions[0]];
      });
      return;
    }
    const part = filters.find((entry) => entry.id === id);
    if (part) edit((draft) => (draft.longEntry.conditions = [draft.longEntry.conditions[0], part.condition]));
  };

  const setMaType = (slot: 0 | 1, type: MaType): void =>
    edit((draft) => {
      draft.longEntry.conditions[slot] = withMaType(draft.longEntry.conditions[slot], type);
    });

  const setParameter = (parameter: BuilderParameter, value: number): void => {
    const next = withParameterValues(genome, mode, limits, [[parameter.index, value]]);
    if (next === null) {
      setNotice({
        tone: 'warn',
        text: `${parameter.label} ${fmtOption(value)} does not fit the rest of the strategy (for example, a fast period must stay below the slow one).`,
      });
      return;
    }
    setNotice(null);
    onChange({ manualGenome: next });
  };

  const parameterFields = (group: ParameterGroup, skip: (p: BuilderParameter) => boolean = () => false): JSX.Element[] =>
    parameters
      .filter((p) => p.group === group && !skip(p))
      .map((p) =>
        p.fine ? (
          <NumberField
            key={`${p.index}-${p.label}`}
            label={p.label}
            value={p.value}
            min={p.options[0]}
            max={p.options[p.options.length - 1]}
            step={1}
            disabled={disabled}
            onChange={(value) => {
              if (Number.isInteger(value)) setParameter(p, value);
            }}
          />
        ) : (
          <SelectField
            key={`${p.index}-${p.label}`}
            label={p.label}
            value={fmtOption(p.value)}
            options={p.options.map((value) => ({ value: fmtOption(value), label: fmtOption(value) }))}
            onChange={(value) => setParameter(p, Number(value))}
            disabled={disabled}
            triggerClassName="w-full min-w-0"
          />
        ),
      );

  const maToggle = (slot: 0 | 1): JSX.Element | null => {
    const type = maTypeOf(genome.longEntry.conditions[slot]);
    if (type === null) return null;
    return (
      <div>
        <div className="mb-1.5 text-[11px] font-medium uppercase tracking-wider text-muted-foreground">Average type</div>
        <Segmented<MaType>
          size="sm"
          ariaLabel={slot === 0 ? 'Trigger moving-average type' : 'Filter moving-average type'}
          options={[
            { value: 'EMA', label: 'EMA' },
            { value: 'SMA', label: 'SMA' },
          ]}
          value={type}
          onChange={(next) => setMaType(slot, next)}
          disabled={disabled}
        />
      </div>
    );
  };

  const grids = staticGrids(limits);
  const pickExitMode = (next: 'dynamic' | 'static'): void =>
    edit((draft) => {
      draft.exit =
        next === 'static'
          ? { mode: 'static', stopLossPct: grids.stopLossPct[2], takeProfitPct: grids.takeProfitPct[3], breakeven: false }
          : {
              mode: 'dynamic',
              atrPeriod: FIXED_ATR_PERIOD,
              stopAtrMult: 2,
              trailing: false,
              takeProfitAtrMult: 4,
              reversalExit: false,
              longExit: null,
              shortExit: null,
              breakeven: false,
            };
    });

  const targetOptions: ChoiceOption<string>[] = [
    { value: NONE, label: 'No fixed target' },
    ...GRIDS.takeProfitAtrMult.map((value) => ({ value: fmtOption(value), label: `${fmtOption(value)} × ATR` })),
  ];
  const timeOptions: ChoiceOption<string>[] = [
    { value: NONE, label: 'Off' },
    ...TIME_STOP_GRID.map((value) => ({ value: String(value), label: `After ${value} candles` })),
  ];

  return (
    <Card className="gap-4">
      {header}
      <CardContent className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        {/* Entry */}
        <section className="space-y-4" aria-label="Entry rules">
          <SectionTitle>Entry</SectionTitle>
          <div>
            <SelectField label="Market idea" value={h} options={ideaOptions} onChange={pickIdea} disabled={disabled} triggerClassName="w-full" />
            <p className="mt-1.5 text-xs leading-relaxed text-muted-foreground">{idea.rationale}</p>
          </div>

          <div className="space-y-3 rounded-lg border border-border bg-muted/30 p-3">
            <SelectField
              label="Entry trigger (buy when…)"
              value={triggerId}
              options={triggers.map((part) => ({ value: part.id, label: part.label }))}
              onChange={pickTrigger}
              disabled={disabled}
              triggerClassName="w-full"
            />
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
              {maToggle(0)}
              {parameterFields('trigger')}
            </div>
          </div>

          <div className="space-y-3 rounded-lg border border-border bg-muted/30 p-3">
            <SelectField
              label={idea.filterRequired ? 'Filter (required for this idea)' : 'Filter (optional, only enter when…)'}
              value={filterId}
              options={[{ value: NONE, label: 'No filter', disabled: idea.filterRequired }, ...filters.map((part) => ({ value: part.id, label: part.label }))]}
              onChange={pickFilter}
              disabled={disabled}
              triggerClassName="w-full"
            />
            {filter && (
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                {maToggle(1)}
                {parameterFields('filter')}
              </div>
            )}
          </div>

          <div className="space-y-2 text-xs text-muted-foreground">
            <p>
              Direction: <span className="font-medium text-secondary-foreground">{TRADE_MODE_LABEL[mode]}</span>
              {mode === 'long-only' && ' – long trades only.'}
              {mode === 'long-short' && ' – shorts use the exact mirror image of these rules.'}
              {mode === 'asymmetric' && ' – shorts use the mirrored trigger, only inside their own bear-market filter below.'} Change it{' '}
              {variant === 'checks' ? 'under Advanced settings.' : 'in the settings above.'}
            </p>
            {mode === 'asymmetric' && parameters.some((p) => p.group === 'short') && (
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">{parameterFields('short')}</div>
            )}
          </div>
        </section>

        {/* Exit & risk */}
        <section className="space-y-4" aria-label="Exit rules">
          <SectionTitle>Exit &amp; risk</SectionTitle>
          <div>
            <div className="mb-1.5 text-[11px] font-medium uppercase tracking-wider text-muted-foreground">Stop and target</div>
            <Segmented<'dynamic' | 'static'>
              ariaLabel="Exit type"
              options={[
                { value: 'dynamic', label: 'ATR-based' },
                { value: 'static', label: 'Fixed %' },
              ]}
              value={exit.mode}
              onChange={pickExitMode}
              disabled={disabled}
            />
          </div>

          <div className="grid grid-cols-2 gap-3">
            {parameterFields('exit', (p) => p.label === 'Target × ATR')}
            {exit.mode === 'dynamic' && (
              <SelectField
                label="Target"
                value={exit.takeProfitAtrMult === null ? NONE : fmtOption(exit.takeProfitAtrMult)}
                options={targetOptions}
                onChange={(value) =>
                  edit((draft) => {
                    if (draft.exit.mode === 'dynamic') draft.exit.takeProfitAtrMult = value === NONE ? null : Number(value);
                  }, 'Without a target, the trade needs another way out with a profit: a trailing stop, an exit on the opposite signal or a time stop. A 2× stop target was kept.')
                }
                disabled={disabled}
                triggerClassName="w-full min-w-0"
              />
            )}
          </div>

          <div className="space-y-3 rounded-lg border border-border bg-muted/30 p-3">
            {exit.mode === 'dynamic' && (
              <>
                <SwitchRow
                  label="Trailing stop"
                  hint="The ATR stop follows the best price since entry. Needs a target at least 1 × ATR beyond the stop, or no target."
                  checked={exit.trailing}
                  disabled={disabled}
                  onChange={(on) =>
                    edit((draft) => {
                      if (draft.exit.mode === 'dynamic') draft.exit.trailing = on;
                    }, 'A trailing stop needs a target at least 1 × ATR beyond the stop (or no target), so it stayed off.')
                  }
                />
                <Separator />
                <SwitchRow
                  label="Exit on the opposite signal"
                  hint="Close the trade when the mirrored entry trigger fires."
                  checked={exit.reversalExit}
                  disabled={disabled}
                  onChange={(on) =>
                    edit((draft) => {
                      if (draft.exit.mode === 'dynamic') draft.exit.reversalExit = on;
                    })
                  }
                />
                <Separator />
              </>
            )}
            <SwitchRow
              label="Breakeven lock"
              hint="Once the trade is 1R in profit, move the stop to the entry price. Needs a target beyond the stop."
              checked={exit.breakeven === true}
              disabled={disabled}
              onChange={(on) =>
                edit((draft) => {
                  draft.exit.breakeven = on;
                }, 'A breakeven lock needs a target beyond the stop distance, so it stayed off.')
              }
            />
          </div>

          <SelectField
            label="Time stop"
            value={genome.maxBarsInTrade === null ? NONE : String(genome.maxBarsInTrade)}
            options={timeOptions}
            onChange={(value) =>
              edit((draft) => {
                draft.maxBarsInTrade = value === NONE ? null : Number(value);
              })
            }
            disabled={disabled}
            triggerClassName="w-full min-w-0 sm:w-[220px]"
          />
          {variant === 'checks' && (
            <p className="text-xs text-muted-foreground">
              Costs, position sizing and the market come from the preset and Advanced settings, exactly as in a search.
            </p>
          )}
        </section>
      </CardContent>

      <CardContent className="space-y-3 border-t pt-4">
        {notice && (
          <Alert className={cn(notice.tone === 'warn' ? 'border-warn/40 bg-warn/10 text-warn' : 'border-primary/40 bg-primary/10')} role="status">
            {notice.tone === 'warn' ? <TriangleAlert /> : <Info />}
            <AlertDescription className={notice.tone === 'warn' ? 'text-current' : 'text-secondary-foreground'}>{notice.text}</AlertDescription>
          </Alert>
        )}
        <div className="flex flex-wrap items-center gap-2">
          <Pill tone={count > cap ? 'down' : 'neutral'} title="Every tunable number counts: lookbacks, levels, exit distances and the time stop.">
            {count} / {cap} tunable values
          </Pill>
          <Pill tone="bench">{idea.label}</Pill>
          <Pill>{exitText.mode}</Pill>
        </div>
        <div className="text-sm text-secondary-foreground">
          <span className="font-medium text-foreground">Entry: </span>
          {entryText.bullets.map((bullet) => bullet.text.replace(/\.$/, '')).join(' AND ')}. <span className="font-medium text-foreground">Exit: </span>
          {exitText.headline}
        </div>
        <p className="text-xs leading-relaxed text-muted-foreground">
          {variant === 'checks'
            ? 'Each backtest counts as one trial on this data window. Tweaking and re-testing raises the “beats luck” hurdle just like a search does, so test ideas you believe in rather than tuning against the results.'
            : 'The more settings you try on the same dates, the better the best one looks by luck. Keep some dates aside and test the final version on them once.'}
        </p>
      </CardContent>
    </Card>
  );
}
