/** Account value of several strategies on one time axis. */

import { createChart, LineSeries } from 'lightweight-charts';
import { useEffect, useRef } from 'react';
import { chartOptions, toChartTime } from '@/components/backtest/chartTheme';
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
  useEffect(() => {
    if (!container.current) return;
    const chart = createChart(container.current, chartOptions(intraday));
    for (const { token, time, values } of lines) {
      chart
        .addSeries(LineSeries, { color: canvasColor(token, '#3987e5'), lineWidth: 2, priceLineVisible: false, lastValueVisible: false, priceFormat: { type: 'custom', formatter: fmtUsdCompact, minMove: 0.01 } })
        .setData(Array.from(time, (t, i) => ({ time: toChartTime(t), value: values[i] })));
    }
    chart.timeScale().fitContent();
    return () => chart.remove();
  }, [lines, intraday]);
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-secondary-foreground">
        {lines.map((line) => (
          <span key={line.name} className="inline-flex items-center gap-1.5">
            <LineKey color={`var(--${line.token})`} /> {line.name}
          </span>
        ))}
      </div>
      <div ref={container} role="img" aria-label="Account value of the compared strategies. The table above lists their results." className="h-[320px] w-full sm:h-[400px]" />
    </div>
  );
}
