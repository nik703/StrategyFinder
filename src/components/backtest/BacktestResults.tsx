/** Results of one backtest: headline numbers, charts, monthly returns and the trade list. */

import { Check, Copy, Download, SlidersHorizontal } from 'lucide-react';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { InfoTip, Segmented } from '@/components/common';
import { Button } from '@/components/ui/button';
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import TrustCard from '@/components/TrustCard';
import type { NearbyResult, WalkForwardResult } from '@/engine/optimiser';
import { strategyToPine } from '@/engine/strategyPine';
import { tradesToCsv, type TradeRow } from '@/lib/backtestReport';
import type { CompletedRun } from '@/lib/backtestRun';
import { downloadText } from '@/lib/download';
import { fmtInt, fmtNum, fmtPct, fmtUsd, toneClass } from '@/lib/format';
import { startNearby } from '@/lib/strategyJobs';
import { cn } from '@/lib/utils';
import { sampleCheck, sensitivityCheck, unseenCheck, verdict } from '@/lib/verdict';
import MonthlyReturns from './MonthlyReturns';
import NextSignal from './NextSignal';
import PerformanceChart from './PerformanceChart';
import PropFirmCard from './PropFirmCard';
import PriceChart, { type TradeFocus } from './PriceChart';
import TradeList from './TradeList';

function Tile({ label, value, detail, tone }: { label: string; value: string; detail: string; tone?: string }): JSX.Element {
  return (
    <Card className="gap-1 px-4 py-3">
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className={cn('num text-2xl font-semibold', tone ?? 'text-foreground')}>{value}</div>
      <div className="num text-xs text-secondary-foreground">{detail}</div>
    </Card>
  );
}

function Stat({ label, value, tip }: { label: string; value: ReactNode; tip?: string }): JSX.Element {
  return (
    <div className="flex items-baseline justify-between gap-3 border-b border-border/60 py-1.5 text-sm">
      <span className="text-muted-foreground">{tip ? <InfoTip tip={tip}>{label}</InfoTip> : label}</span>
      <span className="num font-medium text-foreground">{value}</span>
    </div>
  );
}

interface BacktestResultsProps {
  run: CompletedRun;
  title: string;
  /** One line under the title: dates, candles and source. */
  subtitle: string;
  /** For the downloads, without an extension. */
  fileName: string;
  /** Name for the exported script. */
  strategyName: string;
  /** Result of the Optimise page for this same test, if there is one. */
  walk: WalkForwardResult | null;
  onOptimise: () => void;
}

export default function BacktestResults({ run, title, subtitle, fileName, strategyName, walk, onOptimise }: BacktestResultsProps): JSX.Element {
  const { report, setup } = run;
  const [focus, setFocus] = useState<TradeFocus | null>(null);
  const [charted, setCharted] = useState(0);
  const [nearby, setNearby] = useState<{ run: CompletedRun; results: NearbyResult[] } | null>(null);
  const [copied, setCopied] = useState(false);
  const { metrics, benchmark, trades } = report;
  const beat = metrics.roi - benchmark.roi;
  const none = trades.length === 0;
  const intraday = setup.interval !== '1d';
  const several = report.assets.length > 1;
  const chartIndex = Math.min(charted, report.assets.length - 1);
  const chartTrades = useMemo(() => trades.filter((trade) => trade.asset === chartIndex), [trades, chartIndex]);

  useEffect(() => {
    const job = startNearby(run.assets, run.setup.strategy, { ...run.window, maxPositions: run.maxPositions, prop: setup.prop });
    // Without this check the row stays open, which is what it then is.
    job.result.then((results) => setNearby({ run, results })).catch(() => undefined);
    return job.cancel;
  }, [run]);

  const showTrade = (trade: TradeRow): void => {
    setCharted(trade.asset);
    setFocus((current) => ({ trade, id: (current?.id ?? 0) + 1 }));
  };
  const pine = (): string => strategyToPine(setup.strategy, { name: strategyName, symbol: run.assets[0].symbol, interval: setup.interval, settings: run.assets[0].settings, closeDaily: setup.prop?.closeDaily });
  const copyPine = async (): Promise<void> => {
    try {
      await navigator.clipboard.writeText(pine());
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2500);
    } catch {
      // No clipboard access: hand the script over as a file instead.
      downloadText(pine(), `${fileName}.pine`, 'text/plain');
    }
  };

  return (
    <div className="space-y-4">
      <div>
        <h2 className="text-lg font-semibold text-foreground">{title}</h2>
        <p className="text-xs text-muted-foreground">{subtitle}</p>
      </div>

      <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-5">
        <Tile label="Return" value={fmtPct(metrics.roi, true)} detail={`${fmtUsd(metrics.netPnl, true)} after costs`} tone={toneClass(metrics.roi)} />
        <Tile label="Buy & Hold" value={fmtPct(benchmark.roi, true)} detail={`Strategy ${beat >= 0 ? 'ahead' : 'behind'} by ${fmtNum(Math.abs(beat), 1)} points`} />
        <Tile label="Max drawdown" value={fmtPct(-metrics.maxDrawdown)} detail={`Buy & Hold ${fmtPct(-benchmark.maxDrawdown)}`} />
        <Tile label="Win rate" value={none ? '–' : fmtPct(metrics.winRate)} detail={`${fmtInt(trades.length)} trade${trades.length === 1 ? '' : 's'}`} />
        <Tile label="Profit factor" value={none ? '–' : fmtNum(metrics.profitFactor)} detail="Above 1 makes money" />
      </div>

      {setup.prop && <PropFirmCard run={run} rules={setup.prop} />}

      <TrustCard verdict={verdict(sampleCheck(trades.length), sensitivityCheck(metrics.roi, nearby?.run === run ? nearby.results : null), unseenCheck(walk))}>
        <Button variant="outline" onClick={onOptimise}>
          <SlidersHorizontal /> Tune it and test it on unseen prices
        </Button>
      </TrustCard>

      <Card className="gap-3">
        <CardHeader>
          <CardTitle className="text-sm">Price and trades</CardTitle>
        </CardHeader>
        <CardContent>
          {several && (
            <div className="mb-3">
              <Segmented size="sm" ariaLabel="Market shown on the chart" options={report.assets.map(({ symbol }, index) => ({ value: String(index), label: symbol }))} value={String(chartIndex)} onChange={(value) => setCharted(Number(value))} />
            </div>
          )}
          <PriceChart asset={report.assets[chartIndex]} trades={chartTrades} focus={focus} intraday={intraday} />
        </CardContent>
      </Card>

      <Card className="gap-3">
        <CardHeader>
          <CardTitle className="text-sm">Account value and drawdown</CardTitle>
        </CardHeader>
        <CardContent>
          <PerformanceChart report={report} intraday={intraday} />
        </CardContent>
      </Card>

      <div className="grid gap-4 xl:grid-cols-3">
        <Card className="gap-3 xl:col-span-2">
          <CardHeader>
            <CardTitle className="text-sm">Monthly returns (%)</CardTitle>
          </CardHeader>
          <CardContent>
            <MonthlyReturns rows={report.monthly} />
          </CardContent>
        </Card>
        <Card className="gap-3">
          <CardHeader>
            <CardTitle className="text-sm">More numbers</CardTitle>
          </CardHeader>
          <CardContent>
            <Stat label="Return per year" value={`${fmtPct(metrics.cagr, true)} (Buy & Hold ${fmtPct(benchmark.cagr, true)})`} />
            <Stat label="Sharpe ratio" value={`${fmtNum(metrics.sharpe)} (Buy & Hold ${fmtNum(benchmark.sharpe)})`} tip="Return per unit of ups and downs, per year. Higher is steadier." />
            <Stat label="Average trade" value={none ? '–' : fmtPct(report.averageTradePct, true, 2)} />
            <Stat label="Best / worst trade" value={none ? '–' : `${fmtPct(report.bestTradePct, true)} / ${fmtPct(report.worstTradePct, true)}`} />
            <Stat label="Average win ÷ average loss" value={none ? '–' : fmtNum(metrics.payoffRatio)} />
            <Stat label="Most losses in a row" value={fmtInt(metrics.maxConsecLosses)} />
            <Stat label="Average time in a trade" value={none ? '–' : `${fmtNum(report.averageBars, 1)} candles`} />
            <Stat label="Time in the market" value={fmtPct(metrics.exposure)} />
          </CardContent>
        </Card>
      </div>

      <Card className="gap-3">
        <CardHeader>
          <CardTitle className="text-sm">Trades</CardTitle>
          <CardDescription className="text-xs">Newest first. Prices include slippage; profit includes every cost.</CardDescription>
          <CardAction>
            <Button variant="outline" size="sm" onClick={() => downloadText(tradesToCsv(trades), `trades-${fileName}.csv`, 'text/csv')} disabled={none}>
              <Download /> Download CSV
            </Button>
          </CardAction>
        </CardHeader>
        <CardContent>
          <TradeList trades={trades} intraday={intraday} onShow={showTrade} />
        </CardContent>
      </Card>

      <div className="grid gap-4 xl:grid-cols-2">
        <NextSignal run={run} />
        <Card className="gap-3">
          <CardHeader>
            <CardTitle className="text-sm">Use it in TradingView</CardTitle>
            <CardDescription>
              Paste the script into TradingView&apos;s Pine Editor.{several ? ' It trades the one ticker on your chart, not the shared account.' : ''}
              {setup.prop ? ` It does not know your drawdown limits${setup.prop.protect ? ', so it does not tighten the stops' : ''}.` : ''}
            </CardDescription>
          </CardHeader>
          <CardContent className="flex flex-wrap gap-2">
            <Button variant="outline" onClick={() => void copyPine()}>
              {copied ? <Check /> : <Copy />} {copied ? 'Copied' : 'Copy Pine Script'}
            </Button>
            <Button variant="ghost" onClick={() => downloadText(pine(), `${fileName}.pine`, 'text/plain')}>
              <Download /> Download
            </Button>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
