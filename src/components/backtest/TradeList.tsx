/** Every trade of the backtest, newest first. Choosing one shows it on the price chart. */

import { ChartCandlestick } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import type { TradeRow } from '@/lib/backtestReport';
import { fmtDate, fmtDateTime, fmtInt, fmtPct, fmtPrice, fmtUsd, toneClass } from '@/lib/format';
import { cn } from '@/lib/utils';

const PAGE = 50;

export default function TradeList({ trades, intraday, onShow }: { trades: TradeRow[]; intraday: boolean; onShow: (trade: TradeRow) => void }): JSX.Element {
  const [shown, setShown] = useState(PAGE);
  useEffect(() => setShown(PAGE), [trades]);
  const several = trades.some((trade) => trade.asset !== trades[0].asset);
  const when = intraday ? fmtDateTime : fmtDate;
  if (trades.length === 0) return <p className="text-sm text-muted-foreground">The entry rules never fired in these dates, so there are no trades.</p>;
  return (
    <div className="space-y-3">
      <Table className="num text-xs">
        <TableHeader>
          <TableRow>
            <TableHead className="h-8">#</TableHead>
            {several && <TableHead className="h-8">Ticker</TableHead>}
            <TableHead className="h-8">Direction</TableHead>
            <TableHead className="h-8">Entry</TableHead>
            <TableHead className="h-8 text-right">Entry price</TableHead>
            <TableHead className="h-8">Exit</TableHead>
            <TableHead className="h-8 text-right">Exit price</TableHead>
            <TableHead className="h-8">Exit reason</TableHead>
            <TableHead className="h-8 text-right">Return</TableHead>
            <TableHead className="h-8 text-right">Profit / loss</TableHead>
            <TableHead className="h-8 text-right">Balance after</TableHead>
            <TableHead className="h-8 text-right">Candles</TableHead>
            <TableHead className="h-8" />
          </TableRow>
        </TableHeader>
        <TableBody>
          {[...trades]
            .reverse()
            .slice(0, shown)
            .map((trade) => (
              <TableRow key={trade.n}>
                <TableCell className="py-1.5 text-muted-foreground">{trade.n}</TableCell>
                {several && <TableCell className="py-1.5">{trade.symbol}</TableCell>}
                <TableCell className="py-1.5">{trade.dir === 1 ? 'Long' : 'Short'}</TableCell>
                <TableCell className="py-1.5">{when(trade.entryTime)}</TableCell>
                <TableCell className="py-1.5 text-right">{fmtPrice(trade.entryPrice)}</TableCell>
                <TableCell className="py-1.5">{when(trade.exitTime)}</TableCell>
                <TableCell className="py-1.5 text-right">{fmtPrice(trade.exitPrice)}</TableCell>
                <TableCell className="py-1.5">{trade.reason}</TableCell>
                <TableCell className={cn('py-1.5 text-right', toneClass(trade.returnPct))}>{fmtPct(trade.returnPct, true)}</TableCell>
                <TableCell className={cn('py-1.5 text-right', toneClass(trade.pnl))}>{fmtUsd(trade.pnl, true)}</TableCell>
                <TableCell className="py-1.5 text-right">{fmtUsd(trade.equity)}</TableCell>
                <TableCell className="py-1.5 text-right">{fmtInt(trade.bars)}</TableCell>
                <TableCell className="py-0.5 text-right">
                  <Button variant="ghost" size="icon-sm" onClick={() => onShow(trade)} aria-label={`Show trade ${trade.n} on the chart`} title="Show on the chart">
                    <ChartCandlestick />
                  </Button>
                </TableCell>
              </TableRow>
            ))}
        </TableBody>
      </Table>
      {trades.length > shown && (
        <Button variant="outline" size="sm" onClick={() => setShown((count) => count + PAGE * 2)}>
          Show more ({fmtInt(trades.length - shown)} left)
        </Button>
      )}
    </div>
  );
}
