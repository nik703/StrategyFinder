/** The start page: choose a market, dates and rules, then see how that strategy would have done. */

import { Info, Loader2, Play, TriangleAlert } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import BacktestResults from './components/backtest/BacktestResults';
import BacktestSettings from './components/backtest/BacktestSettings';
import StrategyBuilder from './components/StrategyBuilder';
import { buildDataset } from './data/basket';
import { loadCandleWindow } from './data/marketData';
import { generateSyntheticCandles } from './data/synthetic';
import { describeLongEntry } from './engine/describe';
import { buildReport, type BacktestReport } from './lib/backtestReport';
import { dataNotes, defaultSetup, presetStart, resolveSetup, type BacktestSetup, type ResolvedSetup } from './lib/backtestSetup';
import { isCrypto, settingsFrom, venueLabel, type RunConfig } from './lib/config';
import { fmtDate, fmtInt } from './lib/format';
import { manualGenomeFor } from './lib/manualStrategy';
import { clampRange, MAX_RANGE, type CandleSeries } from './types/trading';

const DAY_MS = 86_400_000;

interface Result {
  report: BacktestReport;
  /** The setup that produced it, to notice when the controls no longer match. */
  setup: BacktestSetup;
  title: string;
  subtitle: string;
  fileName: string;
  notes: string[];
}

/** Loading the same candles again within this time reuses them, so rule changes re-test instantly. */
const REUSE_MS = 10 * 60_000;

/** Demo candles for the requested dates (the generator always ends now). */
function demoCandles(window: Extract<ResolvedSetup, { ok: true }>): CandleSeries {
  const all = generateSyntheticCandles(window.symbol, window.interval, MAX_RANGE[window.interval]);
  const keep = (_: number, i: number): boolean => all.t[i] >= window.loadFrom && all.t[i] < window.end;
  return { ...all, t: all.t.filter(keep), o: all.o.filter(keep), h: all.h.filter(keep), l: all.l.filter(keep), c: all.c.filter(keep), v: all.v.filter(keep) };
}

export default function BacktestPage({ onOpenChecks }: { onOpenChecks: (config: RunConfig) => void }): JSX.Element {
  const [setup, setSetup] = useState<BacktestSetup>(defaultSetup);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<Result | null>(null);
  const loadedRef = useRef<{ key: string; at: number; series: CandleSeries } | null>(null);
  const resultsRef = useRef<HTMLDivElement | null>(null);

  const setConfig = useCallback((patch: Partial<RunConfig>) => {
    setSetup((current) => {
      const config = { ...current.config, ...patch };
      if (patch.interval) config.range = MAX_RANGE[patch.interval];
      const next = { ...current, config };
      // Another market or timeframe may not reach back as far: move the start to the first day it has.
      if (patch.interval || patch.symbol) {
        const earliest = presetStart(next, null, Date.now());
        if (next.from < earliest) next.from = earliest;
      }
      return next;
    });
  }, []);

  /** Bring the results, or the reason there are none, into view: Run can be pressed far away from them. */
  const [outcomes, setOutcomes] = useState(0);
  const showOutcome = (): void => setOutcomes((count) => count + 1);
  useEffect(() => {
    if (outcomes > 0) resultsRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }, [outcomes]);

  const run = async (): Promise<void> => {
    const window = resolveSetup(setup);
    const genome = manualGenomeFor(setup.config);
    if (!window.ok || genome === null) {
      setError(window.ok ? 'This market idea does not fit the chosen candles. Pick another idea or slower candles.' : window.error);
      showOutcome();
      return;
    }
    setError(null);
    setLoading(true);
    try {
      const { symbol, interval } = window;
      const key = [symbol, interval, setup.from, setup.to, setup.config.demoData].join('|');
      const cached = loadedRef.current;
      let series: CandleSeries;
      if (cached && cached.key === key && Date.now() - cached.at < REUSE_MS) {
        series = cached.series;
      } else {
        series = setup.config.demoData ? demoCandles(window) : await loadCandleWindow(symbol, interval, window.loadFrom, window.end);
        loadedRef.current = { key, at: Date.now(), series };
      }
      if (series.t.length === 0) throw new Error('There are no candles in these dates.');
      const { data } = buildDataset({ [symbol]: series }, [{ symbol, weight: 1 }]);
      const report = buildReport(data, genome, settingsFrom(setup.config), window.start);
      const { t } = report.data;
      const source = setup.config.demoData ? 'made-up demo prices' : venueLabel([series]);
      setResult({
        report,
        setup,
        title: `${symbol}: ${describeLongEntry(genome).bullets.map((rule) => rule.formula).join(' and ')}`,
        subtitle: `${fmtDate(t[0])} to ${fmtDate(t[t.length - 1])} · ${fmtInt(t.length)} candles of ${interval} · ${source}`,
        fileName: `trades-${symbol}-${interval}-${setup.from}-${setup.to}${setup.config.demoData ? '-demo' : ''}.csv`,
        notes: [
          ...dataNotes(series, window, report.warmupBars),
          ...(!isCrypto(symbol) && interval === '1d' && !setup.config.demoData ? ['Daily stock prices are adjusted for splits and dividends.'] : []),
        ],
      });
    } catch (cause) {
      // Old results next to an error would look like the answer to the new question.
      setResult(null);
      setError(cause instanceof Error ? cause.message : 'The backtest failed.');
    } finally {
      setLoading(false);
      showOutcome();
    }
  };

  const openChecks = (): void => {
    if (!result) return;
    const { config, from, to } = result.setup;
    const years = (Date.parse(to) - Date.parse(from)) / (365.25 * DAY_MS);
    onOpenChecks({ ...config, runMode: 'manual', range: clampRange(config.interval, years <= 1.5 ? '1y' : years <= 3 ? '2y' : '5y') });
  };

  const stale = result !== null && result.setup !== setup;
  const runButton = (
    <Button size="lg" className="h-10 px-5 font-semibold" onClick={() => void run()} disabled={loading}>
      {loading ? <Loader2 className="animate-spin" /> : <Play className="fill-current" />} {loading ? 'Loading prices…' : 'Run backtest'}
    </Button>
  );
  return (
    <div className="space-y-4">
      <Card className="gap-4">
        <CardHeader>
          <CardTitle>Test a strategy</CardTitle>
          <CardDescription>Choose a market and dates, set your rules, and see how they would have done on real past prices.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {runButton}
          <BacktestSettings setup={setup} onConfig={setConfig} onDates={(dates) => setSetup((current) => ({ ...current, ...dates }))} disabled={loading} />
        </CardContent>
      </Card>

      <StrategyBuilder variant="backtest" config={setup.config} onChange={setConfig} disabled={loading} />

      <div className="flex flex-wrap items-center gap-3">
        {runButton}
        {stale && <span className="text-sm text-warn">You changed the settings. Run again to update the results.</span>}
      </div>

      <div ref={resultsRef} className="scroll-mt-4 space-y-4 empty:hidden">
        {error && (
          <Alert variant="destructive" className="border-down/40 bg-down/10">
            <TriangleAlert />
            <AlertDescription className="text-current">{error}</AlertDescription>
          </Alert>
        )}

        {result && (
          <>
            {result.setup.config.demoData && (
              <Alert className="border-warn/35 bg-warn/10 text-warn">
                <TriangleAlert />
                <AlertDescription className="text-current">Demo data: the app made these prices up. The results say nothing about real markets.</AlertDescription>
              </Alert>
            )}
            {result.notes.length > 0 && (
              <Alert>
                <Info />
                <AlertDescription className="text-xs">{result.notes.join(' ')}</AlertDescription>
              </Alert>
            )}
            <BacktestResults
              report={result.report}
              title={result.title}
              subtitle={result.subtitle}
              fileName={result.fileName}
              intraday={result.setup.config.interval !== '1d'}
              onOpenChecks={openChecks}
            />
          </>
        )}
      </div>

      <footer className="text-[11px] leading-relaxed text-muted-foreground">
        Signals are read when a candle closes and filled at the next candle&apos;s open, after fees and slippage. Past results do not guarantee future results, and
        nothing here is financial advice.
      </footer>
    </div>
  );
}
