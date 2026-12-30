/**
 * Candlestick chart of one market over the tested period: entries and exits as markers, the stop and target in force
 * during each trade, and the moving averages or bands the entry rules read.
 */

import {
  CandlestickSeries,
  createChart,
  createSeriesMarkers,
  LineSeries,
  LineStyle,
  LineType,
  type IChartApi,
  type LineData,
  type SeriesMarker,
  type UTCTimestamp,
} from 'lightweight-charts';
import { useEffect, useRef, useState } from 'react';
import { LineKey } from '@/components/common';
import type { ReportAsset, TradeRow } from '@/lib/backtestReport';
import { fmtDate, fmtDateTime, fmtPct, fmtPrice } from '@/lib/format';
import { canvasColor } from '@/lib/theme';
import { addChartGestures, fitPrices } from './chartGestures';
import { chartOptions, toChartTime } from './chartTheme';
import FitPriceButton from './FitPriceButton';

/** Candles shown when the chart opens. */
const INITIAL_BARS = 160;
/** Exit markers carry their result only while this few trades are in view. */
const MAX_LABELLED_TRADES = 14;
const OVERLAY_TOKENS = ['chart-1', 'chart-4', 'chart-5', 'chart-3'];

export interface TradeFocus {
  trade: TradeRow;
  /** Changes with every click, so choosing the same trade again moves the chart back to it. */
  id: number;
}

export default function PriceChart({ asset, trades, focus, intraday }: { asset: ReportAsset; trades: TradeRow[]; focus: TradeFocus | null; intraday: boolean }): JSX.Element {
  const container = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const { data } = asset;
  const [hovered, setHovered] = useState<number | null>(null);
  const [manualPrice, setManualPrice] = useState(false);

  useEffect(() => {
    if (!container.current) return;
    const { t, o, h, l, c } = data;
    const n = t.length;
    const up = canvasColor('up', '#34d399');
    const down = canvasColor('down', '#fb7185');
    const chart = createChart(container.current, chartOptions(intraday));
    chartRef.current = chart;
    // The chart only accepts powers of ten as its smallest price step.
    const minMove = 10 ** Math.max(-10, Math.floor(Math.log10(c[n - 1])) - 4);
    const priceFormat = { type: 'custom' as const, formatter: (price: number) => fmtPrice(price), minMove };
    const times = Array.from(t, toChartTime);

    const candles = chart.addSeries(CandlestickSeries, {
      upColor: up,
      downColor: down,
      wickUpColor: up,
      wickDownColor: down,
      borderVisible: false,
      priceFormat,
      priceLineVisible: false,
    });
    candles.setData(times.map((time, i) => ({ time, open: o[i], high: h[i], low: l[i], close: c[i] })));

    const quiet = { priceFormat, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false };
    asset.overlays.forEach((overlay, index) => {
      const series = chart.addSeries(LineSeries, { ...quiet, color: canvasColor(OVERLAY_TOKENS[index % OVERLAY_TOKENS.length], '#3987e5'), lineWidth: 2 });
      const points: LineData<UTCTimestamp>[] = [];
      overlay.values.forEach((value, i) => {
        if (Number.isFinite(value)) points.push({ time: times[i], value });
      });
      series.setData(points);
    });
    // One line over the whole period; it is transparent wherever no level is in force.
    // A point colours the line up to the next candle, so the exit candle is where a level ends.
    const ends = new Set(trades.map((trade) => trade.exitBar));
    for (const trade of trades) ends.delete(trade.entryBar);
    for (const [values, color] of [
      [asset.stops, down],
      [asset.targets, up],
    ] as const) {
      const series = chart.addSeries(LineSeries, { ...quiet, color, lineWidth: 1, lineStyle: LineStyle.Dashed, lineType: LineType.WithSteps });
      series.setData(times.map((time, i) => (Number.isFinite(values[i]) ? { time, value: values[i], color: ends.has(i) ? 'transparent' : color } : { time, value: c[i], color: 'transparent' })));
    }

    const entryColor = canvasColor('foreground', '#e8ebf3');
    const buildMarkers = (labelled: boolean): SeriesMarker<UTCTimestamp>[] =>
      trades
        .flatMap((trade): SeriesMarker<UTCTimestamp>[] => [
          {
            time: times[trade.entryBar],
            position: trade.dir === 1 ? 'belowBar' : 'aboveBar',
            shape: trade.dir === 1 ? 'arrowUp' : 'arrowDown',
            color: entryColor,
            ...(labelled ? { text: trade.dir === 1 ? 'Buy' : 'Short' } : {}),
          },
          {
            time: times[trade.exitBar],
            position: trade.dir === 1 ? 'aboveBar' : 'belowBar',
            shape: 'circle',
            color: trade.pnl > 0 ? up : down,
            ...(labelled ? { text: fmtPct(trade.returnPct, true) } : {}),
          },
        ])
        .sort((a, b) => a.time - b.time);
    let labelled = true;
    const markers = createSeriesMarkers(candles, buildMarkers(labelled));

    chart.timeScale().subscribeVisibleLogicalRangeChange((range) => {
      if (!range) return;
      let visible = 0;
      for (const trade of trades) if (trade.exitBar >= range.from && trade.entryBar <= range.to) visible++;
      const next = visible <= MAX_LABELLED_TRADES;
      if (next !== labelled) {
        labelled = next;
        markers.setMarkers(buildMarkers(labelled));
      }
    });
    const hover = (index: number | null | undefined): void => setHovered(index != null && index >= 0 && index < n ? index : null);
    chart.subscribeCrosshairMove((event) => hover(event.logical));
    const removeGestures = addChartGestures(chart, container.current, { series: [candles], panPrice: true, onHover: hover, onManualPrice: setManualPrice });
    chart.timeScale().setVisibleLogicalRange({ from: Math.max(0, n - INITIAL_BARS), to: n + 3 });
    return () => {
      chartRef.current = null;
      removeGestures();
      chart.remove();
      setHovered(null);
      setManualPrice(false);
    };
  }, [asset, trades, data, intraday]);

  useEffect(() => {
    // A trade of another market: the page is about to switch to that market's chart.
    if (!focus || !chartRef.current || !trades.includes(focus.trade)) return;
    fitPrices(chartRef.current);
    setManualPrice(false);
    const margin = Math.max(20, focus.trade.bars);
    chartRef.current.timeScale().setVisibleLogicalRange({ from: focus.trade.entryBar - margin, to: focus.trade.exitBar + margin });
    container.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }, [focus, trades]);

  const fit = (): void => {
    if (chartRef.current) fitPrices(chartRef.current);
    setManualPrice(false);
  };
  const hasStops = trades.some((trade) => trade.stop !== null);
  const hasTargets = trades.some((trade) => trade.target !== null);
  const bar = Math.min(hovered ?? data.t.length - 1, data.t.length - 1);
  return (
    <div className="space-y-2">
      <div className="num grid grid-cols-2 gap-x-3 gap-y-0.5 text-xs text-muted-foreground sm:flex sm:flex-wrap">
        <span className="col-span-2 text-secondary-foreground">{intraday ? fmtDateTime(data.t[bar]) : fmtDate(data.t[bar])}</span>
        <span>Open {fmtPrice(data.o[bar])}</span>
        <span>High {fmtPrice(data.h[bar])}</span>
        <span>Low {fmtPrice(data.l[bar])}</span>
        <span>Close {fmtPrice(data.c[bar])}</span>
        {/* Always there and equally wide, or a wrapping line would move the chart under the finger on the crosshair. */}
        {hasStops && <span className="sm:min-w-28">Stop {Number.isFinite(asset.stops[bar]) ? fmtPrice(asset.stops[bar]) : '–'}</span>}
        {hasTargets && <span className="sm:min-w-28">Target {Number.isFinite(asset.targets[bar]) ? fmtPrice(asset.targets[bar]) : '–'}</span>}
      </div>
      <div className="relative">
        <div ref={container} role="img" aria-label={`Candlestick chart with ${trades.length} trades. Every trade is listed in the trade list.`} className="h-[380px] max-h-[70svh] w-full sm:h-[460px]" />
        {manualPrice && <FitPriceButton onClick={fit} />}
      </div>
      <p className="text-xs text-muted-foreground">Drag to move the chart, or drag the prices on the right to stretch it. Tap, then drag, to read the time and price.</p>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-secondary-foreground">
        {asset.overlays.map((overlay, index) => (
          <span key={overlay.label} className="inline-flex items-center gap-1.5">
            <LineKey color={`var(--${OVERLAY_TOKENS[index % OVERLAY_TOKENS.length]})`} /> {overlay.label}
          </span>
        ))}
        {hasStops && (
          <span className="inline-flex items-center gap-1.5">
            <LineKey color="var(--down)" dashed /> Stop
          </span>
        )}
        {hasTargets && (
          <span className="inline-flex items-center gap-1.5">
            <LineKey color="var(--up)" dashed /> Target
          </span>
        )}
        <span className="text-muted-foreground">Arrow = entry · dot = exit, green for a profit and red for a loss</span>
      </div>
    </div>
  );
}
