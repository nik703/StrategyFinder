/** What the strategy says about the next candle, worked out on request. */

import { Check, Radar, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { nextSignals, type SideSignal } from '@/engine/nextSignal';
import type { CompletedRun } from '@/lib/backtestRun';
import { fmtDate, fmtDateTime, fmtPct, fmtPrice } from '@/lib/format';

interface AssetSignal {
  symbol: string;
  time: number;
  close: number;
  /** Direction of the trade that is still open, if any. */
  open: 1 | -1 | null;
  sides: SideSignal[];
}

function sentence({ side, now, triggerPrice }: SideSignal, close: number): string {
  const verb = side === 'long' ? 'Buy' : 'Short';
  if (now) return `${verb}: the rule is true now, so the entry is due at the next open.`;
  if (triggerPrice === null) return `${verb}: no closing price within normal reach makes the rule true on the next candle.`;
  if (triggerPrice === close) return `${verb}: the rule becomes true if the next candle closes about where the price is now.`;
  return `${verb}: the rule becomes true if the next candle closes ${triggerPrice > close ? 'at or above' : 'at or below'} ${fmtPrice(triggerPrice)} (${fmtPct((triggerPrice / close - 1) * 100, true)}).`;
}

export default function NextSignal({ run }: { run: CompletedRun }): JSX.Element {
  const [signals, setSignals] = useState<AssetSignal[] | null>(null);
  useEffect(() => setSignals(null), [run]);
  const when = run.setup.interval === '1d' ? fmtDate : fmtDateTime;
  const check = (): void =>
    setSignals(
      run.report.assets.map(({ symbol }, a) => {
        const { data } = run.assets[a].ind;
        const open = run.report.trades.find((trade) => trade.asset === a && trade.reason === 'Still open at the end');
        const last = data.c.length - 1;
        return { symbol, time: data.t[last], close: data.c[last], open: open?.dir ?? null, sides: nextSignals(data, run.setup.strategy) };
      }),
    );
  return (
    <Card className="gap-3">
      <CardHeader>
        <CardTitle className="text-sm">Next signal</CardTitle>
        <CardDescription>Does the strategy want to trade on the next candle, and at what price?</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {signals === null ? (
          <Button variant="outline" onClick={check}>
            <Radar /> Check the next candle
          </Button>
        ) : (
          signals.map(({ symbol, time, close, open, sides }) => (
            <div key={symbol} className="space-y-2 text-sm">
              <div>
                <span className="font-medium text-foreground">{symbol}</span>{' '}
                <span className="num text-muted-foreground">
                  {fmtPrice(close)}, candle of {when(time)}
                </span>
              </div>
              {open !== null && <p className="text-warn">A {open === 1 ? 'long' : 'short'} position is still open, so a new signal in the same direction changes nothing.</p>}
              {sides.map((side) => (
                <div key={side.side} className="space-y-1">
                  <p className="text-secondary-foreground">{sentence(side, close)}</p>
                  <ul className="num flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
                    {side.conditions.flatMap((block, b) =>
                      block.map((condition, i) => (
                        <li key={`${b}.${i}`} className="inline-flex items-center gap-1">
                          {b > 0 && i === 0 && <span className="text-primary">or</span>}
                          {condition.met ? <Check className="size-3 text-up" aria-label="True" /> : <X className="size-3 text-down" aria-label="Not true" />} {condition.formula}
                        </li>
                      )),
                    )}
                  </ul>
                </div>
              ))}
            </div>
          ))
        )}
      </CardContent>
    </Card>
  );
}
