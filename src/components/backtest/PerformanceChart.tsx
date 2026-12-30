/** Equity against Buy & Hold, with the strategy's drawdown underneath on the same time axis. */

import { BaselineSeries, createChart, LineSeries, PriceScaleMode, type IChartApi, type ISeriesApi, type SeriesType } from 'lightweight-charts';
import { useEffect, useRef, useState } from 'react';
import { LineKey, Segmented } from '@/components/common';
import { fmtDate, fmtDateTime, fmtPct, fmtUsd, fmtUsdCompact } from '@/lib/format';
import { canvasColor } from '@/lib/theme';
import { addChartGestures, fitPrices } from './chartGestures';
import { chartOptions, toChartTime } from './chartTheme';
import FitPriceButton from './FitPriceButton';

type Scale = 'linear' | 'log';

/** Account curves on one timeline. Drawdown is optional. */
export interface PerformanceData {
  time: Float64Array;
  equity: Float64Array;
  benchmarkEquity: Float64Array;
  /** In percent, never positive. */
  drawdown?: Float64Array;
}

export default function PerformanceChart({ report, intraday }: { report: PerformanceData; intraday: boolean }): JSX.Element {
  const container = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const [scale, setScale] = useState<Scale>('linear');
  const [hovered, setHovered] = useState<number | null>(null);
  const [manualPrice, setManualPrice] = useState(false);
  const n = report.time.length;

  useEffect(() => {
    if (!container.current) return;
    const chart = createChart(container.current, chartOptions(intraday));
    chartRef.current = chart;
    const times = Array.from(report.time, toChartTime);
    const points = (values: Float64Array): { time: (typeof times)[number]; value: number }[] => times.map((time, i) => ({ time, value: values[i] }));
    const money = { type: 'custom' as const, formatter: (value: number) => fmtUsdCompact(value), minMove: 0.01 };
    const quiet = { priceLineVisible: false, lastValueVisible: false, lineWidth: 2 as const };

    chart.addSeries(LineSeries, { ...quiet, color: canvasColor('bench', '#d95926'), priceFormat: money }).setData(points(report.benchmarkEquity));
    const equity = chart.addSeries(LineSeries, { ...quiet, color: canvasColor('chart-1', '#3987e5'), priceFormat: money });
    equity.setData(points(report.equity));
    const series: ISeriesApi<SeriesType>[] = [equity];
    if (report.drawdown) {
      const drawdown = chart.addSeries(
        BaselineSeries,
        {
          ...quiet,
          baseValue: { type: 'price', price: 0 },
          topLineColor: canvasColor('down', '#fb7185'),
          bottomLineColor: canvasColor('down', '#fb7185'),
          bottomFillColor1: canvasColor('down', '#fb7185', 0.25),
          bottomFillColor2: canvasColor('down', '#fb7185', 0.25),
          priceFormat: { type: 'custom', formatter: (value: number) => fmtPct(value), minMove: 0.01 },
        },
        1,
      );
      drawdown.setData(points(report.drawdown));
      series.push(drawdown);
      const [top, bottom] = chart.panes();
      top.setStretchFactor(7);
      bottom.setStretchFactor(3);
    }
    const hover = (index: number | null | undefined): void => setHovered(index != null && index >= 0 && index < n ? index : null);
    chart.subscribeCrosshairMove((event) => hover(event.logical));
    const removeGestures = addChartGestures(chart, container.current, { series, onHover: hover, onManualPrice: setManualPrice });
    chart.timeScale().fitContent();
    return () => {
      chartRef.current = null;
      removeGestures();
      chart.remove();
      setHovered(null);
      setManualPrice(false);
    };
  }, [report, intraday, n]);

  useEffect(() => {
    if (!chartRef.current) return;
    chartRef.current.priceScale('right', 0).applyOptions({ mode: scale === 'log' ? PriceScaleMode.Logarithmic : PriceScaleMode.Normal });
    // A range set by hand does not carry over to the other scale.
    fitPrices(chartRef.current);
    setManualPrice(false);
  }, [scale, report, intraday]);

  const fit = (): void => {
    if (chartRef.current) fitPrices(chartRef.current);
    setManualPrice(false);
  };
  const bar = Math.min(hovered ?? n - 1, n - 1);
  const time = report.time[bar];
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-secondary-foreground">
          <span className="num text-muted-foreground">{intraday ? fmtDateTime(time) : fmtDate(time)}</span>
          <span className="inline-flex items-center gap-1.5">
            <LineKey color="var(--chart-1)" /> Your strategy <span className="num font-semibold text-foreground">{fmtUsd(report.equity[bar])}</span>
          </span>
          <span className="inline-flex items-center gap-1.5">
            <LineKey color="var(--bench)" /> Buy &amp; Hold <span className="num font-semibold text-foreground">{fmtUsd(report.benchmarkEquity[bar])}</span>
          </span>
          {report.drawdown && (
            <span className="inline-flex items-center gap-1.5">
              <LineKey color="var(--down)" /> Drawdown <span className="num font-semibold text-foreground">{fmtPct(report.drawdown[bar])}</span>
            </span>
          )}
        </div>
        <Segmented<Scale>
          size="sm"
          ariaLabel="Account value scale"
          options={[
            { value: 'linear', label: 'Linear' },
            { value: 'log', label: 'Log' },
          ]}
          value={scale}
          onChange={setScale}
        />
      </div>
      <div className="relative">
        <div
          ref={container}
          role="img"
          aria-label={`Account value: the strategy ended at ${fmtUsd(report.equity[n - 1])}, Buy & Hold at ${fmtUsd(report.benchmarkEquity[n - 1])}.`}
          className="h-[380px] max-h-[70svh] w-full sm:h-[440px]"
        />
        {manualPrice && <FitPriceButton onClick={fit} />}
      </div>
    </div>
  );
}
