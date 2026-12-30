/** Account value of several strategies on one time axis. */

import { createChart, LineSeries, type IChartApi } from 'lightweight-charts';
import { useEffect, useRef, useState } from 'react';
import { addChartGestures, fitPrices } from '@/components/backtest/chartGestures';
import { chartOptions, toChartTime } from '@/components/backtest/chartTheme';
import FitPriceButton from '@/components/backtest/FitPriceButton';
import { LineKey } from '@/components/common';
import { fmtUsdCompact } from '@/lib/format';
import { canvasColor } from '@/lib/theme';

export interface CompareLine {
  name: string;
  /** Theme token of its colour. */
  token: string;
  time: Float64Array;
  values: Float64Array;
}

export default function CompareChart({ lines, intraday }: { lines: CompareLine[]; intraday: boolean }): JSX.Element {
  const container = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const [manualPrice, setManualPrice] = useState(false);
  useEffect(() => {
    if (!container.current) return;
    const chart = createChart(container.current, chartOptions(intraday));
    chartRef.current = chart;
    const series = lines.map(({ token, time, values }) => {
      const line = chart.addSeries(LineSeries, { color: canvasColor(token, '#3987e5'), lineWidth: 2, priceLineVisible: false, lastValueVisible: false, priceFormat: { type: 'custom', formatter: fmtUsdCompact, minMove: 0.01 } });
      line.setData(Array.from(time, (t, i) => ({ time: toChartTime(t), value: values[i] })));
      return line;
    });
    const removeGestures = addChartGestures(chart, container.current, { series: series.slice(0, 1), onHover: () => {}, onManualPrice: setManualPrice });
    chart.timeScale().fitContent();
    return () => {
      chartRef.current = null;
      removeGestures();
      chart.remove();
      setManualPrice(false);
    };
  }, [lines, intraday]);
  const fit = (): void => {
    if (chartRef.current) fitPrices(chartRef.current);
    setManualPrice(false);
  };
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-secondary-foreground">
        {lines.map((line) => (
          <span key={line.name} className="inline-flex items-center gap-1.5">
            <LineKey color={`var(--${line.token})`} /> {line.name}
          </span>
        ))}
      </div>
      <div className="relative">
        <div ref={container} role="img" aria-label="Account value of the compared strategies. The table above lists their results." className="h-[320px] max-h-[70svh] w-full sm:h-[400px]" />
        {manualPrice && <FitPriceButton onClick={fit} />}
      </div>
    </div>
  );
}
