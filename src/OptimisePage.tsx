/** Tune one to three settings of the strategy, and trade the tuned settings on prices they never saw. */

import { ArrowRight, Loader2, Play, Plus, Square, TriangleAlert, X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { NumberField, SelectField, type ChoiceOption } from '@/components/common';
import PerformanceChart from '@/components/backtest/PerformanceChart';
import Heatmap from '@/components/optimise/Heatmap';
import TrustCard from '@/components/TrustCard';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Progress } from '@/components/ui/progress';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { applyValues, combinations, MAX_RANGES, MIN_TRADES, pickBest, rangeError, TUNE_PARTS, type Goal, type NearbyResult, type SettingRange } from '@/engine/optimiser';
import { rulesFormula, strategyParameters, type StrategyParameter } from '@/engine/ruleCatalog';
import { runSetup } from '@/lib/backtestRun';
import type { BacktestSetup } from '@/lib/backtestSetup';
import { fmtDate, fmtInt, fmtNum, fmtPct, toneClass } from '@/lib/format';
import { startNearby, startOptimise } from '@/lib/strategyJobs';
import { cn } from '@/lib/utils';
import { sampleCheck, sensitivityCheck, unseenCheck, verdict } from '@/lib/verdict';
import type { Strategy } from '@/types/strategy';
import type { OptimiseResult } from '@/workers/strategy.worker';

const GOALS: ChoiceOption<Goal>[] = [
  { value: 'sharpe', label: 'Steady growth (Sharpe)' },
  { value: 'return', label: 'Highest return per year' },
  { value: 'drawdown', label: 'Return per year ÷ drawdown' },
];
const STEPS: ChoiceOption<string>[] = [3, 5, 8].map((n) => ({ value: String(n), label: `${n} test periods` }));

export interface TunedResult extends OptimiseResult {
  setup: BacktestSetup;
  ranges: SettingRange[];
  names: string[];
  goal: Goal;
  /** The combination picked on all the dates, and how sensitive it is. */
  best: number;
  nearby: NearbyResult[] | null;
}

const nameOf = (parameter: StrategyParameter): string => `${parameter.label} (${parameter.context})`;

/** Half to one and a half times the current value, in about eight steps that include it. */
function suggest({ id, value, min, max, step }: StrategyParameter): SettingRange {
  const scale = Math.abs(value) > 0 ? Math.abs(value) : (max - min) / 10;
  const size = Math.max(step, Math.round(scale / 8 / step) * step);
  const low = Math.min(4, Math.floor((value - min) / size + 1e-9));
  const high = Math.min(4, Math.floor((max - value) / size + 1e-9));
  const clean = (x: number): number => Number(x.toFixed(6));
  return { id, from: clean(value - low * size), to: clean(value + high * size), step: clean(size) };
}

interface OptimisePageProps {
  setup: BacktestSetup;
  result: TunedResult | null;
  onResult: (result: TunedResult | null) => void;
  /** Take these settings over into the strategy and go back to the Backtest page. */
  onUse: (strategy: Strategy) => void;
}

export default function OptimisePage({ setup, result, onResult, onUse }: OptimisePageProps): JSX.Element {
  const parameters = useMemo(() => strategyParameters(setup.strategy), [setup.strategy]);
  const [chosen, setChosen] = useState<SettingRange[]>([]);
  const [goal, setGoal] = useState<Goal>('sharpe');
  const [steps, setSteps] = useState('5');
  const [progress, setProgress] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState(-1);
  const resultsRef = useRef<HTMLDivElement | null>(null);
  /** Stops the running job; a job that was replaced or stopped must not report anything. */
  const cancelRef = useRef<(() => void) | null>(null);
  useEffect(() => () => cancelRef.current?.(), []);

  // Settings of the previous rules make no sense for new ones; start with the first one or two.
  const ids = parameters.map((parameter) => parameter.id).join();
  useEffect(() => {
    setChosen((current) => {
      const valid = current.filter((range) => parameters.some((parameter) => parameter.id === range.id));
      return valid.length > 0 ? valid : parameters.slice(0, 2).map(suggest);
    });
    // `ids` changes exactly when the list of settings does.
  }, [ids]);

  const ranges = chosen.filter((range) => parameters.some((parameter) => parameter.id === range.id));
  const problem = parameters.length === 0 ? 'This strategy has no numbers to tune.' : rangeError(ranges);
  const total = problem ? 0 : combinations(ranges).length;
  const running = progress !== null;

  const stop = (): void => {
    cancelRef.current?.();
    cancelRef.current = null;
    setProgress(null);
  };

  const start = async (): Promise<void> => {
    let live = true;
    let cancelJob: (() => void) | null = null;
    cancelRef.current = () => {
      live = false;
      cancelJob?.();
    };
    setError(null);
    onResult(null);
    setProgress(0);
    try {
      const base = await runSetup(setup);
      if (!live) return;
      const period = { ...base.window, maxPositions: base.maxPositions, prop: setup.prop };
      const job = startOptimise(base.assets, setup.strategy, period, { ranges, goal, steps: Number(steps) }, (done) => live && setProgress(done));
      cancelJob = job.cancel;
      const found = await job.result;
      if (!live) return;
      const best = pickBest(found.cells, ranges, goal);
      let nearby: NearbyResult[] | null = null;
      if (best >= 0) {
        const check = startNearby(base.assets, applyValues(setup.strategy, ranges, found.cells[best].values), period);
        cancelJob = check.cancel;
        nearby = await check.result;
        if (!live) return;
      }
      const names = ranges.map((range) => nameOf(parameters.find((parameter) => parameter.id === range.id) as StrategyParameter));
      onResult({ ...found, setup, ranges, names, goal, best, nearby });
      setSelected(best);
    } catch (cause) {
      if (!live) return;
      setError(cause instanceof Error ? cause.message : 'The optimisation failed.');
    }
    setProgress(null);
    window.setTimeout(() => resultsRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 50);
  };

  const edit = (index: number, patch: Partial<SettingRange>): void => setChosen(ranges.map((range, i) => (i === index ? { ...range, ...patch } : range)));
  const { strategy } = setup;
  const summary = [strategy.long && `Buy when ${rulesFormula(strategy.long.entry)}`, strategy.short && `Short when ${rulesFormula(strategy.short.entry)}`].filter(Boolean).join('. ');

  return (
    <div className="space-y-4">
      <Card className="gap-4">
        <CardHeader>
          <CardTitle>Tune your strategy</CardTitle>
          <CardDescription>
            {setup.symbols.join(', ')}, {setup.interval} candles, {setup.from} to {setup.to}. {summary}.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {ranges.map((range, index) => {
            const parameter = parameters.find((entry) => entry.id === range.id) as StrategyParameter;
            return (
              <div key={index} className="flex flex-wrap items-end gap-2">
                <SelectField
                  label={`Setting ${index + 1} (now ${parameter.value})`}
                  value={range.id}
                  options={parameters.filter((entry) => entry.id === range.id || !ranges.some((other) => other.id === entry.id)).map((entry) => ({ value: entry.id, label: nameOf(entry) }))}
                  onChange={(id) => edit(index, suggest(parameters.find((entry) => entry.id === id) as StrategyParameter))}
                  disabled={running}
                  className="w-full min-w-0 sm:w-auto"
                  triggerClassName="w-full sm:w-[380px]"
                />
                <NumberField label="From" value={range.from} min={parameter.min} max={parameter.max} step={parameter.step} onChange={(from) => edit(index, { from })} disabled={running} className="w-[92px]" />
                <NumberField label="To" value={range.to} min={parameter.min} max={parameter.max} step={parameter.step} onChange={(to) => edit(index, { to })} disabled={running} className="w-[92px]" />
                <NumberField label="Step" value={range.step} min={parameter.step} max={parameter.max - parameter.min} step={parameter.step} onChange={(step) => edit(index, { step })} disabled={running} className="w-[92px]" />
                {ranges.length > 1 && (
                  <Button variant="ghost" size="icon" onClick={() => setChosen(ranges.filter((_, i) => i !== index))} disabled={running} aria-label="Do not tune this setting">
                    <X />
                  </Button>
                )}
              </div>
            );
          })}
          {ranges.length < Math.min(MAX_RANGES, parameters.length) && (
            <Button variant="outline" size="sm" disabled={running} onClick={() => setChosen([...ranges, suggest(parameters.find((entry) => !ranges.some((range) => range.id === entry.id)) as StrategyParameter)])}>
              <Plus /> Tune another setting
            </Button>
          )}
          <div className="flex flex-wrap items-end gap-x-4 gap-y-3">
            <SelectField label="Look for" value={goal} options={GOALS} onChange={setGoal} disabled={running} triggerClassName="min-w-[220px]" />
            <SelectField label="Test on unseen prices" value={steps} options={STEPS} onChange={setSteps} disabled={running} />
          </div>
          <p className="text-sm text-muted-foreground">
            The dates are cut into {TUNE_PARTS + Number(steps)} equal parts. The app tunes on {TUNE_PARTS} parts, trades the next one with the settings it found, then moves on by one part, {steps} times.
          </p>
          <div className="flex flex-wrap items-center gap-3">
            {running ? (
              <Button size="lg" variant="outline" className="h-10 px-5" onClick={stop}>
                <Square /> Stop
              </Button>
            ) : (
              <Button size="lg" className="h-10 px-5 font-semibold" onClick={() => void start()} disabled={problem !== null}>
                <Play className="fill-current" /> Tune and test
              </Button>
            )}
            {problem ? <span className="text-sm text-warn">{problem}</span> : <span className="text-sm text-muted-foreground">{fmtInt(total)} combinations</span>}
          </div>
          {running && (
            <div className="space-y-1.5">
              <Progress value={progress * 100} aria-label="Progress" />
              <p className="flex items-center gap-2 text-xs text-muted-foreground">
                <Loader2 className="size-3 animate-spin" /> {progress === 0 ? 'Loading prices…' : `${Math.round(progress * 100)}%`}
              </p>
            </div>
          )}
        </CardContent>
      </Card>

      <div ref={resultsRef} className="scroll-mt-4 space-y-4 empty:hidden">
        {error && (
          <Alert variant="destructive" className="border-down/40 bg-down/10">
            <TriangleAlert />
            <AlertDescription className="text-current">{error}</AlertDescription>
          </Alert>
        )}
        {result && !running && <Results result={result} stale={result.setup !== setup} selected={selected >= 0 ? selected : result.best} onSelect={setSelected} onUse={onUse} />}
      </div>
    </div>
  );
}

function Results({ result, stale, selected, onSelect, onUse }: { result: TunedResult; stale: boolean; selected: number; onSelect: (index: number) => void; onUse: (strategy: Strategy) => void }): JSX.Element {
  const { cells, ranges, names, goal, best, walk, nearby, setup } = result;
  const cell = cells[selected];
  const winner = best >= 0 ? cells[best].result : null;
  const valueText = (values: readonly number[]): string => values.join(' / ');
  return (
    <>
      {stale && <p className="text-sm text-warn">You changed the strategy or its settings since. These results belong to the earlier version.</p>}
      {setup.demoData && <p className="text-sm text-warn">Demo data: the app made these prices up. The results say nothing about real markets.</p>}
      {winner ? (
        <TrustCard verdict={verdict(sampleCheck(winner.trades), sensitivityCheck(winner.roi, nearby), unseenCheck(walk))} />
      ) : (
        <p className="text-sm text-warn">No combination made at least {MIN_TRADES} trades, so none can be recommended. Use longer dates or looser rules.</p>
      )}

      <Card className="gap-3">
        <CardHeader>
          <CardTitle className="text-sm">Every combination on all your dates</CardTitle>
          <CardDescription>
            Look for a wide green area, not a single bright cell. The app picks the combination whose neighbours also do well.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <Heatmap cells={cells} ranges={ranges} names={names} goal={goal} selected={selected} onSelect={onSelect} />
          {cell?.result && (
            <div className="space-y-3 border-t border-border pt-3">
              <p className="text-sm">
                <span className="font-medium">{selected === best ? 'Picked' : 'Selected'}:</span> {names.map((name, i) => `${name} ${cell.values[i]}`).join('; ')}
              </p>
              <p className="num flex flex-wrap gap-x-4 gap-y-1 text-sm text-secondary-foreground">
                <span>Return {fmtPct(cell.result.roi, true)}</span>
                <span>Max drawdown {fmtPct(-cell.result.maxDrawdown)}</span>
                <span>Sharpe {fmtNum(cell.result.sharpe)}</span>
                <span>{fmtInt(cell.result.trades)} trades</span>
              </p>
              <Button onClick={() => onUse(applyValues(setup.strategy, ranges, cell.values))}>
                Use these settings <ArrowRight />
              </Button>
            </div>
          )}
        </CardContent>
      </Card>

      <Card className="gap-3">
        <CardHeader>
          <CardTitle className="text-sm">On prices it was not tuned on</CardTitle>
          <CardDescription>The test periods joined into one account. This is the fairest picture of what tuning would have earned.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <PerformanceChart report={walk} intraday={setup.interval !== '1d'} />
          <Table className="num text-xs">
            <TableHeader>
              <TableRow>
                <TableHead className="h-8">Tuned from</TableHead>
                <TableHead className="h-8">Tested</TableHead>
                <TableHead className="h-8">Settings</TableHead>
                <TableHead className="h-8 text-right">Return</TableHead>
                <TableHead className="h-8 text-right">Buy &amp; Hold</TableHead>
                <TableHead className="h-8 text-right">Trades</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {walk.steps.map((step) => (
                <TableRow key={step.testStart}>
                  <TableCell className="py-1.5">{fmtDate(step.tuneStart)}</TableCell>
                  <TableCell className="py-1.5">
                    {fmtDate(step.testStart)} to {fmtDate(step.testEnd - 1)}
                  </TableCell>
                  <TableCell className="py-1.5">{step.values ? valueText(step.values) : 'Too few trades to choose, stayed out'}</TableCell>
                  <TableCell className={cn('py-1.5 text-right', toneClass(step.roi))}>{fmtPct(step.roi, true)}</TableCell>
                  <TableCell className="py-1.5 text-right">{fmtPct(step.benchmarkRoi, true)}</TableCell>
                  <TableCell className="py-1.5 text-right">{fmtInt(step.trades)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          <p className="text-xs text-muted-foreground">Trades still open at the end of a test period are closed there.</p>
        </CardContent>
      </Card>
    </>
  );
}
