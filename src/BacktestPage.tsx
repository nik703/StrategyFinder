/** The start page: choose markets, dates and rules, then see how that strategy would have done. */

import { Info, Loader2, Play, Save, TriangleAlert } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import BacktestResults from './components/backtest/BacktestResults';
import BacktestSettings from './components/backtest/BacktestSettings';
import RuleBuilder from './components/RuleBuilder';
import type { WalkForwardResult } from './engine/optimiser';
import { rulesFormula } from './engine/ruleCatalog';
import { runSetup, type CompletedRun } from './lib/backtestRun';
import type { BacktestSetup } from './lib/backtestSetup';
import { fmtDate, fmtInt } from './lib/format';
import { MAX_NAME, type SavedStrategy } from './lib/savedStrategies';

interface BacktestPageProps {
  setup: BacktestSetup;
  onChange: (patch: Partial<BacktestSetup>) => void;
  run: CompletedRun | null;
  onRun: (run: CompletedRun | null) => void;
  /** The saved strategy being edited, if any. */
  saved: SavedStrategy | null;
  onSave: (name: string, asNew: boolean) => void;
  /** Whether the last save survives closing the browser. */
  stored: boolean;
  walk: WalkForwardResult | null;
  onOptimise: () => void;
}

export default function BacktestPage({ setup, onChange, run, onRun, saved, onSave, stored, walk, onOptimise }: BacktestPageProps): JSX.Element {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [name, setName] = useState('');
  const resultsRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => setName(saved?.name ?? ''), [saved]);

  /** Bring the results, or the reason there are none, into view: Run can be pressed far away from them. */
  const [outcomes, setOutcomes] = useState(0);
  useEffect(() => {
    if (outcomes > 0) resultsRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }, [outcomes]);

  const start = async (): Promise<void> => {
    setError(null);
    setLoading(true);
    try {
      onRun(await runSetup(setup));
    } catch (cause) {
      // Old results next to an error would look like the answer to the new question.
      onRun(null);
      setError(cause instanceof Error ? cause.message : 'The backtest failed.');
    } finally {
      setLoading(false);
      setOutcomes((count) => count + 1);
    }
  };

  const unsaved = saved !== null && (saved.strategy !== setup.strategy || name.trim() !== saved.name);
  const runButton = (
    <Button size="lg" className="h-10 px-5 font-semibold" onClick={() => void start()} disabled={loading}>
      {loading ? <Loader2 className="animate-spin" /> : <Play className="fill-current" />} {loading ? 'Loading prices…' : 'Run backtest'}
    </Button>
  );

  const describe = (done: CompletedRun): { title: string; subtitle: string; fileName: string } => {
    const { strategy, interval, from, to, demoData } = done.setup;
    const { time, assets } = done.report;
    const symbols = assets.map((asset) => asset.symbol);
    const rules = [strategy.long && `buy when ${rulesFormula(strategy.long.entry)}`, strategy.short && `short when ${rulesFormula(strategy.short.entry)}`].filter(Boolean).join('; ');
    return {
      title: `${symbols.join(', ')}: ${rules}`,
      subtitle: `${fmtDate(time[0])} to ${fmtDate(time[time.length - 1])} · ${fmtInt(time.length)} candles of ${interval} · ${done.source}`,
      fileName: `${symbols.slice(0, 3).join('-')}-${interval}-${from}-${to}${demoData ? '-demo' : ''}`,
    };
  };

  return (
    <div className="space-y-4">
      <Card className="gap-4">
        <CardHeader>
          <CardTitle>Test a strategy</CardTitle>
          <CardDescription>Choose markets and dates, set your rules, and see how they would have done on real past prices.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {runButton}
          <BacktestSettings setup={setup} onChange={onChange} disabled={loading} />
        </CardContent>
      </Card>

      <Card className="gap-4">
        <CardHeader>
          <CardTitle>Your rules</CardTitle>
          <CardDescription>Signals are read when a candle closes and traded at the next open.</CardDescription>
          <CardAction className="col-span-full col-start-1 row-span-1 row-start-3 mt-2 justify-self-start sm:col-span-1 sm:col-start-2 sm:row-span-2 sm:row-start-1 sm:mt-0 sm:justify-self-end">
            <div className="flex flex-wrap items-center gap-2">
              <Input value={name} onChange={(event) => setName(event.target.value)} maxLength={MAX_NAME} placeholder="Name this strategy" aria-label="Strategy name" className="h-9 w-[190px]" />
              <Button variant="outline" onClick={() => onSave(name, false)} disabled={saved !== null && !unsaved}>
                <Save /> {saved && !unsaved ? 'Saved' : 'Save'}
              </Button>
              {saved && unsaved && (
                <Button variant="ghost" onClick={() => onSave(name, true)}>
                  Save as new
                </Button>
              )}
            </div>
          </CardAction>
        </CardHeader>
        <CardContent className="space-y-4">
          {!stored && <p className="text-sm text-warn">This browser does not allow saving, so your strategies are lost when you close the page.</p>}
          <RuleBuilder strategy={setup.strategy} onChange={(strategy) => onChange({ strategy })} disabled={loading} />
        </CardContent>
      </Card>

      <div className="flex flex-wrap items-center gap-3">
        {runButton}
        {run && run.setup !== setup && <span className="text-sm text-warn">You changed the settings. Run again to update the results.</span>}
      </div>

      <div ref={resultsRef} className="scroll-mt-4 space-y-4 empty:hidden">
        {error && (
          <Alert variant="destructive" className="border-down/40 bg-down/10">
            <TriangleAlert />
            <AlertDescription className="text-current">{error}</AlertDescription>
          </Alert>
        )}
        {run && (
          <>
            {run.setup.demoData && (
              <Alert className="border-warn/35 bg-warn/10 text-warn">
                <TriangleAlert />
                <AlertDescription className="text-current">Demo data: the app made these prices up. The results say nothing about real markets.</AlertDescription>
              </Alert>
            )}
            {run.notes.length > 0 && (
              <Alert>
                <Info />
                <AlertDescription className="text-xs">{run.notes.join(' ')}</AlertDescription>
              </Alert>
            )}
            <BacktestResults run={run} {...describe(run)} strategyName={saved?.name ?? 'My strategy'} walk={walk} onOptimise={onOptimise} />
          </>
        )}
      </div>
    </div>
  );
}
