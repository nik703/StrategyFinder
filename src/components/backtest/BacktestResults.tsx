/** Results of one backtest: headline numbers, charts, monthly returns and the trade list. */

import { Download, ShieldCheck } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { InfoTip } from '@/components/common';
import { Button } from '@/components/ui/button';
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { tradesToCsv, type BacktestReport, type TradeRow } from '@/lib/backtestReport';
import { fmtInt, fmtNum, fmtPct, fmtUsd, toneClass } from '@/lib/format';
import { cn } from '@/lib/utils';
import MonthlyReturns from './MonthlyReturns';
import PerformanceChart from './PerformanceChart';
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
  report: BacktestReport;
  title: string;
  /** One line under the title: dates, candles and source. */
  subtitle: string;
  fileName: string;
  intraday: boolean;
  onOpenChecks: () => void;
}

export default function BacktestResults({ report, title, subtitle, fileName, intraday, onOpenChecks }: BacktestResultsProps): JSX.Element {
  const [focus, setFocus] = useState<TradeFocus | null>(null);
  const { metrics, benchmark, trades } = report;
  const beat = metrics.roi - benchmark.roi;
  const none = trades.length === 0;

  const showTrade = (trade: TradeRow): void => setFocus((current) => ({ trade, id: (current?.id ?? 0) + 1 }));
  const download = (): void => {
    const url = URL.createObjectURL(new Blob([tradesToCsv(trades)], { type: 'text/csv;charset=utf-8' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = fileName;
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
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

      {trades.length < 30 && (
        <p className="text-sm text-warn">
          {none ? 'No trades in these dates.' : `Only ${trades.length} trade${trades.length === 1 ? '' : 's'}.`} That is too few to tell skill from luck; aim for at least 30, with longer dates
          or faster candles.
        </p>
      )}

      <Card className="gap-3">
        <CardHeader>
          <CardTitle className="text-sm">Price and trades</CardTitle>
        </CardHeader>
        <CardContent>
          <PriceChart report={report} focus={focus} intraday={intraday} />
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
            <Button variant="outline" size="sm" onClick={download} disabled={none}>
              <Download /> Download CSV
            </Button>
          </CardAction>
        </CardHeader>
        <CardContent>
          <TradeList trades={trades} intraday={intraday} onShow={showTrade} />
        </CardContent>
      </Card>

      <Card className="gap-3">
        <CardHeader>
          <CardTitle className="text-sm">Check whether it is luck</CardTitle>
          <CardDescription>
            Opens this strategy under Find strategies, where you can run the robustness checks, the next-entry forecast and the Pine Script export. They use the
            latest one to five years, not your exact dates.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <Button variant="outline" onClick={onOpenChecks}>
            <ShieldCheck /> Open the robustness checks
          </Button>
        </CardContent>
      </Card>
    </div>
  );
}
