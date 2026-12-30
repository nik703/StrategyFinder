/** Shared look of the Backtest page's lightweight-charts canvases, resolved from the theme tokens. */

import { ColorType, CrosshairMode, LineStyle, type ChartOptions, type DeepPartial, type UTCTimestamp } from 'lightweight-charts';
import { canvasColor } from '@/lib/theme';

export const toChartTime = (ms: number): UTCTimestamp => Math.floor(ms / 1000) as UTCTimestamp;

export function chartOptions(intraday: boolean): DeepPartial<ChartOptions> {
  const grid = canvasColor('border', '#1f2940', 0.5);
  const crosshair = { color: canvasColor('muted-foreground', '#7f8aa5', 0.6), labelBackgroundColor: canvasColor('input', '#2c3856'), style: LineStyle.Dashed, width: 1 as const };
  return {
    autoSize: true,
    layout: {
      background: { type: ColorType.Solid, color: 'transparent' },
      textColor: canvasColor('muted-foreground', '#7f8aa5'),
      fontFamily: "'Inter Variable', ui-sans-serif, system-ui, sans-serif",
      fontSize: 11,
      panes: { separatorColor: canvasColor('border', '#1f2940'), enableResize: false },
    },
    grid: { vertLines: { visible: false }, horzLines: { color: grid } },
    crosshair: { mode: CrosshairMode.Normal, vertLine: crosshair, horzLine: crosshair },
    rightPriceScale: { borderVisible: false },
    timeScale: { borderColor: canvasColor('border', '#1f2940'), timeVisible: intraday, secondsVisible: false, minBarSpacing: 0.01, lockVisibleTimeRangeOnResize: true },
    // A page scroll must not get stuck on the chart. `addChartGestures` allows vertical drags where they do something.
    handleScroll: { vertTouchDrag: false },
  };
}
