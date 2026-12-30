/**
 * Touch and mouse behaviour the chart library does not offer: moving the prices up and down without losing the page
 * scroll, and a crosshair that a tap (or a long press) turns on and a finger then moves.
 */

import { MismatchDirection, type IChartApi, type ISeriesApi, type SeriesType, type Time } from 'lightweight-charts';

/** Movement in pixels that turns a press into a drag. The library uses the same distance. */
const DRAG_PX = 5;
const LONG_PRESS_MS = 350;
/** Half the height of the price label, which would be cut off at the very edge. */
const LABEL_PX = 10;

interface Point {
  x: number;
  y: number;
}

export interface GestureOptions {
  /** One series of every pane, from top to bottom. The crosshair reads its price from them. */
  series: ISeriesApi<SeriesType>[];
  /** A vertical drag moves the prices. Without it, that drag scrolls the page until the price axis was resized. */
  panPrice?: boolean;
  /** Called with the place on the time axis under the crosshair, which can lie beyond the data, or null when it is hidden. */
  onHover: (index: number | null) => void;
  /** Called when the prices stop, or start again, fitting the chart by themselves. */
  onManualPrice: (manual: boolean) => void;
}

/** Adds the gestures to a chart. The returned function removes them. */
export function addChartGestures(chart: IChartApi, container: HTMLElement, { series, panPrice = false, onHover, onManualPrice }: GestureOptions): () => void {
  /** Where the crosshair stands after a tap, or null when it is off. */
  let pinned: Point | null = null;
  /** The press in progress. `from` is the crosshair's place when the press began. */
  let press: { start: Point; from: Point | null; moved: boolean; onChart: boolean } | null = null;
  let longPress: number | undefined;
  let settle: number | undefined;
  /** The price range a drag took over, until that drag ends. */
  let released: { from: number; to: number } | null = null;

  const isManual = (pane: number): boolean => !chart.priceScale('right', pane).options().autoScale;
  const reportScale = (): void => {
    onManualPrice(series.some((_, pane) => isManual(pane)));
  };
  const at = (event: { clientX: number; clientY: number }): Point => {
    const box = container.getBoundingClientRect();
    return { x: event.clientX - box.left, y: event.clientY - box.top };
  };
  const plot = (): Point => ({ x: chart.timeScale().width(), y: container.clientHeight - chart.timeScale().height() });
  const inPlot = ({ x, y }: Point): boolean => x >= 0 && y >= 0 && x < plot().x && y < plot().y;

  /** The pane at a height of the chart, and that height within the pane. */
  const paneAt = (y: number): { pane: number; y: number } => {
    let pane = 0;
    while (pane < series.length - 1 && y >= chart.panes()[pane].getHeight()) y -= chart.panes()[pane++].getHeight() + 1;
    return { pane, y: Math.max(y, 0) };
  };

  const showCrosshair = (point: Point): void => {
    const size = plot();
    pinned = { x: Math.min(Math.max(point.x, 0), size.x - 1), y: Math.min(Math.max(point.y, LABEL_PX), size.y - LABEL_PX) };
    const { pane, y } = paneAt(pinned.y);
    const target = series[pane];
    const logical = Math.round(chart.timeScale().coordinateToLogical(pinned.x) ?? 0);
    const price = target.coordinateToPrice(y);
    const time = chart.timeScale().coordinateToTime(pinned.x) ?? target.dataByIndex(logical, logical < 0 ? MismatchDirection.NearestRight : MismatchDirection.NearestLeft)?.time;
    if (price === null || time === undefined) return;
    chart.setCrosshairPosition(price, time as Time, target);
    onHover(Math.max(logical, 0));
  };
  const hideCrosshair = (): void => {
    pinned = null;
    chart.clearCrosshairPosition();
    onHover(null);
  };

  /** Lets go of the automatic price range, so that the library moves the prices along with this drag. */
  const startDrag = (dx: number, dy: number): void => {
    if (!panPrice || isManual(0) || Math.abs(dy) <= Math.abs(dx)) return;
    released = chart.priceScale('right', 0).getVisibleRange();
    chart.priceScale('right', 0).applyOptions({ autoScale: false });
  };
  const endDrag = (): void => {
    // The library skips the first moves of a drag, so a quick flick can end without moving the prices at all.
    const now = released && chart.priceScale('right', 0).getVisibleRange();
    if (now && released && now.from === released.from && now.to === released.to) chart.priceScale('right', 0).applyOptions({ autoScale: true });
    released = null;
    reportScale();
  };

  /** The library ends its own drag, or resets the axis on a double tap, in later listeners of the same event. */
  const settleDrag = (): void => {
    window.clearTimeout(settle);
    settle = window.setTimeout(endDrag);
  };

  const touchStart = (event: TouchEvent): void => {
    window.clearTimeout(longPress);
    if (event.touches.length > 1) {
      press = null;
      return;
    }
    const start = at(event.touches[0]);
    press = { start, from: pinned, moved: false, onChart: inPlot(start) };
    // The library reads this option when a drag begins.
    const vertTouchDrag = panPrice || !press.onChart || isManual(paneAt(start.y).pane);
    const scroll = chart.options().handleScroll;
    if (typeof scroll === 'boolean' || scroll.vertTouchDrag !== vertTouchDrag) chart.applyOptions({ handleScroll: { vertTouchDrag } });
    if (!press.onChart) return;
    // Ends the library's own long press, which would compete with the one below. It listens on the canvas itself.
    event.target?.dispatchEvent(new Event('touchcancel'));
    if (pinned) return;
    longPress = window.setTimeout(() => {
      if (!press || press.moved) return;
      showCrosshair(start);
      press.from = pinned;
      press.moved = true;
    }, LONG_PRESS_MS);
  };
  const touchMove = (event: TouchEvent): void => {
    if (!press || event.touches.length > 1) return;
    const point = at(event.touches[0]);
    const dx = point.x - press.start.x;
    const dy = point.y - press.start.y;
    if (!press.moved && Math.abs(dx) + Math.abs(dy) >= DRAG_PX) {
      press.moved = true;
      window.clearTimeout(longPress);
      if (press.onChart && !press.from) startDrag(dx, dy);
    }
    if (!press.onChart || !press.from) return;
    // The crosshair is on: the finger moves it, and neither the chart nor the page may follow.
    event.preventDefault();
    event.stopPropagation();
    if (press.moved) showCrosshair({ x: press.from.x + dx, y: press.from.y + dy });
  };
  const touchEnd = (event: TouchEvent): void => {
    window.clearTimeout(longPress);
    if (press?.onChart && !press.moved && event.type === 'touchend') {
      if (pinned) hideCrosshair();
      else showCrosshair(press.start);
    }
    // One finger of two stays down: it goes on moving the crosshair.
    const rest = event.touches.length === 1 ? at(event.touches[0]) : null;
    press = rest && pinned ? { start: rest, from: pinned, moved: true, onChart: inPlot(rest) } : null;
    settleDrag();
  };

  let mouse: { start: Point; moved: boolean } | null = null;
  const mouseDown = (event: MouseEvent): void => {
    const start = at(event);
    mouse = event.button === 0 && inPlot(start) ? { start, moved: false } : null;
  };
  const mouseMove = (event: MouseEvent): void => {
    if (!mouse || mouse.moved) return;
    const point = at(event);
    const dx = point.x - mouse.start.x;
    const dy = point.y - mouse.start.y;
    if (Math.abs(dx) + Math.abs(dy) < DRAG_PX) return;
    mouse.moved = true;
    startDrag(dx, dy);
  };
  const mouseUp = (): void => {
    mouse = null;
    settleDrag();
  };

  const listeners = new AbortController();
  const { signal } = listeners;
  // The library listens on the canvases, and on the document once a press began. Capturing listeners run before both.
  container.addEventListener('touchstart', touchStart, { passive: true, signal });
  container.addEventListener('touchmove', touchMove, { capture: true, passive: false, signal });
  container.addEventListener('touchend', touchEnd, { signal });
  container.addEventListener('touchcancel', touchEnd, { signal });
  container.addEventListener('mousedown', mouseDown, { capture: true, signal });
  window.addEventListener('mousemove', mouseMove, { capture: true, signal });
  window.addEventListener('mouseup', mouseUp, { signal });
  container.addEventListener('dblclick', mouseUp, { signal });
  return () => {
    window.clearTimeout(longPress);
    window.clearTimeout(settle);
    listeners.abort();
  };
}

/** Lets every pane fit its prices to the visible candles again. */
export function fitPrices(chart: IChartApi): void {
  chart.panes().forEach((_, pane) => chart.priceScale('right', pane).applyOptions({ autoScale: true }));
}
